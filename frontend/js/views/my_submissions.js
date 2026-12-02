/**
 * Клиентское представление личного кабинета пользовательских заявок (/submissions)
 * для SPA History Timeline.
 *
 * Архитектурные инварианты:
 * 1. Контракт жизненного цикла: экспортирует renderMySubmissions(), возвращающую
 *    { html, mount, unmount }.
 * 2. Изоляция от маршрутизатора и хранилищ: не импортирует router.js и не обращается
 *    к браузерным хранилищам; переход при истечении сессии (HTTP 401) выполняется через
 *    navigate('/login?next=%2Fsubmissions', { replace: true }).
 * 3. Безопасность DOM и конкурентности: карточки заявок строятся исключительно через
 *    document.createElement и textContent, клики обрабатываются одним делегированным
 *    слушателем, а все активные сетевые запросы отменяются через AbortController при смене
 *    фильтра или размонтировании экрана.
 */

import { navigate } from '../navigation.js';
import { ApiError, fetchMySubmissions, withdrawSubmission } from '../services/api.js';
import { SUBMISSIONS_PAGE_SIZE } from '../timeline/constants.js';

/**
 * Замороженный справочник допустимых статусов заявок и их подписей в интерфейсе.
 * @type {Readonly<Record<string, string>>}
 */
const STATUS_LABELS = Object.freeze({
    pending: 'На рассмотрении',
    approved: 'Одобрена',
    rejected: 'Отклонена',
    withdrawn: 'Отозвана',
});

/**
 * Множество нормативных строковых идентификаторов статусов заявок.
 * @type {Set<string>}
 */
const ALLOWED_STATUSES = new Set(Object.keys(STATUS_LABELS));

/**
 * Нормализует строковый статус заявки из ответа API к одному из известных ключей.
 *
 * @param {unknown} rawStatus - Исходное значение поля status.
 * @returns {'pending' | 'approved' | 'rejected' | 'withdrawn'} Безопасный ключ статуса.
 */
function normalizeSubmissionStatus(rawStatus) {
    if (typeof rawStatus === 'string' && ALLOWED_STATUSES.has(rawStatus)) {
        return rawStatus;
    }

    return 'pending';
}

/**
 * Форматирует тип операции заявки для отображения в метаданных карточки.
 *
 * @param {Record<string, unknown>} item - Объект заявки SubmissionResponse.
 * @returns {string} Человекочитаемое описание операции ('Новое событие' или 'Правка события №...').
 */
function formatSubmissionOperation(item) {
    if (
        item &&
        item.operation === 'update' &&
        item.event_id !== null &&
        item.event_id !== undefined
    ) {
        return `Правка события №${item.event_id}`;
    }

    return 'Новое событие';
}

/**
 * Форматирует временную метку ISO-8601 в локальном часовом поясе пользователя.
 *
 * @param {unknown} isoString - Строка даты и времени в формате ISO.
 * @returns {string} Отформатированная локальная дата и время либо исходная строка при сбое разбора.
 */
function formatLocalDateTime(isoString) {
    if (typeof isoString !== 'string' || isoString.trim().length === 0) {
        return 'Дата не указана';
    }

    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) {
        return isoString;
    }

    try {
        return new Intl.DateTimeFormat('ru-RU', {
            dateStyle: 'medium',
            timeStyle: 'short',
        }).format(date);
    } catch {
        return date.toLocaleString('ru-RU');
    }
}

/**
 * Безопасно очищает содержимое DOM-контейнера без использования строковых свойств HTML.
 *
 * @param {Element | null} element - Очищаемый DOM-элемент.
 * @returns {void}
 */
function clearContainer(element) {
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
 * Находит ближайший узел (начиная с startNode и вверх до boundaryNode),
 * содержащий непустой атрибут data-action, без жесткой зависимости от метода .closest().
 *
 * @param {Node | null} startNode - Целевой узел события клика.
 * @param {Node | null} boundaryNode - Граничный контейнер списка, выше которого поиск не идет.
 * @returns {Element | null} Найденный интерактивный элемент либо null.
 */
function findActionElement(startNode, boundaryNode) {
    let current = startNode;

    while (current && current !== boundaryNode) {
        if (typeof current.getAttribute === 'function' && current.getAttribute('data-action')) {
            return current;
        }
        current = current.parentNode;
    }

    return null;
}

/**
 * Создает DOM-элемент карточки заявки строго через document.createElement и textContent.
 *
 * @param {Document} doc - Рабочий экземпляр DOM-документа.
 * @param {Record<string, unknown>} item - Объект пользовательской заявки.
 * @param {object} state - Текущее состояние подтверждений и активных операций отзыва.
 * @param {Set<number>} state.confirmingIds - Множество ID заявок в режиме подтверждения отзыва.
 * @param {Set<number>} state.withdrawingIds - Множество ID заявок с активным запросом отзыва.
 * @returns {HTMLLIElement} Сформированный элемент списка li.
 */
function createSubmissionItemElement(doc, item, state) {
    const safeStatus = normalizeSubmissionStatus(item.status);
    const isWithdrawing = state.withdrawingIds.has(item.id);
    const isConfirming = state.confirmingIds.has(item.id);

    const li = doc.createElement('li');
    li.className = 'submissions-list__item';
    li.dataset.submissionId = String(item.id);

    // 1. Верхняя строка карточки: заголовок заявки и бейдж статуса
    const headerEl = doc.createElement('div');
    headerEl.className = 'submissions-list__header';

    const titleEl = doc.createElement('h2');
    titleEl.className = 'submissions-list__title';
    titleEl.textContent =
        typeof item.title === 'string' && item.title.length > 0 ? item.title : 'Без названия';

    const statusEl = doc.createElement('span');
    statusEl.className = `submission-status submission-status-${safeStatus}`;
    statusEl.textContent = STATUS_LABELS[safeStatus];

    headerEl.appendChild(titleEl);
    headerEl.appendChild(statusEl);
    li.appendChild(headerEl);

    // 2. Строка метаданных: тип заявки и локальная дата создания
    const metaEl = doc.createElement('div');
    metaEl.className = 'submissions-list__meta';

    const typeEl = doc.createElement('span');
    typeEl.className = 'submissions-list__type';
    typeEl.textContent = formatSubmissionOperation(item);
    metaEl.appendChild(typeEl);

    if (typeof item.created_at === 'string' && item.created_at.trim().length > 0) {
        const dateEl = doc.createElement('time');
        dateEl.className = 'submissions-list__date';
        dateEl.setAttribute('datetime', item.created_at);
        dateEl.textContent = formatLocalDateTime(item.created_at);
        metaEl.appendChild(dateEl);
    }

    li.appendChild(metaEl);

    // 3. Комментарий модератора при наличии
    if (typeof item.moderator_comment === 'string' && item.moderator_comment.trim().length > 0) {
        const commentEl = doc.createElement('p');
        commentEl.className = 'submissions-list__comment';
        commentEl.textContent = `Комментарий модератора: ${item.moderator_comment}`;
        li.appendChild(commentEl);
    }

    // 4. Блок действий для заявок в статусе ожидания модерации (pending)
    if (safeStatus === 'pending') {
        const actionsEl = doc.createElement('div');
        actionsEl.className = 'submissions-list__actions';

        if (isConfirming) {
            const confirmTextEl = doc.createElement('span');
            confirmTextEl.className = 'submissions-list__confirm-text';
            confirmTextEl.textContent = 'Подтвердить отзыв заявки?';

            const confirmBtn = doc.createElement('button');
            confirmBtn.type = 'button';
            confirmBtn.className = 'btn btn-danger submissions-list__confirm-btn';
            confirmBtn.dataset.action = 'confirm-withdraw';
            confirmBtn.dataset.submissionId = String(item.id);
            confirmBtn.textContent = isWithdrawing ? 'Отзыв...' : 'Подтвердить';
            confirmBtn.disabled = isWithdrawing;

            const cancelBtn = doc.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'btn btn-secondary submissions-list__cancel-btn';
            cancelBtn.dataset.action = 'cancel-withdraw';
            cancelBtn.dataset.submissionId = String(item.id);
            cancelBtn.textContent = 'Отмена';
            cancelBtn.disabled = isWithdrawing;

            actionsEl.appendChild(confirmTextEl);
            actionsEl.appendChild(confirmBtn);
            actionsEl.appendChild(cancelBtn);
        } else {
            const withdrawBtn = doc.createElement('button');
            withdrawBtn.type = 'button';
            withdrawBtn.className = 'btn btn-secondary submissions-list__withdraw-btn';
            withdrawBtn.dataset.action = 'request-withdraw';
            withdrawBtn.dataset.submissionId = String(item.id);
            withdrawBtn.textContent = 'Отозвать';
            withdrawBtn.disabled = isWithdrawing;

            actionsEl.appendChild(withdrawBtn);
        }

        li.appendChild(actionsEl);
    }

    return li;
}

/**
 * Создает экземпляр представления экрана списка пользовательских заявок.
 * Возвращает объект с HTML-разметкой и функциями управления жизненным циклом.
 *
 * @returns {{ html: string, mount: () => (() => void), unmount: () => void }}
 */
export function renderMySubmissions() {
    const html = `
        <section class="submissions-view" aria-labelledby="submissions-heading">
            <header class="submissions-view__header">
                <h1 id="submissions-heading" class="submissions-view__title">Мои заявки</h1>
                <a href="/events/new" data-link class="btn btn-secondary">Предложить событие</a>
            </header>
            <div class="submissions-view__toolbar">
                <label for="submissions-status-filter" class="submissions-view__filter-label">
                    Статус заявки:
                </label>
                <select id="submissions-status-filter" name="status" class="submissions-view__filter">
                    <option value="">Все</option>
                    <option value="pending">На рассмотрении (pending)</option>
                    <option value="approved">Одобренные (approved)</option>
                    <option value="rejected">Отклонённые (rejected)</option>
                    <option value="withdrawn">Отозванные (withdrawn)</option>
                </select>
            </div>
            <div
                id="submissions-error"
                class="submissions-view__error"
                role="alert"
                aria-live="polite"
                hidden
            ></div>
            <div
                id="submissions-loading"
                class="submissions-view__loading"
                aria-live="polite"
                hidden
            >Загрузка заявок...</div>
            <div id="submissions-empty" class="submissions-view__empty" hidden></div>
            <ul id="submissions-list" class="submissions-list"></ul>
            <div class="submissions-view__pagination">
                <button
                    id="submissions-load-more"
                    type="button"
                    class="btn btn-secondary"
                    hidden
                >Показать ещё</button>
            </div>
        </section>
    `;

    // Локальное состояние конкретного экземпляра смонтированного экрана
    let isMounted = false;
    let isUnmounted = false;
    let currentStatus = '';
    let items = [];
    let total = 0;
    let isLoading = false;
    let activeListController = null;

    const activeActionControllers = new Set();
    const confirmingIds = new Set();
    const withdrawingIds = new Set();

    let doc = null;
    let filterEl = null;
    let listEl = null;
    let loadMoreBtn = null;
    let emptyEl = null;
    let errorEl = null;
    let loadingEl = null;

    let filterChangeHandler = null;
    let loadMoreClickHandler = null;
    let listClickHandler = null;

    /**
     * Отображает сообщение об ошибке в контейнере #submissions-error строго через textContent.
     *
     * @param {string} message - Текст ошибки для пользователя.
     * @returns {void}
     */
    function showError(message) {
        if (!errorEl) {
            return;
        }

        errorEl.textContent = message;
        errorEl.hidden = false;
        errorEl.removeAttribute('hidden');
    }

    /**
     * Очищает и скрывает контейнер сообщений об ошибках.
     *
     * @returns {void}
     */
    function clearError() {
        if (!errorEl) {
            return;
        }

        errorEl.textContent = '';
        errorEl.hidden = true;
        errorEl.setAttribute('hidden', '');
    }

    /**
     * Синхронизирует индикатор загрузки и блокировку кнопки «Показать ещё».
     *
     * @returns {void}
     */
    function syncLoadingState() {
        if (loadingEl) {
            loadingEl.hidden = !isLoading;
            if (isLoading) {
                loadingEl.removeAttribute('hidden');
            } else {
                loadingEl.setAttribute('hidden', '');
            }
        }

        if (loadMoreBtn) {
            loadMoreBtn.disabled = isLoading;
            loadMoreBtn.setAttribute('aria-busy', isLoading ? 'true' : 'false');
        }
    }

    /**
     * Перерисовывает список карточек заявок, контейнер пустого состояния
     * и видимость кнопки постраничной дозагрузки.
     *
     * @returns {void}
     */
    function renderListAndControls() {
        if (isUnmounted || !doc || !listEl) {
            return;
        }

        clearContainer(listEl);

        const fragment = doc.createDocumentFragment();
        const cardState = { confirmingIds, withdrawingIds };

        for (const item of items) {
            const cardEl = createSubmissionItemElement(doc, item, cardState);
            fragment.appendChild(cardEl);
        }

        listEl.appendChild(fragment);

        if (emptyEl) {
            if (!isLoading && items.length === 0) {
                emptyEl.textContent = currentStatus
                    ? 'Заявок с выбранным статусом не найдено.'
                    : 'Заявок пока нет.';
                emptyEl.hidden = false;
                emptyEl.removeAttribute('hidden');
            } else {
                emptyEl.textContent = '';
                emptyEl.hidden = true;
                emptyEl.setAttribute('hidden', '');
            }
        }

        if (loadMoreBtn) {
            if (!isLoading && items.length < total) {
                loadMoreBtn.hidden = false;
                loadMoreBtn.removeAttribute('hidden');
                loadMoreBtn.disabled = false;
            } else {
                loadMoreBtn.hidden = true;
                loadMoreBtn.setAttribute('hidden', '');
            }
        }
    }

    /**
     * Загружает первую или следующую страницу пользовательских заявок с отменой
     * предыдущего незавершенного запроса списка через AbortController.
     *
     * @param {object} [options={}] - Параметры загрузки.
     * @param {boolean} [options.reset=false] - Сбросить накопленный список и начать с offset 0.
     * @returns {Promise<void>}
     */
    async function loadSubmissions({ reset = false } = {}) {
        if (isUnmounted) {
            return;
        }

        if (activeListController !== null) {
            activeListController.abort();
        }

        const controller = new AbortController();
        activeListController = controller;

        clearError();

        if (reset) {
            items = [];
            total = 0;
            confirmingIds.clear();
        }

        const nextSkip = reset ? 0 : items.length;
        isLoading = true;
        syncLoadingState();
        renderListAndControls();

        try {
            const page = await fetchMySubmissions(
                {
                    status: currentStatus || null,
                    skip: nextSkip,
                    limit: SUBMISSIONS_PAGE_SIZE,
                },
                controller.signal
            );

            if (isUnmounted || controller.signal.aborted) {
                return;
            }

            const incoming = Array.isArray(page && page.items) ? page.items : [];
            items = reset ? incoming : [...items, ...incoming];
            total = typeof (page && page.total) === 'number' ? page.total : items.length;

            if (activeListController === controller) {
                activeListController = null;
            }
            isLoading = false;
            syncLoadingState();
            renderListAndControls();
        } catch (error) {
            if (
                isUnmounted ||
                controller.signal.aborted ||
                (error && error.name === 'AbortError')
            ) {
                return;
            }

            if (error instanceof ApiError && error.status === 401) {
                navigate('/login?next=%2Fsubmissions', { replace: true });
                return;
            }

            showError(
                error && error.message ? error.message : 'Не удалось загрузить список заявок.'
            );
        } finally {
            if (activeListController === controller) {
                activeListController = null;
                if (!isUnmounted) {
                    isLoading = false;
                    syncLoadingState();
                    renderListAndControls();
                }
            }
        }
    }

    /**
     * Выполняет подтвержденный пользователем отзыв ожидающей заявки (pending)
     * и обновляет локальный список в соответствии с активным фильтром статусов.
     *
     * @param {number} submissionId - Уникальный идентификатор отзываемой заявки.
     * @returns {Promise<void>}
     */
    async function executeWithdraw(submissionId) {
        if (isUnmounted || withdrawingIds.has(submissionId)) {
            return;
        }

        clearError();

        const controller = new AbortController();
        activeActionControllers.add(controller);
        withdrawingIds.add(submissionId);
        renderListAndControls();

        try {
            const updated = await withdrawSubmission(submissionId, controller.signal);

            if (isUnmounted || controller.signal.aborted) {
                return;
            }

            confirmingIds.delete(submissionId);

            if (currentStatus === 'pending') {
                items = items.filter((entry) => entry.id !== submissionId);
                total = Math.max(0, total - 1);
            } else {
                items = items.map((entry) =>
                    entry.id === submissionId
                        ? updated || { ...entry, status: 'withdrawn' }
                        : entry
                );
            }

            renderListAndControls();
        } catch (error) {
            if (
                isUnmounted ||
                controller.signal.aborted ||
                (error && error.name === 'AbortError')
            ) {
                return;
            }

            if (error instanceof ApiError && error.status === 401) {
                navigate('/login?next=%2Fsubmissions', { replace: true });
                return;
            }

            let errorMessage = 'Не удалось отозвать заявку.';
            if (error instanceof ApiError && error.status === 409) {
                errorMessage = 'Заявка уже была рассмотрена или отозвана.';
            } else if (error instanceof ApiError && error.status === 404) {
                errorMessage = 'Заявка не найдена.';
            } else if (error && error.message) {
                errorMessage = error.message;
            }

            showError(errorMessage);
        } finally {
            activeActionControllers.delete(controller);
            withdrawingIds.delete(submissionId);

            if (!isUnmounted) {
                renderListAndControls();
            }
        }
    }

    /**
     * Делегированный обработчик кликов по кнопкам управления заявками внутри списка.
     *
     * @param {MouseEvent} event - Событие клика.
     * @returns {void}
     */
    function handleListClick(event) {
        if (isUnmounted || !listEl) {
            return;
        }

        const actionEl = findActionElement(event.target, listEl);
        if (!actionEl) {
            return;
        }

        const action = actionEl.getAttribute('data-action');
        const rawId = actionEl.getAttribute('data-submission-id');
        const submissionId = Number(rawId);

        if (!Number.isInteger(submissionId) || submissionId <= 0) {
            return;
        }

        if (action === 'request-withdraw') {
            if (withdrawingIds.has(submissionId)) {
                return;
            }
            confirmingIds.add(submissionId);
            renderListAndControls();
            return;
        }

        if (action === 'cancel-withdraw') {
            confirmingIds.delete(submissionId);
            renderListAndControls();
            return;
        }

        if (action === 'confirm-withdraw') {
            void executeWithdraw(submissionId);
        }
    }

    /**
     * Идемпотентно отменяет все активные сетевые запросы, снимает обработчики DOM
     * и сбрасывает ссылки на элементы интерфейса при уходе со страницы.
     *
     * @returns {void}
     */
    function unmount() {
        if (isUnmounted) {
            return;
        }

        isUnmounted = true;

        if (activeListController !== null) {
            activeListController.abort();
            activeListController = null;
        }

        for (const controller of activeActionControllers) {
            controller.abort();
        }
        activeActionControllers.clear();

        if (filterEl && filterChangeHandler) {
            filterEl.removeEventListener('change', filterChangeHandler);
        }

        if (loadMoreBtn && loadMoreClickHandler) {
            loadMoreBtn.removeEventListener('click', loadMoreClickHandler);
        }

        if (listEl && listClickHandler) {
            listEl.removeEventListener('click', listClickHandler);
        }

        doc = null;
        filterEl = null;
        listEl = null;
        loadMoreBtn = null;
        emptyEl = null;
        errorEl = null;
        loadingEl = null;

        filterChangeHandler = null;
        loadMoreClickHandler = null;
        listClickHandler = null;
    }

    /**
     * Находит элементы экрана в DOM, регистрирует обработчики фильтра, дозагрузки
     * и делегированных кликов по списку, а также запускает начальную загрузку заявок.
     *
     * @returns {() => void} Функция размонтирования экрана.
     */
    function mount() {
        if (isMounted || isUnmounted || typeof document === 'undefined') {
            return unmount;
        }

        const nextFilterEl = document.getElementById('submissions-status-filter');
        const nextListEl = document.getElementById('submissions-list');
        const nextLoadMoreBtn = document.getElementById('submissions-load-more');
        const nextEmptyEl = document.getElementById('submissions-empty');
        const nextErrorEl = document.getElementById('submissions-error');
        const nextLoadingEl = document.getElementById('submissions-loading');

        if (!nextFilterEl || !nextListEl || !nextLoadMoreBtn || !nextEmptyEl || !nextErrorEl) {
            return unmount;
        }

        doc = nextListEl.ownerDocument || document;
        filterEl = nextFilterEl;
        listEl = nextListEl;
        loadMoreBtn = nextLoadMoreBtn;
        emptyEl = nextEmptyEl;
        errorEl = nextErrorEl;
        loadingEl = nextLoadingEl;

        filterChangeHandler = () => {
            currentStatus = filterEl ? filterEl.value || '' : '';
            void loadSubmissions({ reset: true });
        };

        loadMoreClickHandler = () => {
            void loadSubmissions({ reset: false });
        };

        listClickHandler = handleListClick;

        filterEl.addEventListener('change', filterChangeHandler);
        loadMoreBtn.addEventListener('click', loadMoreClickHandler);
        listEl.addEventListener('click', listClickHandler);

        isMounted = true;
        void loadSubmissions({ reset: true });

        return unmount;
    }

    return {
        html,
        mount,
        unmount,
    };
}
