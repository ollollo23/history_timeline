/**
 * Модуль клиентского API-сервиса для асинхронного взаимодействия с REST API бэкенда.
 * Использует нативный интерфейс Fetch API без сторонних библиотек.
 */

// Базовый URL-префикс всех эндпоинтов с версионированием API v1
const API_BASE = '/api/v1';

/**
 * Предельное время ожидания ответа REST API по умолчанию в миллисекундах (15 секунд).
 */
export const API_REQUEST_TIMEOUT_MS = 15000;

/**
 * Доменный класс ошибок клиентского API-сервиса.
 * Инкапсулирует понятное сообщение, числовой HTTP-статус и исходные детали ответа.
 *
 * @param {string} message Человекочитаемое сообщение об ошибке.
 * @param {number|null} [status=null] Числовой HTTP-статус ответа или null для сетевых отказов и таймаутов.
 * @param {unknown} [detail=null] Исходные детали ошибки из тела ответа бэкенда (FastAPI detail).
 * @param {Object} [options={}] Дополнительные опции стандартного конструктора Error (например, { cause }).
 */
export class ApiError extends Error {
    constructor(message, status = null, detail = null, options = {}) {
        super(message, options);
        this.name = 'ApiError';
        this.status = status;
        this.detail = detail;
        if (options && options.cause && !this.cause) {
            this.cause = options.cause;
        }
    }
}

/**
 * Создает объединенный сигнал отмены запроса с поддержкой ограничения времени ожидания (таймаута).
 * Безопасно комбинирует внешний сигнал отмены и внутренний таймер через AbortSignal.any.
 * При отсутствии поддержки AbortSignal.any или AbortSignal.timeout в среде исполнения возвращает внешний сигнал.
 *
 * @param {AbortSignal|null} [externalSignal=null] Внешний сигнал прерывания запроса (например, от контроллера или хранилища).
 * @param {number} [timeoutMs=API_REQUEST_TIMEOUT_MS] Лимит времени ожидания ответа в миллисекундах.
 * @returns {AbortSignal|null} Результирующий сигнал отмены или null.
 */
export function createRequestSignal(externalSignal = null, timeoutMs = API_REQUEST_TIMEOUT_MS) {
    if (
        typeof AbortSignal === 'undefined' ||
        typeof AbortSignal.any !== 'function' ||
        typeof AbortSignal.timeout !== 'function'
    ) {
        return externalSignal;
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs);

    if (!externalSignal) {
        return timeoutSignal;
    }

    return AbortSignal.any([externalSignal, timeoutSignal]);
}

/**
 * Вспомогательная асинхронная функция унифицированного разбора ошибок HTTP-ответов сервера.
 * Извлекает валидационные сообщения FastAPI/Pydantic и выбрасывает специализированный ApiError.
 *
 * @param {Response} response Объект HTTP-ответа fetch.
 * @param {string} fallbackMessage Сообщение по умолчанию при отсутствии структурированного тела ошибки.
 * @throws {ApiError} Всегда выбрасывает исключение ApiError с разобранным текстом, статусом и деталями.
 */
async function parseApiError(response, fallbackMessage) {
    let errorMessage = fallbackMessage;
    let rawDetail = null;

    try {
        const errorPayload = await response.json();
        if (errorPayload && errorPayload.detail !== undefined) {
            rawDetail = errorPayload.detail;
        }

        if (typeof errorPayload.detail === 'string') {
            errorMessage = errorPayload.detail;
        } else if (Array.isArray(errorPayload.detail)) {
            errorMessage = errorPayload.detail
                .map((err) => err.msg || JSON.stringify(err))
                .join(', ');
        } else if (errorPayload.message) {
            errorMessage = errorPayload.message;
        }
    } catch {
        // При ошибке синтаксического анализа JSON сохраняется исходный fallbackMessage
    }

    throw new ApiError(errorMessage, response.status, rawDetail);
}

/**
 * Оборачивает сетевые ошибки, сбои времени ожидания и сторонние исключения в ApiError со статусом null.
 *
 * @param {unknown} error Перехваченное исключение.
 * @param {string} defaultMessage Запасное сообщение об ошибке.
 * @returns {ApiError} Экземпляр ApiError.
 */
function wrapNetworkError(error, defaultMessage) {
    if (error instanceof ApiError) {
        return error;
    }
    return new ApiError(
        error && typeof error.message === 'string' && error.message.length > 0
            ? error.message
            : defaultMessage,
        null,
        null,
        { cause: error }
    );
}

/**
 * Проверка статуса доступности сервиса и подключения к СУБД PostgreSQL.
 * Выполняет диагностический запрос к системному эндпоинту /health.
 *
 * @returns {Promise<Object>} Объект состояния сервиса HealthResponse.
 * @throws {ApiError} При сбое проверки статуса или сетевой ошибке.
 */
export async function fetchHealth() {
    try {
        const response = await fetch(`${API_BASE}/health`);

        if (!response.ok) {
            await parseApiError(response, 'Сбой проверки статуса API');
        }

        return await response.json();
    } catch (error) {
        throw wrapNetworkError(error, 'Сбой проверки статуса API');
    }
}

/**
 * Получение постраничного списка исторических событий.
 *
 * @param {number} [skip=0] Количество пропускаемых записей выборки.
 * @param {number} [limit=100] Максимальное количество возвращаемых записей.
 * @returns {Promise<Array<Object>>} Массив исторических событий.
 * @throws {ApiError} При ошибке выполнения запроса к API.
 */
export async function fetchEvents(skip = 0, limit = 100) {
    try {
        const response = await fetch(`${API_BASE}/events/?skip=${skip}&limit=${limit}`);

        if (!response.ok) {
            await parseApiError(response, 'Ошибка при получении списка событий');
        }

        return await response.json();
    } catch (error) {
        throw wrapNetworkError(error, 'Ошибка при получении списка событий');
    }
}

/**
 * Выборка исторических событий по временному диапазону с фильтрацией и пагинацией.
 * Публичная лента бэкенда возвращает исключительно подтвержденный контент (status=approved).
 *
 * @param {number} fromDate Начальная временная метка диапазона (BIGINT).
 * @param {number} toDate Конечная временная метка диапазона (BIGINT).
 * @param {Array<string>} [categories=[]] Список категорий для фильтрации.
 * @param {Array<string>|null} [ranks=null] Массив строковых идентификаторов рангов детализации.
 * @param {number} [skip=0] Смещение пагинации.
 * @param {number} [limit=500] Лимит выборки событий.
 * @param {AbortSignal|null} [signal=null] Экземпляр AbortSignal для отмены сетевого запроса.
 * @returns {Promise<Array<Object>>} Массив событий, пересекающих заданный интервал.
 * @throws {ApiError} При сетевом сбое, отказе сервера, таймауте или неверных параметрах диапазона.
 */
export async function fetchEventsInRange(
    fromDate,
    toDate,
    categories = [],
    ranks = null,
    skip = 0,
    limit = 500,
    signal = null
) {
    try {
        const params = new URLSearchParams({
            from_date: fromDate.toString(),
            to_date: toDate.toString(),
            skip: skip.toString(),
            limit: limit.toString(),
        });

        if (Array.isArray(categories) && categories.length > 0) {
            categories.forEach((cat) => {
                params.append('categories', cat);
            });
        }

        if (Array.isArray(ranks) && ranks.length > 0) {
            ranks.forEach((rank) => {
                params.append('ranks', rank);
            });
        }

        const requestSignal = createRequestSignal(signal);
        const fetchOptions = requestSignal ? { signal: requestSignal } : {};

        const response = await fetch(
            `${API_BASE}/events/range?${params.toString()}`,
            fetchOptions
        );

        if (!response.ok) {
            await parseApiError(response, 'Ошибка при выборке событий по диапазону');
        }

        return await response.json();
    } catch (error) {
        throw wrapNetworkError(error, 'Ошибка при выборке событий по диапазону');
    }
}

/**
 * Получение детальных данных конкретного исторического события по его уникальному ID.
 *
 * @param {number} eventId Уникальный первичный ключ события.
 * @param {AbortSignal|null} [signal=null] Экземпляр AbortSignal для отмены сетевого запроса.
 * @returns {Promise<Object>} Объект исторического события.
 * @throws {ApiError} Если событие отсутствует в базе или при сетевом сбое.
 */
export async function fetchEventById(eventId, signal = null) {
    try {
        const requestSignal = createRequestSignal(signal);
        const fetchOptions = requestSignal ? { signal: requestSignal } : {};
        const response = await fetch(`${API_BASE}/events/${eventId}`, fetchOptions);

        if (!response.ok) {
            await parseApiError(response, `Событие с id=${eventId} не найдено`);
        }

        return await response.json();
    } catch (error) {
        throw wrapNetworkError(error, `Ошибка при получении события id=${eventId}`);
    }
}

/**
 * Получение списка подтвержденных дочерних событий для родительского события.
 *
 * @param {number} eventId Уникальный первичный ключ родительского события.
 * @param {number} [skip=0] Смещение выборки пагинации.
 * @param {number} [limit=100] Максимальное количество возвращаемых записей.
 * @param {AbortSignal|null} [signal=null] Экземпляр AbortSignal для отмены сетевого запроса.
 * @returns {Promise<{items: Array<Object>, total: number, skip: number, limit: number}>} Объект страницы дочерних исторических событий.
 * @throws {ApiError} При ошибке выполнения запроса к API или если родитель не найден.
 */
export async function fetchEventChildren(eventId, skip = 0, limit = 100, signal = null) {
    try {
        const params = new URLSearchParams({
            skip: skip.toString(),
            limit: limit.toString(),
        });

        const requestSignal = createRequestSignal(signal);
        const fetchOptions = requestSignal ? { signal: requestSignal } : {};
        const response = await fetch(
            `${API_BASE}/events/${eventId}/children?${params.toString()}`,
            fetchOptions
        );

        if (!response.ok) {
            await parseApiError(
                response,
                `Ошибка при получении дочерних событий для id=${eventId}`
            );
        }

        return await response.json();
    } catch (error) {
        throw wrapNetworkError(
            error,
            `Ошибка при получении дочерних событий для id=${eventId}`
        );
    }
}

/**
 * Создание новой записи исторического события в системе.
 * Отправляет POST-запрос с полезной нагрузкой JSON.
 *
 * @param {Object} eventData Данные события, соответствующие схеме EventCreate.
 * @returns {Promise<Object>} Созданный объект исторического события с ID.
 * @throws {ApiError} При ошибках валидации схемы или сбое сохранения.
 */
export async function createEvent(eventData) {
    try {
        const response = await fetch(`${API_BASE}/events/`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(eventData),
        });

        if (!response.ok) {
            await parseApiError(response, 'Ошибка при создании события');
        }

        return await response.json();
    } catch (error) {
        throw wrapNetworkError(error, 'Ошибка при создании события');
    }
}

/**
 * Безвозвратное удаление исторического события по его первичному ключу.
 *
 * @param {number} eventId Уникальный идентификатор удаляемого события.
 * @returns {Promise<boolean>} Флаг true при успешном удалении.
 * @throws {ApiError} При ошибке удаления или если запись не найдена.
 */
export async function deleteEvent(eventId) {
    try {
        const response = await fetch(`${API_BASE}/events/${eventId}`, {
            method: 'DELETE',
        });

        if (!response.ok) {
            await parseApiError(response, `Ошибка при удалении события id=${eventId}`);
        }

        return true;
    } catch (error) {
        throw wrapNetworkError(error, `Ошибка при удалении события id=${eventId}`);
    }
}

// Экспорт алиасов функций чтения для обеспечения единообразия интерфейса
export {
    fetchHealth as getHealth,
    fetchEvents as getEvents,
    fetchEventsInRange as getEventsInRange,
    fetchEventById as getEventById,
    fetchEventChildren as getEventChildren,
};
