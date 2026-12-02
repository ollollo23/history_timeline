"""
ORM-модель сущности пользователя платформы History Timeline.
Определяет реляционную схему таблицы users с первичным ключом SQL IDENTITY,
ограничениями целостности учетных данных, ролевой модели и параметров блокировки входа.
"""

from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Identity,
    Integer,
    SmallInteger,
    String,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import TIMESTAMP
from sqlalchemy.orm import Mapped, mapped_column

from app.core.constants import DISPLAY_NAME_MAX_LENGTH, EMAIL_MAX_LENGTH
from app.core.enums import UserRole
from app.models.base import Base


class User(Base):
    """
    ORM-модель учетной записи пользователя.

    Поддерживает:
    - Хранение уникального нормализованного в нижний регистр адреса электронной почты.
    - Хранение криптографического хеша пароля Argon2id.
    - Ролевую модель разграничения доступа (хранятся исключительно роли user и admin).
    - Механизм мгновенного отзыва ранее выпущенных access-токенов через счетчик token_version.
    - Защиту от перебора паролей с учетом счетчика неудачных попыток failed_login_count
      и временной метки окончания блокировки locked_until.
    - Полный отказ от ORM-связей relationship для исключения неявных ленивых загрузок в asyncpg.
    """

    # Явное закрепление имени таблицы в схеме реляционной базы данных
    __tablename__ = "users"

    # Декларативные ограничения уникальности и целостности данных таблицы
    __table_args__ = (
        # Гарантия уникальности адреса электронной почты
        UniqueConstraint(
            "email",
            name="uq_users_email",
        ),
        # Запрет сохранения символов верхнего регистра в адресе электронной почты
        CheckConstraint(
            "email = lower(email)",
            name="ck_users_email_lowercase",
        ),
        # Ограничение допустимых ролей в БД (виртуальная роль guest в таблицу не записывается)
        CheckConstraint(
            f"role IN ('{UserRole.USER.value}', '{UserRole.ADMIN.value}')",
            name="ck_users_role_allowed",
        ),
        # Запрет пустых или состоящих только из пробелов отображаемых имен
        CheckConstraint(
            "char_length(btrim(display_name)) > 0",
            name="ck_users_display_name_not_blank",
        ),
        # Инвариант неотрицательности счетчика последовательных ошибок входа
        CheckConstraint(
            "failed_login_count >= 0",
            name="ck_users_failed_login_count_non_negative",
        ),
        # Инвариант неотрицательности версии токенов пользователя
        CheckConstraint(
            "token_version >= 0",
            name="ck_users_token_version_non_negative",
        ),
    )

    # Первичный суррогатный ключ со стандартом генерации SQL IDENTITY
    id: Mapped[int] = mapped_column(
        Integer,
        Identity(),
        primary_key=True,
    )

    # Уникальный адрес электронной почты пользователя в нижнем регистре
    email: Mapped[str] = mapped_column(
        String(EMAIL_MAX_LENGTH),
        nullable=False,
    )

    # Строка криптографического хеша пароля Argon2id
    password_hash: Mapped[str] = mapped_column(
        String(255),
        nullable=False,
    )

    # Публичное отображаемое имя пользователя в интерфейсе
    display_name: Mapped[str] = mapped_column(
        String(DISPLAY_NAME_MAX_LENGTH),
        nullable=False,
    )

    # Роль пользователя в системе разграничения прав доступа (user или admin)
    role: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        server_default=UserRole.USER.value,
    )

    # Флаг активности учетной записи (при False вход и обновление токенов блокируются)
    is_active: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        server_default=text("true"),
    )

    # Монотонный счетчик версии токенов для принудительной инвалидации access-токенов
    token_version: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        server_default=text("0"),
    )

    # Количество последовательных неудачных попыток ввода пароля
    failed_login_count: Mapped[int] = mapped_column(
        SmallInteger,
        nullable=False,
        server_default=text("0"),
    )

    # Временная метка окончания блокировки учетной записи при превышении лимита ошибок входа
    locked_until: Mapped[datetime | None] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=True,
    )

    # Временная метка последнего успешного входа пользователя в систему
    last_login_at: Mapped[datetime | None] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=True,
    )

    # Системная временная метка создания учетной записи (UTC)
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

    # Системная временная метка последнего обновления записи в ORM (UTC)
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )


# Явное декларирование публичного интерфейса модуля
__all__: list[str] = [
    "User",
]
