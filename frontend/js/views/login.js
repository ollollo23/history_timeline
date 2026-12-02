/**
 * Клиентское представление страницы входа в систему (/login) для SPA History Timeline.
 *
 * Архитектурные инварианты:
 * 1. Контракт жизненного цикла: экспортирует renderLogin(), возвращающую { html, mount, unmount }.
 * 2. Изоляция от маршрутизатора: не импортирует router.js; программный переход после входа
 *    выполняется через navigate с санитизацией параметра next, а ссылка на регистрацию
 *    работает через декларативный атрибут data-link.
 * 3. Безопасность вывода и памяти: все сообщения об ошибках выводятся исключительно через
 *    textContent, при входе не применяется политика сложности пароля регистрации, а при
 *    размонтировании значение поля пароля очищается и запоздалые сетевые ответы игнорируются.
 */

import { navigate, sanitizeInternalPath } from '../navigation.js';
import { ApiError } from '../services/api.js';
import { login } from '../services/auth.js';
import { EMAIL_MAX_LENGTH, PASSWORD_MAX_LENGTH } from '../timeline/constants.js';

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
 * Формирует безопасный атрибут href для перехода на страницу регистрации
 * с сохранением санитизированного параметра next.
 *
 * @param {string} safeNext - Предварительно санитизированный внутренний путь.
 * @returns {string} Относительный URL страницы регистрации.
 */
function buildRegisterHref(safeNext) {
    if (typeof safeNext === 'string' && safeNext.length > 0 && safeNext !== '/') {
        return `/register?next=${encodeURIComponent(safeNext)}`;
    }

    return '/register';
}

/**
 * Преобразует перехваченное исключение процесса входа в нормативное
 * человекочитаемое сообщение об ошибке согласно матрице статусов API.
 *
 * @param {unknown} error - Перехваченный объект ошибки.
 * @returns {string} Безопасный текст сообщения для отображения в форме.
 */
function resolveLoginErrorMessage(error) {
    if (error instanceof ApiError) {
        if (error.status === 401) {
            return 'Неверный email или пароль';
        }

        if (error.status === 403) {
            return 'Доступ запрещён. Обновите страницу и повторите попытку.';
        }

        if (error.status === 422) {
            return 'Проверьте корректность введённых email и пароля.';
        }

        return error.message || 'Не удалось выполнить вход. Повторите попытку позже.';
    }

    return 'Произошла непредвиденная ошибка при входе. Повторите попытку.';
}

/**
 * Создает экземпляр представления экрана входа в систему.
 * Возвращает объект с HTML-разметкой и функциями управления жизненным циклом.
 *
 * @returns {{ html: string, mount: () => (() => void), unmount: () => void }}
 */
export function renderLogin() {
    // Вычисление безопасной ссылки перехода к регистрации на основе текущего параметра next
    const safeNext = extractSafeNextPath();
    const registerHref = buildRegisterHref(safeNext);

    const html = `
        <section class="auth-view auth-view--login" aria-labelledby="login-heading">
            <div class="auth-card">
                <h1 id="login-heading" class="auth-card__title">Вход в аккаунт</h1>
                <form id="login-form" class="auth-form" novalidate>
                    <div class="auth-form__field">
                        <label for="login-email" class="auth-form__label">Электронная почта</label>
                        <input
                            id="login-email"
                            name="email"
                            type="email"
                            class="auth-form__input"
                            autocomplete="email"
                            required
                            maxlength="${EMAIL_MAX_LENGTH}"
                        >
                    </div>
                    <div class="auth-form__field">
                        <label for="login-password" class="auth-form__label">Пароль</label>
                        <input
                            id="login-password"
                            name="password"
                            type="password"
                            class="auth-form__input"
                            autocomplete="current-password"
                            required
                            maxlength="${PASSWORD_MAX_LENGTH}"
                        >
                    </div>
                    <div
                        id="login-error"
                        class="auth-form__error"
                        role="alert"
                        aria-live="polite"
                        hidden
                    ></div>
                    <div class="auth-form__actions">
                        <button id="login-submit" type="submit" class="btn btn-primary">Войти</button>
                    </div>
                </form>
                <p class="auth-card__footer">
                    Нет аккаунта?
                    <a id="login-register-link" href="${registerHref}" data-link>Регистрация</a>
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
    let passwordInput = null;
    let submitBtn = null;
    let errorEl = null;
    let submitHandler = null;

    /**
     * Отображает сообщение об ошибке в контейнере #login-error строго через textContent.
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
     * Очищает и скрывает контейнер сообщений об ошибках формы.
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
     * Переключает состояние отправки формы: блокирует кнопку и обновляет aria-busy и подпись.
     *
     * @param {boolean} submitting - Флаг активного сетевого запроса входа.
     * @returns {void}
     */
    function setSubmittingState(submitting) {
        isSubmitting = Boolean(submitting);

        if (!submitBtn) {
            return;
        }

        submitBtn.disabled = isSubmitting;
        submitBtn.setAttribute('aria-busy', isSubmitting ? 'true' : 'false');
        submitBtn.textContent = isSubmitting ? 'Вход...' : 'Войти';
    }

    /**
     * Обрабатывает отправку формы входа: выполняет базовую проверку границ полей,
     * инициирует аутентификацию через сервис auth.js и перенаправляет на безопасный путь next.
     *
     * @param {SubmitEvent} event - Событие отправки HTML-формы.
     * @returns {Promise<void>}
     */
    async function handleSubmit(event) {
        event.preventDefault();

        if (isSubmitting || isUnmounted) {
            return;
        }

        clearError();

        const email = (emailInput.value || '').trim();
        const password = passwordInput.value || '';

        // Базовая клиентская проверка без применения политики сложности пароля регистрации
        if (!email || !password) {
            showError('Введите email и пароль.');
            return;
        }

        if (email.length > EMAIL_MAX_LENGTH) {
            showError('Адрес электронной почты слишком длинный.');
            return;
        }

        if (password.length > PASSWORD_MAX_LENGTH) {
            showError('Пароль превышает допустимую длину.');
            return;
        }

        setSubmittingState(true);

        try {
            await login(email, password);

            // Защита от гонки состояний: если пользователь покинул экран до ответа сервера
            if (isUnmounted) {
                return;
            }

            const targetPath = sanitizeInternalPath(extractSafeNextPath());
            navigate(targetPath, { replace: true });
        } catch (error) {
            if (isUnmounted) {
                return;
            }

            showError(resolveLoginErrorMessage(error));
        } finally {
            if (!isUnmounted) {
                setSubmittingState(false);
            }
        }
    }

    /**
     * Идемпотентно освобождает слушатели событий, очищает поле пароля и сбрасывает ссылки DOM.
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

        if (passwordInput) {
            passwordInput.value = '';
        }

        formEl = null;
        emailInput = null;
        passwordInput = null;
        submitBtn = null;
        errorEl = null;
        submitHandler = null;
    }

    /**
     * Находит элементы формы входа в DOM и регистрирует обработчик отправки.
     * Возвращает функцию размонтирования для контракта клиентского маршрутизатора.
     *
     * @returns {() => void} Функция очистки ресурсов представления.
     */
    function mount() {
        if (isMounted || isUnmounted || typeof document === 'undefined') {
            return unmount;
        }

        const nextFormEl = document.getElementById('login-form');
        const nextEmailInput = document.getElementById('login-email');
        const nextPasswordInput = document.getElementById('login-password');
        const nextSubmitBtn = document.getElementById('login-submit');
        const nextErrorEl = document.getElementById('login-error');

        if (!nextFormEl || !nextEmailInput || !nextPasswordInput || !nextSubmitBtn || !nextErrorEl) {
            return unmount;
        }

        formEl = nextFormEl;
        emailInput = nextEmailInput;
        passwordInput = nextPasswordInput;
        submitBtn = nextSubmitBtn;
        errorEl = nextErrorEl;
        submitHandler = handleSubmit;

        formEl.addEventListener('submit', submitHandler);
        isMounted = true;

        return unmount;
    }

    return {
        html,
        mount,
        unmount,
    };
}
