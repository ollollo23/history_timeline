/**
 * Переиспользуемый UI-компонент множественного выбора стран исторического события.
 * Предназначен для форм создания и редактирования событий (административная панель
 * и модальное окно пользовательских заявок).
 *
 * АРХИТЕКТУРНЫЕ ПРИНЦИПЫ:
 * 1. Гарантия непустого канонического набора: пустые, null или некорректные входные списки
 *    нормализуются к массиву [DEFAULT_COUNTRY_CODE] (['RU']), дедуплицируются, сортируются
 *    по ASCII и ограничиваются сверху порогом EVENT_MAX_COUNTRIES (200).
 * 2. Защита последней выбранной страны: при selectedCodes.length <= 1 кнопка удаления чипа
 *    и чекбокс единственной выбранной страны блокируются атрибутами disabled и aria-disabled.
 * 3. Сохранение фокуса поиска: каркас DOM создается один раз; при вводе поискового запроса
 *    или переключении чекбоксов обновляются только чипы и список ul.country-picker__list.
 * 4. Строгая безопасность DOM: создание узлов выполняется исключительно через document.createElement
 *    и textContent без innerHTML, outerHTML, insertAdjacentHTML и инлайн-стилей.
 * 5. Полная утилизация: метод destroy снимает все слушатели с container и очищает DOM.
 */

import { EVENT_MAX_COUNTRIES } from '../timeline/constants.js';
import {
    DEFAULT_COUNTRY_CODE,
    getCountryLabel,
    normalizeCountryCode,
    normalizeCountryCodes,
    searchCountries,
} from '../timeline/countries.js';

/**
 * Валидирует, дедуплицирует и сортирует массив кодов стран события по ASCII,
 * ограничивая длину сверху константой EVENT_MAX_COUNTRIES.
 * При пустом результате возвращает массив по умолчанию [DEFAULT_COUNTRY_CODE] (['RU']).
 *
 * @param {unknown} codes Входной набор кодов стран.
 * @returns {string[]} Непустой канонический массив кодов стран в порядке ASCII.
 */
function normalizePickerCodes(codes) {
    const normalized = normalizeCountryCodes(codes).slice(0, EVENT_MAX_COUNTRIES);
    if (normalized.length === 0) {
        return [DEFAULT_COUNTRY_CODE];
    }
    return normalized;
}

/**
 * Проверяет поэлементное равенство двух канонических отсортированных массивов кодов стран.
 *
 * @param {string[]} prevCodes Текущий массив кодов стран.
 * @param {string[]} nextCodes Новый нормализованный массив кодов стран.
 * @returns {boolean} True, если составы кодов полностью совпадают.
 */
function areCodeListsEqual(prevCodes, nextCodes) {
    if (prevCodes.length !== nextCodes.length) {
        return false;
    }

    for (let i = 0; i < prevCodes.length; i++) {
        if (prevCodes[i] !== nextCodes[i]) {
            return false;
        }
    }

    return true;
}

/**
 * Фабрика создания переиспользуемого компонента множественного выбора стран события.
 *
 * @param {HTMLElement} container Корневой DOM-контейнер для монтирования компонента.
 * @param {{
 *   initialCodes?: string[]|null,
 *   onChange?: (codes: string[]) => void,
 *   disabled?: boolean
 * }} [options={}] Конфигурационные параметры компонента.
 * @returns {{
 *   getValue: () => string[],
 *   setValue: (codes: string[]|null|undefined) => void,
 *   setDisabled: (disabled: boolean) => void,
 *   destroy: () => void
 * }} Публичный интерфейс управления выбором стран события.
 * @throws {TypeError} Если container не является корректным DOM-узлом.
 */
export function createCountryPicker(container, options = {}) {
    if (!container || typeof container.appendChild !== 'function') {
        throw new TypeError('Не передан корректный DOM-контейнер для выбора стран события.');
    }

    const safeOptions = options !== null && typeof options === 'object' ? options : {};
    let selectedCodes = normalizePickerCodes(safeOptions.initialCodes);
    const handleChange = typeof safeOptions.onChange === 'function' ? safeOptions.onChange : null;
    let isDisabled = Boolean(safeOptions.disabled);
    let searchQuery = '';
    let isDestroyed = false;

    // Построение постоянного DOM-каркаса компонента для сохранения фокуса при обновлении списков
    const rootEl = document.createElement('div');
    rootEl.classList.add('country-picker');

    const chipsContainerEl = document.createElement('div');
    chipsContainerEl.classList.add('country-picker__chips');
    chipsContainerEl.setAttribute('role', 'list');
    chipsContainerEl.setAttribute('aria-label', 'Выбранные страны события');

    const searchWrapEl = document.createElement('div');
    searchWrapEl.classList.add('country-picker__search-wrap');

    const searchInputEl = document.createElement('input');
    searchInputEl.type = 'search';
    searchInputEl.classList.add('country-picker__search-input');
    searchInputEl.setAttribute(
        'placeholder',
        'Поиск страны или кода (Россия, RU, Древний мир)...'
    );
    searchInputEl.setAttribute('aria-label', 'Поиск страны для выбора');

    const searchClearBtnEl = document.createElement('button');
    searchClearBtnEl.type = 'button';
    searchClearBtnEl.classList.add('country-picker__search-clear');
    searchClearBtnEl.setAttribute('data-action', 'clear-search');
    searchClearBtnEl.setAttribute('aria-label', 'Очистить поиск');
    searchClearBtnEl.textContent = '×';

    searchWrapEl.appendChild(searchInputEl);
    searchWrapEl.appendChild(searchClearBtnEl);

    const listEl = document.createElement('ul');
    listEl.classList.add('country-picker__list');
    listEl.setAttribute('role', 'listbox');
    listEl.setAttribute('aria-multiselectable', 'true');
    listEl.setAttribute('aria-label', 'Справочник стран');

    rootEl.appendChild(chipsContainerEl);
    rootEl.appendChild(searchWrapEl);
    rootEl.appendChild(listEl);

    container.replaceChildren(rootEl);

    /**
     * Обновляет панель чипов выбранных стран события.
     * При единственной выбранной стране или общей блокировке компонента отключает кнопку удаления.
     */
    function renderChips() {
        const isSingleSelected = selectedCodes.length <= 1;
        const chipNodes = [];

        for (let i = 0; i < selectedCodes.length; i++) {
            const code = selectedCodes[i];
            const label = getCountryLabel(code);

            const chipEl = document.createElement('span');
            chipEl.classList.add('country-picker__chip');
            chipEl.setAttribute('role', 'listitem');
            chipEl.setAttribute('data-country-code', code);

            const chipLabelEl = document.createElement('span');
            chipLabelEl.classList.add('country-picker__chip-label');
            chipLabelEl.textContent = label;

            const removeBtnEl = document.createElement('button');
            removeBtnEl.type = 'button';
            removeBtnEl.classList.add('country-picker__chip-remove');
            removeBtnEl.setAttribute('data-action', 'remove-chip');
            removeBtnEl.setAttribute('data-country-code', code);
            removeBtnEl.setAttribute('aria-label', `Удалить страну ${label}`);
            removeBtnEl.textContent = '×';

            if (isDisabled || isSingleSelected) {
                removeBtnEl.disabled = true;
                removeBtnEl.setAttribute('aria-disabled', 'true');
            }

            chipEl.appendChild(chipLabelEl);
            chipEl.appendChild(removeBtnEl);
            chipNodes.push(chipEl);
        }

        chipsContainerEl.replaceChildren(...chipNodes);
    }

    /**
     * Синхронизирует состояние поля живого поиска и видимость кнопки очистки.
     * Не пересоздает элемент input, сохраняя фокус и позицию курсора.
     */
    function renderSearchControls() {
        if (searchInputEl.value !== searchQuery) {
            searchInputEl.value = searchQuery;
        }
        searchInputEl.disabled = isDisabled;
        searchClearBtnEl.disabled = isDisabled;
        searchClearBtnEl.hidden = searchQuery.length === 0 || isDisabled;
    }

    /**
     * Перерисовывает прокручиваемый список стран справочника с учетом поискового запроса.
     */
    function renderCountryList() {
        const filteredCountries = searchCountries(searchQuery);

        if (filteredCountries.length === 0) {
            const emptyEl = document.createElement('li');
            emptyEl.classList.add('country-picker__empty');
            emptyEl.textContent = 'Страны по запросу не найдены';
            listEl.replaceChildren(emptyEl);
            return;
        }

        const isSingleSelected = selectedCodes.length <= 1;
        const itemNodes = [];

        for (let i = 0; i < filteredCountries.length; i++) {
            const { code, label } = filteredCountries[i];
            const isChecked = selectedCodes.includes(code);
            const isLastSelected = isChecked && isSingleSelected;

            const itemEl = document.createElement('li');
            itemEl.classList.add('country-picker__item');
            itemEl.setAttribute('data-country-code', code);
            if (isChecked) {
                itemEl.classList.add('is-selected');
            }

            const labelWrapEl = document.createElement('label');
            labelWrapEl.classList.add('country-picker__item-label');

            const checkboxEl = document.createElement('input');
            checkboxEl.type = 'checkbox';
            checkboxEl.classList.add('country-picker__checkbox');
            checkboxEl.setAttribute('data-action', 'toggle-country');
            checkboxEl.setAttribute('data-country-code', code);
            checkboxEl.checked = isChecked;
            checkboxEl.disabled = isDisabled || isLastSelected;
            if (isDisabled || isLastSelected) {
                checkboxEl.setAttribute('aria-disabled', 'true');
            }

            const itemTextEl = document.createElement('span');
            itemTextEl.classList.add('country-picker__item-text');
            itemTextEl.textContent = label;

            const itemCodeEl = document.createElement('span');
            itemCodeEl.classList.add('country-picker__item-code');
            itemCodeEl.textContent = code;

            labelWrapEl.appendChild(checkboxEl);
            labelWrapEl.appendChild(itemTextEl);
            labelWrapEl.appendChild(itemCodeEl);

            itemEl.appendChild(labelWrapEl);
            itemNodes.push(itemEl);
        }

        listEl.replaceChildren(...itemNodes);
    }

    /**
     * Выполняет полную синхронизацию DOM-представления компонента с текущим состоянием.
     */
    function render() {
        if (isDestroyed) {
            return;
        }

        rootEl.classList.toggle('is-disabled', isDisabled);
        renderChips();
        renderSearchControls();
        renderCountryList();
    }

    /**
     * Нормализует новый массив кодов, обновляет чипы и список при изменении состава
     * и уведомляет внешнего подписчика onChange.
     *
     * @param {unknown} rawNextCodes Кандидат нового списка кодов стран.
     */
    function applyNextCodes(rawNextCodes) {
        if (isDestroyed) {
            return;
        }

        const normalized = normalizePickerCodes(rawNextCodes);
        if (areCodeListsEqual(selectedCodes, normalized)) {
            return;
        }

        selectedCodes = normalized;
        renderChips();
        renderCountryList();

        if (handleChange) {
            handleChange([...selectedCodes]);
        }
    }

    /**
     * Делегированный обработчик кликов по кнопкам удаления чипов и очистки поиска.
     *
     * @param {MouseEvent} event Объект события клика.
     */
    function handleContainerClick(event) {
        if (isDestroyed || isDisabled || !(event.target instanceof Element)) {
            return;
        }

        const actionTarget = event.target.closest('[data-action]');
        if (!actionTarget || !container.contains(actionTarget)) {
            return;
        }

        const action = actionTarget.getAttribute('data-action');
        const rawCode = actionTarget.getAttribute('data-country-code');

        if (action === 'remove-chip') {
            const code = normalizeCountryCode(rawCode);
            if (code && selectedCodes.length > 1) {
                applyNextCodes(selectedCodes.filter((item) => item !== code));
            }
        } else if (action === 'clear-search') {
            searchQuery = '';
            renderSearchControls();
            renderCountryList();
            searchInputEl.focus();
        }
    }

    /**
     * Делегированный обработчик переключения чекбоксов стран в справочнике.
     *
     * @param {Event} event Объект события изменения элемента формы.
     */
    function handleContainerChange(event) {
        if (isDestroyed || isDisabled || !(event.target instanceof Element)) {
            return;
        }

        const actionTarget = event.target.closest('[data-action="toggle-country"]');
        if (!actionTarget || !container.contains(actionTarget)) {
            return;
        }

        const code = normalizeCountryCode(actionTarget.getAttribute('data-country-code'));
        if (!code) {
            return;
        }

        if (selectedCodes.includes(code)) {
            if (selectedCodes.length > 1) {
                applyNextCodes(selectedCodes.filter((item) => item !== code));
            }
        } else {
            applyNextCodes([...selectedCodes, code]);
        }
    }

    /**
     * Делегированный обработчик живого ввода в строку поиска.
     * Обновляет только кнопку очистки и список выбора, сохраняя фокус в input.
     *
     * @param {Event} event Объект события ввода текста.
     */
    function handleContainerInput(event) {
        if (isDestroyed || isDisabled || !(event.target instanceof HTMLInputElement)) {
            return;
        }

        if (!event.target.classList.contains('country-picker__search-input')) {
            return;
        }

        searchQuery = event.target.value;
        searchClearBtnEl.hidden = searchQuery.length === 0 || isDisabled;
        renderCountryList();
    }

    // Первичная отрисовка компонента и регистрация слушателей на корневом контейнере
    render();

    container.addEventListener('click', handleContainerClick);
    container.addEventListener('change', handleContainerChange);
    container.addEventListener('input', handleContainerInput);

    /**
     * Возвращает новый канонический отсортированный массив выбранных кодов стран.
     *
     * @returns {string[]} Копия массива кодов стран события.
     */
    function getValue() {
        return [...selectedCodes];
    }

    /**
     * Программно устанавливает новый список выбранных кодов стран с нормализацией
     * и перерисовкой интерфейса без вызова колбэка onChange.
     *
     * @param {string[]|null|undefined} codes Новый массив кодов стран.
     */
    function setValue(codes) {
        if (isDestroyed) {
            return;
        }

        selectedCodes = normalizePickerCodes(codes);
        renderChips();
        renderCountryList();
    }

    /**
     * Переводит компонент в заблокированное или интерактивное состояние без вызова onChange.
     *
     * @param {boolean} disabled Флаг блокировки компонента.
     */
    function setDisabled(disabled) {
        if (isDestroyed) {
            return;
        }

        isDisabled = Boolean(disabled);
        render();
    }

    /**
     * Полная утилизация компонента: снятие слушателей событий и очистка DOM-контейнера.
     */
    function destroy() {
        if (isDestroyed) {
            return;
        }

        isDestroyed = true;

        container.removeEventListener('click', handleContainerClick);
        container.removeEventListener('change', handleContainerChange);
        container.removeEventListener('input', handleContainerInput);

        container.replaceChildren();
    }

    return {
        getValue,
        setValue,
        setDisabled,
        destroy,
    };
}
