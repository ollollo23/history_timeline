"""
Маршрутизаторы HTTP-эндпоинтов для контура пользовательских заявок на создание
и редактирование исторических событий (буферная таблица event_submissions).
Экспортирует основной роутер коллекций заявок (router для префикса /api/v1/submissions)
и вложенный роутер предложений правок к опубликованным событиям
(event_submissions_router для префикса /api/v1/events).
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_user
from app.core.database.database import get_db
from app.core.enums import SubmissionStatus
from app.schemas.auth import Principal
from app.schemas.submission import (
    EventEditProposal,
    SubmissionCreate,
    SubmissionPage,
    SubmissionResponse,
)
from app.services.submission_service import (
    create_event_edit_submission,
    create_new_event_submission,
    get_submission_for_principal,
    list_own_submissions,
    withdraw_submission,
)

# Основной маршрутизатор для работы с коллекцией заявок (/api/v1/submissions)
router = APIRouter()

# Дополнительный маршрутизатор для вложенного ресурса правок событий (/api/v1/events)
event_submissions_router = APIRouter()


@router.post(
    "/",
    response_model=SubmissionResponse,
    status_code=status.HTTP_201_CREATED,
)
async def submit_new_event(
    payload: SubmissionCreate,
    response: Response,
    principal: Annotated[Principal, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(get_db)],
) -> SubmissionResponse:
    """
    Создает новую буферную заявку на добавление исторического события со статусом pending.

    Фиксирует транзакцию в базе данных, обновляет состояние ORM-объекта после commit,
    устанавливает заголовок Location с каноническим URI созданной заявки
    в соответствии с RFC 9110 и возвращает сериализованный снимок.
    """
    submission = await create_new_event_submission(session, principal, payload)
    await session.commit()
    # Асинхронная подгрузка серверных атрибутов после сброса состояния при commit
    await session.refresh(submission)

    response.headers["Location"] = f"/api/v1/submissions/{submission.id}"
    return SubmissionResponse.model_validate(submission)


@router.get(
    "/me",
    response_model=SubmissionPage,
    status_code=status.HTTP_200_OK,
)
async def list_my_submissions(
    principal: Annotated[Principal, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(get_db)],
    status_filter: Annotated[
        SubmissionStatus | None,
        Query(alias="status", description="Фильтр по статусу рассмотрения заявки."),
    ] = None,
    skip: Annotated[
        int,
        Query(ge=0, description="Смещение пагинации."),
    ] = 0,
    limit: Annotated[
        int,
        Query(ge=1, le=100, description="Максимальное число записей на странице."),
    ] = 20,
) -> SubmissionPage:
    """
    Возвращает пагинированный список собственных заявок текущего пользователя
    с опциональной фильтрацией по статусу рассмотрения.

    Объявлен строго выше маршрута /{submission_id}, чтобы сегмент пути 'me'
    не интерпретировался маршрутизатором как целочисленный идентификатор заявки.
    """
    items, total = await list_own_submissions(
        session,
        principal,
        status=status_filter,
        skip=skip,
        limit=limit,
    )
    return SubmissionPage(
        items=[SubmissionResponse.model_validate(item) for item in items],
        total=total,
        skip=skip,
        limit=limit,
    )


@router.get(
    "/{submission_id}",
    response_model=SubmissionResponse,
    status_code=status.HTTP_200_OK,
)
async def get_submission_details(
    submission_id: Annotated[
        int,
        Path(ge=1, description="Идентификатор заявки."),
    ],
    principal: Annotated[Principal, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(get_db)],
) -> SubmissionResponse:
    """
    Возвращает детальную информацию о заявке по ее первичному ключу.

    Доступ разрешен только автору заявки и администратору; для остальных субъектов
    возбуждается исключение 404 Not Found во избежание раскрытия чужих заявок.
    """
    submission = await get_submission_for_principal(session, principal, submission_id)
    return SubmissionResponse.model_validate(submission)


@router.post(
    "/{submission_id}/withdraw",
    response_model=SubmissionResponse,
    status_code=status.HTTP_200_OK,
)
async def withdraw_own_submission(
    submission_id: Annotated[
        int,
        Path(ge=1, description="Идентификатор отзываемой заявки."),
    ],
    principal: Annotated[Principal, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(get_db)],
) -> SubmissionResponse:
    """
    Переводит ожидающую рассмотрения заявку в статус withdrawn по запросу ее автора.
    """
    submission = await withdraw_submission(session, principal, submission_id)
    await session.commit()
    # Обновление вычисляемых на стороне PostgreSQL полей (включая updated_at) до валидации Pydantic
    await session.refresh(submission)
    return SubmissionResponse.model_validate(submission)


@event_submissions_router.post(
    "/{event_id}/submissions",
    response_model=SubmissionResponse,
    status_code=status.HTTP_201_CREATED,
)
async def propose_event_edit(
    event_id: Annotated[
        int,
        Path(ge=1, description="Идентификатор редактируемого события."),
    ],
    payload: EventEditProposal,
    response: Response,
    principal: Annotated[Principal, Depends(require_user)],
    session: Annotated[AsyncSession, Depends(get_db)],
) -> SubmissionResponse:
    """
    Создает буферную заявку на редактирование существующего опубликованного события.

    Проверяет версию события base_updated_at для оптимистической блокировки, сохраняет
    полный снимок предлагаемых изменений в таблицу event_submissions, фиксирует транзакцию,
    обновляет ORM-объект после commit и выставляет заголовок Location с адресом созданной заявки.
    """
    submission = await create_event_edit_submission(
        session,
        principal,
        event_id,
        payload,
    )
    await session.commit()
    # Асинхронная подгрузка серверных атрибутов после сброса состояния при commit
    await session.refresh(submission)

    response.headers["Location"] = f"/api/v1/submissions/{submission.id}"
    return SubmissionResponse.model_validate(submission)


# Явное декларирование публичного интерфейса модуля в строгом алфавитном порядке
__all__: list[str] = [
    "event_submissions_router",
    "get_submission_details",
    "list_my_submissions",
    "propose_event_edit",
    "router",
    "submit_new_event",
    "withdraw_own_submission",
]
