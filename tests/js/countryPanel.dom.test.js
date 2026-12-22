// @vitest-environment happy-dom

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCountryPanel } from '../../frontend/js/components/countryPanel.js';
import {
    createDefaultCountryFilterState,
    selectWorld,
} from '../../frontend/js/timeline/countryFilter.js';

describe('Компонент панели фильтра стран (countryPanel.js)', () => {
    let container;
    let panel;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        panel = null;
    });

    afterEach(() => {
        if (panel && typeof panel.destroy === 'function') {
            panel.destroy();
            panel = null;
        }
        if (container && container.parentNode) {
            container.parentNode.removeChild(container);
        }
        container = null;
        vi.restoreAllMocks();
    });

    describe('Кнопка «Весь мир» и чипы выбранных стран', () => {
        it('при состоянии по умолчанию ([RU]) отображает чип России и неактивную кнопку «Весь мир»', () => {
            const initialState = createDefaultCountryFilterState();
            panel = createCountryPanel(container, {
                initialState,
                onChange: vi.fn(),
            });

            const worldBtn = container.querySelector('.country-panel__world-btn');
            expect(worldBtn).not.toBeNull();
            expect(worldBtn.getAttribute('aria-pressed')).toBe('false');
            expect(worldBtn.classList.contains('is-active')).toBe(false);

            const chipsText = container.textContent || '';
            expect(chipsText).toContain('Россия');
        });

        it('клик по кнопке «Весь мир» переводит панель в режим world и вызывает onChange', () => {
            const onChange = vi.fn();
            panel = createCountryPanel(container, {
                initialState: createDefaultCountryFilterState(),
                onChange,
            });

            const worldBtn = container.querySelector('.country-panel__world-btn');
            expect(worldBtn).not.toBeNull();

            worldBtn.click();

            expect(onChange).toHaveBeenCalledTimes(1);
            const nextState = onChange.mock.calls[0][0];
            expect(nextState.mode).toBe('world');
            expect(worldBtn.getAttribute('aria-pressed')).toBe('true');
            expect(worldBtn.classList.contains('is-active')).toBe(true);
        });
    });

    describe('Открытие, закрытие и поиск в выпадающем списке', () => {
        it('по умолчанию выпадающий список скрыт', () => {
            panel = createCountryPanel(container, {
                initialState: createDefaultCountryFilterState(),
                onChange: vi.fn(),
            });

            const dropdown = container.querySelector('.country-panel__dropdown');
            expect(dropdown).not.toBeNull();
            expect(dropdown.hidden).toBe(true);
        });

        it('клик по кнопке раскрытия открывает список и делает поле поиска доступным', () => {
            panel = createCountryPanel(container, {
                initialState: createDefaultCountryFilterState(),
                onChange: vi.fn(),
            });

            const toggleBtn = container.querySelector('.country-panel__toggle-btn');
            const dropdown = container.querySelector('.country-panel__dropdown');
            expect(toggleBtn).not.toBeNull();
            expect(dropdown).not.toBeNull();

            toggleBtn.click();

            expect(dropdown.hidden).toBe(false);
            const searchInput = dropdown.querySelector('input[type="search"], input[type="text"]');
            expect(searchInput).not.toBeNull();
            expect(searchInput.disabled).toBe(false);
        });

        it('нажатие клавиши Escape на document закрывает открытый поповер', () => {
            panel = createCountryPanel(container, {
                initialState: createDefaultCountryFilterState(),
                onChange: vi.fn(),
            });

            const toggleBtn = container.querySelector('.country-panel__toggle-btn');
            const dropdown = container.querySelector('.country-panel__dropdown');
            toggleBtn.click();
            expect(dropdown.hidden).toBe(false);

            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

            expect(dropdown.hidden).toBe(true);
        });

        it('клик вне контейнера панели (по document.body) закрывает поповер', () => {
            panel = createCountryPanel(container, {
                initialState: createDefaultCountryFilterState(),
                onChange: vi.fn(),
            });

            const toggleBtn = container.querySelector('.country-panel__toggle-btn');
            const dropdown = container.querySelector('.country-panel__dropdown');
            toggleBtn.click();
            expect(dropdown.hidden).toBe(false);

            document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));

            expect(dropdown.hidden).toBe(true);
        });

        it('ввод «росс» или «РОСС» в поле поиска оставляет в списке запись России (RU)', () => {
            panel = createCountryPanel(container, {
                initialState: createDefaultCountryFilterState(),
                onChange: vi.fn(),
            });

            const toggleBtn = container.querySelector('.country-panel__toggle-btn');
            const dropdown = container.querySelector('.country-panel__dropdown');
            toggleBtn.click();

            const searchInput = dropdown.querySelector('input[type="search"], input[type="text"]');
            searchInput.value = 'росс';
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));
            expect(dropdown.textContent).toContain('Россия');

            searchInput.value = 'РОСС';
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));
            expect(dropdown.textContent).toContain('Россия');
        });

        it('ввод «xa» или «XA» в поле поиска находит запись «Древний мир / вне современных границ»', () => {
            panel = createCountryPanel(container, {
                initialState: createDefaultCountryFilterState(),
                onChange: vi.fn(),
            });

            const toggleBtn = container.querySelector('.country-panel__toggle-btn');
            const dropdown = container.querySelector('.country-panel__dropdown');
            toggleBtn.click();

            const searchInput = dropdown.querySelector('input[type="search"], input[type="text"]');
            searchInput.value = 'xa';
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));
            expect(dropdown.textContent).toContain('Древний мир / вне современных границ');

            searchInput.value = 'XA';
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));
            expect(dropdown.textContent).toContain('Древний мир / вне современных границ');
        });
    });

    describe('Переключение чекбоксов, кнопка «Только» и блокировка последней страны', () => {
        it('переключение чекбокса дополнительной страны (DE) добавляет ее в выбранные и вызывает onChange', () => {
            const onChange = vi.fn();
            panel = createCountryPanel(container, {
                initialState: createDefaultCountryFilterState(),
                onChange,
            });

            const toggleBtn = container.querySelector('.country-panel__toggle-btn');
            toggleBtn.click();

            const deCheckbox = container.querySelector('input[type="checkbox"][data-country-code="DE"]');
            expect(deCheckbox).not.toBeNull();
            expect(deCheckbox.checked).toBe(false);

            deCheckbox.click();

            expect(onChange).toHaveBeenCalledTimes(1);
            expect(onChange.mock.calls[0][0]).toMatchObject({
                mode: 'selected',
                selected: ['DE', 'RU'],
            });
        });

        it('клик по кнопке «Только» оставляет выбранной строго одну указанную страну', () => {
            const onChange = vi.fn();
            panel = createCountryPanel(container, {
                initialState: selectWorld(createDefaultCountryFilterState()),
                onChange,
            });

            const toggleBtn = container.querySelector('.country-panel__toggle-btn');
            toggleBtn.click();

            const onlyBtns = Array.from(container.querySelectorAll('.country-panel__only-btn'));
            expect(onlyBtns.length).toBeGreaterThan(0);

            const deOnlyBtn = onlyBtns.find((btn) => {
                const row = btn.closest('li, .country-panel__item, div');
                return row && row.textContent && row.textContent.includes('Германия');
            });
            expect(deOnlyBtn).toBeDefined();

            deOnlyBtn.click();

            expect(onChange).toHaveBeenCalledTimes(1);
            expect(onChange.mock.calls[0][0]).toMatchObject({
                mode: 'selected',
                selected: ['DE'],
            });
        });

        it('блокирует чекбокс и кнопку снятия чипа для последней оставшейся страны', () => {
            const onChange = vi.fn();
            panel = createCountryPanel(container, {
                initialState: createDefaultCountryFilterState(),
                onChange,
            });

            const chipRemoveBtn = container.querySelector('.country-panel__chip button, .country-chip__remove');
            if (chipRemoveBtn) {
                const isChipDisabled =
                    chipRemoveBtn.disabled === true ||
                    chipRemoveBtn.getAttribute('aria-disabled') === 'true';
                expect(isChipDisabled).toBe(true);
                chipRemoveBtn.click();
            }

            const toggleBtn = container.querySelector('.country-panel__toggle-btn');
            toggleBtn.click();

            const ruCheckbox = container.querySelector('input[type="checkbox"][data-country-code="RU"]');
            expect(ruCheckbox).not.toBeNull();
            const isCheckboxDisabled =
                ruCheckbox.disabled === true ||
                ruCheckbox.getAttribute('aria-disabled') === 'true';
            expect(isCheckboxDisabled).toBe(true);

            ruCheckbox.click();
            expect(onChange).not.toHaveBeenCalled();
        });
    });

    describe('Безопасность разметки и очистка ресурсов в destroy()', () => {
        it('не содержит инлайн-атрибутов style ни у одного элемента внутри смонтированной панели', () => {
            panel = createCountryPanel(container, {
                initialState: createDefaultCountryFilterState(),
                onChange: vi.fn(),
            });

            const toggleBtn = container.querySelector('.country-panel__toggle-btn');
            toggleBtn.click();

            expect(container.querySelectorAll('[style]').length).toBe(0);
        });

        it('снимает глобальные слушатели document и удаляет корневой элемент панели при destroy()', () => {
            const addSpy = vi.spyOn(document, 'addEventListener');
            const removeSpy = vi.spyOn(document, 'removeEventListener');

            panel = createCountryPanel(container, {
                initialState: createDefaultCountryFilterState(),
                onChange: vi.fn(),
            });

            expect(container.children.length).toBeGreaterThan(0);
            const addedTypes = addSpy.mock.calls.map((call) => call[0]);

            panel.destroy();
            panel = null;

            expect(container.children.length).toBe(0);

            const removedTypes = removeSpy.mock.calls.map((call) => call[0]);
            for (const eventType of addedTypes) {
                expect(removedTypes).toContain(eventType);
            }
        });

        it('не использует innerHTML, outerHTML и insertAdjacentHTML в исходном коде countryPanel.js', () => {
            const filePath = resolve(
                process.cwd(),
                'frontend/js/components/countryPanel.js'
            );
            const sourceCode = readFileSync(filePath, 'utf-8');
            const codeWithoutComments = sourceCode
                .replace(/\/\*[\s\S]*?\*\//g, '')
                .replace(/\/\/.*$/gm, '');

            expect(codeWithoutComments).not.toContain('innerHTML');
            expect(codeWithoutComments).not.toContain('outerHTML');
            expect(codeWithoutComments).not.toContain('insertAdjacentHTML');
        });
    });
});
