"""
Модульные тесты статического аудита безопасности маршрутов FastAPI (принцип «запрет по умолчанию»).
Инспектируют дерево маршрутов и зависимостей Dependant всех зарегистрированных эндпоинтов /api/v1
в экземпляре app (включая обертки _IncludedRouter с effective_route_contexts() и прямые APIRoute)
и гарантируют, что каждый модифицирующий маршрут защищен проверкой роли (require_user или
require_admin) либо проверкой доверенного источника (verify_trusted_origin).
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any, Final

import pytest
from fastapi import FastAPI
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute

from app.api.deps import require_admin, require_user, verify_trusted_origin
from app.main import app

# Набор модифицирующих HTTP-методов, требующих обязательного контроля доступа
WRITE_HTTP_METHODS: Final[frozenset[str]] = frozenset(
    {
        "POST",
        "PUT",
        "PATCH",
        "DELETE",
    }
)

# Исчерпывающий белый список публичных модифицирующих маршрутов контура аутентификации,
# которые не требуют Bearer-токена, но обязаны проверяться через verify_trusted_origin
PUBLIC_AUTH_WRITE_ENDPOINTS: Final[frozenset[tuple[str, str]]] = frozenset(
    {
        ("POST", "/api/v1/auth/register"),
        ("POST", "/api/v1/auth/login"),
        ("POST", "/api/v1/auth/refresh"),
        ("POST", "/api/v1/auth/logout"),
    }
)


@dataclass(frozen=True, slots=True)
class _ResolvedApiRoute:
    """
    Неизменяемый дескриптор разрешенного маршрута API с полным нормализованным путем
    и набором зависимостей, унаследованных от внешних роутеров и оберток.
    """

    path: str
    route: APIRoute
    inherited_callables: frozenset[Callable[..., Any]]


def _join_route_path(prefix: str, child_path: str) -> str:
    """
    Объединяет префикс родительского роутера и относительный путь дочернего маршрута
    без дублирования префикса и с сохранением закрывающего слеша для корневых маршрутов '/'.
    """
    if not prefix:
        return child_path
    if not child_path:
        return prefix

    normalized_prefix = prefix.rstrip("/")
    if (
        child_path == prefix
        or child_path == normalized_prefix
        or child_path.startswith(f"{normalized_prefix}/")
    ):
        return child_path

    if child_path == "/":
        return f"{normalized_prefix}/"

    return f"{normalized_prefix}/{child_path.lstrip('/')}"


def _collect_dependant_callables(
    root_dependant: Dependant | None,
) -> set[Callable[..., Any]]:
    """
    Обходит дерево зависимостей Dependant от указанного корневого узла
    и возвращает множество всех зарегистрированных вызываемых объектов (callables).
    """
    if root_dependant is None:
        return set()

    callables: set[Callable[..., Any]] = set()
    visited: set[int] = set()
    stack: list[Dependant] = [root_dependant]

    while stack:
        node = stack.pop()
        node_id = id(node)
        if node_id in visited:
            continue
        visited.add(node_id)

        if node.call is not None:
            callables.add(node.call)

        stack.extend(node.dependencies)

    return callables


def _extract_depends_callables(obj: Any) -> set[Callable[..., Any]]:
    """
    Извлекает вызываемые объекты зависимостей с произвольного уровня иерархии
    (обертки include_router, контекста _EffectiveRouteContext, роутера или маршрута)
    из атрибутов dependencies и dependant.
    """
    callables: set[Callable[..., Any]] = set()

    raw_dependencies = getattr(obj, "dependencies", None)
    if raw_dependencies:
        for dep in raw_dependencies:
            dep_callable = getattr(dep, "dependency", None)
            if callable(dep_callable):
                callables.add(dep_callable)

    dependant = getattr(obj, "dependant", None)
    if isinstance(dependant, Dependant):
        callables.update(_collect_dependant_callables(dependant))

    return callables


def _collect_dependency_callables(
    resolved: _ResolvedApiRoute,
) -> set[Callable[..., Any]]:
    """
    Возвращает полное множество вызываемых зависимостей разрешенного маршрута:
    объединение зависимостей самого APIRoute и зависимостей внешних роутеров.
    """
    return _collect_dependant_callables(resolved.route.dependant) | set(
        resolved.inherited_callables
    )


def _iter_v1_api_routes(target_app: FastAPI) -> list[_ResolvedApiRoute]:
    """
    Рекурсивно обходит дерево маршрутов приложения FastAPI, поддерживая внутренние
    обертки _IncludedRouter (через effective_route_contexts), прямые APIRoute
    и вложенные коллекции routes, и возвращает все маршруты с префиксом /api/v1.
    """
    resolved_routes: list[_ResolvedApiRoute] = []
    visited_nodes: set[int] = set()

    def _walk_routes(
        routes: Sequence[Any],
        current_prefix: str,
        current_callables: frozenset[Callable[..., Any]],
    ) -> None:
        for node in routes:
            node_id = id(node)
            if node_id in visited_nodes:
                continue
            visited_nodes.add(node_id)

            # 1. Обработка оберток _IncludedRouter через генератор effective_route_contexts()
            effective_contexts_fn = getattr(node, "effective_route_contexts", None)
            if callable(effective_contexts_fn):
                node_callables = _extract_depends_callables(node)
                for ctx in effective_contexts_fn():
                    orig_route = getattr(ctx, "original_route", None)
                    if not isinstance(orig_route, APIRoute):
                        continue

                    raw_ctx_path = getattr(ctx, "path", None)
                    if isinstance(raw_ctx_path, str) and raw_ctx_path:
                        ctx_path = raw_ctx_path
                    else:
                        raw_path_format = getattr(ctx, "path_format", None)
                        if isinstance(raw_path_format, str) and raw_path_format:
                            ctx_path = raw_path_format
                        else:
                            ctx_path = orig_route.path

                    full_path = _join_route_path(current_prefix, ctx_path)
                    if full_path == "/api/v1" or full_path.startswith("/api/v1/"):
                        combined_callables = (
                            set(current_callables)
                            | node_callables
                            | _extract_depends_callables(ctx)
                        )
                        resolved_routes.append(
                            _ResolvedApiRoute(
                                path=full_path,
                                route=orig_route,
                                inherited_callables=frozenset(combined_callables),
                            )
                        )
                continue

            # 2. Обработка прямых экземпляров APIRoute (включая @app.post / @app.get)
            if isinstance(node, APIRoute):
                full_path = _join_route_path(current_prefix, node.path)
                if full_path == "/api/v1" or full_path.startswith("/api/v1/"):
                    resolved_routes.append(
                        _ResolvedApiRoute(
                            path=full_path,
                            route=node,
                            inherited_callables=current_callables,
                        )
                    )
                continue

            # 3. Резервный обход вложенных роутеров или монтирований с атрибутом routes
            raw_prefix = getattr(node, "prefix", None)
            if isinstance(raw_prefix, str) and raw_prefix:
                node_prefix = raw_prefix
            else:
                raw_path = getattr(node, "path", None)
                node_prefix = raw_path if isinstance(raw_path, str) else ""

            next_prefix = _join_route_path(current_prefix, node_prefix)
            next_callables = current_callables | frozenset(_extract_depends_callables(node))

            nested_routes = getattr(node, "routes", None)
            if isinstance(nested_routes, Sequence):
                _walk_routes(nested_routes, next_prefix, next_callables)
                continue

            nested_app = getattr(node, "app", None)
            app_routes = getattr(nested_app, "routes", None)
            if isinstance(app_routes, Sequence):
                _walk_routes(app_routes, next_prefix, next_callables)

    _walk_routes(target_app.routes, "", frozenset())
    return resolved_routes


def _find_unprotected_v1_write_routes(target_app: FastAPI) -> list[tuple[str, str]]:
    """
    Находит все модифицирующие маршруты /api/v1 (кроме PUBLIC_AUTH_WRITE_ENDPOINTS),
    в дереве зависимостей которых отсутствуют require_user и require_admin.
    """
    violations: list[tuple[str, str]] = []

    for resolved in _iter_v1_api_routes(target_app):
        write_methods = sorted((resolved.route.methods or set()) & WRITE_HTTP_METHODS)
        for method in write_methods:
            if (method, resolved.path) in PUBLIC_AUTH_WRITE_ENDPOINTS:
                continue

            deps = _collect_dependency_callables(resolved)
            if require_user not in deps and require_admin not in deps:
                violations.append((method, resolved.path))

    return violations


@pytest.mark.unit
def test_all_v1_write_routes_require_user_or_admin_by_default() -> None:
    """
    Проверяет выполнение инварианта «запрет по умолчанию»: любой модифицирующий маршрут
    под префиксом /api/v1 (за исключением четырех публичных маршрутов аутентификации)
    обязан включать в дерево зависимостей require_user или require_admin.
    """
    v1_routes = _iter_v1_api_routes(app)
    assert len(v1_routes) > 0

    violations = _find_unprotected_v1_write_routes(app)
    assert violations == [], (
        f"Обнаружены модифицирующие маршруты без require_user или require_admin: {violations}"
    )


@pytest.mark.unit
def test_dependency_inspector_detects_unprotected_write_route() -> None:
    """
    Самопроверка инспектора маршрутов: при добавлении в тестовое приложение
    незащищенного POST-эндпоинта функция _find_unprotected_v1_write_routes
    обязана гарантированно обнаружить нарушение.
    """
    probe_app = FastAPI()

    @probe_app.post("/api/v1/unprotected-probe")
    async def _unprotected_endpoint() -> dict[str, str]:
        return {"status": "unprotected"}

    violations = _find_unprotected_v1_write_routes(probe_app)
    assert violations == [("POST", "/api/v1/unprotected-probe")]


@pytest.mark.unit
def test_public_auth_write_endpoints_require_verify_trusted_origin() -> None:
    """
    Проверяет, что все четыре публичных модифицирующих маршрута аутентификации
    (/register, /login, /refresh, /logout) присутствуют в приложении, защищены
    зависимостью verify_trusted_origin и не требуют предварительного Bearer-токена.
    """
    v1_routes: dict[tuple[str, str], _ResolvedApiRoute] = {
        (method, resolved.path): resolved
        for resolved in _iter_v1_api_routes(app)
        for method in (resolved.route.methods or set())
    }

    for method, path in sorted(PUBLIC_AUTH_WRITE_ENDPOINTS):
        assert (method, path) in v1_routes, f"Маршрут {method} {path} не зарегистрирован"
        deps = _collect_dependency_callables(v1_routes[(method, path)])
        assert verify_trusted_origin in deps, (
            f"Маршрут {method} {path} обязан использовать verify_trusted_origin"
        )
        assert require_user not in deps and require_admin not in deps, (
            f"Публичный маршрут {method} {path} не должен требовать Bearer-токен"
        )


@pytest.mark.unit
def test_events_write_routes_require_admin() -> None:
    """
    Проверяет, что прямые модифицирующие маршруты управления таблицей событий
    (POST /api/v1/events/, PATCH /api/v1/events/{event_id}, DELETE /api/v1/events/{event_id})
    защищены зависимостью require_admin.
    """
    events_write_routes: list[tuple[str, str, _ResolvedApiRoute]] = []

    for resolved in _iter_v1_api_routes(app):
        if not resolved.path.startswith("/api/v1/events"):
            continue
        if resolved.path == "/api/v1/events/{event_id}/submissions":
            continue

        for method in sorted((resolved.route.methods or set()) & WRITE_HTTP_METHODS):
            events_write_routes.append((method, resolved.path, resolved))

    expected_endpoints = {
        ("POST", "/api/v1/events/"),
        ("PATCH", "/api/v1/events/{event_id}"),
        ("DELETE", "/api/v1/events/{event_id}"),
    }
    actual_endpoints = {(method, path) for method, path, _ in events_write_routes}
    assert actual_endpoints == expected_endpoints

    for method, path, resolved in events_write_routes:
        deps = _collect_dependency_callables(resolved)
        assert require_admin in deps, (
            f"Маршрут управления событиями {method} {path} обязан требовать require_admin"
        )


@pytest.mark.unit
def test_auth_me_and_all_submission_routes_require_user() -> None:
    """
    Проверяет, что маршрут профиля GET /api/v1/auth/me и все пять маршрутов
    пользовательских заявок требуют аутентифицированного пользователя (require_user).
    """
    v1_routes: dict[tuple[str, str], _ResolvedApiRoute] = {
        (method, resolved.path): resolved
        for resolved in _iter_v1_api_routes(app)
        for method in (resolved.route.methods or set())
    }

    # 1. Проверка маршрута профиля текущего пользователя
    assert ("GET", "/api/v1/auth/me") in v1_routes
    me_deps = _collect_dependency_callables(v1_routes[("GET", "/api/v1/auth/me")])
    assert require_user in me_deps

    # 2. Проверка всех маршрутов буферного контура пользовательских заявок
    submission_routes = [
        resolved
        for resolved in _iter_v1_api_routes(app)
        if resolved.path.startswith("/api/v1/submissions")
        or resolved.path == "/api/v1/events/{event_id}/submissions"
    ]
    assert len(submission_routes) >= 5

    expected_submission_endpoints = {
        ("POST", "/api/v1/submissions/"),
        ("GET", "/api/v1/submissions/me"),
        ("GET", "/api/v1/submissions/{submission_id}"),
        ("POST", "/api/v1/submissions/{submission_id}/withdraw"),
        ("POST", "/api/v1/events/{event_id}/submissions"),
    }
    actual_submission_endpoints = {
        (method, resolved.path)
        for resolved in submission_routes
        for method in (resolved.route.methods or set()) - {"HEAD", "OPTIONS"}
    }
    assert expected_submission_endpoints.issubset(actual_submission_endpoints)

    for resolved in submission_routes:
        deps = _collect_dependency_callables(resolved)
        assert require_user in deps, f"Маршрут заявок {resolved.path} обязан требовать require_user"
