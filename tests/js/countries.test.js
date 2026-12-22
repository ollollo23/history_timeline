import { describe, it, expect } from 'vitest';
import {
    COUNTRY_REGISTRY,
    DEFAULT_COUNTRY_CODE,
    getCountryLabel,
    normalizeCountryCode,
    normalizeCountryCodes,
    searchCountries,
} from '../../frontend/js/timeline/countries.js';

describe('COUNTRY_REGISTRY и константы справочника', () => {
    it('содержит ровно 196 записей', () => {
        expect(COUNTRY_REGISTRY.length).toBe(196);
    });

    it('гарантирует уникальность всех кодов стран', () => {
        const codes = new Set(COUNTRY_REGISTRY.map((c) => c.code));
        expect(codes.size).toBe(196);
    });

    it('валидирует формат ISO 3166-1 alpha-2 и непустое название для каждой записи', () => {
        for (const entry of COUNTRY_REGISTRY) {
            expect(entry.code).toMatch(/^[A-Z]{2}$/);
            expect(typeof entry.label).toBe('string');
            expect(entry.label.trim().length).toBeGreaterThan(0);
        }
    });

    it('устанавливает DEFAULT_COUNTRY_CODE равным RU', () => {
        expect(DEFAULT_COUNTRY_CODE).toBe('RU');
    });

    it('содержит RU на первой позиции и XA на второй позиции', () => {
        expect(COUNTRY_REGISTRY[0].code).toBe('RU');
        expect(COUNTRY_REGISTRY[1].code).toBe('XA');
    });

    it('обеспечивает глубокую неизменяемость справочника и всех его записей', () => {
        expect(Object.isFrozen(COUNTRY_REGISTRY)).toBe(true);
        for (const entry of COUNTRY_REGISTRY) {
            expect(Object.isFrozen(entry)).toBe(true);
        }
    });
});

describe('normalizeCountryCode', () => {
    it('приводит валидные коды в нижнем/смешанном регистре и с пробелами к верхнему регистру', () => {
        expect(normalizeCountryCode('ru')).toBe('RU');
        expect(normalizeCountryCode(' xa ')).toBe('XA');
        expect(normalizeCountryCode('De')).toBe('DE');
    });

    it('возвращает null для неизвестных, пустых и некорректных строковых кодов', () => {
        expect(normalizeCountryCode('ZZ')).toBeNull();
        expect(normalizeCountryCode('XX')).toBeNull();
        expect(normalizeCountryCode('RUS')).toBeNull();
        expect(normalizeCountryCode('R')).toBeNull();
        expect(normalizeCountryCode('')).toBeNull();
        expect(normalizeCountryCode('   ')).toBeNull();
    });

    it('возвращает null для нестроковых значений', () => {
        expect(normalizeCountryCode(null)).toBeNull();
        expect(normalizeCountryCode(undefined)).toBeNull();
        expect(normalizeCountryCode(123)).toBeNull();
        expect(normalizeCountryCode({})).toBeNull();
        expect(normalizeCountryCode([])).toBeNull();
        expect(normalizeCountryCode(true)).toBeNull();
    });
});

describe('normalizeCountryCodes', () => {
    it('удаляет дубликаты, отбрасывает невалидные коды и сортирует массив в порядке ASCII', () => {
        const input = ['ru', 'DE', 'RU', 'ZZ', '', null, 'xa'];
        expect(normalizeCountryCodes(input)).toEqual(['DE', 'RU', 'XA']);
    });

    it('возвращает пустой массив для пустого массива, null, undefined и не-массивов', () => {
        expect(normalizeCountryCodes([])).toEqual([]);
        expect(normalizeCountryCodes(null)).toEqual([]);
        expect(normalizeCountryCodes(undefined)).toEqual([]);
        expect(normalizeCountryCodes('RU')).toEqual([]);
        expect(normalizeCountryCodes(42)).toEqual([]);
        expect(normalizeCountryCodes({})).toEqual([]);
    });
});

describe('getCountryLabel', () => {
    it('возвращает русское название для известных кодов в любом регистре', () => {
        expect(getCountryLabel('RU')).toBe('Россия');
        expect(getCountryLabel('ru')).toBe('Россия');
        expect(getCountryLabel('XA')).toContain('Древний мир');
    });

    it('не выбрасывает исключение для неизвестных кодов и возвращает безопасную строку', () => {
        expect(getCountryLabel('ZZ')).toBe('ZZ');
        expect(typeof getCountryLabel('')).toBe('string');
        expect(typeof getCountryLabel(null)).toBe('string');
        expect(typeof getCountryLabel(undefined)).toBe('string');
    });
});

describe('searchCountries', () => {
    it('возвращает все 196 записей с сохранением порядка при пустом, пробельном запросе, null или undefined', () => {
        const emptyResult = searchCountries('');
        expect(emptyResult.length).toBe(196);
        expect(emptyResult[0].code).toBe('RU');
        expect(emptyResult[1].code).toBe('XA');

        expect(searchCountries('   ').length).toBe(196);
        expect(searchCountries(null).length).toBe(196);
        expect(searchCountries(undefined).length).toBe(196);
    });

    it('выполняет регистронезависимый поиск по русскому имени', () => {
        const byRuLower = searchCountries('росс');
        expect(byRuLower.some((c) => c.code === 'RU')).toBe(true);

        const byRuUpper = searchCountries('РОСС');
        expect(byRuUpper.some((c) => c.code === 'RU')).toBe(true);

        const byXa = searchCountries('древний мир');
        expect(byXa.some((c) => c.code === 'XA')).toBe(true);
    });

    it('выполняет регистронезависимый поиск по ISO-коду', () => {
        const byRuCode = searchCountries('ru');
        expect(byRuCode.some((c) => c.code === 'RU')).toBe(true);

        const byXaCode = searchCountries('xa');
        expect(byXaCode.some((c) => c.code === 'XA')).toBe(true);
    });

    it('возвращает пустой массив при отсутствии совпадений', () => {
        expect(searchCountries('несуществующаястрана12345')).toEqual([]);
    });
});
