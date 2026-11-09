"""
Промежуточный слой (middleware) установки HTTP-заголовков безопасности
и динамической политики защиты контента (Content Security Policy).
Обеспечивает защиту от атак межсайтового скриптинга (XSS), кликджекинга
и недоверенного внедрения мультимедиа.
"""

from collections.abc import Awaitable, Callable
from typing import Final

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp

from app.core.constants import DEFAULT_EMBED_ALLOWED_HOSTS

# Маршруты документации OpenAPI, исключаемые из политики жесткого CSP
DOCS_PATHS: Final[tuple[str, ...]] = ("/docs", "/redoc", "/openapi.json")


def build_csp_header(
    embed_hosts: list[str] | tuple[str, ...] | None = None,
) -> str:
    """
    Формирует строку заголовка Content-Security-Policy на основе доверенных хостов.

    Параметры:
    embed_hosts: Список или кортеж доверенных доменов для встраивания во фреймы.
                 Если не передан (None), используются хосты по умолчанию из DEFAULT_EMBED_ALLOWED_HOSTS.

    Возвращает:
    Строку скомпилированной политики CSP с разделителем '; '.
    """
    hosts_to_process: list[str] | tuple[str, ...] = (
        DEFAULT_EMBED_ALLOWED_HOSTS if embed_hosts is None else embed_hosts
    )

    # Сборка источников для директивы frame-src строго из точных хостов без wildcard
    frame_sources: list[str] = ["'self'"]
    for host in hosts_to_process:
        cleaned_host = host.strip().lower()
        if cleaned_host:
            target_source = f"https://{cleaned_host}"
            if target_source not in frame_sources:
                frame_sources.append(target_source)

    # Формирование упорядоченного перечня директив безопасности без unsafe-inline
    directives = [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' https: data:",
        "media-src https: 'self'",
        f"frame-src {' '.join(frame_sources)}",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'none'",
    ]

    return "; ".join(directives)


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """
    Middleware для внедрения стандартных заголовков безопасности HTTP
    и избирательного применения CSP к ответам сервера.
    """

    def __init__(
        self,
        app: ASGIApp,
        embed_hosts: list[str] | tuple[str, ...] | None = None,
    ) -> None:
        """
        Инициализация middleware с компиляцией заголовка Content-Security-Policy.

        Параметры:
        app: Экземпляр ASGI-приложения.
        embed_hosts: Пользовательский список доверенных хостов (по умолчанию из DEFAULT_EMBED_ALLOWED_HOSTS).
        """
        super().__init__(app)
        self.csp_header: str = build_csp_header(embed_hosts)

    async def dispatch(
        self,
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        """
        Перехват входящего HTTP-запроса и добавление заголовков безопасности к ответу.

        Параметры:
        request: Объект входящего запроса Starlette/FastAPI.
        call_next: Следующий обработчик в конвейере middleware.

        Возвращает:
        Модифицированный объект Response с установленными заголовками безопасности.
        """
        response = await call_next(request)

        # Базовые заголовки защиты от сниффинга MIME-типов и утечки реферера
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["X-Frame-Options"] = "DENY"

        # Наложение политики CSP только на пользовательские маршруты, исключая документацию
        path = request.url.path
        if not any(path.startswith(docs_path) for docs_path in DOCS_PATHS):
            response.headers["Content-Security-Policy"] = self.csp_header

        return response


# Явное декларирование публичного интерфейса модуля
__all__: list[str] = [
    "SecurityHeadersMiddleware",
    "build_csp_header",
]
