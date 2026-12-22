// @vitest-environment happy-dom

/**
 * Модульные DOM-тесты представлений создания и правки исторических событий
 * (frontend/js/views/create_event.js).
 *
 * Выполняются в виртуальной среде happy-dom с использованием фреймворка Vitest.
 * Проверяют структуру формы, динамическое управление медиа-вложениями (до 20 элементов),
 * атрибуты maxLength полей ввода из констант ядра, клиентскую предвалидацию ссылок,
 * валидацию соотношения дат, сквозную отправку заявок на /api/v1/submissions/,
 * обработку кодов 201, 401, 403, 404, 409 и 422, режим правки renderEditEvent()
 * с дифференциальным вычислением изменений и сохранением base_updated_at,
 * а также круговое преобразование дат formatDateTimeInput / parseDateTimeInput.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    formatDateTimeInput,
    parseDateTimeInput,
    renderCreateEvent,
    renderEditEvent,
} from '../../frontend/js/views/create_event.js';
import {
    MEDIA_TITLE_MAX_LENGTH,
    MEDIA_URL_MAX_LENGTH,
    TIMELINE_MAX_TIMESTAMP,
    TIMELINE_MIN_TIMESTAMP,
} from '../../frontend/js/timeline/constants.js';
import { clearSession, setSession } from '../../frontend/js/services/session.js';
import { civilToTimestamp } from '../../frontend/js/timeline/calendar.js';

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

describe('Представления создания и правки исторического события (create_event.js)', () => {
    let container;
    let view;

    /**
     * Размонтирует текущее активное представление (если оно есть) и монтирует новое.
     *
     * @param {{ html: string, mount: (el: HTMLElement) => void, unmount: () => void }} nextView
     * @returns {void}
     */
    function mountView(nextView) {
        if (view && typeof view.unmount === 'function') {
            view.unmount();
        }
        view = nextView;
        container.innerHTML = view.html;
        view.mount(container);
    }

    beforeEach(() => {
        vi.clearAllMocks();
        clearSession();

        setSession({
            accessToken: 'jwt-create-event-1',
            expiresIn: 900,
            user: {
                id: 10,
                email: 'artur@example.com',
                display_name: 'Артур',
                role: 'user',
            },
        });

        window.history.replaceState(null, '', '/events/new');
        container = document.createElement('div');
        document.body.appendChild(container);
        view = renderCreateEvent();
    });

    afterEach(() => {
        if (view && typeof view.unmount === 'function') {
            view.unmount();
            view = null;
        }
        if (container && container.parentNode) {
            container.parentNode.removeChild(container);
        }
        clearSession();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    describe('Контракт представления и базовая разметка', () => {
        it('возвращает объект со свойствами html, mount и unmount', () => {
            expect(view).toBeDefined();
            expect(typeof view.html).toBe('string');
            expect(typeof view.mount).toBe('function');
            expect(typeof view.unmount).toBe('function');
        });

        it('монтирует форму и все обязательные элементы управления в контейнер', () => {
            container.innerHTML = view.html;
            view.mount(container);

            expect(container.querySelector('#create-event-form')).not.toBeNull();
            expect(container.querySelector('#event-title')).not.toBeNull();
            expect(container.querySelector('#event-start-date')).not.toBeNull();
            expect(container.querySelector('#event-end-date')).not.toBeNull();
            expect(container.querySelector('#event-category')).not.toBeNull();
            expect(container.querySelector('#event-rank')).not.toBeNull();
            expect(container.querySelector('#event-countries-picker')).not.toBeNull();
            expect(container.querySelector('#event-countries-error')).not.toBeNull();
            expect(container.querySelector('#event-description-editor-container')).not.toBeNull();
            expect(container.querySelector('#event-media-section')).not.toBeNull();
            expect(container.querySelector('#submit-event-btn')).not.toBeNull();
        });
    });

    describe('Динамический список медиа-вложений', () => {
        it('инициализирует пустой список и добавляет строку при нажатии кнопки добавления', () => {
            container.innerHTML = view.html;
            view.mount(container);

            const mediaList = container.querySelector('#event-media-list');
            const addBtn = container.querySelector('#add-media-btn');
            const counter = container.querySelector('#media-counter');

            expect(mediaList.children.length).toBe(0);
            expect(counter.textContent).toBe('0 / 20');

            addBtn.click();

            expect(mediaList.children.length).toBe(1);
            expect(counter.textContent).toBe('1 / 20');

            const mediaRow = mediaList.querySelector('.form-media-item');
            expect(mediaRow).not.toBeNull();
            expect(mediaRow.querySelector('.form-media-type')).not.toBeNull();
            expect(mediaRow.querySelector('.form-media-url')).not.toBeNull();
            expect(mediaRow.querySelector('.form-media-title')).not.toBeNull();
            expect(mediaRow.querySelector('.form-media-remove-btn')).not.toBeNull();
        });

        it('устанавливает атрибуты maxLength для полей url и title строго из констант ядра', () => {
            container.innerHTML = view.html;
            view.mount(container);

            const addBtn = container.querySelector('#add-media-btn');
            addBtn.click();

            const mediaRow = container.querySelector('.form-media-item');
            const urlInput = mediaRow.querySelector('.form-media-url');
            const titleInput = mediaRow.querySelector('.form-media-title');

            expect(urlInput.maxLength).toBe(MEDIA_URL_MAX_LENGTH);
            expect(urlInput.maxLength).toBe(2048);
            expect(titleInput.maxLength).toBe(MEDIA_TITLE_MAX_LENGTH);
            expect(titleInput.maxLength).toBe(255);
        });

        it('блокирует добавление свыше 20 элементов медиа-вложений', () => {
            container.innerHTML = view.html;
            view.mount(container);

            const addBtn = container.querySelector('#add-media-btn');
            const mediaList = container.querySelector('#event-media-list');
            const counter = container.querySelector('#media-counter');

            for (let i = 0; i < 20; i++) {
                addBtn.click();
            }

            expect(mediaList.children.length).toBe(20);
            expect(counter.textContent).toBe('20 / 20');
            expect(addBtn.disabled).toBe(true);

            addBtn.click();
            expect(mediaList.children.length).toBe(20);
        });

        it('удаляет выбранную строку медиа и уменьшает счетчик', () => {
            container.innerHTML = view.html;
            view.mount(container);

            const addBtn = container.querySelector('#add-media-btn');
            const mediaList = container.querySelector('#event-media-list');
            const counter = container.querySelector('#media-counter');

            addBtn.click();
            addBtn.click();
            expect(mediaList.children.length).toBe(2);
            expect(counter.textContent).toBe('2 / 20');

            const firstRemoveBtn = mediaList.querySelector('.form-media-remove-btn');
            firstRemoveBtn.click();

            expect(mediaList.children.length).toBe(1);
            expect(counter.textContent).toBe('1 / 20');
            expect(addBtn.disabled).toBe(false);
        });
    });

    describe('Предварительная клиентская проверка URL медиа', () => {
        it('выводит подтверждение для валидного доверенного адреса встраивания видео', () => {
            container.innerHTML = view.html;
            view.mount(container);

            const addBtn = container.querySelector('#add-media-btn');
            addBtn.click();

            const mediaRow = container.querySelector('.form-media-item');
            const typeSelect = mediaRow.querySelector('.form-media-type');
            const urlInput = mediaRow.querySelector('.form-media-url');
            const hint = mediaRow.querySelector('.form-media-hint');

            typeSelect.value = 'video';
            typeSelect.dispatchEvent(new Event('change'));

            urlInput.value = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
            urlInput.dispatchEvent(new Event('input'));

            expect(hint.classList.contains('is-visible')).toBe(true);
            expect(hint.classList.contains('media-hint-success')).toBe(true);
            expect(hint.classList.contains('media-hint-error')).toBe(false);
            expect(hint.textContent).toBe('Доверенный адрес встраивания видео');
        });

        it('выводит отрицательную подсказку с ошибкой для чужого домена с подстрокой youtube.com в пути', () => {
            container.innerHTML = view.html;
            view.mount(container);

            const addBtn = container.querySelector('#add-media-btn');
            addBtn.click();

            const mediaRow = container.querySelector('.form-media-item');
            const typeSelect = mediaRow.querySelector('.form-media-type');
            const urlInput = mediaRow.querySelector('.form-media-url');
            const hint = mediaRow.querySelector('.form-media-hint');

            typeSelect.value = 'video';
            typeSelect.dispatchEvent(new Event('change'));

            urlInput.value = 'https://evil-site.com/media/youtube.com/watch?v=dQw4w9WgXcQ';
            urlInput.dispatchEvent(new Event('input'));

            expect(hint.classList.contains('is-visible')).toBe(true);
            expect(hint.classList.contains('media-hint-error')).toBe(true);
            expect(hint.textContent).toContain('не поддерживается');
        });

        it('выводит предупреждение при вводе недопустимого или неподдерживаемого видео-хоста', () => {
            container.innerHTML = view.html;
            view.mount(container);

            const addBtn = container.querySelector('#add-media-btn');
            addBtn.click();

            const mediaRow = container.querySelector('.form-media-item');
            const typeSelect = mediaRow.querySelector('.form-media-type');
            const urlInput = mediaRow.querySelector('.form-media-url');
            const hint = mediaRow.querySelector('.form-media-hint');

            typeSelect.value = 'video';
            typeSelect.dispatchEvent(new Event('change'));

            urlInput.value = 'https://evil-site.com/video';
            urlInput.dispatchEvent(new Event('input'));

            expect(hint.classList.contains('is-visible')).toBe(true);
            expect(hint.classList.contains('media-hint-error')).toBe(true);
            expect(hint.textContent).toContain('не поддерживается');
        });
    });

    describe('Валидация хронологических дат', () => {
        it('предотвращает сетевой запрос и выводит ошибку, если дата окончания меньше начальной', async () => {
            const mockFetch = vi.fn();
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'Битва при реке';
            container.querySelector('#event-start-date').value = '1000';
            container.querySelector('#event-end-date').value = '500';
            container.querySelector('#event-category').value = 'politics';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            await Promise.resolve();

            expect(mockFetch).not.toHaveBeenCalled();

            const endDateError = container.querySelector('#event-end-date-error');
            expect(endDateError.classList.contains('is-visible')).toBe(true);
            expect(endDateError.textContent).toBe('Конечная дата не может предшествовать начальной');
        });
    });

    describe('Ввод и валидация дат в формате ДД.ММ.ГГГГ ЧЧ:ММ:СС', () => {
        it('успешно парсит полную дату со временем и отправляет секунды Unix на /api/v1/submissions/', async () => {
            const mockFetch = vi.fn().mockResolvedValue(
                createJsonResponse(201, {
                    id: 101,
                    status: 'pending',
                    title: 'Событие с точным временем',
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'Встреча в верхах';
            container.querySelector('#event-start-date').value = '25.10.2026 14:30:00';
            container.querySelector('#event-end-date').value = '25.10.2026 18:00:00';
            container.querySelector('#event-category').value = 'politics';
            container.querySelector('#event-rank').value = 'hour';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            await vi.waitFor(() => {
                expect(mockFetch).toHaveBeenCalledTimes(1);
            });

            const callArgs = mockFetch.mock.calls[0];
            expect(callArgs[0]).toBe('/api/v1/submissions/');
            expect(callArgs[1].method).toBe('POST');
            expect(getHeaderCaseInsensitive(callArgs[1].headers, 'authorization')).toBe(
                'Bearer jwt-create-event-1'
            );

            const sentBody = JSON.parse(callArgs[1].body);
            expect(sentBody.start_date).toBe(1792938600);
            expect(sentBody.end_date).toBe(1792951200);
        });

        it('успешно парсит дату без указания времени с подстановкой 00:00:00', async () => {
            const mockFetch = vi.fn().mockResolvedValue(
                createJsonResponse(201, {
                    id: 102,
                    status: 'pending',
                    title: 'Новогоднее событие',
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'Новый год';
            container.querySelector('#event-start-date').value = '01.01.2026';
            container.querySelector('#event-category').value = 'culture';
            container.querySelector('#event-rank').value = 'day';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            await vi.waitFor(() => {
                expect(mockFetch).toHaveBeenCalledTimes(1);
            });

            expect(mockFetch.mock.calls[0][0]).toBe('/api/v1/submissions/');
            const sentBody = JSON.parse(mockFetch.mock.calls[0][1].body);
            expect(sentBody.start_date).toBe(1767225600);
            expect(sentBody.end_date).toBeNull();
        });

        it('отклоняет некорректный текстовый формат даты и блокирует отправку', async () => {
            const mockFetch = vi.fn();
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'Событие с ошибкой';
            container.querySelector('#event-start-date').value = 'неправильная-дата';
            container.querySelector('#event-category').value = 'science';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            await Promise.resolve();

            expect(mockFetch).not.toHaveBeenCalled();

            const startDateError = container.querySelector('#event-start-date-error');
            expect(startDateError.classList.contains('is-visible')).toBe(true);
            expect(startDateError.textContent).toContain('Неверный формат даты');
        });

        it('отклоняет несуществующую календарную дату и блокирует сетевой запрос', async () => {
            const mockFetch = vi.fn();
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'Несуществующий день';
            container.querySelector('#event-start-date').value = '31.02.2026 12:00:00';
            container.querySelector('#event-category').value = 'science';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            await Promise.resolve();

            expect(mockFetch).not.toHaveBeenCalled();

            const startDateError = container.querySelector('#event-start-date-error');
            expect(startDateError.classList.contains('is-visible')).toBe(true);
            expect(startDateError.textContent).toContain('Неверный формат даты');
        });

        it('проверяет хронологический порядок при вводе форматированных дат со временем', async () => {
            const mockFetch = vi.fn();
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'Инвертированные даты';
            container.querySelector('#event-start-date').value = '25.10.2026 18:00:00';
            container.querySelector('#event-end-date').value = '25.10.2026 14:00:00';
            container.querySelector('#event-category').value = 'culture';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            await Promise.resolve();

            expect(mockFetch).not.toHaveBeenCalled();

            const endDateError = container.querySelector('#event-end-date-error');
            expect(endDateError.classList.contains('is-visible')).toBe(true);
            expect(endDateError.textContent).toBe('Конечная дата не может предшествовать начальной');
        });
    });

    describe('Успешная отправка заявки на модерацию', () => {
        it('отправляет POST-запрос на /api/v1/submissions/ с Authorization и выводит номер заявки со ссылкой на /submissions', async () => {
            const mockFetch = vi.fn().mockResolvedValue(
                createJsonResponse(201, {
                    id: 42,
                    status: 'pending',
                    title: 'Основание города',
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'Основание города';
            container.querySelector('#event-start-date').value = '1000';
            container.querySelector('#event-end-date').value = '1050';
            container.querySelector('#event-category').value = 'culture';
            container.querySelector('#event-rank').value = 'year';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

            const statusMsg = container.querySelector('#form-status-message');
            await vi.waitFor(() => {
                expect(statusMsg.classList.contains('is-visible')).toBe(true);
            });

            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(mockFetch.mock.calls[0][0]).toBe('/api/v1/submissions/');
            expect(mockFetch.mock.calls[0][1].method).toBe('POST');
            expect(
                getHeaderCaseInsensitive(mockFetch.mock.calls[0][1].headers, 'authorization')
            ).toBe('Bearer jwt-create-event-1');

            const sentPayload = JSON.parse(mockFetch.mock.calls[0][1].body);
            expect(sentPayload).toEqual({
                title: 'Основание города',
                start_date: 1000,
                end_date: 1050,
                category: 'culture',
                rank: 'year',
                country_codes: ['RU'],
                description: null,
                media_payload: null,
            });

            expect(statusMsg.classList.contains('form-status-success')).toBe(true);
            expect(statusMsg.textContent).toContain('Заявка №42 отправлена на модерацию');
            expect(statusMsg.querySelector('a[href="/submissions"][data-link]')).not.toBeNull();
        });

        it('отправляет несколько выбранных стран в поле country_codes при создании заявки', async () => {
            const mockFetch = vi.fn().mockResolvedValue(
                createJsonResponse(201, {
                    id: 43,
                    status: 'pending',
                    title: 'Событие нескольких стран',
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            container.querySelector('#event-title').value = 'Событие нескольких стран';
            container.querySelector('#event-start-date').value = '1000';
            container.querySelector('#event-category').value = 'culture';
            container.querySelector('#event-rank').value = 'year';

            const pickerRoot = container.querySelector('#event-countries-picker');
            const searchInput = pickerRoot.querySelector('input');
            expect(searchInput).not.toBeNull();

            searchInput.focus();
            searchInput.value = 'xa';
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));

            const xaCheckbox = container.querySelector('input[type="checkbox"][data-country-code="XA"]');
            expect(xaCheckbox).not.toBeNull();
            xaCheckbox.click();

            const form = container.querySelector('#create-event-form');
            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

            await vi.waitFor(() => {
                expect(mockFetch).toHaveBeenCalledTimes(1);
            });

            const sentPayload = JSON.parse(mockFetch.mock.calls[0][1].body);
            expect(sentPayload.country_codes).toEqual(['RU', 'XA']);
        });
    });

    describe('Обработка серверных ошибок', () => {
        it('отображает общее сообщение об ошибке при сетевом сбое', async () => {
            const mockFetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'Событие';
            container.querySelector('#event-start-date').value = '2000';
            container.querySelector('#event-category').value = 'science';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

            const statusMsg = container.querySelector('#form-status-message');
            await vi.waitFor(() => {
                expect(statusMsg.classList.contains('is-visible')).toBe(true);
            });

            expect(statusMsg.classList.contains('form-status-error')).toBe(true);
            expect(statusMsg.textContent).toContain('Failed to fetch');
        });

        it('перенаправляет на /login?next=%2Fevents%2Fnew при HTTP 401 и выводит ошибку прав при HTTP 403', async () => {
            // 1. Проверка для статуса 401 с отказом обновления токена
            const mockFetch401 = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(401, { detail: 'Unauthorized' }))
                .mockResolvedValueOnce(createJsonResponse(403, { detail: 'Refresh denied' }));
            vi.stubGlobal('fetch', mockFetch401);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'Закрытое событие 401';
            container.querySelector('#event-start-date').value = '2000';
            container.querySelector('#event-category').value = 'economy';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

            await vi.waitFor(() => {
                expect(window.location.pathname).toBe('/login');
            });

            expect(window.location.search).toBe('?next=%2Fevents%2Fnew');

            // 2. Проверка для статуса 403 при активной сессии
            window.history.replaceState(null, '', '/events/new');
            setSession({
                accessToken: 'jwt-create-event-2',
                expiresIn: 900,
                user: { id: 10, email: 'artur@example.com', role: 'user' },
            });

            const mockFetch403 = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(403, { detail: 'Forbidden' }));
            vi.stubGlobal('fetch', mockFetch403);

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

            const statusMsg = container.querySelector('#form-status-message');
            await vi.waitFor(() => {
                expect(statusMsg.classList.contains('is-visible')).toBe(true);
            });

            expect(statusMsg.classList.contains('form-status-warning')).toBe(true);
            expect(statusMsg.textContent).toBe('Недостаточно прав для выполнения этого действия.');
        });

        it('распределяет ошибки валидации 422 по полю title с классом is-visible', async () => {
            const mockFetch = vi.fn().mockResolvedValue(
                createJsonResponse(422, {
                    detail: [{ loc: ['body', 'title'], msg: 'Слишком короткий заголовок' }],
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'А';
            container.querySelector('#event-start-date').value = '100';
            container.querySelector('#event-category').value = 'politics';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

            const titleError = container.querySelector('#event-title-error');
            await vi.waitFor(() => {
                expect(titleError.classList.contains('is-visible')).toBe(true);
            });

            expect(titleError.textContent).toBe('Слишком короткий заголовок');
        });

        it('распределяет ошибки валидации 422 для country_codes и country_codes.0 в #event-countries-error', async () => {
            const mockFetch = vi.fn().mockResolvedValue(
                createJsonResponse(422, {
                    detail: [
                        { loc: ['body', 'country_codes'], msg: 'Выберите хотя бы одну страну' },
                    ],
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'Событие без страны';
            container.querySelector('#event-start-date').value = '100';
            container.querySelector('#event-category').value = 'politics';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

            const countriesError = container.querySelector('#event-countries-error');
            await vi.waitFor(() => {
                expect(countriesError.classList.contains('is-visible')).toBe(true);
            });

            expect(countriesError.textContent).toBe('Выберите хотя бы одну страну');
        });

        it('транслирует индекс media_payload.0.title во вторую физическую строку при пустой первой строке', async () => {
            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'Корректное название события';
            container.querySelector('#event-start-date').value = '1000';
            container.querySelector('#event-category').value = 'science';

            const addBtn = container.querySelector('#add-media-btn');
            addBtn.click();
            addBtn.click();

            const mediaRows = container.querySelectorAll('.form-media-item');
            expect(mediaRows.length).toBe(2);

            // Первая строка оставляется пустой и в полезную нагрузку не попадает
            mediaRows[0].querySelector('.form-media-url').value = '';
            mediaRows[0].querySelector('.form-media-title').value = '';

            // Вторая строка заполняется и становится элементом полезной нагрузки с индексом 0
            mediaRows[1].querySelector('.form-media-type').value = 'video';
            mediaRows[1].querySelector('.form-media-url').value =
                'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
            mediaRows[1].querySelector('.form-media-title').value = 'Вторая подпись';

            const mockFetch = vi.fn().mockResolvedValue(
                createJsonResponse(422, {
                    detail: [
                        { loc: ['body', 'media_payload', 0, 'title'], msg: 'Ошибка подписи медиа' },
                    ],
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

            const row1Error = mediaRows[1].querySelector('.form-media-item-error');
            await vi.waitFor(() => {
                expect(row1Error.classList.contains('is-visible')).toBe(true);
            });

            // Проверка, что первая физическая строка не получила ошибку
            const row0Error = mediaRows[0].querySelector('.form-media-item-error');
            expect(row0Error.classList.contains('is-visible')).toBe(false);

            // Проверка, что ошибка оттранслировалась во вторую физическую строку формы
            expect(row1Error.textContent).toBe('Ошибка подписи медиа');
            expect(row1Error.dataset.errorField).toBe('title');

            // Заголовок события не должен быть затронут
            const titleError = container.querySelector('#event-title-error');
            expect(titleError.classList.contains('is-visible')).toBe(false);
            expect(titleError.textContent).toBe('');
        });

        it('выводит нераспознанные ошибки 422 в блок статуса вместе с полным путем loc и классом is-visible', async () => {
            const mockFetch = vi.fn().mockResolvedValue(
                createJsonResponse(422, {
                    detail: [
                        {
                            loc: ['body', 'custom_section', 'subfield'],
                            msg: 'Неизвестная ошибка схемы',
                        },
                    ],
                })
            );
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'Событие с неизвестной ошибкой';
            container.querySelector('#event-start-date').value = '1000';
            container.querySelector('#event-category').value = 'science';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

            const statusMsg = container.querySelector('#form-status-message');
            await vi.waitFor(() => {
                expect(statusMsg.classList.contains('is-visible')).toBe(true);
            });

            expect(statusMsg.classList.contains('form-status-error')).toBe(true);
            expect(statusMsg.textContent).toContain(
                'body.custom_section.subfield: Неизвестная ошибка схемы'
            );
        });
    });

    describe('Размонтирование представления unmount', () => {
        it('уничтожает редактор Markdown и деактивирует слушатели событий', () => {
            const mockFetch = vi.fn();
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            const addBtn = container.querySelector('#add-media-btn');
            const editorContainer = container.querySelector('#event-description-editor-container');

            expect(editorContainer.querySelector('.markdown-editor')).not.toBeNull();

            view.unmount();

            expect(editorContainer.querySelector('.markdown-editor')).toBeNull();

            addBtn.click();
            expect(container.querySelectorAll('.form-media-item').length).toBe(0);

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            expect(mockFetch).not.toHaveBeenCalled();
        });
    });

    describe('Режим правки события renderEditEvent()', () => {
        const sampleEventPayload = {
            id: 55,
            title: 'Основание Санкт-Петербурга',
            start_date: -8413017600,
            end_date: -8412931200,
            category: 'politics',
            rank: 'day',
            country_codes: ['DE', 'RU'],
            description: 'Подробное описание в **Markdown**',
            updated_at: '2026-11-26T04:15:30.123456Z',
            media_payload: [
                {
                    media_type: 'image',
                    url: 'https://example.org/spb.jpg',
                    title: 'Гравюра',
                    provider: null,
                    embed_url: null,
                },
                {
                    media_type: 'video',
                    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
                    title: 'Видео',
                    provider: 'youtube',
                    embed_url: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
                },
            ],
        };

        it('загружает данные события по id из URL и заполняет все поля формы и строки медиа', async () => {
            window.history.replaceState(null, '', '/events/edit?id=55');

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(200, sampleEventPayload));
            vi.stubGlobal('fetch', mockFetch);

            mountView(renderEditEvent());

            await vi.waitFor(() => {
                expect(container.querySelector('#event-title').value).toBe(
                    'Основание Санкт-Петербурга'
                );
            });

            expect(mockFetch).toHaveBeenCalledTimes(1);
            expect(mockFetch.mock.calls[0][0]).toBe('/api/v1/events/55');

            expect(container.querySelector('#event-start-date').value).toBe(
                formatDateTimeInput(-8413017600)
            );
            expect(container.querySelector('#event-end-date').value).toBe(
                formatDateTimeInput(-8412931200)
            );
            expect(container.querySelector('#event-category').value).toBe('politics');
            expect(container.querySelector('#event-rank').value).toBe('day');

            const editorTextarea = container.querySelector(
                '#event-description-editor-container .markdown-editor-textarea'
            );
            expect(editorTextarea).not.toBeNull();
            expect(editorTextarea.value).toBe('Подробное описание в **Markdown**');

            const mediaRows = container.querySelectorAll('#event-media-list .form-media-item');
            expect(mediaRows).toHaveLength(2);
            expect(mediaRows[0].querySelector('.form-media-type').value).toBe('image');
            expect(mediaRows[0].querySelector('.form-media-url').value).toBe(
                'https://example.org/spb.jpg'
            );
            expect(mediaRows[0].querySelector('.form-media-title').value).toBe('Гравюра');

            expect(mediaRows[1].querySelector('.form-media-type').value).toBe('video');
            expect(mediaRows[1].querySelector('.form-media-url').value).toBe(
                'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
            );
            expect(mediaRows[1].querySelector('.form-media-title').value).toBe('Видео');
        });

        it('не отправляет сетевой запрос при отправке формы без изменений и выводит Изменений нет', async () => {
            window.history.replaceState(null, '', '/events/edit?id=55');

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(200, sampleEventPayload));
            vi.stubGlobal('fetch', mockFetch);

            mountView(renderEditEvent());

            await vi.waitFor(() => {
                expect(container.querySelector('#event-title').value).toBe(
                    'Основание Санкт-Петербурга'
                );
            });

            const form = container.querySelector('#create-event-form');
            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            await Promise.resolve();

            // Выполнялся только начальный GET /api/v1/events/55
            expect(mockFetch).toHaveBeenCalledTimes(1);

            const statusMsg = container.querySelector('#form-status-message');
            expect(statusMsg.classList.contains('is-visible')).toBe(true);
            expect(statusMsg.textContent).toBe('Изменений нет');
        });

        it('отправляет только измененные поля и точную исходную строку base_updated_at с микросекундами', async () => {
            window.history.replaceState(null, '', '/events/edit?id=55');

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(200, sampleEventPayload))
                .mockResolvedValueOnce(
                    createJsonResponse(201, {
                        id: 88,
                        status: 'pending',
                        operation: 'update',
                        event_id: 55,
                    })
                );
            vi.stubGlobal('fetch', mockFetch);

            mountView(renderEditEvent());

            await vi.waitFor(() => {
                expect(container.querySelector('#event-title').value).toBe(
                    'Основание Санкт-Петербурга'
                );
            });

            // Изменяем только заголовок и описание; остальные поля остаются прежними
            container.querySelector('#event-title').value = 'Основание города на Неве';
            const editorTextarea = container.querySelector(
                '#event-description-editor-container .markdown-editor-textarea'
            );
            editorTextarea.value = 'Обновлённый текст';
            editorTextarea.dispatchEvent(new Event('input'));

            const form = container.querySelector('#create-event-form');
            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

            const statusMsg = container.querySelector('#form-status-message');
            await vi.waitFor(() => {
                expect(statusMsg.classList.contains('is-visible')).toBe(true);
            });

            expect(mockFetch).toHaveBeenCalledTimes(2);
            expect(mockFetch.mock.calls[1][0]).toBe('/api/v1/events/55/submissions');
            expect(mockFetch.mock.calls[1][1].method).toBe('POST');

            const sentBody = JSON.parse(mockFetch.mock.calls[1][1].body);
            expect(sentBody).toEqual({
                title: 'Основание города на Неве',
                description: 'Обновлённый текст',
                base_updated_at: '2026-11-26T04:15:30.123456Z',
            });

            // Неизмененные поля не включаются в дифференциальную заявку
            expect('start_date' in sentBody).toBe(false);
            expect('end_date' in sentBody).toBe(false);
            expect('category' in sentBody).toBe(false);
            expect('rank' in sentBody).toBe(false);
            expect('country_codes' in sentBody).toBe(false);
            expect('media_payload' in sentBody).toBe(false);
            expect(sentBody.base_updated_at).toBe('2026-11-26T04:15:30.123456Z');

            expect(statusMsg.classList.contains('form-status-success')).toBe(true);
            expect(statusMsg.textContent).toContain('Заявка №88 отправлена на модерацию');
            expect(statusMsg.querySelector('a[href="/submissions"][data-link]')).not.toBeNull();
        });

        it('включает country_codes в дифференциальную правку при добавлении или удалении страны', async () => {
            window.history.replaceState(null, '', '/events/edit?id=55');

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(200, sampleEventPayload))
                .mockResolvedValueOnce(
                    createJsonResponse(201, {
                        id: 89,
                        status: 'pending',
                        operation: 'update',
                        event_id: 55,
                    })
                );
            vi.stubGlobal('fetch', mockFetch);

            mountView(renderEditEvent());

            await vi.waitFor(() => {
                expect(container.querySelector('#event-title').value).toBe(
                    'Основание Санкт-Петербурга'
                );
            });

            const pickerRoot = container.querySelector('#event-countries-picker');
            const searchInput = pickerRoot.querySelector('input');
            expect(searchInput).not.toBeNull();

            searchInput.focus();
            searchInput.value = 'xa';
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));

            const xaCheckbox = container.querySelector('input[type="checkbox"][data-country-code="XA"]');
            expect(xaCheckbox).not.toBeNull();
            xaCheckbox.click();

            const form = container.querySelector('#create-event-form');
            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

            await vi.waitFor(() => {
                expect(mockFetch).toHaveBeenCalledTimes(2);
            });

            expect(mockFetch.mock.calls[1][0]).toBe('/api/v1/events/55/submissions');
            expect(mockFetch.mock.calls[1][1].method).toBe('POST');

            const sentBody = JSON.parse(mockFetch.mock.calls[1][1].body);
            expect(sentBody).toEqual({
                country_codes: ['DE', 'RU', 'XA'],
                base_updated_at: '2026-11-26T04:15:30.123456Z',
            });
        });

        it('при конфликте версий HTTP 409 выводит сообщение сервера и перезагружает актуальные данные по кнопке', async () => {
            window.history.replaceState(null, '', '/events/edit?id=55');

            const updatedServerEvent = {
                ...sampleEventPayload,
                title: 'Актуальный заголовок с сервера',
                updated_at: '2026-11-26T04:20:00.654321Z',
            };

            const mockFetch = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(200, sampleEventPayload))
                .mockResolvedValueOnce(
                    createJsonResponse(409, {
                        detail: 'Событие было изменено другим редактором',
                    })
                )
                .mockResolvedValueOnce(createJsonResponse(200, updatedServerEvent));
            vi.stubGlobal('fetch', mockFetch);

            mountView(renderEditEvent());

            await vi.waitFor(() => {
                expect(container.querySelector('#event-title').value).toBe(
                    'Основание Санкт-Петербурга'
                );
            });

            container.querySelector('#event-title').value = 'Локальный конфликтующий заголовок';
            const form = container.querySelector('#create-event-form');
            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

            const statusMsg = container.querySelector('#form-status-message');
            await vi.waitFor(() => {
                expect(statusMsg.querySelector('button')).not.toBeNull();
            });

            expect(statusMsg.classList.contains('is-visible')).toBe(true);
            expect(statusMsg.textContent).toContain('Событие было изменено другим редактором');

            const reloadBtn =
                container.querySelector('#reload-event-form-btn') ||
                statusMsg.querySelector('button');
            expect(reloadBtn).not.toBeNull();
            expect(reloadBtn.textContent).toBe('Перезагрузить форму');

            reloadBtn.click();

            await vi.waitFor(() => {
                expect(container.querySelector('#event-title').value).toBe(
                    'Актуальный заголовок с сервера'
                );
            });

            expect(mockFetch).toHaveBeenCalledTimes(3);
            expect(mockFetch.mock.calls[2][0]).toBe('/api/v1/events/55');
        });

        it('блокирует форму и выводит сообщение при некорректном id в URL и при ответе HTTP 404', async () => {
            // 1. Нечисловой параметр id в строке запроса
            window.history.replaceState(null, '', '/events/edit?id=abc');
            const mockFetchInvalidId = vi.fn();
            vi.stubGlobal('fetch', mockFetchInvalidId);

            mountView(renderEditEvent());

            expect(mockFetchInvalidId).not.toHaveBeenCalled();
            const statusMsgInvalid = container.querySelector('#form-status-message');
            expect(statusMsgInvalid.classList.contains('is-visible')).toBe(true);
            expect(statusMsgInvalid.textContent).toBe('Событие не найдено или не опубликовано');
            expect(container.querySelector('#submit-event-btn').disabled).toBe(true);

            // 2. Ответ HTTP 404 от сервера для несуществующего события
            window.history.replaceState(null, '', '/events/edit?id=999');
            const mockFetch404 = vi
                .fn()
                .mockResolvedValueOnce(createJsonResponse(404, { detail: 'Event not found' }));
            vi.stubGlobal('fetch', mockFetch404);

            mountView(renderEditEvent());

            const statusMsg404 = container.querySelector('#form-status-message');
            await vi.waitFor(() => {
                expect(statusMsg404.textContent).toBe('Событие не найдено или не опубликовано');
            });

            expect(statusMsg404.classList.contains('is-visible')).toBe(true);
            expect(statusMsg404.classList.contains('form-status-error')).toBe(true);
            expect(mockFetch404).toHaveBeenCalledTimes(1);
            expect(mockFetch404.mock.calls[0][0]).toBe('/api/v1/events/999');
            expect(container.querySelector('#submit-event-btn').disabled).toBe(true);
        });
    });

    describe('Круговое преобразование дат formatDateTimeInput и parseDateTimeInput', () => {
        const roundTripCheckpoints = [
            { label: 'эпоха Unix (01.01.1970 00:00:00)', ts: 0 },
            {
                label: 'современная дата с точностью до секунды',
                ts: civilToTimestamp({
                    year: 2026,
                    month: 11,
                    day: 26,
                    hour: 14,
                    minute: 35,
                    second: 59,
                }),
            },
            {
                label: 'високосный день 29 февраля 2000 года',
                ts: civilToTimestamp({
                    year: 2000,
                    month: 2,
                    day: 29,
                    hour: 23,
                    minute: 59,
                    second: 59,
                }),
            },
            {
                label: 'первый год нашей эры',
                ts: civilToTimestamp({
                    year: 1,
                    month: 1,
                    day: 1,
                    hour: 0,
                    minute: 0,
                    second: 0,
                }),
            },
            {
                label: 'нулевой астрономический год (1 год до н.э.)',
                ts: civilToTimestamp({
                    year: 0,
                    month: 6,
                    day: 15,
                    hour: 12,
                    minute: 30,
                    second: 45,
                }),
            },
            {
                label: 'мартовские иды 44 года до н.э.',
                ts: civilToTimestamp({
                    year: -44,
                    month: 3,
                    day: 15,
                    hour: 11,
                    minute: 0,
                    second: 0,
                }),
            },
            {
                label: 'основание Рима 753 год до н.э.',
                ts: civilToTimestamp({
                    year: -753,
                    month: 4,
                    day: 21,
                    hour: 8,
                    minute: 5,
                    second: 9,
                }),
            },
            {
                label: 'глубокая древность (-100000 год)',
                ts: civilToTimestamp({
                    year: -100000,
                    month: 12,
                    day: 31,
                    hour: 23,
                    minute: 59,
                    second: 59,
                }),
            },
            {
                label: 'нижняя граница временной шкалы платформы',
                ts: TIMELINE_MIN_TIMESTAMP,
            },
            {
                label: 'верхняя граница временной шкалы платформы',
                ts: TIMELINE_MAX_TIMESTAMP,
            },
        ];

        it.each(roundTripCheckpoints)(
            'сохраняет тождество parseDateTimeInput(formatDateTimeInput(ts)) для случая: $label',
            ({ ts }) => {
                const formatted = formatDateTimeInput(ts);
                expect(typeof formatted).toBe('string');
                expect(formatted.length).toBeGreaterThan(0);

                const reparsed = parseDateTimeInput(formatted);
                expect(reparsed).toEqual({
                    success: true,
                    timestamp: ts,
                });
            }
        );

        it('возвращает пустую строку для null и undefined в formatDateTimeInput', () => {
            expect(formatDateTimeInput(null)).toBe('');
            expect(formatDateTimeInput(undefined)).toBe('');
        });
    });
});
