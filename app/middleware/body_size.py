"""
Потоковый ASGI-middleware для контроля предельного размера тела входящих HTTP-запросов.
Обеспечивает двухэтапную защиту от исчерпания оперативной памяти (DoS):
предварительную проверку заголовка Content-Length и потоковый подсчет байтов
при чтении чанков из канала receive (включая запросы с Transfer-Encoding: chunked).
"""

from typing import Final

from starlette import status
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config.config import settings

# Стандартное сообщение об ошибке при превышении допустимого лимита тела запроса
BODY_SIZE_LIMIT_ERROR_DETAIL: Final[str] = "Размер тела запроса превышает допустимый лимит."


class _BodySizeLimitExceeded(BaseException):
    """
    Внутреннее сигнальное исключение превышения лимита входящего потока байтов.
    Наследуется напрямую от BaseException, чтобы избежать перехвата блоками
    except Exception внутри маршрутизатора FastAPI и глобального обработчика ошибок 500.
    """

    pass


class BodySizeLimitMiddleware:
    """
    Чистый ASGI-промежуточный слой ограничения размера тела HTTP-запроса.
    Не буферизует ответы сервера и контролирует как заголовок Content-Length,
    так и фактический объем байтов, вычитываемых из канала receive.
    """

    def __init__(
        self,
        app: ASGIApp,
        max_body_bytes: int = settings.max_request_body_bytes,
    ) -> None:
        """
        Инициализация middleware с фиксацией лимита байтов.

        Параметры:
        app: Нижележащее ASGI-приложение в цепочке вызовов.
        max_body_bytes: Максимально допустимый размер тела запроса в байтах.
        """
        self.app: ASGIApp = app
        self.max_body_bytes: int = max_body_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """
        Обработка входящего ASGI-соединения.

        Параметры:
        scope: Метаданные протокола и заголовки соединения.
        receive: Асинхронный канал получения событий от клиента.
        send: Асинхронный канал отправки событий клиенту.
        """
        # Пропуск не-HTTP соединений (lifespan, websocket) без модификации каналов
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        # Этап 1: Предварительная проверка заголовка Content-Length при его наличии
        headers = scope.get("headers", [])
        for header_name, header_value in headers:
            if header_name.lower() == b"content-length":
                try:
                    raw_value = header_value.decode("latin-1").strip()
                    content_length = int(raw_value)
                    if content_length > self.max_body_bytes:
                        response = JSONResponse(
                            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                            content={"detail": BODY_SIZE_LIMIT_ERROR_DETAIL},
                        )
                        await response(scope, receive, send)
                        return
                except ValueError:
                    # При некорректном числовом формате заголовка контроль переходит на потоковый счетчик
                    pass

        # Этап 2: Потоковый подсчет фактически прочитанных байтов из канала receive
        total_received: int = 0
        response_started: bool = False

        async def wrapped_send(message: Message) -> None:
            """Отслеживает начало отправки HTTP-ответа клиенту."""
            nonlocal response_started
            if message.get("type") == "http.response.start":
                response_started = True
            await send(message)

        async def wrapped_receive() -> Message:
            """Подсчитывает размер каждого фрагмента тела http.request и прерывает чтение при превышении лимита."""
            nonlocal total_received
            message = await receive()
            if message.get("type") == "http.request":
                body_chunk = message.get("body", b"")
                total_received += len(body_chunk)
                if total_received > self.max_body_bytes:
                    raise _BodySizeLimitExceeded()
            return message

        try:
            await self.app(scope, wrapped_receive, wrapped_send)
        except _BodySizeLimitExceeded:
            if not response_started:
                response = JSONResponse(
                    status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                    content={"detail": BODY_SIZE_LIMIT_ERROR_DETAIL},
                )
                await response(scope, receive, send)
            return
        except BaseExceptionGroup as exc_group:
            # Обработка случая оборачивания исключения в группу задач конкурентного раннера AnyIO
            if exc_group.subgroup(_BodySizeLimitExceeded) is not None:
                if not response_started:
                    response = JSONResponse(
                        status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                        content={"detail": BODY_SIZE_LIMIT_ERROR_DETAIL},
                    )
                    await response(scope, receive, send)
                return
            raise


# Явное декларирование публичного интерфейса модуля
__all__: list[str] = [
    "BODY_SIZE_LIMIT_ERROR_DETAIL",
    "BodySizeLimitMiddleware",
]
