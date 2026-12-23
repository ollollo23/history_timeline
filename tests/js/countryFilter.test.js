// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COUNTRY_FILTER_VERSION } from '../../frontend/js/timeline/constants.js';
import {
    createDefaultCountryFilterState,
    getCountryRequest,
    isWorldSelected,
    loadCountryFilterState,
    normalizeCountryFilterState,
    saveCountryFilterState,
    selectOnlyCountry,
    selectWorld,
    toggleCountry,
} from '../../frontend/js/timeline/countryFilter.js';
import { COUNTRY_REGISTRY, DEFAULT_COUNTRY_CODE } from '../../frontend/js/timeline/countries.js';

function createStorageMock() {
    const store = new Map();
    return {
        getItem(key) {
            return store.has(key) ? store.get(key) : null;
        },
        setItem(key, value) {
            store.set(String(key), String(value));
        },
        removeItem(key) {
            store.delete(key);
        },
        clear() {
            store.clear();
        },
    };
}

let storageMock;

beforeEach(() => {
    storageMock = createStorageMock();
    vi.stubGlobal('localStorage', storageMock);
    vi.restoreAllMocks();
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('Состояние по умолчанию и базовые предикаты', () => {
    it('возвращает каноническое состояние по умолчанию { version: 1, mode: selected, selected: [RU] }', () => {
        const state = createDefaultCountryFilterState();
        expect(state).toEqual({
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: [DEFAULT_COUNTRY_CODE],
        });
    });

    it('корректно вычисляет isWorldSelected для режимов selected и world', () => {
        const defaultState = createDefaultCountryFilterState();
        expect(isWorldSelected(defaultState)).toBe(false);

        const worldState = selectWorld(defaultState);
        expect(isWorldSelected(worldState)).toBe(true);
    });
});

describe('Переходы между режимами world и selected', () => {
    it('selectWorld переводит состояние в режим world', () => {
        const state = createDefaultCountryFilterState();
        const worldState = selectWorld(state);
        expect(worldState.mode).toBe('world');
        expect(isWorldSelected(worldState)).toBe(true);
    });

    it('selectOnlyCountry переводит состояние из world или selected к одной указанной стране', () => {
        const fromDefault = selectOnlyCountry(createDefaultCountryFilterState(), 'de');
        expect(fromDefault).toEqual({
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: ['DE'],
        });

        const fromWorld = selectOnlyCountry(selectWorld(createDefaultCountryFilterState()), 'de');
        expect(fromWorld).toEqual({
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: ['DE'],
        });
    });

    it('selectOnlyCountry игнорирует невалидный код и сохраняет текущее состояние', () => {
        const initial = {
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: ['DE', 'RU'],
        };
        const result = selectOnlyCountry(initial, 'ZZ');
        expect(result).toEqual(initial);
    });

    it('toggleCountry добавляет отсутствующую страну с сохранением сортировки ASCII', () => {
        const initial = {
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: ['RU'],
        };
        const updated = toggleCountry(initial, 'DE');
        expect(updated).toEqual({
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: ['DE', 'RU'],
        });
    });

    it('toggleCountry удаляет существующую страну, если в selected больше одной страны', () => {
        const initial = {
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: ['DE', 'RU'],
        };
        const updated = toggleCountry(initial, 'DE');
        expect(updated).toEqual({
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: ['RU'],
        });
    });

    it('toggleCountry запрещает снятие последней оставшейся страны', () => {
        const initial = {
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: ['RU'],
        };
        const updated = toggleCountry(initial, 'RU');
        expect(updated).toEqual({
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: ['RU'],
        });
    });

    it('toggleCountry из режима world переводит состояние в selected со всеми остальными странами', () => {
        const worldState = selectWorld(createDefaultCountryFilterState());
        const updated = toggleCountry(worldState, 'RU');
        expect(updated.mode).toBe('selected');
        expect(updated.selected.length).toBe(COUNTRY_REGISTRY.length - 1);
        expect(updated.selected.includes('RU')).toBe(false);
    });
});

describe('getCountryRequest', () => {
    it('возвращает { countries: [] } в режиме world', () => {
        const worldState = selectWorld(createDefaultCountryFilterState());
        expect(getCountryRequest(worldState)).toEqual({ countries: [] });
    });

    it('возвращает { countries: [...] } с каноническим отсортированным массивом кодов в режиме selected', () => {
        const state = {
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: ['DE', 'RU'],
        };
        expect(getCountryRequest(state)).toEqual({ countries: ['DE', 'RU'] });
    });
});

describe('normalizeCountryFilterState', () => {
    it('сбрасывает к состоянию по умолчанию при некорректных входных данных', () => {
        const expected = {
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: ['RU'],
        };
        expect(normalizeCountryFilterState(null)).toEqual(expected);
        expect(normalizeCountryFilterState(undefined)).toEqual(expected);
        expect(normalizeCountryFilterState('RU')).toEqual(expected);
        expect(normalizeCountryFilterState(42)).toEqual(expected);
        expect(normalizeCountryFilterState({})).toEqual(expected);
        expect(normalizeCountryFilterState({ mode: 'unknown', selected: ['DE'] })).toEqual(expected);
        expect(normalizeCountryFilterState({ mode: 'selected', selected: [] })).toEqual(expected);
    });

    it('очищает невалидные коды, удаляет дубликаты и сортирует selected', () => {
        const normalized = normalizeCountryFilterState({
            mode: 'selected',
            selected: ['ru', 'ZZ', 'xa', 'RU'],
        });
        expect(normalized).toEqual({
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: ['RU', 'XA'],
        });
    });
});

describe('loadCountryFilterState и saveCountryFilterState (устойчивость к отказам Web Storage)', () => {
    it('корректно сохраняет и восстанавливает состояние в режимах selected и world', () => {
        const selectedState = {
            version: COUNTRY_FILTER_VERSION,
            mode: 'selected',
            selected: ['DE', 'RU'],
        };
        saveCountryFilterState(selectedState);
        expect(loadCountryFilterState()).toEqual(selectedState);

        const worldState = selectWorld(selectedState);
        saveCountryFilterState(worldState);
        expect(isWorldSelected(loadCountryFilterState())).toBe(true);
    });

    it('возвращает состояние по умолчанию при поврежденном JSON в localStorage', () => {
        vi.spyOn(storageMock, 'getItem').mockReturnValue('{broken');
        expect(() => loadCountryFilterState()).not.toThrow();
        expect(loadCountryFilterState()).toEqual(createDefaultCountryFilterState());
    });

    it('не выбрасывает исключение при SecurityError в localStorage.getItem', () => {
        vi.spyOn(storageMock, 'getItem').mockImplementation(() => {
            const err = new Error('Access denied');
            err.name = 'SecurityError';
            throw err;
        });
        expect(() => loadCountryFilterState()).not.toThrow();
        expect(loadCountryFilterState()).toEqual(createDefaultCountryFilterState());
    });

    it('не выбрасывает исключение при QuotaExceededError в localStorage.setItem', () => {
        vi.spyOn(storageMock, 'setItem').mockImplementation(() => {
            const err = new Error('Quota exceeded');
            err.name = 'QuotaExceededError';
            throw err;
        });
        expect(() =>
            saveCountryFilterState({
                version: COUNTRY_FILTER_VERSION,
                mode: 'selected',
                selected: ['RU'],
            })
        ).not.toThrow();
    });
});
