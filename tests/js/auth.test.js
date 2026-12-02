/**
 * Модульные тесты прикладного сервиса аутентификации (frontend/js/services/auth.js).
 * Проверяют сценарии входа, регистрации с преобразованием displayName в display_name,
 * отказоустойчивого выхода при сбоях сети и сервера, тихого восстановления сессии
 * через HttpOnly-cookie с учетом 300-миллисекундного окна ротации, межвкладочной
 * синхронизации через BroadcastChannel и плавной деградации при его отсутствии.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../frontend/js/services/api.js';

/**
 * Реестр активных экземпляров эмулятора BroadcastChannel, сгруппированных по имени канала.
 * @type {Map<string, Set<MockBroadcastChannel>>}
 */
const channelRegistry = new Map();

/**
 * Создает безопасную копию передаваемого сообщения для изоляции данных между вкладками.
 *
 * @param {unknown} data - Полезная нагрузка сообщения.
 * @returns {unknown} Копия данных сообщения.
 */
function cloneMessageData(data) {
    if (data === null || typeof data !== 'object') {
        return data;
    }
    if (typeof structuredClone === 'function') {
        return structuredClone(data);
    }
    return Array.isArray(data) ? [...data] : { ...data };
}

/**
 * Эмулятор браузерного Web BroadcastChannel API для изоляции межвкладочного обмена.
 * Доставляет сообщения всем открытым экземплярам с тем же именем канала,
 * исключая самого отправителя.
 */
class MockBroadcastChannel {
    /**
     * @param {string} name - Имя канала синхронизации.
     */
    constructor(name) {
        this.name = String(name);
        this.onmessage = null;
        this.closed = false;
        this.sentMessages = [];

        if (!channelRegistry.has(this.name)) {
            channelRegistry.set(this.name, new Set());
        }
        channelRegistry.get(this.name).add(this);
    }

    /**
     * Фиксирует отправленное сообщение и рассылает событие { data } остальным
     * открытым экземплярам того же канала.
     *
     * @param {unknown} data - Отправляемое сообщение.
     * @returns {void}
     */
    postMessage(data) {
        if (this.closed) {
            throw new DOMException('BroadcastChannel is closed.', 'InvalidStateError');
        }

        this.sentMessages.push(cloneMessageData(data));

        const peers = channelRegistry.get(this.name);
        if (!peers) {
            return;
        }

        for (const peer of Array.from(peers)) {
            if (peer !== this && !peer.closed && typeof peer.onmessage === 'function') {
                peer.onmessage({ data: cloneMessageData(data) });
            }
        }
    }

    /**
     * Закрывает канал и исключает экземпляр из реестра активных слушателей.
     *
     * @returns {void}
     */
    close() {
        this.closed = true;
        const peers = channelRegistry.get(this.name);
        if (peers) {
            peers.delete(this);
            if (peers.size === 0) {
                channelRegistry.delete(this.name);
            }
        }
    }
}

/**
 * Закрывает все экземпляры эмулятора BroadcastChannel и очищает реестр каналов.
 *
 * @returns {void}
 */
function clearChannelRegistry() {
    for (const peers of channelRegistry.values()) {
        for (const channel of Array.from(peers)) {
            channel.close();
        }
    }
    channelRegistry.clear();
}

/**
 * Возвращает список всех зарегистрированных экземпляров канала с заданным именем.
 *
 * @param {string} channelName - Имя канала BroadcastChannel.
 * @returns {MockBroadcastChannel[]} Массив экземпляров канала.
 */
function getChannelsByName(channelName) {
    const peers = channelRegistry.get(channelName);
    return peers ? Array.from(peers) : [];
}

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
 * Создает мок пустого успешного HTTP-ответа (например, 204 No Content).
 *
 * @param {number} [status=204] - Числовой HTTP-статус пустого ответа.
 * @returns {{ ok: boolean, status: number, json: () => Promise<null> }}
 */
function createEmptyResponse(status = 204) {
    return {
        ok: true,
        status,
        json: async () => null,
    };
}

describe('Прикладной сервис аутентификации (frontend/js/services/auth.js)', () => {
    /** @type {typeof import('../../frontend/js/services/auth.js')} */
    let auth;

    /** @type {typeof import('../../frontend/js/services/session.js')} */
    let session;

    /** @type {typeof ApiError} */
    let CurrentApiError = ApiError;

    beforeEach(async () => {
        clearChannelRegistry();
        vi.resetModules();
        vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);

        const freshApi = await import('../../frontend/js/services/api.js');
        CurrentApiError = freshApi.ApiError;
        session = await import('../../frontend/js/services/session.js');
        auth = await import('../../frontend/js/services/auth.js');
    });

    afterEach(() => {
        if (session && typeof session.clearSession === 'function') {
            session.clearSession();
        }
        clearChannelRegistry();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    describe('сценарии входа, регистрации и выхода', () => {
        it('успешно выполняет login(email, password), сохраняет сессию и уведомляет другие вкладки', async () => {
            const expectedUser = {
                id: 1,
                email: 'artur@example.com',
                display_name: 'Артур',
                role: 'user',
            };
            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(200, {
                    access_token: 'jwt-login-token-001',
                    expires_in: 900,
                    user: expectedUser,
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            const returnedUser = await auth.login('artur@example.com', 'ValidPassword_12345');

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

            expect(session.isAuthenticated()).toBe(true);
            expect(session.getAccessToken()).toBe('jwt-login-token-001');
            expect(session.getCurrentUser()).toEqual(expectedUser);
            expect(returnedUser).toEqual(expectedUser);
            expect(Object.isFrozen(returnedUser)).toBe(true);

            const [authChannel] = getChannelsByName(auth.AUTH_BROADCAST_CHANNEL_NAME);
            expect(authChannel).toBeDefined();
            expect(authChannel.sentMessages).toEqual([{ type: 'login' }]);
        });

        it('пробрасывает ApiError 401 при неверных учетных данных и не изменяет сессию', async () => {
            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(
                    createJsonResponse(401, { detail: 'Неверный email или пароль' })
                );
            vi.stubGlobal('fetch', mockFetch);

            let caughtError = null;
            try {
                await auth.login('artur@example.com', 'WrongPassword_12345');
            } catch (error) {
                caughtError = error;
            }

            expect(caughtError).toBeInstanceOf(CurrentApiError);
            expect(caughtError.status).toBe(401);
            expect(session.isAuthenticated()).toBe(false);
            expect(session.getAccessToken()).toBeNull();
            expect(session.getCurrentUser()).toBeNull();

            const [authChannel] = getChannelsByName(auth.AUTH_BROADCAST_CHANNEL_NAME);
            expect(authChannel.sentMessages).toEqual([]);
        });

        it('успешно регистрирует пользователя, преобразуя displayName в display_name', async () => {
            const createdUser = {
                id: 2,
                email: 'newuser@example.com',
                display_name: 'Новый Историк',
                role: 'user',
            };
            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(201, {
                    access_token: 'jwt-register-token-002',
                    expires_in: 900,
                    user: createdUser,
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            const returnedUser = await auth.register({
                email: 'newuser@example.com',
                password: 'StrongPassword_98765',
                displayName: 'Новый Историк',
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
                email: 'newuser@example.com',
                password: 'StrongPassword_98765',
                display_name: 'Новый Историк',
            });

            expect(session.isAuthenticated()).toBe(true);
            expect(session.getAccessToken()).toBe('jwt-register-token-002');
            expect(returnedUser).toEqual(createdUser);
            expect(Object.isFrozen(returnedUser)).toBe(true);

            const [authChannel] = getChannelsByName(auth.AUTH_BROADCAST_CHANNEL_NAME);
            expect(authChannel.sentMessages).toEqual([{ type: 'login' }]);
        });

        it('пробрасывает ApiError при конфликте 409 и ошибке валидации 422 в register без побочных эффектов', async () => {
            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(
                    createJsonResponse(409, { detail: 'Email уже зарегистрирован' })
                )
                .mockResolvedValueOnce(
                    createJsonResponse(422, {
                        detail: [{ loc: ['body', 'password'], msg: 'Пароль не соответствует политике' }],
                    })
                );
            vi.stubGlobal('fetch', mockFetch);

            // Проверка 409 Conflict
            let conflictError = null;
            try {
                await auth.register({
                    email: 'duplicate@example.com',
                    password: 'StrongPassword_98765',
                    displayName: 'Дубликат',
                });
            } catch (error) {
                conflictError = error;
            }

            expect(conflictError).toBeInstanceOf(CurrentApiError);
            expect(conflictError.status).toBe(409);
            expect(session.isAuthenticated()).toBe(false);

            // Проверка 422 Unprocessable Entity
            let validationError = null;
            try {
                await auth.register({
                    email: 'user@example.com',
                    password: 'WeakPassword_12345',
                    displayName: 'Автор',
                });
            } catch (error) {
                validationError = error;
            }

            expect(validationError).toBeInstanceOf(CurrentApiError);
            expect(validationError.status).toBe(422);
            expect(session.isAuthenticated()).toBe(false);

            const [authChannel] = getChannelsByName(auth.AUTH_BROADCAST_CHANNEL_NAME);
            expect(authChannel.sentMessages).toEqual([]);
        });

        it('штатно выполняет logout(), очищает сессию и отправляет событие logout в канал', async () => {
            session.setSession({
                accessToken: 'active-token-to-logout',
                expiresIn: 900,
                user: { id: 1, email: 'artur@example.com', role: 'user' },
            });

            const mockFetch = vi.fn().mockResolvedValueOnce(createEmptyResponse(204));
            vi.stubGlobal('fetch', mockFetch);

            await auth.logout();

            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(mockFetch).toHaveBeenCalledWith(
                '/api/v1/auth/logout',
                expect.objectContaining({
                    method: 'POST',
                    credentials: 'same-origin',
                })
            );
            expect(session.isAuthenticated()).toBe(false);
            expect(session.getAccessToken()).toBeNull();
            expect(session.getCurrentUser()).toBeNull();

            const [authChannel] = getChannelsByName(auth.AUTH_BROADCAST_CHANNEL_NAME);
            expect(authChannel.sentMessages).toEqual([{ type: 'logout' }]);
        });

        it('гарантированно очищает локальную сессию при сетевом сбое и ошибке сервера 500 в logout()', async () => {
            const mockFetch = vi
                .fn()
                .mockRejectedValueOnce(new TypeError('Network error'))
                .mockResolvedValueOnce(
                    createJsonResponse(500, { detail: 'Internal Server Error' })
                );
            vi.stubGlobal('fetch', mockFetch);

            // 1. Отказ сети при вызове logout()
            session.setSession({
                accessToken: 'token-during-network-failure',
                expiresIn: 900,
                user: { id: 1, role: 'user' },
            });

            await expect(auth.logout()).resolves.toBeUndefined();
            expect(session.isAuthenticated()).toBe(false);
            expect(session.getAccessToken()).toBeNull();

            // 2. Ошибка сервера 500 при вызове logout()
            session.setSession({
                accessToken: 'token-during-server-error',
                expiresIn: 900,
                user: { id: 1, role: 'user' },
            });

            await expect(auth.logout()).resolves.toBeUndefined();
            expect(session.isAuthenticated()).toBe(false);
            expect(session.getAccessToken()).toBeNull();

            const [authChannel] = getChannelsByName(auth.AUTH_BROADCAST_CHANNEL_NAME);
            expect(authChannel.sentMessages).toEqual([{ type: 'logout' }, { type: 'logout' }]);
        });
    });

    describe('тихое восстановление сессии restoreSession', () => {
        it('восстанавливает сессию при ответе 200 от /api/v1/auth/refresh, возвращает true и не публикует в канал', async () => {
            const restoredUser = {
                id: 7,
                email: 'restored@example.com',
                display_name: 'Артур',
                role: 'admin',
            };
            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(200, {
                    access_token: 'restored-jwt-token',
                    expires_in: 900,
                    user: restoredUser,
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            const restored = await auth.restoreSession();

            expect(restored).toBe(true);
            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(mockFetch).toHaveBeenCalledWith(
                '/api/v1/auth/refresh',
                expect.objectContaining({
                    method: 'POST',
                    credentials: 'same-origin',
                })
            );
            expect(session.isAuthenticated()).toBe(true);
            expect(session.getAccessToken()).toBe('restored-jwt-token');
            expect(session.getCurrentUser()).toEqual(restoredUser);

            const [authChannel] = getChannelsByName(auth.AUTH_BROADCAST_CHANNEL_NAME);
            expect(authChannel.sentMessages).toEqual([]);
        });

        it('не выбрасывает исключений при HTTP 401 от /api/v1/auth/refresh, очищает сессию и возвращает false', async () => {
            vi.useFakeTimers();

            session.setSession({
                accessToken: 'expired-session-token',
                expiresIn: 60,
                user: { id: 7, role: 'user' },
            });

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(401, { detail: 'Refresh invalid 1' }))
                .mockResolvedValueOnce(createJsonResponse(401, { detail: 'Refresh invalid 2' }));
            vi.stubGlobal('fetch', mockFetch);

            const restorePromise = auth.restoreSession();

            // Продвигаем виртуальное время на 350 мс для прохождения окна параллельной ротации 300 мс
            await vi.advanceTimersByTimeAsync(350);
            const restored = await restorePromise;

            expect(restored).toBe(false);
            expect(mockFetch).toHaveBeenCalledTimes(2);
            expect(session.isAuthenticated()).toBe(false);
            expect(session.getAccessToken()).toBeNull();

            const [authChannel] = getChannelsByName(auth.AUTH_BROADCAST_CHANNEL_NAME);
            expect(authChannel.sentMessages).toEqual([]);
        });

        it('не выбрасывает исключений при сетевом отказе fetch в restoreSession(), очищает сессию и возвращает false', async () => {
            session.setSession({
                accessToken: 'stale-token-before-offline',
                expiresIn: 60,
                user: { id: 7, role: 'user' },
            });

            const mockFetch = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'));
            vi.stubGlobal('fetch', mockFetch);

            const restored = await auth.restoreSession();

            expect(restored).toBe(false);
            expect(session.isAuthenticated()).toBe(false);
            expect(session.getAccessToken()).toBeNull();

            const [authChannel] = getChannelsByName(auth.AUTH_BROADCAST_CHANNEL_NAME);
            expect(authChannel.sentMessages).toEqual([]);
        });
    });

    describe('синхронизация вкладок через BroadcastChannel', () => {
        it('очищает сессию текущей вкладки при получении события logout из соседней вкладки без сетевых запросов', () => {
            session.setSession({
                accessToken: 'current-tab-token',
                expiresIn: 900,
                user: { id: 10, email: 'user@example.com', role: 'user' },
            });

            const mockFetch = vi.fn();
            vi.stubGlobal('fetch', mockFetch);

            const [authChannel] = getChannelsByName(auth.AUTH_BROADCAST_CHANNEL_NAME);
            const peerChannel = new MockBroadcastChannel(auth.AUTH_BROADCAST_CHANNEL_NAME);

            peerChannel.postMessage({ type: 'logout' });

            expect(session.isAuthenticated()).toBe(false);
            expect(session.getAccessToken()).toBeNull();
            expect(mockFetch).not.toHaveBeenCalled();
            expect(authChannel.sentMessages).toEqual([]);
        });

        it('запускает restoreSession() при получении события login из соседней вкладки без ответной публикации в канал', async () => {
            expect(session.isAuthenticated()).toBe(false);

            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(200, {
                    access_token: 'synced-across-tabs-jwt',
                    expires_in: 900,
                    user: { id: 11, email: 'sync@example.com', display_name: 'Синхрон', role: 'user' },
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            const [authChannel] = getChannelsByName(auth.AUTH_BROADCAST_CHANNEL_NAME);
            const peerChannel = new MockBroadcastChannel(auth.AUTH_BROADCAST_CHANNEL_NAME);

            peerChannel.postMessage({ type: 'login' });

            await vi.waitFor(() => {
                expect(session.isAuthenticated()).toBe(true);
            });

            expect(session.getAccessToken()).toBe('synced-across-tabs-jwt');
            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(mockFetch).toHaveBeenCalledWith(
                '/api/v1/auth/refresh',
                expect.objectContaining({
                    method: 'POST',
                    credentials: 'same-origin',
                })
            );
            // Исключение петли синхронизации: текущая вкладка не публикует ответный login
            expect(authChannel.sentMessages).toEqual([]);
        });

        it('игнорирует посторонние или некорректные сообщения в канале без изменения сессии и вызовов fetch', () => {
            session.setSession({
                accessToken: 'untouched-session-jwt',
                expiresIn: 900,
                user: { id: 12, email: 'keep@example.com', role: 'user' },
            });

            const mockFetch = vi.fn();
            vi.stubGlobal('fetch', mockFetch);

            const [authChannel] = getChannelsByName(auth.AUTH_BROADCAST_CHANNEL_NAME);
            const peerChannel = new MockBroadcastChannel(auth.AUTH_BROADCAST_CHANNEL_NAME);

            peerChannel.postMessage(null);
            peerChannel.postMessage({});
            peerChannel.postMessage({ type: 'unknown' });
            peerChannel.postMessage('login');

            expect(session.isAuthenticated()).toBe(true);
            expect(session.getAccessToken()).toBe('untouched-session-jwt');
            expect(mockFetch).not.toHaveBeenCalled();
            expect(authChannel.sentMessages).toEqual([]);
        });

        it('штатно выполняет login, restoreSession и logout при отсутствии BroadcastChannel в глобальной области', async () => {
            clearChannelRegistry();
            vi.resetModules();
            vi.stubGlobal('BroadcastChannel', undefined);

            const standaloneSession = await import('../../frontend/js/services/session.js');
            const standaloneAuth = await import('../../frontend/js/services/auth.js');

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        access_token: 'standalone-login-jwt',
                        expires_in: 900,
                        user: { id: 20, email: 'solo@example.com', role: 'user' },
                    })
                )
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        access_token: 'standalone-refresh-jwt',
                        expires_in: 900,
                        user: { id: 20, email: 'solo@example.com', role: 'user' },
                    })
                )
                .mockResolvedValueOnce(createEmptyResponse(204));
            vi.stubGlobal('fetch', mockFetch);

            // 1. Вход без BroadcastChannel
            const loggedUser = await standaloneAuth.login('solo@example.com', 'SoloPassword_12345');
            expect(loggedUser.email).toBe('solo@example.com');
            expect(standaloneSession.getAccessToken()).toBe('standalone-login-jwt');

            // 2. Тихое восстановление сессии без BroadcastChannel
            standaloneSession.clearSession();
            const restored = await standaloneAuth.restoreSession();
            expect(restored).toBe(true);
            expect(standaloneSession.getAccessToken()).toBe('standalone-refresh-jwt');

            // 3. Выход без BroadcastChannel
            await standaloneAuth.logout();
            expect(standaloneSession.isAuthenticated()).toBe(false);
            expect(standaloneSession.getAccessToken()).toBeNull();
        });
    });
});
