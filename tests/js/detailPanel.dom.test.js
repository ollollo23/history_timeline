// @vitest-environment happy-dom

/**
 * Модульные тесты компонента боковой панели деталей (detailPanel.js).
 * Выполняются в виртуальной среде happy-dom с использованием фреймворка Vitest.
 * Проверяют структуру DOM, безопасный рендеринг Markdown, плейсхолдер при пустом описании,
 * валидацию и отображение первоисточника через getSafeLinkAttributes,
 * отображение стран события (event.country_codes),
 * монтирование и строгую утилизацию медиа-плееров, список потомков и снятие обработчиков.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createDetailPanel } from '../../frontend/js/components/detailPanel.js';
import { renderMarkdown } from '../../frontend/js/markdown/renderer.js';

vi.mock('../../frontend/js/markdown/renderer.js', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        renderMarkdown: vi.fn((...args) => actual.renderMarkdown(...args)),
    };
});

describe('Компонент панели деталей (detailPanel.js)', () => {
    let container;

    beforeEach(() => {
        vi.clearAllMocks();
        container = document.createElement('div');
        document.body.appendChild(container);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        if (container && container.parentNode) {
            container.parentNode.removeChild(container);
        }
    });

    describe('Монтирование и базовая структура', () => {
        it('создает скрытую панель со всеми обязательными структурными элементами', () => {
            const panel = createDetailPanel(container);
            const el = panel.element;

            expect(el.classList.contains('timeline-detail-panel')).toBe(true);
            expect(el.classList.contains('hidden')).toBe(true);
            expect(el.style.display).toBe('none');

            expect(el.querySelector('.timeline-detail-header')).not.toBeNull();
            expect(el.querySelector('.timeline-detail-title')).not.toBeNull();
            expect(el.querySelector('.timeline-detail-close-btn')).not.toBeNull();
            expect(el.querySelector('.timeline-detail-content')).not.toBeNull();
            expect(el.querySelector('.timeline-detail-dates')).not.toBeNull();
            expect(el.querySelector('.timeline-detail-meta')).not.toBeNull();
            expect(el.querySelector('.timeline-detail-description')).not.toBeNull();
            expect(el.querySelector('.timeline-detail-media')).not.toBeNull();
            expect(el.querySelector('.timeline-detail-children')).not.toBeNull();

            panel.destroy();
        });
    });

    describe('Безопасный рендеринг Markdown', () => {
        it('рендерит форматированное описание и нейтрализует сырые HTML-теги', () => {
            const panel = createDetailPanel(container);
            const eventData = {
                id: 1,
                title: 'Бородинское сражение',
                start_date: -4964688000,
                end_date: null,
                category: 'politics',
                rank: 'day',
                description: 'Был **Важный текст** и [ссылка](https://example.com)\n\n<script>alert(1)</script>',
            };

            panel.render(eventData);

            const descEl = panel.element.querySelector('.timeline-detail-description');
            expect(descEl).not.toBeNull();

            const strongEl = descEl.querySelector('strong');
            expect(strongEl).not.toBeNull();
            expect(strongEl.textContent).toBe('Важный текст');

            const linkEl = descEl.querySelector('a');
            expect(linkEl).not.toBeNull();
            expect(linkEl.getAttribute('href')).toBe('https://example.com/');
            expect(linkEl.getAttribute('target')).toBe('_blank');
            expect(linkEl.getAttribute('rel')).toBe('noopener noreferrer nofollow ugc');

            expect(descEl.querySelector('script')).toBeNull();
            expect(descEl.textContent).toContain('<script>alert(1)</script>');

            panel.destroy();
        });

        it('изолирует исключение RangeError при рендеринге Markdown, отображает простой текст и отрисовывает медиа и дочерние события', () => {
            const panel = createDetailPanel(container);
            const rawDescription = 'Патологический текст описания события, вызвавший переполнение стека';

            vi.mocked(renderMarkdown).mockImplementationOnce(() => {
                throw new RangeError('Maximum call stack size exceeded');
            });

            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

            try {
                const eventData = {
                    id: 99,
                    title: 'Событие с ошибкой Markdown',
                    start_date: 1000,
                    category: 'culture',
                    description: rawDescription,
                    media_payload: [
                        {
                            media_type: 'video',
                            url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
                            provider: 'youtube',
                            embed_url: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
                        },
                    ],
                };
                const children = [
                    {
                        id: 100,
                        title: 'Дочернее событие',
                        start_date: 1200,
                        category: 'culture',
                    },
                ];

                panel.render(eventData, children, null, 1);

                const plainDesc = panel.element.querySelector('.timeline-detail-description-plain');
                expect(plainDesc).not.toBeNull();
                expect(plainDesc.textContent).toBe(rawDescription);

                const emptyNotice = panel.element.querySelector('.timeline-detail-description-empty');
                expect(emptyNotice).toBeNull();

                const mediaCard = panel.element.querySelector('.timeline-media-card');
                expect(mediaCard).not.toBeNull();

                const childItem = panel.element.querySelector('.timeline-detail-child-item');
                expect(childItem).not.toBeNull();

                expect(warnSpy).toHaveBeenCalled();
                const [firstArg, secondArg] = warnSpy.mock.calls[0];
                expect(firstArg).toContain('Markdown rendering failed:');
                expect(secondArg).toBe('RangeError');

                warnSpy.mock.calls.forEach((callArgs) => {
                    callArgs.forEach((arg) => {
                        expect(String(arg)).not.toContain(rawDescription);
                    });
                });
            } finally {
                warnSpy.mockRestore();
                panel.destroy();
            }
        });
    });

    describe('Обработка пустого описания (fallback)', () => {
        it('выводит абзац с текстом Описание отсутствует. для null, пустой строки и пробелов', () => {
            const panel = createDetailPanel(container);
            const emptyVariants = [null, '', '   ', undefined];

            emptyVariants.forEach((descValue) => {
                panel.render({
                    id: 2,
                    title: 'Событие без описания',
                    start_date: 0,
                    category: 'culture',
                    description: descValue,
                });

                const descEl = panel.element.querySelector('.timeline-detail-description');
                expect(descEl).not.toBeNull();
                const emptyNotice = descEl.querySelector('.timeline-detail-description-empty');
                expect(emptyNotice).not.toBeNull();
                expect(emptyNotice.textContent).toBe('Описание отсутствует.');
            });

            panel.destroy();
        });
    });

    describe('Отображение первоисточника события (event.source)', () => {
        it('формирует безопасную ссылку с атрибутами noopener для валидного веб-адреса', () => {
            const panel = createDetailPanel(container);

            panel.render({
                id: 1,
                title: 'Тест',
                start_date: 0,
                category: 'science',
                source: 'https://example.com/archive/doc',
            });

            const sourceEl = panel.element.querySelector('.timeline-detail-source');
            expect(sourceEl.style.display).toBe('block');

            const link = sourceEl.querySelector('a.timeline-detail-source-link');
            expect(link).not.toBeNull();
            expect(link.getAttribute('href')).toBe('https://example.com/archive/doc');
            expect(link.getAttribute('target')).toBe('_blank');
            expect(link.getAttribute('rel')).toBe('noopener noreferrer nofollow ugc');
            expect(link.textContent).toBe('https://example.com/archive/doc');

            panel.destroy();
        });

        it('отображает обычный библиографический текст как текстовый узел без тега ссылки', () => {
            const panel = createDetailPanel(container);

            panel.render({
                id: 2,
                title: 'Тест',
                start_date: 0,
                category: 'culture',
                source: 'Полное собрание сочинений, т. 14, с. 120',
            });

            const sourceEl = panel.element.querySelector('.timeline-detail-source');
            expect(sourceEl.style.display).toBe('block');
            expect(sourceEl.querySelector('a')).toBeNull();
            expect(sourceEl.textContent).toContain('Полное собрание сочинений, т. 14, с. 120');

            panel.destroy();
        });

        it('нейтрализует потенциально опасный протокол и выводит его как текст без тега ссылки', () => {
            const panel = createDetailPanel(container);

            panel.render({
                id: 3,
                title: 'Тест',
                start_date: 0,
                category: 'politics',
                source: 'javascript:alert(1)',
            });

            const sourceEl = panel.element.querySelector('.timeline-detail-source');
            expect(sourceEl.style.display).toBe('block');
            expect(sourceEl.querySelector('a')).toBeNull();
            expect(sourceEl.textContent).toContain('javascript:alert(1)');

            panel.destroy();
        });
    });

    describe('Отображение стран события (event.country_codes)', () => {
        it('отображает одну страну с префиксом «Страна: »', () => {
            const panel = createDetailPanel(container);

            panel.render({
                id: 301,
                title: 'Событие в России',
                start_date: 0,
                category: 'politics',
                country_codes: ['RU'],
            });

            const countriesEl = panel.element.querySelector('.timeline-detail-countries');
            expect(countriesEl).not.toBeNull();
            expect(countriesEl.style.display).toBe('block');
            expect(countriesEl.textContent).toBe('Страна: Россия');

            panel.destroy();
        });

        it('отображает список нескольких стран с префиксом «Страны: » и расшифровкой кода XA', () => {
            const panel = createDetailPanel(container);

            panel.render({
                id: 302,
                title: 'Международное событие',
                start_date: 0,
                category: 'culture',
                country_codes: ['RU', 'XA'],
            });

            const countriesEl = panel.element.querySelector('.timeline-detail-countries');
            expect(countriesEl).not.toBeNull();
            expect(countriesEl.style.display).toBe('block');
            expect(countriesEl.textContent.startsWith('Страны: ')).toBe(true);
            expect(countriesEl.textContent).toContain('Россия');
            expect(countriesEl.textContent).toContain('Древний мир');

            panel.destroy();
        });

        it('защищает от XSS при передаче неизвестного или вредоносного кода страны', () => {
            const panel = createDetailPanel(container);

            panel.render({
                id: 303,
                title: 'Тест XSS в странах',
                start_date: 0,
                category: 'science',
                country_codes: ['<img src=x onerror=alert(1)>'],
            });

            const countriesEl = panel.element.querySelector('.timeline-detail-countries');
            expect(countriesEl).not.toBeNull();
            expect(countriesEl.querySelector('img')).toBeNull();
            expect(countriesEl.querySelector('script')).toBeNull();
            expect(countriesEl.children.length).toBe(0);
            expect(panel.element.querySelectorAll('img, script').length).toBe(0);

            panel.destroy();
        });

        it('очищает и скрывает блок стран при hide() и при переключении на событие без country_codes', () => {
            const panel = createDetailPanel(container);

            panel.render({
                id: 304,
                title: 'Событие в России',
                start_date: 0,
                category: 'politics',
                country_codes: ['RU'],
            });

            const countriesEl = panel.element.querySelector('.timeline-detail-countries');
            expect(countriesEl).not.toBeNull();
            expect(countriesEl.style.display).toBe('block');
            expect(countriesEl.textContent).toBe('Страна: Россия');

            panel.hide();
            expect(countriesEl.textContent).toBe('');
            expect(countriesEl.style.display).toBe('none');

            panel.render({
                id: 305,
                title: 'Событие в нескольких странах',
                start_date: 100,
                category: 'politics',
                country_codes: ['RU', 'DE'],
            });
            expect(countriesEl.style.display).toBe('block');

            // Проверка очистки при пустом массиве country_codes
            panel.render({
                id: 306,
                title: 'Событие с пустым списком стран',
                start_date: 200,
                category: 'economy',
                country_codes: [],
            });
            expect(countriesEl.textContent).toBe('');
            expect(countriesEl.style.display).toBe('none');

            // Проверка очистки при отсутствующем поле country_codes
            panel.render({
                id: 307,
                title: 'Событие без поля стран',
                start_date: 300,
                category: 'science',
            });
            expect(countriesEl.textContent).toBe('');
            expect(countriesEl.style.display).toBe('none');

            panel.destroy();
        });
    });

    describe('Секция медиа-материалов', () => {
        it('отображает блок материалов при наличии media_payload и скрывает при его отсутствии', () => {
            const panel = createDetailPanel(container);

            const eventWithMedia = {
                id: 10,
                title: 'Событие с медиа',
                start_date: 1000,
                category: 'science',
                media_payload: [
                    {
                        media_type: 'video',
                        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
                        provider: 'youtube',
                        embed_url: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
                        title: 'Архивная кинохроника',
                    },
                    {
                        media_type: 'audio',
                        url: 'https://example.com/audio/lecture.mp3',
                        provider: 'direct',
                        title: 'Аудиозапись доклада',
                    },
                ],
            };

            panel.render(eventWithMedia);

            const mediaSection = panel.element.querySelector('.timeline-detail-media');
            expect(mediaSection).not.toBeNull();
            expect(mediaSection.style.display).toBe('block');

            const mediaCards = panel.element.querySelectorAll('.timeline-media-card');
            expect(mediaCards.length).toBe(2);

            panel.render({
                id: 11,
                title: 'Событие без медиа',
                start_date: 2000,
                category: 'economy',
                media_payload: [],
            });

            expect(mediaSection.style.display).toBe('none');
            expect(panel.element.querySelectorAll('.timeline-media-card').length).toBe(0);

            panel.destroy();
        });
    });

    describe('Сброс состояния и защита от утечек плееров', () => {
        it('гарантированно очищает активные фреймы при переключении события и при hide', () => {
            const consoleSpies = [
                vi.spyOn(console, 'error').mockImplementation(() => {}),
                vi.spyOn(console, 'warn').mockImplementation(() => {}),
            ];
            if (typeof window !== 'undefined' && window.console) {
                if (window.console.error !== console.error) {
                    consoleSpies.push(vi.spyOn(window.console, 'error').mockImplementation(() => {}));
                }
                if (window.console.warn !== console.warn) {
                    consoleSpies.push(vi.spyOn(window.console, 'warn').mockImplementation(() => {}));
                }
            }

            const panel = createDetailPanel(container);

            try {
                const eventWithVideo = {
                    id: 20,
                    title: 'Событие с плеером',
                    start_date: 1000,
                    category: 'culture',
                    media_payload: [
                        {
                            media_type: 'video',
                            url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
                            provider: 'youtube',
                            embed_url: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
                        },
                    ],
                };

                panel.render(eventWithVideo);

                const playBtn = panel.element.querySelector('.timeline-media-play-btn');
                expect(playBtn).not.toBeNull();
                playBtn.click();

                const iframe = panel.element.querySelector('iframe');
                expect(iframe).not.toBeNull();
                const removeAttrSpy = vi.spyOn(iframe, 'removeAttribute');
                const setAttrSpy = vi.spyOn(iframe, 'setAttribute');

                panel.render({
                    id: 21,
                    title: 'Следующее событие без медиа',
                    start_date: 2000,
                    category: 'science',
                });

                const isCleaned1 =
                    removeAttrSpy.mock.calls.some(([attr]) => attr === 'src') ||
                    setAttrSpy.mock.calls.some(([attr, val]) => attr === 'src' && val === 'about:blank');
                expect(isCleaned1).toBe(true);
                expect(panel.element.querySelector('iframe')).toBeNull();

                panel.render(eventWithVideo);
                const playBtn2 = panel.element.querySelector('.timeline-media-play-btn');
                playBtn2.click();

                const iframe2 = panel.element.querySelector('iframe');
                expect(iframe2).not.toBeNull();
                const removeAttrSpy2 = vi.spyOn(iframe2, 'removeAttribute');
                const setAttrSpy2 = vi.spyOn(iframe2, 'setAttribute');

                panel.hide();

                const isCleaned2 =
                    removeAttrSpy2.mock.calls.some(([attr]) => attr === 'src') ||
                    setAttrSpy2.mock.calls.some(([attr, val]) => attr === 'src' && val === 'about:blank');
                expect(isCleaned2).toBe(true);
                expect(panel.element.querySelector('iframe')).toBeNull();
                expect(panel.element.style.display).toBe('none');
            } finally {
                consoleSpies.forEach((spy) => spy.mockRestore());
                panel.destroy();
            }
        });
    });

    describe('Список дочерних событий и навигация', () => {
        it('отображает список потомков и вызывает onSelectChild при клике', () => {
            const onSelectChildMock = vi.fn();
            const panel = createDetailPanel(container, {
                onSelectChild: onSelectChildMock,
            });

            const parentEvent = {
                id: 100,
                title: 'Российская империя',
                start_date: -7889184000,
                end_date: -16725225600,
                category: 'politics',
            };

            const children = [
                {
                    id: 101,
                    title: 'Северная война',
                    start_date: -8520336000,
                    end_date: -7889184000,
                    category: 'politics',
                    calendar_system: 'gregorian_proleptic',
                },
                {
                    id: 102,
                    title: 'Основание Санкт-Петербурга',
                    start_date: -8413987200,
                    end_date: null,
                    category: 'culture',
                    calendar_system: 'gregorian_proleptic',
                },
            ];

            panel.render(parentEvent, children, null, 2);

            const childrenSection = panel.element.querySelector('.timeline-detail-children');
            expect(childrenSection.style.display).toBe('block');

            const childItems = panel.element.querySelectorAll('.timeline-detail-child-item');
            expect(childItems.length).toBe(2);

            const firstTitle = childItems[0].querySelector('.timeline-detail-child-title');
            expect(firstTitle.textContent).toBe('Северная война');

            const firstBtn = childItems[0].querySelector('.timeline-detail-child-btn');
            firstBtn.click();

            expect(onSelectChildMock).toHaveBeenCalledWith(children[0]);

            panel.destroy();
        });
    });

    describe('Утилизация destroy', () => {
        it('очищает ресурсы, удаляет узел из DOM и снимает слушатель клавиши Escape', () => {
            const onRequestCloseMock = vi.fn();
            const panel = createDetailPanel(container, {
                onRequestClose: onRequestCloseMock,
            });

            const eventData = {
                id: 200,
                title: 'Событие для утилизации',
                start_date: 0,
                category: 'science',
                media_payload: [
                    {
                        media_type: 'video',
                        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
                        provider: 'youtube',
                        embed_url: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
                    },
                ],
            };

            panel.render(eventData);
            expect(container.contains(panel.element)).toBe(true);

            panel.destroy();

            expect(container.contains(panel.element)).toBe(false);

            const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape' });
            document.dispatchEvent(escapeEvent);

            expect(onRequestCloseMock).not.toHaveBeenCalled();
        });
    });
});
