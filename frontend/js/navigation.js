/**
 * Автономный ES6-модуль программной SPA-навигации и санитизации внутренних путей.
 *
 * Архитектурные принципы:
 * 1. Нулевые зависимости: модуль не импортирует router.js, session.js или иные
 *    модули приложения, разрывая циклические связи между маршрутизатором и экранами.
 * 2. Защита от открытого перенаправления (Open Redirect): все передаваемые пути
 *    проходят многоуровневую проверку перед записью в History API.
 * 3. Совместимость со средой Node.js: диспетчеризация события popstate безопасно
 *    выбирает конструктор PopStateEvent в браузере или базовый Event в автономных тестах.
 */

/**
 * Предельно допустимая длина внутреннего пути SPA в символах.
 * Ограничивает размер URL при программных переходах и обработке параметра next.
 * @type {number}
 */
export const MAX_INTERNAL_PATH_LENGTH = 2048;

/**
 * Фиктивный базовый источник для контрольного разбора пути парсером WHATWG URL.
 * Использует зарезервированный домен верхнего уровня .invalid (RFC 2606).
 * @type {string}
 */
const INTERNAL_BASE_ORIGIN = 'http://internal.invalid';

/**
 * Проверяет наличие в строке управляющих символов ASCII (C0, DEL),
 * расширенных управляющих кодов C1 и разделителей строк Юникода (U+2028, U+2029).
 * Посимвольная проверка через charCodeAt выполняется за линейное время O(N)
 * и предотвращает обход проверки префиксов парсером WHATWG URL.
 *
 * @param {string} value - Проверяемая строка внутреннего пути.
 * @returns {boolean} True, если найден хотя бы один управляющий символ, иначе false.
 */
function hasControlCharacters(value) {
    for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (
            (code >= 0x00 && code <= 0x1f) ||
            (code >= 0x7f && code <= 0x9f) ||
            code === 0x2028 ||
            code === 0x2029
        ) {
            return true;
        }
    }

    return false;
}

/**
 * Санитизирует предполагаемый внутренний путь приложения для защиты от уязвимости
 * открытого перенаправления (Open Redirect), включая обработку параметра next.
 *
 * Отклоняет пустые и нестроковые значения, пути длиннее MAX_INTERNAL_PATH_LENGTH,
 * строки с управляющими символами, внешние URL, протокольно-относительные ссылки
 * ('//...'), пути с ведущим обратным слешем ('/\...') и любые строки, меняющие
 * origin при контрольном разборе через конструктор URL.
 *
 * При успешном прохождении всех проверок возвращает исходную строку без изменений,
 * сохраняя путь, параметры строки запроса (?key=val) и фрагмент (#hash).
 *
 * @param {unknown} value - Проверяемое значение внутреннего пути.
 * @returns {string} Безопасный относительный путь либо корневой маршрут '/'.
 */
export function sanitizeInternalPath(value) {
    // 1. Базовая проверка типа и непустого значения
    if (typeof value !== 'string' || value.length === 0) {
        return '/';
    }

    // 2. Ограничение максимальной длины пути для защиты от аномально длинных URL
    if (value.length > MAX_INTERNAL_PATH_LENGTH) {
        return '/';
    }

    // 3. Блокировка любых управляющих символов и юникодных разделителей строк
    if (hasControlCharacters(value)) {
        return '/';
    }

    // 4. Внутренний путь обязан начинаться строго с прямого слеша
    if (!value.startsWith('/')) {
        return '/';
    }

    // 5. Блокировка протокольно-относительных ссылок и обхода через обратный слеш
    if (value.startsWith('//') || value.startsWith('/\\')) {
        return '/';
    }

    // 6. Глубинная проверка: разбор через стандартный WHATWG URL не должен менять origin
    try {
        const parsed = new URL(value, INTERNAL_BASE_ORIGIN);
        if (parsed.origin !== INTERNAL_BASE_ORIGIN) {
            return '/';
        }
    } catch {
        return '/';
    }

    return value;
}

/**
 * Выполняет программный переход по внутреннему маршруту SPA с обновлением
 * адресной строки через History API и синхронной отправкой события popstate
 * для перерисовки активного экрана клиентским маршрутизатором router.js.
 *
 * Перед выполнением перехода путь обязательно пропускается через sanitizeInternalPath.
 * Если глобальный объект window или window.history недоступны (например, в среде Node.js),
 * функция завершается без исключений и возвращает санитизированный путь.
 *
 * @param {unknown} path - Целевой внутренний путь перехода.
 * @param {object} [options={}] - Параметры управления историей браузера.
 * @param {boolean} [options.replace=false] - Использовать replaceState вместо pushState.
 * @returns {string} Итоговый безопасный путь, примененный для перехода.
 */
export function navigate(path, { replace = false } = {}) {
    // Предварительная санитизация целевого пути перед изменением истории браузера
    const safePath = sanitizeInternalPath(path);

    // Безопасный выход в окружениях без браузерного объекта window или History API
    if (typeof window === 'undefined' || !window.history) {
        return safePath;
    }

    // Обновление текущей записи истории или добавление новой в зависимости от флага replace
    if (replace) {
        window.history.replaceState(null, '', safePath);
    } else {
        window.history.pushState(null, '', safePath);
    }

    // Формирование события popstate с запасным вариантом Event для среды Node.js
    const popStateEvent =
        typeof PopStateEvent === 'function'
            ? new PopStateEvent('popstate', { state: null })
            : new Event('popstate');

    // Синхронное уведомление маршрутизатора router.js о смене текущего адреса
    window.dispatchEvent(popStateEvent);

    return safePath;
}
