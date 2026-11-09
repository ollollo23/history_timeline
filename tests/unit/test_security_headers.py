"""
Модульные тесты промежуточного слоя безопасности SecurityHeadersMiddleware.
Проверяет установку HTTP-заголовков безопасности, директив Content Security Policy (CSP),
наличие точных доверенных медиа-хостов в frame-src без wildcard-масок,
отсутствие unsafe-inline в style-src, изоляцию документации Swagger UI и ReDoc,
доставку статических файлов, обработку корневого SPA-маршрута и наличие заголовков в ответе 413.
"""

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.config.config import settings
from app.core.constants import (
    DEFAULT_EMBED_ALLOWED_HOSTS,
    MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER,
)
from app.main import app
from app.middleware.security_headers import build_csp_header


@pytest.mark.unit
@pytest.mark.asyncio
async def test_security_headers_present_on_api_endpoints() -> None:
    """
    Проверка обязательных заголовков безопасности на API-эндпоинтах.
    Убеждается в наличии точных значений nosniff, strict-origin-when-cross-origin, DENY
    и полного набора директив CSP без unsafe-inline и wildcard-источников на GET- и HEAD-запросах.
    """
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response_get = await client.get("/api/v1/health")
        response_head = await client.head("/api/v1/health")

    for response in (response_get, response_head):
        # Проверка базовых защитных заголовков HTTP
        assert response.headers.get("x-content-type-options") == "nosniff"
        assert response.headers.get("referrer-policy") == "strict-origin-when-cross-origin"
        assert response.headers.get("x-frame-options") == "DENY"

        # Проверка наличия заголовка Content-Security-Policy и его строгого набора директив
        csp = response.headers.get("content-security-policy")
        assert csp is not None
        assert "default-src 'self'" in csp
        assert "script-src 'self'" in csp
        assert "style-src 'self'" in csp
        assert "'unsafe-inline'" not in csp
        assert "img-src 'self' https: data:" in csp
        assert "media-src https: 'self'" in csp
        assert "object-src 'none'" in csp
        assert "base-uri 'self'" in csp
        assert "frame-ancestors 'none'" in csp

        # Проверка полного отсутствия подстановочных wildcard-шаблонов в заголовке CSP
        assert "https://*." not in csp
        assert "*." not in csp


@pytest.mark.unit
@pytest.mark.asyncio
async def test_security_headers_on_static_files() -> None:
    """
    Проверка отсутствия побочных эффектов промежуточного слоя безопасности на раздаче статики.
    Убеждается в статусе 200 OK, MIME-типе text/css, наличии базовых заголовков безопасности
    и присутствии политики CSP, строго разрешающей стили со своего источника без unsafe-inline.
    """
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.get("/static/css/style.css")

    assert response.status_code == 200
    assert "text/css" in response.headers.get("content-type", "")

    # Базовые заголовки безопасности обязаны сопровождать статические файлы
    assert response.headers.get("x-content-type-options") == "nosniff"
    assert response.headers.get("referrer-policy") == "strict-origin-when-cross-origin"
    assert response.headers.get("x-frame-options") == "DENY"

    # CSP заголовок присутствует и разрешает стили строго со своего источника
    csp = response.headers.get("content-security-policy")
    assert csp is not None
    assert "default-src 'self'" in csp
    assert "style-src 'self'" in csp
    assert "'unsafe-inline'" not in csp


@pytest.mark.unit
@pytest.mark.asyncio
async def test_csp_frame_src_contains_allowed_hosts() -> None:
    """
    Проверка включения всех регламентированных медиа-хостов из белого списка
    в директиву frame-src заголовка CSP строго без подстановочных знаков,
    точного равенства множеству DEFAULT_EMBED_ALLOWED_HOSTS и наличия канонического хоста VK.
    """
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.get("/api/v1/health")

    csp = response.headers.get("content-security-policy", "")
    assert "frame-src" in csp

    # Разбор директивы frame-src на составные токены
    frame_directive = next((d for d in csp.split("; ") if d.startswith("frame-src ")), None)
    assert frame_directive is not None

    tokens = frame_directive.split()[1:]
    assert "'self'" in tokens

    # Проверка точного совпадения внешних источников с эталонным списком ядра
    external_sources = set(tokens) - {"'self'"}
    expected_sources = {f"https://{host}" for host in DEFAULT_EMBED_ALLOWED_HOSTS}
    assert external_sources == expected_sources

    # Проверка отсутствия подстановочных знаков wildcard
    assert not any("*" in source for source in tokens)

    # Проверка обязательного наличия канонического хоста VK Video
    vk_canonical = MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER["vk"]
    assert f"https://{vk_canonical}" in tokens


@pytest.mark.unit
@pytest.mark.asyncio
async def test_body_size_limit_413_response_contains_security_headers() -> None:
    """
    Проверка наличия полного комплекта заголовков безопасности и директив CSP в ответе 413,
    генерируемом BodySizeLimitMiddleware при превышении допустимого размера тела запроса.
    """
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        oversized_length = settings.max_request_body_bytes + 1024
        headers = {
            "content-length": str(oversized_length),
            "content-type": "application/json",
        }
        response = await client.post(
            "/api/v1/events/",
            headers=headers,
            content=b"",
        )

    # Проверка кода ошибки превышения объема полезной нагрузки
    assert response.status_code == 413

    # Проверка наличия и структуры заголовка Content-Security-Policy в ответе 413
    csp = response.headers.get("content-security-policy")
    assert csp is not None
    assert "default-src 'self'" in csp

    # Проверка базовых защитных заголовков в ответе 413
    assert response.headers.get("x-content-type-options") == "nosniff"
    assert response.headers.get("referrer-policy") == "strict-origin-when-cross-origin"
    assert response.headers.get("x-frame-options") == "DENY"


@pytest.mark.unit
@pytest.mark.asyncio
async def test_csp_bypassed_for_swagger_and_redoc_documentation() -> None:
    """
    Проверка исключения маршрутов интерактивной документации OpenAPI (/docs, /redoc, /openapi.json)
    из наложения заголовка Content-Security-Policy при сохранении статуса 200 OK
    и обязательных базовых заголовков защиты (nosniff, strict-origin-when-cross-origin, DENY).
    """
    documentation_routes = ("/docs", "/redoc", "/openapi.json")

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        for route in documentation_routes:
            response = await client.get(route)

            # Проверка успешного ответа сервера документации
            assert response.status_code == 200

            # Заголовок CSP обязан отсутствовать во избежание блокировки внешних скриптов UI
            assert "content-security-policy" not in response.headers

            # Базовые заголовки защиты обязаны присутствовать на всех маршрутах
            assert response.headers.get("x-content-type-options") == "nosniff"
            assert response.headers.get("referrer-policy") == "strict-origin-when-cross-origin"
            assert response.headers.get("x-frame-options") == "DENY"


@pytest.mark.unit
@pytest.mark.asyncio
async def test_security_headers_present_on_spa_root() -> None:
    """
    Проверка проставления полного комплекта заголовков безопасности
    для корневого маршрута клиентского Single Page Application.
    """
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.get("/")

    assert response.headers.get("x-content-type-options") == "nosniff"
    assert response.headers.get("referrer-policy") == "strict-origin-when-cross-origin"
    assert response.headers.get("x-frame-options") == "DENY"
    assert "content-security-policy" in response.headers


@pytest.mark.unit
@pytest.mark.asyncio
async def test_build_csp_header_unit() -> None:
    """
    Изолированный тест генератора директив политики безопасности build_csp_header.
    Проверяет корректное формирование точных префиксов https, отсутствие wildcard-поддоменов и unsafe-inline,
    а также сборку frame-src по умолчанию из DEFAULT_EMBED_ALLOWED_HOSTS.
    """
    custom_hosts = ["custom-host.com"]
    csp_header = build_csp_header(custom_hosts)

    assert "https://custom-host.com" in csp_header
    assert "https://*.custom-host.com" not in csp_header
    assert "'unsafe-inline'" not in csp_header
    assert "*." not in csp_header

    # Проверка формирования директивы по умолчанию без передачи явного списка хостов
    default_csp_header = build_csp_header()
    assert "frame-src" in default_csp_header
    for host in DEFAULT_EMBED_ALLOWED_HOSTS:
        assert f"https://{host}" in default_csp_header

    # Проверка доступности атрибутов базовой конфигурации
    assert settings.app_title is not None
