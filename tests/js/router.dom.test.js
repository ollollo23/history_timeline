// @vitest-environment happy-dom

/**
 * DOM-тесты клиентского маршрутизатора (frontend/js/router.js) и санитизатора
 * внутренних путей (frontend/js/navigation.js).
 *
 * Проверяют декларативную таблицу маршрутов, правила защиты уровней доступа
 * (public, user, admin, guest-only), сохранение параметра next при перенаправлении
 * на экран входа, уход с /login после аутентификации, автоматический выход при
 * потере сессии на защищенных страницах, жизненный цикл mount / unmount и защиту
 * sanitizeInternalPath от векторов открытого перенаправления.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../frontend/js/views/home.js', () => ({
    renderHome: vi.fn(() => ({
        html: '<section data-view="home">Главная</section>',
        mount: vi.fn(),
        unmount: vi.fn(),
    })),
}));

vi.mock('../../frontend/js/views/create_event.js', () => ({
    renderCreateEvent: vi.fn(() => ({
        html: '<section data-view="create-event">Создание</section>',
        mount: vi.fn(),
        unmount: vi.fn(),
    })),
    renderEditEvent: vi.fn(() => ({
        html: '<section data-view="edit-event">Правка</section>',
        mount: vi.fn(),
        unmount: vi.fn(),
    })),
}));

vi.mock('../../frontend/js/views/my_submissions.js', () => ({
    renderMySubmissions: vi.fn(() => ({
        html: '<section data-view="submissions">Мои заявки</section>',
        mount: vi.fn(),
        unmount: vi.fn(),
    })),
}));

vi.mock('../../frontend/js/views/admin.js', () => ({
    renderAdmin: vi.fn(() => ({
        html: '<section data-view="admin">Админка</section>',
        mount: vi.fn(),
        unmount: vi.fn(),
    })),
}));

vi.mock('../../frontend/js/views/login.js', () => ({
    renderLogin: vi.fn(() => ({
        html: '<section data-view="login">Вход</section>',
        mount: vi.fn(),
        unmount: vi.fn(),
    })),
}));

vi.mock('../../frontend/js/views/register.js', () => ({
    renderRegister: vi.fn(() => ({
        html: '<section data-view="register">Регистрация</section>',
        mount: vi.fn(),
        unmount: vi.fn(),
    })),
}));

vi.mock('../../frontend/js/services/api.js', () => ({
    fetchHealth: vi.fn().mockResolvedValue({ status: 'ok', version: '1.0.0' }),
}));

import { handlePopState, navigateTo, router } from '../../frontend/js/router.js';
import {
    MAX_INTERNAL_PATH_LENGTH,
    navigate,
    sanitizeInternalPath,
} from '../../frontend/js/navigation.js';
import { clearSession, setSession } from '../../frontend/js/services/session.js';
import { fetchHealth } from '../../frontend/js/services/api.js';
import { renderHome } from '../../frontend/js/views/home.js';
import { renderCreateEvent, renderEditEvent } from '../../frontend/js/views/create_event.js';
import { renderMySubmissions } from '../../frontend/js/views/my_submissions.js';
import { renderAdmin } from '../../frontend/js/views/admin.js';
import { renderLogin } from '../../frontend/js/views/login.js';
import { renderRegister } from '../../frontend/js/views/register.js';

/**
 * Восстанавливает стандартные фабрики моков представлений и проверки здоровья API
 * перед запуском каждого тестового сценария.
 *
 * @returns {void}
 */
function configureViewMocks() {
    vi.mocked(renderHome).mockImplementation(() => ({
        html: '<section data-view="home">Главная</section>',
        mount: vi.fn(),
        unmount: vi.fn(),
    }));
    vi.mocked(renderCreateEvent).mockImplementation(() => ({
        html: '<section data-view="create-event">Создание</section>',
        mount: vi.fn(),
        unmount: vi.fn(),
    }));
    vi.mocked(renderEditEvent).mockImplementation(() => ({
        html: '<section data-view="edit-event">Правка</section>',
        mount: vi.fn(),
        unmount: vi.fn(),
    }));
    vi.mocked(renderMySubmissions).mockImplementation(() => ({
        html: '<section data-view="submissions">Мои заявки</section>',
        mount: vi.fn(),
        unmount: vi.fn(),
    }));
    vi.mocked(renderAdmin).mockImplementation(() => ({
        html: '<section data-view="admin">Админка</section>',
        mount: vi.fn(),
        unmount: vi.fn(),
    }));
    vi.mocked(renderLogin).mockImplementation(() => ({
        html: '<section data-view="login">Вход</section>',
        mount: vi.fn(),
        unmount: vi.fn(),
    }));
    vi.mocked(renderRegister).mockImplementation(() => ({
        html: '<section data-view="register">Регистрация</section>',
        mount: vi.fn(),
        unmount: vi.fn(),
    }));
    vi.mocked(fetchHealth).mockResolvedValue({ status: 'ok', version: '1.0.0' });
}

describe('Клиентский маршрутизатор и санитизация путей (DOM)', () => {
    beforeEach(() => {
        window.history.replaceState(null, '', '/');
        clearSession();
        vi.clearAllMocks();
        configureViewMocks();

        document.body.innerHTML =
            '<header><nav>' +
            '<a href="/" data-link>Таймлайн</a>' +
            '<a href="/events/new" data-link>Добавить</a>' +
            '<a href="/submissions" data-link>Мои заявки</a>' +
            '<a href="/admin" data-link>Модерация</a>' +
            '<a href="/login" data-link>Войти</a>' +
            '</nav></header><main id="app-root"></main>';

        window.addEventListener('popstate', handlePopState);
    });

    afterEach(() => {
        window.removeEventListener('popstate', handlePopState);
        window.history.replaceState(null, '', '/');
        clearSession();
        vi.restoreAllMocks();
    });

    describe('маршрутизатор и правила защиты маршрутов (router.js)', () => {
        it('рендерит публичный корневой маршрут /, вызывает mount и подсвечивает активную ссылку', async () => {
            window.history.replaceState(null, '', '/');

            await router();

            expect(renderHome).toHaveBeenCalledTimes(1);
            const homeViewInstance = vi.mocked(renderHome).mock.results[0].value;
            const appRoot = document.getElementById('app-root');

            expect(appRoot.innerHTML).toContain('data-view="home"');
            expect(homeViewInstance.mount).toHaveBeenCalledTimes(1);
            expect(homeViewInstance.mount).toHaveBeenCalledWith(appRoot);

            const homeLink = document.querySelector('a[href="/"]');
            const loginLink = document.querySelector('a[href="/login"]');
            expect(homeLink.classList.contains('active')).toBe(true);
            expect(loginLink.classList.contains('active')).toBe(false);
        });

        it('перенаправляет гостя с защищенных маршрутов уровня user на /login с сохранением параметра next', async () => {
            // 1. Проверка /submissions?status=pending
            window.history.replaceState(null, '', '/submissions?status=pending');
            await router();

            expect(window.location.pathname).toBe('/login');
            expect(window.location.search).toBe('?next=%2Fsubmissions%3Fstatus%3Dpending');
            expect(renderMySubmissions).not.toHaveBeenCalled();
            expect(renderLogin).toHaveBeenCalledTimes(1);
            expect(document.querySelector('#app-root [data-view="login"]')).not.toBeNull();
            expect(document.querySelector('a[href="/login"]').classList.contains('active')).toBe(
                true
            );

            // 2. Проверка /events/new
            vi.clearAllMocks();
            configureViewMocks();
            window.history.replaceState(null, '', '/events/new');
            await router();

            expect(window.location.pathname).toBe('/login');
            expect(window.location.search).toBe('?next=%2Fevents%2Fnew');
            expect(renderCreateEvent).not.toHaveBeenCalled();
            expect(renderLogin).toHaveBeenCalledTimes(1);

            // 3. Проверка /events/edit?id=12
            vi.clearAllMocks();
            configureViewMocks();
            window.history.replaceState(null, '', '/events/edit?id=12');
            await router();

            expect(window.location.pathname).toBe('/login');
            expect(window.location.search).toBe('?next=%2Fevents%2Fedit%3Fid%3D12');
            expect(renderEditEvent).not.toHaveBeenCalled();
            expect(renderLogin).toHaveBeenCalledTimes(1);
        });

        it('разрешает аутентифицированному пользователю (role: user) доступ ко всем маршрутам уровня user', async () => {
            setSession({
                accessToken: 'user-valid-jwt',
                expiresIn: 900,
                user: { id: 15, email: 'user@example.com', role: 'user' },
            });

            // 1. Создание события (/events/new)
            window.history.replaceState(null, '', '/events/new');
            await router();
            expect(window.location.pathname).toBe('/events/new');
            expect(renderCreateEvent).toHaveBeenCalledTimes(1);
            expect(renderLogin).not.toHaveBeenCalled();

            // 2. Правка события (/events/edit?id=12)
            window.history.replaceState(null, '', '/events/edit?id=12');
            await router();
            expect(window.location.pathname).toBe('/events/edit');
            expect(window.location.search).toBe('?id=12');
            expect(renderEditEvent).toHaveBeenCalledTimes(1);
            expect(renderLogin).not.toHaveBeenCalled();

            // 3. Список собственных заявок (/submissions)
            window.history.replaceState(null, '', '/submissions');
            await router();
            expect(window.location.pathname).toBe('/submissions');
            expect(renderMySubmissions).toHaveBeenCalledTimes(1);
            expect(renderLogin).not.toHaveBeenCalled();
        });

        it('разделяет защиту маршрута /admin для гостя, обычного пользователя и администратора', async () => {
            // а) Гость перенаправляется на /login?next=%2Fadmin
            clearSession();
            window.history.replaceState(null, '', '/admin');
            await router();

            expect(window.location.pathname).toBe('/login');
            expect(window.location.search).toBe('?next=%2Fadmin');
            expect(renderAdmin).not.toHaveBeenCalled();
            expect(renderLogin).toHaveBeenCalledTimes(1);

            // б) Обычный пользователь видит карточку «Доступ запрещён» без редиректа на /login
            vi.clearAllMocks();
            configureViewMocks();
            setSession({
                accessToken: 'regular-user-jwt',
                expiresIn: 900,
                user: { id: 20, email: 'reader@example.com', role: 'user' },
            });
            window.history.replaceState(null, '', '/admin');
            await router();

            expect(window.location.pathname).toBe('/admin');
            expect(renderAdmin).not.toHaveBeenCalled();
            expect(renderLogin).not.toHaveBeenCalled();

            const forbiddenCard = document.querySelector('#app-root .router-forbidden-card');
            expect(forbiddenCard).not.toBeNull();
            expect(forbiddenCard.querySelector('h1')?.textContent).toBe('Доступ запрещён');
            expect(forbiddenCard.querySelector('a[href="/"]')).not.toBeNull();

            // в) Администратор получает доступ к представлению renderAdmin
            vi.clearAllMocks();
            configureViewMocks();
            setSession({
                accessToken: 'admin-user-jwt',
                expiresIn: 900,
                user: { id: 1, email: 'admin@example.com', role: 'admin' },
            });
            window.history.replaceState(null, '', '/admin');
            await router();

            expect(window.location.pathname).toBe('/admin');
            expect(renderAdmin).toHaveBeenCalledTimes(1);
            expect(document.querySelector('#app-root [data-view="admin"]')).not.toBeNull();
        });

        it('перенаправляет аутентифицированного пользователя с guest-only маршрутов (/login и /register) на /', async () => {
            setSession({
                accessToken: 'active-user-jwt',
                expiresIn: 900,
                user: { id: 5, email: 'user@example.com', role: 'user' },
            });

            // 1. Попытка открыть /login при активной сессии
            window.history.replaceState(null, '', '/login');
            await router();

            expect(window.location.pathname).toBe('/');
            expect(renderHome).toHaveBeenCalledTimes(1);
            expect(renderLogin).not.toHaveBeenCalled();

            // 2. Попытка открыть /register при активной сессии
            vi.clearAllMocks();
            configureViewMocks();
            window.history.replaceState(null, '', '/register');
            await router();

            expect(window.location.pathname).toBe('/');
            expect(renderHome).toHaveBeenCalledTimes(1);
            expect(renderRegister).not.toHaveBeenCalled();
        });

        it('размонтирует экран входа и переходит на целевой маршрут после успешного входа через navigate', async () => {
            window.history.replaceState(null, '', '/login?next=%2Fsubmissions');
            await router();

            expect(renderLogin).toHaveBeenCalledTimes(1);
            const loginViewInstance = vi.mocked(renderLogin).mock.results[0].value;
            expect(loginViewInstance.mount).toHaveBeenCalledTimes(1);
            expect(loginViewInstance.unmount).not.toHaveBeenCalled();

            // Имитация успешного входа в форме login.js: установка сессии и переход через navigate
            setSession({
                accessToken: 'jwt-1',
                expiresIn: 900,
                user: { id: 1, role: 'user' },
            });
            navigate('/submissions', { replace: true });

            await vi.waitFor(() => {
                expect(renderMySubmissions).toHaveBeenCalledTimes(1);
            });

            expect(loginViewInstance.unmount).toHaveBeenCalledTimes(1);
            expect(window.location.pathname).toBe('/submissions');
            expect(document.querySelector('#app-root [data-view="submissions"]')).not.toBeNull();
        });

        it('автоматически переводит пользователя на /login при потере сессии на защищенных маршрутах /submissions и /admin', async () => {
            // 1. Потеря сессии на маршруте уровня user (/submissions)
            setSession({
                accessToken: 'admin-session-jwt',
                expiresIn: 900,
                user: { id: 1, role: 'admin' },
            });
            window.history.replaceState(null, '', '/submissions');
            await router();

            expect(renderMySubmissions).toHaveBeenCalledTimes(1);
            const submissionsViewInstance = vi.mocked(renderMySubmissions).mock.results[0].value;

            clearSession();

            await vi.waitFor(() => {
                expect(renderLogin).toHaveBeenCalledTimes(1);
            });

            expect(submissionsViewInstance.unmount).toHaveBeenCalledTimes(1);
            expect(window.location.pathname).toBe('/login');
            expect(window.location.search).toBe('?next=%2Fsubmissions');

            // 2. Потеря сессии на маршруте уровня admin (/admin)
            vi.clearAllMocks();
            configureViewMocks();
            setSession({
                accessToken: 'admin-session-jwt-2',
                expiresIn: 900,
                user: { id: 1, role: 'admin' },
            });
            window.history.replaceState(null, '', '/admin');
            await router();

            expect(renderAdmin).toHaveBeenCalledTimes(1);
            const adminViewInstance = vi.mocked(renderAdmin).mock.results[0].value;

            clearSession();

            await vi.waitFor(() => {
                expect(renderLogin).toHaveBeenCalledTimes(1);
            });

            expect(adminViewInstance.unmount).toHaveBeenCalledTimes(1);
            expect(window.location.pathname).toBe('/login');
            expect(window.location.search).toBe('?next=%2Fadmin');
        });

        it('санитизирует путь при программном переходе через navigateTo', async () => {
            navigateTo('//evil.example/phishing');

            await vi.waitFor(() => {
                expect(renderHome).toHaveBeenCalledTimes(1);
            });

            expect(window.location.pathname).toBe('/');
        });
    });

    describe('санитизация внутренних путей sanitizeInternalPath (navigation.js)', () => {
        it('пропускает корректные внутренние пути с query и hash, а также путь длиной ровно 2048 символов', () => {
            const exactMaxLengthPath = '/' + 'a'.repeat(MAX_INTERNAL_PATH_LENGTH - 1);
            expect(exactMaxLengthPath.length).toBe(2048);

            const validPaths = [
                '/',
                '/login',
                '/submissions?status=pending&skip=20',
                '/events/edit?id=10#details',
                exactMaxLengthPath,
            ];

            for (const validPath of validPaths) {
                expect(sanitizeInternalPath(validPath)).toBe(validPath);
            }
        });

        it('отклоняет протокольно-относительные ссылки и возвращает /', () => {
            const protocolRelativePaths = [
                '//evil.example',
                '//evil.example/login',
                '///evil.example',
            ];

            for (const maliciousPath of protocolRelativePaths) {
                expect(sanitizeInternalPath(maliciousPath)).toBe('/');
            }
        });

        it('отклоняет пути с обратным слешем после ведущего слеша и возвращает /', () => {
            expect(sanitizeInternalPath('/\\evil.example')).toBe('/');
        });

        it('отклоняет внешние URL со схемами и относительные пути без ведущего слеша', () => {
            const externalAndRelativePaths = [
                'https://evil.example/login',
                'http://evil.example',
                'javascript:alert(1)',
                'data:text/html,test',
                'login',
                'submissions',
            ];

            for (const invalidPath of externalAndRelativePaths) {
                expect(sanitizeInternalPath(invalidPath)).toBe('/');
            }
        });

        it('отклоняет строки с управляющими символами ASCII и разделителями строк Юникода', () => {
            const controlCharPaths = [
                '/login\u0000',
                '/login\t/evil',
                '/login\nLocation: evil',
                '/login\r',
                '/login\u001f',
                '/login\u007f',
                '/login\u0085',
                '/login\u2028',
            ];

            for (const controlPath of controlCharPaths) {
                expect(sanitizeInternalPath(controlPath)).toBe('/');
            }
        });

        it('отклоняет пути длиннее 2048 символов и нестроковые значения, возвращая /', () => {
            const tooLongPath = '/' + 'a'.repeat(MAX_INTERNAL_PATH_LENGTH);
            expect(tooLongPath.length).toBe(2049);
            expect(sanitizeInternalPath(tooLongPath)).toBe('/');

            const nonStringInputs = ['', null, undefined, 123, {}, []];
            for (const nonString of nonStringInputs) {
                expect(sanitizeInternalPath(nonString)).toBe('/');
            }
        });
    });
});
