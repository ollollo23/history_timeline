"""
Сквозные интеграционные тесты фильтрации событий по массиву стран country_codes.
Проверяют работу GIN-индекса и оператора перекрытия массивов (&&) в PostgreSQL 18,
режим «Весь мир», логику ИЛИ внутри выбранных стран, пересечение по И с категориями
и рангами, серверное усечение выборки по limit, расчет свернутых дочерних событий
collapsed_children_count и срабатывание проверочных ограничений CHECK.
"""

from collections.abc import Sequence

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.enums import EventCategory, EventCountry, EventRank, EventStatus
from app.crud.event import get_events_in_range
from app.models.event import Event


def _seed_event(
    db_session: AsyncSession,
    *,
    title: str,
    start_date: int,
    country_codes: Sequence[str],
    end_date: int | None = None,
    category: str = EventCategory.POLITICS.value,
    rank: str = EventRank.YEAR.value,
    parent_id: int | None = None,
) -> Event:
    """
    Создает одобренное историческое событие с канонизированным списком кодов стран
    и регистрирует его в текущей асинхронной сессии базы данных.
    """
    canonical_countries = sorted(set(country_codes))
    event = Event(
        title=title,
        description="Тестовое событие для проверки фильтрации по странам",
        start_date=start_date,
        end_date=end_date,
        category=category,
        country_codes=canonical_countries,
        rank=rank,
        parent_id=parent_id,
        status=EventStatus.APPROVED.value,
    )
    db_session.add(event)
    return event


@pytest.mark.integration
async def test_country_filter_world_single_multi_and_ancient_events(
    guest_client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """
    Проверяет выборку событий в режиме «Весь мир» (без параметра countries),
    по одной стране, по нескольким странам (логика ИЛИ) и по условному коду
    древнего мира XA.
    """
    # 1. Засев пяти одобренных событий разных стран в одном временном окне
    event_ru = _seed_event(
        db_session,
        title="Событие России",
        start_date=1000,
        country_codes=[EventCountry.RU.value],
    )
    _seed_event(
        db_session,
        title="Событие Германии",
        start_date=2000,
        country_codes=[EventCountry.DE.value],
    )
    event_multi = _seed_event(
        db_session,
        title="Международное соглашение России, Германии и Франции",
        start_date=3000,
        country_codes=[
            EventCountry.RU.value,
            EventCountry.DE.value,
            EventCountry.FR.value,
        ],
    )
    event_ancient = _seed_event(
        db_session,
        title="Событие древнего мира",
        start_date=4000,
        country_codes=[EventCountry.XA.value],
    )
    _seed_event(
        db_session,
        title="Событие Франции",
        start_date=5000,
        country_codes=[EventCountry.FR.value],
    )
    await db_session.flush()

    # 2. Режим «Весь мир» без параметра countries: возвращаются все 5 событий
    world_response = await guest_client.get(
        "/api/v1/events/range",
        params={"from_date": 1000, "to_date": 5000},
    )
    assert world_response.status_code == 200
    world_data = world_response.json()
    assert len(world_data) == 5
    for item in world_data:
        assert isinstance(item["country_codes"], list)
        assert item["country_codes"] == sorted(set(item["country_codes"]))

    # 3. Фильтрация по одной стране (?countries=RU): личное и многостранное события
    ru_response = await guest_client.get(
        "/api/v1/events/range",
        params=[
            ("from_date", 1000),
            ("to_date", 5000),
            ("countries", EventCountry.RU.value),
        ],
    )
    assert ru_response.status_code == 200
    ru_data = ru_response.json()
    assert {item["id"] for item in ru_data} == {event_ru.id, event_multi.id}
    multi_item = next(item for item in ru_data if item["id"] == event_multi.id)
    assert multi_item["country_codes"] == [
        EventCountry.DE.value,
        EventCountry.FR.value,
        EventCountry.RU.value,
    ]

    # 4. Фильтрация по нескольким странам (?countries=RU&countries=XA): логика OR
    multi_filter_response = await guest_client.get(
        "/api/v1/events/range",
        params=[
            ("from_date", 1000),
            ("to_date", 5000),
            ("countries", EventCountry.RU.value),
            ("countries", EventCountry.XA.value),
        ],
    )
    assert multi_filter_response.status_code == 200
    multi_filter_data = multi_filter_response.json()
    assert {item["id"] for item in multi_filter_data} == {
        event_ru.id,
        event_multi.id,
        event_ancient.id,
    }

    # 5. Фильтрация исключительно по коду древнего мира (?countries=XA)
    xa_response = await guest_client.get(
        "/api/v1/events/range",
        params=[
            ("from_date", 1000),
            ("to_date", 5000),
            ("countries", EventCountry.XA.value),
        ],
    )
    assert xa_response.status_code == 200
    xa_data = xa_response.json()
    assert len(xa_data) == 1
    assert xa_data[0]["id"] == event_ancient.id
    assert xa_data[0]["country_codes"] == [EventCountry.XA.value]


@pytest.mark.integration
async def test_country_filter_applies_on_server_before_limit_truncation(
    guest_client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """
    Доказывает, что фильтрация по массиву стран выполняется в PostgreSQL
    до усечения выборки по лимиту limit, даже если события других стран
    имеют более высокий приоритет сортировки (ранг century).
    """
    # 1. Засев 2 крупных событий других стран с наивысшим приоритетом (century)
    event_de = _seed_event(
        db_session,
        title="Эпоха Германии",
        start_date=1000,
        end_date=2000,
        country_codes=[EventCountry.DE.value],
        rank=EventRank.CENTURY.value,
    )
    event_fr = _seed_event(
        db_session,
        title="Эпоха Франции",
        start_date=1000,
        end_date=2000,
        country_codes=[EventCountry.FR.value],
        rank=EventRank.CENTURY.value,
    )

    # 2. Засев 3 локальных событий с участием России с более низким приоритетом (day)
    event_ru_1 = _seed_event(
        db_session,
        title="Локальное событие России 1",
        start_date=1500,
        end_date=1500,
        country_codes=[EventCountry.RU.value],
        rank=EventRank.DAY.value,
    )
    event_ru_2 = _seed_event(
        db_session,
        title="Локальное российско-германское событие",
        start_date=1500,
        end_date=1500,
        country_codes=[EventCountry.RU.value, EventCountry.DE.value],
        rank=EventRank.DAY.value,
    )
    event_ru_3 = _seed_event(
        db_session,
        title="Локальное событие России и древнего мира",
        start_date=1500,
        end_date=1500,
        country_codes=[EventCountry.RU.value, EventCountry.XA.value],
        rank=EventRank.DAY.value,
    )
    await db_session.flush()

    # 3. Без фильтра по стране при limit=2 лидируют события Германии и Франции (century)
    unfiltered_response = await guest_client.get(
        "/api/v1/events/range",
        params={"from_date": 1000, "to_date": 2000, "limit": 2},
    )
    assert unfiltered_response.status_code == 200
    unfiltered_data = unfiltered_response.json()
    assert len(unfiltered_data) == 2
    assert {item["id"] for item in unfiltered_data} == {event_de.id, event_fr.id}

    # 4. При ?countries=RU&limit=2 возвращаются ровно 2 события с участием RU
    filtered_response = await guest_client.get(
        "/api/v1/events/range",
        params=[
            ("from_date", 1000),
            ("to_date", 2000),
            ("countries", EventCountry.RU.value),
            ("limit", 2),
        ],
    )
    assert filtered_response.status_code == 200
    filtered_data = filtered_response.json()
    assert len(filtered_data) == 2
    allowed_ru_ids = {event_ru_1.id, event_ru_2.id, event_ru_3.id}
    for item in filtered_data:
        assert EventCountry.RU.value in item["country_codes"]
        assert item["id"] in allowed_ru_ids


@pytest.mark.integration
async def test_country_filter_combines_with_categories_and_collapsed_children(
    guest_client: AsyncClient,
    db_session: AsyncSession,
) -> None:
    """
    Проверяет логическое пересечение AND между countries и categories,
    а также учет активного фильтра стран в подзапросе подсчета свернутых
    дочерних событий collapsed_children_count.
    """
    # 1. Засев двух родительских событий разных категорий
    politics_parent = _seed_event(
        db_session,
        title="Политическая эпоха России и Германии",
        start_date=1000,
        end_date=5000,
        category=EventCategory.POLITICS.value,
        country_codes=[EventCountry.RU.value, EventCountry.DE.value],
        rank=EventRank.CENTURY.value,
    )
    _seed_event(
        db_session,
        title="Научная эпоха России",
        start_date=1000,
        end_date=5000,
        category=EventCategory.SCIENCE.value,
        country_codes=[EventCountry.RU.value],
        rank=EventRank.CENTURY.value,
    )
    await db_session.flush()

    # 2. Засев трех прямых одобренных дочерних событий разных стран
    _seed_event(
        db_session,
        title="Дочернее политическое событие России",
        start_date=2000,
        category=EventCategory.POLITICS.value,
        country_codes=[EventCountry.RU.value],
        rank=EventRank.YEAR.value,
        parent_id=politics_parent.id,
    )
    _seed_event(
        db_session,
        title="Дочернее политическое событие Германии",
        start_date=2000,
        category=EventCategory.POLITICS.value,
        country_codes=[EventCountry.DE.value],
        rank=EventRank.YEAR.value,
        parent_id=politics_parent.id,
    )
    _seed_event(
        db_session,
        title="Дочернее политическое событие древнего мира",
        start_date=2000,
        category=EventCategory.POLITICS.value,
        country_codes=[EventCountry.XA.value],
        rank=EventRank.YEAR.value,
        parent_id=politics_parent.id,
    )
    await db_session.flush()

    # 3. Пересечение categories=politics и countries=RU: 1 родитель и 1 свернутый потомок
    ru_politics_response = await guest_client.get(
        "/api/v1/events/range",
        params=[
            ("from_date", 1000),
            ("to_date", 5000),
            ("categories", EventCategory.POLITICS.value),
            ("countries", EventCountry.RU.value),
            ("ranks", EventRank.CENTURY.value),
        ],
    )
    assert ru_politics_response.status_code == 200
    ru_politics_data = ru_politics_response.json()
    assert len(ru_politics_data) == 1
    assert ru_politics_data[0]["id"] == politics_parent.id
    assert ru_politics_data[0]["collapsed_children_count"] == 1

    # 4. Пересечение categories=politics и countries=RU&countries=DE: 2 свернутых потомка
    ru_de_politics_response = await guest_client.get(
        "/api/v1/events/range",
        params=[
            ("from_date", 1000),
            ("to_date", 5000),
            ("categories", EventCategory.POLITICS.value),
            ("countries", EventCountry.RU.value),
            ("countries", EventCountry.DE.value),
            ("ranks", EventRank.CENTURY.value),
        ],
    )
    assert ru_de_politics_response.status_code == 200
    ru_de_politics_data = ru_de_politics_response.json()
    assert len(ru_de_politics_data) == 1
    assert ru_de_politics_data[0]["id"] == politics_parent.id
    assert ru_de_politics_data[0]["collapsed_children_count"] == 2

    # 5. Пересечение categories=politics и countries=XA: пустая выдача
    xa_politics_response = await guest_client.get(
        "/api/v1/events/range",
        params=[
            ("from_date", 1000),
            ("to_date", 5000),
            ("categories", EventCategory.POLITICS.value),
            ("countries", EventCountry.XA.value),
            ("ranks", EventRank.CENTURY.value),
        ],
    )
    assert xa_politics_response.status_code == 200
    assert xa_politics_response.json() == []


@pytest.mark.integration
@pytest.mark.parametrize(
    "invalid_array_sql",
    [
        "'{}'::varchar(2)[]",
        "ARRAY[['RU'], ['DE']]::varchar(2)[]",
        "ARRAY['RU', NULL]::varchar(2)[]",
        "ARRAY['XX']::varchar(2)[]",
    ],
)
async def test_country_codes_database_check_constraints_reject_invalid_arrays(
    db_session: AsyncSession,
    invalid_array_sql: str,
) -> None:
    """
    Проверяет срабатывание аппаратных ограничений целостности CHECK в PostgreSQL 18
    для таблиц events и event_submissions при попытке записи пустого, многомерного,
    содержащего NULL или недопустимый код массива.
    """
    # 1. Проверка ограничений целостности таблицы events внутри SAVEPOINT
    insert_event_sql = text(
        f"""
        INSERT INTO events (title, start_date, category, country_codes)
        VALUES ('Событие с невалидным массивом', 1000, 'politics', {invalid_array_sql})
        """
    )
    with pytest.raises(IntegrityError):
        async with db_session.begin_nested():
            await db_session.execute(insert_event_sql)

    # 2. Создание тестового автора для проверки ограничений буферной таблицы event_submissions
    if invalid_array_sql in {"'{}'::varchar(2)[]", "ARRAY['XX']::varchar(2)[]"}:
        user_result = await db_session.execute(
            text(
                """
                INSERT INTO users (email, password_hash, display_name)
                VALUES (
                    'country_check_tester@example.com',
                    'dummy_argon2id_hash_for_constraint_test',
                    'Тестер ограничений'
                )
                RETURNING id
                """
            )
        )
        author_id = int(user_result.scalar_one())

        insert_submission_sql = text(
            f"""
            INSERT INTO event_submissions (
                operation,
                author_id,
                title,
                start_date,
                category,
                country_codes
            )
            VALUES (
                'create',
                :author_id,
                'Заявка с невалидным массивом',
                1000,
                'politics',
                {invalid_array_sql}
            )
            """
        )
        with pytest.raises(IntegrityError):
            async with db_session.begin_nested():
                await db_session.execute(insert_submission_sql, {"author_id": author_id})


@pytest.mark.integration
async def test_country_filter_crud_overlap_query_executes_with_typed_array(
    db_session: AsyncSession,
) -> None:
    """
    Проверяет прямой вызов get_events_in_range на реальной сессии PostgreSQL 18,
    подтверждая корректную типизацию операнда ARRAY(String(2)) в драйвере asyncpg
    и работу оператора перекрытия массивов (&&).
    """
    event_ru = _seed_event(
        db_session,
        title="CRUD-событие России",
        start_date=1000,
        country_codes=[EventCountry.RU.value],
    )
    event_xa = _seed_event(
        db_session,
        title="CRUD-событие древнего мира",
        start_date=2000,
        country_codes=[EventCountry.XA.value],
    )
    event_de = _seed_event(
        db_session,
        title="CRUD-событие Германии",
        start_date=3000,
        country_codes=[EventCountry.DE.value],
    )
    await db_session.flush()

    results = await get_events_in_range(
        db_session,
        from_date=0,
        to_date=10000,
        countries=[EventCountry.RU.value, EventCountry.XA.value],
        status=EventStatus.APPROVED.value,
    )

    returned_ids = {event.id for event in results}
    assert returned_ids == {event_ru.id, event_xa.id}
    assert event_de.id not in returned_ids
