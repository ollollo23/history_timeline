/**
 * Модульные тесты клиентского сетевого сервиса api.js.
 * Проверяет формирование URL-маршрутов, разбор постраничных ответов дочерних событий,
 * сценарии прерывания запросов внешними сигналами и таймаутами, разбор ошибок REST API
 * через класс ApiError, управление заголовками Authorization и Content-Type,
 * перехват HTTP 401 с однопоточной и межвкладочной дедупликацией обновления токена,
 * запасной путь без navigator.locks и все новые эндпоинты аутентификации и заявок.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    clearSession,
    getAccessToken,
    isAuthenticated,
    setSession,
} from '../../frontend/js/services/session.js';
import { SUBMISSIONS_PAGE_SIZE } from '../../frontend/js/timeline/constants.js';
import {
    API_REQUEST_TIMEOUT_MS,
    ApiError,
    createEvent,
    createRequestSignal,
    createSubmission,
    deleteEvent,
    fetchCurrentUser,
    fetchEventById,
    fetchEventChildren,
    fetchEvents,
    fetchEventsInRange,
    fetchMySubmissions,
    fetchSubmission,
    loginUser,
    logoutUser,
    proposeEventEdit,
    refreshAccessToken,
    registerUser,
    withdrawSubmission,
} from '../../frontend/js/services/api.js';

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
 * Создает мок пустого успешного ответа (например, 204 No Content),
 * который выбрасывает исключение при попытке вызвать response.json().
 *
 * @param {number} [status=204] - Числовой HTTP-статус пустого ответа.
 * @returns {{ ok: boolean, status: number, json: () => Promise<never> }}
 */
function createEmptyResponse(status = 204) {
    return {
        ok: true,
        status,
        json: async () => {
            throw new Error('Пустой ответ не должен парсить JSON');
        },
    };
}

/**
 * Возвращает значение HTTP-заголовка без учета регистра его имени.
 *
 * @param {Record<string, string> | Headers | undefined} headers - Объект заголовков запроса.
 * @param {string} targetName - Имя искомого заголовка.
 * @returns {string | undefined}
 */
function getHeaderCaseInsensitive(headers, targetName) {
    if (!headers || typeof headers !== 'object') {
        return undefined;
    }

    const lowerTarget = targetName.toLowerCase();
    if (typeof headers.get === 'function') {
        const value = headers.get(targetName);
        return value === null ? undefined : value;
    }

    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === lowerTarget) {
            return value;
        }
    }

    return undefined;
}

describe('Клиентский сетевой сервис (api.js)', () => {
    beforeEach(() => {
        clearSession();
    });

    // Очистка состояния сессии, таймеров и всех глобальных подмен после каждого сценария
    afterEach(() => {
        clearSession();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('экспортирует стандартное значение таймаута запросов 15 секунд', () => {
        expect(API_REQUEST_TIMEOUT_MS).toBe(15000);
    });

    it('корректно формирует URL и query-параметры при выборке дочерних событий', async () => {
        const mockFetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ items: [], total: 0, skip: 10, limit: 25 }),
        });
        vi.stubGlobal('fetch', mockFetch);

        await fetchEventChildren(42, 10, 25);

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockFetch).toHaveBeenCalledWith(
            '/api/v1/events/42/children?skip=10&limit=25',
            expect.objectContaining({
                signal: expect.any(AbortSignal),
            })
        );
    });

    it('возвращает структурированный объект страницы дочерних событий', async () => {
        const mockPage = {
            items: [
                { id: 101, title: 'Потомок 1' },
                { id: 102, title: 'Потомок 2' },
            ],
            total: 2,
            skip: 0,
            limit: 100,
        };

        const mockFetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => mockPage,
        });
        vi.stubGlobal('fetch', mockFetch);

        const result = await fetchEventChildren(1);

        expect(result).toEqual(mockPage);
        expect(result.items).toHaveLength(2);
        expect(result.total).toBe(2);
        expect(result.skip).toBe(0);
        expect(result.limit).toBe(100);
    });

    it('корректно обрабатывает отмену запроса внешним сигналом (AbortError)', async () => {
        const controller = new AbortController();
        controller.abort();

        const mockFetch = vi.fn().mockImplementation((_url, options) => {
            if (options?.signal?.aborted) {
                return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
            }
            return new Promise((_resolve, reject) => {
                options?.signal?.addEventListener('abort', () => {
                    reject(new DOMException('The operation was aborted.', 'AbortError'));
                });
            });
        });
        vi.stubGlobal('fetch', mockFetch);

        let caughtError = null;
        try {
            await fetchEventChildren(1, 0, 100, controller.signal);
        } catch (err) {
            caughtError = err;
        }

        expect(caughtError).toBeInstanceOf(ApiError);
        expect(caughtError.status).toBeNull();
        expect(caughtError.cause).toBeInstanceOf(DOMException);
        expect(caughtError.cause.name).toBe('AbortError');
    });

    it('прерывает запрос по таймауту с ошибкой TimeoutError', async () => {
        const shortTimeoutSignal = createRequestSignal(null, 15);
        expect(shortTimeoutSignal).toBeInstanceOf(AbortSignal);

        const mockFetch = vi.fn().mockImplementation((_url, options) => {
            return new Promise((_resolve, reject) => {
                if (options?.signal?.aborted) {
                    reject(options.signal.reason);
                    return;
                }
                options?.signal?.addEventListener('abort', () => {
                    reject(options.signal.reason);
                });
            });
        });
        vi.stubGlobal('fetch', mockFetch);

        let caughtError = null;
        try {
            await fetchEventById(99, shortTimeoutSignal);
        } catch (err) {
            caughtError = err;
        }

        expect(caughtError).toBeInstanceOf(ApiError);
        expect(caughtError.status).toBeNull();
        expect(
            caughtError.cause?.name === 'TimeoutError' ||
                String(caughtError.cause).includes('TimeoutError')
        ).toBe(true);
    });

    it('оборачивает сетевой сбой в ApiError со статусом null и сохранением cause', async () => {
        const networkError = new TypeError('Failed to fetch');
        const mockFetch = vi.fn().mockRejectedValue(networkError);
        vi.stubGlobal('fetch', mockFetch);

        let caughtError = null;
        try {
            await fetchEventById(1);
        } catch (err) {
            caughtError = err;
        }

        expect(caughtError).toBeInstanceOf(ApiError);
        expect(caughtError.name).toBe('ApiError');
        expect(caughtError.status).toBeNull();
        expect(caughtError.cause).toBeInstanceOf(TypeError);
        expect(caughtError.cause.message).toBe('Failed to fetch');
    });

    describe('передача фильтра стран в fetchEventsInRange', () => {
        it('формирует повторяющиеся параметры countries=RU&countries=XA при передаче массива [RU, XA]', async () => {
            const mockFetch = vi
                .fn()
                .mockResolvedValue(
                    createJsonResponse(200, { items: [], total: 0, is_truncated: false })
                );
            vi.stubGlobal('fetch', mockFetch);

            await fetchEventsInRange(0, 1000, [], null, 0, 500, null, ['RU', 'XA']);

            expect(mockFetch).toHaveBeenCalledTimes(1);
            const url = mockFetch.mock.calls[0][0];
            expect(url).toContain('countries=RU&countries=XA');
            expect(new URL(url, 'http://localhost').searchParams.getAll('countries')).toEqual([
                'RU',
                'XA',
            ]);
        });

        it('полностью исключает ключ countries из URL при передаче пустого массива []', async () => {
            const mockFetch = vi
                .fn()
                .mockResolvedValue(
                    createJsonResponse(200, { items: [], total: 0, is_truncated: false })
                );
            vi.stubGlobal('fetch', mockFetch);

            await fetchEventsInRange(0, 1000, [], null, 0, 500, null, []);

            expect(mockFetch).toHaveBeenCalledTimes(1);
            const url = mockFetch.mock.calls[0][0];
            expect(new URL(url, 'http://localhost').searchParams.has('countries')).toBe(false);
            expect(url).not.toContain('countries=');
        });

        it('полностью исключает ключ countries при вызове без указания стран', async () => {
            const mockFetch = vi
                .fn()
                .mockResolvedValue(
                    createJsonResponse(200, { items: [], total: 0, is_truncated: false })
                );
            vi.stubGlobal('fetch', mockFetch);

            await fetchEventsInRange(0, 1000);

            expect(mockFetch).toHaveBeenCalledTimes(1);
            const url = mockFetch.mock.calls[0][0];
            expect(new URL(url, 'http://localhost').searchParams.has('countries')).toBe(false);
        });
    });

    describe('обработка и разбор ошибок API через parseApiError', () => {
        it('извлекает строковое сообщение detail при ошибке HTTP 404', async () => {
            const mockFetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 404,
                json: async () => ({ detail: 'Историческое событие не найдено' }),
            });
            vi.stubGlobal('fetch', mockFetch);

            let caughtError = null;
            try {
                await fetchEventById(999);
            } catch (err) {
                caughtError = err;
            }

            expect(caughtError).toBeInstanceOf(ApiError);
            expect(caughtError.name).toBe('ApiError');
            expect(caughtError.status).toBe(404);
            expect(caughtError.detail).toBe('Историческое событие не найдено');
            expect(caughtError.message).toBe('Историческое событие не найдено');
        });

        it('собирает массив сообщений валидации Pydantic при ошибке HTTP 422', async () => {
            const mockFetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 422,
                json: async () => ({
                    detail: [
                        { msg: 'Field required', loc: ['body', 'title'] },
                        { msg: 'Input should be greater than 0', loc: ['query', 'limit'] },
                    ],
                }),
            });
            vi.stubGlobal('fetch', mockFetch);

            let caughtError = null;
            try {
                await fetchEventsInRange(0, 1000);
            } catch (err) {
                caughtError = err;
            }

            expect(caughtError).toBeInstanceOf(ApiError);
            expect(caughtError.name).toBe('ApiError');
            expect(caughtError.status).toBe(422);
            expect(Array.isArray(caughtError.detail)).toBe(true);
            expect(caughtError.detail).toHaveLength(2);
            expect(caughtError.message).toBe('Field required, Input should be greater than 0');
        });

        it('возвращает fallbackMessage по умолчанию при невалидном ответе JSON и статусе 500', async () => {
            const mockFetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 500,
                json: async () => {
                    throw new Error('Internal Server Error HTML');
                },
            });
            vi.stubGlobal('fetch', mockFetch);

            let caughtError = null;
            try {
                await fetchEventById(999);
            } catch (err) {
                caughtError = err;
            }

            expect(caughtError).toBeInstanceOf(ApiError);
            expect(caughtError.name).toBe('ApiError');
            expect(caughtError.status).toBe(500);
            expect(caughtError.detail).toBeNull();
            expect(caughtError.message).toBe('Событие с id=999 не найдено');
        });
    });

    describe('управление заголовками Authorization и Content-Type', () => {
        it('полностью исключает заголовок Authorization для гостя на публичных и защищенных маршрутах', async () => {
            clearSession();

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(200, []))
                .mockResolvedValueOnce(
                    createJsonResponse(200, { id: 1, email: 'guest@example.com', role: 'user' })
                );
            vi.stubGlobal('fetch', mockFetch);

            await fetchEvents();
            await fetchCurrentUser();

            expect(mockFetch).toHaveBeenCalledTimes(2);

            const publicOptions = mockFetch.mock.calls[0][1];
            const protectedOptions = mockFetch.mock.calls[1][1];

            expect(getHeaderCaseInsensitive(publicOptions?.headers, 'authorization')).toBeUndefined();
            expect(
                getHeaderCaseInsensitive(protectedOptions?.headers, 'authorization')
            ).toBeUndefined();
        });

        it('устанавливает Authorization, credentials и Content-Type в зависимости от режима auth и наличия тела', async () => {
            setSession({
                accessToken: 'jwt-token-abc',
                expiresIn: 900,
                user: { id: 1, role: 'user' },
            });

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(
                    createJsonResponse(200, { id: 1, email: 'u@example.com', role: 'user' })
                )
                .mockResolvedValueOnce(createJsonResponse(201, { id: 10, status: 'pending' }))
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        access_token: 'login-token',
                        expires_in: 900,
                        user: { id: 1, role: 'user' },
                    })
                );
            vi.stubGlobal('fetch', mockFetch);

            // а) Защищенный GET-запрос без тела: есть Authorization и credentials, нет Content-Type
            await fetchCurrentUser();
            const meOptions = mockFetch.mock.calls[0][1];
            expect(meOptions.credentials).toBe('same-origin');
            expect(getHeaderCaseInsensitive(meOptions.headers, 'authorization')).toBe(
                'Bearer jwt-token-abc'
            );
            expect(getHeaderCaseInsensitive(meOptions.headers, 'content-type')).toBeUndefined();

            // б) Защищенный POST-запрос с JSON-телом: есть Authorization и Content-Type
            await createSubmission({ title: 'Событие' });
            const submissionOptions = mockFetch.mock.calls[1][1];
            expect(getHeaderCaseInsensitive(submissionOptions.headers, 'authorization')).toBe(
                'Bearer jwt-token-abc'
            );
            expect(getHeaderCaseInsensitive(submissionOptions.headers, 'content-type')).toBe(
                'application/json'
            );

            // в) Запрос с auth: 'none' (loginUser) не отправляет Authorization даже при активной сессии
            await loginUser({ email: 'a@b.ru', password: 'x' });
            const loginOptions = mockFetch.mock.calls[2][1];
            expect(getHeaderCaseInsensitive(loginOptions.headers, 'authorization')).toBeUndefined();
        });
    });

    describe('перехват 401 и обновление access-токена', () => {
        it('обновляет истекший токен при одиночном 401 и повторяет защищенный запрос с новым токеном', async () => {
            setSession({
                accessToken: 'old-token',
                expiresIn: 900,
                user: { id: 1, role: 'user' },
            });

            const expectedProfile = {
                id: 1,
                email: 'user@example.com',
                display_name: 'Пользователь',
                role: 'user',
            };

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(401, { detail: 'Token expired' }))
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        access_token: 'new-token',
                        expires_in: 900,
                        user: expectedProfile,
                    })
                )
                .mockResolvedValueOnce(createJsonResponse(200, expectedProfile));
            vi.stubGlobal('fetch', mockFetch);

            const profile = await fetchCurrentUser();

            expect(profile).toEqual(expectedProfile);
            expect(mockFetch).toHaveBeenCalledTimes(3);
            expect(getAccessToken()).toBe('new-token');

            // 1. Первичная попытка со старым токеном
            expect(mockFetch.mock.calls[0][0]).toBe('/api/v1/auth/me');
            expect(
                getHeaderCaseInsensitive(mockFetch.mock.calls[0][1].headers, 'authorization')
            ).toBe('Bearer old-token');

            // 2. Однократный вызов /api/v1/auth/refresh с credentials: 'same-origin'
            expect(mockFetch.mock.calls[1][0]).toBe('/api/v1/auth/refresh');
            expect(mockFetch.mock.calls[1][1].method).toBe('POST');
            expect(mockFetch.mock.calls[1][1].credentials).toBe('same-origin');

            // 3. Повторный вызов /api/v1/auth/me с обновленным токеном
            expect(mockFetch.mock.calls[2][0]).toBe('/api/v1/auth/me');
            expect(
                getHeaderCaseInsensitive(mockFetch.mock.calls[2][1].headers, 'authorization')
            ).toBe('Bearer new-token');
        });

        it('не уходит в бесконечный цикл при повторном 401 после успешного обновления и очищает сессию', async () => {
            setSession({
                accessToken: 'old-token',
                expiresIn: 900,
                user: { id: 1, role: 'user' },
            });

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(401, { detail: 'Token expired' }))
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        access_token: 'refreshed-but-rejected',
                        expires_in: 900,
                        user: { id: 1, role: 'user' },
                    })
                )
                .mockResolvedValueOnce(createJsonResponse(401, { detail: 'Account disabled' }));
            vi.stubGlobal('fetch', mockFetch);

            let caughtError = null;
            try {
                await fetchCurrentUser();
            } catch (err) {
                caughtError = err;
            }

            expect(caughtError).toBeInstanceOf(ApiError);
            expect(caughtError.status).toBe(401);
            expect(mockFetch).toHaveBeenCalledTimes(3);
            expect(isAuthenticated()).toBe(false);
            expect(getAccessToken()).toBeNull();
        });

        it('не запускает refreshAccessToken при ответе 401 на маршруте с auth: none (loginUser)', async () => {
            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(401, { detail: 'Invalid credentials' }));
            vi.stubGlobal('fetch', mockFetch);

            let caughtError = null;
            try {
                await loginUser({ email: 'user@example.com', password: 'wrong-password' });
            } catch (err) {
                caughtError = err;
            }

            expect(caughtError).toBeInstanceOf(ApiError);
            expect(caughtError.status).toBe(401);
            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(mockFetch.mock.calls[0][0]).toBe('/api/v1/auth/login');
        });

        it('дедуплицирует пять одновременных ответов 401 в один запрос /api/v1/auth/refresh', async () => {
            setSession({
                accessToken: 'expired-jwt',
                expiresIn: 900,
                user: { id: 1, role: 'user' },
            });

            let refreshCallsCount = 0;

            const mockFetch = vi.fn().mockImplementation(async (url, options) => {
                if (url === '/api/v1/auth/refresh') {
                    refreshCallsCount += 1;
                    expect(options?.method).toBe('POST');
                    expect(options?.credentials).toBe('same-origin');
                    return createJsonResponse(200, {
                        access_token: 'fresh-jwt-5',
                        expires_in: 900,
                        user: { id: 1, role: 'user' },
                    });
                }

                const authHeader = getHeaderCaseInsensitive(options?.headers, 'authorization');
                if (authHeader === 'Bearer expired-jwt') {
                    return createJsonResponse(401, { detail: 'Expired token' });
                }
                if (authHeader === 'Bearer fresh-jwt-5') {
                    return createJsonResponse(200, { success: true, url });
                }

                throw new Error(`Неожиданный заголовок Authorization: ${String(authHeader)}`);
            });
            vi.stubGlobal('fetch', mockFetch);

            const results = await Promise.all([
                fetchCurrentUser(),
                fetchMySubmissions(),
                fetchSubmission(10),
                createSubmission({ title: 'Тест' }),
                proposeEventEdit(20, {
                    title: 'Правка',
                    base_updated_at: '2026-11-26T00:00:00Z',
                }),
            ]);

            expect(results).toHaveLength(5);
            expect(refreshCallsCount).toBe(1);
            expect(mockFetch).toHaveBeenCalledTimes(11);
            expect(getAccessToken()).toBe('fresh-jwt-5');
        });

        it('очищает сессию и выбрасывает ApiError 401 при отказе 403 от /api/v1/auth/refresh', async () => {
            setSession({
                accessToken: 'expired-jwt',
                expiresIn: 900,
                user: { id: 1, role: 'user' },
            });

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(401, { detail: 'Expired token' }))
                .mockResolvedValueOnce(createJsonResponse(403, { detail: 'Refresh token revoked' }));
            vi.stubGlobal('fetch', mockFetch);

            let caughtError = null;
            try {
                await fetchCurrentUser();
            } catch (err) {
                caughtError = err;
            }

            expect(caughtError).toBeInstanceOf(ApiError);
            expect(caughtError.status).toBe(401);
            expect(isAuthenticated()).toBe(false);
            expect(getAccessToken()).toBeNull();
        });

        it('выдерживает паузу 300 мс при первом 401 на /auth/refresh и успешно восстанавливает сессию при повторном 200', async () => {
            vi.useFakeTimers();

            try {
                const mockFetch = vi
                    .fn()
                    .mockResolvedValueOnce(
                        createJsonResponse(401, { detail: 'Parallel rotation grace window' })
                    )
                    .mockResolvedValueOnce(
                        createJsonResponse(200, {
                            access_token: 'rotated-after-grace-window',
                            expires_in: 900,
                            user: { id: 1, role: 'user' },
                        })
                    );
                vi.stubGlobal('fetch', mockFetch);

                const refreshPromise = refreshAccessToken();

                // До истечения 300 мс выполнен только первый запрос на обновление
                await vi.advanceTimersByTimeAsync(299);
                expect(mockFetch).toHaveBeenCalledTimes(1);

                // На отметке 300 мс выполняется повторный запрос, который возвращает новый токен
                await vi.advanceTimersByTimeAsync(1);
                const refreshed = await refreshPromise;

                expect(refreshed).toBe(true);
                expect(mockFetch).toHaveBeenCalledTimes(2);
                expect(getAccessToken()).toBe('rotated-after-grace-window');
                expect(isAuthenticated()).toBe(true);
            } finally {
                vi.useRealTimers();
            }
        });

        it('очищает сессию и выбрасывает ApiError 401, если оба запроса /auth/refresh с интервалом 300 мс вернули 401', async () => {
            vi.useFakeTimers();

            try {
                setSession({
                    accessToken: 'stale-token',
                    expiresIn: 900,
                    user: { id: 1, role: 'user' },
                });

                const mockFetch = vi
                    .fn()
                    .mockResolvedValueOnce(createJsonResponse(401, { detail: 'Token expired' }))
                    .mockResolvedValueOnce(createJsonResponse(401, { detail: 'Refresh invalid 1' }))
                    .mockResolvedValueOnce(createJsonResponse(401, { detail: 'Refresh invalid 2' }));
                vi.stubGlobal('fetch', mockFetch);

                const requestPromise = fetchCurrentUser().catch((err) => err);

                await vi.advanceTimersByTimeAsync(300);
                const caughtError = await requestPromise;

                expect(caughtError).toBeInstanceOf(ApiError);
                expect(caughtError.status).toBe(401);
                expect(mockFetch).toHaveBeenCalledTimes(3);
                expect(isAuthenticated()).toBe(false);
                expect(getAccessToken()).toBeNull();
            } finally {
                vi.useRealTimers();
            }
        });
    });

    describe('Web Locks, запасной путь и новые эндпоинты API', () => {
        it('использует блокировку history-timeline-auth-refresh при наличии navigator.locks.request', async () => {
            const lockRequestSpy = vi.fn(async (_lockName, callback) => await callback());
            vi.stubGlobal('navigator', {
                locks: {
                    request: lockRequestSpy,
                },
            });

            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(200, {
                    access_token: 'locked-refresh-token',
                    expires_in: 900,
                    user: { id: 1, role: 'user' },
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            const refreshed = await refreshAccessToken();

            expect(refreshed).toBe(true);
            expect(lockRequestSpy).toHaveBeenCalledTimes(1);
            expect(lockRequestSpy).toHaveBeenCalledWith(
                'history-timeline-auth-refresh',
                expect.any(Function)
            );
            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(getAccessToken()).toBe('locked-refresh-token');
        });

        it('корректно работает без navigator.locks (пустой объект и undefined) при конкурентных вызовах', async () => {
            const navigatorVariants = [{}, undefined];

            for (const navigatorStub of navigatorVariants) {
                clearSession();
                vi.stubGlobal('navigator', navigatorStub);

                const mockFetch = vi.fn().mockResolvedValueOnce(
                    createJsonResponse(200, {
                        access_token: 'fallback-refresh-token',
                        expires_in: 900,
                        user: { id: 1, role: 'user' },
                    })
                );
                vi.stubGlobal('fetch', mockFetch);

                const [firstResult, secondResult] = await Promise.all([
                    refreshAccessToken(),
                    refreshAccessToken(),
                ]);

                expect(firstResult).toBe(true);
                expect(secondResult).toBe(true);
                expect(mockFetch).toHaveBeenCalledTimes(1);
                expect(mockFetch).toHaveBeenCalledWith(
                    '/api/v1/auth/refresh',
                    expect.objectContaining({
                        method: 'POST',
                        credentials: 'same-origin',
                    })
                );
                expect(getAccessToken()).toBe('fallback-refresh-token');
            }
        });

        it('проверяет точные пути, HTTP-методы, тела и параметры всех новых и обновленных функций', async () => {
            setSession({
                accessToken: 'active-session-jwt',
                expiresIn: 900,
                user: { id: 1, role: 'admin' },
            });

            const mockFetch = vi
                .fn()
                // 1. registerUser
                .mockResolvedValueOnce(
                    createJsonResponse(201, {
                        access_token: 'reg-jwt',
                        expires_in: 900,
                        user: { id: 2, email: 'u@example.com', display_name: 'Артур', role: 'user' },
                    })
                )
                // 2. loginUser
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        access_token: 'login-jwt',
                        expires_in: 900,
                        user: { id: 2, email: 'u@example.com', role: 'user' },
                    })
                )
                // 3. logoutUser (204 No Content)
                .mockResolvedValueOnce(createEmptyResponse(204))
                // 4. fetchCurrentUser
                .mockResolvedValueOnce(
                    createJsonResponse(200, { id: 1, email: 'admin@example.com', role: 'admin' })
                )
                // 5. createSubmission
                .mockResolvedValueOnce(createJsonResponse(201, { id: 101, status: 'pending' }))
                // 6. proposeEventEdit
                .mockResolvedValueOnce(createJsonResponse(201, { id: 102, status: 'pending' }))
                // 7a. fetchMySubmissions без аргументов
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        items: [],
                        total: 0,
                        skip: 0,
                        limit: SUBMISSIONS_PAGE_SIZE,
                    })
                )
                // 7b. fetchMySubmissions с фильтрацией и пагинацией
                .mockResolvedValueOnce(
                    createJsonResponse(200, { items: [], total: 0, skip: 20, limit: 10 })
                )
                // 8. fetchSubmission
                .mockResolvedValueOnce(createJsonResponse(200, { id: 17, status: 'pending' }))
                // 9. withdrawSubmission
                .mockResolvedValueOnce(createJsonResponse(200, { id: 17, status: 'withdrawn' }))
                // 10. createEvent
                .mockResolvedValueOnce(createJsonResponse(201, { id: 500, title: 'Событие админа' }))
                // 11. deleteEvent (204 No Content)
                .mockResolvedValueOnce(createEmptyResponse(204));
            vi.stubGlobal('fetch', mockFetch);

            // 1. registerUser
            const registerPayload = {
                email: 'u@example.com',
                password: 'Password_123456',
                display_name: 'Артур',
            };
            await registerUser(registerPayload);
            expect(mockFetch.mock.calls[0][0]).toBe('/api/v1/auth/register');
            expect(mockFetch.mock.calls[0][1].method).toBe('POST');
            expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual(registerPayload);
            expect(
                getHeaderCaseInsensitive(mockFetch.mock.calls[0][1].headers, 'authorization')
            ).toBeUndefined();

            // 2. loginUser
            const loginPayload = { email: 'u@example.com', password: 'Password_123456' };
            await loginUser(loginPayload);
            expect(mockFetch.mock.calls[1][0]).toBe('/api/v1/auth/login');
            expect(mockFetch.mock.calls[1][1].method).toBe('POST');
            expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual(loginPayload);
            expect(
                getHeaderCaseInsensitive(mockFetch.mock.calls[1][1].headers, 'authorization')
            ).toBeUndefined();

            // 3. logoutUser
            const logoutResult = await logoutUser();
            expect(logoutResult).toBe(true);
            expect(mockFetch.mock.calls[2][0]).toBe('/api/v1/auth/logout');
            expect(mockFetch.mock.calls[2][1].method).toBe('POST');

            // 4. fetchCurrentUser
            await fetchCurrentUser();
            expect(mockFetch.mock.calls[3][0]).toBe('/api/v1/auth/me');
            expect(mockFetch.mock.calls[3][1].method).toBe('GET');
            expect(
                getHeaderCaseInsensitive(mockFetch.mock.calls[3][1].headers, 'authorization')
            ).toBe('Bearer active-session-jwt');

            // 5. createSubmission
            const newSubmissionPayload = {
                title: 'Новое',
                start_date: 1000,
                category: 'science',
                rank: 'year',
            };
            await createSubmission(newSubmissionPayload);
            expect(mockFetch.mock.calls[4][0]).toBe('/api/v1/submissions/');
            expect(mockFetch.mock.calls[4][1].method).toBe('POST');
            expect(JSON.parse(mockFetch.mock.calls[4][1].body)).toEqual(newSubmissionPayload);
            expect(
                getHeaderCaseInsensitive(mockFetch.mock.calls[4][1].headers, 'authorization')
            ).toBe('Bearer active-session-jwt');

            // 6. proposeEventEdit
            const editProposalPayload = {
                title: 'Правка',
                base_updated_at: '2026-11-26T01:00:00.123456Z',
            };
            await proposeEventEdit(42, editProposalPayload);
            expect(mockFetch.mock.calls[5][0]).toBe('/api/v1/events/42/submissions');
            expect(mockFetch.mock.calls[5][1].method).toBe('POST');
            expect(JSON.parse(mockFetch.mock.calls[5][1].body)).toEqual(editProposalPayload);
            expect(
                getHeaderCaseInsensitive(mockFetch.mock.calls[5][1].headers, 'authorization')
            ).toBe('Bearer active-session-jwt');

            // 7a. fetchMySubmissions без аргументов
            await fetchMySubmissions();
            expect(mockFetch.mock.calls[6][0]).toBe(
                `/api/v1/submissions/me?skip=0&limit=${SUBMISSIONS_PAGE_SIZE}`
            );
            expect(mockFetch.mock.calls[6][1].method).toBe('GET');
            expect(
                getHeaderCaseInsensitive(mockFetch.mock.calls[6][1].headers, 'authorization')
            ).toBe('Bearer active-session-jwt');

            // 7b. fetchMySubmissions с параметрами status, skip и limit
            await fetchMySubmissions({ status: 'pending', skip: 20, limit: 10 });
            expect(mockFetch.mock.calls[7][0]).toBe(
                '/api/v1/submissions/me?skip=20&limit=10&status=pending'
            );
            expect(mockFetch.mock.calls[7][1].method).toBe('GET');
            expect(
                getHeaderCaseInsensitive(mockFetch.mock.calls[7][1].headers, 'authorization')
            ).toBe('Bearer active-session-jwt');

            // 8. fetchSubmission
            await fetchSubmission(17);
            expect(mockFetch.mock.calls[8][0]).toBe('/api/v1/submissions/17');
            expect(mockFetch.mock.calls[8][1].method).toBe('GET');
            expect(
                getHeaderCaseInsensitive(mockFetch.mock.calls[8][1].headers, 'authorization')
            ).toBe('Bearer active-session-jwt');

            // 9. withdrawSubmission
            await withdrawSubmission(17);
            expect(mockFetch.mock.calls[9][0]).toBe('/api/v1/submissions/17/withdraw');
            expect(mockFetch.mock.calls[9][1].method).toBe('POST');
            expect(
                getHeaderCaseInsensitive(mockFetch.mock.calls[9][1].headers, 'authorization')
            ).toBe('Bearer active-session-jwt');

            // 10. createEvent
            const adminEventPayload = {
                title: 'Событие админа',
                start_date: 500,
                category: 'history',
                rank: 'year',
            };
            await createEvent(adminEventPayload);
            expect(mockFetch.mock.calls[10][0]).toBe('/api/v1/events/');
            expect(mockFetch.mock.calls[10][1].method).toBe('POST');
            expect(JSON.parse(mockFetch.mock.calls[10][1].body)).toEqual(adminEventPayload);
            expect(
                getHeaderCaseInsensitive(mockFetch.mock.calls[10][1].headers, 'authorization')
            ).toBe('Bearer active-session-jwt');

            // 11. deleteEvent
            const deleteResult = await deleteEvent(42);
            expect(deleteResult).toBe(true);
            expect(mockFetch.mock.calls[11][0]).toBe('/api/v1/events/42');
            expect(mockFetch.mock.calls[11][1].method).toBe('DELETE');
            expect(
                getHeaderCaseInsensitive(mockFetch.mock.calls[11][1].headers, 'authorization')
            ).toBe('Bearer active-session-jwt');
        });
    });
});
