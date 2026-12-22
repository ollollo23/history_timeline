/**
 * Модуль клиентского API-сервиса для асинхронного взаимодействия с REST API бэкенда.
 * Использует нативный интерфейс Fetch API, централизованный транспорт apiRequest,
 * автоматическую подстановку Bearer-токена из оперативной памяти и однопоточное
 * (в том числе межвкладочное через Web Locks API) обновление токена при ответе 401.
 */

import { clearSession, getAccessToken, setSession } from './session.js';
import { SUBMISSIONS_PAGE_SIZE } from '../timeline/constants.js';

// Базовый URL-префикс всех эндпоинтов с версионированием API v1
const API_BASE = '/api/v1';

/**
 * Предельное время ожидания ответа REST API по умолчанию в миллисекундах (15 секунд).
 */
export const API_REQUEST_TIMEOUT_MS = 15000;

// Имя межвкладочной блокировки Web Locks API для синхронизации ротации токена
const REFRESH_LOCK_NAME = 'history-timeline-auth-refresh';

// Задержка перед однократной повторной попыткой обновления токена при статусе 401
const REFRESH_RETRY_DELAY_MS = 300;

// Набор допустимых режимов авторизации для внутренней функции apiRequest
const ALLOWED_AUTH_MODES = Object.freeze(['none', 'optional', 'required']);

/**
 * Текущий активный промис обновления токена для дедупликации параллельных вызовов
 * внутри одной вкладки браузера.
 * @type {Promise<boolean> | null}
 */
let pendingRefreshPromise = null;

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
 * Асинхронная пауза заданной длительности в миллисекундах.
 *
 * @param {number} ms Длительность задержки в миллисекундах.
 * @returns {Promise<void>}
 */
function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Выполняет непосредственный HTTP-обмен для обновления пары токенов через HttpOnly-cookie.
 * При получении статуса 401 выдерживает короткую паузу (окно параллельной ротации)
 * и выполняет ровно одну повторную попытку. Никогда не выбрасывает необработанных исключений.
 *
 * @returns {Promise<boolean>} Флаг true при успешном обновлении сессии, иначе false.
 */
async function executeRefreshRequest() {
    const sendRefreshOnce = () => {
        const requestSignal = createRequestSignal(null);
        return fetch(`${API_BASE}/auth/refresh`, {
            method: 'POST',
            credentials: 'same-origin',
            ...(requestSignal ? { signal: requestSignal } : {}),
        });
    };

    try {
        let response = await sendRefreshOnce();

        // Однократная повторная попытка после паузы для перекрытия гонки между вкладками
        if (response.status === 401) {
            await delay(REFRESH_RETRY_DELAY_MS);
            response = await sendRefreshOnce();
        }

        if (!response.ok) {
            clearSession();
            return false;
        }

        const payload = await response.json();

        // Валидация структуры ответа AuthTokenResponse перед записью в память
        const isValidPayload =
            payload &&
            typeof payload.access_token === 'string' &&
            payload.access_token.length > 0 &&
            payload.user &&
            typeof payload.user === 'object' &&
            !Array.isArray(payload.user);

        if (!isValidPayload) {
            clearSession();
            return false;
        }

        setSession({
            accessToken: payload.access_token,
            expiresIn: payload.expires_in,
            user: payload.user,
        });
        return true;
    } catch {
        clearSession();
        return false;
    }
}

/**
 * Обновляет access-токен в оперативной памяти с защитой от конкурентных запросов.
 * Дедуплицирует параллельные вызовы внутри текущей вкладки через общий промис
 * и координирует ротацию между вкладками браузера через Web Locks API при его наличии.
 *
 * @returns {Promise<boolean>} Флаг true при успешном обновлении сессии, иначе false.
 */
export async function refreshAccessToken() {
    if (pendingRefreshPromise !== null) {
        return pendingRefreshPromise;
    }

    pendingRefreshPromise = (async () => {
        try {
            if (
                typeof navigator !== 'undefined' &&
                navigator.locks &&
                typeof navigator.locks.request === 'function'
            ) {
                return await navigator.locks.request(REFRESH_LOCK_NAME, () =>
                    executeRefreshRequest()
                );
            }
            return await executeRefreshRequest();
        } catch {
            clearSession();
            return false;
        } finally {
            pendingRefreshPromise = null;
        }
    })();

    return pendingRefreshPromise;
}

/**
 * Централизованный транспортный слой выполнения HTTP-запросов к REST API.
 * Управляет подстановкой Bearer-токена, таймаутами, перехватом 401 с однократным
 * обновлением сессии, обработкой пустого ответа 204 No Content и унификацией ошибок.
 *
 * @param {string} path Относительный путь эндпоинта после префикса API_BASE (например, '/events/').
 * @param {Object} [options={}] Параметры HTTP-запроса.
 * @param {string} [options.method='GET'] HTTP-метод запроса.
 * @param {unknown} [options.body=undefined] Тело запроса, сериализуемое в JSON при наличии.
 * @param {AbortSignal|null} [options.signal=null] Внешний сигнал отмены запроса.
 * @param {'none'|'optional'|'required'} [options.auth='none'] Политика авторизации запроса.
 * @param {boolean} [options.retryOnUnauthorized=true] Разрешение однократного повтора после 401.
 * @param {string} [options.fallbackMessage='Ошибка запроса к API'] Запасной текст ошибки.
 * @returns {Promise<any>} Разобранный JSON ответа либо null для статуса 204 No Content.
 * @throws {ApiError} При отказе сервера, ошибке авторизации, таймауте или сетевом сбое.
 */
async function apiRequest(
    path,
    {
        method = 'GET',
        body = undefined,
        signal = null,
        auth = 'none',
        retryOnUnauthorized = true,
        fallbackMessage = 'Ошибка запроса к API',
    } = {}
) {
    if (!ALLOWED_AUTH_MODES.includes(auth)) {
        throw new TypeError(`Недопустимый режим авторизации auth: ${String(auth)}`);
    }

    const headers = {};

    if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
    }

    if (auth !== 'none') {
        const token = getAccessToken();
        if (typeof token === 'string' && token.length > 0) {
            headers.Authorization = `Bearer ${token}`;
        }
    }

    const requestSignal = createRequestSignal(signal);
    const fetchOptions = {
        method,
        credentials: 'same-origin',
    };

    if (Object.keys(headers).length > 0) {
        fetchOptions.headers = headers;
    }

    if (body !== undefined) {
        fetchOptions.body = JSON.stringify(body);
    }

    if (requestSignal !== null) {
        fetchOptions.signal = requestSignal;
    }

    try {
        const response = await fetch(`${API_BASE}${path}`, fetchOptions);

        // Перехват 401 для защищенных маршрутов с однократным обновлением токена
        if (response.status === 401 && auth === 'required') {
            if (retryOnUnauthorized) {
                const refreshed = await refreshAccessToken();

                if (refreshed) {
                    // Если внешний сигнал отмены сработал во время обновления, не повторяем запрос
                    if (signal && signal.aborted) {
                        throw signal.reason || new Error('Запрос был отменен.');
                    }
                    return await apiRequest(path, {
                        method,
                        body,
                        signal,
                        auth,
                        retryOnUnauthorized: false,
                        fallbackMessage,
                    });
                }

                clearSession();
                await parseApiError(response, fallbackMessage);
            }

            // Повторный запрос также вернул 401: сбрасываем сессию и сообщаем об ошибке
            clearSession();
            await parseApiError(response, fallbackMessage);
        }

        if (!response.ok) {
            await parseApiError(response, fallbackMessage);
        }

        // Ответ 204 No Content не содержит тела JSON
        if (response.status === 204) {
            return null;
        }

        return await response.json();
    } catch (error) {
        throw wrapNetworkError(error, fallbackMessage);
    }
}

// ==============================================================================
// ЭНДПОИНТЫ АУТЕНТИФИКАЦИИ И ПРОФИЛЯ ПОЛЬЗОВАТЕЛЯ
// ==============================================================================

/**
 * Регистрация новой учетной записи пользователя.
 *
 * @param {Object} userData Данные регистрации (email, password, display_name).
 * @param {AbortSignal|null} [signal=null] Внешний сигнал отмены запроса.
 * @returns {Promise<Object>} Объект AuthTokenResponse с access_token, expires_in и user.
 * @throws {ApiError} При ошибках валидации (422), дубликате email (409) или сетевом сбое.
 */
export async function registerUser(userData, signal = null) {
    return await apiRequest('/auth/register', {
        method: 'POST',
        body: userData,
        signal,
        auth: 'none',
        retryOnUnauthorized: false,
        fallbackMessage: 'Ошибка при регистрации пользователя',
    });
}

/**
 * Аутентификация существующего пользователя по адресу электронной почты и паролю.
 *
 * @param {Object} credentials Учетные данные (email, password).
 * @param {AbortSignal|null} [signal=null] Внешний сигнал отмены запроса.
 * @returns {Promise<Object>} Объект AuthTokenResponse с access_token, expires_in и user.
 * @throws {ApiError} При неверных учетных данных (401), блокировке или сетевом сбое.
 */
export async function loginUser(credentials, signal = null) {
    return await apiRequest('/auth/login', {
        method: 'POST',
        body: credentials,
        signal,
        auth: 'none',
        retryOnUnauthorized: false,
        fallbackMessage: 'Ошибка при входе в систему',
    });
}

/**
 * Завершение текущей серверной сессии и сброс HttpOnly-cookie обновления на стороне сервера.
 *
 * @param {AbortSignal|null} [signal=null] Внешний сигнал отмены запроса.
 * @returns {Promise<boolean>} Флаг true после успешного ответа 204 No Content.
 * @throws {ApiError} При отказе сервера или сетевом сбое.
 */
export async function logoutUser(signal = null) {
    await apiRequest('/auth/logout', {
        method: 'POST',
        signal,
        auth: 'none',
        retryOnUnauthorized: false,
        fallbackMessage: 'Ошибка при выходе из системы',
    });
    return true;
}

/**
 * Получение профиля текущего аутентифицированного пользователя.
 *
 * @param {AbortSignal|null} [signal=null] Внешний сигнал отмены запроса.
 * @returns {Promise<Object>} Объект профиля пользователя UserProfile.
 * @throws {ApiError} При отсутствии активной сессии (401) или сетевом сбое.
 */
export async function fetchCurrentUser(signal = null) {
    return await apiRequest('/auth/me', {
        method: 'GET',
        signal,
        auth: 'required',
        fallbackMessage: 'Ошибка при получении данных текущего пользователя',
    });
}

// ==============================================================================
// ЭНДПОИНТЫ ПОЛЬЗОВАТЕЛЬСКИХ ЗАЯВОК И ПРЕДЛОЖЕНИЙ ПРАВОК
// ==============================================================================

/**
 * Отправка пользовательской заявки на добавление нового исторического события.
 *
 * @param {Object} submissionData Полезная нагрузка нового события (схема SubmissionCreate).
 * @param {AbortSignal|null} [signal=null] Внешний сигнал отмены запроса.
 * @returns {Promise<Object>} Созданный объект заявки SubmissionResponse.
 * @throws {ApiError} При ошибках валидации, превышении квоты (409) или отсутствии прав.
 */
export async function createSubmission(submissionData, signal = null) {
    return await apiRequest('/submissions/', {
        method: 'POST',
        body: submissionData,
        signal,
        auth: 'required',
        fallbackMessage: 'Ошибка при отправке заявки на новое событие',
    });
}

/**
 * Отправка предложения правки к существующему опубликованному историческому событию.
 *
 * @param {number} eventId Уникальный идентификатор целевого события.
 * @param {Object} data Предлагаемые изменения и обязательная метка base_updated_at.
 * @param {AbortSignal|null} [signal=null] Внешний сигнал отмены запроса.
 * @returns {Promise<Object>} Созданный объект заявки на правку SubmissionResponse.
 * @throws {ApiError} При конфликте версий (409), отсутствии изменений (400) или 404.
 */
export async function proposeEventEdit(eventId, data, signal = null) {
    const encodedId = encodeURIComponent(String(eventId));
    return await apiRequest(`/events/${encodedId}/submissions`, {
        method: 'POST',
        body: data,
        signal,
        auth: 'required',
        fallbackMessage: `Ошибка при отправке предложения правки события id=${eventId}`,
    });
}

/**
 * Получение постраничного списка собственных заявок текущего пользователя.
 *
 * @param {Object} [params={}] Параметры фильтрации и пагинации.
 * @param {string|null} [params.status=null] Опциональный фильтр по статусу заявки.
 * @param {number} [params.skip=0] Смещение выборки пагинации.
 * @param {number} [params.limit=SUBMISSIONS_PAGE_SIZE] Максимальное количество записей на странице.
 * @param {AbortSignal|null} [signal=null] Внешний сигнал отмены запроса.
 * @returns {Promise<{items: Array<Object>, total: number, skip: number, limit: number}>} Страница заявок SubmissionPage.
 * @throws {ApiError} При ошибке авторизации или сетевом сбое.
 */
export async function fetchMySubmissions(
    { status = null, skip = 0, limit = SUBMISSIONS_PAGE_SIZE } = {},
    signal = null
) {
    const params = new URLSearchParams({
        skip: String(skip),
        limit: String(limit),
    });

    if (typeof status === 'string' && status.trim().length > 0) {
        params.set('status', status.trim());
    }

    return await apiRequest(`/submissions/me?${params.toString()}`, {
        method: 'GET',
        signal,
        auth: 'required',
        fallbackMessage: 'Ошибка при получении списка заявок',
    });
}

/**
 * Получение детальных данных конкретной пользовательской заявки по ее идентификатору.
 *
 * @param {number} id Уникальный идентификатор заявки.
 * @param {AbortSignal|null} [signal=null] Внешний сигнал отмены запроса.
 * @returns {Promise<Object>} Объект заявки SubmissionResponse.
 * @throws {ApiError} Если заявка не найдена, принадлежит другому автору (404) или при сбое сети.
 */
export async function fetchSubmission(id, signal = null) {
    const encodedId = encodeURIComponent(String(id));
    return await apiRequest(`/submissions/${encodedId}`, {
        method: 'GET',
        signal,
        auth: 'required',
        fallbackMessage: `Заявка с id=${id} не найдена`,
    });
}

/**
 * Отзыв собственной ожидающей (pending) заявки автором.
 *
 * @param {number} id Уникальный идентификатор отзываемой заявки.
 * @param {AbortSignal|null} [signal=null] Внешний сигнал отмены запроса.
 * @returns {Promise<Object>} Обновленный объект заявки SubmissionResponse со статусом withdrawn.
 * @throws {ApiError} При попытке отозвать уже обработанную заявку (409) или чужую заявку (404).
 */
export async function withdrawSubmission(id, signal = null) {
    const encodedId = encodeURIComponent(String(id));
    return await apiRequest(`/submissions/${encodedId}/withdraw`, {
        method: 'POST',
        signal,
        auth: 'required',
        fallbackMessage: `Ошибка при отзыве заявки id=${id}`,
    });
}

// ==============================================================================
// ЭНДПОИНТЫ ИСТОРИЧЕСКИХ СОБЫТИЙ И МОНИТОРИНГА
// ==============================================================================

/**
 * Проверка статуса доступности сервиса и подключения к СУБД PostgreSQL.
 * Выполняет диагностический запрос к системному эндпоинту /health.
 *
 * @returns {Promise<Object>} Объект состояния сервиса HealthResponse.
 * @throws {ApiError} При сбое проверки статуса или сетевой ошибке.
 */
export async function fetchHealth() {
    return await apiRequest('/health', {
        method: 'GET',
        auth: 'none',
        fallbackMessage: 'Сбой проверки статуса API',
    });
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
    return await apiRequest(`/events/?skip=${skip}&limit=${limit}`, {
        method: 'GET',
        auth: 'none',
        fallbackMessage: 'Ошибка при получении списка событий',
    });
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
 * @param {Array<string>} [countries=[]] Список строковых кодов стран ISO 3166-1 alpha-2 или XA для фильтрации (при пустом массиве фильтрация по странам не применяется — режим «Весь мир»).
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
    signal = null,
    countries = []
) {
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

    if (Array.isArray(countries) && countries.length > 0) {
        countries.forEach((country) => {
            if (typeof country === 'string' && country.trim().length > 0) {
                params.append('countries', country.trim());
            }
        });
    }

    return await apiRequest(`/events/range?${params.toString()}`, {
        method: 'GET',
        signal,
        auth: 'none',
        fallbackMessage: 'Ошибка при выборке событий по диапазону',
    });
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
    const encodedId = encodeURIComponent(String(eventId));
    return await apiRequest(`/events/${encodedId}`, {
        method: 'GET',
        signal,
        auth: 'none',
        fallbackMessage: `Событие с id=${eventId} не найдено`,
    });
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
    const encodedId = encodeURIComponent(String(eventId));
    const params = new URLSearchParams({
        skip: skip.toString(),
        limit: limit.toString(),
    });

    return await apiRequest(`/events/${encodedId}/children?${params.toString()}`, {
        method: 'GET',
        signal,
        auth: 'none',
        fallbackMessage: `Ошибка при получении дочерних событий для id=${eventId}`,
    });
}

/**
 * Создание новой записи исторического события в системе (требуются права администратора).
 * Отправляет POST-запрос с полезной нагрузкой JSON и Bearer-токеном.
 *
 * @param {Object} eventData Данные события, соответствующие схеме EventCreate.
 * @returns {Promise<Object>} Созданный объект исторического события с ID.
 * @throws {ApiError} При ошибках валидации схемы, нехватке прав (401/403) или сбое сохранения.
 */
export async function createEvent(eventData) {
    return await apiRequest('/events/', {
        method: 'POST',
        body: eventData,
        auth: 'required',
        fallbackMessage: 'Ошибка при создании события',
    });
}

/**
 * Безвозвратное удаление исторического события по его первичному ключу (требуются права администратора).
 *
 * @param {number} eventId Уникальный идентификатор удаляемого события.
 * @returns {Promise<boolean>} Флаг true при успешном удалении.
 * @throws {ApiError} При нехватке прав (401/403), ошибке удаления или если запись не найдена.
 */
export async function deleteEvent(eventId) {
    const encodedId = encodeURIComponent(String(eventId));
    await apiRequest(`/events/${encodedId}`, {
        method: 'DELETE',
        auth: 'required',
        fallbackMessage: `Ошибка при удалении события id=${eventId}`,
    });
    return true;
}

// Экспорт алиасов функций чтения для обеспечения единообразия интерфейса
export {
    fetchHealth as getHealth,
    fetchEvents as getEvents,
    fetchEventsInRange as getEventsInRange,
    fetchEventById as getEventById,
    fetchEventChildren as getEventChildren,
};
