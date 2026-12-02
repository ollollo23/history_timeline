/**
 * Модульные тесты изолированного хранилища сессии в оперативной памяти
 * (frontend/js/services/session.js).
 *
 * Проверяют архитектурную изоляцию (отсутствие импортов), жизненный цикл сессии
 * (setSession / clearSession), защиту от внешних мутаций через Object.freeze,
 * валидацию аргументов, ролевую иерархию hasRole и отказоустойчивость механизма
 * подписки subscribeSession на тестовом фреймворке Vitest.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    clearSession,
    getAccessToken,
    getCurrentUser,
    hasRole,
    isAuthenticated,
    setSession,
    subscribeSession,
} from '../../frontend/js/services/session.js';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SESSION_MODULE_PATH = path.resolve(
    CURRENT_DIR,
    '../../frontend/js/services/session.js'
);

describe('Хранилище сессии в памяти (frontend/js/services/session.js)', () => {
    // Реестр функций отписки, созданных в ходе текущего теста
    const activeUnsubscribers = [];

    /**
     * Регистрирует подписчика на сессию и ставит его отписку на автоматический
     * контроль очистки в хуках beforeEach / afterEach.
     *
     * @param {Function} listener - Обработчик снимка состояния сессии.
     * @returns {() => void} Функция отписки.
     */
    function trackSubscription(listener) {
        const unsubscribe = subscribeSession(listener);
        activeUnsubscribers.push(unsubscribe);
        return unsubscribe;
    }

    /**
     * Снимает все накопленные подписки и сбрасывает состояние сессии
     * до стерильного гостевого состояния.
     *
     * @returns {void}
     */
    function resetTestEnvironment() {
        while (activeUnsubscribers.length > 0) {
            const unsubscribe = activeUnsubscribers.pop();
            if (typeof unsubscribe === 'function') {
                unsubscribe();
            }
        }
        clearSession();
    }

    beforeEach(() => {
        resetTestEnvironment();
    });

    afterEach(() => {
        resetTestEnvironment();
    });

    describe('Архитектурная изоляция и начальное состояние гостя', () => {
        it('не содержит инструкций import в исходном коде модуля session.js', () => {
            const sourceCode = fs.readFileSync(SESSION_MODULE_PATH, 'utf8');

            // Проверка отсутствия статических и динамических инструкций import в начале строк
            expect(/^\s*import\b/m.test(sourceCode)).toBe(false);
        });

        it('возвращает пустое гостевое состояние после очистки', () => {
            expect(getAccessToken()).toBe(null);
            expect(getCurrentUser()).toBe(null);
            expect(isAuthenticated()).toBe(false);
            expect(hasRole('user')).toBe(false);
            expect(hasRole('admin')).toBe(false);
        });
    });

    describe('Установка сессии, защита от мутаций и валидация (setSession)', () => {
        it('сохраняет валидный accessToken и профиль пользователя в памяти', () => {
            const inputUser = {
                id: 42,
                email: 'historian@example.com',
                display_name: 'Историк',
                role: 'user',
            };

            setSession({
                accessToken: 'jwt.access.token.value',
                expiresIn: 900,
                user: inputUser,
            });

            expect(getAccessToken()).toBe('jwt.access.token.value');
            expect(isAuthenticated()).toBe(true);
            expect(getCurrentUser()).toEqual(inputUser);
        });

        it('изолирует внутренний профиль от мутаций исходного объекта и замораживает возвращаемый объект', () => {
            const mutableUser = {
                id: 7,
                email: 'editor@example.com',
                display_name: 'Исходное имя',
                role: 'user',
            };

            setSession({
                accessToken: 'immutable.session.token',
                expiresIn: 600,
                user: mutableUser,
            });

            // Мутация исходного переданного объекта не должна влиять на хранилище
            mutableUser.role = 'admin';
            mutableUser.display_name = 'Подменённое имя';

            const storedUser = getCurrentUser();
            expect(storedUser).not.toBe(null);
            expect(storedUser.role).toBe('user');
            expect(storedUser.display_name).toBe('Исходное имя');
            expect(Object.isFrozen(storedUser)).toBe(true);

            // Прямая мутация возвращенного объекта в строгом режиме ES-модуля выбрасывает TypeError
            expect(() => {
                storedUser.role = 'admin';
            }).toThrow(TypeError);
        });

        it('корректно вычисляет expiresAt в снимке для положительного и невалидного expiresIn', () => {
            const receivedSnapshots = [];
            trackSubscription((snapshot) => {
                receivedSnapshots.push(snapshot);
            });

            const beforeTimestamp = Date.now();
            setSession({
                accessToken: 'token.with.ttl',
                expiresIn: 900,
                user: { id: 1, role: 'user' },
            });
            const afterTimestamp = Date.now();

            expect(receivedSnapshots.length).toBe(1);
            const positiveSnapshot = receivedSnapshots[0];
            expect(typeof positiveSnapshot.expiresAt).toBe('number');
            expect(Number.isFinite(positiveSnapshot.expiresAt)).toBe(true);
            expect(positiveSnapshot.expiresAt >= beforeTimestamp + 900 * 1000).toBe(true);
            expect(positiveSnapshot.expiresAt <= afterTimestamp + 900 * 1000).toBe(true);
            expect(positiveSnapshot.expiresAt >= Date.now()).toBe(true);

            // Проверка некорректных и отсутствующих значений expiresIn
            const invalidTtlValues = [undefined, null, 0, -30, Number.NaN, Number.POSITIVE_INFINITY];
            for (const invalidTtl of invalidTtlValues) {
                setSession({
                    accessToken: 'token.without.valid.ttl',
                    expiresIn: invalidTtl,
                    user: { id: 1, role: 'user' },
                });

                const latestSnapshot = receivedSnapshots[receivedSnapshots.length - 1];
                expect(latestSnapshot.expiresAt).toBe(null);
            }
        });

        it('выбрасывает TypeError при некорректных аргументах и не повреждает текущую сессию', () => {
            const validUser = { id: 10, email: 'keep@example.com', role: 'user' };
            setSession({
                accessToken: 'valid.active.token',
                expiresIn: 300,
                user: validUser,
            });

            // Вызов без аргументов
            expect(() => setSession()).toThrow(TypeError);

            // Невалидные значения accessToken
            const invalidTokens = ['', '   ', '\t\n', null, undefined, 12345, {}];
            for (const badToken of invalidTokens) {
                expect(() =>
                    setSession({ accessToken: badToken, expiresIn: 300, user: validUser })
                ).toThrow(TypeError);
            }

            // Невалидные значения user
            const invalidUsers = [null, undefined, 'user-string', 42, true, []];
            for (const badUser of invalidUsers) {
                expect(() =>
                    setSession({ accessToken: 'another.valid.token', expiresIn: 300, user: badUser })
                ).toThrow(TypeError);
            }

            // Существующая валидная сессия должна остаться неповрежденной
            expect(getAccessToken()).toBe('valid.active.token');
            expect(isAuthenticated()).toBe(true);
            expect(getCurrentUser()).toEqual(validUser);
        });
    });

    describe('Очистка сессии и идемпотентность (clearSession)', () => {
        it('полностью сбрасывает токен, профиль и права доступа активной сессии', () => {
            setSession({
                accessToken: 'active.admin.token',
                expiresIn: 600,
                user: { id: 1, email: 'admin@example.com', role: 'admin' },
            });

            expect(isAuthenticated()).toBe(true);
            expect(hasRole('admin')).toBe(true);

            clearSession();

            expect(getAccessToken()).toBe(null);
            expect(getCurrentUser()).toBe(null);
            expect(isAuthenticated()).toBe(false);
            expect(hasRole('user')).toBe(false);
            expect(hasRole('admin')).toBe(false);
        });

        it('является идемпотентной на пустой сессии и не рассылает лишних уведомлений', () => {
            let callCount = 0;
            trackSubscription(() => {
                callCount += 1;
            });

            // Очистка уже пустой сессии не должна уведомлять подписчиков
            clearSession();
            expect(callCount).toBe(0);

            setSession({
                accessToken: 'temp.token',
                expiresIn: 120,
                user: { id: 2, role: 'user' },
            });
            expect(callCount).toBe(1);

            // Первая очистка непустой сессии отправляет уведомление
            clearSession();
            expect(callCount).toBe(2);

            // Повторные вызовы clearSession не должны порождать новых уведомлений
            clearSession();
            clearSession();
            expect(callCount).toBe(2);
        });
    });

    describe('Ролевая модель (hasRole)', () => {
        it('возвращает false для любых значений при отсутствии активной сессии', () => {
            expect(hasRole('user')).toBe(false);
            expect(hasRole('admin')).toBe(false);
            expect(hasRole('')).toBe(false);
            expect(hasRole(null)).toBe(false);
            expect(hasRole(undefined)).toBe(false);
        });

        it('предоставляет обычному пользователю доступ только к роли user', () => {
            setSession({
                accessToken: 'regular.user.token',
                expiresIn: 600,
                user: { id: 11, email: 'user@example.com', role: 'user' },
            });

            expect(hasRole('user')).toBe(true);
            expect(hasRole('admin')).toBe(false);
            expect(hasRole('moderator')).toBe(false);
            expect(hasRole('')).toBe(false);
        });

        it('предоставляет администратору права admin и user, но отклоняет произвольные и нестроковые роли', () => {
            setSession({
                accessToken: 'admin.user.token',
                expiresIn: 600,
                user: { id: 1, email: 'admin@example.com', role: 'admin' },
            });

            expect(hasRole('admin')).toBe(true);
            expect(hasRole('user')).toBe(true);
            expect(hasRole('superadmin')).toBe(false);
            expect(hasRole('')).toBe(false);
            expect(hasRole(null)).toBe(false);
            expect(hasRole(123)).toBe(false);
        });

        it('отклоняет доступ для пользователя с неизвестной или отсутствующей ролью', () => {
            setSession({
                accessToken: 'guest.role.token',
                expiresIn: 600,
                user: { id: 12, email: 'guest@example.com', role: 'guest' },
            });

            expect(hasRole('user')).toBe(false);
            expect(hasRole('admin')).toBe(false);

            setSession({
                accessToken: 'missing.role.token',
                expiresIn: 600,
                user: { id: 13, email: 'norole@example.com', role: undefined },
            });

            expect(hasRole('user')).toBe(false);
            expect(hasRole('admin')).toBe(false);
        });
    });

    describe('Механизм подписки, уведомлений и отписки (subscribeSession)', () => {
        it('выбрасывает TypeError при передаче не-функции в subscribeSession', () => {
            const invalidListeners = [null, undefined, {}, 'callback', 42];
            for (const badListener of invalidListeners) {
                expect(() => subscribeSession(badListener)).toThrow(TypeError);
            }
        });

        it('передает замороженный снимок без поля accessToken при setSession и непустом clearSession', () => {
            const snapshots = [];
            trackSubscription((snapshot) => {
                snapshots.push(snapshot);
            });

            setSession({
                accessToken: 'secret.jwt.token',
                expiresIn: 600,
                user: { id: 5, email: 'reader@example.com', role: 'user' },
            });

            clearSession();

            expect(snapshots.length).toBe(2);

            const loginSnapshot = snapshots[0];
            expect(Object.isFrozen(loginSnapshot)).toBe(true);
            expect('accessToken' in loginSnapshot).toBe(false);
            expect(loginSnapshot.isAuthenticated).toBe(true);
            expect(loginSnapshot.user).toEqual({
                id: 5,
                email: 'reader@example.com',
                role: 'user',
            });
            expect(typeof loginSnapshot.expiresAt).toBe('number');

            const logoutSnapshot = snapshots[1];
            expect(Object.isFrozen(logoutSnapshot)).toBe(true);
            expect('accessToken' in logoutSnapshot).toBe(false);
            expect(logoutSnapshot.isAuthenticated).toBe(false);
            expect(logoutSnapshot.user).toBe(null);
            expect(logoutSnapshot.expiresAt).toBe(null);
        });

        it('поддерживает нескольких подписчиков и адресную отписку без влияния на остальных', () => {
            const firstLog = [];
            const secondLog = [];

            const unsubscribeFirst = trackSubscription((snapshot) => {
                firstLog.push(snapshot.isAuthenticated);
            });
            trackSubscription((snapshot) => {
                secondLog.push(snapshot.isAuthenticated);
            });

            setSession({
                accessToken: 'multi.sub.token.1',
                expiresIn: 300,
                user: { id: 20, role: 'user' },
            });

            expect(firstLog).toEqual([true]);
            expect(secondLog).toEqual([true]);

            // Отписка первого подписчика прекращает доставку ему новых событий
            unsubscribeFirst();

            clearSession();

            expect(firstLog).toEqual([true]);
            expect(secondLog).toEqual([true, false]);
        });

        it('обеспечивает идемпотентность повторного вызова функции отписки', () => {
            let remainingListenerCalls = 0;

            const unsubscribeTarget = trackSubscription(() => {});
            trackSubscription(() => {
                remainingListenerCalls += 1;
            });

            // Повторный вызов отписки не выбрасывает ошибок и не затрагивает других слушателей
            expect(() => {
                unsubscribeTarget();
                unsubscribeTarget();
                unsubscribeTarget();
            }).not.toThrow();

            setSession({
                accessToken: 'idempotent.unsub.token',
                expiresIn: 300,
                user: { id: 21, role: 'user' },
            });

            expect(remainingListenerCalls).toBe(1);
        });

        it('корректно обрабатывает самоотписку слушателя прямо во время рассылки уведомления', () => {
            const eventsOrder = [];
            let unsubscribeSelf = null;

            unsubscribeSelf = trackSubscription((snapshot) => {
                eventsOrder.push(`first:${snapshot.isAuthenticated}`);
                if (typeof unsubscribeSelf === 'function') {
                    unsubscribeSelf();
                }
            });

            trackSubscription((snapshot) => {
                eventsOrder.push(`second:${snapshot.isAuthenticated}`);
            });

            setSession({
                accessToken: 'self.unsub.token',
                expiresIn: 300,
                user: { id: 22, role: 'user' },
            });

            clearSession();

            expect(eventsOrder).toEqual([
                'first:true',
                'second:true',
                'second:false',
            ]);
        });

        it('изолирует исключение в одном подписчике, логирует сбой и уведомляет остальных', () => {
            const secondListenerSnapshots = [];
            const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

            try {
                trackSubscription(() => {
                    throw new Error('Искусственный сбой рендеринга компонента');
                });

                trackSubscription((snapshot) => {
                    secondListenerSnapshots.push(snapshot);
                });

                expect(() => {
                    setSession({
                        accessToken: 'resilient.notify.token',
                        expiresIn: 300,
                        user: { id: 23, role: 'user' },
                    });
                }).not.toThrow();

                expect(secondListenerSnapshots.length).toBe(1);
                expect(secondListenerSnapshots[0].isAuthenticated).toBe(true);
                expect(consoleErrorSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
            } finally {
                consoleErrorSpy.mockRestore();
            }
        });
    });
});
