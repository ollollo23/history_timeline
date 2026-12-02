/**
 * Высокоуровневый клиентский сервис прикладных сценариев аутентификации
 * (вход, регистрация, выход, тихое восстановление сессии при запуске SPA)
 * и межвкладочной синхронизации состояния через BroadcastChannel.
 *
 * Архитектурные инварианты:
 * 1. Изолирует экраны интерфейса и компоненты меню от деталей контракта REST API
 *    (преобразование camelCase/snake_case и разбор структуры AuthTokenResponse).
 * 2. Не обращается к постоянным браузерным хранилищам и клиентским cookie;
 *    состояние сессии хранится исключительно в оперативной памяти через session.js.
 * 3. Исключает бесконечные циклы синхронизации между вкладками: restoreSession()
 *    и обработчик входящих событий канала никогда не публикуют ответных сообщений.
 */

import { loginUser, logoutUser, refreshAccessToken, registerUser } from './api.js';
import { clearSession, getCurrentUser, setSession } from './session.js';

/**
 * Имя канала BroadcastChannel для синхронизации событий входа и выхода
 * между открытыми вкладками одного источника (origin).
 * @type {string}
 */
export const AUTH_BROADCAST_CHANNEL_NAME = 'history-timeline-auth';

/**
 * Замороженный словарь допустимых типов сообщений межвкладочного канала.
 * @type {Readonly<{ LOGIN: 'login', LOGOUT: 'logout' }>}
 */
const AUTH_EVENTS = Object.freeze({
    LOGIN: 'login',
    LOGOUT: 'logout',
});

/**
 * Активный экземпляр BroadcastChannel либо null, если API недоступно
 * или заблокировано политикой окружения.
 * @type {BroadcastChannel | null}
 */
let authChannel = null;

/**
 * Валидирует структуру ответа сервера аутентификации (AuthTokenResponse),
 * записывает новую сессию в оперативную память и возвращает замороженный профиль.
 *
 * @param {unknown} payload - JSON-ответ эндпоинта /auth/login или /auth/register.
 * @returns {Readonly<Record<string, unknown>> | null} Замороженный объект пользователя.
 * @throws {Error} Если ответ сервера нарушает ожидаемый контракт.
 */
function applyAuthResponse(payload) {
    const isValidPayload =
        Boolean(payload) &&
        typeof payload === 'object' &&
        !Array.isArray(payload) &&
        typeof payload.access_token === 'string' &&
        payload.access_token.trim().length > 0 &&
        Boolean(payload.user) &&
        typeof payload.user === 'object' &&
        !Array.isArray(payload.user);

    if (!isValidPayload) {
        throw new Error('Некорректный ответ сервера аутентификации.');
    }

    setSession({
        accessToken: payload.access_token,
        expiresIn: payload.expires_in,
        user: payload.user,
    });

    return getCurrentUser();
}

/**
 * Обрабатывает входящие уведомления из других вкладок браузера.
 * При получении события выхода сбрасывает только локальное состояние в памяти
 * без сетевых запросов; при получении события входа запускает тихое восстановление
 * сессии без ответной публикации в канал.
 *
 * @param {MessageEvent} event - Событие сообщения BroadcastChannel.
 * @returns {void}
 */
function handleBroadcastMessage(event) {
    const message = event && event.data;

    if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
        return;
    }

    if (message.type === AUTH_EVENTS.LOGOUT) {
        clearSession();
        return;
    }

    if (message.type === AUTH_EVENTS.LOGIN) {
        void restoreSession();
    }
}

/**
 * Безопасно инициализирует межвкладочный канал синхронизации BroadcastChannel.
 * При отсутствии поддержки API или отказе среды исполнения оставляет канал
 * в состоянии null, обеспечивая штатную автономную работу текущей вкладки.
 *
 * @returns {void}
 */
function initBroadcastChannel() {
    if (typeof BroadcastChannel !== 'function') {
        authChannel = null;
        return;
    }

    try {
        const channel = new BroadcastChannel(AUTH_BROADCAST_CHANNEL_NAME);
        channel.onmessage = handleBroadcastMessage;
        authChannel = channel;
    } catch {
        authChannel = null;
    }
}

/**
 * Публикует уведомление о смене статуса аутентификации в другие открытые вкладки.
 * Ошибки закрытого или недоступного канала подавляются, чтобы не прерывать
 * основной сценарий входа, регистрации или выхода пользователя.
 *
 * @param {'login' | 'logout'} type - Тип события аутентификации из AUTH_EVENTS.
 * @returns {void}
 */
function broadcastAuthEvent(type) {
    if (authChannel === null) {
        return;
    }

    try {
        authChannel.postMessage({ type });
    } catch {
        // Игнорирование сбоев закрытого или ограниченного канала синхронизации
    }
}

// Однократная инициализация межвкладочного канала при загрузке модуля
initBroadcastChannel();

/**
 * Выполняет вход пользователя по адресу электронной почты и паролю.
 * При успешном ответе сохраняет сессию в оперативной памяти, уведомляет
 * остальные открытые вкладки о входе и возвращает профиль пользователя.
 * При ошибке API или сетевом сбое пробрасывает исключение ApiError без
 * изменения текущей сессии и без отправки уведомлений в канал.
 *
 * @param {string} email - Адрес электронной почты пользователя.
 * @param {string} password - Пароль учетной записи.
 * @returns {Promise<Readonly<Record<string, unknown>> | null>} Профиль вошедшего пользователя.
 * @throws {Error} Пробрасывает ApiError при отказе сервера или сетевом сбое.
 */
export async function login(email, password) {
    const payload = await loginUser({ email, password });
    const user = applyAuthResponse(payload);
    broadcastAuthEvent(AUTH_EVENTS.LOGIN);
    return user;
}

/**
 * Регистрирует новую учетную запись пользователя.
 * Преобразует клиентский параметр displayName в серверное поле display_name,
 * при успешном создании записывает сессию в память, оповещает другие вкладки
 * и возвращает профиль созданного пользователя. При ошибках валидации (422),
 * конфликте email (409) или сбое сети пробрасывает ApiError без побочных эффектов.
 *
 * @param {object} [params={}] - Данные формы регистрации.
 * @param {string} params.email - Адрес электронной почты.
 * @param {string} params.password - Пароль, соответствующий политике безопасности.
 * @param {string} params.displayName - Отображаемое имя пользователя.
 * @returns {Promise<Readonly<Record<string, unknown>> | null>} Профиль созданного пользователя.
 * @throws {Error} Пробрасывает ApiError при отказе сервера или сетевом сбое.
 */
export async function register({ email, password, displayName } = {}) {
    const payload = await registerUser({
        email,
        password,
        display_name: displayName,
    });
    const user = applyAuthResponse(payload);
    broadcastAuthEvent(AUTH_EVENTS.LOGIN);
    return user;
}

/**
 * Выполняет выход пользователя из системы с гарантированной очисткой локального
 * состояния. Сетевые ошибки, таймауты и HTTP-ошибки сервера при обращении к
 * /api/v1/auth/logout подавляются, а очистка памяти и рассылка события выхода
 * в остальные вкладки выполняются безусловно. Никогда не выбрасывает исключений.
 *
 * @returns {Promise<void>}
 */
export async function logout() {
    try {
        await logoutUser();
    } catch {
        // Локальная сессия очищается даже при недоступности сервера или разрыве сети
    } finally {
        clearSession();
        broadcastAuthEvent(AUTH_EVENTS.LOGOUT);
    }
}

/**
 * Выполняет тихое восстановление сессии в оперативной памяти при запуске SPA
 * или при получении уведомления о входе из другой вкладки браузера.
 * Опирается на HttpOnly-cookie обновления через refreshAccessToken().
 * Никогда не выбрасывает исключений и не отправляет сообщений в BroadcastChannel.
 *
 * @returns {Promise<boolean>} Флаг true при успешном восстановлении сессии, иначе false.
 */
export async function restoreSession() {
    try {
        const refreshed = await refreshAccessToken();
        return Boolean(refreshed);
    } catch {
        clearSession();
        return false;
    }
}
