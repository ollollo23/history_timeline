// @vitest-environment happy-dom

/**
 * Модульные тесты интерфейсного компонента редактора Markdown (markdownEditor.js).
 * Выполняются в виртуальной среде happy-dom с использованием фреймворка Vitest.
 * Проверяют структуру доступности WAI-ARIA Tabs, динамическую генерацию уникальных идентификаторов,
 * паттерн roving tabindex, клавиатурную навигацию клавишами стрелок, Home и End,
 * форматирование панели инструментов, горячие клавиши, дебаунс предпросмотра,
 * изоляцию исключений рендеринга предпросмотра (fallback), ограничение длины ввода
 * и корректную утилизацию ресурсов в destroy.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMarkdownEditor } from '../../frontend/js/components/markdownEditor.js';
import { renderMarkdown } from '../../frontend/js/markdown/renderer.js';

vi.mock('../../frontend/js/markdown/renderer.js', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        renderMarkdown: vi.fn((...args) => actual.renderMarkdown(...args)),
    };
});

describe('Компонент редактора Markdown (markdownEditor.js)', () => {
    let container;

    beforeEach(() => {
        vi.clearAllMocks();
        container = document.createElement('div');
        document.body.appendChild(container);
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        const actual = await vi.importActual('../../frontend/js/markdown/renderer.js');
        vi.mocked(renderMarkdown).mockImplementation((...args) =>
            actual.renderMarkdown(...args)
        );
        if (container && container.parentNode) {
            container.parentNode.removeChild(container);
        }
    });

    describe('Инициализация и разметка WAI-ARIA', () => {
        it('создает корневой узел, переключатели вкладок и панели с корректными атрибутами ролей', () => {
            const editor = createMarkdownEditor(container);
            const el = editor.element;

            expect(el.classList.contains('markdown-editor')).toBe(true);

            // Проверка контейнера списка вкладок
            const tablist = el.querySelector('[role="tablist"]');
            expect(tablist).not.toBeNull();
            expect(tablist.classList.contains('markdown-editor-tabs')).toBe(true);

            // Получение вкладок через семантическую роль
            const tabs = tablist.querySelectorAll('[role="tab"]');
            expect(tabs.length).toBe(2);

            const editTab = tabs[0];
            const previewTab = tabs[1];

            expect(editTab.getAttribute('aria-selected')).toBe('true');
            expect(previewTab.getAttribute('aria-selected')).toBe('false');

            // Проверка панелей содержимого по связям aria-controls
            const editPanelId = editTab.getAttribute('aria-controls');
            const previewPanelId = previewTab.getAttribute('aria-controls');

            expect(editPanelId).toBeTruthy();
            expect(previewPanelId).toBeTruthy();
            expect(editPanelId).not.toBe(previewPanelId);

            const editPanel = el.querySelector(`#${editPanelId}`);
            const previewPanel = el.querySelector(`#${previewPanelId}`);

            expect(editPanel).not.toBeNull();
            expect(previewPanel).not.toBeNull();
            expect(editPanel.getAttribute('role')).toBe('tabpanel');
            expect(previewPanel.getAttribute('role')).toBe('tabpanel');
            expect(editPanel.getAttribute('aria-labelledby')).toBe(editTab.id);
            expect(previewPanel.getAttribute('aria-labelledby')).toBe(previewTab.id);

            expect(previewPanel.style.display).toBe('none');

            editor.destroy();
        });

        it('создает панель инструментов с 9 кнопками форматирования и непустыми aria-label', () => {
            const editor = createMarkdownEditor(container);
            const toolbar = editor.element.querySelector('[role="toolbar"]');

            expect(toolbar).not.toBeNull();
            expect(toolbar.getAttribute('aria-label')).toBe('Инструменты форматирования');

            const buttons = toolbar.querySelectorAll('button.markdown-editor-tool-btn');
            expect(buttons.length).toBe(9);

            const expectedActions = [
                'bold',
                'italic',
                'strike',
                'heading',
                'ul',
                'ol',
                'quote',
                'code',
                'link',
            ];

            buttons.forEach((btn, index) => {
                expect(btn.getAttribute('type')).toBe('button');
                expect(btn.getAttribute('data-action')).toBe(expectedActions[index]);
                const ariaLabel = btn.getAttribute('aria-label');
                expect(ariaLabel).toBeTruthy();
                expect(ariaLabel.trim().length).toBeGreaterThan(0);
            });

            editor.destroy();
        });
    });

    describe('Уникальность идентификаторов экземпляров и ARIA-связи', () => {
        it('генерирует уникальные id для каждого созданного экземпляра редактора', () => {
            // Создание двух независимых экземпляров в общем DOM-контейнере
            const ed1 = createMarkdownEditor(container);
            const ed2 = createMarkdownEditor(container);

            const tabs1 = ed1.element.querySelectorAll('[role="tab"]');
            const tabs2 = ed2.element.querySelectorAll('[role="tab"]');

            const editTab1 = tabs1[0];
            const previewTab1 = tabs1[1];
            const editTab2 = tabs2[0];
            const previewTab2 = tabs2[1];

            // Проверка несовпадения строковых идентификаторов между экземплярами
            expect(editTab1.id).toBeTruthy();
            expect(editTab2.id).toBeTruthy();
            expect(editTab1.id).not.toBe(editTab2.id);
            expect(previewTab1.id).not.toBe(previewTab2.id);

            // Проверка строгого соответствия ссылок aria-controls на панели первого редактора
            const editPanel1 = ed1.element.querySelector(`#${editTab1.getAttribute('aria-controls')}`);
            const previewPanel1 = ed1.element.querySelector(`#${previewTab1.getAttribute('aria-controls')}`);
            expect(editPanel1).not.toBeNull();
            expect(previewPanel1).not.toBeNull();
            expect(editPanel1.getAttribute('aria-labelledby')).toBe(editTab1.id);
            expect(previewPanel1.getAttribute('aria-labelledby')).toBe(previewTab1.id);

            // Проверка строгого соответствия ссылок aria-controls на панели второго редактора
            const editPanel2 = ed2.element.querySelector(`#${editTab2.getAttribute('aria-controls')}`);
            const previewPanel2 = ed2.element.querySelector(`#${previewTab2.getAttribute('aria-controls')}`);
            expect(editPanel2).not.toBeNull();
            expect(previewPanel2).not.toBeNull();
            expect(editPanel2.getAttribute('aria-labelledby')).toBe(editTab2.id);
            expect(previewPanel2.getAttribute('aria-labelledby')).toBe(previewTab2.id);

            // Убеждаемся, что первый редактор не ссылается на панели второго
            expect(editTab1.getAttribute('aria-controls')).not.toBe(editTab2.getAttribute('aria-controls'));

            ed1.destroy();
            ed2.destroy();
        });
    });

    describe('Механизм roving tabindex', () => {
        it('управляет атрибутом tabindex по паттерну roving tabindex при переключении вкладок', () => {
            const editor = createMarkdownEditor(container);
            const tabs = editor.element.querySelectorAll('[role="tab"]');
            const editTab = tabs[0];
            const previewTab = tabs[1];

            // 1. Исходное состояние: активна вкладка редактирования
            expect(editTab.getAttribute('tabindex')).toBe('0');
            expect(previewTab.getAttribute('tabindex')).toBe('-1');

            // 2. Переключение на предпросмотр по клику
            previewTab.click();
            expect(previewTab.getAttribute('tabindex')).toBe('0');
            expect(editTab.getAttribute('tabindex')).toBe('-1');

            // 3. Возврат на вкладку редактирования
            editTab.click();
            expect(editTab.getAttribute('tabindex')).toBe('0');
            expect(previewTab.getAttribute('tabindex')).toBe('-1');

            editor.destroy();
        });
    });

    describe('Клавиатурная навигация по вкладкам (WAI-ARIA Tabs)', () => {
        it('переключает и фокусирует вкладки клавишами ArrowRight, ArrowLeft, ArrowDown, ArrowUp, Home и End', () => {
            const editor = createMarkdownEditor(container);
            const tabsBar = editor.element.querySelector('[role="tablist"]');
            const tabs = tabsBar.querySelectorAll('[role="tab"]');
            const editTab = tabs[0];
            const previewTab = tabs[1];

            // Начальное состояние
            expect(editTab.getAttribute('aria-selected')).toBe('true');
            expect(previewTab.getAttribute('aria-selected')).toBe('false');

            // 1. Навигация вправо: переход на вкладку предпросмотра
            const rightEvent1 = new KeyboardEvent('keydown', {
                key: 'ArrowRight',
                bubbles: true,
                cancelable: true,
            });
            tabsBar.dispatchEvent(rightEvent1);

            expect(rightEvent1.defaultPrevented).toBe(true);
            expect(previewTab.getAttribute('aria-selected')).toBe('true');
            expect(editTab.getAttribute('aria-selected')).toBe('false');
            expect(previewTab.getAttribute('tabindex')).toBe('0');
            expect(editTab.getAttribute('tabindex')).toBe('-1');

            // 2. Циклический переход вправо: с последней вкладки на первую
            const rightEvent2 = new KeyboardEvent('keydown', {
                key: 'ArrowRight',
                bubbles: true,
                cancelable: true,
            });
            tabsBar.dispatchEvent(rightEvent2);

            expect(rightEvent2.defaultPrevented).toBe(true);
            expect(editTab.getAttribute('aria-selected')).toBe('true');
            expect(previewTab.getAttribute('aria-selected')).toBe('false');
            expect(editTab.getAttribute('tabindex')).toBe('0');

            // 3. Навигация вниз (эквивалент стрелки вправо)
            const downEvent = new KeyboardEvent('keydown', {
                key: 'ArrowDown',
                bubbles: true,
                cancelable: true,
            });
            tabsBar.dispatchEvent(downEvent);

            expect(downEvent.defaultPrevented).toBe(true);
            expect(previewTab.getAttribute('aria-selected')).toBe('true');

            // 4. Навигация влево: возврат на вкладку редактирования
            const leftEvent1 = new KeyboardEvent('keydown', {
                key: 'ArrowLeft',
                bubbles: true,
                cancelable: true,
            });
            tabsBar.dispatchEvent(leftEvent1);

            expect(leftEvent1.defaultPrevented).toBe(true);
            expect(editTab.getAttribute('aria-selected')).toBe('true');
            expect(previewTab.getAttribute('aria-selected')).toBe('false');

            // 5. Циклический переход влево: с первой вкладки на последнюю
            const leftEvent2 = new KeyboardEvent('keydown', {
                key: 'ArrowLeft',
                bubbles: true,
                cancelable: true,
            });
            tabsBar.dispatchEvent(leftEvent2);

            expect(leftEvent2.defaultPrevented).toBe(true);
            expect(previewTab.getAttribute('aria-selected')).toBe('true');

            // 6. Навигация вверх (эквивалент стрелки влево)
            const upEvent = new KeyboardEvent('keydown', {
                key: 'ArrowUp',
                bubbles: true,
                cancelable: true,
            });
            tabsBar.dispatchEvent(upEvent);

            expect(upEvent.defaultPrevented).toBe(true);
            expect(editTab.getAttribute('aria-selected')).toBe('true');

            // 7. Переход к последней вкладке по клавише End
            const endEvent = new KeyboardEvent('keydown', {
                key: 'End',
                bubbles: true,
                cancelable: true,
            });
            tabsBar.dispatchEvent(endEvent);

            expect(endEvent.defaultPrevented).toBe(true);
            expect(previewTab.getAttribute('aria-selected')).toBe('true');
            expect(previewTab.getAttribute('tabindex')).toBe('0');

            // 8. Переход к первой вкладке по клавише Home
            const homeEvent = new KeyboardEvent('keydown', {
                key: 'Home',
                bubbles: true,
                cancelable: true,
            });
            tabsBar.dispatchEvent(homeEvent);

            expect(homeEvent.defaultPrevented).toBe(true);
            expect(editTab.getAttribute('aria-selected')).toBe('true');
            expect(editTab.getAttribute('tabindex')).toBe('0');

            editor.destroy();
        });
    });

    describe('Панель инструментов и форматирование', () => {
        it('обрамляет выделенный текст звездочками при нажатии кнопки Жирный', () => {
            const editor = createMarkdownEditor(container, { initialValue: 'текст' });
            const textarea = editor.element.querySelector('.markdown-editor-textarea');
            const boldBtn = editor.element.querySelector('button[data-action="bold"]');

            textarea.selectionStart = 0;
            textarea.selectionEnd = 5;
            if (typeof textarea.setSelectionRange === 'function') {
                textarea.setSelectionRange(0, 5);
            }

            boldBtn.click();

            expect(textarea.value).toBe('**текст**');
            editor.destroy();
        });

        it('добавляет маркер списка при нажатии кнопки Маркированный список', () => {
            const editor = createMarkdownEditor(container, { initialValue: 'Первый пункт' });
            const textarea = editor.element.querySelector('.markdown-editor-textarea');
            const ulBtn = editor.element.querySelector('button[data-action="ul"]');

            textarea.selectionStart = 0;
            textarea.selectionEnd = 0;
            if (typeof textarea.setSelectionRange === 'function') {
                textarea.setSelectionRange(0, 0);
            }

            ulBtn.click();

            expect(textarea.value).toBe('- Первый пункт');
            editor.destroy();
        });
    });

    describe('Горячие клавиши', () => {
        it('применяет жирный шрифт и отменяет стандартное действие при нажатии Ctrl+B', () => {
            const editor = createMarkdownEditor(container, { initialValue: 'фрагмент' });
            const textarea = editor.element.querySelector('.markdown-editor-textarea');

            textarea.selectionStart = 0;
            textarea.selectionEnd = 8;
            if (typeof textarea.setSelectionRange === 'function') {
                textarea.setSelectionRange(0, 8);
            }

            const keyEvent = new KeyboardEvent('keydown', {
                key: 'b',
                ctrlKey: true,
                cancelable: true,
                bubbles: true,
            });

            textarea.dispatchEvent(keyEvent);

            expect(keyEvent.defaultPrevented).toBe(true);
            expect(textarea.value).toBe('**фрагмент**');

            editor.destroy();
        });

        it('применяет курсив при нажатии Ctrl+I и ссылку при нажатии Ctrl+K', () => {
            const editor = createMarkdownEditor(container, { initialValue: 'слово' });
            const textarea = editor.element.querySelector('.markdown-editor-textarea');

            textarea.selectionStart = 0;
            textarea.selectionEnd = 5;
            if (typeof textarea.setSelectionRange === 'function') {
                textarea.setSelectionRange(0, 5);
            }

            const italicEvent = new KeyboardEvent('keydown', {
                key: 'i',
                ctrlKey: true,
                cancelable: true,
                bubbles: true,
            });
            textarea.dispatchEvent(italicEvent);

            expect(italicEvent.defaultPrevented).toBe(true);
            expect(textarea.value).toBe('*слово*');

            textarea.selectionStart = 0;
            textarea.selectionEnd = textarea.value.length;
            if (typeof textarea.setSelectionRange === 'function') {
                textarea.setSelectionRange(0, textarea.value.length);
            }

            const linkEvent = new KeyboardEvent('keydown', {
                key: 'k',
                ctrlKey: true,
                cancelable: true,
                bubbles: true,
            });
            textarea.dispatchEvent(linkEvent);

            expect(linkEvent.defaultPrevented).toBe(true);
            expect(textarea.value).toBe('[*слово*](https://example.com)');

            editor.destroy();
        });
    });

    describe('Переключение вкладок и предпросмотр', () => {
        it('переключает видимость панелей, обновляет ARIA-атрибуты и рендерит DOM-узлы', () => {
            const editor = createMarkdownEditor(container, {
                initialValue: '### Заголовок\n\n**Важный** текст',
            });
            const tabs = editor.element.querySelectorAll('[role="tab"]');
            const editTab = tabs[0];
            const previewTab = tabs[1];

            const editPanelId = editTab.getAttribute('aria-controls');
            const previewPanelId = previewTab.getAttribute('aria-controls');
            const editPanel = editor.element.querySelector(`#${editPanelId}`);
            const previewPanel = editor.element.querySelector(`#${previewPanelId}`);
            const previewContainer = editor.element.querySelector('.markdown-editor-preview');

            previewTab.click();

            expect(previewTab.getAttribute('aria-selected')).toBe('true');
            expect(editTab.getAttribute('aria-selected')).toBe('false');
            expect(previewPanel.style.display).toBe('block');
            expect(editPanel.style.display).toBe('none');

            const h3 = previewContainer.querySelector('h3');
            const strong = previewContainer.querySelector('strong');
            expect(h3).not.toBeNull();
            expect(h3.textContent).toBe('Заголовок');
            expect(strong).not.toBeNull();
            expect(strong.textContent).toBe('Важный');

            editTab.click();

            expect(editTab.getAttribute('aria-selected')).toBe('true');
            expect(previewTab.getAttribute('aria-selected')).toBe('false');
            expect(editPanel.style.display).toBe('block');
            expect(previewPanel.style.display).toBe('none');

            editor.destroy();
        });

        it('откладывает рендеринг предпросмотра на время дебаунса при пользовательском вводе', () => {
            vi.useFakeTimers();

            const editor = createMarkdownEditor(container, {
                initialValue: '',
                debounceMs: 150,
            });
            const textarea = editor.element.querySelector('.markdown-editor-textarea');
            const previewContainer = editor.element.querySelector('.markdown-editor-preview');

            textarea.value = '**отложенный текст**';
            textarea.dispatchEvent(new Event('input'));

            expect(previewContainer.querySelector('strong')).toBeNull();

            vi.advanceTimersByTime(150);

            expect(previewContainer.querySelector('strong')).not.toBeNull();
            expect(previewContainer.querySelector('strong').textContent).toBe(
                'отложенный текст'
            );

            editor.destroy();
            vi.useRealTimers();
        });

        it('при исключении рендера отображает исходный текст и блок markdown-preview-fallback без ошибок в window при клике на вкладку', () => {
            vi.mocked(renderMarkdown)
                .mockImplementationOnce(() => {
                    throw new Error('Сбой синтаксического анализатора Markdown');
                })
                .mockImplementationOnce(() => {
                    throw new Error('Сбой синтаксического анализатора Markdown');
                });

            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const windowErrors = [];
            const errorHandler = (event) => {
                windowErrors.push(event.error || event.message);
            };
            window.addEventListener('error', errorHandler);

            const initialText = '# Заголовок\n\nТекст описания';
            const editor = createMarkdownEditor(container, {
                initialValue: initialText,
            });

            try {
                const tabs = editor.element.querySelectorAll('[role="tab"]');
                const previewTab = tabs[1];
                previewTab.click();

                expect(windowErrors).toHaveLength(0);

                const previewContainer = editor.element.querySelector('.markdown-editor-preview');
                expect(previewContainer).not.toBeNull();

                const fallbackNotice = previewContainer.querySelector('.markdown-preview-fallback');
                expect(fallbackNotice).not.toBeNull();
                expect(fallbackNotice.textContent).toBe(
                    'Не удалось отобразить разметку, показан исходный текст'
                );

                const rawElement = previewContainer.querySelector('.markdown-preview-raw');
                expect(rawElement).not.toBeNull();
                expect(rawElement.textContent).toBe(initialText);

                expect(warnSpy).toHaveBeenCalled();
                const [firstArg, secondArg] = warnSpy.mock.calls[0];
                expect(firstArg).toContain('Markdown preview rendering failed:');
                expect(secondArg).toBe('Error');

                warnSpy.mock.calls.forEach((callArgs) => {
                    callArgs.forEach((arg) => {
                        expect(String(arg)).not.toContain(initialText);
                    });
                });
            } finally {
                window.removeEventListener('error', errorHandler);
                warnSpy.mockRestore();
                editor.destroy();
            }
        });

        it('при исключении рендера в асинхронном таймере debounce отображает fallback и не генерирует необработанных исключений в window', async () => {
            vi.useFakeTimers();

            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const windowErrors = [];
            const errorHandler = (event) => {
                windowErrors.push(event.error || event.message);
            };
            window.addEventListener('error', errorHandler);

            const editor = createMarkdownEditor(container, {
                initialValue: '',
                debounceMs: 150,
            });

            try {
                vi.mocked(renderMarkdown).mockImplementation(() => {
                    throw new RangeError('Stack overflow in parser');
                });

                const tabs = editor.element.querySelectorAll('[role="tab"]');
                const previewTab = tabs[1];
                previewTab.click();

                const textarea = editor.element.querySelector('.markdown-editor-textarea');
                const previewContainer = editor.element.querySelector('.markdown-editor-preview');

                const newText = 'Введенный текст со сбоем парсера';
                textarea.value = newText;
                textarea.dispatchEvent(new Event('input'));

                vi.advanceTimersByTime(150);

                expect(windowErrors).toHaveLength(0);

                const fallbackNotice = previewContainer.querySelector('.markdown-preview-fallback');
                expect(fallbackNotice).not.toBeNull();
                expect(fallbackNotice.textContent).toBe(
                    'Не удалось отобразить разметку, показан исходный текст'
                );

                const rawElement = previewContainer.querySelector('.markdown-preview-raw');
                expect(rawElement).not.toBeNull();
                expect(rawElement.textContent).toBe(newText);

                expect(warnSpy).toHaveBeenCalled();
                const lastCall = warnSpy.mock.calls[warnSpy.mock.calls.length - 1];
                expect(lastCall[0]).toContain('Markdown preview rendering failed:');
                expect(lastCall[1]).toBe('RangeError');
            } finally {
                window.removeEventListener('error', errorHandler);
                warnSpy.mockRestore();
                editor.destroy();
                vi.useRealTimers();
                const actual = await vi.importActual('../../frontend/js/markdown/renderer.js');
                vi.mocked(renderMarkdown).mockImplementation((...args) =>
                    actual.renderMarkdown(...args)
                );
            }
        });
    });

    describe('Счетчик символов и предупреждения', () => {
        it('отображает текущее количество символов и применяет классы предупреждений', () => {
            const editor = createMarkdownEditor(container, { maxLength: 20000 });
            const counter = editor.element.querySelector('.markdown-editor-counter');

            editor.setValue('1234567890');
            expect(counter.textContent).toBe('10 / 20000');
            expect(counter.classList.contains('counter-warning')).toBe(false);
            expect(counter.classList.contains('counter-danger')).toBe(false);

            editor.setValue('a'.repeat(18001));
            expect(counter.classList.contains('counter-warning')).toBe(true);
            expect(counter.classList.contains('counter-danger')).toBe(false);

            editor.setValue('a'.repeat(20001));
            expect(counter.classList.contains('counter-danger')).toBe(true);

            editor.destroy();
        });
    });

    describe('Программные методы и утилизация', () => {
        it('корректно работает с методами getValue, setValue и focus', () => {
            const editor = createMarkdownEditor(container, { initialValue: 'Начало' });
            expect(editor.getValue()).toBe('Начало');

            editor.setValue('Обновленный текст');
            expect(editor.getValue()).toBe('Обновленный текст');

            const textarea = editor.element.querySelector('.markdown-editor-textarea');
            const focusSpy = vi.spyOn(textarea, 'focus');
            editor.focus();
            expect(focusSpy).toHaveBeenCalled();

            editor.destroy();
        });

        it('удаляет корневой элемент из контейнера и снимает слушатели при destroy', () => {
            const editor = createMarkdownEditor(container);
            expect(container.contains(editor.element)).toBe(true);

            editor.destroy();
            expect(container.contains(editor.element)).toBe(false);
        });
    });
});
