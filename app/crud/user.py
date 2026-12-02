"""
Модуль низкоуровневых операций доступа к данным (CRUD) для сущности User (таблица users).
Реализует асинхронные запросы на базе SQLAlchemy 2.0 с соблюдением контракта Unit of Work:
синхронизация с базой данных выполняется исключительно через flush без commit и refresh.
"""

from typing import Any, Final

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.user import User

# Белый список колонок таблицы users, разрешенных для частичного обновления
_UPDATABLE_USER_FIELDS: Final[frozenset[str]] = frozenset(
    {
        "email",
        "password_hash",
        "display_name",
        "role",
        "is_active",
        "token_version",
        "failed_login_count",
        "locked_until",
        "last_login_at",
        "updated_at",
    }
)


async def get_user_by_id(session: AsyncSession, user_id: int) -> User | None:
    """
    Получение учетной записи пользователя по первичному ключу.
    """
    stmt = select(User).where(User.id == user_id)
    result = await session.execute(stmt)
    return result.scalar_one_or_none()


async def get_user_by_email(session: AsyncSession, email: str) -> User | None:
    """
    Получение учетной записи пользователя по адресу электронной почты.
    Аргумент email должен быть предварительно нормализован (очищен от пробелов и приведен
    к нижнему регистру) до вызова функции.
    """
    stmt = select(User).where(User.email == email)
    result = await session.execute(stmt)
    return result.scalar_one_or_none()


async def create_user(
    session: AsyncSession,
    *,
    email: str,
    password_hash: str,
    display_name: str,
    role: str,
) -> User:
    """
    Создание новой учетной записи пользователя в контексте открытой транзакции.
    Выполняет flush для генерации первичного ключа и серверных значений по умолчанию.
    """
    user = User(
        email=email,
        password_hash=password_hash,
        display_name=display_name,
        role=role,
    )
    session.add(user)
    await session.flush()
    return user


async def update_user_fields(
    session: AsyncSession,
    user: User,
    values: dict[str, Any],
) -> User:
    """
    Частичное обновление полей существующей учетной записи пользователя.
    Выполняет валидацию имен полей по белому списку _UPDATABLE_USER_FIELDS, применяет
    изменения к присоединенному ORM-объекту и синхронизирует состояние сессии через flush.
    """
    if not values:
        return user

    for field_name in values:
        if field_name not in _UPDATABLE_USER_FIELDS:
            raise ValueError(f"Поле '{field_name}' недоступно для обновления в модели User.")

    for field_name, field_value in values.items():
        setattr(user, field_name, field_value)

    await session.flush()
    return user


async def count_users_by_role(session: AsyncSession, role: str) -> int:
    """
    Подсчет количества учетных записей пользователей с указанной ролью.
    """
    stmt = select(func.count()).select_from(User).where(User.role == role)
    result = await session.execute(stmt)
    return int(result.scalar_one())


# Явное декларирование публичного интерфейса модуля в строгом алфавитном порядке
__all__: list[str] = [
    "count_users_by_role",
    "create_user",
    "get_user_by_email",
    "get_user_by_id",
    "update_user_fields",
]
