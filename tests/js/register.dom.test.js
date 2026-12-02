// @vitest-environment happy-dom

/**
 * DOM-тесты клиентского представления экрана регистрации пользователя
 * (frontend/js/views/register.js).
 *
 * Проверяют рендеринг формы и ссылки на вход с санитизированным параметром next,
 * живой счетчик нормализованной длины пароля (NFKC), клиентскую проверку длин
 * полей и совпадения паролей без навязывания правил состава символов, адресную
 * маршрутизацию серверных ошибок HTTP 409 и HTTP 422 по полям (включая ошибки
 * уровня модели с loc: ['body']), успешную регистрацию с преобразованием
 * displayName в display_name, защиту от открытого перенаправления, блокировку
 * кнопки во время запроса и очистку обоих полей пароля при размонтировании.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderRegister } from '../../frontend/js/views/register.js';
import {
    clearSession,
    getAccessToken,
    isAuthenticated,
} from '../../frontend/js/services/session.js';
import {
    DISPLAY_NAME_MAX_LENGTH,
    DISPLAY_NAME_MIN_LENGTH,
    EMAIL_MAX_LENGTH,
    PASSWORD_MAX_LENGTH,
    PASSWORD_MIN_LENGTH,
} from '../../frontend/js/timeline/constants.js';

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

describe('Экран регистрации пользователя (frontend/js/views/register.js)', () => {
    /** @type {{ html: string, mount: () => (() => void), unmount: () => void } | null} */
    let activeView = null;

    /**
     * Монтирует представление экрана регистрации в изолированный DOM-контейнер
     * по указанному начальному URL и возвращает ссылки на все элементы формы.
     *
     * @param {string} [initialUrl='/register'] - Начальный относительный адрес в истории jsdom.
     * @returns {{
     *   form: HTMLFormElement,
     *   emailInput: HTMLInputElement,
     *   emailError: HTMLElement,
     *   displayNameInput: HTMLInputElement,
     *   displayNameError: HTMLElement,
     *   passwordInput: HTMLInputElement,
     *   passwordCounter: HTMLElement,
     *   passwordError: HTMLElement,
     *   passwordConfirmInput: HTMLInputElement,
     *   passwordConfirmError: HTMLElement,
     *   generalError: HTMLElement,
     *   submitBtn: HTMLButtonElement,
     *   loginLink: HTMLAnchorElement
     * }}
     */
    function mountRegisterView(initialUrl = '/register') {
        if (activeView) {
            activeView.unmount();
            activeView = null;
        }

        window.history.replaceState(null, '', initialUrl);
        activeView = renderRegister();
        document.body.innerHTML = `<div id="app-root">${activeView.html}</div>`;
        activeView.mount(document.getElementById('app-root'));

        const form = /** @type {HTMLFormElement} */ (document.getElementById('register-form'));
        const emailInput = /** @type {HTMLInputElement} */ (
            document.getElementById('register-email')
        );
        const emailError = /** @type {HTMLElement} */ (
            document.getElementById('register-email-error')
        );
        const displayNameInput = /** @type {HTMLInputElement} */ (
            document.getElementById('register-display-name')
        );
        const displayNameError = /** @type {HTMLElement} */ (
            document.getElementById('register-display-name-error')
        );
        const passwordInput = /** @type {HTMLInputElement} */ (
            document.getElementById('register-password')
        );
        const passwordCounter = /** @type {HTMLElement} */ (
            document.getElementById('register-password-counter')
        );
        const passwordError = /** @type {HTMLElement} */ (
            document.getElementById('register-password-error')
        );
        const passwordConfirmInput = /** @type {HTMLInputElement} */ (
            document.getElementById('register-password-confirm')
        );
        const passwordConfirmError = /** @type {HTMLElement} */ (
            document.getElementById('register-password-confirm-error')
        );
        const generalError = /** @type {HTMLElement} */ (
            document.getElementById('register-error')
        );
        const submitBtn = /** @type {HTMLButtonElement} */ (
            document.getElementById('register-submit')
        );
        const loginLink = /** @type {HTMLAnchorElement} */ (
            document.getElementById('register-login-link') ||
                document.querySelector('a[data-link]')
        );

        return {
            form,
            emailInput,
            emailError,
            displayNameInput,
            displayNameError,
            passwordInput,
            passwordCounter,
            passwordError,
            passwordConfirmInput,
            passwordConfirmError,
            generalError,
            submitBtn,
            loginLink,
        };
    }

    beforeEach(() => {
        clearSession();
        vi.restoreAllMocks();
        window.history.replaceState(null, '', '/register');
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

    describe('клиентские проверки длин полей, счетчика и совпадения паролей', () => {
        it('обновляет живой счетчик длины пароля и атрибут data-valid на границах длины', () => {
            const { passwordInput, passwordCounter } = mountRegisterView('/register');

            // Начальное состояние после монтирования
            expect(passwordCounter.textContent).toBe(`0 / ${PASSWORD_MIN_LENGTH}`);
            expect(passwordCounter.dataset.valid).toBe('false');

            // Длина на 1 символ меньше минимума (14 символов)
            passwordInput.value = 'a'.repeat(PASSWORD_MIN_LENGTH - 1);
            passwordInput.dispatchEvent(new Event('input'));
            expect(passwordCounter.textContent).toBe(
                `${PASSWORD_MIN_LENGTH - 1} / ${PASSWORD_MIN_LENGTH}`
            );
            expect(passwordCounter.dataset.valid).toBe('false');

            // Достижение минимально допустимой длины (15 символов)
            passwordInput.value = 'a'.repeat(PASSWORD_MIN_LENGTH);
            passwordInput.dispatchEvent(new Event('input'));
            expect(passwordCounter.textContent).toBe(
                `${PASSWORD_MIN_LENGTH} / ${PASSWORD_MIN_LENGTH}`
            );
            expect(passwordCounter.dataset.valid).toBe('true');

            // Подсчет нормализованной длины Unicode NFKC (лигатура \uFB00 -> 'ff', длина 2)
            passwordInput.value = '\uFB00' + 'a'.repeat(PASSWORD_MIN_LENGTH - 2);
            passwordInput.dispatchEvent(new Event('input'));
            expect(passwordCounter.textContent).toBe(
                `${PASSWORD_MIN_LENGTH} / ${PASSWORD_MIN_LENGTH}`
            );
            expect(passwordCounter.dataset.valid).toBe('true');

            // Превышение предельно допустимой длины пароля
            passwordInput.value = 'a'.repeat(PASSWORD_MAX_LENGTH + 1);
            passwordInput.dispatchEvent(new Event('input'));
            expect(passwordCounter.textContent).toBe(
                `${PASSWORD_MAX_LENGTH + 1} / ${PASSWORD_MIN_LENGTH}`
            );
            expect(passwordCounter.dataset.valid).toBe('false');
        });

        it('блокирует отправку при пароле короче минимальной или длиннее максимальной длины', () => {
            const {
                form,
                emailInput,
                displayNameInput,
                passwordInput,
                passwordConfirmInput,
                passwordError,
            } = mountRegisterView('/register');

            const fetchMock = vi.fn();
            vi.stubGlobal('fetch', fetchMock);

            emailInput.value = 'artur@example.com';
            displayNameInput.value = 'Артур';

            // 1. Пароль короче PASSWORD_MIN_LENGTH (14 символов)
            const tooShortPassword = 'a'.repeat(PASSWORD_MIN_LENGTH - 1);
            passwordInput.value = tooShortPassword;
            passwordConfirmInput.value = tooShortPassword;

            form.dispatchEvent(new Event('submit', { cancelable: true }));

            expect(fetchMock).not.toHaveBeenCalled();
            expect(passwordError.hidden).toBe(false);
            expect(passwordError.hasAttribute('hidden')).toBe(false);
            expect(passwordError.textContent).toBe(
                `Пароль должен содержать не менее ${PASSWORD_MIN_LENGTH} символов.`
            );

            // 2. Пароль длиннее PASSWORD_MAX_LENGTH
            const tooLongPassword = 'a'.repeat(PASSWORD_MAX_LENGTH + 1);
            passwordInput.value = tooLongPassword;
            passwordConfirmInput.value = tooLongPassword;

            form.dispatchEvent(new Event('submit', { cancelable: true }));

            expect(fetchMock).not.toHaveBeenCalled();
            expect(passwordError.hidden).toBe(false);
            expect(passwordError.textContent).toBe(
                `Пароль не должен превышать ${PASSWORD_MAX_LENGTH} символов.`
            );
        });

        it('не навязывает клиентских правил состава символов и отправляет пароль из 15 строчных букв', async () => {
            const {
                form,
                emailInput,
                displayNameInput,
                passwordInput,
                passwordConfirmInput,
            } = mountRegisterView('/register');

            const lettersOnlyPassword = 'a'.repeat(PASSWORD_MIN_LENGTH);
            emailInput.value = 'letters@example.com';
            displayNameInput.value = 'Историк';
            passwordInput.value = lettersOnlyPassword;
            passwordConfirmInput.value = lettersOnlyPassword;

            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(201, {
                    access_token: 'jwt-letters-only',
                    expires_in: 900,
                    user: {
                        id: 21,
                        email: 'letters@example.com',
                        display_name: 'Историк',
                        role: 'user',
                    },
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            form.dispatchEvent(new Event('submit', { cancelable: true }));

            await vi.waitFor(() => {
                expect(mockFetch).toHaveBeenCalledTimes(1);
            });

            expect(mockFetch).toHaveBeenCalledWith(
                '/api/v1/auth/register',
                expect.objectContaining({
                    method: 'POST',
                })
            );
            expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
                email: 'letters@example.com',
                password: lettersOnlyPassword,
                display_name: 'Историк',
            });
        });

        it('проверяет совпадение пароля и подтверждения перед отправкой формы', () => {
            const {
                form,
                emailInput,
                displayNameInput,
                passwordInput,
                passwordConfirmInput,
                passwordConfirmError,
            } = mountRegisterView('/register');

            const fetchMock = vi.fn();
            vi.stubGlobal('fetch', fetchMock);

            emailInput.value = 'artur@example.com';
            displayNameInput.value = 'Артур';
            passwordInput.value = 'valid_password_15';
            passwordConfirmInput.value = 'different_pass_15';

            form.dispatchEvent(new Event('submit', { cancelable: true }));

            expect(fetchMock).not.toHaveBeenCalled();
            expect(passwordConfirmError.hidden).toBe(false);
            expect(passwordConfirmError.hasAttribute('hidden')).toBe(false);
            expect(passwordConfirmError.textContent).toBe('Пароли не совпадают.');
        });

        it('проверяет границы длины email и display_name без отправки сетевого запроса', () => {
            const {
                form,
                emailInput,
                emailError,
                displayNameInput,
                displayNameError,
                passwordInput,
                passwordConfirmInput,
            } = mountRegisterView('/register');

            const fetchMock = vi.fn();
            vi.stubGlobal('fetch', fetchMock);

            const validPassword = 'valid_password_15';
            passwordInput.value = validPassword;
            passwordConfirmInput.value = validPassword;

            // 1. Пустой email
            emailInput.value = '   ';
            displayNameInput.value = 'Артур';
            form.dispatchEvent(new Event('submit', { cancelable: true }));

            expect(fetchMock).not.toHaveBeenCalled();
            expect(emailError.hidden).toBe(false);
            expect(emailError.textContent).toBe('Введите адрес электронной почты.');

            // 2. Превышение EMAIL_MAX_LENGTH
            emailInput.value = 'a'.repeat(EMAIL_MAX_LENGTH) + '@example.com';
            form.dispatchEvent(new Event('submit', { cancelable: true }));

            expect(fetchMock).not.toHaveBeenCalled();
            expect(emailError.hidden).toBe(false);
            expect(emailError.textContent).toBe(
                `Адрес электронной почты не должен превышать ${EMAIL_MAX_LENGTH} символов.`
            );

            // 3. Слишком короткое отображаемое имя (< DISPLAY_NAME_MIN_LENGTH)
            emailInput.value = 'artur@example.com';
            displayNameInput.value = '  А  ';
            form.dispatchEvent(new Event('submit', { cancelable: true }));

            expect(fetchMock).not.toHaveBeenCalled();
            expect(displayNameError.hidden).toBe(false);
            expect(displayNameError.textContent).toBe(
                `Отображаемое имя должно содержать от ${DISPLAY_NAME_MIN_LENGTH} до ${DISPLAY_NAME_MAX_LENGTH} символов.`
            );

            // 4. Превышение DISPLAY_NAME_MAX_LENGTH
            displayNameInput.value = 'Б'.repeat(DISPLAY_NAME_MAX_LENGTH + 1);
            form.dispatchEvent(new Event('submit', { cancelable: true }));

            expect(fetchMock).not.toHaveBeenCalled();
            expect(displayNameError.hidden).toBe(false);
            expect(displayNameError.textContent).toBe(
                `Отображаемое имя должно содержать от ${DISPLAY_NAME_MIN_LENGTH} до ${DISPLAY_NAME_MAX_LENGTH} символов.`
            );
        });
    });

    describe('разбор серверных ошибок 409 и 422 по полям', () => {
        it('отображает ошибку конфликта HTTP 409 в контейнере поля email', async () => {
            const {
                form,
                emailInput,
                emailError,
                displayNameInput,
                passwordInput,
                passwordConfirmInput,
                generalError,
            } = mountRegisterView('/register');

            emailInput.value = 'existing@example.com';
            displayNameInput.value = 'Артур';
            passwordInput.value = 'valid_password_15';
            passwordConfirmInput.value = 'valid_password_15';

            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(409, {
                    detail: 'Пользователь с таким email уже зарегистрирован.',
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            form.dispatchEvent(new Event('submit', { cancelable: true }));

            await vi.waitFor(() => {
                expect(emailError.hidden).toBe(false);
            });

            expect(emailError.hasAttribute('hidden')).toBe(false);
            expect(emailError.textContent).toBe(
                'Пользователь с таким email уже зарегистрирован.'
            );
            expect(generalError.hidden).toBe(true);
            expect(isAuthenticated()).toBe(false);
        });

        it('маршрутизирует ошибки полей HTTP 422 в соответствующие контейнеры по loc', async () => {
            const {
                form,
                emailInput,
                emailError,
                displayNameInput,
                displayNameError,
                passwordInput,
                passwordConfirmInput,
                passwordError,
                generalError,
            } = mountRegisterView('/register');

            emailInput.value = 'artur@example.com';
            displayNameInput.value = 'Артур';
            passwordInput.value = 'valid_password_15';
            passwordConfirmInput.value = 'valid_password_15';

            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(422, {
                    detail: [
                        { loc: ['body', 'email'], msg: 'Некорректный адрес электронной почты.' },
                        { loc: ['body', 'display_name'], msg: 'Имя содержит запрещённые символы.' },
                        { loc: ['body', 'password'], msg: 'Пароль слишком короткий.' },
                    ],
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            form.dispatchEvent(new Event('submit', { cancelable: true }));

            await vi.waitFor(() => {
                expect(emailError.hidden).toBe(false);
            });

            expect(emailError.textContent).toBe('Некорректный адрес электронной почты.');
            expect(displayNameError.hidden).toBe(false);
            expect(displayNameError.textContent).toBe('Имя содержит запрещённые символы.');
            expect(passwordError.hidden).toBe(false);
            expect(passwordError.textContent).toBe('Пароль слишком короткий.');
            expect(generalError.hidden).toBe(true);
        });

        it('направляет ошибку уровня модели в HTTP 422 (loc: [body]) в поле пароля без префикса Value error', async () => {
            const {
                form,
                emailInput,
                displayNameInput,
                passwordInput,
                passwordConfirmInput,
                passwordError,
                generalError,
            } = mountRegisterView('/register');

            emailInput.value = 'artur@example.com';
            displayNameInput.value = 'Артур';
            passwordInput.value = 'password_leaked_15';
            passwordConfirmInput.value = 'password_leaked_15';

            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(422, {
                    detail: [
                        {
                            loc: ['body'],
                            msg: 'Value error, Пароль найден в базах утечек.',
                        },
                    ],
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            form.dispatchEvent(new Event('submit', { cancelable: true }));

            await vi.waitFor(() => {
                expect(passwordError.hidden).toBe(false);
            });

            expect(passwordError.hasAttribute('hidden')).toBe(false);
            expect(passwordError.textContent).toBe('Пароль найден в базах утечек.');
            expect(generalError.hidden).toBe(true);
        });

        it('выводит ошибку HTTP 422 с неизвестным путем loc в общий контейнер #register-error', async () => {
            const {
                form,
                emailInput,
                displayNameInput,
                passwordInput,
                passwordConfirmInput,
                generalError,
            } = mountRegisterView('/register');

            emailInput.value = 'artur@example.com';
            displayNameInput.value = 'Артур';
            passwordInput.value = 'valid_password_15';
            passwordConfirmInput.value = 'valid_password_15';

            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(422, {
                    detail: [
                        {
                            loc: ['body', 'unknown_field'],
                            msg: 'Неизвестная ошибка поля.',
                        },
                    ],
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            form.dispatchEvent(new Event('submit', { cancelable: true }));

            await vi.waitFor(() => {
                expect(generalError.hidden).toBe(false);
            });

            expect(generalError.hasAttribute('hidden')).toBe(false);
            expect(generalError.textContent).toBe('Неизвестная ошибка поля.');
        });
    });

    describe('успешная регистрация, блокировка кнопки и переход на next', () => {
        it('регистрирует пользователя, сохраняет сессию и переводит на безопасный внутренний путь next', async () => {
            const {
                form,
                emailInput,
                displayNameInput,
                passwordInput,
                passwordConfirmInput,
                loginLink,
            } = mountRegisterView('/register?next=%2Fevents%2Fnew');

            expect(loginLink.hasAttribute('data-link')).toBe(true);
            expect(loginLink.getAttribute('href')).toBe('/login?next=%2Fevents%2Fnew');

            emailInput.value = 'artur@example.com';
            displayNameInput.value = 'Артур';
            passwordInput.value = 'StrongPassword_12345';
            passwordConfirmInput.value = 'StrongPassword_12345';

            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(201, {
                    access_token: 'jwt-reg-ok',
                    expires_in: 900,
                    user: {
                        id: 15,
                        email: 'artur@example.com',
                        display_name: 'Артур',
                        role: 'user',
                    },
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            const replaceStateSpy = vi.spyOn(window.history, 'replaceState');

            form.dispatchEvent(new Event('submit', { cancelable: true }));

            await vi.waitFor(() => {
                expect(isAuthenticated()).toBe(true);
            });

            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(mockFetch).toHaveBeenCalledWith(
                '/api/v1/auth/register',
                expect.objectContaining({
                    method: 'POST',
                    credentials: 'same-origin',
                })
            );
            expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
                email: 'artur@example.com',
                password: 'StrongPassword_12345',
                display_name: 'Артур',
            });

            expect(getAccessToken()).toBe('jwt-reg-ok');
            expect(replaceStateSpy).toHaveBeenCalledWith(null, '', '/events/new');
            expect(window.location.pathname).toBe('/events/new');
            expect(window.location.search).toBe('');
        });

        it.each([
            '/register?next=//evil.example/phish',
            '/register?next=https://evil.example',
        ])(
            'сбрасывает внешний небезопасный параметр next на / после успешной регистрации для %s',
            async (maliciousRegisterUrl) => {
                const {
                    form,
                    emailInput,
                    displayNameInput,
                    passwordInput,
                    passwordConfirmInput,
                    loginLink,
                } = mountRegisterView(maliciousRegisterUrl);

                expect(loginLink.getAttribute('href')).toBe('/login');

                emailInput.value = 'artur@example.com';
                displayNameInput.value = 'Артур';
                passwordInput.value = 'StrongPassword_12345';
                passwordConfirmInput.value = 'StrongPassword_12345';

                const mockFetch = vi.fn().mockResolvedValueOnce(
                    createJsonResponse(201, {
                        access_token: 'jwt-safe-reg',
                        expires_in: 900,
                        user: {
                            id: 16,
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

        it('блокирует кнопку отправки во время запроса и очищает оба поля пароля при unmount()', async () => {
            const {
                form,
                emailInput,
                displayNameInput,
                passwordInput,
                passwordConfirmInput,
                submitBtn,
            } = mountRegisterView('/register');

            emailInput.value = 'artur@example.com';
            displayNameInput.value = 'Артур';
            passwordInput.value = 'SensitivePassword_12345';
            passwordConfirmInput.value = 'SensitivePassword_12345';

            const deferred = createDeferred();
            const fetchMock = vi.fn().mockReturnValue(deferred.promise);
            vi.stubGlobal('fetch', fetchMock);

            expect(submitBtn.disabled).toBe(false);

            form.dispatchEvent(new Event('submit', { cancelable: true }));

            expect(submitBtn.disabled).toBe(true);
            expect(submitBtn.getAttribute('aria-busy')).toBe('true');
            expect(fetchMock).toHaveBeenCalledTimes(1);

            // Повторная отправка формы до завершения сетевого запроса игнорируется
            form.dispatchEvent(new Event('submit', { cancelable: true }));
            expect(fetchMock).toHaveBeenCalledTimes(1);

            deferred.resolve(
                createJsonResponse(409, {
                    detail: 'Пользователь с таким email уже зарегистрирован.',
                })
            );

            await vi.waitFor(() => {
                expect(submitBtn.disabled).toBe(false);
            });

            expect(submitBtn.getAttribute('aria-busy')).toBe('false');

            // При размонтировании экрана значения обоих полей пароля принудительно очищаются
            activeView.unmount();
            activeView = null;

            expect(passwordInput.value).toBe('');
            expect(passwordConfirmInput.value).toBe('');
        });
    });
});
