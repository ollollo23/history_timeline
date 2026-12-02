"""
Сквозные интеграционные тесты контура аутентификации (/api/v1/auth) на базе PostgreSQL 18.
Проверяют регистрацию пользователей, нормализацию учетных данных, защиту от утечки паролей,
блокировку при подборе пароля, разрешение Bearer-токенов, ротацию refresh-токенов по RFC 9700
(включая детекцию повторного использования и окно гонки), защиту Origin/Sec-Fetch-Site,
выход из системы, инвалидацию сессий и прозрачный пересчет ослабленных хешей Argon2id.
"""

import asyncio
import re
from typing import Final

import pytest
from argon2 import PasswordHasher
from fastapi import status
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

import app.core.database.database as db_module
import app.services.auth_service as auth_service_mod
from app.core.config.config import settings
from app.core.constants import REFRESH_COOKIE_PATH
from app.core.security.passwords import password_needs_rehash
from app.crud.user import get_user_by_email, update_user_fields

# Эталонный пароль, удовлетворяющий всем требованиям парольной политики
STRONG_PASSWORD: Final[str] = "Unique_Auth_Flow_Pass_2026!#"


@pytest.mark.integration
async def test_register_success_sets_strict_cookie_headers_and_argon2id_hash(
    guest_client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """
    Проверяет успешную регистрацию нового пользователя: нормализацию email,
    возврат access-токена без утечки пароля и refresh-токена в теле ответа,
    установку заголовков запрета кэширования, атрибутов HttpOnly/SameSite=strict
    сессионной cookie и сохранение хеша Argon2id в PostgreSQL.
    """
    response = await guest_client.post(
        "/api/v1/auth/register",
        json={
            "email": "NewUser@Example.COM",
            "password": STRONG_PASSWORD,
            "display_name": "Артур Юнусов",
        },
    )

    assert response.status_code == status.HTTP_201_CREATED
    assert "refresh_token" not in response.text
    assert STRONG_PASSWORD not in response.text

    body = response.json()
    assert "refresh_token" not in body
    assert isinstance(body["access_token"], str)
    assert len(body["access_token"]) > 0
    assert body["token_type"] == "bearer"
    assert body["expires_in"] > 0
    assert body["user"]["email"] == "newuser@example.com"
    assert body["user"]["display_name"] == "Артур Юнусов"

    assert response.headers["cache-control"] == "no-store"
    assert response.headers["pragma"] == "no-cache"

    set_cookie = response.headers.get("set-cookie", "")
    assert f"{settings.refresh_cookie_name}=" in set_cookie
    assert "httponly" in set_cookie.lower()
    assert f"path={REFRESH_COOKIE_PATH}".lower() in set_cookie.lower()

    max_age_match = re.search(r"Max-Age=(\d+)", set_cookie, re.IGNORECASE)
    assert max_age_match is not None
    assert int(max_age_match.group(1)) > 0
    assert re.search(r"samesite=strict", set_cookie, re.IGNORECASE) is not None

    user = await get_user_by_email(db_session, "newuser@example.com")
    assert user is not None
    assert user.password_hash.startswith("$argon2id$")


@pytest.mark.integration
async def test_register_duplicate_email_case_insensitive_returns_409(
    guest_client: AsyncClient,
) -> None:
    """
    Проверяет регистронезависимую уникальность адреса электронной почты при регистрации:
    повторная регистрация того же email в другом регистре возвращает 409 Conflict.
    """
    first_response = await guest_client.post(
        "/api/v1/auth/register",
        json={
            "email": "Duplicate@Example.com",
            "password": STRONG_PASSWORD,
            "display_name": "Первый Пользователь",
        },
    )
    assert first_response.status_code == status.HTTP_201_CREATED

    duplicate_response = await guest_client.post(
        "/api/v1/auth/register",
        json={
            "email": "  dUpLiCaTe@example.com  ",
            "password": STRONG_PASSWORD,
            "display_name": "Второй Пользователь",
        },
    )
    assert duplicate_response.status_code == status.HTTP_409_CONFLICT


@pytest.mark.integration
async def test_register_weak_password_returns_422_without_leaking_password(
    guest_client: AsyncClient,
) -> None:
    """
    Проверяет отклонение слабого пароля со статусом 422 Unprocessable Content
    и полную санитизацию ответа валидации (удаление полей input и ctx).
    """
    weak_password = "weak_short_12"
    response = await guest_client.post(
        "/api/v1/auth/register",
        json={
            "email": "weak_pwd_user@example.com",
            "password": weak_password,
            "display_name": "Тестовый Пользователь",
        },
    )

    assert response.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT
    assert weak_password not in response.text

    detail = response.json()["detail"]
    assert isinstance(detail, list)
    assert len(detail) > 0
    for error_item in detail:
        assert "input" not in error_item
        assert "ctx" not in error_item


@pytest.mark.integration
async def test_login_success_and_indistinguishable_401_for_wrong_password_or_unknown_email(
    guest_client: AsyncClient,
) -> None:
    """
    Проверяет успешный вход по паролю с установкой HttpOnly refresh-cookie и защиту
    от перечисления пользователей (единый ответ 401 для неверного пароля и чужого email).
    """
    reg_response = await guest_client.post(
        "/api/v1/auth/register",
        json={
            "email": "login_user@example.com",
            "password": STRONG_PASSWORD,
            "display_name": "Пользователь Входа",
        },
    )
    assert reg_response.status_code == status.HTTP_201_CREATED
    guest_client.cookies.clear()

    ok_response = await guest_client.post(
        "/api/v1/auth/login",
        json={
            "email": "login_user@example.com",
            "password": STRONG_PASSWORD,
        },
    )
    assert ok_response.status_code == status.HTTP_200_OK
    assert ok_response.headers["cache-control"] == "no-store"
    assert settings.refresh_cookie_name in guest_client.cookies
    assert "refresh_token" not in ok_response.text

    wrong_password_response = await guest_client.post(
        "/api/v1/auth/login",
        json={
            "email": "login_user@example.com",
            "password": "Wrong_Password_Value_2026!",
        },
    )
    unknown_email_response = await guest_client.post(
        "/api/v1/auth/login",
        json={
            "email": "nobody@example.com",
            "password": STRONG_PASSWORD,
        },
    )

    assert wrong_password_response.status_code == status.HTTP_401_UNAUTHORIZED
    assert unknown_email_response.status_code == status.HTTP_401_UNAUTHORIZED
    assert wrong_password_response.json() == {"detail": "Неверный email или пароль."}
    assert unknown_email_response.json() == wrong_password_response.json()
    assert wrong_password_response.headers["www-authenticate"] == "Bearer"
    assert unknown_email_response.headers["www-authenticate"] == "Bearer"


@pytest.mark.integration
async def test_login_lockout_persists_in_db_on_uow_auth_client(
    uow_auth_client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    Проверяет сохранение счетчика неудачных попыток входа и временной блокировки locked_until
    в PostgreSQL при возврате ответа 401 Unauthorized в режиме реального Unit of Work.
    """
    monkeypatch.setattr(settings, "auth_max_failed_logins", 3)
    monkeypatch.setattr(settings, "auth_lockout_minutes", 15)

    reg_response = await uow_auth_client.post(
        "/api/v1/auth/register",
        json={
            "email": "lockout_target@example.com",
            "password": STRONG_PASSWORD,
            "display_name": "Цель Блокировки",
        },
    )
    assert reg_response.status_code == status.HTTP_201_CREATED
    uow_auth_client.cookies.clear()

    for _ in range(3):
        failed_response = await uow_auth_client.post(
            "/api/v1/auth/login",
            json={
                "email": "lockout_target@example.com",
                "password": "Invalid_Attempt_Password_99!",
            },
        )
        assert failed_response.status_code == status.HTTP_401_UNAUTHORIZED

    async with db_module.async_session_maker() as verify_session:
        user = await get_user_by_email(verify_session, "lockout_target@example.com")
        assert user is not None
        assert user.locked_until is not None
        assert user.failed_login_count == 0

    locked_response = await uow_auth_client.post(
        "/api/v1/auth/login",
        json={
            "email": "lockout_target@example.com",
            "password": STRONG_PASSWORD,
        },
    )
    assert locked_response.status_code == status.HTTP_401_UNAUTHORIZED
    assert locked_response.json() == {"detail": "Неверный email или пароль."}


@pytest.mark.integration
async def test_get_me_authorization_header_variants(
    guest_client: AsyncClient,
) -> None:
    """
    Проверяет работу маршрута GET /api/v1/auth/me при передаче валидного Bearer-токена,
    при отсутствии заголовка Authorization и при передаче поврежденного JWT.
    """
    reg_response = await guest_client.post(
        "/api/v1/auth/register",
        json={
            "email": "profile_reader@example.com",
            "password": STRONG_PASSWORD,
            "display_name": "Читатель Профиля",
        },
    )
    assert reg_response.status_code == status.HTTP_201_CREATED
    access_token = reg_response.json()["access_token"]

    ok_response = await guest_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {access_token}"},
    )
    assert ok_response.status_code == status.HTTP_200_OK
    assert ok_response.json()["email"] == "profile_reader@example.com"

    no_auth_response = await guest_client.get("/api/v1/auth/me")
    assert no_auth_response.status_code == status.HTTP_401_UNAUTHORIZED
    assert no_auth_response.headers["www-authenticate"] == "Bearer"

    bad_token_response = await guest_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": "Bearer corrupted.jwt.token"},
    )
    assert bad_token_response.status_code == status.HTTP_401_UNAUTHORIZED
    assert bad_token_response.headers["www-authenticate"] == 'Bearer error="invalid_token"'


@pytest.mark.integration
async def test_refresh_rotation_and_reuse_revokes_family_when_grace_zero(
    uow_auth_client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    Проверяет ротацию пары токенов и детекцию повторного использования украденного
    refresh-токена за пределами льготного окна (grace=0): сервер очищает cookie
    клиента и отзывает все семейство токенов, делая недействительным и новый токен.
    """
    reg_response = await uow_auth_client.post(
        "/api/v1/auth/register",
        json={
            "email": "token_theft@example.com",
            "password": STRONG_PASSWORD,
            "display_name": "Проверка Компрометации",
        },
    )
    assert reg_response.status_code == status.HTTP_201_CREATED
    cookie_1 = uow_auth_client.cookies.get(settings.refresh_cookie_name)
    assert cookie_1 is not None

    rotate_response = await uow_auth_client.post("/api/v1/auth/refresh")
    assert rotate_response.status_code == status.HTTP_200_OK
    assert isinstance(rotate_response.json()["access_token"], str)
    cookie_2 = uow_auth_client.cookies.get(settings.refresh_cookie_name)
    assert cookie_2 is not None
    assert cookie_2 != cookie_1

    monkeypatch.setattr(auth_service_mod, "REFRESH_TOKEN_REUSE_GRACE_SECONDS", 0)
    await asyncio.sleep(0.01)

    uow_auth_client.cookies.clear()
    uow_auth_client.cookies.set(
        settings.refresh_cookie_name,
        cookie_1,
        path=REFRESH_COOKIE_PATH,
    )
    replay_response = await uow_auth_client.post("/api/v1/auth/refresh")
    assert replay_response.status_code == status.HTTP_401_UNAUTHORIZED
    replay_set_cookie = replay_response.headers.get("set-cookie", "")
    assert re.search(r"Max-Age=0\b", replay_set_cookie, re.IGNORECASE) is not None

    uow_auth_client.cookies.clear()
    uow_auth_client.cookies.set(
        settings.refresh_cookie_name,
        cookie_2,
        path=REFRESH_COOKIE_PATH,
    )
    revoked_family_response = await uow_auth_client.post("/api/v1/auth/refresh")
    assert revoked_family_response.status_code == status.HTTP_401_UNAUTHORIZED


@pytest.mark.integration
async def test_refresh_replay_within_grace_window_returns_401_without_revoking_new_token(
    uow_auth_client: AsyncClient,
) -> None:
    """
    Проверяет обработку сетевой гонки параллельных вкладок внутри льготного окна
    REFRESH_TOKEN_REUSE_GRACE_SECONDS: повторный запрос со старым токеном получает 401
    без удаления cookie (Max-Age=0 отсутствует), а новый токен сохраняет работоспособность.
    """
    reg_response = await uow_auth_client.post(
        "/api/v1/auth/register",
        json={
            "email": "grace_window@example.com",
            "password": STRONG_PASSWORD,
            "display_name": "Параллельная Вкладка",
        },
    )
    assert reg_response.status_code == status.HTTP_201_CREATED
    cookie_1 = uow_auth_client.cookies.get(settings.refresh_cookie_name)
    assert cookie_1 is not None

    rotate_response = await uow_auth_client.post("/api/v1/auth/refresh")
    assert rotate_response.status_code == status.HTTP_200_OK
    cookie_2 = uow_auth_client.cookies.get(settings.refresh_cookie_name)
    assert cookie_2 is not None
    assert cookie_2 != cookie_1

    uow_auth_client.cookies.clear()
    uow_auth_client.cookies.set(
        settings.refresh_cookie_name,
        cookie_1,
        path=REFRESH_COOKIE_PATH,
    )
    race_response = await uow_auth_client.post("/api/v1/auth/refresh")
    assert race_response.status_code == status.HTTP_401_UNAUTHORIZED
    race_set_cookie = race_response.headers.get("set-cookie", "")
    assert re.search(r"Max-Age=0\b", race_set_cookie, re.IGNORECASE) is None

    uow_auth_client.cookies.clear()
    uow_auth_client.cookies.set(
        settings.refresh_cookie_name,
        cookie_2,
        path=REFRESH_COOKIE_PATH,
    )
    legitimate_response = await uow_auth_client.post("/api/v1/auth/refresh")
    assert legitimate_response.status_code == status.HTTP_200_OK
    assert isinstance(legitimate_response.json()["access_token"], str)


@pytest.mark.integration
async def test_auth_origin_and_sec_fetch_site_protection(
    guest_client: AsyncClient,
) -> None:
    """
    Проверяет защиту модифицирующих маршрутов аутентификации от CSRF:
    отклонение недоверенного Origin (403), отклонение запроса без Origin
    и Sec-Fetch-Site (403) и допуск запроса без Origin при Sec-Fetch-Site: same-origin.
    """
    reg_response = await guest_client.post(
        "/api/v1/auth/register",
        json={
            "email": "origin_check@example.com",
            "password": STRONG_PASSWORD,
            "display_name": "Проверка Источника",
        },
    )
    assert reg_response.status_code == status.HTTP_201_CREATED
    guest_client.cookies.clear()

    foreign_origin_response = await guest_client.post(
        "/api/v1/auth/login",
        json={
            "email": "origin_check@example.com",
            "password": STRONG_PASSWORD,
        },
        headers={"Origin": "https://attacker.example.com"},
    )
    assert foreign_origin_response.status_code == status.HTTP_403_FORBIDDEN

    guest_client.headers.pop("origin", None)

    missing_headers_response = await guest_client.post(
        "/api/v1/auth/login",
        json={
            "email": "origin_check@example.com",
            "password": STRONG_PASSWORD,
        },
    )
    assert missing_headers_response.status_code == status.HTTP_403_FORBIDDEN

    same_origin_response = await guest_client.post(
        "/api/v1/auth/login",
        json={
            "email": "origin_check@example.com",
            "password": STRONG_PASSWORD,
        },
        headers={"Sec-Fetch-Site": "same-origin"},
    )
    assert same_origin_response.status_code == status.HTTP_200_OK


@pytest.mark.integration
async def test_logout_clears_cookie_and_revokes_session(
    uow_auth_client: AsyncClient,
) -> None:
    """
    Проверяет выход из системы через POST /api/v1/auth/logout:
    возврат 204 No Content, очистку cookie в браузере и отзыв сессии в БД.
    """
    reg_response = await uow_auth_client.post(
        "/api/v1/auth/register",
        json={
            "email": "logout_user@example.com",
            "password": STRONG_PASSWORD,
            "display_name": "Выходящий Пользователь",
        },
    )
    assert reg_response.status_code == status.HTTP_201_CREATED
    saved_cookie = uow_auth_client.cookies.get(settings.refresh_cookie_name)
    assert saved_cookie is not None

    logout_response = await uow_auth_client.post("/api/v1/auth/logout")
    assert logout_response.status_code == status.HTTP_204_NO_CONTENT
    logout_set_cookie = logout_response.headers.get("set-cookie", "")
    assert re.search(r"Max-Age=0\b", logout_set_cookie, re.IGNORECASE) is not None

    uow_auth_client.cookies.clear()
    uow_auth_client.cookies.set(
        settings.refresh_cookie_name,
        saved_cookie,
        path=REFRESH_COOKIE_PATH,
    )
    refresh_after_logout = await uow_auth_client.post("/api/v1/auth/refresh")
    assert refresh_after_logout.status_code == status.HTTP_401_UNAUTHORIZED


@pytest.mark.integration
async def test_deactivation_and_token_version_bump_invalidate_existing_access_token(
    guest_client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """
    Проверяет немедленную инвалидацию выпущенного access-токена при увеличении
    token_version пользователя и при деактивации учетной записи (is_active=False).
    """
    reg_response = await guest_client.post(
        "/api/v1/auth/register",
        json={
            "email": "session_invalid@example.com",
            "password": STRONG_PASSWORD,
            "display_name": "Инвалидируемый Пользователь",
        },
    )
    assert reg_response.status_code == status.HTTP_201_CREATED
    access_token_v1 = reg_response.json()["access_token"]

    me_initial = await guest_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {access_token_v1}"},
    )
    assert me_initial.status_code == status.HTTP_200_OK

    user = await get_user_by_email(db_session, "session_invalid@example.com")
    assert user is not None
    await update_user_fields(
        db_session,
        user,
        {"token_version": user.token_version + 1},
    )

    me_stale_version = await guest_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {access_token_v1}"},
    )
    assert me_stale_version.status_code == status.HTTP_401_UNAUTHORIZED
    assert me_stale_version.headers["www-authenticate"] == 'Bearer error="invalid_token"'

    guest_client.cookies.clear()
    relogin_response = await guest_client.post(
        "/api/v1/auth/login",
        json={
            "email": "session_invalid@example.com",
            "password": STRONG_PASSWORD,
        },
    )
    assert relogin_response.status_code == status.HTTP_200_OK
    access_token_v2 = relogin_response.json()["access_token"]

    me_relogged = await guest_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {access_token_v2}"},
    )
    assert me_relogged.status_code == status.HTTP_200_OK

    await update_user_fields(db_session, user, {"is_active": False})

    me_deactivated = await guest_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {access_token_v2}"},
    )
    assert me_deactivated.status_code == status.HTTP_401_UNAUTHORIZED
    assert me_deactivated.headers["www-authenticate"] == 'Bearer error="invalid_token"'


@pytest.mark.integration
async def test_login_rehashes_weak_argon2_parameters(
    guest_client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """
    Проверяет прозрачное обновление хеша пароля при успешном входе пользователя,
    если сохраненный в БД хеш Argon2id имеет устаревшие пониженные параметры стоимости.
    """
    reg_response = await guest_client.post(
        "/api/v1/auth/register",
        json={
            "email": "rehash_me@example.com",
            "password": STRONG_PASSWORD,
            "display_name": "Обновление Хеша",
        },
    )
    assert reg_response.status_code == status.HTTP_201_CREATED
    guest_client.cookies.clear()

    weak_hasher = PasswordHasher(time_cost=1, memory_cost=8192, parallelism=1)
    weak_hash = weak_hasher.hash(STRONG_PASSWORD)
    assert password_needs_rehash(weak_hash) is True

    user = await get_user_by_email(db_session, "rehash_me@example.com")
    assert user is not None
    await update_user_fields(db_session, user, {"password_hash": weak_hash})

    login_response = await guest_client.post(
        "/api/v1/auth/login",
        json={
            "email": "rehash_me@example.com",
            "password": STRONG_PASSWORD,
        },
    )
    assert login_response.status_code == status.HTTP_200_OK

    await db_session.refresh(user)
    assert user.password_hash != weak_hash
    assert user.password_hash.startswith("$argon2id$")
    assert password_needs_rehash(user.password_hash) is False
