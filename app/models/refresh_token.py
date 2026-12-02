"""
ORM-модель сущности сессионного refresh-токена платформы History Timeline.
Определяет реляционную схему таблицы refresh_tokens для безопасного хранения SHA-256 хешей,
поддержки ротации внутри семейств family_id (RFC 9700) и обнаружения повторного предъявления.
"""

import uuid
from datetime import datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    ForeignKey,
    Identity,
    Index,
    Integer,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import TIMESTAMP, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class RefreshToken(Base):
    """
    ORM-модель записи сессионного refresh-токена.

    Поддерживает:
    - Хранение исключительно 64-символьного SHA-256 хеша токена без сохранения исходного значения.
    - Группировку цепочки ротации в единое семейство по идентификатору family_id (UUID)
      для мгновенного отзыва всей ветки сессии при обнаружении компрометации.
    - Связь старого токена с новым токеном-преемником через replaced_by_id для корректной
      обработки конкурентных запросов из параллельных вкладок в пределах льготного окна.
    - Каскадное удаление всех сессий при удалении учетной записи пользователя.
    - Полный отказ от ORM-связей relationship для исключения ленивых загрузок в asyncpg.
    """

    # Явное закрепление имени таблицы в схеме реляционной базы данных
    __tablename__ = "refresh_tokens"

    # Декларативные ограничения уникальности, целостности и индексы таблицы
    __table_args__ = (
        # Гарантия уникальности SHA-256 хеша каждого выпущенного refresh-токена
        UniqueConstraint(
            "token_hash",
            name="uq_refresh_tokens_token_hash",
        ),
        # Строгий контроль длины шестнадцатеричного представления SHA-256 хеша (64 символа)
        CheckConstraint(
            "char_length(token_hash) = 64",
            name="ck_refresh_tokens_token_hash_length",
        ),
        # Инвариант времени жизни: дата истечения обязана быть строго позже момента выпуска
        CheckConstraint(
            "expires_at > created_at",
            name="ck_refresh_tokens_expires_after_created",
        ),
        # Индекс для быстрого отбора и очистки токенов конкретного пользователя
        Index(
            "ix_refresh_tokens_user_id",
            "user_id",
        ),
        # Индекс для мгновенного отзыва всего семейства токенов при повторном предъявлении
        Index(
            "ix_refresh_tokens_family_id",
            "family_id",
        ),
        # Индекс для эффективного удаления просроченных записей по времени истечения
        Index(
            "ix_refresh_tokens_expires_at",
            "expires_at",
        ),
    )

    # 64-битный первичный суррогатный ключ со стандартом генерации SQL IDENTITY
    id: Mapped[int] = mapped_column(
        BigInteger,
        Identity(),
        primary_key=True,
    )

    # Внешний ключ на владельца сессии с каскадным удалением при удалении пользователя
    user_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
    )

    # Идентификатор семейства ротации токенов (объединяет цепочку обновлений одной сессии)
    family_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        nullable=False,
    )

    # Детерминированный SHA-256 хеш refresh-токена в нижнем шестнадцатеричном регистре
    token_hash: Mapped[str] = mapped_column(
        String(64),
        nullable=False,
    )

    # Временная метка истечения срока действия токена (UTC)
    expires_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=False,
    )

    # Временная метка отзыва или ротации токена (NULL для активного действующего токена)
    revoked_at: Mapped[datetime | None] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=True,
    )

    # Ссылка на токен-преемник, выпущенный взамен текущего при штатной ротации
    replaced_by_id: Mapped[int | None] = mapped_column(
        BigInteger,
        ForeignKey("refresh_tokens.id", ondelete="SET NULL"),
        nullable=True,
    )

    # Системная временная метка выпуска токена (UTC)
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=False,
        server_default=func.now(),
    )


# Явное декларирование публичного интерфейса модуля
__all__: list[str] = [
    "RefreshToken",
]
