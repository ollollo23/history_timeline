/**
 * UI-компонент компактной панели фильтрации исторических событий по странам.
 * Обеспечивает переключение режима «Весь мир», отображение выбранных стран в виде чипов
 * или сводного счетчика, а также выпадающий каталог 196 территорий с живым поиском.
 *
 * АРХИТЕКТУРНЫЕ ПРИНЦИПЫ:
 * 1. Строгая безопасность DOM: все узлы создаются через document.createElement и наполняются
 *    исключительно через textContent без использования innerHTML, insertAdjacentHTML и инлайн-стилей.
 * 2. Сохранение фокуса поиска: каркас верхней панели, поле поиска и список каталога создаются один раз;
 *    при вводе текста перерисовывается только содержимое ul.country-panel__list, предотвращая потерю фокуса.
 * 3. Защита от ложного закрытия по внешнему клику: обработчик click на document проверяет связность
 *    узла (event.target.isConnected), чтобы перерисовка списка внутри панели не закрывала каталог.
 * 4. Доступность (WAI-ARIA): поддержка aria-pressed, aria-expanded, aria-haspopup, role="listbox",
 *    aria-multiselectable и клавиши Escape с возвратом фокуса на кнопку открытия каталога.
 * 5. Детерминированная очистка ресурсов: метод destroy снимает все слушатели с container и document
 *    и очищает содержимое контейнера через replaceChildren().
 */

import {
    DEFAULT_COUNTRY_CODE,
    getCountryLabel,
    searchCountries,
} from '../timeline/countries.js';
import {
    createDefaultCountryFilterState,
    isWorldSelected,
    normalizeCountryFilterState,
    selectOnlyCountry,
    selectWorld,
    toggleCountry,
} from '../timeline/countryFilter.js';

/**
 * Максимальное количество индивидуальных чипов стран, отображаемых на верхней панели
 * до перехода в компактный режим сводного счетчика.
 */
const MAX_VISIBLE_COUNTRY_CHIPS = 5;

/**
 * Проверяет структурную эквивалентность двух нормализованных объектов состояния фильтра стран.
 *
 * @param {{ mode: string, selected: ReadonlyArray<string> }} prevState Текущее состояние фильтра.
 * @param {{ mode: string, selected: ReadonlyArray<string> }} nextState Новое нормализованное состояние.
 * @returns {boolean} True, если режим и состав выбранных кодов полностью совпадают.
 */
function areStatesEqual(prevState, nextState) {
    if (
        prevState.mode !== nextState.mode ||
        prevState.selected.length !== nextState.selected.length
    ) {
        return false;
    }

    for (let i = 0; i < prevState.selected.length; i++) {
        if (prevState.selected[i] !== nextState.selected[i]) {
            return false;
        }
    }

    return true;
}

/**
 * Фабрика создания DOM-компонента панели фильтрации событий по странам.
 *
 * @param {HTMLElement} container Корневой DOM-контейнер для монтирования панели.
 * @param {{
 *   initialState?: Object,
 *   onChange?: (state: Object) => void
 * }} [options={}] Параметры инициализации компонента.
 * @returns {{
 *   update: (nextState: Object) => void,
 *   destroy: () => void
 * }} Публичный интерфейс управления компонентом панели стран.
 * @throws {TypeError} Если container не является корректным DOM-узлом.
 */
export function createCountryPanel(container, options = {}) {
    if (!container || typeof container.appendChild !== 'function') {
        throw new TypeError('Не передан корректный DOM-контейнер для панели фильтра стран.');
    }

    const safeOptions = options !== null && typeof options === 'object' ? options : {};
    let currentState =
        safeOptions.initialState !== undefined
            ? normalizeCountryFilterState(safeOptions.initialState)
            : createDefaultCountryFilterState();
    const handleChange = typeof safeOptions.onChange === 'function' ? safeOptions.onChange : null;

    let isDropdownOpen = false;
    let searchQuery = '';
    let isDestroyed = false;

    // Построение постоянного DOM-каркаса панели для сохранения фокуса при обновлении списков
    const rootEl = document.createElement('div');
    rootEl.classList.add('country-panel');

    const barEl = document.createElement('div');
    barEl.classList.add('country-panel__bar');

    const worldBtnEl = document.createElement('button');
    worldBtnEl.type = 'button';
    worldBtnEl.classList.add('country-panel__world-btn');
    worldBtnEl.setAttribute('data-action', 'world');
    worldBtnEl.textContent = 'Весь мир';

    const chipsContainerEl = document.createElement('div');
    chipsContainerEl.classList.add('country-panel__chips');

    const toggleBtnEl = document.createElement('button');
    toggleBtnEl.type = 'button';
    toggleBtnEl.classList.add('country-panel__toggle-btn');
    toggleBtnEl.setAttribute('data-action', 'toggle-dropdown');
    toggleBtnEl.setAttribute('aria-haspopup', 'listbox');
    toggleBtnEl.textContent = 'Выбрать страны';

    barEl.appendChild(worldBtnEl);
    barEl.appendChild(chipsContainerEl);
    barEl.appendChild(toggleBtnEl);

    const dropdownEl = document.createElement('div');
    dropdownEl.classList.add('country-panel__dropdown');

    const searchWrapEl = document.createElement('div');
    searchWrapEl.classList.add('country-panel__search-wrap');

    const searchInputEl = document.createElement('input');
    searchInputEl.type = 'search';
    searchInputEl.classList.add('country-panel__search-input');
    searchInputEl.setAttribute(
        'placeholder',
        'Поиск страны или кода (например, Россия, RU, Древний мир)...'
    );
    searchInputEl.setAttribute('aria-label', 'Поиск страны в справочнике');

    const searchClearBtnEl = document.createElement('button');
    searchClearBtnEl.type = 'button';
    searchClearBtnEl.classList.add('country-panel__search-clear');
    searchClearBtnEl.setAttribute('data-action', 'clear-search');
    searchClearBtnEl.setAttribute('aria-label', 'Очистить поиск');
    searchClearBtnEl.textContent = '×';

    searchWrapEl.appendChild(searchInputEl);
    searchWrapEl.appendChild(searchClearBtnEl);

    const listEl = document.createElement('ul');
    listEl.classList.add('country-panel__list');
    listEl.setAttribute('role', 'listbox');
    listEl.setAttribute('aria-multiselectable', 'true');
    listEl.setAttribute('aria-label', 'Список стран и территорий');

    dropdownEl.appendChild(searchWrapEl);
    dropdownEl.appendChild(listEl);

    rootEl.appendChild(barEl);
    rootEl.appendChild(dropdownEl);

    container.replaceChildren(rootEl);

    /**
     * Обновляет верхнюю панель управления: состояние кнопки «Весь мир»,
     * чипы выбранных стран или сводный счетчик, а также атрибуты кнопки каталога.
     */
    function renderTopBar() {
        const worldActive = isWorldSelected(currentState);

        worldBtnEl.setAttribute('aria-pressed', String(worldActive));
        worldBtnEl.classList.toggle('is-active', worldActive);

        toggleBtnEl.setAttribute('aria-expanded', String(isDropdownOpen));
        toggleBtnEl.classList.toggle('is-open', isDropdownOpen);

        const chipNodes = [];

        if (worldActive) {
            const summaryEl = document.createElement('span');
            summaryEl.classList.add('country-panel__summary');
            summaryEl.textContent = 'Показаны события всех стран';
            chipNodes.push(summaryEl);
        } else if (currentState.selected.length <= MAX_VISIBLE_COUNTRY_CHIPS) {
            const isSingleSelected = currentState.selected.length === 1;

            for (let i = 0; i < currentState.selected.length; i++) {
                const code = currentState.selected[i];
                const label = getCountryLabel(code);

                const chipEl = document.createElement('span');
                chipEl.classList.add('country-panel__chip');
                chipEl.setAttribute('data-country-code', code);

                const chipLabelEl = document.createElement('span');
                chipLabelEl.classList.add('country-panel__chip-label');
                chipLabelEl.textContent = label;

                const removeBtnEl = document.createElement('button');
                removeBtnEl.type = 'button';
                removeBtnEl.classList.add('country-panel__chip-remove');
                removeBtnEl.setAttribute('data-action', 'remove-chip');
                removeBtnEl.setAttribute('data-country-code', code);
                removeBtnEl.setAttribute('aria-label', `Убрать страну ${label}`);
                removeBtnEl.textContent = '×';

                if (isSingleSelected) {
                    removeBtnEl.disabled = true;
                    removeBtnEl.setAttribute('aria-disabled', 'true');
                }

                chipEl.appendChild(chipLabelEl);
                chipEl.appendChild(removeBtnEl);
                chipNodes.push(chipEl);
            }
        } else {
            const summaryEl = document.createElement('span');
            summaryEl.classList.add('country-panel__summary');
            summaryEl.textContent = `Выбрано стран: ${currentState.selected.length}`;

            const resetBtnEl = document.createElement('button');
            resetBtnEl.type = 'button';
            resetBtnEl.classList.add('country-panel__summary-reset');
            resetBtnEl.setAttribute('data-action', 'reset-default');
            resetBtnEl.textContent = 'Сбросить к России';

            chipNodes.push(summaryEl);
            chipNodes.push(resetBtnEl);
        }

        chipsContainerEl.replaceChildren(...chipNodes);
    }

    /**
     * Обновляет состояние элемента поля поиска и видимость кнопки очистки.
     * Не пересоздает элемент input, сохраняя фокус и позицию курсора.
     */
    function renderSearchControls() {
        if (searchInputEl.value !== searchQuery) {
            searchInputEl.value = searchQuery;
        }
        searchClearBtnEl.hidden = searchQuery.length === 0;
    }

    /**
     * Перерисовывает список отфильтрованных стран в выпадающем каталоге.
     */
    function renderCountryList() {
        const filteredCountries = searchCountries(searchQuery);

        if (filteredCountries.length === 0) {
            const emptyEl = document.createElement('li');
            emptyEl.classList.add('country-panel__empty');
            emptyEl.textContent = 'Страны по запросу не найдены';
            listEl.replaceChildren(emptyEl);
            return;
        }

        const worldActive = isWorldSelected(currentState);
        const itemNodes = [];

        for (let i = 0; i < filteredCountries.length; i++) {
            const { code, label } = filteredCountries[i];
            const isChecked = worldActive || currentState.selected.includes(code);
            const isLastSelected =
                !worldActive &&
                currentState.selected.length === 1 &&
                currentState.selected[0] === code;

            const itemEl = document.createElement('li');
            itemEl.classList.add('country-panel__item');
            itemEl.setAttribute('data-country-code', code);

            const labelWrapEl = document.createElement('label');
            labelWrapEl.classList.add('country-panel__item-main');

            const checkboxEl = document.createElement('input');
            checkboxEl.type = 'checkbox';
            checkboxEl.classList.add('country-panel__checkbox');
            checkboxEl.setAttribute('data-action', 'toggle-country');
            checkboxEl.setAttribute('data-country-code', code);
            checkboxEl.checked = isChecked;
            checkboxEl.disabled = isLastSelected;
            if (isLastSelected) {
                checkboxEl.setAttribute('aria-disabled', 'true');
            }

            const itemLabelEl = document.createElement('span');
            itemLabelEl.classList.add('country-panel__item-label');
            itemLabelEl.textContent = label;

            const itemCodeEl = document.createElement('span');
            itemCodeEl.classList.add('country-panel__item-code');
            itemCodeEl.textContent = code;

            labelWrapEl.appendChild(checkboxEl);
            labelWrapEl.appendChild(itemLabelEl);
            labelWrapEl.appendChild(itemCodeEl);

            const onlyBtnEl = document.createElement('button');
            onlyBtnEl.type = 'button';
            onlyBtnEl.classList.add('country-panel__only-btn');
            onlyBtnEl.setAttribute('data-action', 'select-only');
            onlyBtnEl.setAttribute('data-country-code', code);
            onlyBtnEl.setAttribute('aria-label', `Выбрать только: ${label}`);
            onlyBtnEl.textContent = 'Только';

            itemEl.appendChild(labelWrapEl);
            itemEl.appendChild(onlyBtnEl);
            itemNodes.push(itemEl);
        }

        listEl.replaceChildren(...itemNodes);
    }

    /**
     * Выполняет полную синхронизацию DOM-представления панели с текущим состоянием.
     */
    function render() {
        if (isDestroyed) {
            return;
        }

        dropdownEl.hidden = !isDropdownOpen;
        renderTopBar();
        renderSearchControls();
        renderCountryList();
    }

    /**
     * Нормализует новое состояние фильтра, обновляет представление при наличии изменений
     * и уведомляет внешнего подписчика onChange.
     *
     * @param {Object} nextState Кандидат нового состояния фильтра стран.
     */
    function applyNextState(nextState) {
        if (isDestroyed) {
            return;
        }

        const normalized = normalizeCountryFilterState(nextState);
        if (areStatesEqual(currentState, normalized)) {
            return;
        }

        currentState = normalized;
        render();

        if (handleChange) {
            handleChange(currentState);
        }
    }

    /**
     * Делегированный обработчик кликов по интерактивным элементам внутри контейнера панели.
     *
     * @param {MouseEvent} event Объект события клика.
     */
    function handleContainerClick(event) {
        if (isDestroyed || !(event.target instanceof Element)) {
            return;
        }

        const actionTarget = event.target.closest('[data-action]');
        if (!actionTarget || !container.contains(actionTarget)) {
            return;
        }

        const action = actionTarget.getAttribute('data-action');
        const code = actionTarget.getAttribute('data-country-code');

        switch (action) {
            case 'world':
                applyNextState(selectWorld(currentState));
                break;

            case 'reset-default':
                applyNextState(selectOnlyCountry(currentState, DEFAULT_COUNTRY_CODE));
                break;

            case 'remove-chip':
                if (code) {
                    applyNextState(toggleCountry(currentState, code));
                }
                break;

            case 'toggle-dropdown':
                isDropdownOpen = !isDropdownOpen;
                render();
                if (isDropdownOpen) {
                    searchInputEl.focus();
                }
                break;

            case 'clear-search':
                searchQuery = '';
                renderSearchControls();
                renderCountryList();
                searchInputEl.focus();
                break;

            case 'select-only':
                if (code) {
                    isDropdownOpen = false;
                    applyNextState(selectOnlyCountry(currentState, code));
                    render();
                }
                break;

            default:
                break;
        }
    }

    /**
     * Делегированный обработчик переключения чекбоксов стран в списке каталога.
     *
     * @param {Event} event Объект события изменения элемента формы.
     */
    function handleContainerChange(event) {
        if (isDestroyed || !(event.target instanceof Element)) {
            return;
        }

        const actionTarget = event.target.closest('[data-action="toggle-country"]');
        if (!actionTarget || !container.contains(actionTarget)) {
            return;
        }

        const code = actionTarget.getAttribute('data-country-code');
        if (code) {
            applyNextState(toggleCountry(currentState, code));
        }
    }

    /**
     * Делегированный обработчик живого ввода в строку поиска стран.
     * Перерисовывает исключительно список каталога и кнопку очистки, сохраняя фокус в input.
     *
     * @param {Event} event Объект события ввода текста.
     */
    function handleContainerInput(event) {
        if (isDestroyed || !(event.target instanceof HTMLInputElement)) {
            return;
        }

        if (!event.target.classList.contains('country-panel__search-input')) {
            return;
        }

        searchQuery = event.target.value;
        searchClearBtnEl.hidden = searchQuery.length === 0;
        renderCountryList();
    }

    /**
     * Глобальный обработчик клавиши Escape для закрытия выпадающего каталога
     * с возвратом фокуса на кнопку открытия списка.
     *
     * @param {KeyboardEvent} event Объект клавиатурного события.
     */
    function handleDocumentKeyDown(event) {
        if (isDestroyed || !isDropdownOpen) {
            return;
        }

        if (event.key === 'Escape') {
            isDropdownOpen = false;
            render();
            toggleBtnEl.focus();
        }
    }

    /**
     * Глобальный обработчик клика вне корневого контейнера для закрытия каталога.
     * Игнорирует отсоединенные от DOM элементы, возникшие при перерисовке списка внутри панели.
     *
     * @param {MouseEvent} event Объект события клика по документу.
     */
    function handleDocumentClick(event) {
        if (isDestroyed || !isDropdownOpen) {
            return;
        }

        if (!(event.target instanceof Node) || !event.target.isConnected) {
            return;
        }

        if (!container.contains(event.target)) {
            isDropdownOpen = false;
            render();
        }
    }

    // Первичная отрисовка компонента и регистрация слушателей событий
    render();

    container.addEventListener('click', handleContainerClick);
    container.addEventListener('change', handleContainerChange);
    container.addEventListener('input', handleContainerInput);
    document.addEventListener('keydown', handleDocumentKeyDown);
    document.addEventListener('click', handleDocumentClick);

    /**
     * Внешнее программное обновление состояния фильтра стран без вызова колбэка onChange.
     *
     * @param {Object} nextState Новое состояние фильтра стран.
     */
    function update(nextState) {
        if (isDestroyed) {
            return;
        }

        currentState = normalizeCountryFilterState(nextState);
        render();
    }

    /**
     * Полная утилизация компонента: снятие всех обработчиков событий и очистка DOM-контейнера.
     */
    function destroy() {
        if (isDestroyed) {
            return;
        }

        isDestroyed = true;

        container.removeEventListener('click', handleContainerClick);
        container.removeEventListener('change', handleContainerChange);
        container.removeEventListener('input', handleContainerInput);
        document.removeEventListener('keydown', handleDocumentKeyDown);
        document.removeEventListener('click', handleDocumentClick);

        container.replaceChildren();
    }

    return {
        update,
        destroy,
    };
}
