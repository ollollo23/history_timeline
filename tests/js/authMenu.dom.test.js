// @vitest-environment happy-dom

/**
 * DOM-тесты клиентского компонента меню пользователя в шапке приложения
 * (frontend/js/components/authMenu.js).
 *
 * Проверяют отрисовку состояния гостя, обычного пользователя и администратора,
 * защиту от XSS при выводе произвольного display_name, реактивное управление
 * видимостью навигационных ссылок с атрибутом data-requires-role, сквозной
 * сценарий выхода из системы (включая сетевой сбой и защиту от двойного клика),
 * вызов колбэка onLoggedOut и корректную утилизацию через destroy().
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createAuthMenu,
    syncRoleProtectedElements,
} from '../../frontend/js/components/authMenu.js';
import {
    clearSession,
    isAuthenticated,
    setSession,
} from '../../frontend/js/services/session.js';

describe('Компонент меню пользователя (frontend/js/components/authMenu.js)', () => {
    /** @type {{ destroy: () => void } | null} */
    let activeMenu = null;

    /** @type {HTMLElement | null} */
    let authMenuContainer = null;

    beforeEach(() => {
        clearSession();
        vi.restoreAllMocks();

        document.body.innerHTML =
            '<header class="app-header">' +
            '<a href="/" data-link class="logo">History Timeline</a>' +
            '<nav class="nav-menu">' +
            '<a href="/" data-link class="nav-link">Таймлайн</a>' +
            '<a href="/events/new" data-link class="nav-link">Добавить событие</a>' +
            '<a href="/submissions" data-link class="nav-link" data-requires-role="user" hidden>Мои заявки</a>' +
            '<a href="/admin" data-link class="nav-link" data-requires-role="admin" hidden>Модерация</a>' +
            '</nav>' +
            '<div id="auth-menu" class="auth-menu-container"></div>' +
            '</header>';

        authMenuContainer = document.getElementById('auth-menu');

        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                status: 204,
                json: async () => null,
            })
        );
    });

    afterEach(() => {
        if (activeMenu) {
            activeMenu.destroy();
            activeMenu = null;
        }
        clearSession();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    describe('разметка меню пользователя в зависимости от роли', () => {
        it('отрисовывает ссылки Войти и Регистрация с атрибутом data-link для гостя', () => {
            clearSession();
            activeMenu = createAuthMenu(authMenuContainer);

            const links = authMenuContainer.querySelectorAll('a[data-link]');
            expect(links).toHaveLength(2);

            expect(links[0].textContent).toBe('Войти');
            expect(links[0].getAttribute('href')).toBe('/login');

            expect(links[1].textContent).toBe('Регистрация');
            expect(links[1].getAttribute('href')).toBe('/register');

            expect(authMenuContainer.querySelector('.auth-menu__logout')).toBeNull();
            expect(authMenuContainer.querySelector('.auth-menu__badge')).toBeNull();
        });

        it('отрисовывает отображаемое имя и кнопку Выйти без бейджа роли для обычного пользователя', () => {
            setSession({
                accessToken: 'user-jwt-token',
                expiresIn: 900,
                user: {
                    id: 10,
                    email: 'artur@example.com',
                    display_name: 'Артур',
                    role: 'user',
                },
            });

            activeMenu = createAuthMenu(authMenuContainer);

            const nameEl = authMenuContainer.querySelector('.auth-menu__name');
            expect(nameEl).not.toBeNull();
            expect(nameEl.textContent).toBe('Артур');

            const logoutBtn = authMenuContainer.querySelector(
                'button[type="button"].auth-menu__logout'
            );
            expect(logoutBtn).not.toBeNull();
            expect(logoutBtn.textContent).toBe('Выйти');

            expect(authMenuContainer.querySelector('.auth-menu__badge')).toBeNull();
            expect(authMenuContainer.querySelectorAll('a[data-link]')).toHaveLength(0);
        });

        it('подставляет email в качестве имени, если display_name отсутствует или пуст', () => {
            setSession({
                accessToken: 'user-without-display-name-jwt',
                expiresIn: 900,
                user: {
                    id: 11,
                    email: 'fallback@example.com',
                    display_name: null,
                    role: 'user',
                },
            });

            activeMenu = createAuthMenu(authMenuContainer);
            expect(authMenuContainer.querySelector('.auth-menu__name')?.textContent).toBe(
                'fallback@example.com'
            );

            setSession({
                accessToken: 'user-empty-display-name-jwt',
                expiresIn: 900,
                user: {
                    id: 12,
                    email: 'empty-name@example.com',
                    display_name: '',
                    role: 'user',
                },
            });

            expect(authMenuContainer.querySelector('.auth-menu__name')?.textContent).toBe(
                'empty-name@example.com'
            );
        });

        it('отрисовывает имя, метку администратор и кнопку Выйти для администратора', () => {
            setSession({
                accessToken: 'admin-jwt-token',
                expiresIn: 900,
                user: {
                    id: 1,
                    email: 'admin@example.com',
                    display_name: 'Редактор',
                    role: 'admin',
                },
            });

            activeMenu = createAuthMenu(authMenuContainer);

            const nameEl = authMenuContainer.querySelector('.auth-menu__name');
            expect(nameEl).not.toBeNull();
            expect(nameEl.textContent).toBe('Редактор');

            const badgeEl = authMenuContainer.querySelector('.auth-menu__badge');
            expect(badgeEl).not.toBeNull();
            expect(badgeEl.textContent).toBe('администратор');

            const logoutBtn = authMenuContainer.querySelector(
                'button[type="button"].auth-menu__logout'
            );
            expect(logoutBtn).not.toBeNull();
            expect(logoutBtn.textContent).toBe('Выйти');
        });

        it('защищает от XSS при выводе имени пользователя с HTML-тегами и обработчиками', () => {
            const maliciousName =
                'Артур <script>window.__xss=1</script><img src=x onerror=alert(1)>';

            setSession({
                accessToken: 'xss-check-jwt',
                expiresIn: 900,
                user: {
                    id: 99,
                    email: 'xss@example.com',
                    display_name: maliciousName,
                    role: 'user',
                },
            });

            activeMenu = createAuthMenu(authMenuContainer);

            expect(authMenuContainer.querySelector('script')).toBeNull();
            expect(authMenuContainer.querySelector('img')).toBeNull();
            expect(window.__xss).toBeUndefined();

            const nameEl = authMenuContainer.querySelector('.auth-menu__name');
            expect(nameEl).not.toBeNull();
            expect(nameEl.textContent).toBe(maliciousName);
        });
    });

    describe('управление видимостью ссылок с data-requires-role', () => {
        it('скрывает защищенные ссылки для гостя и оставляет публичные ссылки видимыми', () => {
            clearSession();
            activeMenu = createAuthMenu(authMenuContainer);

            const homeLink = document.querySelector('nav a[href="/"]');
            const createEventLink = document.querySelector('nav a[href="/events/new"]');
            const submissionsLink = document.querySelector('nav a[href="/submissions"]');
            const adminLink = document.querySelector('nav a[href="/admin"]');

            expect(homeLink.hasAttribute('hidden')).toBe(false);
            expect(homeLink.hidden).toBe(false);
            expect(createEventLink.hasAttribute('hidden')).toBe(false);
            expect(createEventLink.hidden).toBe(false);

            expect(submissionsLink.hasAttribute('hidden')).toBe(true);
            expect(submissionsLink.hidden).toBe(true);
            expect(adminLink.hasAttribute('hidden')).toBe(true);
            expect(adminLink.hidden).toBe(true);
        });

        it('открывает ссылку Мои заявки при входе обычного пользователя и сохраняет скрытой Модерацию', () => {
            activeMenu = createAuthMenu(authMenuContainer);

            const submissionsLink = document.querySelector('nav a[href="/submissions"]');
            const adminLink = document.querySelector('nav a[href="/admin"]');

            setSession({
                accessToken: 'user-role-jwt',
                expiresIn: 900,
                user: { id: 10, email: 'user@example.com', role: 'user' },
            });

            expect(submissionsLink.hasAttribute('hidden')).toBe(false);
            expect(submissionsLink.hidden).toBe(false);

            expect(adminLink.hasAttribute('hidden')).toBe(true);
            expect(adminLink.hidden).toBe(true);
        });

        it('открывает обе защищенные ссылки при входе администратора', () => {
            activeMenu = createAuthMenu(authMenuContainer);

            const submissionsLink = document.querySelector('nav a[href="/submissions"]');
            const adminLink = document.querySelector('nav a[href="/admin"]');

            setSession({
                accessToken: 'admin-role-jwt',
                expiresIn: 900,
                user: { id: 1, email: 'admin@example.com', role: 'admin' },
            });

            expect(submissionsLink.hasAttribute('hidden')).toBe(false);
            expect(submissionsLink.hidden).toBe(false);

            expect(adminLink.hasAttribute('hidden')).toBe(false);
            expect(adminLink.hidden).toBe(false);
        });

        it('повторно скрывает защищенные ссылки при очистке сессии через clearSession()', () => {
            setSession({
                accessToken: 'admin-before-logout-jwt',
                expiresIn: 900,
                user: { id: 1, email: 'admin@example.com', role: 'admin' },
            });

            activeMenu = createAuthMenu(authMenuContainer);

            const submissionsLink = document.querySelector('nav a[href="/submissions"]');
            const adminLink = document.querySelector('nav a[href="/admin"]');
            expect(submissionsLink.hidden).toBe(false);
            expect(adminLink.hidden).toBe(false);

            clearSession();

            expect(submissionsLink.hasAttribute('hidden')).toBe(true);
            expect(submissionsLink.hidden).toBe(true);
            expect(adminLink.hasAttribute('hidden')).toBe(true);
            expect(adminLink.hidden).toBe(true);
        });

        it('позволяет синхронизировать элементы напрямую через syncRoleProtectedElements', () => {
            setSession({
                accessToken: 'direct-sync-jwt',
                expiresIn: 900,
                user: { id: 5, email: 'user@example.com', role: 'user' },
            });

            syncRoleProtectedElements(document);

            const submissionsLink = document.querySelector('nav a[href="/submissions"]');
            const adminLink = document.querySelector('nav a[href="/admin"]');
            expect(submissionsLink.hasAttribute('hidden')).toBe(false);
            expect(submissionsLink.hidden).toBe(false);
            expect(adminLink.hasAttribute('hidden')).toBe(true);
            expect(adminLink.hidden).toBe(true);
        });
    });

    describe('выход из системы, колбэк onLoggedOut и утилизация компонента', () => {
        it('выполняет штатный выход по клику на кнопку Выйти, очищает сессию и вызывает onLoggedOut', async () => {
            setSession({
                accessToken: 'active-user-jwt',
                expiresIn: 900,
                user: {
                    id: 10,
                    email: 'artur@example.com',
                    display_name: 'Артур',
                    role: 'user',
                },
            });

            const onLoggedOut = vi.fn();
            activeMenu = createAuthMenu(authMenuContainer, { onLoggedOut });

            const logoutButton = authMenuContainer.querySelector('.auth-menu__logout');
            expect(logoutButton).not.toBeNull();

            logoutButton.click();

            await vi.waitFor(() => {
                expect(onLoggedOut).toHaveBeenCalledTimes(1);
            });

            expect(globalThis.fetch).toHaveBeenCalledWith(
                '/api/v1/auth/logout',
                expect.objectContaining({
                    method: 'POST',
                    credentials: 'same-origin',
                })
            );
            expect(isAuthenticated()).toBe(false);

            const guestLinks = authMenuContainer.querySelectorAll('a[data-link]');
            expect(guestLinks).toHaveLength(2);
            expect(guestLinks[0].textContent).toBe('Войти');
            expect(guestLinks[1].textContent).toBe('Регистрация');

            const submissionsLink = document.querySelector('nav a[href="/submissions"]');
            const adminLink = document.querySelector('nav a[href="/admin"]');
            expect(submissionsLink.hasAttribute('hidden')).toBe(true);
            expect(adminLink.hasAttribute('hidden')).toBe(true);
        });

        it('гарантированно завершает выход в интерфейсе и вызывает onLoggedOut при сетевом сбое', async () => {
            vi.stubGlobal(
                'fetch',
                vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
            );

            setSession({
                accessToken: 'offline-logout-jwt',
                expiresIn: 900,
                user: {
                    id: 14,
                    email: 'offline@example.com',
                    display_name: 'Пользователь',
                    role: 'user',
                },
            });

            const onLoggedOut = vi.fn();
            activeMenu = createAuthMenu(authMenuContainer, { onLoggedOut });

            const logoutButton = authMenuContainer.querySelector('.auth-menu__logout');
            logoutButton.click();

            await vi.waitFor(() => {
                expect(onLoggedOut).toHaveBeenCalledTimes(1);
            });

            expect(isAuthenticated()).toBe(false);
            expect(authMenuContainer.querySelectorAll('a[data-link]')).toHaveLength(2);
        });

        it('блокирует кнопку Выйти на время запроса и игнорирует повторный клик', async () => {
            let resolveLogoutResponse = null;
            const pendingFetch = vi.fn(
                () =>
                    new Promise((resolve) => {
                        resolveLogoutResponse = resolve;
                    })
            );
            vi.stubGlobal('fetch', pendingFetch);

            setSession({
                accessToken: 'double-click-guard-jwt',
                expiresIn: 900,
                user: {
                    id: 15,
                    email: 'guard@example.com',
                    display_name: 'Артур',
                    role: 'user',
                },
            });

            const onLoggedOut = vi.fn();
            activeMenu = createAuthMenu(authMenuContainer, { onLoggedOut });

            const initialButton = authMenuContainer.querySelector('.auth-menu__logout');
            initialButton.click();

            const disabledButton = authMenuContainer.querySelector('.auth-menu__logout');
            expect(disabledButton).not.toBeNull();
            expect(disabledButton.disabled).toBe(true);

            // Повторное нажатие на заблокированную кнопку не должно инициировать второй запрос
            disabledButton.click();
            expect(pendingFetch).toHaveBeenCalledTimes(1);

            resolveLogoutResponse({
                ok: true,
                status: 204,
                json: async () => null,
            });

            await vi.waitFor(() => {
                expect(onLoggedOut).toHaveBeenCalledTimes(1);
            });

            expect(pendingFetch).toHaveBeenCalledTimes(1);
            expect(isAuthenticated()).toBe(false);
        });

        it('валидирует контейнер и идемпотентно освобождает ресурсы в destroy()', () => {
            expect(() => createAuthMenu(null)).toThrow(TypeError);

            activeMenu = createAuthMenu(authMenuContainer);
            expect(authMenuContainer.children.length).toBeGreaterThan(0);

            activeMenu.destroy();
            expect(authMenuContainer.innerHTML).toBe('');

            // Повторный вызов destroy() безопасен и идемпотентен
            expect(() => activeMenu.destroy()).not.toThrow();

            // Последующие изменения сессии не перерисовывают уничтоженный компонент
            setSession({
                accessToken: 'after-destroy-jwt',
                expiresIn: 900,
                user: {
                    id: 20,
                    email: 'after@example.com',
                    display_name: 'После уничтожения',
                    role: 'admin',
                },
            });

            expect(authMenuContainer.innerHTML).toBe('');
            activeMenu = null;
        });
    });
});
