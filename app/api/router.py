"""
Корневой агрегатор маршрутизаторов версионированного REST API приложения History Timeline.
Объединяет системные эндпоинты мониторинга, публичные и административные маршруты
исторических событий, контур аутентификации и пользовательских заявок в единый api_router.
"""

from fastapi import APIRouter

from app.api.endpoints import auth, events, health, submissions

# Создание главного агрегирующего роутера для всех эндпоинтов приложения
api_router = APIRouter()

# Регистрация системного роутера мониторинга состояния сервиса
api_router.include_router(
    health.router,
    prefix="",
    tags=["System"],
)

# Регистрация роутера операций над сущностями исторических событий
api_router.include_router(
    events.router,
    prefix="/events",
    tags=["Events"],
)

# Регистрация роутера аутентификации и управления пользовательскими сессиями
api_router.include_router(
    auth.router,
    prefix="/auth",
    tags=["Auth"],
)

# Регистрация основного роутера коллекции пользовательских заявок
api_router.include_router(
    submissions.router,
    prefix="/submissions",
    tags=["Submissions"],
)

# Регистрация роутера предложений правок к опубликованным событиям
api_router.include_router(
    submissions.event_submissions_router,
    prefix="/events",
    tags=["Submissions"],
)

# Явное декларирование публичного интерфейса модуля
__all__: list[str] = ["api_router"]
