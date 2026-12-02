"""
Маршрутизатор HTTP-эндпоинтов аутентификации и управления пользовательскими сессиями.
Реализует регистрацию (/register), вход по паролю (/login), ротацию сессионных токенов (/refresh),
выход из системы (/logout) и получение профиля текущего пользователя (/me).
Обеспечивает передачу refresh-токена исключительно в защищенном HttpOnly cookie
и принудительную фиксацию защитных изменений в БД перед возвратом ответов 401.
"""

from typing import Annotated, Final

from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_user, verify_trusted_origin
from app.core.config.config import settings
from app.core.constants import REFRESH_COOKIE_PATH
from app.core.database.database import get_db
from app.core.exceptions import AuthenticationError
from app.crud.user import get_user_by_id
from app.schemas.auth import (
    LoginRequest,
    Principal,
    RegisterRequest,
    TokenResponse,
    UserResponse,
)
from app.services.auth_service import (
    AuthResult,
    login_user,
    logout_refresh_token,
    register_user,
    rotate_refresh_token,
)

# Инициализация маршрутизатора контура аутентификации
router = APIRouter()

# Количество секунд в одних сутках для расчета max_age сессионного cookie
_SECONDS_PER_DAY: Final[int] = 86_400

# Причины отказа ротации, при которых браузерная refresh-cookie подлежит удалению
# (при значении 'race' cookie сохраняется для завершения параллельного запроса соседней вкладки)
_CLEAR_COOKIE_REASONS: Final[frozenset[str]] = frozenset(
    {
        "invalid",
        "expired",
        "reused",
        "inactive",
    }
)


def apply_no_store_headers(response: Response) -> None:
    """
    Устанавливает заголовки запрета кэширования ответа с токенами или профилем
    в браузере и промежуточных прокси-серверах (RFC 6749, раздел 5.1).
    """
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"


def set_refresh_cookie(response: Response, refresh_token: str) -> None:
    """
    Записывает сырой refresh-токен в защищенный HttpOnly cookie с ограничением
    пути /api/v1/auth и политикой SameSite=strict.
    """
    response.set_cookie(
        key=settings.refresh_cookie_name,
        value=refresh_token,
        max_age=settings.refresh_token_ttl_days * _SECONDS_PER_DAY,
        path=REFRESH_COOKIE_PATH,
        secure=settings.refresh_cookie_secure,
        httponly=True,
        samesite="strict",
    )


def clear_refresh_cookie(response: Response) -> None:
    """
    Удаляет сессионный refresh-cookie в браузере клиента с сохранением идентичных
    параметров пути, безопасности и политики межсайтовой передачи.
    """
    response.delete_cookie(
        key=settings.refresh_cookie_name,
        path=REFRESH_COOKIE_PATH,
        secure=settings.refresh_cookie_secure,
        httponly=True,
        samesite="strict",
    )


def _build_token_response(auth_result: AuthResult) -> TokenResponse:
    """
    Формирует транспортную схему ответа TokenResponse из результата сервисного слоя
    без включения сырого refresh-токена в JSON-тело.
    """
    return TokenResponse(
        access_token=auth_result.access_token,
        token_type="bearer",
        expires_in=auth_result.expires_in,
        user=UserResponse.model_validate(auth_result.user),
    )


@router.post(
    "/register",
    response_model=TokenResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(verify_trusted_origin)],
)
async def register(
    payload: RegisterRequest,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_db)],
) -> TokenResponse:
    """
    Регистрирует новую учетную запись пользователя, фиксирует транзакцию,
    устанавливает HttpOnly refresh-cookie и возвращает access-токен с профилем.
    """
    auth_result = await register_user(session, payload)
    await session.commit()

    set_refresh_cookie(response, auth_result.refresh_token)
    apply_no_store_headers(response)
    return _build_token_response(auth_result)


@router.post(
    "/login",
    response_model=TokenResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(verify_trusted_origin)],
)
async def login(
    payload: LoginRequest,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_db)],
) -> TokenResponse | JSONResponse:
    """
    Выполняет вход пользователя по адресу электронной почты и паролю.

    Транзакция фиксируется безусловно до проверки результата, чтобы при неверном
    пароле в базе данных сохранились увеличенный счетчик failed_login_count
    или временная блокировка locked_until. При отказе возвращает JSONResponse 401
    напрямую без возбуждения исключения.
    """
    outcome = await login_user(session, payload)
    await session.commit()

    if not outcome.success or outcome.result is None:
        err_response = JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED,
            content={"detail": "Неверный email или пароль."},
            headers={"WWW-Authenticate": "Bearer"},
        )
        apply_no_store_headers(err_response)
        return err_response

    set_refresh_cookie(response, outcome.result.refresh_token)
    apply_no_store_headers(response)
    return _build_token_response(outcome.result)


@router.post(
    "/refresh",
    response_model=TokenResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(verify_trusted_origin)],
)
async def refresh_session(
    request: Request,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_db)],
) -> TokenResponse | JSONResponse:
    """
    Выполняет ротацию пары токенов по refresh-токену из HttpOnly cookie.

    Транзакция фиксируется безусловно, чтобы при обнаружении повторного предъявления
    отозванного токена (reason='reused') в базе данных сохранился отзыв всего семейства.
    При ошибках invalid, expired, reused и inactive очищает cookie в браузере,
    а при сетевой гонке параллельных вкладок (reason='race') оставляет cookie нетронутой.
    """
    raw_token = request.cookies.get(settings.refresh_cookie_name)
    outcome = await rotate_refresh_token(session, raw_token)
    await session.commit()

    if not outcome.success or outcome.result is None:
        err_response = JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED,
            content={"detail": "Сессия истекла или недействительна. Выполните вход повторно."},
            headers={"WWW-Authenticate": "Bearer"},
        )
        apply_no_store_headers(err_response)
        if outcome.reason in _CLEAR_COOKIE_REASONS:
            clear_refresh_cookie(err_response)
        return err_response

    set_refresh_cookie(response, outcome.result.refresh_token)
    apply_no_store_headers(response)
    return _build_token_response(outcome.result)


@router.post(
    "/logout",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(verify_trusted_origin)],
)
async def logout(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    """
    Завершает текущую сессию пользователя, отзывая семейство refresh-токенов в БД
    и удаляя HttpOnly cookie в браузере. Выполняется идемпотентно.
    """
    raw_token = request.cookies.get(settings.refresh_cookie_name)
    await logout_refresh_token(session, raw_token)
    await session.commit()

    no_content_response = Response(status_code=status.HTTP_204_NO_CONTENT)
    clear_refresh_cookie(no_content_response)
    apply_no_store_headers(no_content_response)
    return no_content_response


@router.get(
    "/me",
    response_model=UserResponse,
    status_code=status.HTTP_200_OK,
)
async def get_current_user_profile(
    principal: Annotated[Principal, Depends(require_user)],
    response: Response,
    session: Annotated[AsyncSession, Depends(get_db)],
) -> UserResponse:
    """
    Возвращает актуальный профиль текущего аутентифицированного пользователя.
    """
    if principal.user_id is None:
        raise AuthenticationError()

    user = await get_user_by_id(session, principal.user_id)
    if user is None or not user.is_active:
        raise AuthenticationError(
            "Недействительный или отозванный токен доступа.",
            www_authenticate_error="invalid_token",
        )

    apply_no_store_headers(response)
    return UserResponse.model_validate(user)


# Явное декларирование публичного интерфейса модуля в строгом алфавитном порядке
__all__: list[str] = [
    "apply_no_store_headers",
    "clear_refresh_cookie",
    "get_current_user_profile",
    "login",
    "logout",
    "refresh_session",
    "register",
    "router",
    "set_refresh_cookie",
]
