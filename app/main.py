"""
Главный модуль приложения History Timeline API.
Настраивает жизненный цикл сервиса, централизованную обработку доменных исключений,
санитизацию ошибок валидации аутентификации, стек middleware, раздачу статики
и изолированный fallback для SPA-маршрутизации.
"""

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request, status
from fastapi.encoders import jsonable_encoder
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import IntegrityError

from app.api.router import api_router
from app.core.config.config import settings
from app.core.config.python_spec import verify_python_environment
from app.core.database.database import engine
from app.core.exceptions import (
    AuthenticationError,
    DomainError,
    DuplicatePendingSubmissionError,
    EmailAlreadyRegisteredError,
    EventNotFoundError,
    InvalidDateRangeError,
    InvalidParentRankError,
    PermissionDeniedError,
    StaleEventVersionError,
    SubmissionLimitExceededError,
    SubmissionNotFoundError,
    SubmissionStateError,
    UntrustedOriginError,
)
from app.core.logger import logger, setup_logging
from app.core.security.passwords import (
    get_password_blocklist_size,
    shutdown_password_executor,
)
from app.middleware.body_size import BodySizeLimitMiddleware
from app.middleware.security_headers import SecurityHeadersMiddleware

# Первичная инициализация структурированного логирования приложения
setup_logging()

# Контроль окружения: аварийная остановка процесса при несоответствии версии Python 3.14.7
verify_python_environment()


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None]:
    """
    Управление жизненным циклом (Lifespan) приложения FastAPI.
    Регистрирует запуск сервиса и объем словаря скомпрометированных паролей,
    а при остановке гарантирует закрытие пула потоков хеширования и пула соединений СУБД.
    """
    # Фиксация события старта веб-сервиса и объема загруженного блоклиста паролей
    logger.info(
        "Запуск сервиса %s v%s...",
        settings.app_title,
        settings.app_version,
    )
    blocklist_size = get_password_blocklist_size()
    logger.info(
        "Загружен словарь скомпрометированных паролей: %d записей.",
        blocklist_size,
    )

    try:
        yield
    finally:
        # Остановка выделенного пула потоков Argon2id и закрытие соединений asyncpg
        shutdown_password_executor()
        await engine.dispose()
        logger.info(
            "Сервис %s успешно остановлен, пул потоков и пул соединений освобождены.",
            settings.app_title,
        )


# Инициализация основного экземпляра приложения FastAPI
# debug=False принудительно отключает ServerErrorMiddleware для защиты от утечки трассировок
app = FastAPI(
    title=settings.app_title,
    version=settings.app_version,
    lifespan=lifespan,
    debug=False,
)


# --- Централизованная обработка исключений ---


@app.exception_handler(AuthenticationError)
async def authentication_error_handler(
    request: Request,
    exc: AuthenticationError,
) -> JSONResponse:
    """
    Обработка ошибок аутентификации и недействительных токенов (401 Unauthorized).
    Формирует заголовок WWW-Authenticate в соответствии со стандартом RFC 6750.
    """
    www_authenticate = (
        f'Bearer error="{exc.www_authenticate_error}"' if exc.www_authenticate_error else "Bearer"
    )
    return JSONResponse(
        status_code=status.HTTP_401_UNAUTHORIZED,
        content={"detail": exc.message},
        headers={"WWW-Authenticate": www_authenticate},
    )


@app.exception_handler(PermissionDeniedError)
@app.exception_handler(UntrustedOriginError)
async def forbidden_error_handler(
    request: Request,
    exc: PermissionDeniedError | UntrustedOriginError,
) -> JSONResponse:
    """
    Обработка отказа в доступе по ролевой модели или недоверенного источника запроса
    (403 Forbidden).
    """
    return JSONResponse(
        status_code=status.HTTP_403_FORBIDDEN,
        content={"detail": exc.message},
    )


@app.exception_handler(EventNotFoundError)
async def event_not_found_handler(
    request: Request,
    exc: EventNotFoundError,
) -> JSONResponse:
    """Обработка попытки доступа к несуществующему событию (404 Not Found)."""
    return JSONResponse(
        status_code=status.HTTP_404_NOT_FOUND,
        content={"detail": exc.message},
    )


@app.exception_handler(SubmissionNotFoundError)
async def submission_not_found_handler(
    request: Request,
    exc: SubmissionNotFoundError,
) -> JSONResponse:
    """Обработка попытки доступа к несуществующей или чужой заявке (404 Not Found)."""
    return JSONResponse(
        status_code=status.HTTP_404_NOT_FOUND,
        content={"detail": exc.message},
    )


@app.exception_handler(EmailAlreadyRegisteredError)
@app.exception_handler(DuplicatePendingSubmissionError)
@app.exception_handler(SubmissionLimitExceededError)
@app.exception_handler(StaleEventVersionError)
@app.exception_handler(SubmissionStateError)
async def conflict_domain_error_handler(
    request: Request,
    exc: (
        EmailAlreadyRegisteredError
        | DuplicatePendingSubmissionError
        | SubmissionLimitExceededError
        | StaleEventVersionError
        | SubmissionStateError
    ),
) -> JSONResponse:
    """
    Обработка конфликтов состояния учетных записей, версий событий и заявок (409 Conflict).
    """
    return JSONResponse(
        status_code=status.HTTP_409_CONFLICT,
        content={"detail": exc.message},
    )


@app.exception_handler(InvalidDateRangeError)
async def invalid_date_range_handler(
    request: Request,
    exc: InvalidDateRangeError,
) -> JSONResponse:
    """Обработка ошибок хронологических границ и невалидных диапазонов (400 Bad Request)."""
    return JSONResponse(
        status_code=status.HTTP_400_BAD_REQUEST,
        content={"detail": exc.message},
    )


@app.exception_handler(InvalidParentRankError)
async def invalid_parent_rank_handler(
    request: Request,
    exc: InvalidParentRankError,
) -> JSONResponse:
    """Обработка нарушения иерархии рангов масштабирования событий (400 Bad Request)."""
    return JSONResponse(
        status_code=status.HTTP_400_BAD_REQUEST,
        content={"detail": exc.message},
    )


@app.exception_handler(DomainError)
async def domain_error_handler(
    request: Request,
    exc: DomainError,
) -> JSONResponse:
    """
    Централизованный перехватчик базовых доменных исключений DomainError.
    Обрабатывает базовые бизнес-ошибки и любые подклассы DomainError, не имеющие
    специфического статус-кода, возвращая статус 400 Bad Request вместо непредвиденного 500.
    """
    return JSONResponse(
        status_code=status.HTTP_400_BAD_REQUEST,
        content={"detail": exc.message},
    )


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(
    request: Request,
    exc: RequestValidationError,
) -> Response:
    """
    Обработка ошибок валидации входных данных Pydantic (422 Unprocessable Content).
    Для эндпоинтов контура аутентификации (/api/v1/auth) очищает ключи input и ctx,
    предотвращая утечку паролей в ответах об ошибках валидации.
    """
    if request.url.path == "/api/v1/auth" or request.url.path.startswith("/api/v1/auth/"):
        sanitized_errors = [
            {key: value for key, value in err.items() if key not in {"input", "ctx"}}
            for err in exc.errors()
        ]
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            content={"detail": jsonable_encoder(sanitized_errors)},
        )

    return await request_validation_exception_handler(request, exc)


@app.exception_handler(IntegrityError)
async def integrity_error_handler(
    request: Request,
    exc: IntegrityError,
) -> JSONResponse:
    """
    Обработка аппаратных ограничений целостности базы данных (409 Conflict).
    Логирование уровня ERROR с трассировкой стека (exc_info=True) фиксирует
    точное имя нарушенного ограничения CheckConstraint, внешнего ключа или уникальности,
    предотвращая потерю диагностического контекста в тестах и CI/CD при сокрытии деталей.
    """
    # Логирование полной информации об исключении базы данных на уровне ERROR со стеком вызовов
    logger.error("Конфликт целостности данных СУБД (IntegrityError): %s", exc, exc_info=True)
    return JSONResponse(
        status_code=status.HTTP_409_CONFLICT,
        content={"detail": "Нарушение ограничений целостности данных базы данных."},
    )


@app.exception_handler(status.HTTP_500_INTERNAL_SERVER_ERROR)
@app.exception_handler(Exception)
async def global_exception_handler(
    request: Request,
    exc: Exception,
) -> JSONResponse:
    """
    Глобальный перехватчик непредвиденных системных исключений (500 Internal Server Error).
    Зарегистрирован как на статус 500, так и на базовый класс Exception.
    Логирует полный стек вызовов и предотвращает утечку внутренней технической информации клиенту.
    """
    logger.error(
        "Необработанное исключение при обработке запроса: %s",
        exc,
        exc_info=True,
    )
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"detail": "Внутренняя ошибка сервера."},
    )


# --- Стек Middleware ---

# В Starlette слои middleware регистрируются через user_middleware.insert(0, ...),
# поэтому порядок их сборки инвертирован относительно последовательности вызовов:
# Слой, зарегистрированный первым (BodySizeLimitMiddleware), оказывается самым внутренним,
# а слой, зарегистрированный последним (SecurityHeadersMiddleware), становится внешней оболочкой.
#
# Порядок прохождения входящего HTTP-запроса от клиента:
# 1. SecurityHeadersMiddleware — внешняя граница; встречает запрос первым и гарантированно
#    снабжает заголовками безопасности все исходящие ответы (включая ошибку 413 от BodySizeLimit).
# 2. GZipMiddleware — сжатие исходящих ответов размером более 1000 байт.
# 3. CORSMiddleware — заголовки совместного использования ресурсов между источниками.
# 4. BodySizeLimitMiddleware — внутренний барьер перед обработчиками эндпоинтов; выполняет
#    предвалидацию Content-Length и потоковый подсчет байтов тела входящего запроса.

# 1. Потоковый контроль предельного размера тела входящего запроса (защита от DoS)
app.add_middleware(
    BodySizeLimitMiddleware,
    max_body_bytes=settings.max_request_body_bytes,
)

# 2. Настройка правил совместного использования ресурсов между разными источниками (CORS)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 3. Сжатие ответов, превышающих 1000 байт, алгоритмом Gzip для экономии трафика
app.add_middleware(
    GZipMiddleware,
    minimum_size=1000,
)

# 4. Установка заголовков безопасности HTTP и политики Content Security Policy (CSP)
app.add_middleware(SecurityHeadersMiddleware)


# --- Маршрутизация API и статические ресурсы ---

# Подключение центрального маршрутизатора API версионирования v1
app.include_router(
    api_router,
    prefix="/api/v1",
)

# Определение пути к клиентской директории приложения
FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"

# Монтирование раздачи статических файлов интерфейса (CSS, JS, иконки)
if FRONTEND_DIR.exists():
    app.mount(
        "/static",
        StaticFiles(directory=FRONTEND_DIR),
        name="static",
    )


@app.get("/{full_path:path}", include_in_schema=False)
async def serve_spa(full_path: str, request: Request) -> Response:
    """
    Перехватчик клиентских путей для поддержки HTML5 History API (SPA-роутер).
    Изолирует системные эндпоинты API и служебные пути по первому сегменту URL,
    предотвращая ложную отдачу HTML-каркаса интерфейса вместо статуса 404 JSON.
    """
    # Нормализация входящего пути со снятием краевых слешей
    normalized_path = full_path.strip("/")
    # Разделение пути на составляющие сегменты
    segments = normalized_path.split("/") if normalized_path else []
    # Извлечение первого сегмента для точного соответствия
    first_segment = segments[0].lower() if segments else ""

    # Изоляция несуществующих маршрутов API: возвращает JSON 404
    if first_segment == "api":
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content={"detail": "Эндпоинт API не найден."},
        )

    # Изоляция служебных маршрутов документации и статических ресурсов: возвращает JSON 404
    if first_segment in {"static", "docs", "redoc", "openapi.json"}:
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content={"detail": "Запрашиваемый ресурс не найден."},
        )

    # Отдача главного файла SPA для клиентской маршрутизации
    index_file = FRONTEND_DIR / "index.html"
    if index_file.exists():
        return FileResponse(index_file)

    # Запасной ответ при отсутствии собранного фронтенда
    return JSONResponse(
        status_code=status.HTTP_200_OK,
        content={"message": "Frontend is under construction"},
    )
