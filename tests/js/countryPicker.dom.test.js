// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCountryPicker } from '../../frontend/js/components/countryPicker.js';
import { DEFAULT_COUNTRY_CODE } from '../../frontend/js/timeline/countries.js';

describe('Компонент мультиселекта стран (countryPicker.js)', () => {
    let container;
    let picker;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        picker = null;
    });

    afterEach(() => {
        if (picker && typeof picker.destroy === 'function') {
            picker.destroy();
            picker = null;
        }
        if (container && container.parentNode) {
            container.parentNode.removeChild(container);
        }
        container = null;
        vi.restoreAllMocks();
    });

    describe('Начальное состояние, поиск и добавление нескольких стран', () => {
        it('при инициализации без initialCodes возвращает [RU] и отображает чип России', () => {
            picker = createCountryPicker(container, {
                onChange: vi.fn(),
            });

            expect(picker.getValue()).toEqual([DEFAULT_COUNTRY_CODE]);
            expect(container.textContent).toContain('Россия');
        });

        it('фильтрует список по русскому имени и ISO-коду и позволяет кликом добавить страны (включая XA)', () => {
            const onChange = vi.fn();
            picker = createCountryPicker(container, {
                onChange,
            });

            const searchInput = container.querySelector('input[type="search"], input[type="text"]');
            expect(searchInput).not.toBeNull();

            searchInput.focus();
            searchInput.value = 'древний';
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));

            const xaCheckbox = container.querySelector('input[type="checkbox"][data-country-code="XA"]');
            expect(xaCheckbox).not.toBeNull();
            xaCheckbox.click();

            expect(picker.getValue()).toEqual(['RU', 'XA']);
            expect(container.textContent).toContain('Древний мир');

            searchInput.value = 'de';
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));

            const deCheckbox = container.querySelector('input[type="checkbox"][data-country-code="DE"]');
            expect(deCheckbox).not.toBeNull();
            deCheckbox.click();

            expect(picker.getValue()).toEqual(['DE', 'RU', 'XA']);
            expect(onChange).toHaveBeenCalled();
        });

        it('возвращает канонический отсортированный массив [DE, RU, XA] независимо от порядка добавления', () => {
            picker = createCountryPicker(container, {
                initialCodes: ['RU'],
            });

            const searchInput = container.querySelector('input[type="search"], input[type="text"]');
            expect(searchInput).not.toBeNull();

            searchInput.focus();
            searchInput.value = 'xa';
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));
            const xaCheckbox = container.querySelector('input[type="checkbox"][data-country-code="XA"]');
            expect(xaCheckbox).not.toBeNull();
            xaCheckbox.click();

            searchInput.value = 'de';
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));
            const deCheckbox = container.querySelector('input[type="checkbox"][data-country-code="DE"]');
            expect(deCheckbox).not.toBeNull();
            deCheckbox.click();

            expect(picker.getValue()).toEqual(['DE', 'RU', 'XA']);
        });
    });

    describe('Удаление чипов и запрет удаления последнего чипа', () => {
        it('блокирует удаление единственного чипа ([RU]) и не допускает пустого значения', () => {
            const onChange = vi.fn();
            picker = createCountryPicker(container, {
                initialCodes: ['RU'],
                onChange,
            });

            const removeBtn = container.querySelector(
                '.country-picker__chip-remove, .country-picker__remove, .country-chip__remove'
            );
            expect(removeBtn).not.toBeNull();

            const isDisabled =
                removeBtn.disabled === true || removeBtn.getAttribute('aria-disabled') === 'true';
            expect(isDisabled).toBe(true);

            removeBtn.click();

            expect(picker.getValue()).toEqual(['RU']);
            expect(onChange).not.toHaveBeenCalled();
        });

        it('позволяет удалить одну из двух стран и снова блокирует оставшийся единственный чип', () => {
            const onChange = vi.fn();
            picker = createCountryPicker(container, {
                initialCodes: ['RU', 'XA'],
                onChange,
            });

            const removeBtns = Array.from(
                container.querySelectorAll(
                    '.country-picker__chip-remove, .country-picker__remove, .country-chip__remove'
                )
            );
            expect(removeBtns.length).toBe(2);
            expect(removeBtns[0].disabled).toBe(false);
            expect(removeBtns[1].disabled).toBe(false);

            removeBtns[1].click();

            expect(picker.getValue()).toEqual(['RU']);
            expect(onChange).toHaveBeenCalledTimes(1);

            const remainingRemoveBtns = Array.from(
                container.querySelectorAll(
                    '.country-picker__chip-remove, .country-picker__remove, .country-chip__remove'
                )
            );
            expect(remainingRemoveBtns.length).toBe(1);
            const isRemainingDisabled =
                remainingRemoveBtns[0].disabled === true ||
                remainingRemoveBtns[0].getAttribute('aria-disabled') === 'true';
            expect(isRemainingDisabled).toBe(true);
        });
    });

    describe('Программное управление setValue() и setDisabled()', () => {
        it('setValue нормализует коды, удаляет невалидные и дубликаты, сортирует и обновляет DOM', () => {
            picker = createCountryPicker(container, {
                initialCodes: ['DE'],
            });

            picker.setValue(['xa', 'RU', 'ZZ', 'ru']);

            expect(picker.getValue()).toEqual(['RU', 'XA']);
            const chips = container.querySelector('.country-picker__chips');
            expect(chips).not.toBeNull();
            expect(chips.textContent).toContain('Россия');
            expect(chips.textContent).toContain('Древний мир');
            expect(chips.textContent).not.toContain('Германия');
        });

        it('setValue([]) безопасно сбрасывает выбор к [RU]', () => {
            picker = createCountryPicker(container, {
                initialCodes: ['DE', 'XA'],
            });

            picker.setValue([]);

            expect(picker.getValue()).toEqual([DEFAULT_COUNTRY_CODE]);
            expect(container.textContent).toContain('Россия');
        });

        it('setDisabled(true) блокирует элемент, поле поиска и кнопки удаления, а setDisabled(false) восстанавливает интерактивность', () => {
            picker = createCountryPicker(container, {
                initialCodes: ['DE', 'RU'],
            });

            const rootElement = picker.element || container.firstElementChild;
            const searchInput = container.querySelector('input[type="search"], input[type="text"]');

            picker.setDisabled(true);

            expect(rootElement.classList.contains('is-disabled')).toBe(true);
            expect(searchInput.disabled).toBe(true);
            const disabledRemoveBtns = Array.from(
                container.querySelectorAll(
                    '.country-picker__chip-remove, .country-picker__remove, .country-chip__remove'
                )
            );
            for (const btn of disabledRemoveBtns) {
                expect(btn.disabled).toBe(true);
            }

            picker.setDisabled(false);

            expect(rootElement.classList.contains('is-disabled')).toBe(false);
            expect(searchInput.disabled).toBe(false);
            const enabledRemoveBtns = Array.from(
                container.querySelectorAll(
                    '.country-picker__chip-remove, .country-picker__remove, .country-chip__remove'
                )
            );
            for (const btn of enabledRemoveBtns) {
                expect(btn.disabled).toBe(false);
            }
        });
    });

    describe('Очистка ресурсов в destroy()', () => {
        it('снимает глобальные слушатели document и удаляет корневой элемент пикера из контейнера', () => {
            const addSpy = vi.spyOn(document, 'addEventListener');
            const removeSpy = vi.spyOn(document, 'removeEventListener');

            picker = createCountryPicker(container, {
                initialCodes: ['RU'],
            });

            expect(container.children.length).toBeGreaterThan(0);
            const addedTypes = addSpy.mock.calls.map((call) => call[0]);

            picker.destroy();
            picker = null;

            expect(container.children.length).toBe(0);

            const removedTypes = removeSpy.mock.calls.map((call) => call[0]);
            for (const eventType of addedTypes) {
                expect(removedTypes).toContain(eventType);
            }
        });

        it('не содержит инлайн-атрибутов style в разметке смонтированного компонента', () => {
            picker = createCountryPicker(container, {
                initialCodes: ['DE', 'RU'],
            });

            expect(container.querySelectorAll('[style]').length).toBe(0);
        });
    });
});
