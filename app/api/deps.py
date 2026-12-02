"""
Пограничные зависимости безопасности и авторизации транспортного слоя FastAPI.
Реализует извлечение JWT Bearer-токена, разрешение контекста текущего субъекта (Principal),
иерархическую проверку ролевых полномочий (require_user, require_admin) и защиту
сессионных маршрутов с cookie от межсайтовой подделки запросов (verify_trusted_origin).
"""

from typing import Annotated

from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config.config import settings
from app.core.database.database import get_db
from app.core.exceptions import (
    AuthenticationError,
    PermissionDeniedError,
    UntrustedOriginError,
)
from app.schemas.auth import Principal
from app.services.auth_service import resolve_principal

# Схема извлечения Bearer-токена для интеграции с OpenAPI (Swagger UI) без авто-ошибки 403/401,
# позволяющая зависимости get_current_principal самостоятельно различать гостей и битые токены
bearer_scheme = HTTPBearer(
    auto_error=False,
    scheme_name="BearerAuth",
    bearerFormat="JWT",
    description="JWT токен доступа (Bearer), передаваемый в заголовке Authorization.",
)


async def get_current_principal(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    session: Annotated[AsyncSession, Depends(get_db)],
) -> Principal:
    """
    Определяет контекст текущего пользователя (Principal) по заголовку Authorization.

    Если заголовок отсутствует, возвращает гостевой контекст Principal.guest().
    При наличии заголовка проверяет схему Bearer и делегирует криптографическую
    и сессионную верификацию функции resolve_principal. Ошибки AuthenticationError
    не подавляются, чтобы невалидный или просроченный токен возвращал 401 invalid_token.
    """
    if credentials is None:
        return Principal.guest()

    token = credentials.credentials.strip()
    if credentials.scheme.lower() != "bearer" or not token:
        raise AuthenticationError(
            "Недействительный или просроченный токен доступа.",
            www_authenticate_error="invalid_token",
        )

    return await resolve_principal(session, token)


def require_user(
    principal: Annotated[Principal, Depends(get_current_principal)],
) -> Principal:
    """
    Проверяет, что запрос выполняется аутентифицированным пользователем (роль user или admin).

    При обращении гостя выбрасывает AuthenticationError (401) без параметра error
    в заголовке WWW-Authenticate в соответствии с разделом 3.1 стандарта RFC 6750.
    """
    if not principal.is_authenticated:
        raise AuthenticationError("Для выполнения операции требуется аутентификация.")

    return principal


def require_admin(
    principal: Annotated[Principal, Depends(require_user)],
) -> Principal:
    """
    Проверяет наличие прав администратора у текущего аутентифицированного субъекта.

    Выстроена в цепочку поверх require_user, чтобы в тестах переопределение одной
    зависимости get_current_principal автоматически работало для всех уровней доступа.
    Для обычного пользователя выбрасывает PermissionDeniedError (403).
    """
    if not principal.is_admin:
        raise PermissionDeniedError("Для выполнения операции требуются права администратора.")

    return principal


def verify_trusted_origin(request: Request) -> None:
    """
    Проверяет доверенный источник происхождения запроса для защиты маршрутов с cookie от CSRF.

    Алгоритм проверки:
    1. Если присутствует непустой заголовок Origin, он обязан входить в белый список
       settings.cors_origins (значение 'null' безусловно отклоняется).
    2. Если заголовок Origin отсутствует, запрос допускается только при наличии
       заголовка Sec-Fetch-Site со значением 'same-origin'.
    3. Во всех остальных случаях выбрасывается UntrustedOriginError (403).
    """
    origin = request.headers.get("origin")
    if origin is not None and origin.strip() != "":
        cleaned_origin = origin.strip()
        if cleaned_origin.lower() == "null":
            raise UntrustedOriginError()

        allowed_origins = {
            item.strip().rstrip("/") for item in settings.cors_origins if item.strip()
        } | set(settings.cors_origins)

        if cleaned_origin in allowed_origins or cleaned_origin.rstrip("/") in allowed_origins:
            return None

        raise UntrustedOriginError()

    sec_fetch_site = request.headers.get("sec-fetch-site")
    if sec_fetch_site is not None and sec_fetch_site.strip().lower() == "same-origin":
        return None

    raise UntrustedOriginError()


# Явное декларирование публичного интерфейса модуля в строгом алфавитном порядке
__all__: list[str] = [
    "bearer_scheme",
    "get_current_principal",
    "require_admin",
    "require_user",
    "verify_trusted_origin",
]
