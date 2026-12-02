"""
Сервисный слой аутентификации, управления сессиями и разрешения прав доступа.
Объединяет криптографические примитивы ядра, схемы валидации и операции слоя CRUD
в единый бизнес-контур регистрации, входа с защитой от перебора паролей, ротации
сессионных refresh-токенов (RFC 9700) и верификации принципала по access-токену.
Изолирован от веб-транспорта (FastAPI) и не управляет границами транзакций (commit/rollback).
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config.config import settings
from app.core.constants import REFRESH_TOKEN_REUSE_GRACE_SECONDS
from app.core.enums import UserRole
from app.core.exceptions import (
    AuthenticationError,
    DomainError,
    EmailAlreadyRegisteredError,
)
from app.core.security.passwords import (
    hash_password_async,
    password_needs_rehash,
    verify_dummy_password_async,
    verify_password_async,
)
from app.core.security.tokens import (
    create_access_token,
    decode_access_token,
    generate_refresh_token,
    hash_refresh_token,
    is_well_formed_refresh_token,
)
from app.crud.refresh_token import (
    create_refresh_token,
    delete_stale_refresh_tokens,
    get_refresh_token_by_hash_for_update,
    mark_refresh_token_revoked,
    revoke_refresh_token_family,
)
from app.crud.user import (
    create_user,
    get_user_by_email,
    get_user_by_id,
    update_user_fields,
)
from app.models.refresh_token import RefreshToken
from app.models.user import User
from app.schemas.auth import LoginRequest, Principal, RegisterRequest

# Причины завершения операции ротации сессионного refresh-токена
type RefreshOutcomeReason = Literal[
    "ok",
    "invalid",
    "expired",
    "reused",
    "race",
    "inactive",
]


@dataclass(frozen=True, slots=True)
class AuthResult:
    """
    Результат успешной аутентификации, регистрации или обновления сессии.

    user: ORM-модель аутентифицированного пользователя.
    access_token: Выпущенный короткоживущий JWT access-токен.
    expires_in: Время жизни access-токена в секундах.
    refresh_token: Сырой непрозрачный refresh-токен для передачи в HttpOnly cookie.
    refresh_expires_at: Временная метка истечения срока действия refresh-токена в UTC.
    """

    user: User
    access_token: str
    expires_in: int
    refresh_token: str
    refresh_expires_at: datetime


@dataclass(frozen=True, slots=True)
class LoginOutcome:
    """
    Детерминированный результат попытки входа по паролю без выброса исключений,
    позволяющий зафиксировать в транзакции счетчик неудачных попыток и блокировку.
    """

    success: bool
    result: AuthResult | None = None


@dataclass(frozen=True, slots=True)
class RefreshOutcome:
    """
    Детерминированный результат попытки ротации refresh-токена без выброса исключений,
    позволяющий зафиксировать в транзакции отзыв семейства токенов при компрометации.
    """

    success: bool
    result: AuthResult | None
    reason: RefreshOutcomeReason


def _resolve_now(now: datetime | None = None) -> datetime:
    """
    Возвращает опорную временную метку в часовом поясе UTC.
    При явной передаче аргумента проверяет наличие часового пояса.
    """
    if now is None:
        return datetime.now(UTC)

    if now.tzinfo is None or now.tzinfo.utcoffset(now) is None:
        raise ValueError("Параметр now должен содержать часовой пояс.")

    return now.astimezone(UTC)


async def _issue_token_pair_with_record(
    session: AsyncSession,
    user: User,
    family_id: uuid.UUID | None = None,
    *,
    now: datetime | None = None,
) -> tuple[AuthResult, RefreshToken]:
    """
    Внутренняя корутина выпуска новой пары access- и refresh-токенов
    с возвратом как структуры AuthResult, так и созданной ORM-записи RefreshToken.
    """
    current_time = _resolve_now(now)
    effective_family_id = family_id if family_id is not None else uuid.uuid7()

    # Выпуск короткоживущего JWT access-токена с текущей версией токенов пользователя
    access_token, expires_in = create_access_token(
        user_id=user.id,
        token_version=user.token_version,
        now=current_time,
    )

    # Генерация непрозрачного refresh-токена и сохранение в БД только его SHA-256 хеша
    raw_refresh_token = generate_refresh_token()
    token_hash = hash_refresh_token(raw_refresh_token)
    refresh_expires_at = current_time + timedelta(days=settings.refresh_token_ttl_days)

    token_record = await create_refresh_token(
        session,
        user_id=user.id,
        family_id=effective_family_id,
        token_hash=token_hash,
        expires_at=refresh_expires_at,
    )

    auth_result = AuthResult(
        user=user,
        access_token=access_token,
        expires_in=expires_in,
        refresh_token=raw_refresh_token,
        refresh_expires_at=refresh_expires_at,
    )
    return auth_result, token_record


async def issue_token_pair(
    session: AsyncSession,
    user: User,
    family_id: uuid.UUID | None = None,
    *,
    now: datetime | None = None,
) -> AuthResult:
    """
    Выпускает новую пару access- и refresh-токенов для указанного пользователя
    и регистрирует хеш refresh-токена в базе данных в рамках текущего семейства сессии.
    """
    auth_result, _ = await _issue_token_pair_with_record(
        session,
        user,
        family_id=family_id,
        now=now,
    )
    return auth_result


async def register_user(
    session: AsyncSession,
    data: RegisterRequest,
    *,
    now: datetime | None = None,
) -> AuthResult:
    """
    Регистрирует новую учетную запись пользователя с ролью user и выпускает пару токенов.

    Проверяет уникальность нормализованного email, асинхронно вычисляет хеш пароля Argon2id
    в выделенном пуле потоков и перехватывает гонки уникальности БД в EmailAlreadyRegisteredError.
    """
    existing = await get_user_by_email(session, data.email)
    if existing is not None:
        raise EmailAlreadyRegisteredError()

    password_hash = await hash_password_async(data.password.get_secret_value())

    try:
        user = await create_user(
            session,
            email=data.email,
            password_hash=password_hash,
            display_name=data.display_name,
            role=UserRole.USER.value,
        )
    except IntegrityError as exc:
        raise EmailAlreadyRegisteredError() from exc

    return await issue_token_pair(session, user, now=now)


async def login_user(
    session: AsyncSession,
    data: LoginRequest,
    now: datetime | None = None,
) -> LoginOutcome:
    """
    Выполняет аутентификацию пользователя по email и паролю с защитой от перебора
    и атак по времени (Timing Attacks).

    При отсутствии пользователя, деактивации или активной временной блокировке выполняет
    холостую проверку хеша Argon2id. При неверном пароле увеличивает счетчик ошибок
    failed_login_count и по достижении порога блокирует аккаунт на auth_lockout_minutes.
    При успехе сбрасывает счетчик ошибок, прозрачно обновляет устаревший хеш пароля,
    удаляет старые refresh-токены и выпускает новую пару токенов в новом семействе UUIDv7.
    """
    current_time = _resolve_now(now)
    raw_password = data.password.get_secret_value()

    user = await get_user_by_email(session, data.email)
    if (
        user is None
        or not user.is_active
        or (user.locked_until is not None and user.locked_until > current_time)
    ):
        await verify_dummy_password_async(raw_password)
        return LoginOutcome(success=False, result=None)

    is_valid = await verify_password_async(user.password_hash, raw_password)
    if not is_valid:
        new_failed_count = user.failed_login_count + 1
        if new_failed_count >= settings.auth_max_failed_logins:
            locked_until = current_time + timedelta(minutes=settings.auth_lockout_minutes)
            await update_user_fields(
                session,
                user,
                {
                    "failed_login_count": 0,
                    "locked_until": locked_until,
                },
            )
        else:
            await update_user_fields(
                session,
                user,
                {"failed_login_count": new_failed_count},
            )
        return LoginOutcome(success=False, result=None)

    # Успешный вход: сброс блокировок, актуализация метки входа и проверка параметров хеша
    updates: dict[str, Any] = {
        "failed_login_count": 0,
        "locked_until": None,
        "last_login_at": current_time,
    }
    if password_needs_rehash(user.password_hash):
        updates["password_hash"] = await hash_password_async(raw_password)

    await update_user_fields(session, user, updates)
    await delete_stale_refresh_tokens(session, user.id, older_than=current_time)

    auth_result = await issue_token_pair(
        session,
        user,
        family_id=uuid.uuid7(),
        now=current_time,
    )
    return LoginOutcome(success=True, result=auth_result)


async def rotate_refresh_token(
    session: AsyncSession,
    raw_token: str | None,
    now: datetime | None = None,
) -> RefreshOutcome:
    """
    Выполняет безопасную ротацию сессионного refresh-токена внутри семейства family_id
    в соответствии с рекомендациями RFC 9700.

    Использует пессимистическую блокировку строки SELECT ... FOR UPDATE, различает
    параллельные запросы из разных вкладок в пределах окна REFRESH_TOKEN_REUSE_GRACE_SECONDS
    (reason='race') и злонамеренное повторное использование отозванного токена
    (reason='reused') с немедленным отзывом всего семейства сессии.
    """
    current_time = _resolve_now(now)

    # 1. Предварительная проверка наличия и синтаксического формата токена
    if raw_token is None or not is_well_formed_refresh_token(raw_token):
        return RefreshOutcome(success=False, result=None, reason="invalid")

    # 2. Поиск записи токена по SHA-256 хешу с блокировкой строки в транзакции
    token_hash = hash_refresh_token(raw_token)
    stored_token = await get_refresh_token_by_hash_for_update(session, token_hash)
    if stored_token is None:
        return RefreshOutcome(success=False, result=None, reason="invalid")

    # 3 и 4. Обработка уже отозванного токена: различение гонки вкладок и кражи токена
    if stored_token.revoked_at is not None:
        elapsed_seconds = (current_time - stored_token.revoked_at).total_seconds()
        if (
            stored_token.replaced_by_id is not None
            and 0 <= elapsed_seconds <= REFRESH_TOKEN_REUSE_GRACE_SECONDS
        ):
            return RefreshOutcome(success=False, result=None, reason="race")

        await revoke_refresh_token_family(
            session,
            stored_token.family_id,
            revoked_at=current_time,
        )
        return RefreshOutcome(success=False, result=None, reason="reused")

    # 5. Проверка срока действия активного токена
    if stored_token.expires_at <= current_time:
        return RefreshOutcome(success=False, result=None, reason="expired")

    # 6. Проверка существования и активности владельца сессии
    user = await get_user_by_id(session, stored_token.user_id)
    if user is None or not user.is_active:
        await revoke_refresh_token_family(
            session,
            stored_token.family_id,
            revoked_at=current_time,
        )
        return RefreshOutcome(success=False, result=None, reason="inactive")

    # 7. Штатная ротация: выпуск преемника в том же семействе и отзыв текущего токена
    auth_result, new_token = await _issue_token_pair_with_record(
        session,
        user,
        family_id=stored_token.family_id,
        now=current_time,
    )
    await mark_refresh_token_revoked(
        session,
        stored_token,
        revoked_at=current_time,
        replaced_by_id=new_token.id,
    )
    return RefreshOutcome(success=True, result=auth_result, reason="ok")


async def logout_refresh_token(
    session: AsyncSession,
    raw_token: str | None,
    now: datetime | None = None,
) -> None:
    """
    Завершает пользовательскую сессию, отзывая всё семейство предъявленного refresh-токена.
    Отсутствие, поврежденный формат или неизвестный хеш токена обрабатываются идемпотентно.
    """
    current_time = _resolve_now(now)

    if raw_token is None or not is_well_formed_refresh_token(raw_token):
        return None

    stored_token = await get_refresh_token_by_hash_for_update(
        session,
        hash_refresh_token(raw_token),
    )
    if stored_token is None:
        return None

    await revoke_refresh_token_family(
        session,
        stored_token.family_id,
        revoked_at=current_time,
    )


async def resolve_principal(
    session: AsyncSession,
    access_token: str,
) -> Principal:
    """
    Декодирует JWT access-токен, загружает актуальное состояние пользователя из таблицы users
    и формирует неизменяемый объект Principal.

    Проверяет активность учетной записи и совпадение версии токенов token_version.
    Роль субъекта всегда считывается из базы данных, обеспечивая мгновенное применение
    понижения прав или блокировки пользователя.
    """
    claims = decode_access_token(access_token)
    user = await get_user_by_id(session, claims.user_id)

    if user is None or not user.is_active or user.token_version != claims.token_version:
        raise AuthenticationError(
            "Недействительный или отозванный токен доступа.",
            www_authenticate_error="invalid_token",
        )

    return Principal(
        user_id=user.id,
        role=UserRole(user.role),
        display_name=user.display_name,
    )


async def create_admin_account(
    session: AsyncSession,
    data: RegisterRequest,
) -> User:
    """
    Создает новую учетную запись с ролью администратора (используется CLI-скриптом).
    """
    if await get_user_by_email(session, data.email) is not None:
        raise EmailAlreadyRegisteredError()

    password_hash = await hash_password_async(data.password.get_secret_value())

    try:
        return await create_user(
            session,
            email=data.email,
            password_hash=password_hash,
            display_name=data.display_name,
            role=UserRole.ADMIN.value,
        )
    except IntegrityError as exc:
        raise EmailAlreadyRegisteredError() from exc


async def promote_user_to_admin(
    session: AsyncSession,
    email: str,
) -> User:
    """
    Повышает существующего зарегистрированного пользователя до роли администратора по его email.
    """
    normalized_email = email.strip().lower()
    user = await get_user_by_email(session, normalized_email)
    if user is None:
        raise DomainError("Пользователь с указанным адресом электронной почты не найден.")

    if user.role != UserRole.ADMIN.value:
        await update_user_fields(session, user, {"role": UserRole.ADMIN.value})

    return user


# Явное декларирование публичного интерфейса модуля в строгом алфавитном порядке
__all__: list[str] = [
    "AuthResult",
    "LoginOutcome",
    "RefreshOutcome",
    "RefreshOutcomeReason",
    "create_admin_account",
    "issue_token_pair",
    "login_user",
    "logout_refresh_token",
    "promote_user_to_admin",
    "register_user",
    "resolve_principal",
    "rotate_refresh_token",
]
