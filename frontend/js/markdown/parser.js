/**
 * Модуль синтаксического анализатора подмножества языка Markdown.
 * Преобразует исходный текст в абстрактное синтаксическое дерево (AST)
 * без использования сторонних библиотек и браузерного окружения DOM.
 *
 * Архитектурные принципы:
 * 1. Изоляция от DOM: модуль не использует document, window, DOMParser и innerHTML.
 * 2. Защита от ReDoS: двухпроходный строчный разбор со стеком разделителей и снятие решеток работают за O(N).
 * 3. Ограничение рекурсии: глубина блочных структур ограничена MAX_NESTING_DEPTH, строчных — MAX_INLINE_DEPTH.
 * 4. Безопасность разметки: сырой HTML сохраняется как плоские текстовые узлы.
 * 5. Соответствие CommonMark 0.31.2: правила флангинга, запрет внутрисловных подчеркиваний и вложенных ссылок.
 */

/**
 * Предельная глубина рекурсивной вложенности для списков и цитат.
 * При превышении лимита вложенные структуры сворачиваются в линейные блоки.
 * @type {number}
 */
export const MAX_NESTING_DEPTH = 4;

/**
 * Предельная глубина вложенности строчного форматирования (strong, emphasis, strikethrough).
 * Вложенность глубже этого уровня разворачивается в плоский текст.
 * @type {number}
 */
export const MAX_INLINE_DEPTH = 6;

/**
 * Проверяет, является ли символ пробельным с поддержкой категорий Unicode.
 *
 * @param {string} ch Проверяемый одиночный символ.
 * @returns {boolean} True, если символ пробельный.
 */
function isWhitespace(ch) {
    return ch ? /\s/u.test(ch) : false;
}

/**
 * Проверяет, является ли символ знаком пунктуации или спецсимволом (ASCII и Unicode P/S).
 *
 * @param {string} ch Проверяемый одиночный символ.
 * @returns {boolean} True, если символ относится к пунктуации или символам.
 */
function isPunctuation(ch) {
    if (!ch) {
        return false;
    }
    const code = ch.charCodeAt(0);
    if (
        (code >= 33 && code <= 47) ||
        (code >= 58 && code <= 64) ||
        (code >= 91 && code <= 96) ||
        (code >= 123 && code <= 126)
    ) {
        return true;
    }
    if (code < 128) {
        return false;
    }
    return /^[\p{P}\p{S}]$/u.test(ch);
}

/**
 * Вычисляет флаги открытия и закрытия серии разделителей по правилам флангинга CommonMark 0.31.2.
 *
 * @param {string} char Символ разделителя.
 * @param {number} runLength Длина непрерывной серии символов.
 * @param {string} charBefore Символ непосредственно перед серией (или пустая строка).
 * @param {string} charAfter Символ непосредственно после серии (или пустая строка).
 * @returns {{ canOpen: boolean, canClose: boolean }} Флаги возможности открытия и закрытия.
 */
function computeDelimiterFlags(char, runLength, charBefore, charAfter) {
    if (char === '~' && runLength < 2) {
        return { canOpen: false, canClose: false };
    }

    const beforeIsWhitespace = !charBefore || isWhitespace(charBefore);
    const afterIsWhitespace = !charAfter || isWhitespace(charAfter);
    const beforeIsPunctuation = Boolean(charBefore && isPunctuation(charBefore));
    const afterIsPunctuation = Boolean(charAfter && isPunctuation(charAfter));

    const leftFlanking =
        !afterIsWhitespace &&
        (!afterIsPunctuation || beforeIsWhitespace || beforeIsPunctuation);
    const rightFlanking =
        !beforeIsWhitespace &&
        (!beforeIsPunctuation || afterIsWhitespace || afterIsPunctuation);

    if (char === '_') {
        return {
            canOpen: leftFlanking && (!rightFlanking || beforeIsPunctuation),
            canClose: rightFlanking && (!leftFlanking || afterIsPunctuation),
        };
    }

    return {
        canOpen: leftFlanking,
        canClose: rightFlanking,
    };
}

/**
 * Объединяет соседние текстовые узлы в один непрерывный узел.
 *
 * @param {Array<Object>} nodes Массив строчных узлов AST.
 * @returns {Array<Object>} Оптимизированный массив узлов.
 */
function mergeAdjacentTextNodes(nodes) {
    const merged = [];
    for (let i = 0; i < nodes.length; i++) {
        const current = nodes[i];
        if (!current) {
            continue;
        }
        if (current.type === 'text') {
            if (current.text.length === 0) {
                continue;
            }
            if (merged.length > 0 && merged[merged.length - 1].type === 'text') {
                merged[merged.length - 1].text += current.text;
            } else {
                merged.push({ type: 'text', text: current.text });
            }
        } else {
            merged.push(current);
        }
    }
    return merged;
}

/**
 * Итеративно разворачивает поддерево строчных узлов в плоскую строку без использования рекурсии.
 *
 * @param {Array<Object>} nodes Массив дочерних узлов для извлечения текста.
 * @returns {string} Конкатенированный плоский текст.
 */
function flattenNodesToText(nodes) {
    let out = '';
    const stack = [];
    for (let i = nodes.length - 1; i >= 0; i--) {
        stack.push(nodes[i]);
    }
    while (stack.length > 0) {
        const item = stack.pop();
        if (!item) {
            continue;
        }
        if (typeof item.text === 'string') {
            out += item.text;
        } else if (Array.isArray(item.children)) {
            for (let i = item.children.length - 1; i >= 0; i--) {
                stack.push(item.children[i]);
            }
        }
    }
    return out;
}

/**
 * Ограничивает глубину вложенности строчных элементов форматирования константой MAX_INLINE_DEPTH.
 * Узлы strong, emphasis и strikethrough на глубине >= MAX_INLINE_DEPTH разворачиваются в текст.
 *
 * @param {Array<Object>} nodes Массив узлов AST.
 * @param {number} [currentDepth=0] Текущая глубина вложенности.
 * @returns {Array<Object>} Нормализованный массив узлов с соблюдением лимита глубины.
 */
function applyInlineDepthLimit(nodes, currentDepth = 0) {
    const processed = [];

    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (
            node.type === 'strong' ||
            node.type === 'emphasis' ||
            node.type === 'strikethrough'
        ) {
            if (currentDepth >= MAX_INLINE_DEPTH) {
                processed.push({
                    type: 'text',
                    text: flattenNodesToText(node.children || []),
                });
            } else {
                processed.push({
                    type: node.type,
                    children: applyInlineDepthLimit(
                        node.children || [],
                        currentDepth + 1
                    ),
                });
            }
        } else if (node.type === 'link') {
            processed.push({
                type: 'link',
                href: node.href,
                title: node.title,
                children: applyInlineDepthLimit(
                    node.children || [],
                    currentDepth
                ),
            });
        } else {
            processed.push(node);
        }
    }

    return mergeAdjacentTextNodes(processed);
}

/**
 * Выполняет линейное O(N) удаление опциональных закрывающих решеток в ATX-заголовках
 * в соответствии со спецификацией CommonMark.
 * Закрывающие решетки удаляются только в том случае, если они отделены от текста пробелом или табуляцией,
 * либо если строка состоит исключительно из решеток и пробельных символов.
 *
 * @param {string} rawContent Содержимое заголовка после открывающих решеток.
 * @returns {string} Очищенная строка содержимого заголовка.
 */
export function stripHeadingClosingHashes(rawContent) {
    if (!rawContent || typeof rawContent !== 'string') {
        return '';
    }

    let end = rawContent.length - 1;

    // Пропуск завершающих пробелов и табуляций
    while (end >= 0 && (rawContent[end] === ' ' || rawContent[end] === '\t')) {
        end--;
    }

    const hashEnd = end;

    // Подсчет непрерывных символов # с конца строки
    while (end >= 0 && rawContent[end] === '#') {
        end--;
    }
    const hashCount = hashEnd - end;

    if (hashCount > 0) {
        // Если строка состояла только из решеток и пробелов
        if (end < 0) {
            return '';
        }

        // Если перед закрывающими решетками есть пробельный разделитель
        if (rawContent[end] === ' ' || rawContent[end] === '\t') {
            while (end >= 0 && (rawContent[end] === ' ' || rawContent[end] === '\t')) {
                end--;
            }
            return rawContent.slice(0, end + 1).trimStart();
        }

        // Решетки примыкают к тексту без пробела - сохраняются как часть заголовка
        return rawContent.slice(0, hashEnd + 1).trimStart();
    }

    return rawContent.slice(0, hashEnd + 1).trimStart();
}

/**
 * Первый проход строчного анализатора: линейная токенизация текста за O(N).
 * Выделяет текстовые фрагменты, инлайн-код, ссылки и серии символов-разделителей.
 *
 * @param {string} text Исходная строка для разбора.
 * @param {boolean} allowLinks Флаг разрешения разбора ссылок.
 * @returns {Array<Object>} Линейный массив токенов для второго прохода.
 */
function tokenizeInline(text, allowLinks) {
    const tokens = [];
    let textBuf = '';

    function flushText() {
        if (textBuf.length > 0) {
            tokens.push({ type: 'text', text: textBuf });
            textBuf = '';
        }
    }

    let i = 0;
    const len = text.length;

    // Кэширование позиций закрывающих маркеров для сохранения линейной асимптотики O(N)
    let nextCloseBracket = -1;
    let hasClosingBracket = true;
    let nextCloseTick = -1;
    let hasClosingTick = true;
    let nextCloseParen = -1;
    let hasClosingParen = true;

    while (i < len) {
        // 1. Обработка экранирования через обратный слеш
        if (text[i] === '\\' && i + 1 < len) {
            const nextChar = text[i + 1];
            if (['*', '_', '[', ']', '~', '`', '\\', '!'].includes(nextChar)) {
                textBuf += nextChar;
                i += 2;
                continue;
            }
        }

        // 2. Инлайн-код: одиночные обратные кавычки с кэшированием индекса закрытия
        if (hasClosingTick && text[i] === '`') {
            if (nextCloseTick < i + 1) {
                nextCloseTick = text.indexOf('`', i + 1);
                if (nextCloseTick === -1) {
                    hasClosingTick = false;
                    textBuf += text[i];
                    i++;
                    continue;
                }
            }
            const closeIdx = nextCloseTick;
            flushText();
            const codeContent = text.slice(i + 1, closeIdx);
            tokens.push({ type: 'inline_code', text: codeContent });
            i = closeIdx + 1;
            continue;
        }

        // 3. Ссылки и изображения: [текст](url) и ![alt](url)
        const isImage =
            allowLinks && text[i] === '!' && i + 1 < len && text[i + 1] === '[';
        const isRegularLink = allowLinks && text[i] === '[';

        if ((isImage || isRegularLink) && hasClosingBracket) {
            const openBracket = isImage ? i + 1 : i;

            if (nextCloseBracket < openBracket + 1) {
                nextCloseBracket = text.indexOf(']', openBracket + 1);
                if (nextCloseBracket === -1) {
                    hasClosingBracket = false;
                    textBuf += text[i];
                    i++;
                    continue;
                }
            }

            let bracketDepth = 1;
            let closeBracket = -1;
            for (let j = openBracket + 1; j < len; j++) {
                if (text[j] === '\\') {
                    j++;
                    continue;
                }
                if (text[j] === '[') {
                    bracketDepth++;
                    if (bracketDepth > 5) {
                        closeBracket = -1;
                        break;
                    }
                } else if (text[j] === ']') {
                    bracketDepth--;
                    if (bracketDepth === 0) {
                        closeBracket = j;
                        break;
                    }
                }
            }

            if (
                closeBracket !== -1 &&
                closeBracket + 1 < len &&
                text[closeBracket + 1] === '('
            ) {
                if (hasClosingParen && nextCloseParen < closeBracket + 2) {
                    nextCloseParen = text.indexOf(')', closeBracket + 2);
                    if (nextCloseParen === -1) {
                        hasClosingParen = false;
                    }
                }

                let closeParen = -1;
                if (hasClosingParen) {
                    let parenDepth = 1;
                    for (let k = closeBracket + 2; k < len; k++) {
                        if (text[k] === '\\') {
                            k++;
                            continue;
                        }
                        if (text[k] === '(') {
                            parenDepth++;
                        } else if (text[k] === ')') {
                            parenDepth--;
                            if (parenDepth === 0) {
                                closeParen = k;
                                break;
                            }
                        }
                    }
                }

                if (closeParen !== -1) {
                    const linkText = text.slice(openBracket + 1, closeBracket);
                    const rawTarget = text.slice(closeBracket + 2, closeParen).trim();
                    let href = rawTarget;
                    let title = null;

                    const titleMatch = rawTarget.match(/^(.*?)\s+(["'])(.*)\2$/);
                    if (titleMatch) {
                        href = titleMatch[1].trim();
                        title = titleMatch[3];
                    }

                    flushText();
                    tokens.push({
                        type: 'link',
                        href,
                        title,
                        children: parseInline(linkText, false),
                    });
                    i = closeParen + 1;
                    continue;
                }
            }
        }

        // 4. Серии разделителей форматирования (*, _, ~) с однократным расчетом границ
        const ch = text[i];
        if (ch === '*' || ch === '_' || ch === '~') {
            let runEnd = i + 1;
            while (runEnd < len && text[runEnd] === ch) {
                runEnd++;
            }
            const runLength = runEnd - i;
            const charBefore = i > 0 ? text[i - 1] : '';
            const charAfter = runEnd < len ? text[runEnd] : '';

            const { canOpen, canClose } = computeDelimiterFlags(
                ch,
                runLength,
                charBefore,
                charAfter
            );

            if (canOpen || canClose) {
                flushText();
                tokens.push({
                    type: 'delimiter',
                    char: ch,
                    length: runLength,
                    origLength: runLength,
                    canOpen,
                    canClose,
                });
            } else {
                textBuf += text.slice(i, runEnd);
            }
            i = runEnd;
            continue;
        }

        // 5. Обычные символы текста
        textBuf += ch;
        i++;
    }

    flushText();
    return tokens;
}

/**
 * Второй проход строчного анализатора: сопоставление серий разделителей за линейное время O(N)
 * с использованием двусвязного списка узлов, стека открывающих разделителей и таблицы openersBottom.
 *
 * @param {Array<Object>} tokens Массив токенов после первого прохода.
 * @returns {Array<Object>} Массив узлов AST до применения ограничения глубины.
 */
function processDelimiters(tokens) {
    if (tokens.length === 0) {
        return [];
    }

    // Инициализация двусвязного списка с фиктивными граничными узлами head и tail
    const head = { prev: null, next: null };
    const tail = { prev: head, next: null };
    head.next = tail;

    for (let i = 0; i < tokens.length; i++) {
        const node = {
            ...tokens[i],
            tokenIndex: i,
            prev: tail.prev,
            next: tail,
        };
        tail.prev.next = node;
        tail.prev = node;
    }

    const openerStack = [];
    // Таблица нижних границ поиска для каждой комбинации (символ, остаток длины по модулю 3, флаг canOpen)
    const openersBottom = {
        '*': [null, null, null, null, null, null],
        '_': [null, null, null, null, null, null],
        '~': [null, null, null, null, null, null],
    };

    let current = head.next;
    while (current !== tail) {
        const nextNode = current.next;

        if (current.type !== 'delimiter') {
            current = nextNode;
            continue;
        }

        const delim = current;

        if (delim.canClose) {
            while (delim.length > 0) {
                // Для тильды требуется минимум 2 символа
                if (delim.char === '~' && delim.length < 2) {
                    break;
                }

                const bottomBucket =
                    (delim.length % 3) * 2 + (delim.canOpen ? 1 : 0);
                const bottomNode = openersBottom[delim.char][bottomBucket];

                let foundOpener = null;
                let foundStackIdx = -1;

                for (let s = openerStack.length - 1; s >= 0; s--) {
                    const candidate = openerStack[s];
                    if (
                        bottomNode !== null &&
                        candidate.tokenIndex <= bottomNode.tokenIndex
                    ) {
                        break;
                    }
                    if (candidate.char !== delim.char) {
                        continue;
                    }
                    if (delim.char === '~' && candidate.length < 2) {
                        continue;
                    }

                    // Проверка правила кратности трем по спецификации CommonMark
                    const isOddMatch =
                        (candidate.canClose || delim.canOpen) &&
                        (candidate.origLength + delim.origLength) % 3 === 0 &&
                        (candidate.origLength % 3 !== 0 ||
                            delim.origLength % 3 !== 0);

                    if (!isOddMatch) {
                        foundOpener = candidate;
                        foundStackIdx = s;
                        break;
                    }
                }

                if (!foundOpener) {
                    openersBottom[delim.char][bottomBucket] =
                        openerStack.length > 0
                            ? openerStack[openerStack.length - 1]
                            : null;
                    break;
                }

                // Определение числа поглощаемых символов разделителя
                let use = 1;
                if (delim.char === '~') {
                    use = 2;
                } else if (foundOpener.length === 3 && delim.length === 3) {
                    use = 1;
                } else if (foundOpener.length >= 2 && delim.length >= 2) {
                    use = 2;
                } else {
                    use = 1;
                }

                // Извлечение дочерних узлов между открывающим и закрывающим разделителями
                const innerChildren = [];
                let inner = foundOpener.next;
                while (inner !== delim) {
                    const afterInner = inner.next;
                    if (inner.type === 'delimiter') {
                        innerChildren.push({
                            type: 'text',
                            text: inner.char.repeat(inner.length),
                        });
                    } else {
                        const cleanNode = { ...inner };
                        delete cleanNode.prev;
                        delete cleanNode.next;
                        delete cleanNode.tokenIndex;
                        innerChildren.push(cleanNode);
                    }
                    inner = afterInner;
                }

                let wrapperType = 'emphasis';
                if (delim.char === '~') {
                    wrapperType = 'strikethrough';
                } else if (use === 2) {
                    wrapperType = 'strong';
                }

                const newAstNode = {
                    type: wrapperType,
                    children: mergeAdjacentTextNodes(innerChildren),
                    tokenIndex: delim.tokenIndex,
                    prev: foundOpener,
                    next: delim,
                };

                foundOpener.next = newAstNode;
                delim.prev = newAstNode;

                // Удаление всех промежуточных разделителей из стека выше найденного opener
                openerStack.length = foundStackIdx + 1;

                foundOpener.length -= use;
                delim.length -= use;

                if (foundOpener.length === 0) {
                    foundOpener.prev.next = foundOpener.next;
                    foundOpener.next.prev = foundOpener.prev;
                    openerStack.pop();
                }

                if (delim.length === 0) {
                    delim.prev.next = delim.next;
                    delim.next.prev = delim.prev;
                    break;
                }
            }
        }

        if (delim.length > 0 && delim.canOpen) {
            if (delim.char !== '~' || delim.length >= 2) {
                openerStack.push(delim);
            }
        }

        current = nextNode;
    }

    // Сборка итогового списка узлов и перевод несопоставленных разделителей в текст
    const finalNodes = [];
    let ptr = head.next;
    while (ptr !== tail) {
        if (ptr.type === 'delimiter') {
            if (ptr.length > 0) {
                finalNodes.push({
                    type: 'text',
                    text: ptr.char.repeat(ptr.length),
                });
            }
        } else {
            const clean = { ...ptr };
            delete clean.prev;
            delete clean.next;
            delete clean.tokenIndex;
            finalNodes.push(clean);
        }
        ptr = ptr.next;
    }

    return finalNodes;
}

/**
 * Линейный синтаксический анализ строчных элементов (inline) разметки.
 * Выполняет двухпроходный разбор жирного текста, курсива, зачеркивания, инлайн-кода,
 * ссылок, изображений и экранирования по правилам спецификации CommonMark 0.31.2.
 *
 * @param {string} text Текстовая строка для инлайн-парсинга.
 * @param {boolean} [allowLinks=true] Флаг разрешения разбора ссылок (запрещает вложенные ссылки).
 * @returns {Array<Object>} Массив строчных узлов AST.
 */
export function parseInline(text, allowLinks = true) {
    if (!text || typeof text !== 'string') {
        return [];
    }

    const tokens = tokenizeInline(text, allowLinks);
    const matchedNodes = processDelimiters(tokens);
    return applyInlineDepthLimit(matchedNodes, 0);
}

/**
 * Проверяет, является ли строка началом нового блочного элемента.
 *
 * @param {string} line Проверяемая строка.
 * @returns {boolean} True, если строка открывает новый блочный элемент.
 */
function isBlockStart(line) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
        return true;
    }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
        return true;
    }
    if (/^ {0,3}#{1,6}\s+/.test(line)) {
        return true;
    }
    if (line.trimStart().startsWith('>')) {
        return true;
    }
    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) {
        return true;
    }
    return false;
}

/**
 * Рекурсивный синтаксический анализ блочных структур документа.
 *
 * @param {Array<string>} lines Массив строк текста.
 * @param {number} depth Текущий уровень рекурсивной вложенности.
 * @returns {Array<Object>} Массив блочных узлов AST.
 */
function parseBlocks(lines, depth) {
    const blocks = [];
    let i = 0;

    while (i < lines.length) {
        const line = lines[i];

        // 1. Пропуск пустых строк
        if (line.trim() === '') {
            i++;
            continue;
        }

        // 2. Блоки исходного кода (Fenced Code Blocks)
        if (line.trimStart().startsWith('```')) {
            const afterTicks = line.trimStart().replace(/^```+/, '').trim();
            const language = afterTicks.length > 0 ? afterTicks.split(/\s+/)[0] : null;
            const codeLines = [];
            i++;

            while (i < lines.length) {
                if (lines[i].trimStart().startsWith('```')) {
                    i++;
                    break;
                }
                codeLines.push(lines[i]);
                i++;
            }

            blocks.push({
                type: 'code_block',
                language,
                text: codeLines.join('\n'),
            });
            continue;
        }

        // 3. Горизонтальный разделитель (Thematic Break)
        if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
            blocks.push({ type: 'thematic_break' });
            i++;
            continue;
        }

        // 4. Заголовки (Headings с нормализацией уровней 3-5 и линейным снятием закрывающих решеток)
        const headingMatch = line.match(/^ {0,3}(#{1,6})\s+(.*)$/);
        if (headingMatch) {
            const rawLevel = headingMatch[1].length;
            const content = stripHeadingClosingHashes(headingMatch[2]);

            let level = rawLevel;
            if (level <= 2) {
                level = 3;
            } else if (level >= 6) {
                level = 5;
            }

            blocks.push({
                type: 'heading',
                level,
                children: parseInline(content),
            });
            i++;
            continue;
        }

        // 5. Блоки цитат (Blockquotes)
        if (line.trimStart().startsWith('>')) {
            const quoteLines = [];
            while (i < lines.length) {
                const currentLine = lines[i];
                if (currentLine.trimStart().startsWith('>')) {
                    quoteLines.push(currentLine.trimStart().replace(/^>\s?/, ''));
                    i++;
                } else if (
                    currentLine.trim() !== '' &&
                    quoteLines.length > 0 &&
                    !isBlockStart(currentLine)
                ) {
                    quoteLines.push(currentLine);
                    i++;
                } else {
                    break;
                }
            }

            if (depth >= MAX_NESTING_DEPTH) {
                blocks.push({
                    type: 'paragraph',
                    children: parseInline(quoteLines.join(' ')),
                });
            } else {
                blocks.push({
                    type: 'blockquote',
                    children: parseBlocks(quoteLines, depth + 1),
                });
            }
            continue;
        }

        // 6. Списки (Lists: маркированные и нумерованные)
        const listMatch = line.match(/^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/);
        if (listMatch) {
            if (depth >= MAX_NESTING_DEPTH) {
                const textLines = [];
                while (i < lines.length) {
                    const m = lines[i].match(/^(\s*)(?:[-*+]|\d+\.)\s+(.*)$/);
                    if (m) {
                        textLines.push(m[2]);
                        i++;
                    } else if (lines[i].trim() !== '' && !isBlockStart(lines[i])) {
                        textLines.push(lines[i].trim());
                        i++;
                    } else {
                        break;
                    }
                }
                blocks.push({
                    type: 'paragraph',
                    children: parseInline(textLines.join(' ')),
                });
                continue;
            }

            const baseIndent = listMatch[1].length;
            const isOrdered = Boolean(listMatch[3]);
            const startNum = isOrdered ? parseInt(listMatch[3], 10) : null;
            const items = [];

            while (i < lines.length) {
                if (lines[i].trim() === '') {
                    let nextNonEmpty = i + 1;
                    while (nextNonEmpty < lines.length && lines[nextNonEmpty].trim() === '') {
                        nextNonEmpty++;
                    }
                    if (nextNonEmpty >= lines.length) {
                        i = nextNonEmpty;
                        break;
                    }
                    const nextLine = lines[nextNonEmpty];
                    const nextMatch = nextLine.match(/^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/);
                    if (nextMatch && nextMatch[1].length >= baseIndent) {
                        i = nextNonEmpty;
                    } else if (nextLine.search(/\S/) > baseIndent) {
                        i = nextNonEmpty;
                    } else {
                        break;
                    }
                }

                const currentLine = lines[i];
                const itemMatch = currentLine.match(/^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/);

                if (!itemMatch || itemMatch[1].length < baseIndent) {
                    break;
                }

                if (itemMatch[1].length === baseIndent) {
                    const currentOrdered = Boolean(itemMatch[3]);
                    if (currentOrdered !== isOrdered && items.length > 0) {
                        break;
                    }

                    const itemText = itemMatch[4];
                    const subLines = [];
                    i++;

                    while (i < lines.length) {
                        const peekLine = lines[i];
                        if (peekLine.trim() === '') {
                            let lookahead = i + 1;
                            while (lookahead < lines.length && lines[lookahead].trim() === '') {
                                lookahead++;
                            }
                            if (
                                lookahead < lines.length &&
                                lines[lookahead].search(/\S/) > baseIndent
                            ) {
                                subLines.push(peekLine);
                                i++;
                                continue;
                            } else {
                                break;
                            }
                        }

                        const peekMatch = peekLine.match(/^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/);
                        if (peekMatch && peekMatch[1].length <= baseIndent) {
                            break;
                        }

                        if (peekLine.search(/\S/) > baseIndent) {
                            subLines.push(peekLine);
                            i++;
                        } else {
                            break;
                        }
                    }

                    const itemChildren = [];
                    if (itemText.trim().length > 0) {
                        itemChildren.push(...parseInline(itemText));
                    }

                    if (subLines.length > 0) {
                        const nonEmptySubLines = subLines.filter((l) => l.trim() !== '');
                        if (nonEmptySubLines.length > 0) {
                            const minIndent = Math.min(
                                ...nonEmptySubLines.map((l) => l.search(/\S/))
                            );
                            const dedented = subLines.map((l) =>
                                l.trim() === '' ? '' : l.slice(minIndent)
                            );
                            const subBlocks = parseBlocks(dedented, depth + 1);
                            itemChildren.push(...subBlocks);
                        }
                    }

                    items.push({
                        type: 'list_item',
                        children: itemChildren,
                    });
                } else {
                    break;
                }
            }

            blocks.push({
                type: 'list',
                ordered: isOrdered,
                start: startNum,
                items,
            });
            continue;
        }

        // 7. Параграфы (Paragraphs: непрерывные строки текста)
        const paraLines = [line];
        i++;
        while (i < lines.length) {
            const nextLine = lines[i];
            if (nextLine.trim() === '' || isBlockStart(nextLine)) {
                break;
            }
            paraLines.push(nextLine.trim());
            i++;
        }

        blocks.push({
            type: 'paragraph',
            children: parseInline(paraLines.join(' ')),
        });
    }

    return blocks;
}

/**
 * Главная точка входа синтаксического анализатора Markdown.
 * Выполняет нормализацию текста и строит дерево AST с корнем root.
 *
 * @param {string|null|undefined} markdownText Исходный текст в формате Markdown.
 * @returns {{ type: 'root', children: Array<Object> }} Корневой узел AST документа.
 */
export function parseMarkdown(markdownText) {
    if (typeof markdownText !== 'string' || !markdownText) {
        return { type: 'root', children: [] };
    }

    // Удаление нулевых байтов для защиты от уязвимостей экранирования
    let normalized = markdownText.replace(/\0/g, '');

    // Унификация переводов строк (CRLF, CR -> LF)
    normalized = normalized.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

    // Преобразование табуляции в 4 пробела для детерминированного разбора отступов
    normalized = normalized.replace(/\t/g, '    ');

    const lines = normalized.split('\n');
    const children = parseBlocks(lines, 0);

    return {
        type: 'root',
        children,
    };
}
