"""
Модульные тесты проверки отдачи статических файлов и SPA-маршрутизации.
Валидирует отдачу index.html, стилей CSS, JavaScript-модулей интерфейса и таймлайна,
регрессионную целостность путей, контракт жизненного цикла представлений в роутере,
синхронизацию доменных перечислений и числовых констант между бэкендом и клиентскими модулями.
"""

import re

import pytest
from fastapi import status
from httpx import AsyncClient

from app.core.constants import (
    ANCIENT_COUNTRY_CODE,
    DEFAULT_COUNTRY_CODE,
    DISPLAY_NAME_MAX_LENGTH,
    DISPLAY_NAME_MIN_LENGTH,
    EMAIL_MAX_LENGTH,
    EVENT_DESCRIPTION_MAX_LENGTH,
    MAX_COUNTRY_FILTER_ITEMS,
    PASSWORD_MAX_LENGTH,
    PASSWORD_MIN_LENGTH,
)
from app.core.enums import EventCategory, EventCountry, EventRank


@pytest.mark.unit
async def test_serve_index_html(async_client: AsyncClient) -> None:
    """
    Проверка успешной отдачи корневого HTML-файла SPA-приложения.
    Валидирует статус 200 OK, MIME-тип text/html и наличие точки монтирования app-root.
    """
    # Выполнение асинхронного GET-запроса к корню веб-приложения
    response = await async_client.get("/")

    # Проверка успешного HTTP-статуса ответа сервера
    assert response.status_code == status.HTTP_200_OK

    # Проверка корректности MIME-типа документа
    assert "text/html" in response.headers["content-type"]

    # Проверка присутствия базового DOM-контейнера для динамического рендеринга
    assert 'id="app-root"' in response.text


@pytest.mark.unit
async def test_serve_static_css(async_client: AsyncClient) -> None:
    """
    Проверка отдачи таблицы стилей из директории статики.
    Валидирует статус 200 OK и присутствие базовых CSS-переменных темы.
    """
    # Выполнение GET-запроса к файлу стилей
    response = await async_client.get("/static/css/style.css")

    # Проверка успешности ответа сервера
    assert response.status_code == status.HTTP_200_OK

    # Проверка наличия ключевых CSS-переменных темной темы интерфейса
    assert "--bg-primary" in response.text


@pytest.mark.unit
async def test_spa_client_routing_fallback(async_client: AsyncClient) -> None:
    """
    Проверка перехвата произвольных клиентских путей (SPA Fallback).
    Запрос к несуществующему на бэкенде маршруту должен возвращать базовый index.html со статусом 200 OK.
    """
    # Выполнение GET-запроса к клиентскому маршруту SPA
    response = await async_client.get("/events/new")

    # Проверка успешного статуса возврата каркаса вместо ошибки 404
    assert response.status_code == status.HTTP_200_OK

    # Проверка типа контента возвращенного HTML-документа
    assert "text/html" in response.headers["content-type"]

    # Проверка отдачи полноценного HTML-каркаса с точкой монтирования
    assert 'id="app-root"' in response.text


@pytest.mark.unit
@pytest.mark.parametrize(
    "path",
    [
        "/static/js/app.js",
        "/static/js/router.js",
        "/static/js/services/api.js",
        "/static/js/views/home.js",
        "/static/js/views/create_event.js",
        "/static/js/views/admin.js",
    ],
)
async def test_serve_static_js(async_client: AsyncClient, path: str) -> None:
    """
    Параметризованная проверка успешной отдачи JavaScript-модулей приложения.
    Валидирует статус 200 OK и MIME-тип javascript в заголовке Content-Type.
    """
    # Выполнение асинхронного GET-запроса к статическому JavaScript-файлу
    response = await async_client.get(path)

    # Проверка успешности отдачи статического ресурса
    assert response.status_code == status.HTTP_200_OK

    # Проверка наличия подстроки javascript в заголовке Content-Type в нижнем регистре
    assert "javascript" in response.headers["content-type"].lower()


@pytest.mark.unit
@pytest.mark.parametrize(
    "path",
    [
        "/static/js/timeline/constants.js",
        "/static/js/timeline/calendar.js",
        "/static/js/timeline/scale.js",
        "/static/js/timeline/viewport.js",
        "/static/js/timeline/ticks.js",
        "/static/js/timeline/format.js",
        "/static/js/timeline/renderer.js",
        "/static/js/timeline/controller.js",
    ],
)
async def test_serve_timeline_static_js(async_client: AsyncClient, path: str) -> None:
    """
    Параметризованная проверка отдачи всех восьми JavaScript-модулей ядра таймлайна.
    Контролирует сетевую доступность клиентских файлов хронологической шкалы,
    математических проекций, календарных преобразований и рендеринга.
    Валидирует статус 200 OK и наличие подстроки javascript в заголовке Content-Type.
    """
    # Выполнение асинхронного GET-запроса к модулю ядра таймлайна
    response = await async_client.get(path)

    # Проверка успешного HTTP-статуса ответа сервера
    assert response.status_code == status.HTTP_200_OK

    # Проверка корректности MIME-типа ответа (application/javascript или text/javascript)
    assert "javascript" in response.headers["content-type"].lower()


@pytest.mark.unit
@pytest.mark.parametrize(
    "path",
    [
        "/static/js/timeline/rankMapping.js",
        "/static/js/timeline/loadWindow.js",
        "/static/js/timeline/markers.js",
        "/static/js/timeline/eventStore.js",
    ],
)
async def test_serve_substep_2b_timeline_modules(
    async_client: AsyncClient,
    path: str,
) -> None:
    """
    Параметризованная проверка отдачи четырех новых JavaScript-модулей подшага 2б.
    Валидирует доставку модулей маппинга рангов, окна упреждающей загрузки,
    геометрии маркеров и хранилища событий со статусом 200 OK и корректным MIME-типом.
    """
    # Выполнение GET-запроса к новому модулю каталога timeline
    response = await async_client.get(path)

    # Проверка успешности HTTP-ответа сервера
    assert response.status_code == status.HTTP_200_OK

    # Проверка наличия признака JavaScript в заголовке Content-Type
    assert "javascript" in response.headers["content-type"].lower()


@pytest.mark.unit
async def test_rank_mapping_enum_synchronization(
    async_client: AsyncClient,
) -> None:
    """
    Проверка кросс-контурной синхронизации списка рангов модуля rankMapping.js
    с серверным перечислением EventRank (подзадача 12.6).
    Гарантирует идентичность состава рангов и монотонное соответствие порядка глубины depth_level().
    """
    # Получение текстового содержимого клиентского модуля rankMapping.js
    response = await async_client.get("/static/js/timeline/rankMapping.js")
    assert response.status_code == status.HTTP_200_OK

    # Формирование эталонного списка рангов на основе серверного перечисления EventRank
    expected_ranks = [rank.value for rank in sorted(EventRank, key=lambda r: r.depth_level())]

    # Валидация полноты серверного перечисления (ровно 8 уровней детализации)
    assert len(expected_ranks) == 8

    # Проверка монотонного возрастания позиций рангов в отдаваемом тексте модуля
    last_index = -1
    for rank_value in expected_ranks:
        pos = response.text.find(rank_value)
        # Убеждаемся, что каждый серверный ранг присутствует в исходном коде клиента
        assert pos != -1, f"Ранг '{rank_value}' не найден в коде rankMapping.js"
        # Убеждаемся, что текущий ранг расположен строго позже предыдущего (порядок сохранен)
        assert pos > last_index, f"Ранг '{rank_value}' нарушает порядок иерархии в rankMapping.js"
        last_index = pos


@pytest.mark.unit
async def test_router_js_content_integrity(async_client: AsyncClient) -> None:
    """
    Регрессионная проверка целостности содержимого клиентского маршрутизатора router.js.
    Контролирует корректность путей импорта представлений, а также наличие архитектурного
    контракта жизненного цикла экранов (переменной currentUnmount, вызова функции очистки
    currentUnmount(), изолированного блока перехвата unmountError и точки монтирования mount).
    Это исключает утечки памяти при переключении экранов с Canvas-анимациями и слушателями событий.
    """
    # Запрос содержимого модуля маршрутизации
    response = await async_client.get("/static/js/router.js")

    # Проверка успешной отдачи файла роутера
    assert response.status_code == status.HTTP_200_OK

    # Контроль отсутствия опечатки импорта в пути файла
    assert "/views/reate_event.js" not in response.text

    # Контроль обязательного наличия легитимного пути к представлению создания события
    assert "/views/create_event.js" in response.text

    # Контроль объявления переменной отслеживания активной функции очистки ресурсов
    assert "currentUnmount" in response.text

    # Контроль гарантированного вызова функции размонтирования перед сменой экрана
    assert "currentUnmount()" in response.text

    # Контроль наличия изолированного перехвата исключений очистки памяти
    assert "unmountError" in response.text

    # Контроль вызова метода монтирования нового экрана
    assert "mount(" in response.text


@pytest.mark.unit
@pytest.mark.parametrize(
    "path, expected_status, expected_body_token",
    [
        ("/api-guide", status.HTTP_200_OK, 'id="app-root"'),
        ("/documentation", status.HTTP_200_OK, 'id="app-root"'),
        (
            "/api/v1/unknown",
            status.HTTP_404_NOT_FOUND,
            "Эндпоинт API не найден.",
        ),
        (
            "/static/missing.js",
            status.HTTP_404_NOT_FOUND,
            "Not Found",
        ),
    ],
)
async def test_route_segment_isolation_spa_and_service_paths(
    async_client: AsyncClient,
    path: str,
    expected_status: int,
    expected_body_token: str,
) -> None:
    """
    Параметризованная проверка изоляции сегментов пути клиентского SPA-роутера.
    Подтверждает отдачу HTML-каркаса для клиентских маршрутов со служебными
    подстроками в названии (/api-guide, /documentation) и возврат JSON 404 для
    служебных пространств. Смонтированное приложение StaticFiles возвращает
    стандартное сообщение Starlette 'Not Found', тогда как роутер serve_spa
    изолирует эндпоинты API с кастомным сообщением 'Эндпоинт API не найден.'.
    """
    # Выполнение асинхронного GET-запроса по проверяемому маршруту
    response = await async_client.get(path)

    # Проверка соответствия статус-кода ожидаемому значению
    assert response.status_code == expected_status

    # Валидация успешной отдачи клиентского HTML-каркаса
    if expected_status == status.HTTP_200_OK:
        assert "text/html" in response.headers["content-type"]
        assert expected_body_token in response.text
    # Валидация изолированного возврата ошибки для служебных маршрутов
    else:
        assert "application/json" in response.headers.get("content-type", "")
        assert response.json() == {"detail": expected_body_token}


@pytest.mark.unit
@pytest.mark.parametrize(
    "path",
    [
        "/static/js/timeline/layout.js",
        "/static/js/timeline/hitTest.js",
        "/static/js/timeline/selection.js",
        "/static/js/components/detailPanel.js",
        "/static/js/timeline/focus.js",
    ],
)
async def test_serve_step_3_interactive_modules(
    async_client: AsyncClient,
    path: str,
) -> None:
    """
    Параметризованная проверка сетевой отдачи пяти интерактивных модулей шага 3.
    Контролирует доступность модулей компоновки дорожек, детекции курсора,
    хранилища выбора, компонента боковой панели и фокусировки на событиях со статусом 200 OK и JavaScript MIME-типом.
    """
    response = await async_client.get(path)

    assert response.status_code == status.HTTP_200_OK
    assert "javascript" in response.headers["content-type"].lower()


@pytest.mark.unit
async def test_layout_rank_enum_synchronization(
    async_client: AsyncClient,
) -> None:
    """
    Проверка кросс-контурной синхронизации списка рангов модуля layout.js
    с серверным перечислением EventRank.
    Гарантирует, что шкала приоритетов компоновки в клиенте строго соответствует
    серверному порядку возрастания глубины детализации (depth_level), предотвращая
    ошибки вытеснения макрособытий при дефиците дорожек на таймлайне.
    """
    # Получение содержимого клиентского модуля layout.js
    response = await async_client.get("/static/js/timeline/layout.js")
    assert response.status_code == status.HTTP_200_OK

    # Формирование эталонного списка рангов по возрастанию глубины детализации
    expected_ranks = [rank.value for rank in sorted(EventRank, key=lambda r: r.depth_level())]
    assert len(expected_ranks) == 8

    # Проверка монотонного возрастания позиций рангов в коде layout.js
    last_index = -1
    for rank_value in expected_ranks:
        pos = response.text.find(rank_value)
        assert pos != -1, f"Ранг '{rank_value}' не найден в коде layout.js"
        assert pos > last_index, f"Ранг '{rank_value}' нарушает порядок иерархии в layout.js"
        last_index = pos


@pytest.mark.unit
@pytest.mark.parametrize(
    "path",
    [
        "/static/js/timeline/categories.js",
        "/static/js/timeline/layers.js",
        "/static/js/components/clock.js",
        "/static/js/components/layerPanel.js",
    ],
)
async def test_serve_step_4a_layer_and_clock_modules(
    async_client: AsyncClient,
    path: str,
) -> None:
    """
    Параметризованная проверка сетевой отдачи четырех модулей шага 4а (слои и часы).
    Контролирует доступность реестра категорий, модели слоев, компонента часов
    и панели управления слоями со статусом 200 OK и JavaScript MIME-типом.
    """
    response = await async_client.get(path)

    assert response.status_code == status.HTTP_200_OK
    assert "javascript" in response.headers["content-type"].lower()


@pytest.mark.unit
async def test_category_registry_enum_synchronization(
    async_client: AsyncClient,
) -> None:
    """
    Проверка кросс-контурной синхронизации реестра категорий categories.js
    с серверным перечислением EventCategory.
    Гарантирует идентичность состава категорий и сохранение монотонного порядка их объявления.
    """
    response = await async_client.get("/static/js/timeline/categories.js")
    assert response.status_code == status.HTTP_200_OK

    expected_categories = [cat.value for cat in EventCategory]
    assert len(expected_categories) == 4

    last_pos = -1
    for cat_val in expected_categories:
        pos = response.text.find(f"'{cat_val}'")
        if pos == -1:
            pos = response.text.find(f'"{cat_val}"')
        assert pos != -1, f"Категория '{cat_val}' не найдена в коде categories.js"
        assert pos > last_pos, (
            f"Категория '{cat_val}' нарушает порядок перечисления в categories.js"
        )
        last_pos = pos


@pytest.mark.unit
async def test_event_description_max_length_constant_synchronization(
    async_client: AsyncClient,
) -> None:
    """
    Проверка кросс-контурной синхронизации максимальной длины описания события
    между клиентским файлом constants.js и серверным модулем ядра app/core/constants.py.
    """
    response = await async_client.get("/static/js/timeline/constants.js")
    assert response.status_code == status.HTTP_200_OK

    match = re.search(
        r"export\s+const\s+EVENT_DESCRIPTION_MAX_LENGTH\s*=\s*(\d+)",
        response.text,
    )
    assert match is not None, (
        "Константа EVENT_DESCRIPTION_MAX_LENGTH не найдена в файле constants.js"
    )

    client_limit = int(match.group(1))
    assert client_limit == EVENT_DESCRIPTION_MAX_LENGTH


@pytest.mark.unit
@pytest.mark.parametrize(
    "path",
    [
        "/static/js/services/session.js",
        "/static/js/services/auth.js",
        "/static/js/navigation.js",
        "/static/js/components/authMenu.js",
        "/static/js/views/login.js",
        "/static/js/views/register.js",
        "/static/js/views/my_submissions.js",
    ],
)
async def test_serve_step_5a_auth_and_submission_modules(
    async_client: AsyncClient,
    path: str,
) -> None:
    """
    Параметризованная проверка сетевой отдачи семи новых JavaScript-модулей шага 5а.
    Контролирует доступность сервисов сессий и аутентификации, модулей навигации
    и меню пользователя, а также представлений входа, регистрации и заявок со статусом
    200 OK и MIME-типом JavaScript.
    """
    response = await async_client.get(path)

    assert response.status_code == status.HTTP_200_OK
    assert "javascript" in response.headers["content-type"].lower()


@pytest.mark.unit
async def test_router_js_contains_auth_and_submission_routes(
    async_client: AsyncClient,
) -> None:
    """
    Проверка наличия клиентских маршрутов аутентификации и пользовательских заявок
    (/login, /register, /submissions, /events/edit) в таблице маршрутов router.js.
    """
    response = await async_client.get("/static/js/router.js")
    assert response.status_code == status.HTTP_200_OK

    for route_path in ("/login", "/register", "/submissions", "/events/edit"):
        assert f"'{route_path}'" in response.text or f'"{route_path}"' in response.text, (
            f"Маршрут '{route_path}' не найден в коде router.js"
        )


@pytest.mark.unit
@pytest.mark.parametrize(
    ("constant_name", "expected_value"),
    [
        ("PASSWORD_MIN_LENGTH", PASSWORD_MIN_LENGTH),
        ("PASSWORD_MAX_LENGTH", PASSWORD_MAX_LENGTH),
        ("DISPLAY_NAME_MIN_LENGTH", DISPLAY_NAME_MIN_LENGTH),
        ("DISPLAY_NAME_MAX_LENGTH", DISPLAY_NAME_MAX_LENGTH),
        ("EMAIL_MAX_LENGTH", EMAIL_MAX_LENGTH),
    ],
)
async def test_auth_validation_constants_synchronization(
    async_client: AsyncClient,
    constant_name: str,
    expected_value: int,
) -> None:
    """
    Параметризованная проверка кросс-контурной синхронизации констант валидации
    аутентификации между клиентским модулем timeline/constants.js и серверным
    модулем ядра app/core/constants.py.
    """
    response = await async_client.get("/static/js/timeline/constants.js")
    assert response.status_code == status.HTTP_200_OK

    match = re.search(
        rf"export\s+const\s+{constant_name}\s*=\s*(\d+)",
        response.text,
    )
    assert match is not None, f"Константа {constant_name} не найдена в файле constants.js"

    client_limit = int(match.group(1))
    assert client_limit == expected_value, (
        f"Значение {constant_name} в constants.js ({client_limit}) "
        f"не совпадает с серверным ({expected_value})"
    )


@pytest.mark.unit
@pytest.mark.parametrize(
    "path",
    [
        "/static/js/timeline/countries.js",
        "/static/js/timeline/countryFilter.js",
        "/static/js/components/countryPanel.js",
        "/static/js/components/countryPicker.js",
    ],
)
async def test_serve_country_filter_modules(
    async_client: AsyncClient,
    path: str,
) -> None:
    """
    Параметризованная проверка сетевой отдачи четырех новых JavaScript-модулей
    подсистемы фильтрации и выбора стран.
    Валидирует статус 200 OK и наличие признака JavaScript в заголовке Content-Type.
    """
    response = await async_client.get(path)

    assert response.status_code == status.HTTP_200_OK
    assert "javascript" in response.headers["content-type"].lower()


@pytest.mark.unit
async def test_country_registry_enum_synchronization(
    async_client: AsyncClient,
) -> None:
    """
    Проверка кросс-контурного 100%-ного совпадения состава всех 196 кодов стран
    между серверным перечислением EventCountry и клиентским модулем countries.js.
    """
    response = await async_client.get("/static/js/timeline/countries.js")
    assert response.status_code == status.HTTP_200_OK

    expected_codes = {country.value for country in EventCountry}
    assert len(expected_codes) == 196

    client_codes = re.findall(r"code\s*:\s*['\"]([A-Z]{2})['\"]", response.text)
    assert len(client_codes) == len(expected_codes), (
        f"Количество кодов в countries.js ({len(client_codes)}) "
        f"не совпадает с EventCountry ({len(expected_codes)})"
    )
    assert set(client_codes) == expected_codes, (
        f"Расхождение кодов стран: "
        f"только на клиенте={sorted(set(client_codes) - expected_codes)}, "
        f"только на сервере={sorted(expected_codes - set(client_codes))}"
    )


@pytest.mark.unit
@pytest.mark.parametrize(
    ("constant_name", "expected_value"),
    [
        ("DEFAULT_COUNTRY_CODE", DEFAULT_COUNTRY_CODE),
        ("ANCIENT_COUNTRY_CODE", ANCIENT_COUNTRY_CODE),
        ("MAX_COUNTRY_FILTER_ITEMS", MAX_COUNTRY_FILTER_ITEMS),
    ],
)
async def test_country_constants_synchronization(
    async_client: AsyncClient,
    constant_name: str,
    expected_value: str | int,
) -> None:
    """
    Параметризованная проверка кросс-контурной синхронизации констант подсистемы стран
    между клиентским модулем countries.js / constants.js и app/core/constants.py.
    """
    if constant_name == "MAX_COUNTRY_FILTER_ITEMS":
        target_path = "/static/js/timeline/constants.js"
        pattern = rf"export\s+const\s+{constant_name}\s*=\s*(\d+)"
    else:
        target_path = "/static/js/timeline/countries.js"
        pattern = rf"export\s+const\s+{constant_name}\s*=\s*['\"]([A-Z]{{2}})['\"]"

    response = await async_client.get(target_path)
    assert response.status_code == status.HTTP_200_OK

    match = re.search(pattern, response.text)
    assert match is not None, f"Константа {constant_name} не найдена в {target_path}"

    raw_value = match.group(1)
    client_value: str | int = int(raw_value) if isinstance(expected_value, int) else raw_value
    assert client_value == expected_value, (
        f"Значение {constant_name} в {target_path} ({client_value}) "
        f"не совпадает с серверным ({expected_value})"
    )
