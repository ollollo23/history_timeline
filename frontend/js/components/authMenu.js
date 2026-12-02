/**
 * Клиентский UI-компонент меню пользователя в шапке приложения History Timeline.
 *
 * Архитектурные инварианты:
 * 1. Безопасная генерация DOM: вся разметка создается исключительно через
 *    document.createElement, а пользовательский текст выводится строго через
 *    textContent, что полностью исключает XSS-уязвимости.
 * 2. Изоляция от маршрутизатора: компонент не импортирует router.js и navigation.js;
 *    навигационные ссылки используют атрибут data-link, а реакция на завершение
 *    выхода передается снаружи через колбэк onLoggedOut.
 * 3. Синхронизация прав доступа: централизованно управляет видимостью элементов
 *    с атрибутом data-requires-role на основе оперативного состояния сессии.
 */

import { logout } from '../services/auth.js';
import {
    getCurrentUser,
    hasRole,
    isAuthenticated,
    subscribeSession,
} from '../services/session.js';

/**
 * Безопасно очищает все дочерние узлы переданного DOM-элемента без использования
 * строковых методов манипуляции HTML-разметкой.
 *
 * @param {Element} element - Очищаемый DOM-контейнер.
 * @returns {void}
 */
function clearElement(element) {
    if (typeof element.replaceChildren === 'function') {
        element.replaceChildren();
        return;
    }

    while (element.firstChild) {
        element.removeChild(element.firstChild);
    }
}

/**
 * Синхронизирует видимость всех элементов с атрибутом data-requires-role
 * внутри указанного корневого узла в соответствии с ролью текущего пользователя.
 *
 * Одновременно обновляет HTML-атрибут hidden и булево свойство hidden для
 * консистентной работы CSS-селекторов, браузерного движка и скринридеров.
 *
 * @param {ParentNode | Document | null} [root] - Корневой узел поиска защищенных элементов.
 * @returns {void}
 */
export function syncRoleProtectedElements(
    root = typeof document !== 'undefined' ? document : null
) {
    if (!root || typeof root.querySelectorAll !== 'function') {
        return;
    }

    const elements = root.querySelectorAll('[data-requires-role]');

    for (const el of elements) {
        const rawRole = el.getAttribute('data-requires-role');
        const requiredRole = typeof rawRole === 'string' ? rawRole.trim() : '';
        const isAllowed = requiredRole.length === 0 ? true : hasRole(requiredRole);

        if (!isAllowed) {
            el.setAttribute('hidden', '');
            el.hidden = true;
        } else {
            el.removeAttribute('hidden');
            el.hidden = false;
        }
    }
}

/**
 * Отрисовывает гостевое состояние меню со ссылками на страницы входа и регистрации.
 *
 * @param {Element} container - Целевой контейнер меню в шапке.
 * @param {Document} doc - Рабочий экземпляр DOM-документа для создания узлов.
 * @returns {void}
 */
function renderGuestView(container, doc) {
    clearElement(container);

    const wrapper = doc.createElement('div');
    wrapper.className = 'auth-menu auth-menu--guest';

    const loginLink = doc.createElement('a');
    loginLink.href = '/login';
    loginLink.setAttribute('href', '/login');
    loginLink.setAttribute('data-link', '');
    loginLink.className = 'auth-menu__link auth-menu__link--login';
    loginLink.textContent = 'Войти';

    const registerLink = doc.createElement('a');
    registerLink.href = '/register';
    registerLink.setAttribute('href', '/register');
    registerLink.setAttribute('data-link', '');
    registerLink.className = 'auth-menu__link auth-menu__link--register';
    registerLink.textContent = 'Регистрация';

    wrapper.appendChild(loginLink);
    wrapper.appendChild(registerLink);
    container.appendChild(wrapper);
}

/**
 * Отрисовывает состояние меню для аутентифицированного пользователя:
 * отображаемое имя, бейдж роли для администратора и кнопку выхода из системы.
 *
 * @param {Element} container - Целевой контейнер меню в шапке.
 * @param {Document} doc - Рабочий экземпляр DOM-документа для создания узлов.
 * @param {Readonly<Record<string, unknown>>} user - Замороженный профиль пользователя.
 * @param {(event: Event) => void} onLogoutClick - Обработчик клика по кнопке выхода.
 * @param {boolean} isLoggingOut - Флаг активного процесса выхода для блокировки кнопки.
 * @returns {void}
 */
function renderAuthenticatedView(container, doc, user, onLogoutClick, isLoggingOut) {
    clearElement(container);

    const wrapper = doc.createElement('div');
    wrapper.className = 'auth-menu auth-menu--authenticated';

    const nameEl = doc.createElement('span');
    nameEl.className = 'auth-menu__name';
    nameEl.textContent = user.display_name || user.email || 'Пользователь';
    wrapper.appendChild(nameEl);

    if (hasRole('admin')) {
        const badgeEl = doc.createElement('span');
        badgeEl.className = 'auth-menu__badge';
        badgeEl.textContent = 'администратор';
        wrapper.appendChild(badgeEl);
    }

    const logoutButton = doc.createElement('button');
    logoutButton.type = 'button';
    logoutButton.setAttribute('type', 'button');
    logoutButton.className = 'auth-menu__logout';
    logoutButton.textContent = 'Выйти';
    logoutButton.disabled = Boolean(isLoggingOut);
    logoutButton.addEventListener('click', onLogoutClick);

    wrapper.appendChild(logoutButton);
    container.appendChild(wrapper);
}

/**
 * Создает и монтирует реактивный компонент пользовательского меню в шапке SPA.
 *
 * Немедленно выполняет первичную отрисовку и синхронизацию защищенных ссылок
 * навигации, подписывается на обновления оперативной сессии и возвращает
 * контроллер с идемпотентным методом очистки destroy().
 *
 * @param {Element} container - DOM-контейнер монтирования меню.
 * @param {object} [options={}] - Дополнительные настройки компонента.
 * @param {(() => void) | null} [options.onLoggedOut=null] - Колбэк, вызываемый после завершения выхода.
 * @param {ParentNode | Document | null} [options.navRoot=null] - Корневой узел для поиска элементов с data-requires-role.
 * @returns {{ destroy: () => void }} Объект управления жизненным циклом компонента.
 * @throws {TypeError} Если container не является валидным DOM-элементом.
 */
export function createAuthMenu(container, { onLoggedOut = null, navRoot = null } = {}) {
    if (!container || typeof container !== 'object') {
        throw new TypeError('Контейнер меню пользователя должен быть валидным DOM-элементом.');
    }

    const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const resolvedNavRoot = navRoot || doc;

    let destroyed = false;
    let isLoggingOut = false;

    /**
     * Перерисовывает содержимое контейнера меню и синхронизирует видимость
     * защищенных пунктов навигации по актуальному состоянию сессии.
     *
     * @returns {void}
     */
    function render() {
        if (destroyed || !doc) {
            return;
        }

        syncRoleProtectedElements(resolvedNavRoot);

        const user = isAuthenticated() ? getCurrentUser() : null;
        if (user !== null) {
            renderAuthenticatedView(container, doc, user, handleLogoutClick, isLoggingOut);
        } else {
            renderGuestView(container, doc);
        }
    }

    /**
     * Обрабатывает нажатие кнопки «Выйти» с защитой от повторных кликов,
     * гарантированным сбросом флага блокировки и безопасным вызовом onLoggedOut.
     *
     * @param {Event} event - Событие клика по кнопке выхода.
     * @returns {Promise<void>}
     */
    async function handleLogoutClick(event) {
        if (event && typeof event.preventDefault === 'function') {
            event.preventDefault();
        }

        if (destroyed || isLoggingOut) {
            return;
        }

        isLoggingOut = true;
        render();

        try {
            await logout();
        } finally {
            isLoggingOut = false;

            if (!destroyed) {
                render();

                if (typeof onLoggedOut === 'function') {
                    try {
                        onLoggedOut();
                    } catch (callbackError) {
                        console.error('Ошибка в обработчике onLoggedOut:', callbackError);
                    }
                }
            }
        }
    }

    // Первичная отрисовка состояния меню и синхронизация защищенных ссылок
    render();

    // Подписка на все дальнейшие изменения состояния сессии в памяти
    const unsubscribe = subscribeSession(() => {
        render();
    });

    /**
     * Идемпотентно освобождает ресурсы компонента: отписывается от хранилища
     * сессии и очищает DOM-контейнер меню.
     *
     * @returns {void}
     */
    function destroy() {
        if (destroyed) {
            return;
        }

        destroyed = true;
        unsubscribe();
        clearElement(container);
    }

    return { destroy };
}
