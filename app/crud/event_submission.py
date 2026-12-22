"""
Модуль низкоуровневых операций доступа к данным (CRUD) для буферной сущности EventSubmission
(таблица event_submissions). Реализует асинхронные запросы на базе SQLAlchemy 2.0 с соблюдением
контракта Unit of Work: синхронизация с базой данных выполняется исключительно через flush.
"""

from collections.abc import Sequence
from typing import Any, Final

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.event_submission import EventSubmission

# Белый список колонок таблицы event_submissions, разрешенных при создании новой заявки
_CREATABLE_SUBMISSION_FIELDS: Final[frozenset[str]] = frozenset(
    {
        "operation",
        "event_id",
        "base_updated_at",
        "status",
        "author_id",
        "reviewer_id",
        "review_comment",
        "reviewed_at",
        "title",
        "description",
        "start_date",
        "end_date",
        "category",
        "country_codes",
        "rank",
        "parent_id",
        "source",
        "calendar_system",
        "media_payload",
    }
)

# Белый список колонок таблицы event_submissions, разрешенных для частичного обновления
_UPDATABLE_SUBMISSION_FIELDS: Final[frozenset[str]] = frozenset(
    {
        "status",
        "reviewer_id",
        "review_comment",
        "reviewed_at",
        "base_updated_at",
        "title",
        "description",
        "start_date",
        "end_date",
        "category",
        "country_codes",
        "rank",
        "parent_id",
        "source",
        "calendar_system",
        "media_payload",
        "updated_at",
    }
)


async def create_submission(
    session: AsyncSession,
    values: dict[str, Any],
) -> EventSubmission:
    """
    Создание новой записи буферной заявки в контексте открытой транзакции.
    Проверяет непустоту словаря values и принадлежность всех ключей белому списку
    _CREATABLE_SUBMISSION_FIELDS, добавляет сущность в сессию и выполняет flush.
    """
    if not values:
        raise ValueError(
            "Словарь значений для создания заявки EventSubmission не может быть пустым."
        )

    for field_name in values:
        if field_name not in _CREATABLE_SUBMISSION_FIELDS:
            raise ValueError(f"Поле '{field_name}' недоступно при создании заявки EventSubmission.")

    submission = EventSubmission(**values)
    session.add(submission)
    await session.flush()
    return submission


async def get_submission_by_id(
    session: AsyncSession,
    submission_id: int,
) -> EventSubmission | None:
    """
    Получение буферной заявки на создание или правку события по первичному ключу.
    """
    stmt = select(EventSubmission).where(EventSubmission.id == submission_id)
    result = await session.execute(stmt)
    return result.scalar_one_or_none()


async def list_submissions_by_author(
    session: AsyncSession,
    author_id: int,
    status: str | None = None,
    skip: int = 0,
    limit: int = 20,
) -> Sequence[EventSubmission]:
    """
    Постраничная выборка заявок конкретного автора с опциональной фильтрацией по статусу.
    Использует детерминированную сортировку по убыванию времени создания и первичного ключа.
    """
    stmt = select(EventSubmission).where(EventSubmission.author_id == author_id)

    if status is not None:
        stmt = stmt.where(EventSubmission.status == status)

    stmt = (
        stmt.order_by(
            EventSubmission.created_at.desc(),
            EventSubmission.id.desc(),
        )
        .offset(skip)
        .limit(limit)
    )

    result = await session.execute(stmt)
    return result.scalars().all()


async def count_submissions_by_author(
    session: AsyncSession,
    author_id: int,
    status: str | None = None,
) -> int:
    """
    Подсчет общего количества заявок указанного автора с опциональной фильтрацией по статусу.
    """
    stmt = (
        select(func.count())
        .select_from(EventSubmission)
        .where(EventSubmission.author_id == author_id)
    )

    if status is not None:
        stmt = stmt.where(EventSubmission.status == status)

    result = await session.execute(stmt)
    return int(result.scalar_one())


async def get_pending_update_submission(
    session: AsyncSession,
    author_id: int,
    event_id: int,
    pending_status: str,
    operation: str = "update",
) -> EventSubmission | None:
    """
    Поиск активной ожидающей заявки автора на редактирование указанного события.
    Предикат выборки соответствует условию частичного уникального индекса
    uq_event_submissions_pending_update_per_author.
    """
    stmt = (
        select(EventSubmission)
        .where(
            EventSubmission.author_id == author_id,
            EventSubmission.event_id == event_id,
            EventSubmission.status == pending_status,
            EventSubmission.operation == operation,
        )
        .order_by(EventSubmission.id.desc())
        .limit(1)
    )
    result = await session.execute(stmt)
    return result.scalar_one_or_none()


async def update_submission_fields(
    session: AsyncSession,
    submission: EventSubmission,
    values: dict[str, Any],
) -> EventSubmission:
    """
    Частичное обновление полей существующей заявки в контексте открытой транзакции.
    Выполняет валидацию имен полей по белому списку _UPDATABLE_SUBMISSION_FIELDS,
    применяет изменения к ORM-объекту и синхронизирует состояние через flush.
    """
    if not values:
        return submission

    for field_name in values:
        if field_name not in _UPDATABLE_SUBMISSION_FIELDS:
            raise ValueError(
                f"Поле '{field_name}' недоступно для обновления в модели EventSubmission."
            )

    for field_name, field_value in values.items():
        setattr(submission, field_name, field_value)

    await session.flush()
    return submission


# Явное декларирование публичного интерфейса модуля в строгом алфавитном порядке
__all__: list[str] = [
    "count_submissions_by_author",
    "create_submission",
    "get_pending_update_submission",
    "get_submission_by_id",
    "list_submissions_by_author",
    "update_submission_fields",
]
