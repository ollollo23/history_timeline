// @vitest-environment happy-dom

/**
 * DOM-тесты клиентского представления экрана входа в систему
 * (frontend/js/views/login.js).
 *
 * Проверяют рендеринг формы и ссылки на регистрацию с санитизированным
 * параметром next, успешную аутентификацию через связку login.js -> auth.js ->
 * session.js -> navigation.js, защиту от открытого перенаправления (Open Redirect),
 * матрицу отображения ошибок HTTP 401/403 и сетевых сбоев без HTML-инъекций,
 * блокировку кнопки отправки во время запроса и очистку пароля при размонтировании.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderLogin } from '../../frontend/js/views/login.js';
import {
    clearSession,
    getAccessToken,
    isAuthenticated,
} from '../../frontend/js/services/session.js';

/**
 * Создает мок HTTP-ответа с JSON-телом и вычисленным флагом ok.
 *
 * @param {number} status - Числовой HTTP-статус ответа.
 * @param {unknown} body - Полезная нагрузка JSON.
 * @returns {{ ok: boolean, status: number, json: () => Promise<unknown> }}
 */
function createJsonResponse(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
    };
}

/**
 * Создает управляемый отложенный промис для фиксации промежуточного состояния UI
 * во время выполнения асинхронного сетевого запроса.
 *
 * @returns {{ promise: Promise<any>, resolve: (value?: any) => void, reject: (reason?: any) => void }}
 */
function createDeferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('Экран входа в систему (frontend/js/views/login.js)', () => {
    /** @type {{ html: string, mount: () => (() => void), unmount: () => void } | null} */
    let activeView = null;

    /**
     * Монтирует представление экрана входа в изолированный DOM-контейнер
     * по указанному начальному URL и возвращает ссылки на ключевые элементы формы.
     *
     * @param {string} [initialUrl='/login'] - Начальный относительный адрес в истории jsdom.
     * @returns {{
     *   form: HTMLFormElement,
     *   emailInput: HTMLInputElement,
     *   passwordInput: HTMLInputElement,
     *   submitBtn: HTMLButtonElement,
     *   errorEl: HTMLElement,
     *   registerLink: HTMLAnchorElement
     * }}
     */
    function mountLoginView(initialUrl = '/login') {
        if (activeView) {
            activeView.unmount();
            activeView = null;
        }

        window.history.replaceState(null, '', initialUrl);
        activeView = renderLogin();
        document.body.innerHTML = `<div id="app-root">${activeView.html}</div>`;
        activeView.mount(document.getElementById('app-root'));

        const form = /** @type {HTMLFormElement} */ (document.getElementById('login-form'));
        const emailInput = /** @type {HTMLInputElement} */ (
            document.getElementById('login-email')
        );
        const passwordInput = /** @type {HTMLInputElement} */ (
            document.getElementById('login-password')
        );
        const submitBtn = /** @type {HTMLButtonElement} */ (
            document.getElementById('login-submit')
        );
        const errorEl = /** @type {HTMLElement} */ (document.getElementById('login-error'));
        const registerLink = /** @type {HTMLAnchorElement} */ (
            document.getElementById('login-register-link') ||
                document.querySelector('a[data-link]')
        );

        return {
            form,
            emailInput,
            passwordInput,
            submitBtn,
            errorEl,
            registerLink,
        };
    }

    beforeEach(() => {
        clearSession();
        vi.restoreAllMocks();
        window.history.replaceState(null, '', '/login');
    });

    afterEach(() => {
        if (activeView) {
            activeView.unmount();
            activeView = null;
        }
        clearSession();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        document.body.innerHTML = '';
    });

    describe('разметка экрана входа и ссылка регистрации', () => {
        it('отрисовывает обязательные поля формы, скрытый блок ошибки и ссылку /register с data-link', () => {
            const { form, emailInput, passwordInput, submitBtn, errorEl, registerLink } =
                mountLoginView('/login');

            expect(form).not.toBeNull();
            expect(emailInput).not.toBeNull();
            expect(emailInput.type).toBe('email');

            expect(passwordInput).not.toBeNull();
            expect(passwordInput.type).toBe('password');

            expect(submitBtn).not.toBeNull();
            expect(submitBtn.type).toBe('submit');

            expect(errorEl).not.toBeNull();
            expect(errorEl.hidden).toBe(true);
            expect(errorEl.hasAttribute('hidden')).toBe(true);

            expect(registerLink).not.toBeNull();
            expect(registerLink.hasAttribute('data-link')).toBe(true);
            expect(registerLink.getAttribute('href')).toBe('/register');
        });

        it('пробрасывает безопасный параметр next в ссылку перехода на страницу регистрации', () => {
            const { registerLink } = mountLoginView(
                '/login?next=%2Fsubmissions%3Fstatus%3Dpending'
            );

            expect(registerLink.getAttribute('href')).toBe(
                '/register?next=%2Fsubmissions%3Fstatus%3Dpending'
            );
        });

        it('очищает ссылку регистрации от внешнего или протокольно-относительного параметра next', () => {
            const unsafeUrls = [
                '/login?next=https://evil.example/phish',
                '/login?next=//evil.example',
            ];

            for (const unsafeUrl of unsafeUrls) {
                const { registerLink } = mountLoginView(unsafeUrl);
                expect(registerLink.getAttribute('href')).toBe('/register');
            }
        });
    });

    describe('успешная аутентификация и навигация по параметру next', () => {
        it('выполняет вход, сохраняет токен в памяти и переходит на валидный внутренний путь next', async () => {
            const { form, emailInput, passwordInput } = mountLoginView(
                '/login?next=%2Fsubmissions%3Fstatus%3Dpending'
            );

            emailInput.value = 'artur@example.com';
            passwordInput.value = 'ValidPassword_12345';

            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(200, {
                    access_token: 'jwt-login-ok',
                    expires_in: 900,
                    user: {
                        id: 10,
                        email: 'artur@example.com',
                        display_name: 'Артур',
                        role: 'user',
                    },
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            const replaceStateSpy = vi.spyOn(window.history, 'replaceState');
            const popStateListener = vi.fn();
            window.addEventListener('popstate', popStateListener);

            try {
                form.dispatchEvent(new Event('submit', { cancelable: true }));

                await vi.waitFor(() => {
                    expect(isAuthenticated()).toBe(true);
                });

                expect(mockFetch).toHaveBeenCalledTimes(1);
                expect(mockFetch).toHaveBeenCalledWith(
                    '/api/v1/auth/login',
                    expect.objectContaining({
                        method: 'POST',
                        credentials: 'same-origin',
                    })
                );
                expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
                    email: 'artur@example.com',
                    password: 'ValidPassword_12345',
                });

                expect(getAccessToken()).toBe('jwt-login-ok');
                expect(replaceStateSpy).toHaveBeenCalledWith(
                    null,
                    '',
                    '/submissions?status=pending'
                );
                expect(window.location.pathname).toBe('/submissions');
                expect(window.location.search).toBe('?status=pending');
                expect(popStateListener).toHaveBeenCalledTimes(1);
            } finally {
                window.removeEventListener('popstate', popStateListener);
            }
        });

        it('перенаправляет на корневой путь / после успешного входа без параметра next', async () => {
            const { form, emailInput, passwordInput } = mountLoginView('/login');

            emailInput.value = 'artur@example.com';
            passwordInput.value = 'ValidPassword_12345';

            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(200, {
                    access_token: 'jwt-login-root',
                    expires_in: 900,
                    user: {
                        id: 10,
                        email: 'artur@example.com',
                        display_name: 'Артур',
                        role: 'user',
                    },
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            form.dispatchEvent(new Event('submit', { cancelable: true }));

            await vi.waitFor(() => {
                expect(isAuthenticated()).toBe(true);
            });

            expect(window.location.pathname).toBe('/');
            expect(window.location.search).toBe('');
        });

        it.each([
            '/login?next=https://evil.example/steal',
            '/login?next=//evil.example/steal',
            '/login?next=/\\evil.example',
            '/login?next=%2Flogin%0ALocation%3A%20https%3A%2F%2Fevil.example',
        ])(
            'заменяет небезопасный параметр next на / при успешном входе для %s',
            async (maliciousLoginUrl) => {
                const { form, emailInput, passwordInput } = mountLoginView(maliciousLoginUrl);

                emailInput.value = 'artur@example.com';
                passwordInput.value = 'ValidPassword_12345';

                const mockFetch = vi.fn().mockResolvedValueOnce(
                    createJsonResponse(200, {
                        access_token: 'jwt-safe-redirect',
                        expires_in: 900,
                        user: {
                            id: 10,
                            email: 'artur@example.com',
                            display_name: 'Артур',
                            role: 'user',
                        },
                    })
                );
                vi.stubGlobal('fetch', mockFetch);

                form.dispatchEvent(new Event('submit', { cancelable: true }));

                await vi.waitFor(() => {
                    expect(isAuthenticated()).toBe(true);
                });

                expect(window.location.pathname).toBe('/');
                expect(window.location.search).toBe('');
            }
        );
    });

    describe('обработка ошибок входа', () => {
        it('выводит строгое общее сообщение при HTTP 401 без раскрытия деталей ответа сервера', async () => {
            const { form, emailInput, passwordInput, submitBtn, errorEl } =
                mountLoginView('/login');

            emailInput.value = 'artur@example.com';
            passwordInput.value = 'WrongPassword_12345';

            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(401, {
                    detail: 'Invalid credentials internal trace',
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            form.dispatchEvent(new Event('submit', { cancelable: true }));

            await vi.waitFor(() => {
                expect(errorEl.hidden).toBe(false);
            });

            expect(errorEl.hasAttribute('hidden')).toBe(false);
            expect(errorEl.textContent).toBe('Неверный email или пароль');
            expect(isAuthenticated()).toBe(false);
            expect(submitBtn.disabled).toBe(false);
        });

        it('отображает общее сообщение о запрете доступа при HTTP 403', async () => {
            const { form, emailInput, passwordInput, submitBtn, errorEl } =
                mountLoginView('/login');

            emailInput.value = 'artur@example.com';
            passwordInput.value = 'ValidPassword_12345';

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(403, { detail: 'Origin rejected' }));
            vi.stubGlobal('fetch', mockFetch);

            form.dispatchEvent(new Event('submit', { cancelable: true }));

            await vi.waitFor(() => {
                expect(errorEl.hidden).toBe(false);
            });

            expect(errorEl.hasAttribute('hidden')).toBe(false);
            expect(errorEl.textContent).toBe(
                'Доступ запрещён. Обновите страницу и повторите попытку.'
            );
            expect(errorEl.textContent).not.toContain('Origin rejected');
            expect(isAuthenticated()).toBe(false);
            expect(submitBtn.disabled).toBe(false);
        });

        it('выводит сообщение сетевого сбоя через textContent без создания HTML-тегов', async () => {
            const { form, emailInput, passwordInput, errorEl } = mountLoginView('/login');

            emailInput.value = 'artur@example.com';
            passwordInput.value = 'ValidPassword_12345';

            const mockFetch = vi
                .fn()
                .mockRejectedValueOnce(new TypeError('Failed to fetch'));
            vi.stubGlobal('fetch', mockFetch);

            form.dispatchEvent(new Event('submit', { cancelable: true }));

            await vi.waitFor(() => {
                expect(errorEl.hidden).toBe(false);
            });

            expect(errorEl.textContent).toContain('Failed to fetch');

            // Проверка защиты от HTML-инъекции в сообщении сетевой ошибки
            const htmlPayload = '<img src=x onerror=alert(1)>';
            const mockHtmlErrorFetch = vi
                .fn()
                .mockRejectedValueOnce(new TypeError(htmlPayload));
            vi.stubGlobal('fetch', mockHtmlErrorFetch);

            form.dispatchEvent(new Event('submit', { cancelable: true }));

            await vi.waitFor(() => {
                expect(errorEl.textContent).toContain(htmlPayload);
            });

            expect(errorEl.querySelector('img')).toBeNull();
            expect(errorEl.textContent).toBe(htmlPayload);
        });

        it('не отправляет сетевой запрос при пустых полях email или пароля', () => {
            const { form, emailInput, passwordInput, errorEl } = mountLoginView('/login');

            const fetchMock = vi.fn();
            vi.stubGlobal('fetch', fetchMock);

            // 1. Пустые оба поля
            emailInput.value = '   ';
            passwordInput.value = '';
            form.dispatchEvent(new Event('submit', { cancelable: true }));

            expect(fetchMock).not.toHaveBeenCalled();
            expect(errorEl.hidden).toBe(false);
            expect(errorEl.textContent).toBe('Введите email и пароль.');

            // 2. Заполнен только email, пароль пуст
            emailInput.value = 'artur@example.com';
            passwordInput.value = '';
            form.dispatchEvent(new Event('submit', { cancelable: true }));

            expect(fetchMock).not.toHaveBeenCalled();
            expect(errorEl.hidden).toBe(false);
            expect(errorEl.textContent).toBe('Введите email и пароль.');
        });
    });

    describe('блокировка кнопки во время запроса и очистка при размонтировании', () => {
        it('блокирует кнопку отправки во время выполнения запроса, игнорирует повторный сабмит и разблокирует после ответа', async () => {
            const { form, emailInput, passwordInput, submitBtn } = mountLoginView('/login');

            emailInput.value = 'artur@example.com';
            passwordInput.value = 'ValidPassword_12345';

            const deferred = createDeferred();
            const fetchMock = vi.fn().mockReturnValue(deferred.promise);
            vi.stubGlobal('fetch', fetchMock);

            expect(submitBtn.disabled).toBe(false);

            // Первая отправка формы запускает запрос и переводит кнопку в состояние загрузки
            form.dispatchEvent(new Event('submit', { cancelable: true }));

            expect(submitBtn.disabled).toBe(true);
            expect(submitBtn.getAttribute('aria-busy')).toBe('true');
            expect(fetchMock).toHaveBeenCalledTimes(1);

            // Повторная отправка формы до завершения промиса игнорируется
            form.dispatchEvent(new Event('submit', { cancelable: true }));
            expect(fetchMock).toHaveBeenCalledTimes(1);

            // Завершаем запрос ошибкой 401 и проверяем разблокировку кнопки
            deferred.resolve(createJsonResponse(401, { detail: 'Invalid credentials' }));

            await vi.waitFor(() => {
                expect(submitBtn.disabled).toBe(false);
            });

            expect(submitBtn.getAttribute('aria-busy')).toBe('false');
        });

        it('принудительно очищает значение поля пароля при вызове unmount()', () => {
            const { passwordInput } = mountLoginView('/login');

            passwordInput.value = 'SensitivePassword_99999';
            expect(passwordInput.value).toBe('SensitivePassword_99999');

            activeView.unmount();
            activeView = null;

            expect(passwordInput.value).toBe('');
        });
    });
});
