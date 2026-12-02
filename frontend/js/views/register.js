/**
 * Клиентское представление страницы регистрации пользователя (/register) для SPA History Timeline.
 *
 * Архитектурные инварианты:
 * 1. Контракт жизненного цикла: экспортирует renderRegister(), возвращающую { html, mount, unmount }.
 * 2. Изоляция от маршрутизатора: не импортирует router.js; переход после успешной регистрации
 *    выполняется через navigate с санитизацией параметра next, а обратная ссылка на страницу
 *    входа работает через декларативный атрибут data-link.
 * 3. Согласованность валидации и безопасность вывода: подсчет длины пароля использует
 *    нормализацию Unicode NFKC аналогично серверному модулю passwords.py, клиентская форма
 *    проверяет только длины полей и совпадение паролей, ошибки Pydantic v2 (HTTP 422) и
 *    конфликт дубликата (HTTP 409) маршрутизируются по полям через textContent, а при
 *    размонтировании экрана значения обоих полей пароля принудительно очищаются.
 */

import { navigate, sanitizeInternalPath } from '../navigation.js';
import { ApiError } from '../services/api.js';
import { register } from '../services/auth.js';
import {
    DISPLAY_NAME_MAX_LENGTH,
    DISPLAY_NAME_MIN_LENGTH,
    EMAIL_MAX_LENGTH,
    PASSWORD_MAX_LENGTH,
    PASSWORD_MIN_LENGTH,
} from '../timeline/constants.js';

/**
 * Извлекает параметр next из текущей строки запроса window.location.search
 * и пропускает его через многоуровневый санитизатор внутренних путей.
 *
 * @returns {string} Безопасный внутренний путь SPA либо корневой маршрут '/'.
 */
function extractSafeNextPath() {
    if (
        typeof window === 'undefined' ||
        !window.location ||
        typeof window.location.search !== 'string'
    ) {
        return '/';
    }

    const params = new URLSearchParams(window.location.search);
    const rawNext = params.get('next');
    return sanitizeInternalPath(rawNext);
}

/**
 * Формирует безопасный атрибут href для перехода на страницу входа
 * с сохранением санитизированного параметра next.
 *
 * @param {string} safeNext - Предварительно санитизированный внутренний путь.
 * @returns {string} Относительный URL страницы входа.
 */
function buildLoginHref(safeNext) {
    if (typeof safeNext === 'string' && safeNext.length > 0 && safeNext !== '/') {
        return `/login?next=${encodeURIComponent(safeNext)}`;
    }

    return '/login';
}

/**
 * Вычисляет длину строки после канонической и совместимой нормализации Unicode NFKC,
 * зеркалируя логику нормализации пароля на стороне сервера в app/core/security/passwords.py.
 *
 * @param {unknown} value - Проверяемое строковое значение.
 * @returns {number} Длина нормализованной строки в символах.
 */
function measureNormalizedLength(value) {
    if (typeof value !== 'string' || value.length === 0) {
        return 0;
    }

    if (typeof value.normalize === 'function') {
        return value.normalize('NFKC').length;
    }

    return value.length;
}

/**
 * Маршрутизирует серверные ошибки регистрации (HTTP 409, HTTP 422 с массивом detail
 * от Pydantic v2, HTTP 403 и сетевые сбои) в соответствующие контейнеры ошибок формы.
 *
 * Ошибки уровня модели (@model_validator в RegisterRequest) приходят с путем loc: ['body'],
 * поэтому после отбрасывания ведущего сегмента 'body' пустой путь locPath направляется
 * непосредственно в контейнер ошибок поля пароля.
 *
 * @param {unknown} error - Перехваченное исключение при вызове register().
 * @param {object} ui - Набор DOM-элементов и функций отображения ошибок формы.
 * @param {Element | null} ui.emailErrorEl - Контейнер ошибки поля email.
 * @param {Element | null} ui.displayNameErrorEl - Контейнер ошибки поля отображаемого имени.
 * @param {Element | null} ui.passwordErrorEl - Контейнер ошибки поля пароля.
 * @param {Element | null} ui.generalErrorEl - Общий контейнер ошибок формы.
 * @param {(el: Element | null, message: string) => void} ui.showError - Функция вывода текста ошибки.
 * @returns {void}
 */
function applyServerRegisterError(error, ui) {
    const {
        emailErrorEl,
        displayNameErrorEl,
        passwordErrorEl,
        generalErrorEl,
        showError,
    } = ui;

    if (error instanceof ApiError) {
        if (error.status === 409) {
            showError(
                emailErrorEl,
                error.message || 'Пользователь с таким email уже зарегистрирован.'
            );
            return;
        }

        if (error.status === 422) {
            if (Array.isArray(error.detail) && error.detail.length > 0) {
                const buckets = {
                    email: [],
                    displayName: [],
                    password: [],
                    general: [],
                };

                for (const item of error.detail) {
                    const rawMsg =
                        item && typeof item.msg === 'string'
                            ? item.msg.replace(/^Value error,\s*/i, '').trim()
                            : '';
                    const msg = rawMsg.length > 0 ? rawMsg : 'Некорректное значение.';

                    const rawLoc = item && Array.isArray(item.loc) ? item.loc : [];
                    const locPath = rawLoc[0] === 'body' ? rawLoc.slice(1) : rawLoc;

                    if (locPath.length === 0) {
                        buckets.password.push(msg);
                    } else if (locPath[0] === 'email') {
                        buckets.email.push(msg);
                    } else if (
                        locPath[0] === 'display_name' ||
                        locPath[0] === 'displayName'
                    ) {
                        buckets.displayName.push(msg);
                    } else if (locPath[0] === 'password') {
                        buckets.password.push(msg);
                    } else {
                        buckets.general.push(msg);
                    }
                }

                if (buckets.email.length > 0) {
                    showError(emailErrorEl, buckets.email.join(' '));
                }
                if (buckets.displayName.length > 0) {
                    showError(displayNameErrorEl, buckets.displayName.join(' '));
                }
                if (buckets.password.length > 0) {
                    showError(passwordErrorEl, buckets.password.join(' '));
                }
                if (buckets.general.length > 0) {
                    showError(generalErrorEl, buckets.general.join(' '));
                }
                return;
            }

            showError(
                generalErrorEl,
                error.message || 'Проверьте корректность введённых данных.'
            );
            return;
        }

        if (error.status === 403) {
            showError(
                generalErrorEl,
                'Доступ запрещён. Обновите страницу и повторите попытку.'
            );
            return;
        }

        showError(
            generalErrorEl,
            error.message || 'Не удалось выполнить регистрацию. Повторите попытку позже.'
        );
        return;
    }

    showError(
        generalErrorEl,
        'Произошла непредвиденная ошибка при регистрации. Повторите попытку.'
    );
}

/**
 * Создает экземпляр представления экрана регистрации новой учетной записи.
 * Возвращает объект с HTML-разметкой и функциями управления жизненным циклом.
 *
 * @returns {{ html: string, mount: () => (() => void), unmount: () => void }}
 */
export function renderRegister() {
    // Вычисление безопасной обратной ссылки ко входу на основе текущего параметра next
    const safeNext = extractSafeNextPath();
    const loginHref = buildLoginHref(safeNext);

    const html = `
        <section class="auth-view auth-view--register" aria-labelledby="register-heading">
            <div class="auth-card">
                <h1 id="register-heading" class="auth-card__title">Регистрация</h1>
                <form id="register-form" class="auth-form" novalidate>
                    <div class="auth-form__field">
                        <label for="register-email" class="auth-form__label">Электронная почта</label>
                        <input
                            id="register-email"
                            name="email"
                            type="email"
                            class="auth-form__input"
                            autocomplete="email"
                            required
                            maxlength="${EMAIL_MAX_LENGTH}"
                        >
                        <div
                            id="register-email-error"
                            class="auth-form__field-error"
                            role="alert"
                            aria-live="polite"
                            hidden
                        ></div>
                    </div>
                    <div class="auth-form__field">
                        <label for="register-display-name" class="auth-form__label">Отображаемое имя</label>
                        <input
                            id="register-display-name"
                            name="display_name"
                            type="text"
                            class="auth-form__input"
                            autocomplete="name"
                            required
                            minlength="${DISPLAY_NAME_MIN_LENGTH}"
                            maxlength="${DISPLAY_NAME_MAX_LENGTH}"
                        >
                        <div
                            id="register-display-name-error"
                            class="auth-form__field-error"
                            role="alert"
                            aria-live="polite"
                            hidden
                        ></div>
                    </div>
                    <div class="auth-form__field">
                        <label for="register-password" class="auth-form__label">Пароль</label>
                        <input
                            id="register-password"
                            name="password"
                            type="password"
                            class="auth-form__input"
                            autocomplete="new-password"
                            required
                            minlength="${PASSWORD_MIN_LENGTH}"
                            maxlength="${PASSWORD_MAX_LENGTH}"
                        >
                        <div
                            id="register-password-counter"
                            class="auth-form__counter"
                            aria-live="polite"
                            data-valid="false"
                        >0 / ${PASSWORD_MIN_LENGTH}</div>
                        <div
                            id="register-password-error"
                            class="auth-form__field-error"
                            role="alert"
                            aria-live="polite"
                            hidden
                        ></div>
                    </div>
                    <div class="auth-form__field">
                        <label for="register-password-confirm" class="auth-form__label">Подтверждение пароля</label>
                        <input
                            id="register-password-confirm"
                            name="password_confirm"
                            type="password"
                            class="auth-form__input"
                            autocomplete="new-password"
                            required
                            maxlength="${PASSWORD_MAX_LENGTH}"
                        >
                        <div
                            id="register-password-confirm-error"
                            class="auth-form__field-error"
                            role="alert"
                            aria-live="polite"
                            hidden
                        ></div>
                    </div>
                    <div
                        id="register-error"
                        class="auth-form__error"
                        role="alert"
                        aria-live="polite"
                        hidden
                    ></div>
                    <div class="auth-form__actions">
                        <button id="register-submit" type="submit" class="btn btn-primary">Зарегистрироваться</button>
                    </div>
                </form>
                <p class="auth-card__footer">
                    Уже есть аккаунт?
                    <a id="register-login-link" href="${loginHref}" data-link>Войти</a>
                </p>
            </div>
        </section>
    `;

    // Локальное состояние конкретного экземпляра смонтированного представления
    let isMounted = false;
    let isUnmounted = false;
    let isSubmitting = false;

    let formEl = null;
    let emailInput = null;
    let displayNameInput = null;
    let passwordInput = null;
    let passwordConfirmInput = null;
    let passwordCounterEl = null;
    let submitBtn = null;

    let emailErrorEl = null;
    let displayNameErrorEl = null;
    let passwordErrorEl = null;
    let passwordConfirmErrorEl = null;
    let generalErrorEl = null;

    let submitHandler = null;
    let passwordInputHandler = null;

    /**
     * Отображает диагностическое сообщение в указанном контейнере строго через textContent.
     *
     * @param {Element | null} targetEl - Целевой DOM-контейнер ошибки.
     * @param {string} message - Текст ошибки для пользователя.
     * @returns {void}
     */
    function showError(targetEl, message) {
        if (!targetEl) {
            return;
        }

        targetEl.textContent = message;
        targetEl.hidden = false;
        targetEl.removeAttribute('hidden');
    }

    /**
     * Очищает и скрывает указанный контейнер ошибки.
     *
     * @param {Element | null} targetEl - Целевой DOM-контейнер ошибки.
     * @returns {void}
     */
    function clearError(targetEl) {
        if (!targetEl) {
            return;
        }

        targetEl.textContent = '';
        targetEl.hidden = true;
        targetEl.setAttribute('hidden', '');
    }

    /**
     * Сбрасывает все сообщения об ошибках полей и общую ошибку формы перед новой проверкой.
     *
     * @returns {void}
     */
    function clearAllErrors() {
        clearError(emailErrorEl);
        clearError(displayNameErrorEl);
        clearError(passwordErrorEl);
        clearError(passwordConfirmErrorEl);
        clearError(generalErrorEl);
    }

    /**
     * Обновляет живой счетчик нормализованной длины пароля и атрибут data-valid.
     *
     * @returns {void}
     */
    function updatePasswordCounter() {
        if (!passwordCounterEl || !passwordInput) {
            return;
        }

        const len = measureNormalizedLength(passwordInput.value || '');
        const isValidLength = len >= PASSWORD_MIN_LENGTH && len <= PASSWORD_MAX_LENGTH;

        passwordCounterEl.textContent = `${len} / ${PASSWORD_MIN_LENGTH}`;
        passwordCounterEl.setAttribute('data-valid', isValidLength ? 'true' : 'false');
    }

    /**
     * Переключает состояние отправки формы: блокирует кнопку и обновляет aria-busy и подпись.
     *
     * @param {boolean} submitting - Флаг активного сетевого запроса регистрации.
     * @returns {void}
     */
    function setSubmittingState(submitting) {
        isSubmitting = Boolean(submitting);

        if (!submitBtn) {
            return;
        }

        submitBtn.disabled = isSubmitting;
        submitBtn.setAttribute('aria-busy', isSubmitting ? 'true' : 'false');
        submitBtn.textContent = isSubmitting ? 'Регистрация...' : 'Зарегистрироваться';
    }

    /**
     * Обрабатывает отправку формы регистрации: выполняет предварительную клиентскую
     * проверку длин полей и совпадения паролей, вызывает сервис register() и выполняет
     * защищенный переход по санитизированному параметру next.
     *
     * @param {SubmitEvent} event - Событие отправки HTML-формы.
     * @returns {Promise<void>}
     */
    async function handleSubmit(event) {
        event.preventDefault();

        if (isSubmitting || isUnmounted) {
            return;
        }

        clearAllErrors();

        const email = (emailInput.value || '').trim();
        const displayName = (displayNameInput.value || '').trim();
        const password = passwordInput.value || '';
        const passwordConfirm = passwordConfirmInput.value || '';
        const normalizedPasswordLen = measureNormalizedLength(password);

        let hasValidationError = false;

        // 1. Проверка длины адреса электронной почты
        if (email.length === 0) {
            showError(emailErrorEl, 'Введите адрес электронной почты.');
            hasValidationError = true;
        } else if (email.length > EMAIL_MAX_LENGTH) {
            showError(
                emailErrorEl,
                `Адрес электронной почты не должен превышать ${EMAIL_MAX_LENGTH} символов.`
            );
            hasValidationError = true;
        }

        // 2. Проверка границ длины отображаемого имени
        if (
            displayName.length < DISPLAY_NAME_MIN_LENGTH ||
            displayName.length > DISPLAY_NAME_MAX_LENGTH
        ) {
            showError(
                displayNameErrorEl,
                `Отображаемое имя должно содержать от ${DISPLAY_NAME_MIN_LENGTH} до ${DISPLAY_NAME_MAX_LENGTH} символов.`
            );
            hasValidationError = true;
        }

        // 3. Проверка нормализованной длины пароля (без навязывания правил состава символов)
        if (normalizedPasswordLen < PASSWORD_MIN_LENGTH) {
            showError(
                passwordErrorEl,
                `Пароль должен содержать не менее ${PASSWORD_MIN_LENGTH} символов.`
            );
            hasValidationError = true;
        } else if (normalizedPasswordLen > PASSWORD_MAX_LENGTH) {
            showError(
                passwordErrorEl,
                `Пароль не должен превышать ${PASSWORD_MAX_LENGTH} символов.`
            );
            hasValidationError = true;
        }

        // 4. Проверка совпадения пароля и подтверждения
        if (password !== passwordConfirm) {
            showError(passwordConfirmErrorEl, 'Пароли не совпадают.');
            hasValidationError = true;
        }

        if (hasValidationError) {
            return;
        }

        setSubmittingState(true);

        try {
            await register({ email, password, displayName });

            // Защита от гонки состояний при размонтировании экрана во время сетевого обмена
            if (isUnmounted) {
                return;
            }

            const targetPath = sanitizeInternalPath(extractSafeNextPath());
            navigate(targetPath, { replace: true });
        } catch (error) {
            if (isUnmounted) {
                return;
            }

            applyServerRegisterError(error, {
                emailErrorEl,
                displayNameErrorEl,
                passwordErrorEl,
                generalErrorEl,
                showError,
            });
        } finally {
            if (!isUnmounted) {
                setSubmittingState(false);
            }
        }
    }

    /**
     * Идемпотентно освобождает слушатели событий, принудительно очищает значения
     * обоих полей пароля в DOM и обнуляет ссылки на узлы.
     *
     * @returns {void}
     */
    function unmount() {
        if (isUnmounted) {
            return;
        }

        isUnmounted = true;

        if (formEl && submitHandler) {
            formEl.removeEventListener('submit', submitHandler);
        }

        if (passwordInput && passwordInputHandler) {
            passwordInput.removeEventListener('input', passwordInputHandler);
        }

        if (passwordInput) {
            passwordInput.value = '';
        }

        if (passwordConfirmInput) {
            passwordConfirmInput.value = '';
        }

        formEl = null;
        emailInput = null;
        displayNameInput = null;
        passwordInput = null;
        passwordConfirmInput = null;
        passwordCounterEl = null;
        submitBtn = null;

        emailErrorEl = null;
        displayNameErrorEl = null;
        passwordErrorEl = null;
        passwordConfirmErrorEl = null;
        generalErrorEl = null;

        submitHandler = null;
        passwordInputHandler = null;
    }

    /**
     * Находит элементы формы регистрации в DOM, инициализирует счетчик длины пароля
     * и регистрирует обработчики ввода и отправки. Возвращает функцию размонтирования.
     *
     * @returns {() => void} Функция очистки ресурсов представления.
     */
    function mount() {
        if (isMounted || isUnmounted || typeof document === 'undefined') {
            return unmount;
        }

        const nextFormEl = document.getElementById('register-form');
        const nextEmailInput = document.getElementById('register-email');
        const nextDisplayNameInput = document.getElementById('register-display-name');
        const nextPasswordInput = document.getElementById('register-password');
        const nextPasswordConfirmInput = document.getElementById('register-password-confirm');
        const nextSubmitBtn = document.getElementById('register-submit');
        const nextGeneralErrorEl = document.getElementById('register-error');

        if (
            !nextFormEl ||
            !nextEmailInput ||
            !nextDisplayNameInput ||
            !nextPasswordInput ||
            !nextPasswordConfirmInput ||
            !nextSubmitBtn ||
            !nextGeneralErrorEl
        ) {
            return unmount;
        }

        formEl = nextFormEl;
        emailInput = nextEmailInput;
        displayNameInput = nextDisplayNameInput;
        passwordInput = nextPasswordInput;
        passwordConfirmInput = nextPasswordConfirmInput;
        passwordCounterEl = document.getElementById('register-password-counter');
        submitBtn = nextSubmitBtn;

        emailErrorEl = document.getElementById('register-email-error');
        displayNameErrorEl = document.getElementById('register-display-name-error');
        passwordErrorEl = document.getElementById('register-password-error');
        passwordConfirmErrorEl = document.getElementById('register-password-confirm-error');
        generalErrorEl = nextGeneralErrorEl;

        passwordInputHandler = updatePasswordCounter;
        submitHandler = handleSubmit;

        passwordInput.addEventListener('input', passwordInputHandler);
        formEl.addEventListener('submit', submitHandler);

        // Первичная инициализация счетчика длины пароля при монтировании
        updatePasswordCounter();
        isMounted = true;

        return unmount;
    }

    return {
        html,
        mount,
        unmount,
    };
}
