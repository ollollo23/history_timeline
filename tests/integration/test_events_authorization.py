"""
Сквозные интеграционные тесты ролевой авторизации для эндпоинтов исторических событий
(/api/v1/events) на базе PostgreSQL 18.
Проверяют запрет модифицирующих операций (POST, PATCH, DELETE) для неаутентифицированных
гостей (401 Unauthorized с заголовком WWW-Authenticate: Bearer) и обычных пользователей
(403 Forbidden) при сохранении неизменности таблицы events, разрешают полный цикл записи
администраторам (201, 200, 204) и подтверждают публичную доступность всех GET-маршрутов.
"""

from typing import Any

import pytest
from fastapi import status
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.enums import CalendarSystem, EventCategory, EventRank, EventStatus
from app.models.event import Event


async def _seed_approved_event(
    db_session: AsyncSession,
    *,
    title: str = "Одобренное историческое событие",
    start_date: int = -315619200,
    end_date: int | None = -1,
    category: str = EventCategory.SCIENCE.value,
    rank: str = EventRank.DECADE.value,
    parent_id: int | None = None,
    description: str | None = "Исходное описание",
) -> Event:
    """
    Создает одобренную запись исторического события в текущей транзакционной сессии
    и выполняет flush/refresh для получения первичного ключа и серверных метаданных.
    """
    event = Event(
        title=title,
        description=description,
        start_date=start_date,
        end_date=end_date,
        category=category,
        rank=rank,
        parent_id=parent_id,
        source="Архивный источник",
        calendar_system=CalendarSystem.GREGORIAN_PROLEPTIC.value,
        media_payload=None,
        status=EventStatus.APPROVED.value,
    )
    db_session.add(event)
    await db_session.flush()
    await db_session.refresh(event)
    return event


async def _count_events(db_session: AsyncSession) -> int:
    """
    Возвращает общее количество записей в таблице events в рамках текущей транзакции.
    """
    result = await db_session.execute(select(func.count(Event.id)))
    return int(result.scalar_one())


def _build_event_create_payload(
    *,
    title: str = "Новое историческое событие",
    start_date: int = 1000,
    category: str = EventCategory.SCIENCE.value,
    rank: str = EventRank.YEAR.value,
) -> dict[str, Any]:
    """
    Формирует валидный словарь входных данных для создания события через POST /api/v1/events/.
    """
    return {
        "title": title,
        "description": "Описание тестового события.",
        "start_date": start_date,
        "category": category,
        "rank": rank,
    }


@pytest.mark.integration
async def test_events_write_endpoints_reject_guest_with_401(
    guest_client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """
    Проверяет, что анонимные запросы к модифицирующим маршрутам POST, PATCH и DELETE
    ресурса /api/v1/events отклоняются со статусом 401 Unauthorized, возвращают заголовок
    WWW-Authenticate: Bearer и не изменяют состояние таблицы events в базе данных.
    """
    original_title = "Одобренное историческое событие"
    target = await _seed_approved_event(db_session, title=original_title)
    initial_count = await _count_events(db_session)

    # 1. Попытка создания события гостем -> 401 Unauthorized
    post_resp = await guest_client.post(
        "/api/v1/events/",
        json=_build_event_create_payload(title="Попытка создания гостем"),
    )
    assert post_resp.status_code == status.HTTP_401_UNAUTHORIZED
    assert post_resp.headers.get("www-authenticate") == "Bearer"

    # 2. Попытка частичного обновления события гостем -> 401 Unauthorized
    patch_resp = await guest_client.patch(
        f"/api/v1/events/{target.id}",
        json={"title": "Попытка правки гостем"},
    )
    assert patch_resp.status_code == status.HTTP_401_UNAUTHORIZED
    assert patch_resp.headers.get("www-authenticate") == "Bearer"

    # 3. Попытка удаления события гостем -> 401 Unauthorized
    delete_resp = await guest_client.delete(f"/api/v1/events/{target.id}")
    assert delete_resp.status_code == status.HTTP_401_UNAUTHORIZED
    assert delete_resp.headers.get("www-authenticate") == "Bearer"

    # 4. Подтверждение полной неизменности таблицы events в PostgreSQL
    await db_session.refresh(target)
    assert await _count_events(db_session) == initial_count
    assert target.title == original_title


@pytest.mark.integration
async def test_events_write_endpoints_reject_regular_user_with_403(
    guest_client: AsyncClient,
    db_session: AsyncSession,
    user_headers: dict[str, str],
) -> None:
    """
    Проверяет, что запросы аутентифицированного пользователя с ролью user к прямым
    модифицирующим маршрутам POST, PATCH и DELETE ресурса /api/v1/events отклоняются
    со статусом 403 Forbidden без изменения записей в таблице events.
    """
    original_title = "Одобренное историческое событие"
    target = await _seed_approved_event(db_session, title=original_title)
    initial_count = await _count_events(db_session)

    # 1. Попытка прямого создания события обычным пользователем -> 403 Forbidden
    post_resp = await guest_client.post(
        "/api/v1/events/",
        json=_build_event_create_payload(title="Попытка создания пользователем"),
        headers=user_headers,
    )
    assert post_resp.status_code == status.HTTP_403_FORBIDDEN

    # 2. Попытка прямого обновления события обычным пользователем -> 403 Forbidden
    patch_resp = await guest_client.patch(
        f"/api/v1/events/{target.id}",
        json={"title": "Попытка правки пользователем"},
        headers=user_headers,
    )
    assert patch_resp.status_code == status.HTTP_403_FORBIDDEN

    # 3. Попытка удаления события обычным пользователем -> 403 Forbidden
    delete_resp = await guest_client.delete(
        f"/api/v1/events/{target.id}",
        headers=user_headers,
    )
    assert delete_resp.status_code == status.HTTP_403_FORBIDDEN

    # 4. Подтверждение полной неизменности таблицы events в PostgreSQL
    await db_session.refresh(target)
    assert await _count_events(db_session) == initial_count
    assert target.title == original_title


@pytest.mark.integration
async def test_events_write_endpoints_allow_admin_201_200_204(
    guest_client: AsyncClient,
    db_session: AsyncSession,
    admin_headers: dict[str, str],
) -> None:
    """
    Проверяет полный жизненный цикл прямого управления событиями от имени администратора:
    создание (201 Created), обновление (200 OK) и удаление (204 No Content) с последующим
    подтверждением отсутствия записи в БД и возвратом 404 Not Found при чтении.
    """
    initial_count = await _count_events(db_session)

    # 1. Создание нового события администратором -> 201 Created
    create_resp = await guest_client.post(
        "/api/v1/events/",
        json=_build_event_create_payload(
            title="Событие администратора",
            start_date=1000,
            category=EventCategory.SCIENCE.value,
            rank=EventRank.YEAR.value,
        ),
        headers=admin_headers,
    )
    assert create_resp.status_code == status.HTTP_201_CREATED
    created_data = create_resp.json()
    created_id = created_data["id"]
    assert created_data["title"] == "Событие администратора"
    assert await _count_events(db_session) == initial_count + 1

    # 2. Частичное обновление события администратором -> 200 OK
    patch_resp = await guest_client.patch(
        f"/api/v1/events/{created_id}",
        json={"title": "Обновленное событие администратора"},
        headers=admin_headers,
    )
    assert patch_resp.status_code == status.HTTP_200_OK
    assert patch_resp.json()["title"] == "Обновленное событие администратора"

    # 3. Удаление события администратором -> 204 No Content
    delete_resp = await guest_client.delete(
        f"/api/v1/events/{created_id}",
        headers=admin_headers,
    )
    assert delete_resp.status_code == status.HTTP_204_NO_CONTENT
    assert await _count_events(db_session) == initial_count

    # 4. Проверка недоступности удаленного события по публичному GET -> 404 Not Found
    get_deleted_resp = await guest_client.get(f"/api/v1/events/{created_id}")
    assert get_deleted_resp.status_code == status.HTTP_404_NOT_FOUND


@pytest.mark.integration
async def test_events_get_endpoints_accessible_to_guest(
    guest_client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """
    Проверяет публичную доступность всех четырех GET-маршрутов чтения событий
    (/, /range, /{event_id}, /{event_id}/children) для неаутентифицированного гостя.
    """
    parent = await _seed_approved_event(
        db_session,
        title="Родительское событие",
        start_date=-5000,
        end_date=5000,
        rank=EventRank.CENTURY.value,
    )
    child = await _seed_approved_event(
        db_session,
        title="Дочернее событие",
        start_date=-1000,
        end_date=1000,
        rank=EventRank.DECADE.value,
        parent_id=parent.id,
    )

    # 1. Общий список событий GET /api/v1/events/
    list_resp = await guest_client.get("/api/v1/events/")
    assert list_resp.status_code == status.HTTP_200_OK
    listed_ids = {item["id"] for item in list_resp.json()}
    assert {parent.id, child.id}.issubset(listed_ids)

    # 2. Интервальная выборка GET /api/v1/events/range
    range_resp = await guest_client.get(
        "/api/v1/events/range",
        params={"from_date": -6000, "to_date": 6000},
    )
    assert range_resp.status_code == status.HTTP_200_OK
    ranged_ids = {item["id"] for item in range_resp.json()}
    assert {parent.id, child.id}.issubset(ranged_ids)

    # 3. Карточка конкретного события GET /api/v1/events/{parent.id}
    detail_resp = await guest_client.get(f"/api/v1/events/{parent.id}")
    assert detail_resp.status_code == status.HTTP_200_OK
    detail_data = detail_resp.json()
    assert detail_data["id"] == parent.id
    assert detail_data["title"] == "Родительское событие"

    # 4. Список одобренных дочерних событий GET /api/v1/events/{parent.id}/children
    children_resp = await guest_client.get(f"/api/v1/events/{parent.id}/children")
    assert children_resp.status_code == status.HTTP_200_OK
    children_data = children_resp.json()
    assert children_data["total"] == 1
    assert len(children_data["items"]) == 1
    assert children_data["items"][0]["id"] == child.id
