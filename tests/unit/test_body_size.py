"""
Модульные тесты потокового промежуточного слоя BodySizeLimitMiddleware.
Проверяют блокировку запросов со статусом 413 Content Too Large при превышении
лимита в заголовке Content-Length и при потоковой передаче чанков без Content-Length,
штатную валидацию и создание событий (201 Created) в пределах лимита,
а также граничные ветки протокола ASGI без мутации глобальных настроек settings.
"""

import json
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient
from starlette.types import Message, Receive, Scope, Send

from app.api.deps import get_current_principal
from app.core.config.config import settings
from app.core.constants import DEFAULT_COUNTRY_CODE
from app.core.database.database import get_db
from app.core.enums import (
    CalendarSystem,
    EventCategory,
    EventRank,
    EventStatus,
    UserRole,
)
from app.main import app
from app.middleware.body_size import (
    BODY_SIZE_LIMIT_ERROR_DETAIL,
    BodySizeLimitMiddleware,
)
from app.models.event import Event
from app.schemas.auth import Principal


@pytest.mark.unit
@pytest.mark.asyncio
async def test_post_events_content_length_exceeds_limit_returns_413() -> None:
    """
    Проверка немедленного отклонения POST-запроса к /api/v1/events/ со статусом 413,
    если значение заголовка Content-Length превышает установленный лимит middleware.
    """
    # Фиксация исходного глобального лимита для подтверждения отсутствия мутаций
    original_global_limit = settings.max_request_body_bytes
    test_limit_bytes = 256

    # Изолированное обертывание приложения с заниженным лимитом через параметр конструктора
    limited_app = BodySizeLimitMiddleware(
        app=app,
        max_body_bytes=test_limit_bytes,
    )

    assert settings.max_request_body_bytes == original_global_limit
    assert settings.max_request_body_bytes > test_limit_bytes

    # Формирование JSON-тела, гарантированно превышающего порог 256 байт
    oversized_body = json.dumps(
        {
            "title": "Историческое событие с избыточным описанием",
            "description": "Б" * 300,
            "start_date": 0,
            "category": EventCategory.SCIENCE.value,
        },
        ensure_ascii=False,
    ).encode("utf-8")
    assert len(oversized_body) > test_limit_bytes

    async with AsyncClient(
        transport=ASGITransport(app=limited_app),
        base_url="http://test",
    ) as client:
        response = await client.post(
            "/api/v1/events/",
            content=oversized_body,
            headers={"content-type": "application/json"},
        )

    assert response.status_code == 413
    assert response.json() == {"detail": BODY_SIZE_LIMIT_ERROR_DETAIL}


@pytest.mark.unit
@pytest.mark.asyncio
async def test_post_events_streaming_chunks_exceed_limit_returns_413() -> None:
    """
    Проверка потокового отсечения тела запроса без заголовка Content-Length (chunked).
    При передаче асинхронного генератора чанков сверх лимита возвращается статус 413.
    """
    test_limit_bytes = 256
    limited_app = BodySizeLimitMiddleware(
        app=app,
        max_body_bytes=test_limit_bytes,
    )

    async def chunk_generator() -> AsyncGenerator[bytes]:
        """Асинхронный генератор, отдающий 4 фрагмента по 100 байт (суммарно 400 > 256)."""
        for _ in range(4):
            yield b"a" * 100

    async with AsyncClient(
        transport=ASGITransport(app=limited_app),
        base_url="http://test",
    ) as client:
        response = await client.post(
            "/api/v1/events/",
            content=chunk_generator(),
            headers={"content-type": "application/json"},
        )

    # При передаче асинхронного генератора заголовок content-length отсутствует
    assert "content-length" not in response.request.headers
    assert response.status_code == 413
    assert response.json() == {"detail": BODY_SIZE_LIMIT_ERROR_DETAIL}


@pytest.mark.unit
@pytest.mark.asyncio
async def test_post_events_within_limit_validates_and_creates_201(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    Проверка прохождения запросов, укладывающихся в лимит BodySizeLimitMiddleware:
    невалидные данные возвращают 422, а корректные данные создают событие со статусом 201
    как при обычной передаче, так и при потоковой передаче через асинхронный генератор.
    """
    test_limit_bytes = 1024
    limited_app = BodySizeLimitMiddleware(
        app=app,
        max_body_bytes=test_limit_bytes,
    )
    assert settings.max_request_body_bytes > test_limit_bytes

    async def override_get_db() -> AsyncGenerator[AsyncMock]:
        """Фиктивный генератор сессии базы данных для изоляции модульного теста."""
        yield AsyncMock()

    async def mock_create_event(*args: Any, **kwargs: Any) -> Event:
        """Заглушка сервисного слоя, возвращающая валидную ORM-модель созданного события."""
        now = datetime.now(UTC)
        return Event(
            id=1,
            title="Александрийская библиотека",
            description="Крупнейшее собрание древних свитков",
            start_date=-62000000000,
            end_date=None,
            category=EventCategory.CULTURE.value,
            country_codes=[DEFAULT_COUNTRY_CODE],
            rank=EventRank.CENTURY.value,
            parent_id=None,
            source="Исторический архив",
            calendar_system=CalendarSystem.GREGORIAN_PROLEPTIC.value,
            media_payload=None,
            status=EventStatus.PENDING.value,
            created_at=now,
            updated_at=now,
        )

    # Переопределение зависимостей БД и административного субъекта для прохождения require_admin
    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_principal] = lambda: Principal(
        user_id=1,
        role=UserRole.ADMIN,
        display_name="Тестовый Администратор",
    )
    monkeypatch.setattr("app.api.endpoints.events.create_event", mock_create_event)

    try:
        async with AsyncClient(
            transport=ASGITransport(app=limited_app),
            base_url="http://test",
        ) as client:
            # 1. Компактный невалидный запрос проходит лимит байтов и отклоняется схемой (422)
            invalid_response = await client.post(
                "/api/v1/events/",
                json={"title": ""},
            )
            assert invalid_response.status_code == 422

            # 2. Корректный запрос в пределах лимита с заголовком Content-Length возвращает 201
            valid_payload = {
                "title": "Александрийская библиотека",
                "description": "Крупнейшее собрание древних свитков",
                "start_date": -62000000000,
                "category": EventCategory.CULTURE.value,
                "rank": EventRank.CENTURY.value,
            }
            valid_response = await client.post(
                "/api/v1/events/",
                json=valid_payload,
            )
            assert valid_response.status_code == 201
            response_data = valid_response.json()
            assert response_data["id"] == 1
            assert response_data["title"] == "Александрийская библиотека"
            assert response_data["country_codes"] == [DEFAULT_COUNTRY_CODE]

            # 3. Корректный потоковый запрос без Content-Length в пределах лимита возвращает 201
            encoded_valid = json.dumps(valid_payload, ensure_ascii=False).encode("utf-8")
            assert len(encoded_valid) < test_limit_bytes

            async def valid_stream() -> AsyncGenerator[bytes]:
                yield encoded_valid[:50]
                yield encoded_valid[50:]

            stream_response = await client.post(
                "/api/v1/events/",
                content=valid_stream(),
                headers={"content-type": "application/json"},
            )
            assert "content-length" not in stream_response.request.headers
            assert stream_response.status_code == 201
            assert stream_response.json()["id"] == 1
    finally:
        app.dependency_overrides.clear()


@pytest.mark.unit
@pytest.mark.asyncio
async def test_body_size_middleware_non_http_scope_passthrough() -> None:
    """
    Проверка прямого пропуска не-HTTP соединений (например, websocket или lifespan)
    без обертывания каналов receive и send.
    """
    called_scopes: list[str] = []

    async def dummy_app(scope: Scope, receive: Receive, send: Send) -> None:
        called_scopes.append(scope["type"])

    middleware = BodySizeLimitMiddleware(app=dummy_app, max_body_bytes=100)

    async def dummy_receive() -> Message:
        return {"type": "websocket.connect"}

    async def dummy_send(message: Message) -> None:
        pass

    await middleware({"type": "websocket"}, dummy_receive, dummy_send)
    assert called_scopes == ["websocket"]


@pytest.mark.unit
@pytest.mark.asyncio
async def test_body_size_middleware_invalid_content_length_falls_back_to_stream() -> None:
    """
    Проверка устойчивости к некорректному формату заголовка Content-Length:
    при ValueError middleware не падает, а переключается на потоковый подсчет байтов.
    """

    async def echo_body_app(scope: Scope, receive: Receive, send: Send) -> None:
        body = b""
        while True:
            message = await receive()
            body += message.get("body", b"")
            if not message.get("more_body", False):
                break
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [(b"content-type", b"text/plain")],
            }
        )
        await send({"type": "http.response.body", "body": body})

    middleware = BodySizeLimitMiddleware(app=echo_body_app, max_body_bytes=50)

    # 1. Невалидный Content-Length, но фактическое тело меньше лимита (20 <= 50) -> 200 OK
    sent_messages_ok: list[Message] = []

    async def receive_small() -> Message:
        return {"type": "http.request", "body": b"x" * 20, "more_body": False}

    async def send_collector_ok(message: Message) -> None:
        sent_messages_ok.append(message)

    scope_invalid_header: Scope = {
        "type": "http",
        "method": "POST",
        "path": "/test",
        "headers": [(b"content-length", b"not-a-number")],
    }
    await middleware(scope_invalid_header, receive_small, send_collector_ok)
    assert sent_messages_ok[0]["status"] == 200

    # 2. Невалидный Content-Length и фактическое тело превышает лимит (60 > 50) -> 413
    sent_messages_413: list[Message] = []

    async def receive_large() -> Message:
        return {"type": "http.request", "body": b"x" * 60, "more_body": False}

    async def send_collector_413(message: Message) -> None:
        sent_messages_413.append(message)

    await middleware(scope_invalid_header, receive_large, send_collector_413)
    assert sent_messages_413[0]["status"] == 413


@pytest.mark.unit
@pytest.mark.asyncio
async def test_body_size_middleware_response_started_and_exception_groups() -> None:
    """
    Проверка граничных сценариев потокового контроля:
    - прерывание без повторного ответа, если http.response.start уже был отправлен;
    - обработка _BodySizeLimitExceeded внутри BaseExceptionGroup (до и после старта ответа);
    - проброс стороннего BaseExceptionGroup, не связанного с лимитом размера тела.
    """
    # 1. Превышение лимита после того, как приложение уже начало отправку ответа
    sent_after_start: list[Message] = []

    async def early_start_app(scope: Scope, receive: Receive, send: Send) -> None:
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await receive()

    middleware_early = BodySizeLimitMiddleware(app=early_start_app, max_body_bytes=10)

    async def receive_oversized() -> Message:
        return {"type": "http.request", "body": b"x" * 25, "more_body": False}

    async def send_after_start(message: Message) -> None:
        sent_after_start.append(message)

    await middleware_early(
        {"type": "http", "method": "POST", "path": "/", "headers": []},
        receive_oversized,
        send_after_start,
    )
    # Отправлено только одно сообщение старта (200), ответ 413 поверх него не наслаивается
    assert len(sent_after_start) == 1
    assert sent_after_start[0]["status"] == 200

    # 2. Оборачивание исключения превышения лимита в BaseExceptionGroup до начала ответа
    sent_group_413: list[Message] = []

    async def group_raising_app(scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await receive()
        except BaseException as exc:
            raise BaseExceptionGroup("task_group_error", [exc]) from exc

    middleware_group = BodySizeLimitMiddleware(app=group_raising_app, max_body_bytes=10)

    async def send_group_collector(message: Message) -> None:
        sent_group_413.append(message)

    await middleware_group(
        {"type": "http", "method": "POST", "path": "/", "headers": []},
        receive_oversized,
        send_group_collector,
    )
    assert sent_group_413[0]["status"] == 413

    # 3. Оборачивание в BaseExceptionGroup после начала отправки ответа
    sent_group_started: list[Message] = []

    async def group_after_start_app(scope: Scope, receive: Receive, send: Send) -> None:
        await send({"type": "http.response.start", "status": 200, "headers": []})
        try:
            await receive()
        except BaseException as exc:
            raise BaseExceptionGroup("task_group_error", [exc]) from exc

    middleware_group_started = BodySizeLimitMiddleware(
        app=group_after_start_app,
        max_body_bytes=10,
    )

    async def send_group_started_collector(message: Message) -> None:
        sent_group_started.append(message)

    await middleware_group_started(
        {"type": "http", "method": "POST", "path": "/", "headers": []},
        receive_oversized,
        send_group_started_collector,
    )
    assert len(sent_group_started) == 1
    assert sent_group_started[0]["status"] == 200

    # 4. Проброс несвязанного BaseExceptionGroup и пропуск системного сообщения disconnect
    async def unrelated_group_app(scope: Scope, receive: Receive, send: Send) -> None:
        msg = await receive()
        assert msg["type"] == "http.disconnect"
        raise BaseExceptionGroup("unrelated_group", [RuntimeError("custom_failure")])

    middleware_unrelated = BodySizeLimitMiddleware(app=unrelated_group_app, max_body_bytes=10)

    async def receive_disconnect() -> Message:
        return {"type": "http.disconnect"}

    with pytest.raises(BaseExceptionGroup):
        await middleware_unrelated(
            {"type": "http", "method": "POST", "path": "/", "headers": []},
            receive_disconnect,
            send_group_collector,
        )
