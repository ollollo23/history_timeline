/**
 * Иммутабельный модуль управления состоянием фильтра стран платформы History Timeline
 * и безопасной персистентности настроек в Web Storage (localStorage).
 *
 * Архитектурные инварианты модуля:
 * 1. Все объекты состояния и вложенные массивы выбранных кодов глубоко заморожены (Object.freeze).
 * 2. В режиме 'world' («Весь мир») массив selected всегда пуст ([]).
 * 3. В режиме 'selected' массив selected содержит от 1 до MAX_COUNTRY_FILTER_ITEMS уникальных
 *    канонических кодов ISO 3166-1 alpha-2 / XA, отсортированных в порядке ASCII.
 * 4. Выбор всех 196 стран справочника автоматически сворачивается в режим 'world'.
 * 5. Модуль изолирован от DOM (document) и безопасно обрабатывает отсутствие или блокировку localStorage.
 */

import {
    MAX_COUNTRY_FILTER_ITEMS,
    COUNTRY_FILTER_STORAGE_KEY,
    COUNTRY_FILTER_VERSION,
} from './constants.js';
import {
    COUNTRY_CODES,
    DEFAULT_COUNTRY_CODE,
    normalizeCountryCode,
    normalizeCountryCodes,
} from './countries.js';

/**
 * Формирует глубоко замороженный объект состояния фильтра стран.
 * Гарантирует неизменяемость как внешнего дескриптора состояния, так и массива selected.
 *
 * @param {'world' | 'selected'} mode - Режим работы фильтра стран.
 * @param {string[]} [selected=[]] - Массив канонических кодов стран в порядке ASCII.
 * @returns {Readonly<{ version: number, mode: 'world' | 'selected', selected: ReadonlyArray<string> }>}
 */
function freezeCountryFilterState(mode, selected = []) {
    return Object.freeze({
        version: COUNTRY_FILTER_VERSION,
        mode,
        selected: Object.freeze([...selected]),
    });
}

/**
 * Возвращает каноническое замороженное состояние фильтра стран по умолчанию
 * (режим точечного выбора с активной страной DEFAULT_COUNTRY_CODE — Россия 'RU').
 *
 * @returns {Readonly<{ version: number, mode: 'selected', selected: ReadonlyArray<string> }>}
 */
export function createDefaultCountryFilterState() {
    const defaultCodes = normalizeCountryCodes([DEFAULT_COUNTRY_CODE]);
    return freezeCountryFilterState('selected', defaultCodes);
}

/**
 * Валидирует и приводит произвольное входное значение к каноническому
 * глубоко замороженному состоянию фильтра стран.
 *
 * Правила нормализации:
 * - Некорректные структуры, неподдерживаемые версии схемы или неизвестные режимы
 *   сбрасываются к состоянию по умолчанию (['RU']).
 * - Режим 'world' всегда канонизируется с пустым замороженным массивом selected: [].
 * - В режиме 'selected' коды очищаются, дедуплицируются, сортируются по ASCII
 *   и ограничиваются сверху порогом MAX_COUNTRY_FILTER_ITEMS.
 * - Пустой массив selected сбрасывается к состоянию по умолчанию (['RU']).
 * - Выбор всех стран справочника (196 кодов) автоматически переводится в режим 'world'.
 *
 * @param {unknown} raw - Произвольный объект состояния (например, из JSON.parse).
 * @returns {Readonly<{ version: number, mode: 'world' | 'selected', selected: ReadonlyArray<string> }>}
 */
export function normalizeCountryFilterState(raw) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return createDefaultCountryFilterState();
    }

    if (raw.version !== undefined && raw.version !== COUNTRY_FILTER_VERSION) {
        return createDefaultCountryFilterState();
    }

    if (raw.mode !== 'world' && raw.mode !== 'selected') {
        return createDefaultCountryFilterState();
    }

    if (raw.mode === 'world') {
        return freezeCountryFilterState('world', []);
    }

    const normalizedSelected = normalizeCountryCodes(raw.selected).slice(
        0,
        MAX_COUNTRY_FILTER_ITEMS,
    );

    if (normalizedSelected.length === 0) {
        return createDefaultCountryFilterState();
    }

    if (normalizedSelected.length >= COUNTRY_CODES.length) {
        return freezeCountryFilterState('world', []);
    }

    return freezeCountryFilterState('selected', normalizedSelected);
}

/**
 * Проверяет, находится ли фильтр стран в режиме «Весь мир» (без ограничений по странам).
 *
 * @param {unknown} state - Текущее состояние фильтра стран.
 * @returns {boolean} Истина, если активен режим 'world'.
 */
export function isWorldSelected(state) {
    const normalized = normalizeCountryFilterState(state);
    return normalized.mode === 'world';
}

/**
 * Переводит фильтр стран в режим «Весь мир» ('world') с пустым списком selected.
 *
 * @param {unknown} [state] - Текущее состояние фильтра стран (для единообразия редьюсеров).
 * @returns {Readonly<{ version: number, mode: 'world', selected: ReadonlyArray<string> }>}
 */
export function selectWorld(state) {
    if (
        typeof state === 'object'
        && state !== null
        && state.version === COUNTRY_FILTER_VERSION
        && state.mode === 'world'
        && Array.isArray(state.selected)
        && state.selected.length === 0
        && Object.isFrozen(state)
        && Object.isFrozen(state.selected)
    ) {
        return state;
    }

    return freezeCountryFilterState('world', []);
}

/**
 * Устанавливает выбор строго одной указанной страны в режиме 'selected'.
 * При передаче невалидного кода возвращает нормализованное исходное состояние без изменений.
 *
 * @param {unknown} state - Текущее состояние фильтра стран.
 * @param {unknown} code - Двухбуквенный код страны ISO 3166-1 alpha-2 или 'XA'.
 * @returns {Readonly<{ version: number, mode: 'world' | 'selected', selected: ReadonlyArray<string> }>}
 */
export function selectOnlyCountry(state, code) {
    const current = normalizeCountryFilterState(state);
    const normalizedCode = normalizeCountryCode(code);

    if (normalizedCode === null) {
        return current;
    }

    return freezeCountryFilterState('selected', [normalizedCode]);
}

/**
 * Переключает активность указанной страны в состоянии фильтра:
 * - При невалидном коде возвращает нормализованное состояние без изменений.
 * - Из режима 'world' переводит фильтр в режим 'selected' со всеми странами справочника,
 *   кроме исключаемого кода (195 стран в порядке ASCII).
 * - В режиме 'selected' снимает выбранную страну (если выбрано более одной страны)
 *   либо добавляет отсутствующую страну с автоматическим переходом в 'world' при выборе всех 196.
 *
 * @param {unknown} state - Текущее состояние фильтра стран.
 * @param {unknown} code - Переключаемый двухбуквенный код страны или 'XA'.
 * @returns {Readonly<{ version: number, mode: 'world' | 'selected', selected: ReadonlyArray<string> }>}
 */
export function toggleCountry(state, code) {
    const current = normalizeCountryFilterState(state);
    const normalizedCode = normalizeCountryCode(code);

    if (normalizedCode === null) {
        return current;
    }

    if (current.mode === 'world') {
        const remainingCodes = COUNTRY_CODES.filter((item) => item !== normalizedCode);
        return normalizeCountryFilterState({
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: remainingCodes,
        });
    }

    if (current.selected.includes(normalizedCode)) {
        if (current.selected.length <= 1) {
            return current;
        }

        const nextSelected = current.selected.filter((item) => item !== normalizedCode);
        return normalizeCountryFilterState({
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: nextSelected,
        });
    }

    const nextSelected = [...current.selected, normalizedCode];
    return normalizeCountryFilterState({
        version: COUNTRY_FILTER_VERSION,
        mode: 'selected',
        selected: nextSelected,
    });
}

/**
 * Формирует объект параметров запроса для сетевого слоя таймлайна.
 * Возвращает пустой массив countries в режиме 'world' и новый изменяемый массив
 * канонических кодов стран в режиме 'selected' для защиты внутреннего состояния от мутаций.
 *
 * @param {unknown} state - Текущее состояние фильтра стран.
 * @returns {{ countries: string[] }} Объект параметров запроса фильтра стран.
 */
export function getCountryRequest(state) {
    const normalized = normalizeCountryFilterState(state);

    if (normalized.mode === 'world') {
        return { countries: [] };
    }

    return { countries: [...normalized.selected] };
}

/**
 * Безопасно извлекает стандартное локальное хранилище браузера (window.localStorage).
 * Перехватывает ошибки безопасности в приватном режиме и отсутствие window в Node.js.
 *
 * @returns {Storage | null} Экземпляр Web Storage либо null при недоступности.
 */
function resolveDefaultStorage() {
    try {
        if (typeof window === 'undefined' || !window.localStorage) {
            return null;
        }
        return window.localStorage;
    } catch {
        return null;
    }
}

/**
 * Загружает и нормализует состояние фильтра стран из Web Storage.
 * При отсутствии данных, повреждении JSON или ошибке доступа к хранилищу
 * возвращает состояние по умолчанию (['RU']).
 *
 * @param {Storage | null} [storage] - Пользовательский объект хранилища (для тестов) или undefined.
 * @returns {Readonly<{ version: number, mode: 'world' | 'selected', selected: ReadonlyArray<string> }>}
 */
export function loadCountryFilterState(storage) {
    const targetStorage = storage !== undefined ? storage : resolveDefaultStorage();

    if (!targetStorage || typeof targetStorage.getItem !== 'function') {
        return createDefaultCountryFilterState();
    }

    try {
        const rawValue = targetStorage.getItem(COUNTRY_FILTER_STORAGE_KEY);
        if (typeof rawValue !== 'string' || rawValue.length === 0) {
            return createDefaultCountryFilterState();
        }

        const parsed = JSON.parse(rawValue);
        return normalizeCountryFilterState(parsed);
    } catch {
        return createDefaultCountryFilterState();
    }
}

/**
 * Нормализует и сохраняет состояние фильтра стран в Web Storage.
 * Безопасно перехватывает ошибки переполнения квоты или блокировки хранилища без выброса исключений.
 *
 * @param {unknown} state - Сохраняемое состояние фильтра стран.
 * @param {Storage | null} [storage] - Пользовательский объект хранилища (для тестов) или undefined.
 * @returns {boolean} Истина при успешной записи в хранилище, иначе ложь.
 */
export function saveCountryFilterState(state, storage) {
    const normalized = normalizeCountryFilterState(state);
    const targetStorage = storage !== undefined ? storage : resolveDefaultStorage();

    if (!targetStorage || typeof targetStorage.setItem !== 'function') {
        return false;
    }

    try {
        targetStorage.setItem(
            COUNTRY_FILTER_STORAGE_KEY,
            JSON.stringify(normalized),
        );
        return true;
    } catch {
        return false;
    }
}
