/**
 * Универсальный модуль представлений для подачи заявок на создание нового события
 * (/events/new) и предложения правки опубликованного события (/events/edit?id=...).
 *
 * Реализует контракт жизненного цикла SPA-представлений { html, mount, unmount },
 * двустороннее преобразование календарных дат ДД.ММ.ГГГГ ЧЧ:ММ:СС <-> секунды Unix
 * на базе пролептической арифметики calendar.js, интеграцию редактора Markdown,
 * мультиселект выбора стран события (countryPicker.js), динамический реестр
 * медиа-вложений (до 20 элементов), вычисление дельты изменений с сохранением
 * точной строки base_updated_at и безопасную маршрутизацию ошибок API.
 */

import {
    ApiError,
    createSubmission,
    fetchEventById,
    proposeEventEdit,
} from '../services/api.js';
import { navigate } from '../navigation.js';
import { CATEGORY_REGISTRY } from '../timeline/categories.js';
import { createMarkdownEditor } from '../components/markdownEditor.js';
import { createCountryPicker } from '../components/countryPicker.js';
import { DEFAULT_COUNTRY_CODE, normalizeCountryCodes } from '../timeline/countries.js';
import { resolveMediaUrl } from '../media/resolveMediaUrl.js';
import { civilToTimestamp, timestampToCivil } from '../timeline/calendar.js';
import {
    EVENT_DESCRIPTION_MAX_LENGTH,
    MEDIA_TITLE_MAX_LENGTH,
    MEDIA_URL_MAX_LENGTH,
    TIMELINE_MAX_TIMESTAMP,
    TIMELINE_MIN_TIMESTAMP,
} from '../timeline/constants.js';

/**
 * Предельно допустимое количество медиа-вложений для одного события.
 * @type {number}
 */
const MAX_MEDIA_ITEMS = 20;

/**
 * Допустимые значения типа медиа-вложения в селекторе строки.
 * @type {readonly string[]}
 */
const ALLOWED_MEDIA_TYPES = Object.freeze(['image', 'video', 'audio', 'link']);

/**
 * Проверяет, является ли год високосным по пролептическому григорианскому календарю.
 *
 * @param {number} year - Астрономический календарный год.
 * @returns {boolean} Флаг високосного года.
 */
function isLeapYear(year) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Возвращает количество дней в указанном месяце с учетом високосности года.
 *
 * @param {number} year - Астрономический год.
 * @param {number} month - Номер месяца (1-12).
 * @returns {number} Количество дней в месяце (28-31).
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
 * Поддерживает формат ДД.ММ.ГГГГ ЧЧ:ММ:СС (включая отрицательные и нулевой годы),
 * а также резервный ввод целых секунд Unix.
 *
 * @param {unknown} value - Строковое представление даты.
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
 * Форматирует целочисленную временную метку в секундах Unix в каноническую строку
 * формата ДД.ММ.ГГГГ ЧЧ:ММ:СС с использованием пролептической арифметики timestampToCivil.
 *
 * Гарантирует побитовое тождество parseDateTimeInput(formatDateTimeInput(ts)).timestamp === ts
 * на всем диапазоне [TIMELINE_MIN_TIMESTAMP, TIMELINE_MAX_TIMESTAMP], включая нулевой год,
 * отрицательные шестизначные астрономические годы и високосные даты.
 *
 * @param {unknown} timestamp - Временная метка в секундах Unix.
 * @returns {string} Форматированная дата либо пустая строка для некорректного значения.
 */
export function formatDateTimeInput(timestamp) {
    if (
        timestamp === null ||
        timestamp === undefined ||
        typeof timestamp !== 'number' ||
        !Number.isFinite(timestamp)
    ) {
        return '';
    }

    const intSeconds = Math.trunc(timestamp);
    const parts = timestampToCivil(intSeconds);

    const dd = String(parts.day).padStart(2, '0');
    const mm = String(parts.month).padStart(2, '0');
    const yyyy =
        parts.year < 0
            ? '-' + String(Math.abs(parts.year)).padStart(4, '0')
            : String(parts.year).padStart(4, '0');
    const hh = String(parts.hour).padStart(2, '0');
    const mi = String(parts.minute).padStart(2, '0');
    const ss = String(parts.second).padStart(2, '0');

    return `${dd}.${mm}.${yyyy} ${hh}:${mi}:${ss}`;
}

/**
 * Извлекает и валидирует строго положительный целочисленный идентификатор id
 * из строки параметров URL.
 *
 * @param {string} searchString - Строка запроса window.location.search.
 * @returns {number | null} Безопасное положительное целое число либо null.
 */
function parsePositiveIntId(searchString) {
    const params = new URLSearchParams(searchString || '');
    const rawId = params.get('id');

    if (typeof rawId !== 'string' || !/^[1-9]\d*$/.test(rawId)) {
        return null;
    }

    const parsed = Number(rawId);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        return null;
    }

    return parsed;
}

/**
 * Возвращает текущий относительный путь приложения с сохранением строки запроса
 * для передачи в параметр next при перенаправлении на экран входа.
 *
 * @returns {string} Относительный путь вида '/events/edit?id=42' или '/'.
 */
function getCurrentRelativePath() {
    if (typeof window === 'undefined' || !window.location) {
        return '/';
    }

    return (window.location.pathname || '/') + (window.location.search || '');
}

/**
 * Нормализует массив кодов стран события к каноническому отсортированному виду.
 * При пустом или некорректном результате возвращает [DEFAULT_COUNTRY_CODE] (['RU']).
 *
 * @param {unknown} codes - Исходный массив кодов стран.
 * @returns {string[]} Непустой канонический отсортированный массив кодов.
 */
function normalizeEventCountryCodes(codes) {
    const normalized = normalizeCountryCodes(codes);
    if (normalized.length === 0) {
        return [DEFAULT_COUNTRY_CODE];
    }
    return normalized;
}

/**
 * Сравнивает два множества кодов стран события после канонической нормализации.
 *
 * @param {unknown} left - Исходный набор кодов стран.
 * @param {unknown} right - Текущий набор кодов стран из формы.
 * @returns {boolean} True, если составы кодов полностью эквивалентны.
 */
function areCountryCodesEqual(left, right) {
    const normLeft = normalizeEventCountryCodes(left);
    const normRight = normalizeEventCountryCodes(right);

    if (normLeft.length !== normRight.length) {
        return false;
    }

    for (let i = 0; i < normLeft.length; i++) {
        if (normLeft[i] !== normRight[i]) {
            return false;
        }
    }

    return true;
}

/**
 * Приводит коллекцию медиа-вложений к каноническому виду для точного сравнения
 * исходного состояния события и текущих значений формы без учета вычисляемых полей.
 *
 * @param {unknown} mediaList - Массив медиа-объектов либо null.
 * @returns {Array<{ media_type: string, url: string, title: string | null }> | null}
 */
function normalizeMediaForComparison(mediaList) {
    if (!Array.isArray(mediaList) || mediaList.length === 0) {
        return null;
    }

    return mediaList.map((item) => {
        const rawTitle = item && typeof item.title === 'string' ? item.title.trim() : '';
        return {
            media_type: String((item && item.media_type) || ''),
            url: String((item && item.url) || '').trim(),
            title: rawTitle.length > 0 ? rawTitle : null,
        };
    });
}

/**
 * Сравнивает две коллекции медиа-вложений после канонической нормализации.
 *
 * @param {unknown} left - Исходная коллекция медиа-вложений.
 * @param {unknown} right - Текущая коллекция медиа-вложений из формы.
 * @returns {boolean} Флаг эквивалентности коллекций.
 */
function areMediaPayloadsEqual(left, right) {
    const normLeft = normalizeMediaForComparison(left);
    const normRight = normalizeMediaForComparison(right);

    if (normLeft === null && normRight === null) {
        return true;
    }
    if (normLeft === null || normRight === null) {
        return false;
    }
    if (normLeft.length !== normRight.length) {
        return false;
    }

    for (let i = 0; i < normLeft.length; i++) {
        if (
            normLeft[i].media_type !== normRight[i].media_type ||
            normLeft[i].url !== normRight[i].url ||
            normLeft[i].title !== normRight[i].title
        ) {
            return false;
        }
    }

    return true;
}

/**
 * Вычисляет объект изменений (diff) между эталонным снимком события и текущими
 * значениями формы для отправки в схеме EventEditProposal (без base_updated_at).
 *
 * @param {Record<string, unknown>} initialSnapshot - Эталонный снимок загруженного события.
 * @param {Record<string, unknown>} currentValues - Текущие провалидированные значения формы.
 * @returns {Record<string, unknown>} Словарь только изменившихся полей.
 */
function buildEditDiffPayload(initialSnapshot, currentValues) {
    const diff = {};
    const scalarFields = ['title', 'start_date', 'end_date', 'category', 'rank', 'description'];

    for (const field of scalarFields) {
        if (currentValues[field] !== initialSnapshot[field]) {
            diff[field] = currentValues[field];
        }
    }

    if (!areCountryCodesEqual(initialSnapshot.country_codes, currentValues.country_codes)) {
        diff.country_codes = normalizeEventCountryCodes(currentValues.country_codes);
    }

    if (!areMediaPayloadsEqual(initialSnapshot.media_payload, currentValues.media_payload)) {
        diff.media_payload = currentValues.media_payload;
    }

    return diff;
}

/**
 * Безопасно очищает содержимое DOM-элемента без строковых операций над HTML.
 *
 * @param {Element | null} element - Очищаемый DOM-узел.
 * @returns {void}
 */
function clearElement(element) {
    if (!element) {
        return;
    }

    if (typeof element.replaceChildren === 'function') {
        element.replaceChildren();
        return;
    }

    while (element.firstChild) {
        element.removeChild(element.firstChild);
    }
}

/**
 * Общая фабрика представления формы создания новой заявки и предложения правки события.
 *
 * @param {object} params - Параметры конфигурации режима формы.
 * @param {'create' | 'edit'} params.mode - Режим работы формы.
 * @returns {{
 *   html: string,
 *   mount: (container: HTMLElement) => (() => void),
 *   unmount: () => void
 * }} Контракт жизненного цикла SPA-представления.
 */
function createEventFormView({ mode }) {
    const isEditMode = mode === 'edit';
    const headingText = isEditMode
        ? 'Предложить правку события'
        : 'Добавить историческое событие';
    const subtitleText = isEditMode
        ? 'Форма предложения изменений для опубликованного исторического события с проверкой актуальности версии.'
        : 'Форма предложения события на ось времени с хронологической привязкой, форматированным описанием и медиа-материалами.';
    const defaultSubmitText = isEditMode
        ? 'Отправить правку на модерацию'
        : 'Отправить на модерацию';

    const html = `
        <section class="view-card create-event-view">
            <header class="view-card-header">
                <h1>${headingText}</h1>
                <p class="view-card-subtitle">${subtitleText}</p>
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

                <!-- Группа выбора стран события -->
                <div class="form-group">
                    <label class="form-label">Страны события <span class="required-star">*</span></label>
                    <div id="event-countries-picker"></div>
                    <div id="event-countries-error" class="form-field-error"></div>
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
                <div id="form-status-message" class="form-status-message" role="status" aria-live="polite"></div>

                <!-- Подвал формы с кнопкой отправки -->
                <div class="form-actions form-actions-create">
                    <button id="submit-event-btn" type="submit" class="btn btn-primary btn-submit-event">${defaultSubmitText}</button>
                </div>
            </form>
        </section>
    `;

    // Внутреннее состояние экземпляра представления
    let isUnmounted = false;
    let isSubmitting = false;
    let isEditReady = !isEditMode;
    let eventId = null;
    let baseUpdatedAt = null;
    let initialSnapshot = null;
    let loadController = null;

    let docRef = null;
    let markdownEditor = null;
    let countryPicker = null;
    const mediaItems = [];
    let formEl = null;
    let submitBtnEl = null;
    let addMediaBtnEl = null;
    let mediaListEl = null;
    let mediaCounterEl = null;
    let statusMessageEl = null;
    let reloadBtnEl = null;

    let onSubmitHandler = null;
    let onAddMediaHandler = null;
    let onReloadClickHandler = null;

    /**
     * Снимает слушатель с динамической кнопки перезагрузки формы (если она смонтирована).
     *
     * @returns {void}
     */
    function detachReloadButton() {
        if (reloadBtnEl && onReloadClickHandler) {
            reloadBtnEl.removeEventListener('click', onReloadClickHandler);
        }
        reloadBtnEl = null;
        onReloadClickHandler = null;
    }

    /**
     * Очищает блок общего статуса формы и снимает обработчик кнопки перезагрузки.
     *
     * @returns {void}
     */
    function clearStatusMessage() {
        detachReloadButton();
        if (statusMessageEl) {
            clearElement(statusMessageEl);
            statusMessageEl.className = 'form-status-message';
        }
    }

    /**
     * Отображает текстовое уведомление в блоке #form-status-message строго через textContent.
     *
     * @param {string} statusClass - Модификатор CSS-класса статуса (например, 'form-status-error').
     * @param {string} message - Текст уведомления.
     * @returns {void}
     */
    function showStatusMessage(statusClass, message) {
        if (!statusMessageEl) {
            return;
        }
        detachReloadButton();
        clearElement(statusMessageEl);
        statusMessageEl.className = `form-status-message ${statusClass} is-visible`;
        statusMessageEl.textContent = message;
    }

    /**
     * Отображает уведомление об успешной отправке заявки со ссылкой на личный кабинет /submissions.
     *
     * @param {number | string} submissionId - Идентификатор созданной заявки.
     * @returns {void}
     */
    function showSubmissionSuccessMessage(submissionId) {
        if (!statusMessageEl || !docRef) {
            return;
        }

        detachReloadButton();
        clearElement(statusMessageEl);
        statusMessageEl.className = 'form-status-message form-status-success is-visible';

        const displayId = submissionId !== undefined && submissionId !== null ? submissionId : '—';
        statusMessageEl.appendChild(
            docRef.createTextNode(`Заявка №${displayId} отправлена на модерацию. `)
        );

        const linkEl = docRef.createElement('a');
        linkEl.href = '/submissions';
        linkEl.setAttribute('href', '/submissions');
        linkEl.setAttribute('data-link', '');
        linkEl.textContent = 'Перейти к моим заявкам';
        statusMessageEl.appendChild(linkEl);
    }

    /**
     * Очищает видимые сообщения об ошибках валидации полей и общий статус формы.
     *
     * @returns {void}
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

        clearStatusMessage();
    }

    /**
     * Отображает ошибку валидации под конкретным полем ввода.
     *
     * @param {string} fieldId - Идентификатор контейнера ошибки.
     * @param {string} message - Текст сообщения об ошибке.
     * @returns {void}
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
     * @param {number} index - Индекс строки медиа-вложения.
     * @param {string | null} subField - Название подполя ('url', 'title', 'media_type', 'provider') или null.
     * @param {string} message - Текст сообщения об ошибке.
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
     *
     * @returns {void}
     */
    function updateMediaCounter() {
        if (mediaCounterEl) {
            mediaCounterEl.textContent = `${mediaItems.length} / ${MAX_MEDIA_ITEMS}`;
        }
        if (addMediaBtnEl) {
            addMediaBtnEl.disabled = !isEditReady || mediaItems.length >= MAX_MEDIA_ITEMS;
        }
    }

    /**
     * Создает и монтирует строку медиа-вложения в DOM-дерево с опциональным
     * предзаполнением значений в режиме правки события.
     *
     * @param {Document} doc - Контекст документа.
     * @param {Record<string, unknown> | null} [initialItem=null] - Исходный элемент медиа.
     * @returns {void}
     */
    function addMediaRow(doc, initialItem = null) {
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

        // Предзаполнение полей строки в режиме правки события
        if (initialItem && typeof initialItem === 'object') {
            if (
                typeof initialItem.media_type === 'string' &&
                ALLOWED_MEDIA_TYPES.includes(initialItem.media_type)
            ) {
                typeSelect.value = initialItem.media_type;
            }
            urlInput.value = typeof initialItem.url === 'string' ? initialItem.url : '';
            titleInput.value = typeof initialItem.title === 'string' ? initialItem.title : '';
        }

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

        if (initialItem) {
            updateHint();
        }
        updateMediaCounter();
    }

    /**
     * Блокирует или разблокирует элементы управления формы (например, во время
     * загрузки события или при недоступности целевой записи в режиме правки).
     *
     * @param {boolean} disabled - Флаг блокировки формы.
     * @returns {void}
     */
    function setEditControlsDisabled(disabled) {
        if (!formEl) {
            return;
        }
        const fields = formEl.querySelectorAll('input, select, textarea');
        fields.forEach((field) => {
            field.disabled = disabled;
        });

        if (countryPicker && typeof countryPicker.setDisabled === 'function') {
            countryPicker.setDisabled(disabled);
        }

        if (submitBtnEl) {
            submitBtnEl.disabled = disabled;
        }
        if (addMediaBtnEl) {
            addMediaBtnEl.disabled = disabled || mediaItems.length >= MAX_MEDIA_ITEMS;
        }
    }

    /**
     * Единая функция обработки ошибок HTTP-ответов (401, 403, 404, 409, 422)
     * и сетевых сбоев при загрузке события или отправке заявки.
     *
     * @param {unknown} err - Перехваченный объект исключения.
     * @param {number[]} [payloadRowIndexes=[]] - Карта соответствия индексов media_payload строкам DOM.
     * @returns {void}
     */
    function handleApiError(err, payloadRowIndexes = []) {
        const isApi = err instanceof ApiError;
        const status = isApi ? err.status : null;
        const detail = isApi ? err.detail : null;

        if (status === 401) {
            const nextPath = encodeURIComponent(getCurrentRelativePath());
            navigate(`/login?next=${nextPath}`, { replace: true });
            return;
        }

        if (status === 403) {
            showStatusMessage(
                'form-status-warning',
                'Недостаточно прав для выполнения этого действия.'
            );
            return;
        }

        if (status === 404) {
            showStatusMessage('form-status-error', 'Событие не найдено или не опубликовано');
            return;
        }

        if (status === 409) {
            if (!statusMessageEl || !docRef) {
                return;
            }
            detachReloadButton();
            clearElement(statusMessageEl);
            statusMessageEl.className = 'form-status-message form-status-warning is-visible';

            const conflictMessage =
                err.message || 'Данные события были изменены другим пользователем.';
            statusMessageEl.appendChild(
                docRef.createTextNode(isEditMode ? `${conflictMessage} ` : conflictMessage)
            );

            if (isEditMode) {
                const btn = docRef.createElement('button');
                btn.type = 'button';
                btn.id = 'reload-event-form-btn';
                btn.className = 'btn btn-secondary';
                btn.textContent = 'Перезагрузить форму';

                onReloadClickHandler = () => {
                    void loadEventForEdit();
                };
                reloadBtnEl = btn;
                btn.addEventListener('click', onReloadClickHandler);
                statusMessageEl.appendChild(btn);
            }
            return;
        }

        if (status === 422 && Array.isArray(detail)) {
            // Разбор Pydantic-ошибок валидации по полному структурному пути loc
            const unmappedErrors = [];
            detail.forEach((issue) => {
                const rawLoc = Array.isArray(issue.loc) ? issue.loc : [];
                const msg = issue.msg || 'Некорректное значение';
                const fullLocPath = rawLoc.map((part) => String(part)).join('.');

                // Отсечение ведущего сегмента 'body'
                const pathAfterBody =
                    rawLoc.length > 0 && rawLoc[0] === 'body' ? rawLoc.slice(1) : rawLoc.slice();
                const topField = pathAfterBody.length > 0 ? String(pathAfterBody[0]) : '';

                if (topField === 'media_payload') {
                    // Фильтрация служебного сегмента 'root' в моделях RootModel
                    const mediaPath = pathAfterBody.slice(1).filter((seg) => seg !== 'root');

                    if (mediaPath.length > 0 && /^\d+$/.test(String(mediaPath[0]))) {
                        const payloadIndex = parseInt(String(mediaPath[0]), 10);
                        const targetRowIndex =
                            payloadRowIndexes && payloadRowIndexes[payloadIndex] !== undefined
                                ? payloadRowIndexes[payloadIndex]
                                : payloadIndex;
                        const rawSubField = mediaPath.length > 1 ? String(mediaPath[1]) : null;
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
                } else if (topField === 'country_codes') {
                    showFieldError('event-countries-error', msg);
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
                        unmappedErrors.push(`${fullLocPath ? fullLocPath + ': ' : ''}${msg}`);
                    }
                } else {
                    unmappedErrors.push(`${fullLocPath ? fullLocPath + ': ' : ''}${msg}`);
                }
            });

            if (unmappedErrors.length > 0) {
                showStatusMessage('form-status-error', unmappedErrors.join('; '));
            }
            return;
        }

        showStatusMessage(
            'form-status-error',
            err?.message || 'Не удалось выполнить запрос. Проверьте соединение с сервером.'
        );
    }

    /**
     * Загружает опубликованное событие по идентификатору eventId в режиме правки,
     * заполняет все поля формы и фиксирует эталонный снимок и исходную строку updated_at.
     *
     * @returns {Promise<void>}
     */
    async function loadEventForEdit() {
        if (isUnmounted || !formEl || !docRef || eventId === null) {
            return;
        }

        if (loadController !== null) {
            loadController.abort();
        }

        const controller = new AbortController();
        loadController = controller;

        isEditReady = false;
        baseUpdatedAt = null;
        initialSnapshot = null;

        clearFieldErrors();
        setEditControlsDisabled(true);
        showStatusMessage('form-status-info', 'Загрузка данных события...');

        try {
            const eventData = await fetchEventById(eventId, controller.signal);

            if (isUnmounted || controller.signal.aborted) {
                return;
            }

            // Сохранение точной исходной строки updated_at с микросекундами без преобразования в Date
            baseUpdatedAt = typeof eventData.updated_at === 'string' ? eventData.updated_at : null;

            const normalizedCountries = normalizeEventCountryCodes(eventData.country_codes);

            const titleInput = formEl.querySelector('#event-title');
            const startDateInput = formEl.querySelector('#event-start-date');
            const endDateInput = formEl.querySelector('#event-end-date');
            const categorySelect = formEl.querySelector('#event-category');
            const rankSelect = formEl.querySelector('#event-rank');

            if (titleInput) {
                titleInput.value = eventData.title || '';
            }
            if (startDateInput) {
                startDateInput.value = formatDateTimeInput(eventData.start_date);
            }
            if (endDateInput) {
                endDateInput.value =
                    eventData.end_date !== null && eventData.end_date !== undefined
                        ? formatDateTimeInput(eventData.end_date)
                        : '';
            }
            if (categorySelect) {
                categorySelect.value = eventData.category || '';
            }
            if (rankSelect) {
                rankSelect.value = eventData.rank || 'year';
            }
            if (countryPicker && typeof countryPicker.setValue === 'function') {
                countryPicker.setValue(normalizedCountries);
            }
            if (markdownEditor) {
                markdownEditor.setValue(eventData.description || '');
            }

            clearElement(mediaListEl);
            mediaItems.length = 0;

            if (Array.isArray(eventData.media_payload)) {
                const limit = Math.min(eventData.media_payload.length, MAX_MEDIA_ITEMS);
                for (let i = 0; i < limit; i++) {
                    addMediaRow(docRef, eventData.media_payload[i]);
                }
            }

            initialSnapshot = {
                title: (eventData.title || '').trim(),
                start_date: eventData.start_date,
                end_date: eventData.end_date ?? null,
                category: eventData.category || '',
                rank: eventData.rank || 'year',
                country_codes: normalizedCountries,
                description:
                    typeof eventData.description === 'string' &&
                    eventData.description.trim().length > 0
                        ? eventData.description.trim()
                        : null,
                media_payload:
                    Array.isArray(eventData.media_payload) && eventData.media_payload.length > 0
                        ? eventData.media_payload
                        : null,
            };

            isEditReady = true;
            setEditControlsDisabled(false);
            updateMediaCounter();
            clearStatusMessage();
        } catch (err) {
            if (
                isUnmounted ||
                controller.signal.aborted ||
                (err && err.name === 'AbortError')
            ) {
                return;
            }

            isEditReady = false;
            setEditControlsDisabled(true);
            handleApiError(err, []);
        } finally {
            if (loadController === controller) {
                loadController = null;
            }
        }
    }

    /**
     * Идемпотентно освобождает ресурсы, отменяет активную загрузку события,
     * уничтожает редактор Markdown и мультиселект стран, снимает все слушатели DOM.
     *
     * @returns {void}
     */
    function unmount() {
        if (isUnmounted) {
            return;
        }

        isUnmounted = true;

        if (loadController !== null) {
            loadController.abort();
            loadController = null;
        }

        detachReloadButton();

        if (markdownEditor) {
            markdownEditor.destroy();
            markdownEditor = null;
        }

        if (countryPicker) {
            countryPicker.destroy();
            countryPicker = null;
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
            clearElement(mediaListEl);
        }
        mediaItems.length = 0;

        initialSnapshot = null;
        baseUpdatedAt = null;
        docRef = null;
        formEl = null;
        submitBtnEl = null;
        addMediaBtnEl = null;
        mediaListEl = null;
        mediaCounterEl = null;
        statusMessageEl = null;
    }

    /**
     * Монтирует обработчики событий, наполняет категории, инициализирует редактор Markdown
     * и компонент выбора стран, в режиме правки запускает асинхронную загрузку события.
     *
     * @param {HTMLElement} container - Родительский DOM-контейнер страницы.
     * @returns {() => void} Функция очистки ресурсов представления.
     */
    function mount(container) {
        if (!container || isUnmounted) {
            return unmount;
        }

        const doc = container.ownerDocument || globalThis.document;
        docRef = doc;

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

        const countriesMountPoint = container.querySelector('#event-countries-picker');
        if (countriesMountPoint) {
            countryPicker = createCountryPicker(countriesMountPoint, {
                initialCodes: [DEFAULT_COUNTRY_CODE],
            });
        }

        onAddMediaHandler = () => {
            if (!isEditReady) {
                return;
            }
            addMediaRow(doc);
        };
        if (addMediaBtnEl) {
            addMediaBtnEl.addEventListener('click', onAddMediaHandler);
        }

        onSubmitHandler = async (e) => {
            e.preventDefault();

            if (isSubmitting || isUnmounted) {
                return;
            }

            if (isEditMode && (!isEditReady || !initialSnapshot || !baseUpdatedAt)) {
                showStatusMessage('form-status-error', 'Событие не найдено или не опубликовано');
                return;
            }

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
            const countryCodesVal = normalizeEventCountryCodes(
                countryPicker ? countryPicker.getValue() : [DEFAULT_COUNTRY_CODE]
            );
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
                        provider: mType === 'image' || mType === 'link' ? null : resolved.provider,
                    });
                    payloadRowIndexes.push(i);
                }
            }

            if (hasErrors) {
                return;
            }

            const currentValues = {
                title: titleVal,
                start_date: parsedStart.timestamp,
                end_date: parsedEnd.timestamp,
                category: categoryVal,
                rank: rankVal,
                country_codes: countryCodesVal,
                description: descriptionVal.length > 0 ? descriptionVal : null,
                media_payload: parsedMedia.length > 0 ? parsedMedia : null,
            };

            // В режиме правки отправляем только дельту изменений и точную строку base_updated_at
            let requestPayload = currentValues;
            if (isEditMode) {
                const diff = buildEditDiffPayload(initialSnapshot, currentValues);
                if (Object.keys(diff).length === 0) {
                    showStatusMessage('form-status-warning', 'Изменений нет');
                    return;
                }
                requestPayload = {
                    ...diff,
                    base_updated_at: baseUpdatedAt,
                };
            }

            isSubmitting = true;
            if (submitBtnEl) {
                submitBtnEl.disabled = true;
                submitBtnEl.textContent = 'Отправка...';
            }

            try {
                const createdSubmission = isEditMode
                    ? await proposeEventEdit(eventId, requestPayload)
                    : await createSubmission(requestPayload);

                if (isUnmounted) {
                    return;
                }

                const submissionId =
                    createdSubmission?.id ?? createdSubmission?.submission_id ?? '—';
                showSubmissionSuccessMessage(submissionId);

                if (!isEditMode) {
                    // Сброс формы после успешной подачи заявки на новое событие
                    formEl.reset();
                    if (markdownEditor) {
                        markdownEditor.setValue('');
                    }
                    if (countryPicker && typeof countryPicker.setValue === 'function') {
                        countryPicker.setValue([DEFAULT_COUNTRY_CODE]);
                    }
                    clearElement(mediaListEl);
                    mediaItems.length = 0;
                    updateMediaCounter();
                }
            } catch (err) {
                if (isUnmounted) {
                    return;
                }
                handleApiError(err, payloadRowIndexes);
            } finally {
                isSubmitting = false;
                if (!isUnmounted && submitBtnEl) {
                    submitBtnEl.disabled = isEditMode && !isEditReady;
                    submitBtnEl.textContent = defaultSubmitText;
                }
            }
        };

        if (formEl) {
            formEl.addEventListener('submit', onSubmitHandler);
        }

        // Инициализация режима правки события после готовности всех элементов формы
        if (isEditMode) {
            const searchStr =
                typeof window !== 'undefined' && window.location ? window.location.search : '';
            eventId = parsePositiveIntId(searchStr);

            if (eventId === null) {
                isEditReady = false;
                setEditControlsDisabled(true);
                showStatusMessage('form-status-error', 'Событие не найдено или не опубликовано');
            } else {
                void loadEventForEdit();
            }
        }

        return unmount;
    }

    return {
        html,
        mount,
        unmount,
    };
}

/**
 * Создает экземпляр экрана подачи заявки на добавление нового исторического события.
 *
 * @returns {{
 *   html: string,
 *   mount: (container: HTMLElement) => (() => void),
 *   unmount: () => void
 * }} Контракт жизненного цикла представления.
 */
export function renderCreateEvent() {
    return createEventFormView({ mode: 'create' });
}

/**
 * Создает экземпляр экрана предложения правки существующего опубликованного события.
 *
 * @returns {{
 *   html: string,
 *   mount: (container: HTMLElement) => (() => void),
 *   unmount: () => void
 * }} Контракт жизненного цикла представления.
 */
export function renderEditEvent() {
    return createEventFormView({ mode: 'edit' });
}
