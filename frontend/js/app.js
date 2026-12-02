/**
 * Главная точка входа клиентской части SPA-приложения History Timeline.
 *
 * Реализует строгий пятишаговый порядок инициализации внутри DOMContentLoaded:
 * Шаг 1. Настройка глобального делегированного перехвата SPA-ссылок (a[data-link]).
 * Шаг 2. Монтирование компонента меню пользователя в контейнер #auth-menu (при его наличии)
 *        до восстановления сессии для мгновенной подписки на session.js и синхронизации data-requires-role.
 * Шаг 3. Ожидание тихого восстановления оперативной сессии через restoreSession().
 * Шаг 4. Первичная маршрутизация и отрисовка активного экрана через await router().
 * Шаг 5. Регистрация глобального слушателя истории браузера popstate строго после завершения роутинга.
 */

import { router, navigateTo, handlePopState } from './router.js';
import { createAuthMenu } from './components/authMenu.js';
import { restoreSession } from './services/auth.js';

/**
 * Регистрирует глобальный делегированный обработчик кликов на document.body
 * для перехвата внутренних SPA-ссылок с атрибутом data-link.
 *
 * Сохраняет нативное поведение браузера при отмененных событиях, кликах не основной
 * кнопкой мыши, зажатых клавишах-модификаторах (Ctrl, Meta, Shift, Alt), наличии
 * атрибута download или открытии ссылки во внешнем контексте (target !== '_self').
 *
 * @returns {void}
 */
function setupLinkInterception() {
    if (!document.body) {
        return;
    }

    document.body.addEventListener('click', (event) => {
        // Сохранение стандартного поведения браузера для модификаторов и альтернативных кнопок мыши
        if (
            event.defaultPrevented ||
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
        ) {
            return;
        }

        // Безопасное разрешение целевого элемента при клике по текстовым узлам
        const target =
            event.target instanceof Element
                ? event.target
                : event.target && event.target.parentElement;

        const targetLink =
            target && typeof target.closest === 'function'
                ? target.closest('a[data-link]')
                : null;

        if (!targetLink || targetLink.hasAttribute('download')) {
            return;
        }

        const linkTarget = targetLink.getAttribute('target');
        if (linkTarget && linkTarget !== '_self') {
            return;
        }

        const targetPath = targetLink.getAttribute('href');
        if (targetPath) {
            event.preventDefault();
            navigateTo(targetPath);
        }
    });
}

/**
 * Выполняет последовательный асинхронный запуск клиентского приложения
 * в строго регламентированном пятишаговом порядке:
 * 1. Перехват кликов по SPA-ссылкам.
 * 2. Инициализация пользовательского меню в шапке (при наличии #auth-menu).
 * 3. Тихое восстановление сессии перед проверкой клиентских правил доступа.
 * 4. Первичная маршрутизация и монтирование начального представления.
 * 5. Подписка на события истории браузера popstate.
 *
 * @returns {Promise<void>}
 */
async function bootstrapApp() {
    // Шаг 1. Настройка перехвата кликов по ссылкам с атрибутом data-link
    setupLinkInterception();

    // Шаг 2. Инициализация меню пользователя до восстановления сессии
    const authMenuContainer = document.getElementById('auth-menu');
    if (authMenuContainer) {
        try {
            createAuthMenu(authMenuContainer, {
                onLoggedOut: () => navigateTo('/'),
            });
        } catch (menuError) {
            console.error('Ошибка инициализации меню пользователя:', menuError);
        }
    }

    // Шаг 3. Ожидание тихого восстановления сессии из HttpOnly-cookie перед запуском роутера
    try {
        await restoreSession();
    } catch (sessionError) {
        console.error('Неожиданный сбой при восстановлении сессии:', sessionError);
    }

    // Шаг 4. Первичная маршрутизация и отрисовка экрана с учетом актуального статуса сессии
    try {
        await router();
    } catch (routerError) {
        console.error('Ошибка первичной маршрутизации приложения:', routerError);
    }

    // Шаг 5. Подписка на события навигации по истории браузера строго после первичного рендера
    window.addEventListener('popstate', handlePopState);
}

// Подключение точки входа к завершению построения DOM-дерева без необработанных отклонений промисов
document.addEventListener('DOMContentLoaded', () => {
    bootstrapApp().catch((error) =>
        console.error('Критический сбой инициализации приложения:', error)
    );
});
