"""
Сервисный слой управления пользовательскими заявками на создание и редактирование
исторических событий (буферная таблица теневых копий event_submissions).

Архитектурный инвариант модуля:
Модуль работает исключительно с буферной таблицей event_submissions и категорически
не вызывает функции записи в публичную таблицу events (create_event, update_event,
delete_event). Из модуля app.services.event_service используются только операции чтения
и доменной валидации хронологии и иерархии рангов. Управление границами транзакций
(commit и rollback) делегировано вызывающему транспортному слою.
"""

from collections.abc import Sequence
from typing import Any, Final

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.constants import DEFAULT_COUNTRY_CODE, MAX_PENDING_SUBMISSIONS_PER_USER
from app.core.enums import EventRank, SubmissionOperation, SubmissionStatus
from app.core.exceptions import (
    AuthenticationError,
    DomainError,
    DuplicatePendingSubmissionError,
    NoChangesProposedError,
    StaleEventVersionError,
    SubmissionLimitExceededError,
    SubmissionNotFoundError,
    SubmissionStateError,
)
from app.crud.event_submission import (
    count_submissions_by_author,
    create_submission,
    get_pending_update_submission,
    get_submission_by_id,
    list_submissions_by_author,
    update_submission_fields,
)
from app.models.event_submission import EventSubmission
from app.schemas.auth import Principal
from app.schemas.submission import EventEditProposal, SubmissionCreate
from app.services.event_service import (
    ensure_children_allow_rank,
    ensure_date_order,
    ensure_parent_allows_rank,
    get_event,
)

# Перечень колонок полного снимка исторического события в буферной таблице заявок
SNAPSHOT_FIELDS: Final[tuple[str, ...]] = (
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
)

# Обязательные поля снимка события, которые не могут принимать значение NULL
_REQUIRED_SNAPSHOT_FIELDS: Final[frozenset[str]] = frozenset(
    {
        "title",
        "start_date",
        "category",
        "country_codes",
        "rank",
        "calendar_system",
    }
)


def _canonicalize_country_codes(codes: Sequence[str] | None) -> list[str]:
    """
    Приводит последовательность кодов стран к каноническому виду:
    подставляет список со значением по умолчанию при None, удаляет дубликаты
    и возвращает новый список строк, отсортированный в алфавитном порядке ASCII.
    """
    if codes is None:
        return [DEFAULT_COUNTRY_CODE]
    return sorted(set(codes))


def _require_user_id(principal: Principal) -> int:
    """
    Извлекает идентификатор аутентифицированного пользователя из контекста Principal.
    При обращении неаутентифицированного гостя выбрасывает AuthenticationError (401).
    """
    if not principal.is_authenticated or principal.user_id is None:
        raise AuthenticationError()
    return principal.user_id


async def _ensure_pending_limit_not_exceeded(
    session: AsyncSession,
    author_id: int,
) -> None:
    """
    Проверяет, что количество активных ожидающих проверки заявок автора
    не достигло предельного порога MAX_PENDING_SUBMISSIONS_PER_USER.
    """
    pending_count = await count_submissions_by_author(
        session,
        author_id=author_id,
        status=SubmissionStatus.PENDING.value,
    )
    if pending_count >= MAX_PENDING_SUBMISSIONS_PER_USER:
        raise SubmissionLimitExceededError(MAX_PENDING_SUBMISSIONS_PER_USER)


async def create_new_event_submission(
    session: AsyncSession,
    principal: Principal,
    data: SubmissionCreate,
) -> EventSubmission:
    """
    Создает буферную заявку на добавление нового исторического события (operation='create').

    Проверяет квоту ожидающих заявок автора, хронологический порядок дат и допустимость
    привязки к одобренному родительскому событию, после чего сохраняет полный снимок
    предлагаемого события в таблицу event_submissions со статусом pending.
    """
    author_id = _require_user_id(principal)
    await _ensure_pending_limit_not_exceeded(session, author_id)

    # Доменная проверка хронологического порядка границ интервала
    ensure_date_order(data.start_date, data.end_date)

    # Проверка существования одобренного родителя и иерархии рангов при наличии parent_id
    if data.parent_id is not None:
        await ensure_parent_allows_rank(
            session,
            parent_id=data.parent_id,
            rank=data.rank,
        )

    # Сериализация входной модели в JSON-совместимые примитивы и канонизация кодов стран
    dumped = data.model_dump(mode="json")
    snapshot = {field: dumped[field] for field in SNAPSHOT_FIELDS}
    snapshot["country_codes"] = _canonicalize_country_codes(snapshot.get("country_codes"))

    values: dict[str, Any] = {
        **snapshot,
        "operation": SubmissionOperation.CREATE.value,
        "status": SubmissionStatus.PENDING.value,
        "author_id": author_id,
    }
    return await create_submission(session, values)


async def create_event_edit_submission(
    session: AsyncSession,
    principal: Principal,
    event_id: int,
    data: EventEditProposal,
) -> EventSubmission:
    """
    Создает буферную заявку на редактирование существующего одобренного события (operation='update').

    Проверяет существование и одобренный статус целевого события, сверяет версию
    base_updated_at для оптимистической блокировки, исключает дублирование активной
    заявки того же автора, формирует объединенный снимок изменений и проверяет
    отсутствие холостых правок и нарушений иерархии дерева событий.
    """
    author_id = _require_user_id(principal)

    # 1. Загрузка целевого события строго со статусом approved (иначе 404 EventNotFoundError)
    event = await get_event(session, event_id, require_approved=True)

    # 2. Проверка оптимистической блокировки по метке последнего обновления
    if event.updated_at != data.base_updated_at:
        raise StaleEventVersionError(event_id)

    # 3. Проверка отсутствия другой ожидающей заявки этого же автора на данное событие
    existing = await get_pending_update_submission(
        session,
        author_id=author_id,
        event_id=event_id,
        pending_status=SubmissionStatus.PENDING.value,
    )
    if existing is not None:
        raise DuplicatePendingSubmissionError(event_id)

    # 4. Проверка общего лимита ожидающих модерации заявок пользователя
    await _ensure_pending_limit_not_exceeded(session, author_id)

    # 5. Сборка текущего снимка с канонизацией стран и наложение явно переданных полей
    current_snapshot: dict[str, Any] = {
        field: getattr(event, field, None) for field in SNAPSHOT_FIELDS
    }
    current_snapshot["country_codes"] = _canonicalize_country_codes(
        getattr(event, "country_codes", None)
    )
    proposed_fields = (data.model_fields_set - {"base_updated_at"}) & set(SNAPSHOT_FIELDS)
    proposed_values = data.model_dump(mode="json", include=proposed_fields)

    # Защита обязательных колонок снимка от сброса в NULL
    for req_field in _REQUIRED_SNAPSHOT_FIELDS & proposed_fields:
        if proposed_values.get(req_field) is None:
            raise DomainError(f"Обязательное поле '{req_field}' не может быть сброшено в null.")

    snapshot: dict[str, Any] = {**current_snapshot, **proposed_values}
    snapshot["country_codes"] = _canonicalize_country_codes(snapshot.get("country_codes"))

    # 6. Отклонение заявки, если итоговый снимок идентичен текущему состоянию события
    if snapshot == current_snapshot:
        raise NoChangesProposedError()

    # 7. Доменные проверки целостности дат и иерархии рангов итогового снимка
    ensure_date_order(snapshot["start_date"], snapshot["end_date"])

    target_rank = EventRank(snapshot["rank"])
    rank_changed = snapshot["rank"] != event.rank
    parent_changed = snapshot["parent_id"] != event.parent_id

    if (rank_changed or parent_changed) and snapshot["parent_id"] is not None:
        await ensure_parent_allows_rank(
            session,
            parent_id=snapshot["parent_id"],
            rank=target_rank,
            event_id=event_id,
        )

    if rank_changed:
        await ensure_children_allow_rank(
            session,
            event_id=event_id,
            rank=target_rank,
        )

    # 8. Сохранение теневой копии в буферную таблицу с защитой от гонки уникального индекса
    values: dict[str, Any] = {
        **snapshot,
        "operation": SubmissionOperation.UPDATE.value,
        "status": SubmissionStatus.PENDING.value,
        "author_id": author_id,
        "event_id": event.id,
        "base_updated_at": event.updated_at,
    }
    try:
        return await create_submission(session, values)
    except IntegrityError as exc:
        raise DuplicatePendingSubmissionError(event_id) from exc


async def list_own_submissions(
    session: AsyncSession,
    principal: Principal,
    status: SubmissionStatus | None = None,
    skip: int = 0,
    limit: int = 20,
) -> tuple[Sequence[EventSubmission], int]:
    """
    Возвращает страницу собственных заявок текущего пользователя и их общее количество
    с опциональной фильтрацией по статусу рассмотрения.
    """
    author_id = _require_user_id(principal)
    status_filter = status.value if status is not None else None

    items = await list_submissions_by_author(
        session,
        author_id=author_id,
        status=status_filter,
        skip=skip,
        limit=limit,
    )
    total = await count_submissions_by_author(
        session,
        author_id=author_id,
        status=status_filter,
    )
    return items, total


async def get_submission_for_principal(
    session: AsyncSession,
    principal: Principal,
    submission_id: int,
) -> EventSubmission:
    """
    Возвращает заявку по первичному ключу с проверкой прав доступа.

    Просмотр разрешен автору заявки и администратору. Для всех остальных субъектов
    возвращается то же исключение SubmissionNotFoundError (404), что и для несуществующей
    записи, исключая раскрытие факта существования чужих заявок.
    """
    submission = await get_submission_by_id(session, submission_id)
    if submission is None:
        raise SubmissionNotFoundError(submission_id)

    if principal.is_admin or (
        principal.is_authenticated and principal.user_id == submission.author_id
    ):
        return submission

    raise SubmissionNotFoundError(submission_id)


async def withdraw_submission(
    session: AsyncSession,
    principal: Principal,
    submission_id: int,
) -> EventSubmission:
    """
    Переводит ожидающую рассмотрения заявку в статус withdrawn по запросу ее автора.

    Отозвать заявку может исключительно ее автор и только из статуса pending.
    Посторонние пользователи получают 404 (SubmissionNotFoundError), а попытка отзыва
    чужой заявки администратором или повторного отзыва уже обработанной заявки
    отклоняется с ошибкой состояния SubmissionStateError (409).
    """
    submission = await get_submission_by_id(session, submission_id)
    if submission is None:
        raise SubmissionNotFoundError(submission_id)

    if not principal.is_authenticated or principal.user_id != submission.author_id:
        if principal.is_admin:
            raise SubmissionStateError("Отозвать заявку может только ее автор.")
        raise SubmissionNotFoundError(submission_id)

    if submission.status != SubmissionStatus.PENDING.value:
        raise SubmissionStateError()

    return await update_submission_fields(
        session,
        submission,
        {"status": SubmissionStatus.WITHDRAWN.value},
    )


# Явное декларирование публичного интерфейса модуля в строгом алфавитном порядке
__all__: list[str] = [
    "SNAPSHOT_FIELDS",
    "create_event_edit_submission",
    "create_new_event_submission",
    "get_submission_for_principal",
    "list_own_submissions",
    "withdraw_submission",
]
