/**
 * Модуль клиентской маршрутизации Single Page Application (SPA).
 * Отвечает за декларативное сопоставление URL-путей с представлениями и уровнями доступа,
 * клиентскую защиту маршрутов с сохранением параметра next, реактивное отслеживание
 * потери сессии на защищенных страницах, управление полным жизненным циклом (mount / unmount),
 * обновление активных ссылок меню и безопасное отображение аварийного экрана без инлайн-стилей.
 */

import { renderHome } from './views/home.js';
import { renderCreateEvent, renderEditEvent } from './views/create_event.js';
import { renderMySubmissions } from './views/my_submissions.js';
import { renderAdmin } from './views/admin.js';
import { renderLogin } from './views/login.js';
import { renderRegister } from './views/register.js';
import { fetchHealth } from './services/api.js';
import { hasRole, isAuthenticated, subscribeSession } from './services/session.js';
import { sanitizeInternalPath } from './navigation.js';

/**
 * Перечисление допустимых уровней клиентского доступа для маршрутов SPA.
 * @type {Readonly<{ PUBLIC: 'public', USER: 'user', ADMIN: 'admin', GUEST_ONLY: 'guest-only' }>}
 */
const ACCESS_LEVELS = Object.freeze({
    PUBLIC: 'public',
    USER: 'user',
    ADMIN: 'admin',
    GUEST_ONLY: 'guest-only',
});

/**
 * Декларативная таблица маршрутизации SPA-клиента.
 * Связывает нормализованные относительные пути с функцией представления и уровнем доступа.
 * @type {Readonly<Record<string, Readonly<{ render: Function, access: string }>>>}
 */
const routes = Object.freeze({
    '/': Object.freeze({ render: renderHome, access: ACCESS_LEVELS.PUBLIC }),
    '/events/new': Object.freeze({ render: renderCreateEvent, access: ACCESS_LEVELS.USER }),
    '/events/edit': Object.freeze({ render: renderEditEvent, access: ACCESS_LEVELS.USER }),
    '/submissions': Object.freeze({ render: renderMySubmissions, access: ACCESS_LEVELS.USER }),
    '/admin': Object.freeze({ render: renderAdmin, access: ACCESS_LEVELS.ADMIN }),
    '/login': Object.freeze({ render: renderLogin, access: ACCESS_LEVELS.GUEST_ONLY }),
    '/register': Object.freeze({ render: renderRegister, access: ACCESS_LEVELS.GUEST_ONLY }),
});

/**
 * Ссылка на функцию размонтирования (очистки ресурсов) текущего активного экрана.
 * Позволяет корректно снимать глобальные слушатели, отключать наблюдатели и останавливать таймеры при навигации.
 * @type {Function|null}
 */
let currentUnmount = null;

/**
 * Флаг первичного запуска маршрутизатора.
 * Предотвращает срабатывание перерисовки из подписки на сессию до инициализации SPA в app.js.
 * @type {boolean}
 */
let hasRouterStarted = false;

/**
 * Флаг защиты от реентерабельности во время активного цикла смены маршрута.
 * @type {boolean}
 */
let isRouting = false;

/**
 * Монотонный счетчик запусков router() для защиты асинхронного обновления #api-status
 * от гонки состояний при быстрой смене маршрутов.
 * @type {number}
 */
let navigationSequence = 0;

/**
 * Нормализует путь URL: удаляет лишние завершающие слеши для всех маршрутов,
 * кроме корневого '/'.
 *
 * @param {unknown} rawPath - Исходное значение пути (например, window.location.pathname).
 * @returns {string} Нормализованный относительный путь.
 */
function normalizePath(rawPath) {
    if (typeof rawPath !== 'string' || rawPath.length === 0) {
        return '/';
    }

    if (rawPath === '/') {
        return '/';
    }

    const trimmed = rawPath.replace(/\/+$/, '');
    return trimmed.length > 0 ? trimmed : '/';
}

/**
 * Формирует безопасный URL перенаправления на экран входа с параметром next,
 * содержащим текущий санитизированный путь и строку запроса.
 *
 * @returns {string} Относительный адрес '/login' либо '/login?next=...'.
 */
function buildLoginRedirectUrl() {
    const pathname =
        typeof window !== 'undefined' && window.location && typeof window.location.pathname === 'string'
            ? window.location.pathname
            : '/';
    const search =
        typeof window !== 'undefined' && window.location && typeof window.location.search === 'string'
            ? window.location.search
            : '';

    const safeNext = sanitizeInternalPath(`${pathname}${search}`);
    if (safeNext !== '/') {
        return `/login?next=${encodeURIComponent(safeNext)}`;
    }

    return '/login';
}

/**
 * Генерирует встроенную карточку отказа в правах доступа для аутентифицированного
 * пользователя без роли администратора при попытке открыть раздел /admin.
 * Не содержит инлайн-стилей для соблюдения политики CSP.
 *
 * @returns {{ html: string, mount: null, unmount: null }} Объект контракта представления.
 */
function renderForbiddenView() {
    return {
        html: `
            <section class="view-card router-forbidden-card">
                <h1>Доступ запрещён</h1>
                <p>Данный раздел доступен только пользователям с правами администратора.</p>
                <div class="router-error-link">
                    <a href="/" data-link class="nav-link">Вернуться на главную страницу</a>
                </div>
            </section>
        `,
        mount: null,
        unmount: null,
    };
}

/**
 * Разрешает целевое представление и итоговый активный путь с применением клиентских
 * правил защиты маршрутов.
 *
 * ВАЖНО: клиентская защита служит исключительно для удобства пользовательского интерфейса
 * (предотвращает показ пустых защищенных форм и сохраняет параметр next). Фактическую
 * аутентификацию и проверку ролей всегда выполняет сервер на каждом защищенном эндпоинте API.
 *
 * @param {string} rawPath - Необработанный путь из window.location.pathname.
 * @returns {{ viewFunction: Function, resolvedPath: string }} Итоговое представление и путь.
 */
function resolveRouteWithGuards(rawPath) {
    const normalizedPath = normalizePath(rawPath);
    const matchedPath = Object.hasOwn(routes, normalizedPath) ? normalizedPath : '/';
    const routeEntry = routes[matchedPath];

    // Защита маршрутов уровня 'user': требуется активная сессия пользователя
    if (routeEntry.access === ACCESS_LEVELS.USER) {
        if (!isAuthenticated() || !hasRole('user')) {
            const loginRedirectUrl = buildLoginRedirectUrl();
            // Обновляем адресную строку строго до вызова renderLogin(), чтобы форма считала параметр next
            history.replaceState(null, '', loginRedirectUrl);
            return {
                viewFunction: renderLogin,
                resolvedPath: '/login',
            };
        }

        return {
            viewFunction: routeEntry.render,
            resolvedPath: matchedPath,
        };
    }

    // Защита маршрутов уровня 'admin': разделяем гостя (редирект на вход) и обычного пользователя (403-карточка)
    if (routeEntry.access === ACCESS_LEVELS.ADMIN) {
        if (!isAuthenticated()) {
            const loginRedirectUrl = buildLoginRedirectUrl();
            history.replaceState(null, '', loginRedirectUrl);
            return {
                viewFunction: renderLogin,
                resolvedPath: '/login',
            };
        }

        if (!hasRole('admin')) {
            return {
                viewFunction: renderForbiddenView,
                resolvedPath: matchedPath,
            };
        }

        return {
            viewFunction: routeEntry.render,
            resolvedPath: matchedPath,
        };
    }

    // Защита маршрутов 'guest-only': аутентифицированный пользователь переводится на главную страницу
    if (routeEntry.access === ACCESS_LEVELS.GUEST_ONLY) {
        if (isAuthenticated()) {
            history.replaceState(null, '', '/');
            return {
                viewFunction: renderHome,
                resolvedPath: '/',
            };
        }

        return {
            viewFunction: routeEntry.render,
            resolvedPath: matchedPath,
        };
    }

    // Маршруты уровня 'public' доступны без ограничений
    return {
        viewFunction: routeEntry.render,
        resolvedPath: matchedPath,
    };
}

/**
 * Программный переход по указанному маршруту с предварительной санитизацией пути
 * и безопасным перехватом асинхронных ошибок.
 * Обновляет адресную строку через HTML5 History API и запускает процесс смены экрана.
 *
 * @param {string} url - Относительный путь клиентского маршрута.
 */
export function navigateTo(url) {
    const safeUrl = sanitizeInternalPath(url);

    // Добавление записи в историю браузера без перезагрузки документа
    history.pushState(null, '', safeUrl);

    // Асинхронный вызов диспетчера маршрутизации с логированием отклонённых промисов
    router().catch((error) => console.error('Сбой асинхронного перехода маршрута:', error));
}

/**
 * Главный асинхронный диспетчер маршрутизации с управлением полным жизненным циклом (mount / unmount).
 * Отвечает за проверку клиентских правил доступа, рендеринг представлений,
 * синхронизацию навигации, очистку ресурсов и вывод аварийного экрана при сбоях.
 */
export async function router() {
    hasRouterStarted = true;
    const currentSequence = ++navigationSequence;
    let resolvedPath = '/';

    isRouting = true;
    try {
        // Гарантированная очистка ресурсов предыдущего представления перед монтированием нового экрана
        if (typeof currentUnmount === 'function') {
            try {
                currentUnmount();
            } catch (unmountError) {
                console.error('Сбой при размонтировании предыдущего представления:', unmountError);
            }
            currentUnmount = null;
        }

        // Разрешение целевого маршрута с учетом клиентских правил защиты и replaceState
        const resolved = resolveRouteWithGuards(window.location.pathname);
        const viewFunction = resolved.viewFunction;
        resolvedPath = resolved.resolvedPath;

        // Вызов функции представления для получения конфигурации экрана или разметки
        const viewResult = viewFunction();

        // Поддержка расширенного контракта { html, mount, unmount } и обратная совместимость со строкой
        const htmlContent =
            typeof viewResult === 'object' && viewResult !== null
                ? viewResult.html
                : viewResult;

        // Поиск целевого контейнера для монтирования контента
        const appRoot = document.getElementById('app-root');
        if (appRoot) {
            // Вставка сгенерированной HTML-разметки представления в DOM
            appRoot.innerHTML = htmlContent;

            // Вызов функции монтирования представления при ее наличии
            let mountedCleanup = null;
            if (typeof viewResult?.mount === 'function') {
                try {
                    const returnedCleanup = viewResult.mount(appRoot);
                    if (typeof returnedCleanup === 'function') {
                        mountedCleanup = returnedCleanup;
                    }
                } catch (mountError) {
                    console.error('Сбой при монтировании представления:', mountError);
                }
            }

            // Сохранение функции размонтирования для последующей очистки перед сменой маршрута
            currentUnmount =
                typeof viewResult?.unmount === 'function'
                    ? viewResult.unmount
                    : mountedCleanup;
        }

        // Обновление стилей активного состояния для навигационных ссылок меню по итоговому пути
        const navLinks = document.querySelectorAll('nav a[data-link]');
        navLinks.forEach((link) => {
            if (link.getAttribute('href') === resolvedPath) {
                link.classList.add('active');
            } else {
                link.classList.remove('active');
            }
        });
    } catch (error) {
        // Фиксация непредвиденного сбоя рендеринга представления в консоли
        console.error('Критический сбой клиентского роутера:', error);

        // Поиск корневого контейнера для вывода визуального сообщения об ошибке
        const appRoot = document.getElementById('app-root');
        if (appRoot) {
            // Монтирование статического HTML-каркаса карточки ошибки с использованием семантических CSS-классов
            appRoot.innerHTML = `
                <section class="view-card router-error-card">
                    <h1 class="router-error-title">Ошибка отображения страницы</h1>
                    <p>Произошел сбой при монтировании представления интерфейса.</p>
                    <div id="router-error-details" class="router-error-details"></div>
                    <div class="router-error-link">
                        <a href="/" data-link class="nav-link">Вернуться на главную страницу</a>
                    </div>
                </section>
            `;

            // Безопасная запись текста ошибки через textContent для исключения HTML-инъекций
            const errorDetails = document.getElementById('router-error-details');
            if (errorDetails) {
                errorDetails.textContent = error?.message || 'Неизвестная ошибка';
            }
        }
        return;
    } finally {
        isRouting = false;
    }

    // Специальная логика для домашней страницы: проверка статуса соединения с бэкендом
    if (resolvedPath === '/') {
        const apiStatus = document.getElementById('api-status');
        if (apiStatus) {
            try {
                // Асинхронный запрос к эндпоинту мониторинга состояния
                const healthData = await fetchHealth();
                if (currentSequence !== navigationSequence) {
                    return;
                }
                // Динамическая подстановка полученной с сервера версии API
                apiStatus.textContent = `Статус API: подключено (v${healthData.version || '1.0.0'})`;
                apiStatus.style.color = '#10b981';
            } catch {
                if (currentSequence !== navigationSequence) {
                    return;
                }
                // Обработка отсутствия соединения с сервером с опциональным связыванием исключения
                apiStatus.textContent = 'Статус API: ошибка соединения';
                apiStatus.style.color = '#ef4444';
            }
        }
    }
}

/**
 * Безопасный обработчик навигации по истории браузера (событие popstate).
 * Защищает от необработанных отклонений промисов при нажатии кнопок «Назад» и «Вперед».
 */
export function handlePopState() {
    router().catch((error) => console.error('Сбой popstate навигации:', error));
}

// Однократная подписка на потерю сессии на защищенных маршрутах уровней 'user' и 'admin'.
// Не реагирует на появление сессии на маршрутах 'guest-only', чтобы не перебивать переход по параметру next.
subscribeSession(() => {
    if (!hasRouterStarted || isRouting) {
        return;
    }

    if (isAuthenticated()) {
        return;
    }

    const currentPath = normalizePath(
        typeof window !== 'undefined' && window.location ? window.location.pathname : '/'
    );
    if (!Object.hasOwn(routes, currentPath)) {
        return;
    }

    const activeRoute = routes[currentPath];
    if (
        activeRoute.access === ACCESS_LEVELS.USER ||
        activeRoute.access === ACCESS_LEVELS.ADMIN
    ) {
        router().catch((error) =>
            console.error('Сбой перенаправления после потери сессии:', error)
        );
    }
});
