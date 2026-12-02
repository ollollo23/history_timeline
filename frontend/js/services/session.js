/**
 * Изолированное клиентское хранилище состояния сессии аутентификации в оперативной памяти.
 *
 * Архитектурные инварианты безопасности:
 * 1. Модуль является листовым и не имеет инструкций import (нулевые зависимости).
 * 2. Токен доступа (accessToken), время его истечения и профиль пользователя живут
 *    исключительно в приватных переменных замыкания модуля без записи в постоянные
 *    браузерные хранилища, cookie или глобальный объект окна.
 * 3. Все передаваемые наружу объекты профиля и снимки состояния замораживаются через
 *    Object.freeze для предотвращения случайной мутации из UI-компонентов.
 * 4. Сырой accessToken не включается в снимок уведомлений для подписчиков интерфейса;
 *    доступ к нему предоставляется только через функцию getAccessToken().
 */

/**
 * Текущий JWT access-токен в оперативной памяти.
 * @type {string | null}
 */
let accessToken = null;

/**
 * Расчетная временная метка истечения срока действия access-токена
 * в миллисекундах Unix (от Date.now()).
 * @type {number | null}
 */
let expiresAt = null;

/**
 * Замороженный объект профиля текущего аутентифицированного пользователя.
 * @type {Readonly<Record<string, unknown>> | null}
 */
let currentUser = null;

/**
 * Реестр активных обработчиков подписки на изменения состояния сессии.
 * @type {Set<(snapshot: Readonly<{ isAuthenticated: boolean, user: Readonly<Record<string, unknown>> | null, expiresAt: number | null }>) => void>}
 */
const listeners = new Set();

/**
 * Неизменяемая матрица допустимых ролей и их прав доступа.
 * Администратор обладает правами как администратора, так и обычного пользователя;
 * обычный пользователь обладает только правами своей роли.
 * @type {Readonly<Record<string, readonly string[]>>}
 */
const ROLE_PERMISSIONS = Object.freeze({
    admin: Object.freeze(['admin', 'user']),
    user: Object.freeze(['user']),
});

/**
 * Формирует неизменяемый снимок состояния сессии для рассылки UI-подписчикам.
 * Сырой accessToken намеренно исключен из публичного снимка.
 *
 * @returns {Readonly<{ isAuthenticated: boolean, user: Readonly<Record<string, unknown>> | null, expiresAt: number | null }>}
 */
function _buildSnapshot() {
    return Object.freeze({
        isAuthenticated: Boolean(accessToken && currentUser),
        user: currentUser,
        expiresAt,
    });
}

/**
 * Оповещает всех зарегистрированных подписчиков об изменении состояния сессии.
 * Обходит поверхностную копию реестра и изолирует исключения каждого обработчика,
 * чтобы сбой или отписка одного компонента не прерывали уведомление остальных.
 *
 * @returns {void}
 */
function _notifyListeners() {
    const snapshot = _buildSnapshot();
    const activeListeners = Array.from(listeners);

    for (const listener of activeListeners) {
        try {
            listener(snapshot);
        } catch (error) {
            console.error('Ошибка в обработчике подписки на состояние сессии:', error);
        }
    }
}

/**
 * Возвращает текущий JWT access-токен из оперативной памяти
 * либо null, если пользовательская сессия не активна.
 *
 * @returns {string | null}
 */
export function getAccessToken() {
    return accessToken;
}

/**
 * Возвращает замороженный объект профиля текущего пользователя
 * либо null, если пользователь не аутентифицирован.
 *
 * @returns {Readonly<Record<string, unknown>> | null}
 */
export function getCurrentUser() {
    return currentUser;
}

/**
 * Возвращает признак наличия активной аутентифицированной сессии в памяти.
 *
 * @returns {boolean}
 */
export function isAuthenticated() {
    return Boolean(accessToken && currentUser);
}

/**
 * Проверяет наличие у текущего аутентифицированного пользователя указанной роли.
 * Администратор ('admin') удовлетворяет проверке ролей 'admin' и 'user',
 * но возвращает false для любых произвольных или неизвестных имен ролей.
 *
 * @param {string} role - Имя проверяемой роли ('user' или 'admin').
 * @returns {boolean}
 */
export function hasRole(role) {
    if (!isAuthenticated() || typeof role !== 'string' || typeof currentUser.role !== 'string') {
        return false;
    }

    if (!Object.hasOwn(ROLE_PERMISSIONS, currentUser.role)) {
        return false;
    }

    return ROLE_PERMISSIONS[currentUser.role].includes(role);
}

/**
 * Устанавливает новое состояние аутентифицированной сессии в оперативной памяти
 * после успешной регистрации, входа или обновления пары токенов и уведомляет подписчиков.
 *
 * @param {object} [params={}] - Параметры новой сессии.
 * @param {string} params.accessToken - Непустая строка JWT access-токена.
 * @param {number | null} [params.expiresIn] - Срок жизни access-токена в секундах.
 * @param {Record<string, unknown>} params.user - Объект профиля пользователя.
 * @returns {void}
 * @throws {TypeError} При передаче некорректного токена доступа или объекта профиля.
 */
export function setSession({ accessToken: nextToken, expiresIn, user } = {}) {
    if (typeof nextToken !== 'string' || nextToken.trim().length === 0) {
        throw new TypeError('Токен доступа (accessToken) должен быть непустой строкой.');
    }

    if (!user || typeof user !== 'object' || Array.isArray(user)) {
        throw new TypeError('Профиль пользователя (user) должен быть непустым объектом.');
    }

    const nextExpiresAt =
        typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn > 0
            ? Date.now() + Math.trunc(expiresIn * 1000)
            : null;

    accessToken = nextToken;
    expiresAt = nextExpiresAt;
    currentUser = Object.freeze({ ...user });

    _notifyListeners();
}

/**
 * Очищает состояние пользовательской сессии в оперативной памяти.
 * Вызов идемпотентен: при повторном вызове для уже очищенного состояния
 * повторная рассылка уведомлений подписчикам не выполняется.
 *
 * @returns {void}
 */
export function clearSession() {
    const hadState = accessToken !== null || currentUser !== null || expiresAt !== null;

    accessToken = null;
    expiresAt = null;
    currentUser = null;

    if (hadState) {
        _notifyListeners();
    }
}

/**
 * Регистрирует обработчик уведомлений об изменениях состояния сессии.
 * Возвращает идемпотентную функцию отписки для безопасного освобождения ресурсов
 * при размонтировании UI-компонентов и экранов.
 *
 * @param {(snapshot: Readonly<{ isAuthenticated: boolean, user: Readonly<Record<string, unknown>> | null, expiresAt: number | null }>) => void} listener - Функция-обработчик снимка сессии.
 * @returns {() => void} Функция отписки обработчика.
 * @throws {TypeError} Если переданный аргумент listener не является функцией.
 */
export function subscribeSession(listener) {
    if (typeof listener !== 'function') {
        throw new TypeError('Обработчик подписки на сессию должен быть функцией.');
    }

    listeners.add(listener);

    return () => {
        listeners.delete(listener);
    };
}
