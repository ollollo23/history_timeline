"""
Модуль низкоуровневых операций доступа к данным (CRUD) для сущности RefreshToken
(таблица refresh_tokens). Реализует асинхронные запросы на базе SQLAlchemy 2.0
с поддержкой пессимистической блокировки строки SELECT ... FOR UPDATE при ротации,
массового отзыва семейства сессий и плановой очистки устаревших записей.
"""

import uuid
from datetime import datetime

from sqlalchemy import and_, delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.refresh_token import RefreshToken


async def create_refresh_token(
    session: AsyncSession,
    *,
    user_id: int,
    family_id: uuid.UUID,
    token_hash: str,
    expires_at: datetime,
) -> RefreshToken:
    """
    Создание новой записи сессионного refresh-токена в контексте открытой транзакции.
    Выполняет flush для генерации первичного ключа id и серверной метки времени created_at.
    """
    token = RefreshToken(
        user_id=user_id,
        family_id=family_id,
        token_hash=token_hash,
        expires_at=expires_at,
    )
    session.add(token)
    await session.flush()
    return token


async def get_refresh_token_by_hash_for_update(
    session: AsyncSession,
    token_hash: str,
) -> RefreshToken | None:
    """
    Получение записи refresh-токена по его SHA-256 хешу с пессимистической блокировкой строки.
    Конструкция SELECT ... FOR UPDATE сериализует конкурентные запросы на ротацию одного и того же
    токена, гарантируя актуальность полей revoked_at и replaced_by_id для последующей транзакции.
    """
    stmt = select(RefreshToken).where(RefreshToken.token_hash == token_hash).with_for_update()
    result = await session.execute(stmt)
    return result.scalar_one_or_none()


async def mark_refresh_token_revoked(
    session: AsyncSession,
    token: RefreshToken,
    *,
    revoked_at: datetime,
    replaced_by_id: int | None = None,
) -> None:
    """
    Пометка существующего refresh-токена как отозванного или замененного при ротации.
    Фиксирует момент отзыва и необязательную ссылку на токен-преемник через flush.
    """
    token.revoked_at = revoked_at
    token.replaced_by_id = replaced_by_id
    await session.flush()


async def revoke_refresh_token_family(
    session: AsyncSession,
    family_id: uuid.UUID,
    revoked_at: datetime,
) -> int:
    """
    Массовый отзыв всех активных (еще не отозванных) refresh-токенов указанного семейства.
    Выполняется одиночным пакетным запросом UPDATE и возвращает количество обновленных строк.
    """
    stmt = (
        update(RefreshToken)
        .where(
            RefreshToken.family_id == family_id,
            RefreshToken.revoked_at.is_(None),
        )
        .values(revoked_at=revoked_at)
        .execution_options(synchronize_session=False)
    )
    result = await session.execute(stmt)
    return int(result.rowcount or 0)


async def delete_stale_refresh_tokens(
    session: AsyncSession,
    user_id: int,
    older_than: datetime,
) -> int:
    """
    Плановая очистка устаревших записей refresh-токенов конкретного пользователя.
    Удаляет токены, срок действия которых истек раньше older_than, либо отозванные
    раньше older_than. Возвращает количество удаленных записей.
    """
    stmt = (
        delete(RefreshToken)
        .where(
            RefreshToken.user_id == user_id,
            or_(
                RefreshToken.expires_at < older_than,
                and_(
                    RefreshToken.revoked_at.is_not(None),
                    RefreshToken.revoked_at < older_than,
                ),
            ),
        )
        .execution_options(synchronize_session=False)
    )
    result = await session.execute(stmt)
    return int(result.rowcount or 0)


# Явное декларирование публичного интерфейса модуля в строгом алфавитном порядке
__all__: list[str] = [
    "create_refresh_token",
    "delete_stale_refresh_tokens",
    "get_refresh_token_by_hash_for_update",
    "mark_refresh_token_revoked",
    "revoke_refresh_token_family",
]
