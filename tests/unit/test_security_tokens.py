"""
Модульные тесты криптографического ядра JWT и сессионных токенов (app/core/security/tokens.py).
Проверяют выпуск и декодирование access-токенов по спецификации RFC 7519, учет допуска
рассинхронизации часов (leeway), блокировку поддельных подписей, некорректных алгоритмов
и поврежденных утверждений (claims), а также генерацию и SHA-256 хеширование refresh-токенов.
"""

import re
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt
import pytest

from app.core.config.config import settings
from app.core.constants import (
    ACCESS_TOKEN_TYPE,
    JWT_ALGORITHM,
    JWT_LEEWAY_SECONDS,
    MAX_BEARER_TOKEN_LENGTH,
    REFRESH_TOKEN_HASH_LENGTH,
    REFRESH_TOKEN_MIN_LENGTH,
)
from app.core.exceptions import AuthenticationError
from app.core.security.tokens import (
    AccessTokenClaims,
    create_access_token,
    decode_access_token,
    generate_refresh_token,
    hash_refresh_token,
    is_well_formed_refresh_token,
)


def _build_custom_jwt(
    overrides: dict[str, Any] | None = None,
    *,
    remove_keys: tuple[str, ...] = (),
    key: str | None = None,
    algorithm: str = JWT_ALGORITHM,
    now: datetime | None = None,
) -> str:
    """
    Вспомогательный конструктор кастомных JWT-токенов для тестирования негативных сценариев.
    Позволяет переопределять или удалять отдельные поля payload, менять ключ подписи и алгоритм.
    """
    base_now = now or datetime(2026, 11, 18, 12, 0, 0, tzinfo=UTC)
    exp_time = base_now + timedelta(minutes=settings.access_token_ttl_minutes)

    payload: dict[str, Any] = {
        "sub": "42",
        "ver": 1,
        "type": ACCESS_TOKEN_TYPE,
        "iss": settings.jwt_issuer,
        "aud": settings.jwt_audience,
        "iat": int(base_now.timestamp()),
        "nbf": int(base_now.timestamp()),
        "exp": int(exp_time.timestamp()),
        "jti": "01933f00-0000-7000-8000-000000000001",
    }

    if overrides is not None:
        payload.update(overrides)

    for key_name in remove_keys:
        payload.pop(key_name, None)

    default_secret = (
        settings.jwt_secret_key.get_secret_value()
        if hasattr(settings.jwt_secret_key, "get_secret_value")
        else str(settings.jwt_secret_key)
    )
    signing_key = (
        "" if algorithm.lower() == "none" else (key if key is not None else default_secret)
    )
    return jwt.encode(payload, signing_key, algorithm=algorithm)


def _assert_invalid_token(
    token: str,
    *,
    now: datetime | None = None,
) -> None:
    """
    Проверяет, что декодирование переданного токена завершается исключением AuthenticationError
    с кодом ошибки WWW-Authenticate 'invalid_token' согласно RFC 6750.
    """
    with pytest.raises(AuthenticationError) as exc_info:
        decode_access_token(token, now=now)

    assert exc_info.value.www_authenticate_error == "invalid_token"


def test_create_and_decode_access_token_roundtrip() -> None:
    """
    Проверяет полный цикл выпуска и декодирования JWT access-токена:
    наличие всех обязательных полей в полезной нагрузке и точность восстановления
    структуры AccessTokenClaims.
    """
    now = datetime(2026, 11, 18, 12, 0, 0, tzinfo=UTC)
    expected_exp = now + timedelta(minutes=settings.access_token_ttl_minutes)

    token, expires_in = create_access_token(user_id=77, token_version=4, now=now)

    assert expires_in == settings.access_token_ttl_minutes * 60

    # Проверка сырых полей JWT без верификации подписи
    raw_payload = jwt.decode(token, options={"verify_signature": False})
    assert raw_payload["sub"] == "77"
    assert isinstance(raw_payload["sub"], str)
    assert raw_payload["ver"] == 4
    assert raw_payload["type"] == ACCESS_TOKEN_TYPE
    assert raw_payload["iss"] == settings.jwt_issuer
    assert raw_payload["aud"] == settings.jwt_audience
    assert raw_payload["iat"] == int(now.timestamp())
    assert raw_payload["nbf"] == int(now.timestamp())
    assert raw_payload["exp"] == int(expected_exp.timestamp())
    assert isinstance(raw_payload["jti"], str)
    assert len(raw_payload["jti"]) == 36

    # Полная криптографическая проверка и разбор утверждений
    claims = decode_access_token(token, now=now)
    assert isinstance(claims, AccessTokenClaims)
    assert claims.user_id == 77
    assert claims.token_version == 4
    assert claims.issued_at == now
    assert claims.expires_at == expected_exp
    assert claims.jti == raw_payload["jti"]


def test_decode_access_token_respects_clock_skew_leeway_and_rejects_expired() -> None:
    """
    Проверяет работу временного допуска рассинхронизации часов (JWT_LEEWAY_SECONDS):
    внутри окна допуска после exp токен остается действительным, а за его пределами
    отклоняется с ошибкой invalid_token.
    """
    now = datetime(2026, 11, 18, 12, 0, 0, tzinfo=UTC)
    token, _ = create_access_token(user_id=15, token_version=2, now=now)
    exp_moment = now + timedelta(minutes=settings.access_token_ttl_minutes)

    # Внутри окна допуска (за 1 секунду до конца leeway) токен успешно проходит проверку
    within_leeway = exp_moment + timedelta(seconds=JWT_LEEWAY_SECONDS - 1)
    claims = decode_access_token(token, now=within_leeway)
    assert claims.user_id == 15
    assert claims.token_version == 2

    # За пределами окна допуска (на 1 секунду позже leeway) токен отвергается
    beyond_leeway = exp_moment + timedelta(seconds=JWT_LEEWAY_SECONDS + 1)
    _assert_invalid_token(token, now=beyond_leeway)


@pytest.mark.parametrize(
    "overrides",
    [
        {"aud": "foreign-audience"},
        {"iss": "foreign-issuer"},
    ],
)
def test_decode_access_token_rejects_foreign_aud_or_iss(
    overrides: dict[str, Any],
) -> None:
    """
    Проверяет отклонение токена при несовпадении издателя (iss) или целевой аудитории (aud).
    """
    now = datetime(2026, 11, 18, 12, 0, 0, tzinfo=UTC)
    token = _build_custom_jwt(overrides, now=now)
    _assert_invalid_token(token, now=now)


def test_decode_access_token_rejects_none_algorithm() -> None:
    """
    Проверяет защиту от атаки сброса алгоритма подписи в 'none' (algorithm confusion).
    """
    now = datetime(2026, 11, 18, 12, 0, 0, tzinfo=UTC)
    unsigned_token = _build_custom_jwt(algorithm="none", now=now)
    _assert_invalid_token(unsigned_token, now=now)


def test_decode_access_token_rejects_wrong_key_or_hs512_algorithm() -> None:
    """
    Проверяет отклонение токенов, подписанных чужим секретным ключом
    или альтернативным алгоритмом HS512 вместо разрешенного HS256.
    """
    now = datetime(2026, 11, 18, 12, 0, 0, tzinfo=UTC)

    wrong_key_token = _build_custom_jwt(
        key="another-secret-key-with-sufficient-length-32b!",
        now=now,
    )
    _assert_invalid_token(wrong_key_token, now=now)

    hs512_key = "hs512-secret-key-with-at-least-64-bytes-length-to-avoid-pyjwt-warnings-2026!"
    hs512_token = _build_custom_jwt(
        key=hs512_key,
        algorithm="HS512",
        now=now,
    )
    _assert_invalid_token(hs512_token, now=now)


@pytest.mark.parametrize(
    "bad_type",
    [
        "refresh",
        "id_token",
        "",
        None,
    ],
)
def test_decode_access_token_rejects_non_access_type(bad_type: Any) -> None:
    """
    Проверяет отклонение токенов с типом, отличным от 'access', или без поля type.
    """
    now = datetime(2026, 11, 18, 12, 0, 0, tzinfo=UTC)
    token = _build_custom_jwt({"type": bad_type}, now=now)
    _assert_invalid_token(token, now=now)

    missing_type_token = _build_custom_jwt(remove_keys=("type",), now=now)
    _assert_invalid_token(missing_type_token, now=now)


@pytest.mark.parametrize(
    "bad_sub",
    [
        "abc",
        "",
        "0",
        "-5",
        "3.14",
        None,
        True,
    ],
)
def test_decode_access_token_rejects_invalid_sub(bad_sub: Any) -> None:
    """
    Проверяет отклонение токенов с нечисловым, неположительным или отсутствующим
    идентификатором субъекта sub.
    """
    now = datetime(2026, 11, 18, 12, 0, 0, tzinfo=UTC)
    token = _build_custom_jwt({"sub": bad_sub}, now=now)
    _assert_invalid_token(token, now=now)

    missing_sub_token = _build_custom_jwt(remove_keys=("sub",), now=now)
    _assert_invalid_token(missing_sub_token, now=now)


@pytest.mark.parametrize(
    "bad_ver",
    [
        None,
        -1,
        "0",
        "abc",
        True,
    ],
)
def test_decode_access_token_rejects_missing_or_invalid_ver(bad_ver: Any) -> None:
    """
    Проверяет отклонение токенов с отсутствующей, отрицательной или нецелочисленной
    версией токенов пользователя ver.
    """
    now = datetime(2026, 11, 18, 12, 0, 0, tzinfo=UTC)
    token = _build_custom_jwt({"ver": bad_ver}, now=now)
    _assert_invalid_token(token, now=now)

    missing_ver_token = _build_custom_jwt(remove_keys=("ver",), now=now)
    _assert_invalid_token(missing_ver_token, now=now)


def test_decode_access_token_rejects_oversized_token() -> None:
    """
    Проверяет защиту парсера от чрезмерно длинных строк (> 4096 символов) и пустых значений.
    """
    oversized_token = "a" * (MAX_BEARER_TOKEN_LENGTH + 1)
    _assert_invalid_token(oversized_token)
    _assert_invalid_token("")
    _assert_invalid_token("   ")


def test_generate_refresh_token_format_length_and_uniqueness() -> None:
    """
    Проверяет, что генератор refresh-токенов создает уникальные URL-safe строки
    длиной 43 символа (256 бит энтропии в Base64URL без '='), проходящие проверку формата.
    """
    tokens = [generate_refresh_token() for _ in range(200)]
    assert len(set(tokens)) == 200

    url_safe_pattern = re.compile(r"^[A-Za-z0-9_-]{43}$")
    for token in tokens:
        assert len(token) == REFRESH_TOKEN_MIN_LENGTH
        assert url_safe_pattern.fullmatch(token) is not None
        assert is_well_formed_refresh_token(token) is True

    for malformed in ("", "a" * 42, "a" * 129, "invalid+char/" + "a" * 31):
        assert is_well_formed_refresh_token(malformed) is False


def test_hash_refresh_token_is_64_hex_chars_and_deterministic() -> None:
    """
    Проверяет, что функция хеширования refresh-токена детерминированно возвращает
    64-символьный шестнадцатеричный SHA-256 дайджест в нижнем регистре.
    """
    t1 = generate_refresh_token()
    t2 = generate_refresh_token()

    h1 = hash_refresh_token(t1)
    assert len(h1) == REFRESH_TOKEN_HASH_LENGTH
    assert re.fullmatch(r"^[0-9a-f]{64}$", h1) is not None
    assert hash_refresh_token(t1) == h1
    assert hash_refresh_token(t2) != h1
    assert h1 != t1
