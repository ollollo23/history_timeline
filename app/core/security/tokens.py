"""
Модуль выпуска и верификации криптографических токенов аутентификации.
Реализует создание и строгий разбор короткоживущих JWT access-токенов (алгоритм HS256,
библиотека PyJWT) в соответствии с RFC 7518, RFC 8725 и RFC 6750, а также генерацию,
SHA-256 хеширование и синтаксическую проверку долгоживущих сессионных refresh-токенов.
"""

import hashlib
import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Final

import jwt
from jwt.exceptions import PyJWTError

from app.core.config.config import settings
from app.core.constants import (
    ACCESS_TOKEN_TYPE,
    JWT_LEEWAY_SECONDS,
    MAX_BEARER_TOKEN_LENGTH,
    REFRESH_TOKEN_BYTES,
    REFRESH_TOKEN_MIN_LENGTH,
)
from app.core.exceptions import AuthenticationError

# Регулярное выражение для синтаксической предвалидации refresh-токена (32 байта в URL-safe Base64)
_REFRESH_TOKEN_PATTERN: Final[re.Pattern[str]] = re.compile(
    rf"^[A-Za-z0-9_-]{{{REFRESH_TOKEN_MIN_LENGTH}}}$"
)


@dataclass(frozen=True, slots=True)
class AccessTokenClaims:
    """
    Неизменяемая структура проверенных утверждений (claims) JWT access-токена.

    user_id: Целочисленный первичный ключ пользователя из утверждения sub.
    token_version: Версия токенов пользователя из утверждения ver для мгновенного отзыва.
    jti: Уникальный канонический идентификатор токена (UUID4 длиной 36 символов).
    issued_at: Временная метка выпуска токена (iat) в часовом поясе UTC.
    expires_at: Временная метка истечения срока действия токена (exp) в часовом поясе UTC.
    """

    user_id: int
    token_version: int
    jti: str
    issued_at: datetime
    expires_at: datetime


def _invalid_token_error() -> AuthenticationError:
    """
    Формирует стандартизированное доменное исключение AuthenticationError (401)
    с маркером invalid_token для заголовка WWW-Authenticate по стандарту RFC 6750.
    """
    return AuthenticationError(
        "Недействительный или просроченный токен доступа.",
        www_authenticate_error="invalid_token",
    )


def _resolve_utc_time(now: datetime | None) -> datetime:
    """
    Проверяет опциональную точку отсчета времени на наличие часового пояса
    и возвращает нормализованный объект datetime в шкале UTC.
    """
    if now is None:
        return datetime.now(UTC)

    if not isinstance(now, datetime) or now.tzinfo is None or now.tzinfo.utcoffset(now) is None:
        raise ValueError(
            "Параметр now должен быть объектом datetime с явно заданным часовым поясом."
        )

    return now.astimezone(UTC)


def create_access_token(
    *,
    user_id: int,
    token_version: int,
    now: datetime | None = None,
) -> tuple[str, int]:
    """
    Выпускает подписанный алгоритмом HS256 короткоживущий JWT access-токен.

    Параметры:
    user_id: Положительный целочисленный идентификатор пользователя.
    token_version: Неотрицательный номер версии токенов пользователя.
    now: Опциональная точка отсчета времени с часовым поясом (по умолчанию текущее время UTC).

    Возвращает:
    Кортеж из закодированной строки JWT и времени жизни токена в секундах (expires_in).
    """
    # Защита от некорректных типов (включая bool как подкласс int) и невалидных значений
    if isinstance(user_id, bool) or not isinstance(user_id, int) or user_id <= 0:
        raise ValueError(
            "Идентификатор пользователя user_id должен быть положительным целым числом."
        )
    if isinstance(token_version, bool) or not isinstance(token_version, int) or token_version < 0:
        raise ValueError("Версия токена token_version должна быть неотрицательным целым числом.")

    # Определение и валидация опорного времени в шкале UTC
    current_time = _resolve_utc_time(now)

    # Расчет интервала жизни токена в секундах и целочисленных меток Unix
    expires_in: int = settings.access_token_ttl_minutes * 60
    iat_ts: int = int(current_time.timestamp())
    exp_ts: int = iat_ts + expires_in

    # Формирование полного набора обязательных утверждений JWT (sub передается строкой)
    payload: dict[str, object] = {
        "iss": settings.jwt_issuer,
        "aud": settings.jwt_audience,
        "sub": str(user_id),
        "ver": token_version,
        "type": ACCESS_TOKEN_TYPE,
        "iat": iat_ts,
        "nbf": iat_ts,
        "exp": exp_ts,
        "jti": str(uuid.uuid4()),
    }

    # Подпись токена секретным ключом из защищенного контейнера SecretStr
    encoded_token = jwt.encode(
        payload=payload,
        key=settings.jwt_secret_key.get_secret_value(),
        algorithm=settings.jwt_algorithm,
    )
    return encoded_token, expires_in


def decode_access_token(token: str, now: datetime | None = None) -> AccessTokenClaims:
    """
    Декодирует и криптографически верифицирует строку JWT access-токена.
    Проверяет длину строки, алгоритм, подпись, издателя, аудиторию, временные рамки
    относительно опорного времени now с учетом допуска часов и типы пользовательских полей.

    Параметры:
    token: Строковое представление JWT access-токена.
    now: Опциональная точка отсчета времени с часовым поясом (по умолчанию текущее время UTC).

    Возвращает:
    Экземпляр AccessTokenClaims с проверенными данными.

    Исключения:
    ValueError: При передаче наивного объекта datetime без часового пояса в параметр now.
    AuthenticationError: При любом нарушении структуры, подписи или срока действия токена.
    """
    # Валидация опорной точки времени до выполнения криптографических операций
    current_time = _resolve_utc_time(now)
    current_ts: int = int(current_time.timestamp())

    # Предварительное отсечение нестроковых, пустых, пробельных и чрезмерно длинных токенов
    if (
        not isinstance(token, str)
        or len(token.strip()) == 0
        or len(token) > MAX_BEARER_TOKEN_LENGTH
    ):
        raise _invalid_token_error()

    # Криптографическая проверка подписи и зарегистрированных строковых утверждений
    try:
        payload = jwt.decode(
            jwt=token,
            key=settings.jwt_secret_key.get_secret_value(),
            algorithms=[settings.jwt_algorithm],
            audience=settings.jwt_audience,
            issuer=settings.jwt_issuer,
            options={
                "require": ["exp", "iat", "nbf", "sub", "jti", "iss", "aud"],
                "verify_signature": True,
                "verify_exp": False,
                "verify_nbf": False,
                "verify_iat": False,
                "verify_aud": True,
                "verify_iss": True,
            },
        )
    except PyJWTError as exc:
        raise _invalid_token_error() from exc

    if not isinstance(payload, dict):
        raise _invalid_token_error()

    # 1. Проверка целевого назначения токена (type == "access")
    token_type = payload.get("type")
    if not isinstance(token_type, str) or token_type != ACCESS_TOKEN_TYPE:
        raise _invalid_token_error()

    # 2. Строгая проверка строкового идентификатора пользователя sub (только ASCII-цифры > 0)
    sub = payload.get("sub")
    if not isinstance(sub, str) or not sub.isascii() or not sub.isdigit():
        raise _invalid_token_error()
    user_id = int(sub)
    if user_id <= 0:
        raise _invalid_token_error()

    # 3. Проверка целочисленной версии токена ver (исключая тип bool)
    ver = payload.get("ver")
    if isinstance(ver, bool) or not isinstance(ver, int) or ver < 0:
        raise _invalid_token_error()

    # 4. Проверка непустого уникального идентификатора токена jti
    jti = payload.get("jti")
    if not isinstance(jti, str) or len(jti.strip()) == 0:
        raise _invalid_token_error()

    # 5. Проверка типов и логического порядка целочисленных меток времени iat, nbf и exp
    iat = payload.get("iat")
    nbf = payload.get("nbf")
    exp = payload.get("exp")
    if (
        isinstance(iat, bool)
        or not isinstance(iat, int)
        or isinstance(nbf, bool)
        or not isinstance(nbf, int)
        or isinstance(exp, bool)
        or not isinstance(exp, int)
        or exp <= iat
    ):
        raise _invalid_token_error()

    # 6. Детерминированная проверка окна действия токена с учетом допуска JWT_LEEWAY_SECONDS
    if current_ts + JWT_LEEWAY_SECONDS < nbf:
        raise _invalid_token_error()
    if current_ts > exp + JWT_LEEWAY_SECONDS:
        raise _invalid_token_error()

    try:
        issued_at = datetime.fromtimestamp(iat, tz=UTC)
        expires_at = datetime.fromtimestamp(exp, tz=UTC)
    except (OSError, OverflowError, ValueError) as exc:
        raise _invalid_token_error() from exc

    return AccessTokenClaims(
        user_id=user_id,
        token_version=ver,
        jti=jti,
        issued_at=issued_at,
        expires_at=expires_at,
    )


def generate_refresh_token() -> str:
    """
    Генерирует криптографически стойкий непрозрачный refresh-токен из 32 байт
    случайной энтропии в формате URL-safe Base64 без символов выравнивания (43 символа).
    """
    return secrets.token_urlsafe(REFRESH_TOKEN_BYTES)


def hash_refresh_token(token: str) -> str:
    """
    Вычисляет детерминированный SHA-256 хеш refresh-токена в шестнадцатеричном
    нижнем регистре (64 символа) для безопасного хранения и поиска в базе данных.
    """
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def is_well_formed_refresh_token(token: str) -> bool:
    """
    Выполняет быструю синтаксическую проверку формата refresh-токена (ровно 43 символа
    URL-safe Base64) до вычисления хеша и обращения к базе данных.
    """
    return isinstance(token, str) and bool(_REFRESH_TOKEN_PATTERN.fullmatch(token))


# Явное декларирование публичного интерфейса модуля в строгом алфавитном порядке
__all__: list[str] = [
    "AccessTokenClaims",
    "create_access_token",
    "decode_access_token",
    "generate_refresh_token",
    "hash_refresh_token",
    "is_well_formed_refresh_token",
]
