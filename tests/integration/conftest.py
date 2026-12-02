"""
Модуль фикстур интеграционного контура тестирования платформы History Timeline.
Обеспечивает автоматическое наложение миграций Alembic на тестовую базу данных PostgreSQL,
превентивную и пост-тестовую очистку всех четырех таблиц схемы, транзакционную изоляцию
сценариев, преднастроенные ролевые HTTP-клиенты и сквозное тестирование Unit of Work.
"""

import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Final

import pytest
import pytest_asyncio
from alembic import command
from alembic.config import Config
from asgi_lifespan import LifespanManager
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncConnection,
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

import app.core.database.database as db_module
from app.api.deps import get_current_principal
from app.core.config.config import settings
from app.core.database.database import get_db
from app.core.enums import UserRole
from app.core.logger import logger
from app.core.security.passwords import hash_password
from app.core.security.tokens import create_access_token
from app.crud.user import create_user
from app.main import app
from app.models.user import User
from app.schemas.auth import Principal

# SQL-команда полной очистки всех таблиц схемы со сбросом последовательностей IDENTITY
TRUNCATE_ALL_TABLES_SQL: Final[str] = (
    "TRUNCATE TABLE event_submissions, refresh_tokens, users, events RESTART IDENTITY CASCADE;"
)

# Доверенный заголовок Origin по умолчанию для прохождения защиты verify_trusted_origin
DEFAULT_TEST_ORIGIN: Final[str] = "http://localhost:8000"

# Эталонный пароль тестовых пользователей, соответствующий требованиям политики безопасности
TEST_USER_PASSWORD: Final[str] = "StrongTestPass_2026!#9"

# Контекст администратора для изолированного тестирования Unit of Work в uow_client
UOW_ADMIN_PRINCIPAL: Final[Principal] = Principal(
    user_id=1,
    role=UserRole.ADMIN,
    display_name="UoW Администратор",
)


@pytest.fixture(scope="session", autouse=True)
def apply_migrations() -> None:
    """
    Фикстура сессионного уровня для синхронизации схемы тестовой базы данных.
    Автоматически накатывает все миграции Alembic до 'head' перед запуском первого теста,
    выполняет превентивную очистку всех таблиц от остаточных данных и откатывает
    схему до 'base' после завершения всех интеграционных тестов.
    """
    # Определение пути к корневой директории проекта и конфигурационному файлу alembic.ini
    project_root = Path(__file__).resolve().parent.parent.parent
    alembic_ini_path = project_root / "alembic.ini"

    # Инициализация объекта конфигурации среды миграций Alembic
    alembic_cfg = Config(str(alembic_ini_path))

    # Безопасная передача целевого URL базы данных через словарь атрибутов конфигурации
    # Исключает ошибку InterpolationSyntaxError при наличии символа процента в пароле
    alembic_cfg.attributes["target_url"] = str(settings.test_database_url)

    # Наложение всех актуальных миграций на изолированную тестовую базу данных
    command.upgrade(alembic_cfg, "head")

    # Превентивная очистка всех таблиц схемы для изоляции тестов от остаточных данных
    try:

        async def _truncate_all_tables() -> None:
            clean_engine = create_async_engine(settings.test_database_url, echo=False)
            try:
                async with clean_engine.begin() as conn:
                    await conn.execute(text(TRUNCATE_ALL_TABLES_SQL))
            finally:
                await clean_engine.dispose()

        try:
            asyncio.run(_truncate_all_tables())
        except RuntimeError:
            # Запасное выполнение в отдельном потоке при наличии активного event loop
            import concurrent.futures

            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as executor:
                executor.submit(asyncio.run, _truncate_all_tables()).result()

        logger.info("Превентивная очистка таблиц тестовой БД успешно выполнена.")
    except Exception as exc:
        logger.warning(
            "Превентивная очистка таблиц тестовой БД пропущена или завершилась с ошибкой: %s",
            exc,
        )

    try:
        # Передача управления процедуре исполнения тестов сессии
        yield
    finally:
        # Полный откат схемы тестовой базы данных после завершения всех тестов
        command.downgrade(alembic_cfg, "base")


@pytest.fixture(scope="function", autouse=True)
def disable_secure_refresh_cookie(monkeypatch: pytest.MonkeyPatch) -> None:
    """
    Автоматическая функциональная фикстура отключения флага Secure для refresh-cookie.
    Тестовый клиент httpx.AsyncClient при работе по нешифрованному адресу http://test
    не передает обратно серверу cookie с флагом Secure, поэтому на время теста
    параметр settings.refresh_cookie_secure временно устанавливается в False.
    """
    monkeypatch.setattr(settings, "refresh_cookie_secure", False)


@pytest.fixture(scope="session")
def test_password_hash() -> str:
    """
    Сессионная фикстура однократного вычисления хеша Argon2id для тестового пароля.
    Исключает накладные расходы на повторное криптографическое хеширование в каждом тесте.
    """
    return hash_password(TEST_USER_PASSWORD)


@pytest_asyncio.fixture(scope="function")
async def test_engine(apply_migrations: None) -> AsyncGenerator[AsyncEngine]:
    """
    Функциональная фикстура инициализации асинхронного движка SQLAlchemy для тестовой БД.
    Создает пул соединений к тестовой базе в рамках текущего цикла событий (event_loop)
    и утилизирует ресурсы по окончании каждого теста, устраняя ScopeMismatch.
    """
    # Создание движка для интеграционного контура с привязкой к текущему event_loop
    engine = create_async_engine(
        settings.test_database_url,
        echo=False,
    )

    yield engine

    # Гарантированное закрытие соединений движка после завершения теста
    await engine.dispose()


@pytest_asyncio.fixture(scope="function")
async def integration_engine(test_engine: AsyncEngine) -> AsyncEngine:
    """
    Псевдоним фикстуры тестового движка для интеграционных сценариев.
    """
    return test_engine


@pytest_asyncio.fixture(scope="function")
async def db_connection(
    test_engine: AsyncEngine,
) -> AsyncGenerator[AsyncConnection]:
    """
    Функциональная фикстура прямого сетевого подключения к тестовой базе данных.
    """
    async with test_engine.connect() as connection:
        yield connection


@pytest_asyncio.fixture(scope="function")
async def db_session(test_engine: AsyncEngine) -> AsyncGenerator[AsyncSession]:
    """
    Функциональная фикстура изолированной сессии базы данных для каждого теста.

    Механизм изоляции:
    1. Открывает прямое асинхронное соединение с тестовой базой данных;
    2. Начинает внешнюю транзакцию соединения;
    3. Привязывает AsyncSession к данному соединению;
    4. Оборачивает тест в блок try...finally;
    5. После завершения теста закрывает сессию, откатывает транзакцию только при
       ее активном состоянии (is_active) и закрывает соединение.
    """
    # Открытие прямого сетевого подключения к тестовой базе
    connection = await test_engine.connect()

    # Открытие внешней транзакции уровня соединения
    transaction = await connection.begin()

    # Создание сессии, привязанной к транзакционному контексту соединения
    session = AsyncSession(
        bind=connection,
        expire_on_commit=False,
    )

    try:
        yield session
    finally:
        # Гарантированное закрытие сессии SQLAlchemy
        await session.close()

        # Принудительный откат изменений только при активной транзакции
        if transaction.is_active:
            await transaction.rollback()

        # Гарантированное освобождение сетевого соединения
        await connection.close()


@pytest_asyncio.fixture(scope="function")
async def admin_user(
    db_session: AsyncSession,
    test_password_hash: str,
) -> User:
    """
    Функциональная фикстура учетной записи администратора в текущей транзакции db_session.
    """
    return await create_user(
        db_session,
        email="admin@example.com",
        password_hash=test_password_hash,
        display_name="Тестовый Администратор",
        role=UserRole.ADMIN.value,
    )


@pytest_asyncio.fixture(scope="function")
async def regular_user(
    db_session: AsyncSession,
    test_password_hash: str,
) -> User:
    """
    Функциональная фикстура учетной записи обычного пользователя в транзакции db_session.
    """
    return await create_user(
        db_session,
        email="user@example.com",
        password_hash=test_password_hash,
        display_name="Обычный Пользователь",
        role=UserRole.USER.value,
    )


@pytest_asyncio.fixture(scope="function")
async def second_user(
    db_session: AsyncSession,
    test_password_hash: str,
) -> User:
    """
    Функциональная фикстура второго обычного пользователя для проверки изоляции чужих заявок.
    """
    return await create_user(
        db_session,
        email="second@example.com",
        password_hash=test_password_hash,
        display_name="Второй Пользователь",
        role=UserRole.USER.value,
    )


@pytest.fixture(scope="function")
def admin_headers(admin_user: User) -> dict[str, str]:
    """
    Фикстура заголовка Authorization с валидным Bearer JWT-токеном администратора.
    """
    token, _ = create_access_token(
        user_id=admin_user.id,
        token_version=admin_user.token_version,
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(scope="function")
def user_headers(regular_user: User) -> dict[str, str]:
    """
    Фикстура заголовка Authorization с валидным Bearer JWT-токеном обычного пользователя.
    """
    token, _ = create_access_token(
        user_id=regular_user.id,
        token_version=regular_user.token_version,
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(scope="function")
def second_user_headers(second_user: User) -> dict[str, str]:
    """
    Фикстура заголовка Authorization с валидным Bearer JWT-токеном второго пользователя.
    """
    token, _ = create_access_token(
        user_id=second_user.id,
        token_version=second_user.token_version,
    )
    return {"Authorization": f"Bearer {token}"}


@asynccontextmanager
async def _build_transactional_client(
    db_session: AsyncSession,
    default_headers: dict[str, str],
) -> AsyncGenerator[AsyncClient]:
    """
    Внутренний контекстный менеджер сборки транзакционного HTTP-клиента на базе db_session.
    Подменяет зависимость get_db на изолированную сессию теста, запускает LifespanManager
    и очищает переопределения зависимостей после завершения сценария.
    """

    async def _override_get_db() -> AsyncGenerator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_get_db

    try:
        async with LifespanManager(app):
            async with AsyncClient(
                transport=ASGITransport(app=app),
                base_url="http://test",
                headers=default_headers,
            ) as client:
                yield client
    finally:
        app.dependency_overrides.clear()


@pytest_asyncio.fixture(scope="function")
async def integration_client(
    db_session: AsyncSession,
    admin_headers: dict[str, str],
) -> AsyncGenerator[AsyncClient]:
    """
    Функциональная фикстура интеграционного HTTP-клиента с правами администратора.
    Снабжает запросы реальным JWT-токеном admin_user и доверенным заголовком Origin,
    обеспечивая обратную совместимость существующих интеграционных тестов записи событий.
    """
    headers = {**admin_headers, "Origin": DEFAULT_TEST_ORIGIN}
    async with _build_transactional_client(db_session, headers) as client:
        yield client


@pytest_asyncio.fixture(scope="function")
async def guest_client(
    db_session: AsyncSession,
) -> AsyncGenerator[AsyncClient]:
    """
    Функциональная фикстура неаутентифицированного (гостевого) интеграционного HTTP-клиента.
    Содержит только доверенный заголовок Origin без заголовка Authorization.
    """
    headers = {"Origin": DEFAULT_TEST_ORIGIN}
    async with _build_transactional_client(db_session, headers) as client:
        yield client


@pytest_asyncio.fixture(scope="function")
async def user_client(
    db_session: AsyncSession,
    user_headers: dict[str, str],
) -> AsyncGenerator[AsyncClient]:
    """
    Функциональная фикстура интеграционного HTTP-клиента обычного пользователя (роль user).
    Снабжает запросы реальным JWT-токеном regular_user и доверенным заголовком Origin.
    """
    headers = {**user_headers, "Origin": DEFAULT_TEST_ORIGIN}
    async with _build_transactional_client(db_session, headers) as client:
        yield client


@pytest_asyncio.fixture(scope="function")
async def uow_client(test_engine: AsyncEngine) -> AsyncGenerator[AsyncClient]:
    """
    Функциональная фикстура интеграционного HTTP-клиента для сквозного тестирования Unit of Work
    на маршрутах исторических событий.

    Временно перенаправляет глобальную фабрику async_session_maker на движок тестовой БД
    test_engine без подмены get_db и устанавливает контекст UOW_ADMIN_PRINCIPAL для прохождения
    проверки require_admin без предварительного засева таблицы users.
    По окончании теста фабрика восстанавливается, а все четыре таблицы очищаются через TRUNCATE.
    """
    # Сохранение исходной продуктовой фабрики сессий для последующего восстановления
    original_session_maker = db_module.async_session_maker

    # Создание временной фабрики сессий, привязанной к движку тестовой базы данных
    test_session_maker = async_sessionmaker(
        bind=test_engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )

    # Подмена глобальной фабрики в модуле app.core.database.database
    db_module.async_session_maker = test_session_maker

    # Гарантированное удаление переопределения get_db и установка принципала администратора
    app.dependency_overrides.pop(get_db, None)
    app.dependency_overrides[get_current_principal] = lambda: UOW_ADMIN_PRINCIPAL

    try:
        # Запуск ASGI-приложения в контексте Lifespan и создание асинхронного клиента
        async with LifespanManager(app):
            async with AsyncClient(
                transport=ASGITransport(app=app),
                base_url="http://test",
                headers={"Origin": DEFAULT_TEST_ORIGIN},
            ) as client:
                yield client
    finally:
        # Восстановление оригинальной фабрики асинхронных сессий
        db_module.async_session_maker = original_session_maker

        # Очистка всех четырех таблиц схемы со сбросом последовательностей IDENTITY
        async with test_engine.begin() as conn:
            await conn.execute(text(TRUNCATE_ALL_TABLES_SQL))

        # Очистка словаря переопределений зависимостей
        app.dependency_overrides.clear()


@pytest_asyncio.fixture(scope="function")
async def uow_auth_client(
    test_engine: AsyncEngine,
    disable_secure_refresh_cookie: None,
) -> AsyncGenerator[AsyncClient]:
    """
    Функциональная фикстура интеграционного HTTP-клиента для сквозного тестирования
    реальных транзакций (Unit of Work) в контурах аутентификации и пользовательских заявок.

    Перенаправляет async_session_maker на test_engine и полностью очищает dependency_overrides,
    обеспечивая выполнение реальных зависимостей get_db и get_current_principal.
    По окончании теста восстанавливает фабрику сессий и очищает все таблицы через TRUNCATE.
    """
    original_session_maker = db_module.async_session_maker

    test_session_maker = async_sessionmaker(
        bind=test_engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )

    db_module.async_session_maker = test_session_maker
    app.dependency_overrides.clear()

    try:
        async with LifespanManager(app):
            async with AsyncClient(
                transport=ASGITransport(app=app),
                base_url="http://test",
                headers={"Origin": DEFAULT_TEST_ORIGIN},
            ) as client:
                yield client
    finally:
        db_module.async_session_maker = original_session_maker

        async with test_engine.begin() as conn:
            await conn.execute(text(TRUNCATE_ALL_TABLES_SQL))

        app.dependency_overrides.clear()
