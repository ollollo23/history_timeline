// @vitest-environment happy-dom

/**
 * Модульные тесты интерактивного представления создания события (create_event.js).
 * Выполняются в виртуальной среде happy-dom с использованием фреймворка Vitest.
 * Проверяют структуру формы, динамическое управление медиа-вложениями (до 20 элементов),
 * атрибуты maxLength полей ввода из констант ядра, клиентскую предвалидацию ссылок,
 * валидацию соотношения дат, разбор формата ДД.ММ.ГГГГ ЧЧ:ММ:СС в секунды Unix,
 * сквозную отправку через реальный сервис api.js с подменой глобального fetch,
 * обработку кодов 201, 401, 403, 422, трансляцию индексов строк полезной нагрузки
 * и декларативную видимость через класс is-visible без инлайн-стилей.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderCreateEvent } from '../../frontend/js/views/create_event.js';
import {
    MEDIA_TITLE_MAX_LENGTH,
    MEDIA_URL_MAX_LENGTH,
} from '../../frontend/js/timeline/constants.js';

describe('Представление создания исторического события (create_event.js)', () => {
    let container;
    let view;

    beforeEach(() => {
        vi.clearAllMocks();
        container = document.createElement('div');
        document.body.appendChild(container);
        view = renderCreateEvent();
    });

    afterEach(() => {
        if (view && typeof view.unmount === 'function') {
            view.unmount();
        }
        if (container && container.parentNode) {
            container.parentNode.removeChild(container);
        }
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
        it('успешно парсит полную дату со временем и отправляет секунды Unix в запросе fetch', async () => {
            const mockFetch = vi.fn().mockResolvedValue({
                ok: true,
                status: 201,
                json: async () => ({ id: 101, title: 'Событие с точным временем' }),
            });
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
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 10));

            expect(mockFetch).toHaveBeenCalledTimes(1);
            const callArgs = mockFetch.mock.calls[0];
            expect(callArgs[0]).toBe('/api/v1/events/');
            const sentBody = JSON.parse(callArgs[1].body);
            expect(sentBody.start_date).toBe(1792938600);
            expect(sentBody.end_date).toBe(1792951200);
        });

        it('успешно парсит дату без указания времени с подстановкой 00:00:00', async () => {
            const mockFetch = vi.fn().mockResolvedValue({
                ok: true,
                status: 201,
                json: async () => ({ id: 102, title: 'Новогоднее событие' }),
            });
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'Новый год';
            container.querySelector('#event-start-date').value = '01.01.2026';
            container.querySelector('#event-category').value = 'culture';
            container.querySelector('#event-rank').value = 'day';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 10));

            expect(mockFetch).toHaveBeenCalledTimes(1);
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

    describe('Успешная отправка формы', () => {
        it('выполняет POST-запрос с валидной структурой и выводит ID созданного события с классом is-visible', async () => {
            const mockFetch = vi.fn().mockResolvedValue({
                ok: true,
                status: 201,
                json: async () => ({ id: 42, title: 'Основание города' }),
            });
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
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 10));

            expect(mockFetch).toHaveBeenCalledTimes(1);
            const sentPayload = JSON.parse(mockFetch.mock.calls[0][1].body);
            expect(sentPayload).toEqual({
                title: 'Основание города',
                start_date: 1000,
                end_date: 1050,
                category: 'culture',
                rank: 'year',
                description: null,
                media_payload: null,
            });

            const statusMsg = container.querySelector('#form-status-message');
            expect(statusMsg.classList.contains('is-visible')).toBe(true);
            expect(statusMsg.classList.contains('form-status-success')).toBe(true);
            expect(statusMsg.textContent).toContain('42');
            expect(statusMsg.textContent).toContain('Событие успешно создано');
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
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 10));

            const statusMsg = container.querySelector('#form-status-message');
            expect(statusMsg.classList.contains('is-visible')).toBe(true);
            expect(statusMsg.classList.contains('form-status-error')).toBe(true);
            expect(statusMsg.textContent).toContain('Failed to fetch');
        });

        it('отображает сервисное уведомление при статусах отказа в доступе 401 и 403', async () => {
            // Проверка для статуса 401
            const mockFetch401 = vi.fn().mockResolvedValue({
                ok: false,
                status: 401,
                json: async () => ({ detail: 'Unauthorized' }),
            });
            vi.stubGlobal('fetch', mockFetch401);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'Закрытое событие 401';
            container.querySelector('#event-start-date').value = '2000';
            container.querySelector('#event-category').value = 'economy';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 10));

            const statusMsg = container.querySelector('#form-status-message');
            expect(statusMsg.classList.contains('is-visible')).toBe(true);
            expect(statusMsg.classList.contains('form-status-warning')).toBe(true);
            expect(statusMsg.textContent).toContain('Для публикации требуются права доступа');

            // Проверка для статуса 403
            const mockFetch403 = vi.fn().mockResolvedValue({
                ok: false,
                status: 403,
                json: async () => ({ detail: 'Forbidden' }),
            });
            vi.stubGlobal('fetch', mockFetch403);

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 10));

            expect(statusMsg.classList.contains('is-visible')).toBe(true);
            expect(statusMsg.classList.contains('form-status-warning')).toBe(true);
            expect(statusMsg.textContent).toContain('Для публикации требуются права доступа');
        });

        it('распределяет ошибки валидации 422 по полю title с классом is-visible', async () => {
            const mockFetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 422,
                json: async () => ({
                    detail: [{ loc: ['body', 'title'], msg: 'Слишком короткий заголовок' }],
                }),
            });
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'А';
            container.querySelector('#event-start-date').value = '100';
            container.querySelector('#event-category').value = 'politics';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 10));

            const titleError = container.querySelector('#event-title-error');
            expect(titleError.classList.contains('is-visible')).toBe(true);
            expect(titleError.textContent).toBe('Слишком короткий заголовок');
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
            mediaRows[1].querySelector('.form-media-url').value = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
            mediaRows[1].querySelector('.form-media-title').value = 'Вторая подпись';

            const mockFetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 422,
                json: async () => ({
                    detail: [
                        { loc: ['body', 'media_payload', 0, 'title'], msg: 'Ошибка подписи медиа' },
                    ],
                }),
            });
            vi.stubGlobal('fetch', mockFetch);

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 10));

            // Проверка, что первая физическая строка не получила ошибку
            const row0Error = mediaRows[0].querySelector('.form-media-item-error');
            expect(row0Error.classList.contains('is-visible')).toBe(false);

            // Проверка, что ошибка оттранслировалась во вторую физическую строку формы
            const row1Error = mediaRows[1].querySelector('.form-media-item-error');
            expect(row1Error.classList.contains('is-visible')).toBe(true);
            expect(row1Error.textContent).toBe('Ошибка подписи медиа');
            expect(row1Error.dataset.errorField).toBe('title');

            // Заголовок события не должен быть затронут
            const titleError = container.querySelector('#event-title-error');
            expect(titleError.classList.contains('is-visible')).toBe(false);
            expect(titleError.textContent).toBe('');
        });

        it('выводит нераспознанные ошибки 422 в блок статуса вместе с полным путем loc и классом is-visible', async () => {
            const mockFetch = vi.fn().mockResolvedValue({
                ok: false,
                status: 422,
                json: async () => ({
                    detail: [{ loc: ['body', 'custom_section', 'subfield'], msg: 'Неизвестная ошибка схемы' }],
                }),
            });
            vi.stubGlobal('fetch', mockFetch);

            container.innerHTML = view.html;
            view.mount(container);

            const form = container.querySelector('#create-event-form');
            container.querySelector('#event-title').value = 'Событие с неизвестной ошибкой';
            container.querySelector('#event-start-date').value = '1000';
            container.querySelector('#event-category').value = 'science';

            form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 10));

            const statusMsg = container.querySelector('#form-status-message');
            expect(statusMsg.classList.contains('is-visible')).toBe(true);
            expect(statusMsg.classList.contains('form-status-error')).toBe(true);
            expect(statusMsg.textContent).toContain('body.custom_section.subfield: Неизвестная ошибка схемы');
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
});
