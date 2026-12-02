"""
Сквозные интеграционные тесты контура пользовательских заявок (/api/v1/submissions
и /api/v1/events/{event_id}/submissions) на базе PostgreSQL 18.
Проверяют создание заявок на новые события и правки опубликованных событий,
изоляцию публичной таблицы events до модерации, оптимистическую блокировку версий,
квоты ожидающих заявок, фильтрацию и пагинацию личного кабинета, контроль доступа
к чужим заявкам, отзыв заявок и аппаратное CHECK-ограничение целостности в БД.
"""

from datetime import timedelta
from typing import Any

import pytest
from fastapi import status
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

import app.services.submission_service as submission_service_mod
from app.core.enums import (
    CalendarSystem,
    EventCategory,
    EventRank,
    EventStatus,
    SubmissionOperation,
    SubmissionStatus,
)
from app.models.event import Event
from app.models.event_submission import EventSubmission
from app.models.user import User


async def _create_db_event(
    db_session: AsyncSession,
    *,
    title: str = "Базовое событие",
    start_date: int = -315619200,
    end_date: int | None = -1,
    category: str = EventCategory.SCIENCE.value,
    rank: str = EventRank.DECADE.value,
    parent_id: int | None = None,
    event_status: str = EventStatus.APPROVED.value,
    description: str | None = "Исходное описание",
    source: str | None = "Архивный источник",
    media_payload: list[dict[str, Any]] | None = None,
) -> Event:
    """
    Создает запись исторического события в текущей транзакционной сессии db_session
    и выполняет flush/refresh для получения серверных значений id и updated_at.
    """
    event = Event(
        title=title,
        description=description,
        start_date=start_date,
        end_date=end_date,
        category=category,
        rank=rank,
        parent_id=parent_id,
        source=source,
        calendar_system=CalendarSystem.GREGORIAN_PROLEPTIC.value,
        media_payload=media_payload,
        status=event_status,
    )
    db_session.add(event)
    await db_session.flush()
    await db_session.refresh(event)
    return event


async def _count_events(db_session: AsyncSession) -> int:
    """
    Возвращает текущее количество записей в публичной таблице events.
    """
    result = await db_session.execute(select(func.count(Event.id)))
    return int(result.scalar_one())


def _build_new_event_payload(
    *,
    title: str = "Запуск первого искусственного спутника Земли",
    start_date: int = -386380800,
    end_date: int | None = -386294400,
    category: str = EventCategory.SCIENCE.value,
    rank: str = EventRank.DAY.value,
    parent_id: int | None = None,
    media_payload: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """
    Формирует валидный словарь входных данных для создания заявки на новое событие.
    """
    payload: dict[str, Any] = {
        "title": title,
        "description": "Историческое описание события для буфера модерации.",
        "start_date": start_date,
        "end_date": end_date,
        "category": category,
        "rank": rank,
        "parent_id": parent_id,
        "source": "Архивный справочник",
    }
    if media_payload is not None:
        payload["media_payload"] = media_payload
    return payload


@pytest.mark.integration
async def test_create_new_event_submission_success_and_events_table_untouched(
    guest_client: AsyncClient,
    db_session: AsyncSession,
    regular_user: User,
    user_headers: dict[str, str],
) -> None:
    """
    Проверяет успешное создание пользовательской заявки на добавление нового события:
    возврат статуса 201 Created, заголовка Location, корректного снимка полей
    со статусом pending и полную неизменность публичной таблицы events.
    """
    before_count = await _count_events(db_session)

    payload = _build_new_event_payload(
        media_payload=[
            {
                "media_type": "image",
                "url": "https://example.com/sputnik-1.jpg",
                "title": "Спутник-1",
            }
        ],
    )

    response = await guest_client.post(
        "/api/v1/submissions/",
        json=payload,
        headers=user_headers,
    )

    assert response.status_code == status.HTTP_201_CREATED
    body = response.json()

    assert response.headers["location"] == f"/api/v1/submissions/{body['id']}"
    assert body["status"] == SubmissionStatus.PENDING.value
    assert body["operation"] == SubmissionOperation.CREATE.value
    assert body["author_id"] == regular_user.id
    assert body["event_id"] is None
    assert body["base_updated_at"] is None
    assert body["title"] == payload["title"]

    assert await _count_events(db_session) == before_count


@pytest.mark.integration
async def test_create_submission_requires_authentication_401(
    guest_client: AsyncClient,
) -> None:
    """
    Проверяет отклонение анонимного запроса на создание заявки со статусом 401 Unauthorized
    и заголовком WWW-Authenticate: Bearer.
    """
    response = await guest_client.post(
        "/api/v1/submissions/",
        json=_build_new_event_payload(),
    )

    assert response.status_code == status.HTTP_401_UNAUTHORIZED
    assert response.headers["www-authenticate"] == "Bearer"


@pytest.mark.integration
async def test_create_submission_validation_and_hierarchy_errors(
    guest_client: AsyncClient,
    db_session: AsyncSession,
    user_headers: dict[str, str],
) -> None:
    """
    Проверяет обработку ошибок целостности родителя (404 для pending и несуществующих ID),
    нарушения иерархии рангов детализации (400) и невалидных медиавложений (422).
    """
    pending_parent = await _create_db_event(
        db_session,
        title="Неодобренный родитель",
        rank=EventRank.CENTURY.value,
        event_status=EventStatus.PENDING.value,
    )
    approved_year_parent = await _create_db_event(
        db_session,
        title="Одобренный год",
        rank=EventRank.YEAR.value,
        event_status=EventStatus.APPROVED.value,
    )

    # Попытка привязки к неодобренному или несуществующему родительскому событию -> 404
    for invalid_parent_id in (pending_parent.id, 999_999_999):
        res_not_found = await guest_client.post(
            "/api/v1/submissions/",
            json=_build_new_event_payload(
                parent_id=invalid_parent_id,
                rank=EventRank.MONTH.value,
            ),
            headers=user_headers,
        )
        assert res_not_found.status_code == status.HTTP_404_NOT_FOUND

    # Попытка создать событие более крупного или равного ранга при родителе YEAR -> 400
    for invalid_rank in (EventRank.CENTURY.value, EventRank.YEAR.value):
        res_bad_rank = await guest_client.post(
            "/api/v1/submissions/",
            json=_build_new_event_payload(
                parent_id=approved_year_parent.id,
                rank=invalid_rank,
            ),
            headers=user_headers,
        )
        assert res_bad_rank.status_code == status.HTTP_400_BAD_REQUEST

    # Недоверенный видеохостинг и управляющий символ перевода строки в URL -> 422
    invalid_media_cases = [
        [{"media_type": "video", "url": "https://untrusted-video.example.org/clip.mp4"}],
        [{"media_type": "image", "url": "https://example.com/photo\n.jpg"}],
    ]
    for bad_media in invalid_media_cases:
        res_unprocessable = await guest_client.post(
            "/api/v1/submissions/",
            json=_build_new_event_payload(media_payload=bad_media),
            headers=user_headers,
        )
        assert res_unprocessable.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT


@pytest.mark.integration
async def test_create_edit_submission_copies_unmodified_fields_and_preserves_event(
    guest_client: AsyncClient,
    db_session: AsyncSession,
    regular_user: User,
    user_headers: dict[str, str],
) -> None:
    """
    Проверяет создание заявки на редактирование существующего одобренного события:
    формирование полного снимка с копированием всех неизмененных полей из оригинала,
    сохранение базовой версии base_updated_at и полную неизменность записи в таблице events.
    """
    parent_event = await _create_db_event(
        db_session,
        title="Двадцатый век",
        start_date=-2208988800,
        end_date=946684799,
        category=EventCategory.POLITICS.value,
        rank=EventRank.CENTURY.value,
    )
    initial_media: list[dict[str, Any]] = [
        {
            "media_type": "image",
            "url": "https://example.com/archive-photo.jpg",
            "title": "Архивный снимок",
            "provider": None,
            "embed_url": None,
        }
    ]
    target = await _create_db_event(
        db_session,
        title="Космическая гонка 1960-х",
        description="Исходное описание события",
        start_date=-315619200,
        end_date=-1,
        category=EventCategory.SCIENCE.value,
        rank=EventRank.DECADE.value,
        parent_id=parent_event.id,
        source="Энциклопедия истории техники",
        media_payload=initial_media,
    )

    original_title = target.title
    original_description = target.description
    original_start_date = target.start_date
    original_end_date = target.end_date
    original_category = target.category
    original_rank = target.rank
    original_parent_id = target.parent_id
    original_source = target.source
    original_calendar = target.calendar_system
    original_updated_at = target.updated_at
    before_count = await _count_events(db_session)

    response = await guest_client.post(
        f"/api/v1/events/{target.id}/submissions",
        json={
            "base_updated_at": target.updated_at.isoformat(),
            "description": "Уточненное описание события",
        },
        headers=user_headers,
    )

    assert response.status_code == status.HTTP_201_CREATED
    body = response.json()

    assert body["operation"] == SubmissionOperation.UPDATE.value
    assert body["status"] == SubmissionStatus.PENDING.value
    assert body["event_id"] == target.id
    assert body["author_id"] == regular_user.id
    assert body["description"] == "Уточненное описание события"
    assert body["title"] == original_title
    assert body["start_date"] == original_start_date
    assert body["end_date"] == original_end_date
    assert body["category"] == original_category
    assert body["rank"] == original_rank
    assert body["parent_id"] == original_parent_id
    assert body["source"] == original_source
    assert body["calendar_system"] == original_calendar
    assert body["media_payload"] == initial_media

    db_submission = await db_session.get(EventSubmission, body["id"])
    assert db_submission is not None
    assert db_submission.description == "Уточненное описание события"
    assert db_submission.title == original_title
    assert db_submission.start_date == original_start_date
    assert db_submission.end_date == original_end_date
    assert db_submission.category == original_category
    assert db_submission.rank == original_rank
    assert db_submission.parent_id == original_parent_id
    assert db_submission.source == original_source
    assert db_submission.calendar_system == original_calendar
    assert db_submission.media_payload == initial_media

    await db_session.refresh(target)
    assert target.description == original_description
    assert target.updated_at == original_updated_at
    assert await _count_events(db_session) == before_count


@pytest.mark.integration
async def test_create_edit_submission_domain_errors(
    guest_client: AsyncClient,
    db_session: AsyncSession,
    user_headers: dict[str, str],
    second_user_headers: dict[str, str],
) -> None:
    """
    Проверяет доменные ограничения при предложении правки к событию:
    оптимистическую блокировку по base_updated_at (409), отклонение холостой правки (400),
    блокировку дублирующей pending-заявки от того же автора (409) при допуске другого автора (201),
    отказ для pending/несуществующих событий (404) и конфликт ранга с дочерними событиями (400).
    """
    parent = await _create_db_event(
        db_session,
        title="Родительский век",
        start_date=-2208988800,
        end_date=946684799,
        rank=EventRank.CENTURY.value,
    )
    child = await _create_db_event(
        db_session,
        title="Дочернее десятилетие",
        start_date=-315619200,
        end_date=-1,
        rank=EventRank.DECADE.value,
        parent_id=parent.id,
    )
    pending_event = await _create_db_event(
        db_session,
        title="Неопубликованное событие",
        event_status=EventStatus.PENDING.value,
    )

    # 1. Устаревшая временная метка base_updated_at -> 409 Conflict
    stale_ts = (child.updated_at - timedelta(seconds=1)).isoformat()
    stale_response = await guest_client.post(
        f"/api/v1/events/{child.id}/submissions",
        json={
            "base_updated_at": stale_ts,
            "title": "Обновленный заголовок",
        },
        headers=user_headers,
    )
    assert stale_response.status_code == status.HTTP_409_CONFLICT

    # 2. Отсутствие фактических изменений относительно текущего состояния -> 400 Bad Request
    noop_response = await guest_client.post(
        f"/api/v1/events/{child.id}/submissions",
        json={
            "base_updated_at": child.updated_at.isoformat(),
            "title": child.title,
        },
        headers=user_headers,
    )
    assert noop_response.status_code == status.HTTP_400_BAD_REQUEST

    # 3. Первая правка первого пользователя -> 201, дубликат того же пользователя -> 409,
    #    независимая правка второго пользователя к тому же событию -> 201
    first_user_edit = await guest_client.post(
        f"/api/v1/events/{child.id}/submissions",
        json={
            "base_updated_at": child.updated_at.isoformat(),
            "title": "Вариант названия от первого пользователя",
        },
        headers=user_headers,
    )
    assert first_user_edit.status_code == status.HTTP_201_CREATED

    duplicate_user_edit = await guest_client.post(
        f"/api/v1/events/{child.id}/submissions",
        json={
            "base_updated_at": child.updated_at.isoformat(),
            "title": "Вторая попытка первого пользователя",
        },
        headers=user_headers,
    )
    assert duplicate_user_edit.status_code == status.HTTP_409_CONFLICT

    second_user_edit = await guest_client.post(
        f"/api/v1/events/{child.id}/submissions",
        json={
            "base_updated_at": child.updated_at.isoformat(),
            "title": "Вариант названия от второго пользователя",
        },
        headers=second_user_headers,
    )
    assert second_user_edit.status_code == status.HTTP_201_CREATED

    # 4. Неодобренное или несуществующее событие -> 404 Not Found
    for missing_id in (pending_event.id, 999_999_999):
        missing_response = await guest_client.post(
            f"/api/v1/events/{missing_id}/submissions",
            json={
                "base_updated_at": child.updated_at.isoformat(),
                "title": "Правка недоступного события",
            },
            headers=user_headers,
        )
        assert missing_response.status_code == status.HTTP_404_NOT_FOUND

    # 5. Сужение ранга родителя до YEAR при наличии одобренного ребенка DECADE -> 400
    rank_conflict_response = await guest_client.post(
        f"/api/v1/events/{parent.id}/submissions",
        json={
            "base_updated_at": parent.updated_at.isoformat(),
            "rank": EventRank.YEAR.value,
        },
        headers=user_headers,
    )
    assert rank_conflict_response.status_code == status.HTTP_400_BAD_REQUEST


@pytest.mark.integration
async def test_pending_submissions_limit_excludes_withdrawn(
    guest_client: AsyncClient,
    user_headers: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    Проверяет квоту на максимальное число одновременно ожидающих заявок пользователя
    и подтверждает, что отозванные заявки (status='withdrawn') освобождают квоту.
    """
    monkeypatch.setattr(submission_service_mod, "MAX_PENDING_SUBMISSIONS_PER_USER", 2)

    res_1 = await guest_client.post(
        "/api/v1/submissions/",
        json=_build_new_event_payload(title="Заявка 1", start_date=1000, end_date=2000),
        headers=user_headers,
    )
    assert res_1.status_code == status.HTTP_201_CREATED
    first_id = res_1.json()["id"]

    res_2 = await guest_client.post(
        "/api/v1/submissions/",
        json=_build_new_event_payload(title="Заявка 2", start_date=3000, end_date=4000),
        headers=user_headers,
    )
    assert res_2.status_code == status.HTTP_201_CREATED

    # Превышение лимита в 2 активные заявки возвращает 409 Conflict
    res_3_blocked = await guest_client.post(
        "/api/v1/submissions/",
        json=_build_new_event_payload(title="Заявка 3", start_date=5000, end_date=6000),
        headers=user_headers,
    )
    assert res_3_blocked.status_code == status.HTTP_409_CONFLICT

    # Отзыв первой заявки освобождает слот в квоте
    withdraw_res = await guest_client.post(
        f"/api/v1/submissions/{first_id}/withdraw",
        headers=user_headers,
    )
    assert withdraw_res.status_code == status.HTTP_200_OK
    assert withdraw_res.json()["status"] == SubmissionStatus.WITHDRAWN.value

    # Повторная отправка третьей заявки теперь проходит успешно
    res_3_allowed = await guest_client.post(
        "/api/v1/submissions/",
        json=_build_new_event_payload(title="Заявка 3", start_date=5000, end_date=6000),
        headers=user_headers,
    )
    assert res_3_allowed.status_code == status.HTTP_201_CREATED


@pytest.mark.integration
async def test_list_own_submissions_filtering_sorting_and_pagination(
    guest_client: AsyncClient,
    user_headers: dict[str, str],
    second_user_headers: dict[str, str],
) -> None:
    """
    Проверяет работу личного кабинета GET /api/v1/submissions/me:
    изоляцию от заявок других пользователей, сортировку от новых к старым,
    фильтрацию по параметру status и пагинацию skip/limit.
    """
    sub_1 = (
        await guest_client.post(
            "/api/v1/submissions/",
            json=_build_new_event_payload(title="Первая заявка", start_date=100, end_date=200),
            headers=user_headers,
        )
    ).json()
    sub_2 = (
        await guest_client.post(
            "/api/v1/submissions/",
            json=_build_new_event_payload(title="Вторая заявка", start_date=300, end_date=400),
            headers=user_headers,
        )
    ).json()
    sub_3 = (
        await guest_client.post(
            "/api/v1/submissions/",
            json=_build_new_event_payload(title="Третья заявка", start_date=500, end_date=600),
            headers=user_headers,
        )
    ).json()
    other_sub = (
        await guest_client.post(
            "/api/v1/submissions/",
            json=_build_new_event_payload(title="Чужая заявка", start_date=700, end_date=800),
            headers=second_user_headers,
        )
    ).json()

    withdraw_res = await guest_client.post(
        f"/api/v1/submissions/{sub_1['id']}/withdraw",
        headers=user_headers,
    )
    assert withdraw_res.status_code == status.HTTP_200_OK

    # Полный список собственных заявок без фильтров
    all_res = await guest_client.get("/api/v1/submissions/me", headers=user_headers)
    assert all_res.status_code == status.HTTP_200_OK
    all_data = all_res.json()
    assert all_data["total"] == 3
    all_ids = [item["id"] for item in all_data["items"]]
    assert other_sub["id"] not in all_ids
    assert all_ids == [sub_3["id"], sub_2["id"], sub_1["id"]]

    # Фильтрация по статусу pending
    pending_res = await guest_client.get(
        "/api/v1/submissions/me",
        params={"status": SubmissionStatus.PENDING.value},
        headers=user_headers,
    )
    assert pending_res.status_code == status.HTTP_200_OK
    pending_data = pending_res.json()
    assert pending_data["total"] == 2
    assert [item["id"] for item in pending_data["items"]] == [sub_3["id"], sub_2["id"]]

    # Фильтрация по статусу withdrawn
    withdrawn_res = await guest_client.get(
        "/api/v1/submissions/me",
        params={"status": SubmissionStatus.WITHDRAWN.value},
        headers=user_headers,
    )
    assert withdrawn_res.status_code == status.HTTP_200_OK
    withdrawn_data = withdrawn_res.json()
    assert withdrawn_data["total"] == 1
    assert [item["id"] for item in withdrawn_data["items"]] == [sub_1["id"]]

    # Пагинация поверх фильтрации status=pending
    page_res = await guest_client.get(
        "/api/v1/submissions/me",
        params={"status": SubmissionStatus.PENDING.value, "skip": 1, "limit": 1},
        headers=user_headers,
    )
    assert page_res.status_code == status.HTTP_200_OK
    page_data = page_res.json()
    assert page_data["total"] == 2
    assert page_data["skip"] == 1
    assert page_data["limit"] == 1
    assert [item["id"] for item in page_data["items"]] == [sub_2["id"]]


@pytest.mark.integration
async def test_get_submission_access_control_user_vs_admin(
    guest_client: AsyncClient,
    user_headers: dict[str, str],
    second_user_headers: dict[str, str],
    admin_headers: dict[str, str],
) -> None:
    """
    Проверяет разграничение доступа к детальной карточке заявки GET /api/v1/submissions/{id}:
    чужой пользователь получает 404 Not Found, а администратор — 200 OK.
    """
    create_res = await guest_client.post(
        "/api/v1/submissions/",
        json=_build_new_event_payload(title="Приватная заявка автора"),
        headers=user_headers,
    )
    assert create_res.status_code == status.HTTP_201_CREATED
    sub_id = create_res.json()["id"]

    other_user_res = await guest_client.get(
        f"/api/v1/submissions/{sub_id}",
        headers=second_user_headers,
    )
    assert other_user_res.status_code == status.HTTP_404_NOT_FOUND

    admin_res = await guest_client.get(
        f"/api/v1/submissions/{sub_id}",
        headers=admin_headers,
    )
    assert admin_res.status_code == status.HTTP_200_OK
    assert admin_res.json()["id"] == sub_id


@pytest.mark.integration
async def test_withdraw_submission_and_resubmit_edit_after_withdrawal(
    guest_client: AsyncClient,
    db_session: AsyncSession,
    user_headers: dict[str, str],
    second_user_headers: dict[str, str],
) -> None:
    """
    Проверяет отзыв ожидающей заявки автором: запрет отзыва чужой заявки (404),
    успешный перевод своей заявки в статус withdrawn (200), запрет повторного отзыва (409)
    и снятие частичного уникального ограничения на повторную подачу правки к тому же событию.
    """
    target = await _create_db_event(
        db_session,
        title="Событие для отзываемой правки",
    )

    create_edit_res = await guest_client.post(
        f"/api/v1/events/{target.id}/submissions",
        json={
            "base_updated_at": target.updated_at.isoformat(),
            "title": "Первое предложение правки",
        },
        headers=user_headers,
    )
    assert create_edit_res.status_code == status.HTTP_201_CREATED
    sub_id = create_edit_res.json()["id"]

    # Чужой пользователь не может отозвать заявку -> 404 Not Found
    foreign_withdraw = await guest_client.post(
        f"/api/v1/submissions/{sub_id}/withdraw",
        headers=second_user_headers,
    )
    assert foreign_withdraw.status_code == status.HTTP_404_NOT_FOUND

    # Автор отзывает свою ожидающую заявку -> 200 OK
    own_withdraw = await guest_client.post(
        f"/api/v1/submissions/{sub_id}/withdraw",
        headers=user_headers,
    )
    assert own_withdraw.status_code == status.HTTP_200_OK
    assert own_withdraw.json()["status"] == SubmissionStatus.WITHDRAWN.value

    # Повторный отзыв уже отозванной заявки -> 409 Conflict
    second_withdraw = await guest_client.post(
        f"/api/v1/submissions/{sub_id}/withdraw",
        headers=user_headers,
    )
    assert second_withdraw.status_code == status.HTTP_409_CONFLICT

    # После отзыва автор может подать новую правку к тому же событию -> 201 Created
    resubmit_res = await guest_client.post(
        f"/api/v1/events/{target.id}/submissions",
        json={
            "base_updated_at": target.updated_at.isoformat(),
            "title": "Повторное предложение правки после отзыва",
        },
        headers=user_headers,
    )
    assert resubmit_res.status_code == status.HTTP_201_CREATED


@pytest.mark.integration
async def test_db_check_constraint_rejects_update_submission_without_event_id(
    db_session: AsyncSession,
    regular_user: User,
) -> None:
    """
    Проверяет срабатывание аппаратного CHECK-ограничения целостности в PostgreSQL 18
    при попытке сохранить заявку операции update с пустым event_id (NULL).
    """
    invalid_submission = EventSubmission(
        operation=SubmissionOperation.UPDATE.value,
        event_id=None,
        base_updated_at=None,
        status=SubmissionStatus.PENDING.value,
        author_id=regular_user.id,
        title="Невалидная заявка на правку",
        start_date=1000,
        category=EventCategory.SCIENCE.value,
        rank=EventRank.YEAR.value,
        calendar_system=CalendarSystem.GREGORIAN_PROLEPTIC.value,
    )

    with pytest.raises(IntegrityError):
        async with db_session.begin_nested():
            db_session.add(invalid_submission)
            await db_session.flush()
