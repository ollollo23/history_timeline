"""
Интеграционные тесты чтения и валидации устаревших структур media_payload в PostgreSQL 18.
Проверяют устойчивость эндпоинтов чтения GET /events/{id} и GET /events/range к историческим данным
с использованием схемы MediaPayloadOut (HTTP 200 OK), а также строгое отклонение попыток записи
таких данных через POST /events/ и PATCH /events/{id} со статусом 422 Unprocessable Content.
"""

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.enums import CalendarSystem, EventCategory, EventRank, EventStatus
from app.models.event import Event

# Набор устаревших структур медиа-вложений, нарушающих строгие правила ввода MediaItem
LEGACY_MEDIA_PAYLOAD: list[dict[str, object]] = [
    {
        "media_type": "video",
        "url": "http://arbitrary-untrusted-host.org/stream/video.mp4",
        "title": "Устаревшее видео на произвольном хосте",
        "provider": "direct",
        "embed_url": "http://arbitrary-untrusted-host.org/embed/1",
        "legacy_extra_field": "should_be_ignored",
    },
    {
        "media_type": "audio",
        "url": "http://legacy-archive.example.org/lecture.mp3",
        "title": "Архивная аудиозапись по HTTP",
        "provider": "direct",
        "embed_url": None,
    },
    {
        "media_type": "video",
        "url": "https://www.youtube.com/watch?v=short7",
        "title": "YouTube с нестандартным ID",
        "provider": "youtube",
        "embed_url": "https://www.youtube-nocookie.com/embed/short7",
    },
    {
        "media_type": "link",
        "url": "https://youtube.com/channel/custom",
        "title": "Внешняя ссылка с провайдером",
        "provider": "youtube",
        "embed_url": None,
    },
]


@pytest.mark.integration
async def test_read_legacy_media_payload_via_get_and_range_endpoints(
    integration_client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """
    Проверка десериализации устаревших структур media_payload из базы данных PostgreSQL 18
    через эндпоинты детального просмотра GET /api/v1/events/{id} и выборки диапазона GET /api/v1/events/range.
    Убеждается в сохранении всех значений в схеме MediaItemOut и отбрасывании лишних полей.
    """
    # Создание ORM-сущности события напрямую в базе данных со статусом approved для публичной видимости
    legacy_event = Event(
        title="Историческое событие с архивными медиа",
        description="Проверка обратной совместимости чтения JSONB",
        start_date=1000,
        end_date=1500,
        category=EventCategory.CULTURE.value,
        rank=EventRank.YEAR.value,
        calendar_system=CalendarSystem.GREGORIAN_PROLEPTIC.value,
        status=EventStatus.APPROVED.value,
        media_payload=LEGACY_MEDIA_PAYLOAD,
    )
    db_session.add(legacy_event)
    await db_session.flush()

    # 1. Запрос детальной информации по первичному ключу
    resp_detail = await integration_client.get(f"/api/v1/events/{legacy_event.id}")
    assert resp_detail.status_code == 200

    detail_data = resp_detail.json()
    assert detail_data["id"] == legacy_event.id
    assert "media_payload" in detail_data
    assert isinstance(detail_data["media_payload"], list)
    assert len(detail_data["media_payload"]) == 4

    # Проверка сохранения исходных значений и игнорирования лишнего поля в первом элементе
    item_0 = detail_data["media_payload"][0]
    assert item_0["media_type"] == "video"
    assert item_0["url"] == "http://arbitrary-untrusted-host.org/stream/video.mp4"
    assert item_0["title"] == "Устаревшее видео на произвольном хосте"
    assert item_0["provider"] == "direct"
    assert item_0["embed_url"] == "http://arbitrary-untrusted-host.org/embed/1"
    assert "legacy_extra_field" not in item_0

    item_1 = detail_data["media_payload"][1]
    assert item_1["media_type"] == "audio"
    assert item_1["url"] == "http://legacy-archive.example.org/lecture.mp3"
    assert item_1["title"] == "Архивная аудиозапись по HTTP"
    assert item_1["provider"] == "direct"
    assert item_1["embed_url"] is None

    item_2 = detail_data["media_payload"][2]
    assert item_2["media_type"] == "video"
    assert item_2["url"] == "https://www.youtube.com/watch?v=short7"
    assert item_2["title"] == "YouTube с нестандартным ID"
    assert item_2["provider"] == "youtube"
    assert item_2["embed_url"] == "https://www.youtube-nocookie.com/embed/short7"

    item_3 = detail_data["media_payload"][3]
    assert item_3["media_type"] == "link"
    assert item_3["url"] == "https://youtube.com/channel/custom"
    assert item_3["title"] == "Внешняя ссылка с провайдером"
    assert item_3["provider"] == "youtube"
    assert item_3["embed_url"] is None

    # 2. Запрос интервальной выборки диапазона таймлайна
    resp_range = await integration_client.get(
        "/api/v1/events/range",
        params={"from_date": 500, "to_date": 2000},
    )
    assert resp_range.status_code == 200

    range_data = resp_range.json()
    assert isinstance(range_data, list)
    matched_events = [ev for ev in range_data if ev["id"] == legacy_event.id]
    assert len(matched_events) == 1

    matched_event = matched_events[0]
    assert matched_event["collapsed_children_count"] == 0
    assert matched_event["media_payload"] == detail_data["media_payload"]


@pytest.mark.integration
@pytest.mark.parametrize("invalid_item", LEGACY_MEDIA_PAYLOAD)
async def test_post_and_patch_reject_legacy_media_payload_with_422(
    integration_client: AsyncClient,
    db_session: AsyncSession,
    invalid_item: dict[str, object],
) -> None:
    """
    Проверка отклонения каждого отдельного устаревшего элемента медиа со статусом 422
    при попытке создания события через POST /api/v1/events/ и обновления через PATCH /api/v1/events/{id}.
    """
    # 1. Попытка создания события с невалидным элементом медиа
    post_payload = {
        "title": "Попытка создания с невалидным медиа",
        "start_date": 1000,
        "category": "science",
        "media_payload": [invalid_item],
    }
    resp_post = await integration_client.post("/api/v1/events/", json=post_payload)
    assert resp_post.status_code == 422

    # 2. Создание валидного события через ORM для проверки частичного обновления
    valid_event = Event(
        title="Валидное событие для PATCH",
        start_date=1000,
        category=EventCategory.SCIENCE.value,
        rank=EventRank.YEAR.value,
        calendar_system=CalendarSystem.GREGORIAN_PROLEPTIC.value,
        status=EventStatus.APPROVED.value,
        media_payload=None,
    )
    db_session.add(valid_event)
    await db_session.flush()

    # 3. Попытка обновления события с установкой невалидного элемента медиа
    patch_payload = {
        "media_payload": [invalid_item],
    }
    resp_patch = await integration_client.patch(
        f"/api/v1/events/{valid_event.id}", json=patch_payload
    )
    assert resp_patch.status_code == 422


@pytest.mark.integration
async def test_post_full_legacy_media_payload_rejected_with_422(
    integration_client: AsyncClient,
) -> None:
    """
    Проверка отклонения создания события при передаче полного списка устаревших элементов
    со статусом 422 Unprocessable Content.
    """
    post_payload = {
        "title": "Попытка создания со всем списком устаревших медиа",
        "start_date": 1000,
        "category": "science",
        "media_payload": LEGACY_MEDIA_PAYLOAD,
    }
    resp_post = await integration_client.post("/api/v1/events/", json=post_payload)
    assert resp_post.status_code == 422
