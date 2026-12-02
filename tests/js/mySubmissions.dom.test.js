// @vitest-environment happy-dom

/**
 * DOM-тесты клиентского представления личного кабинета пользовательских заявок
 * (frontend/js/views/my_submissions.js).
 *
 * Проверяют отрисовку карточек всех четырех статусов (pending, approved, rejected,
 * withdrawn), типов операций, локальной даты и комментария модератора, защиту от
 * XSS при выводе HTML-разметки в заголовке и комментарии через textContent,
 * фильтрацию по статусу, постраничную дозагрузку по кнопке «Показать ещё»,
 * двухэтапный отзыв заявок pending, отмену запросов при размонтировании и
 * перенаправление на экран входа при истечении сессии (HTTP 401).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderMySubmissions } from '../../frontend/js/views/my_submissions.js';
import { clearSession, setSession } from '../../frontend/js/services/session.js';
import { SUBMISSIONS_PAGE_SIZE } from '../../frontend/js/timeline/constants.js';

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
 * Извлекает значение HTTP-заголовка из объекта headers без учета регистра имени.
 *
 * @param {Record<string, string> | Headers | undefined} headers - Заголовки запроса.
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

describe('Личный кабинет пользовательских заявок (frontend/js/views/my_submissions.js)', () => {
    /** @type {{ html: string, mount: () => (() => void), unmount: () => void } | null} */
    let activeView = null;

    /**
     * Монтирует представление списка заявок в изолированный DOM-контейнер
     * и возвращает ссылки на ключевые интерактивные элементы экрана.
     *
     * @returns {{
     *   filterSelect: HTMLSelectElement,
     *   listEl: HTMLUListElement,
     *   loadMoreBtn: HTMLButtonElement,
     *   emptyEl: HTMLElement,
     *   errorEl: HTMLElement,
     *   loadingEl: HTMLElement
     * }}
     */
    function mountSubmissionsView() {
        if (activeView) {
            activeView.unmount();
            activeView = null;
        }

        activeView = renderMySubmissions();
        document.body.innerHTML = `<div id="app-root">${activeView.html}</div>`;
        activeView.mount(document.getElementById('app-root'));

        const filterSelect = /** @type {HTMLSelectElement} */ (
            document.getElementById('submissions-status-filter')
        );
        const listEl = /** @type {HTMLUListElement} */ (
            document.getElementById('submissions-list')
        );
        const loadMoreBtn = /** @type {HTMLButtonElement} */ (
            document.getElementById('submissions-load-more')
        );
        const emptyEl = /** @type {HTMLElement} */ (
            document.getElementById('submissions-empty')
        );
        const errorEl = /** @type {HTMLElement} */ (
            document.getElementById('submissions-error')
        );
        const loadingEl = /** @type {HTMLElement} */ (
            document.getElementById('submissions-loading')
        );

        return {
            filterSelect,
            listEl,
            loadMoreBtn,
            emptyEl,
            errorEl,
            loadingEl,
        };
    }

    beforeEach(() => {
        clearSession();
        vi.restoreAllMocks();

        setSession({
            accessToken: 'jwt-submissions-1',
            expiresIn: 900,
            user: {
                id: 10,
                email: 'artur@example.com',
                display_name: 'Артур',
                role: 'user',
            },
        });

        window.history.replaceState(null, '', '/submissions');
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

    describe('отрисовка списка заявок, меток статусов и защита от XSS', () => {
        it('отображает карточки всех четырех статусов, типы операций, дату и комментарий модератора', async () => {
            const sampleItems = [
                {
                    id: 1,
                    operation: 'create',
                    status: 'pending',
                    event_id: null,
                    title: 'Основание Академии наук',
                    created_at: '2026-11-24T10:30:00Z',
                },
                {
                    id: 2,
                    operation: 'update',
                    status: 'approved',
                    event_id: 42,
                    title: 'Уточнение даты битвы',
                    created_at: '2026-11-23T08:15:00Z',
                },
                {
                    id: 3,
                    operation: 'create',
                    status: 'rejected',
                    event_id: null,
                    title: 'Спорное событие',
                    created_at: '2026-11-22T12:00:00Z',
                    moderator_comment: 'Не указан первоисточник',
                },
                {
                    id: 4,
                    operation: 'update',
                    status: 'withdrawn',
                    event_id: 15,
                    title: 'Черновик правки',
                    created_at: '2026-11-21T09:00:00Z',
                },
            ];

            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(200, {
                    items: sampleItems,
                    total: 4,
                    skip: 0,
                    limit: SUBMISSIONS_PAGE_SIZE,
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            const { listEl, loadMoreBtn, emptyEl } = mountSubmissionsView();

            await vi.waitFor(() => {
                expect(listEl.querySelectorAll('.submissions-list__item')).toHaveLength(4);
            });

            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(mockFetch.mock.calls[0][0]).toBe(
                `/api/v1/submissions/me?skip=0&limit=${SUBMISSIONS_PAGE_SIZE}`
            );
            expect(
                getHeaderCaseInsensitive(mockFetch.mock.calls[0][1]?.headers, 'authorization')
            ).toBe('Bearer jwt-submissions-1');

            const cards = listEl.querySelectorAll('.submissions-list__item');

            // Проверка всех четырех модификаторов меток статусов
            expect(
                cards[0].querySelector('.submission-status.submission-status-pending')?.textContent
            ).toBe('На рассмотрении');
            expect(
                cards[1].querySelector('.submission-status.submission-status-approved')?.textContent
            ).toBe('Одобрена');
            expect(
                cards[2].querySelector('.submission-status.submission-status-rejected')?.textContent
            ).toBe('Отклонена');
            expect(
                cards[3].querySelector('.submission-status.submission-status-withdrawn')?.textContent
            ).toBe('Отозвана');

            // Проверка типов операций и локальной даты создания
            expect(cards[0].querySelector('.submissions-list__type')?.textContent).toBe(
                'Новое событие'
            );
            expect(cards[1].querySelector('.submissions-list__type')?.textContent).toBe(
                'Правка события №42'
            );

            const firstDateEl = cards[0].querySelector('time.submissions-list__date');
            expect(firstDateEl).not.toBeNull();
            expect(firstDateEl.getAttribute('datetime')).toBe('2026-11-24T10:30:00Z');
            expect(firstDateEl.textContent.trim().length).toBeGreaterThan(0);

            // Проверка комментария модератора
            expect(cards[2].querySelector('.submissions-list__comment')?.textContent).toContain(
                'Не указан первоисточник'
            );

            // Кнопка «Отозвать» отображается ровно одна — только у заявки со статусом pending
            const withdrawButtons = listEl.querySelectorAll('[data-action="request-withdraw"]');
            expect(withdrawButtons).toHaveLength(1);
            expect(cards[0].querySelector('[data-action="request-withdraw"]')).not.toBeNull();

            expect(loadMoreBtn.hidden).toBe(true);
            expect(emptyEl.hidden).toBe(true);
        });

        it('выводит HTML-разметку в названии и комментарии строго текстом без инъекции DOM', async () => {
            const xssTitle = 'Событие <script>window.__xss=1</script><img src=x onerror=alert(1)>';
            const xssComment = '<b>Жирный</b><svg onload=alert(1)>';

            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(200, {
                    items: [
                        {
                            id: 77,
                            operation: 'create',
                            status: 'rejected',
                            event_id: null,
                            title: xssTitle,
                            created_at: '2026-11-25T10:00:00Z',
                            moderator_comment: xssComment,
                        },
                    ],
                    total: 1,
                    skip: 0,
                    limit: SUBMISSIONS_PAGE_SIZE,
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            const { listEl } = mountSubmissionsView();

            await vi.waitFor(() => {
                expect(listEl.querySelectorAll('.submissions-list__item')).toHaveLength(1);
            });

            expect(listEl.querySelector('script')).toBeNull();
            expect(listEl.querySelector('img')).toBeNull();
            expect(listEl.querySelector('b')).toBeNull();
            expect(listEl.querySelector('svg')).toBeNull();
            expect(window.__xss).toBeUndefined();

            const titleEl = listEl.querySelector('.submissions-list__title');
            expect(titleEl).not.toBeNull();
            expect(titleEl.textContent).toBe(xssTitle);

            const commentEl = listEl.querySelector('.submissions-list__comment');
            expect(commentEl).not.toBeNull();
            expect(commentEl.textContent).toContain(xssComment);
        });

        it('показывает пустое состояние при отсутствии заявок', async () => {
            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(200, {
                    items: [],
                    total: 0,
                    skip: 0,
                    limit: SUBMISSIONS_PAGE_SIZE,
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            const { listEl, emptyEl, loadMoreBtn } = mountSubmissionsView();

            await vi.waitFor(() => {
                expect(emptyEl.hidden).toBe(false);
            });

            expect(emptyEl.hasAttribute('hidden')).toBe(false);
            expect(emptyEl.textContent.trim().length).toBeGreaterThan(0);
            expect(listEl.children).toHaveLength(0);
            expect(loadMoreBtn.hidden).toBe(true);
        });
    });

    describe('фильтрация по статусу и кнопка «Показать ещё»', () => {
        it('фильтрует список через селект #submissions-status-filter и сбрасывает параметр status при выборе Все', async () => {
            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        items: [
                            { id: 1, operation: 'create', status: 'pending', title: 'Заявка 1' },
                            { id: 2, operation: 'create', status: 'approved', title: 'Заявка 2' },
                        ],
                        total: 2,
                        skip: 0,
                        limit: SUBMISSIONS_PAGE_SIZE,
                    })
                )
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        items: [
                            {
                                id: 2,
                                operation: 'create',
                                status: 'approved',
                                title: 'Одобренная заявка',
                            },
                        ],
                        total: 1,
                        skip: 0,
                        limit: SUBMISSIONS_PAGE_SIZE,
                    })
                )
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        items: [
                            { id: 1, operation: 'create', status: 'pending', title: 'Заявка 1' },
                            { id: 2, operation: 'create', status: 'approved', title: 'Заявка 2' },
                        ],
                        total: 2,
                        skip: 0,
                        limit: SUBMISSIONS_PAGE_SIZE,
                    })
                );
            vi.stubGlobal('fetch', mockFetch);

            const { filterSelect, listEl } = mountSubmissionsView();

            await vi.waitFor(() => {
                expect(listEl.querySelectorAll('.submissions-list__item')).toHaveLength(2);
            });

            // Выбор фильтра approved
            filterSelect.value = 'approved';
            filterSelect.dispatchEvent(new Event('change'));

            await vi.waitFor(() => {
                expect(mockFetch).toHaveBeenCalledTimes(2);
                expect(listEl.querySelectorAll('.submissions-list__item')).toHaveLength(1);
            });

            expect(mockFetch.mock.calls[1][0]).toBe(
                `/api/v1/submissions/me?skip=0&limit=${SUBMISSIONS_PAGE_SIZE}&status=approved`
            );
            expect(listEl.querySelector('.submissions-list__title')?.textContent).toBe(
                'Одобренная заявка'
            );

            // Сброс фильтра на «Все» (пустая строка)
            filterSelect.value = '';
            filterSelect.dispatchEvent(new Event('change'));

            await vi.waitFor(() => {
                expect(mockFetch).toHaveBeenCalledTimes(3);
                expect(listEl.querySelectorAll('.submissions-list__item')).toHaveLength(2);
            });

            expect(mockFetch.mock.calls[2][0]).toBe(
                `/api/v1/submissions/me?skip=0&limit=${SUBMISSIONS_PAGE_SIZE}`
            );
        });

        it('дозагружает следующую страницу по кнопке «Показать ещё» и скрывает ее после достижения total', async () => {
            const firstPageItems = Array.from({ length: SUBMISSIONS_PAGE_SIZE }, (_, idx) => ({
                id: idx + 1,
                operation: 'create',
                status: 'approved',
                title: `Событие #${idx + 1}`,
            }));
            const secondPageItems = Array.from({ length: 5 }, (_, idx) => ({
                id: SUBMISSIONS_PAGE_SIZE + idx + 1,
                operation: 'create',
                status: 'approved',
                title: `Событие #${SUBMISSIONS_PAGE_SIZE + idx + 1}`,
            }));

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        items: firstPageItems,
                        total: 25,
                        skip: 0,
                        limit: SUBMISSIONS_PAGE_SIZE,
                    })
                )
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        items: secondPageItems,
                        total: 25,
                        skip: SUBMISSIONS_PAGE_SIZE,
                        limit: SUBMISSIONS_PAGE_SIZE,
                    })
                );
            vi.stubGlobal('fetch', mockFetch);

            const { listEl, loadMoreBtn } = mountSubmissionsView();

            await vi.waitFor(() => {
                expect(listEl.querySelectorAll('.submissions-list__item')).toHaveLength(20);
            });

            expect(loadMoreBtn.hidden).toBe(false);
            expect(loadMoreBtn.disabled).toBe(false);

            loadMoreBtn.click();

            await vi.waitFor(() => {
                expect(listEl.querySelectorAll('.submissions-list__item')).toHaveLength(25);
            });

            expect(mockFetch).toHaveBeenCalledTimes(2);
            expect(mockFetch.mock.calls[1][0]).toBe(
                `/api/v1/submissions/me?skip=20&limit=${SUBMISSIONS_PAGE_SIZE}`
            );
            expect(loadMoreBtn.hidden).toBe(true);
        });

        it('передает активный фильтр status вместе со смещением skip при клике по «Показать ещё»', async () => {
            const pendingFirstPage = Array.from({ length: SUBMISSIONS_PAGE_SIZE }, (_, idx) => ({
                id: 200 + idx,
                operation: 'create',
                status: 'pending',
                title: `Ожидающая #${idx + 1}`,
            }));
            const pendingSecondPage = [
                { id: 300, operation: 'create', status: 'pending', title: 'Ожидающая #21' },
                { id: 301, operation: 'create', status: 'pending', title: 'Ожидающая #22' },
            ];

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        items: [],
                        total: 0,
                        skip: 0,
                        limit: SUBMISSIONS_PAGE_SIZE,
                    })
                )
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        items: pendingFirstPage,
                        total: 22,
                        skip: 0,
                        limit: SUBMISSIONS_PAGE_SIZE,
                    })
                )
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        items: pendingSecondPage,
                        total: 22,
                        skip: SUBMISSIONS_PAGE_SIZE,
                        limit: SUBMISSIONS_PAGE_SIZE,
                    })
                );
            vi.stubGlobal('fetch', mockFetch);

            const { filterSelect, listEl, loadMoreBtn, emptyEl } = mountSubmissionsView();

            await vi.waitFor(() => {
                expect(emptyEl.hidden).toBe(false);
            });

            filterSelect.value = 'pending';
            filterSelect.dispatchEvent(new Event('change'));

            await vi.waitFor(() => {
                expect(listEl.querySelectorAll('.submissions-list__item')).toHaveLength(20);
            });

            expect(loadMoreBtn.hidden).toBe(false);
            loadMoreBtn.click();

            await vi.waitFor(() => {
                expect(listEl.querySelectorAll('.submissions-list__item')).toHaveLength(22);
            });

            expect(mockFetch.mock.calls[2][0]).toBe(
                `/api/v1/submissions/me?skip=20&limit=${SUBMISSIONS_PAGE_SIZE}&status=pending`
            );
            expect(loadMoreBtn.hidden).toBe(true);
        });
    });

    describe('отзыв заявки в статусе pending', () => {
        it('показывает кнопки подтверждения и отмены и возвращает исходное состояние по клику на «Отмена»', async () => {
            const mockFetch = vi.fn().mockResolvedValueOnce(
                createJsonResponse(200, {
                    items: [
                        {
                            id: 101,
                            operation: 'create',
                            status: 'pending',
                            title: 'Кандидат на отзыв',
                        },
                    ],
                    total: 1,
                    skip: 0,
                    limit: SUBMISSIONS_PAGE_SIZE,
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            const { listEl } = mountSubmissionsView();

            await vi.waitFor(() => {
                expect(listEl.querySelectorAll('.submissions-list__item')).toHaveLength(1);
            });

            const withdrawBtn = listEl.querySelector('[data-action="request-withdraw"]');
            expect(withdrawBtn).not.toBeNull();
            withdrawBtn.click();

            const confirmBtn = listEl.querySelector('[data-action="confirm-withdraw"]');
            const cancelBtn = listEl.querySelector('[data-action="cancel-withdraw"]');
            expect(confirmBtn).not.toBeNull();
            expect(cancelBtn).not.toBeNull();
            expect(mockFetch).toHaveBeenCalledTimes(1);

            cancelBtn.click();

            expect(listEl.querySelector('[data-action="confirm-withdraw"]')).toBeNull();
            expect(listEl.querySelector('[data-action="cancel-withdraw"]')).toBeNull();
            expect(listEl.querySelector('[data-action="request-withdraw"]')).not.toBeNull();
            expect(mockFetch).toHaveBeenCalledTimes(1);
        });

        it('обновляет статус карточки на withdrawn в режиме «Все статусы» после подтверждения отзыва', async () => {
            const pendingItem = {
                id: 101,
                operation: 'create',
                status: 'pending',
                event_id: null,
                title: 'Заявка на отзыв в общем списке',
                created_at: '2026-11-25T11:00:00Z',
            };

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        items: [pendingItem],
                        total: 1,
                        skip: 0,
                        limit: SUBMISSIONS_PAGE_SIZE,
                    })
                )
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        ...pendingItem,
                        status: 'withdrawn',
                    })
                );
            vi.stubGlobal('fetch', mockFetch);

            const { listEl } = mountSubmissionsView();

            await vi.waitFor(() => {
                expect(listEl.querySelectorAll('.submissions-list__item')).toHaveLength(1);
            });

            listEl.querySelector('[data-action="request-withdraw"]').click();
            listEl.querySelector('[data-action="confirm-withdraw"]').click();

            await vi.waitFor(() => {
                expect(
                    listEl.querySelector('.submission-status.submission-status-withdrawn')
                ).not.toBeNull();
            });

            expect(mockFetch).toHaveBeenCalledTimes(2);
            expect(mockFetch.mock.calls[1][0]).toBe('/api/v1/submissions/101/withdraw');
            expect(mockFetch.mock.calls[1][1]?.method).toBe('POST');

            expect(listEl.querySelectorAll('.submissions-list__item')).toHaveLength(1);
            expect(
                listEl.querySelector('.submission-status.submission-status-withdrawn')?.textContent
            ).toBe('Отозвана');
            expect(listEl.querySelector('[data-action="request-withdraw"]')).toBeNull();
            expect(listEl.querySelector('.submissions-list__actions')).toBeNull();
        });

        it('удаляет отозванную заявку из списка и показывает пустое состояние при активном фильтре pending', async () => {
            const pendingItem = {
                id: 101,
                operation: 'create',
                status: 'pending',
                event_id: null,
                title: 'Единственная заявка pending',
                created_at: '2026-11-25T11:00:00Z',
            };

            const approvedItem = {
                id: 102,
                operation: 'create',
                status: 'approved',
                event_id: null,
                title: 'Одобренная заявка',
                created_at: '2026-11-24T10:00:00Z',
            };

            const mockFetch = vi
                .fn()
                // 1. Первичная загрузка всех заявок
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        items: [pendingItem, approvedItem],
                        total: 2,
                        skip: 0,
                        limit: SUBMISSIONS_PAGE_SIZE,
                    })
                )
                // 2. Загрузка по фильтру status=pending
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        items: [pendingItem],
                        total: 1,
                        skip: 0,
                        limit: SUBMISSIONS_PAGE_SIZE,
                    })
                )
                // 3. Подтверждение отзыва POST /api/v1/submissions/101/withdraw
                .mockResolvedValueOnce(
                    createJsonResponse(200, {
                        ...pendingItem,
                        status: 'withdrawn',
                    })
                );
            vi.stubGlobal('fetch', mockFetch);

            const { filterSelect, listEl, emptyEl } = mountSubmissionsView();

            await vi.waitFor(() => {
                expect(listEl.querySelectorAll('.submissions-list__item')).toHaveLength(2);
            });

            filterSelect.value = 'pending';
            filterSelect.dispatchEvent(new Event('change'));

            await vi.waitFor(() => {
                expect(mockFetch).toHaveBeenCalledTimes(2);
                expect(listEl.querySelectorAll('.submissions-list__item')).toHaveLength(1);
                expect(listEl.querySelector('[data-action="request-withdraw"]')).not.toBeNull();
            });

            listEl.querySelector('[data-action="request-withdraw"]').click();
            listEl.querySelector('[data-action="confirm-withdraw"]').click();

            await vi.waitFor(() => {
                expect(emptyEl.hidden).toBe(false);
            });

            expect(mockFetch).toHaveBeenCalledTimes(3);
            expect(mockFetch.mock.calls[2][0]).toBe('/api/v1/submissions/101/withdraw');
            expect(listEl.querySelectorAll('.submissions-list__item')).toHaveLength(0);
            expect(emptyEl.hasAttribute('hidden')).toBe(false);
        });
    });

    describe('жизненный цикл unmount и обработка ошибок', () => {
        it('прерывает активный сетевой запрос через AbortController при вызове unmount()', () => {
            /** @type {AbortSignal | null} */
            let capturedSignal = null;

            const mockFetch = vi.fn().mockImplementation((_url, options) => {
                capturedSignal = options?.signal || null;
                return new Promise(() => {});
            });
            vi.stubGlobal('fetch', mockFetch);

            mountSubmissionsView();

            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(capturedSignal).not.toBeNull();
            expect(capturedSignal.aborted).toBe(false);

            activeView.unmount();
            activeView = null;

            expect(capturedSignal.aborted).toBe(true);
        });

        it('перенаправляет на /login?next=%2Fsubmissions при получении HTTP 401 и отказе обновления токена', async () => {
            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(401, { detail: 'Token expired' }))
                .mockResolvedValueOnce(
                    createJsonResponse(403, { detail: 'Refresh token revoked' })
                );
            vi.stubGlobal('fetch', mockFetch);

            const replaceStateSpy = vi.spyOn(window.history, 'replaceState');

            mountSubmissionsView();

            await vi.waitFor(() => {
                expect(window.location.pathname).toBe('/login');
            });

            expect(replaceStateSpy).toHaveBeenCalledWith(
                null,
                '',
                '/login?next=%2Fsubmissions'
            );
            expect(window.location.search).toBe('?next=%2Fsubmissions');
        });
    });
});
