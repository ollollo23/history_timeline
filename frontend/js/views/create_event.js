/**
 * Модуль представления экрана добавления нового исторического события.
 * Реализует контракт жизненного цикла SPA-представлений { html, mount, unmount },
 * интеграцию текстового редактора Markdown с предпросмотром, динамический реестр
 * медиа-вложений (до 20 элементов), парсинг календарных дат ДД.ММ.ГГГГ ЧЧ:ММ:СС
 * в секунды Unix, программное наполнение селектора категорий через DOM API,
 * унифицированную валидацию медиа-ресурсов, структурную маршрутизацию
 * ошибок валидации HTTP 422 и полную совместимость с CSP без unsafe-inline.
 */

import { createEvent, ApiError } from '../services/api.js';
import { CATEGORY_REGISTRY } from '../timeline/categories.js';
import { createMarkdownEditor } from '../components/markdownEditor.js';
import { resolveMediaUrl } from '../media/resolveMediaUrl.js';
import { civilToTimestamp } from '../timeline/calendar.js';
import {
    EVENT_DESCRIPTION_MAX_LENGTH,
    MEDIA_TITLE_MAX_LENGTH,
    MEDIA_URL_MAX_LENGTH,
    TIMELINE_MIN_TIMESTAMP,
    TIMELINE_MAX_TIMESTAMP,
} from '../timeline/constants.js';

/**
 * Предельно допустимое количество медиа-вложений для одного события.
 * @type {number}
 */
const MAX_MEDIA_ITEMS = 20;

/**
 * Проверяет, является ли год високосным по григорианскому календарю.
 *
 * @param {number} year Календарный год.
 * @returns {boolean} True, если год високосный.
 */
function isLeapYear(year) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Возвращает количество дней в указанном месяце с учетом високосности года.
 *
 * @param {number} year Год.
 * @param {number} month Месяц (1-12).
 * @returns {number} Количество дней (28-31).
 */
function getDaysInMonth(year, month) {
    if (month === 2) {
        return isLeapYear(year) ? 29 : 28;
    }
    if (month === 4 || month === 6 || month === 9 || month === 11) {
        return 30;
    }
    return 31;
}

/**
 * Выполняет синтаксический анализ и валидацию календарной строки даты и времени.
 * Поддерживает формат ДД.ММ.ГГГГ ЧЧ:ММ:СС, а также резервный ввод секунд Unix.
 *
 * @param {unknown} value Строковое представление даты.
 * @returns {{ success: boolean, timestamp?: number | null, error?: string }} Результат разбора.
 */
export function parseDateTimeInput(value) {
    if (value === null || value === undefined) {
        return { success: true, timestamp: null };
    }

    const trimmed = typeof value === 'string' ? value.trim() : String(value).trim();
    if (trimmed.length === 0) {
        return { success: true, timestamp: null };
    }

    const formatError =
        'Неверный формат даты. Используйте DD.MM.YYYY HH:mm:ss (например, 25.10.2026 14:30:00)';
    const boundsError = 'Дата выходит за допустимые границы платформы';

    const match = trimmed.match(
        /^(\d{1,2})\.(\d{1,2})\.(-?\d+)(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/
    );

    if (match) {
        const day = parseInt(match[1], 10);
        const month = parseInt(match[2], 10);
        const year = parseInt(match[3], 10);
        const hour = match[4] !== undefined ? parseInt(match[4], 10) : 0;
        const minute = match[5] !== undefined ? parseInt(match[5], 10) : 0;
        const second = match[6] !== undefined ? parseInt(match[6], 10) : 0;

        // Валидация диапазонов календарных и часовых компонентов
        if (month < 1 || month > 12) {
            return { success: false, error: formatError };
        }
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
            return { success: false, error: formatError };
        }

        const maxDays = getDaysInMonth(year, month);
        if (day < 1 || day > maxDays) {
            return { success: false, error: formatError };
        }

        // Преобразование валидной календарной даты в секунды Unix (UTC)
        const timestamp = civilToTimestamp({
            year,
            month,
            day,
            hour,
            minute,
            second,
        });

        // Контроль физических границ шкалы платформы
        if (timestamp < TIMELINE_MIN_TIMESTAMP || timestamp > TIMELINE_MAX_TIMESTAMP) {
            return { success: false, error: boundsError };
        }

        return { success: true, timestamp };
    }

    // Резервный режим обратной совместимости: прямое указание секунд Unix
    if (/^-?\d+$/.test(trimmed)) {
        const timestamp = parseInt(trimmed, 10);
        if (timestamp < TIMELINE_MIN_TIMESTAMP || timestamp > TIMELINE_MAX_TIMESTAMP) {
            return { success: false, error: boundsError };
        }
        return { success: true, timestamp };
    }

    return { success: false, error: formatError };
}

/**
 * Создает экземпляр экрана создания исторического события.
 *
 * @returns {{
 *   html: string,
 *   mount: (container: HTMLElement) => void,
 *   unmount: () => void
 * }} Контракт жизненного цикла представления.
 */
export function renderCreateEvent() {
    const html = `
        <section class="view-card create-event-view">
            <header class="view-card-header">
                <h1>Добавить историческое событие</h1>
                <p class="view-card-subtitle">Форма добавления события на ось времени с хронологической привязкой, форматированным описанием и медиа-материалами.</p>
            </header>

            <form id="create-event-form" class="create-event-form" novalidate>
                <!-- Группа заголовка события -->
                <div class="form-group">
                    <label for="event-title" class="form-label">Название события <span class="required-star">*</span></label>
                    <input type="text" id="event-title" name="title" class="form-control" required maxlength="255" placeholder="Например: Основание Санкт-Петербурга" />
                    <div id="event-title-error" class="form-field-error"></div>
                </div>

                <!-- Группа хронологических дат -->
                <div class="form-row form-row-flex">
                    <div class="form-group form-group-half">
                        <label for="event-start-date" class="form-label">Начальная дата (ДД.ММ.ГГГГ ЧЧ:ММ:СС) <span class="required-star">*</span></label>
                        <input type="text" id="event-start-date" name="start_date" class="form-control" required placeholder="25.10.2026 14:30:00" />
                        <div id="event-start-date-error" class="form-field-error"></div>
                    </div>
                    <div class="form-group form-group-half">
                        <label for="event-end-date" class="form-label">Конечная дата (ДД.ММ.ГГГГ ЧЧ:ММ:СС, опционально)</label>
                        <input type="text" id="event-end-date" name="end_date" class="form-control" placeholder="25.10.2026 18:00:00 (опционально)" />
                        <div id="event-end-date-error" class="form-field-error"></div>
                    </div>
                </div>

                <!-- Группа классификации: категория и ранг -->
                <div class="form-row form-row-flex">
                    <div class="form-group form-group-half">
                        <label for="event-category" class="form-label">Тематическая категория <span class="required-star">*</span></label>
                        <select id="event-category" name="category" class="form-control" required>
                            <option value="" disabled selected>Выберите категорию...</option>
                        </select>
                        <div id="event-category-error" class="form-field-error"></div>
                    </div>
                    <div class="form-group form-group-half">
                        <label for="event-rank" class="form-label">Масштаб детализации (ранг) <span class="required-star">*</span></label>
                        <select id="event-rank" name="rank" class="form-control" required>
                            <option value="century">Век (century)</option>
                            <option value="decade">Десятилетие (decade)</option>
                            <option value="year" selected>Год (year)</option>
                            <option value="month">Месяц (month)</option>
                            <option value="day">День (day)</option>
                            <option value="hour">Час (hour)</option>
                            <option value="minute">Минута (minute)</option>
                            <option value="second">Секунда (second)</option>
                        </select>
                        <div id="event-rank-error" class="form-field-error"></div>
                    </div>
                </div>

                <!-- Контейнер редактора форматированного описания -->
                <div class="form-group">
                    <label class="form-label">Описание события в формате Markdown</label>
                    <div id="event-description-editor-container"></div>
                    <div id="event-description-error" class="form-field-error"></div>
                </div>

                <!-- Секция динамических медиа-материалов -->
                <section id="event-media-section" class="form-media-section">
                    <div class="form-media-header">
                        <h2 class="form-media-title">Медиа-материалы</h2>
                        <span id="media-counter" class="form-media-counter">0 / 20</span>
                    </div>

                    <div id="event-media-list" class="form-media-list"></div>
                    <div id="event-media-error" class="form-field-error"></div>

                    <div class="form-media-controls">
                        <button id="add-media-btn" type="button" class="btn btn-secondary btn-add-media">+ Добавить материал</button>
                    </div>
                </section>

                <!-- Общий блок системных уведомлений и статусов -->
                <div id="form-status-message" class="form-status-message"></div>

                <!-- Подвал формы с кнопкой отправки -->
                <div class="form-actions form-actions-create">
                    <button id="submit-event-btn" type="submit" class="btn btn-primary btn-submit-event">Опубликовать событие</button>
                </div>
            </form>
        </section>
    `;

    // Внутреннее состояние представления для методов mount и unmount
    let markdownEditor = null;
    let mediaItems = [];
    let formEl = null;
    let submitBtnEl = null;
    let addMediaBtnEl = null;
    let mediaListEl = null;
    let mediaCounterEl = null;
    let statusMessageEl = null;

    let onSubmitHandler = null;
    let onAddMediaHandler = null;

    /**
     * Очищает видимые сообщения об ошибках валидации полей формы.
     */
    function clearFieldErrors() {
        if (!formEl) {
            return;
        }
        const errorNodes = formEl.querySelectorAll('.form-field-error');
        errorNodes.forEach((node) => {
            node.textContent = '';
            node.classList.remove('is-visible');
            delete node.dataset.errorField;
        });

        if (statusMessageEl) {
            statusMessageEl.textContent = '';
            statusMessageEl.className = 'form-status-message';
        }
    }

    /**
     * Отображает ошибку валидации под конкретным полем ввода.
     *
     * @param {string} fieldId Идентификатор контейнера ошибки.
     * @param {string} message Текст сообщения об ошибке.
     */
    function showFieldError(fieldId, message) {
        if (!formEl) {
            return;
        }
        const errorEl = formEl.querySelector(`#${fieldId}`);
        if (errorEl) {
            errorEl.textContent = message;
            errorEl.classList.add('is-visible');
        }
    }

    /**
     * Отображает ошибку валидации конкретной строки медиа-вложения.
     *
     * @param {number} index Индекс строки медиа-вложения.
     * @param {string|null} subField Название подполя ('url', 'title', 'media_type', 'provider') или null.
     * @param {string} message Текст сообщения об ошибке.
     * @returns {boolean} True, если ошибка успешно отображена в строке.
     */
    function showMediaRowError(index, subField, message) {
        const itemRecord = mediaItems[index];
        if (itemRecord && itemRecord.errorEl) {
            if (subField && ['url', 'title', 'media_type', 'provider'].includes(subField)) {
                itemRecord.errorEl.dataset.errorField = subField;
            } else {
                itemRecord.errorEl.dataset.errorField = 'item';
            }
            itemRecord.errorEl.textContent = message;
            itemRecord.errorEl.classList.add('is-visible');
            return true;
        }
        return false;
    }

    /**
     * Обновляет индикатор количества прикрепленных медиа-материалов.
     */
    function updateMediaCounter() {
        if (mediaCounterEl) {
            mediaCounterEl.textContent = `${mediaItems.length} / ${MAX_MEDIA_ITEMS}`;
        }
        if (addMediaBtnEl) {
            addMediaBtnEl.disabled = mediaItems.length >= MAX_MEDIA_ITEMS;
        }
    }

    /**
     * Создает и монтирует строку медиа-вложения в DOM-дерево.
     *
     * @param {Document} doc Контекст документа.
     */
    function addMediaRow(doc) {
        if (mediaItems.length >= MAX_MEDIA_ITEMS || !mediaListEl) {
            return;
        }

        const rowContainer = doc.createElement('div');
        rowContainer.className = 'form-media-item';

        const inputsRow = doc.createElement('div');
        inputsRow.className = 'form-media-inputs';

        // 1. Селектор типа ресурса
        const typeSelect = doc.createElement('select');
        typeSelect.className = 'form-control form-media-type';

        const types = [
            { value: 'image', text: 'Изображение' },
            { value: 'video', text: 'Видео' },
            { value: 'audio', text: 'Аудио' },
            { value: 'link', text: 'Ссылка' },
        ];
        types.forEach((t) => {
            const opt = doc.createElement('option');
            opt.value = t.value;
            opt.textContent = t.text;
            typeSelect.appendChild(opt);
        });

        // 2. Поле ввода URL-адреса с ограничением длины константой ядра
        const urlInput = doc.createElement('input');
        urlInput.type = 'text';
        urlInput.className = 'form-control form-media-url';
        urlInput.placeholder = 'URL адрес (https://...)';
        urlInput.maxLength = MEDIA_URL_MAX_LENGTH;

        // 3. Поле ввода названия/подписи с ограничением длины константой ядра
        const titleInput = doc.createElement('input');
        titleInput.type = 'text';
        titleInput.className = 'form-control form-media-title';
        titleInput.placeholder = 'Подпись к материалу (опционально)';
        titleInput.maxLength = MEDIA_TITLE_MAX_LENGTH;

        // 4. Кнопка удаления строки
        const removeBtn = doc.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'btn btn-danger form-media-remove-btn';
        removeBtn.textContent = '✕';
        removeBtn.title = 'Удалить этот материал';

        inputsRow.appendChild(typeSelect);
        inputsRow.appendChild(urlInput);
        inputsRow.appendChild(titleInput);
        inputsRow.appendChild(removeBtn);

        // 5. Блок валидационной подсказки
        const hintEl = doc.createElement('div');
        hintEl.className = 'form-media-hint media-hint';

        // 6. Блок вывода серверных ошибок конкретной строки медиа
        const errorEl = doc.createElement('div');
        errorEl.className = 'form-field-error form-media-item-error';

        rowContainer.appendChild(inputsRow);
        rowContainer.appendChild(hintEl);
        rowContainer.appendChild(errorEl);

        const mediaItemRecord = {
            element: rowContainer,
            typeSelect,
            urlInput,
            titleInput,
            hintEl,
            errorEl,
        };

        const updateHint = () => {
            const rawUrl = urlInput.value.trim();
            if (!rawUrl) {
                hintEl.textContent = '';
                hintEl.className = 'form-media-hint media-hint';
                return;
            }

            const currentType = typeSelect.value;
            const resolved = resolveMediaUrl(currentType, rawUrl);

            if (resolved.valid) {
                hintEl.className = 'form-media-hint media-hint media-hint-success is-visible';

                if (currentType === 'video') {
                    hintEl.textContent = 'Доверенный адрес встраивания видео';
                } else if (currentType === 'audio') {
                    hintEl.textContent =
                        resolved.provider === 'yandex'
                            ? 'Доверенный виджет Яндекс.Музыки'
                            : 'Прямой HTTPS-аудиофайл (.mp3, .ogg, .wav, .m4a, .opus)';
                } else {
                    hintEl.textContent = 'Безопасный веб-адрес';
                }
            } else {
                hintEl.className = 'form-media-hint media-hint media-hint-error is-visible';
                hintEl.textContent =
                    resolved.message || 'Неподдерживаемый или небезопасный адрес медиа-ресурса';
            }
        };

        urlInput.addEventListener('input', updateHint);
        typeSelect.addEventListener('change', updateHint);

        removeBtn.addEventListener('click', () => {
            const idx = mediaItems.indexOf(mediaItemRecord);
            if (idx !== -1) {
                mediaItems.splice(idx, 1);
            }
            if (rowContainer.parentNode) {
                rowContainer.parentNode.removeChild(rowContainer);
            }
            updateMediaCounter();
        });

        mediaItems.push(mediaItemRecord);
        mediaListEl.appendChild(rowContainer);
        updateMediaCounter();
    }

    /**
     * Монтирует обработчики событий, инициализирует редактор Markdown и элементы формы.
     *
     * @param {HTMLElement} container Родительский DOM-контейнер страницы.
     */
    function mount(container) {
        if (!container) {
            return;
        }

        const doc = container.ownerDocument || globalThis.document;

        formEl = container.querySelector('#create-event-form');
        submitBtnEl = container.querySelector('#submit-event-btn');
        addMediaBtnEl = container.querySelector('#add-media-btn');
        mediaListEl = container.querySelector('#event-media-list');
        mediaCounterEl = container.querySelector('#media-counter');
        statusMessageEl = container.querySelector('#form-status-message');

        // Программное наполнение опций тематических категорий через DOM API
        const categorySelect = formEl ? formEl.querySelector('#event-category') : null;
        if (categorySelect) {
            while (categorySelect.options.length > 1) {
                categorySelect.remove(1);
            }

            if (Array.isArray(CATEGORY_REGISTRY)) {
                CATEGORY_REGISTRY.forEach((cat) => {
                    const opt = doc.createElement('option');
                    opt.value = cat.id || cat.key || cat.slug || '';
                    opt.textContent = cat.label || cat.title || opt.value;
                    categorySelect.appendChild(opt);
                });
            } else if (CATEGORY_REGISTRY && typeof CATEGORY_REGISTRY === 'object') {
                Object.entries(CATEGORY_REGISTRY).forEach(([key, desc]) => {
                    const opt = doc.createElement('option');
                    opt.value = key;
                    opt.textContent =
                        desc && typeof desc === 'object' && (desc.label || desc.title)
                            ? desc.label || desc.title
                            : key;
                    categorySelect.appendChild(opt);
                });
            }
        }

        const editorMountPoint = container.querySelector('#event-description-editor-container');
        if (editorMountPoint) {
            markdownEditor = createMarkdownEditor(editorMountPoint, {
                maxLength: EVENT_DESCRIPTION_MAX_LENGTH,
                documentRef: doc,
            });
        }

        onAddMediaHandler = () => {
            addMediaRow(doc);
        };
        if (addMediaBtnEl) {
            addMediaBtnEl.addEventListener('click', onAddMediaHandler);
        }

        onSubmitHandler = async (e) => {
            e.preventDefault();
            clearFieldErrors();

            const titleInput = formEl.querySelector('#event-title');
            const startDateInput = formEl.querySelector('#event-start-date');
            const endDateInput = formEl.querySelector('#event-end-date');
            const currentCategorySelect = formEl.querySelector('#event-category');
            const rankSelect = formEl.querySelector('#event-rank');

            const titleVal = titleInput ? titleInput.value.trim() : '';
            const startDateRaw = startDateInput ? startDateInput.value.trim() : '';
            const endDateRaw = endDateInput ? endDateInput.value.trim() : '';
            const categoryVal = currentCategorySelect ? currentCategorySelect.value : '';
            const rankVal = rankSelect ? rankSelect.value : 'year';
            const descriptionVal = markdownEditor ? markdownEditor.getValue().trim() : '';

            let hasErrors = false;

            // 1. Валидация заголовка события
            if (!titleVal) {
                showFieldError('event-title-error', 'Укажите название исторического события');
                hasErrors = true;
            }

            // 2. Валидация и парсинг начальной даты
            let parsedStart = null;
            if (!startDateRaw) {
                showFieldError(
                    'event-start-date-error',
                    'Поле начальной даты обязательно для заполнения'
                );
                hasErrors = true;
            } else {
                parsedStart = parseDateTimeInput(startDateRaw);
                if (!parsedStart.success) {
                    showFieldError('event-start-date-error', parsedStart.error);
                    hasErrors = true;
                }
            }

            // 3. Валидация и парсинг конечной даты (опционально)
            const parsedEnd = parseDateTimeInput(endDateRaw);
            if (!parsedEnd.success) {
                showFieldError('event-end-date-error', parsedEnd.error);
                hasErrors = true;
            } else if (
                parsedStart &&
                parsedStart.success &&
                parsedEnd.timestamp !== null &&
                parsedStart.timestamp !== null &&
                parsedEnd.timestamp < parsedStart.timestamp
            ) {
                showFieldError(
                    'event-end-date-error',
                    'Конечная дата не может предшествовать начальной'
                );
                hasErrors = true;
            }

            // 4. Валидация категории и ранга детализации
            if (!categoryVal) {
                showFieldError('event-category-error', 'Выберите категорию события');
                hasErrors = true;
            }
            if (!rankVal) {
                showFieldError('event-rank-error', 'Выберите масштаб детализации');
                hasErrors = true;
            }

            // 5. Валидация длины описания события
            if (descriptionVal.length > EVENT_DESCRIPTION_MAX_LENGTH) {
                showFieldError(
                    'event-description-error',
                    'Длина описания не может превышать ' +
                        EVENT_DESCRIPTION_MAX_LENGTH +
                        ' символов (введено ' +
                        descriptionVal.length +
                        ').'
                );
                hasErrors = true;
            }

            // 6. Сборка массива медиа-материалов с сопоставлением индексов payloadRowIndexes
            const parsedMedia = [];
            const payloadRowIndexes = [];
            for (let i = 0; i < mediaItems.length; i++) {
                const item = mediaItems[i];
                const u = item.urlInput.value.trim();
                const t = item.titleInput.value.trim();
                const mType = item.typeSelect.value;

                if (u) {
                    const resolved = resolveMediaUrl(mType, u);
                    if (!resolved.valid) {
                        showMediaRowError(
                            i,
                            'url',
                            resolved.message || 'Обнаружен некорректный адрес медиа-ресурса'
                        );
                        showFieldError(
                            'event-media-error',
                            resolved.message || 'Обнаружен некорректный адрес медиа-ресурса'
                        );
                        hasErrors = true;
                    }
                    parsedMedia.push({
                        media_type: mType,
                        url: u,
                        title: t.length > 0 ? t : null,
                        provider: (mType === 'image' || mType === 'link') ? null : resolved.provider,
                    });
                    payloadRowIndexes.push(i);
                }
            }

            if (hasErrors) {
                return;
            }

            const payload = {
                title: titleVal,
                start_date: parsedStart.timestamp,
                end_date: parsedEnd.timestamp,
                category: categoryVal,
                rank: rankVal,
                description: descriptionVal.length > 0 ? descriptionVal : null,
                media_payload: parsedMedia.length > 0 ? parsedMedia : null,
            };

            if (submitBtnEl) {
                submitBtnEl.disabled = true;
                submitBtnEl.textContent = 'Отправка...';
            }

            try {
                const createdEvent = await createEvent(payload);

                if (statusMessageEl) {
                    statusMessageEl.className = 'form-status-message form-status-success is-visible';
                    const eventId = createdEvent?.id || createdEvent?.event_id || '—';
                    statusMessageEl.textContent = `Событие успешно создано и отправлено на модерацию (ID: ${eventId})`;
                }

                // Сброс формы и очистка редактора
                formEl.reset();
                if (markdownEditor) {
                    markdownEditor.setValue('');
                }

                if (mediaListEl) {
                    mediaListEl.textContent = '';
                }
                mediaItems.length = 0;
                updateMediaCounter();
            } catch (err) {
                const isApi = err instanceof ApiError;
                const status = isApi ? err.status : null;
                const detail = isApi ? err.detail : null;

                if (status === 401 || status === 403) {
                    if (statusMessageEl) {
                        statusMessageEl.className =
                            'form-status-message form-status-warning is-visible';
                        statusMessageEl.textContent =
                            'Для публикации требуются права доступа. Модуль авторизации будет подключен на следующем этапе.';
                    }
                } else if (status === 422 && Array.isArray(detail)) {
                    // Разбор Pydantic-ошибок валидации по полному структурному пути loc
                    const unmappedErrors = [];
                    detail.forEach((issue) => {
                        const rawLoc = Array.isArray(issue.loc) ? issue.loc : [];
                        const msg = issue.msg || 'Некорректное значение';
                        const fullLocPath = rawLoc.map((part) => String(part)).join('.');

                        // Отсечение ведущего сегмента 'body'
                        const pathAfterBody =
                            rawLoc.length > 0 && rawLoc[0] === 'body'
                                ? rawLoc.slice(1)
                                : rawLoc.slice();
                        const topField = pathAfterBody.length > 0 ? String(pathAfterBody[0]) : '';

                        if (topField === 'media_payload') {
                            // Фильтрация служебного сегмента 'root' в моделях RootModel
                            const mediaPath = pathAfterBody
                                .slice(1)
                                .filter((seg) => seg !== 'root');

                            if (mediaPath.length > 0 && /^\d+$/.test(String(mediaPath[0]))) {
                                const payloadIndex = parseInt(String(mediaPath[0]), 10);
                                const targetRowIndex =
                                    payloadRowIndexes && payloadRowIndexes[payloadIndex] !== undefined
                                        ? payloadRowIndexes[payloadIndex]
                                        : payloadIndex;
                                const rawSubField =
                                    mediaPath.length > 1 ? String(mediaPath[1]) : null;
                                const subField =
                                    rawSubField &&
                                    ['url', 'title', 'media_type', 'provider'].includes(rawSubField)
                                        ? rawSubField
                                        : null;

                                const shownInRow = showMediaRowError(targetRowIndex, subField, msg);
                                if (!shownInRow) {
                                    showFieldError('event-media-error', msg);
                                }
                            } else {
                                // Ошибка всей коллекции media_payload
                                showFieldError('event-media-error', msg);
                            }
                        } else if (pathAfterBody.length === 1) {
                            // Сопоставление корневых полей строго при единичной длине пути
                            if (topField === 'title') {
                                showFieldError('event-title-error', msg);
                            } else if (topField === 'start_date') {
                                showFieldError('event-start-date-error', msg);
                            } else if (topField === 'end_date') {
                                showFieldError('event-end-date-error', msg);
                            } else if (topField === 'category') {
                                showFieldError('event-category-error', msg);
                            } else if (topField === 'rank') {
                                showFieldError('event-rank-error', msg);
                            } else if (topField === 'description') {
                                showFieldError('event-description-error', msg);
                            } else {
                                unmappedErrors.push(
                                    `${fullLocPath ? fullLocPath + ': ' : ''}${msg}`
                                );
                            }
                        } else {
                            unmappedErrors.push(
                                `${fullLocPath ? fullLocPath + ': ' : ''}${msg}`
                            );
                        }
                    });

                    if (unmappedErrors.length > 0 && statusMessageEl) {
                        statusMessageEl.className = 'form-status-message form-status-error is-visible';
                        statusMessageEl.textContent = unmappedErrors.join('; ');
                    }
                } else {
                    if (statusMessageEl) {
                        statusMessageEl.className = 'form-status-message form-status-error is-visible';
                        statusMessageEl.textContent =
                            err?.message || 'Не удалось сохранить событие. Проверьте соединение с сервером.';
                    }
                }
            } finally {
                if (submitBtnEl) {
                    submitBtnEl.disabled = false;
                    submitBtnEl.textContent = 'Опубликовать событие';
                }
            }
        };

        if (formEl) {
            formEl.addEventListener('submit', onSubmitHandler);
        }
    }

    /**
     * Освобождает ресурсы, останавливает редактор и снимает обработчики событий.
     */
    function unmount() {
        if (markdownEditor) {
            markdownEditor.destroy();
            markdownEditor = null;
        }

        if (formEl && onSubmitHandler) {
            formEl.removeEventListener('submit', onSubmitHandler);
            onSubmitHandler = null;
        }

        if (addMediaBtnEl && onAddMediaHandler) {
            addMediaBtnEl.removeEventListener('click', onAddMediaHandler);
            onAddMediaHandler = null;
        }

        if (mediaListEl) {
            mediaListEl.textContent = '';
        }
        mediaItems.length = 0;

        formEl = null;
        submitBtnEl = null;
        addMediaBtnEl = null;
        mediaListEl = null;
        mediaCounterEl = null;
        statusMessageEl = null;
    }

    return {
        html,
        mount,
        unmount,
    };
}
