/**
 * Конфигурация тестового фреймворка Vitest для платформы History Timeline.
 * Настраивает изолированное исполнение модульных тестов клиентского математического ядра
 * в среде Node.js с поддержкой герметичного окружения happy-dom для DOM-тестов.
 */

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Среда выполнения Node.js для тестирования чистых математических функций
    environment: 'node',

    // Параметры герметичности для тестов с директивой @vitest-environment happy-dom
    environmentOptions: {
      happyDOM: {
        settings: {
          disableIframePageLoading: true,
        },
      },
    },

    // Строгая изоляция области сканирования тестов каталогом tests/js
    include: ['tests/js/**/*.{test,spec}.js'],

    // Отключение глобальных переменных: describe, it, expect импортируются явно
    globals: false,

    // Изоляция контекста выполнения между отдельными тестовыми файлами
    isolate: true,

    // Исключение каталогов виртуального окружения Python, зависимостей и серверных тестов
    exclude: [
      '**/node_modules/**',
      '**/.venv/**',
      '**/app/**',
      '**/tests/unit/**',
      '**/tests/integration/**',
    ],
  },
});
