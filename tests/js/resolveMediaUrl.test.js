/**
 * Модульные тесты клиентского резолвера медиа-ресурсов resolveMediaUrl.js.
 * Выполняют кроссплатформенную сверку с единым эталонным набором тестовых векторов
 * tests/fixtures/media_url_cases.json и проверку вспомогательных функций модуля в Vitest.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import {
    matchProviderByHost,
    resolveMediaUrl,
} from '../../frontend/js/media/resolveMediaUrl.js';
import { MEDIA_HOSTS_BY_PROVIDER } from '../../frontend/js/media/providers.js';
import { MEDIA_URL_MAX_LENGTH } from '../../frontend/js/timeline/constants.js';

// Загрузка эталонного набора тестовых векторов из директории фикстур
const fixtureUrl = new URL('../fixtures/media_url_cases.json', import.meta.url);
const rawCases = JSON.parse(readFileSync(fixtureUrl, 'utf-8'));

if (!Array.isArray(rawCases) || rawCases.length < 60) {
    throw new Error('Файл фикстур tests/fixtures/media_url_cases.json пуст или поврежден.');
}

describe('Кроссплатформенная сверка resolveMediaUrl с эталонной фикстурой media_url_cases.json', () => {
    it.each(rawCases)(
        '$expected_valid: [$media_type] $input_url -> provider=$expected_provider',
        (testCase) => {
            const result = resolveMediaUrl(testCase.media_type, testCase.input_url);

            if (testCase.type_mismatch === true) {
                expect(result.valid).toBe(false);
                expect(result.provider).toBeNull();
                expect(result.embedUrl).toBeNull();
                expect(typeof result.message).toBe('string');
                expect(result.message.trim().length).toBeGreaterThan(0);
            } else {
                expect(result.valid).toBe(testCase.expected_valid);
                expect(result.provider).toBe(testCase.expected_provider);
                expect(result.embedUrl).toBe(testCase.expected_embed_url);

                if (!testCase.expected_valid) {
                    expect(typeof result.message).toBe('string');
                    expect(result.message.trim().length).toBeGreaterThan(0);
                } else {
                    expect(result.message).toBeNull();
                }
            }
        }
    );
});

describe('Вспомогательные экспорты и граничные сценарии resolveMediaUrl.js', () => {
    it('отклоняет URL с превышением длины MEDIA_URL_MAX_LENGTH и формирует динамическое сообщение', () => {
        const longPath = 'a'.repeat(MEDIA_URL_MAX_LENGTH);
        const longUrl = 'https://example.com/' + longPath;
        const result = resolveMediaUrl('video', longUrl);

        expect(result.valid).toBe(false);
        expect(result.provider).toBeNull();
        expect(result.embedUrl).toBeNull();
        expect(result.message).toBe(
            'Длина URL медиа-ресурса не может превышать ' + MEDIA_URL_MAX_LENGTH + ' символов.'
        );
    });

    it('MEDIA_HOSTS_BY_PROVIDER содержит требуемые ключи и все массивы заморожены', () => {
        expect(Object.isFrozen(MEDIA_HOSTS_BY_PROVIDER)).toBe(true);
        expect(MEDIA_HOSTS_BY_PROVIDER).toHaveProperty('youtube');
        expect(MEDIA_HOSTS_BY_PROVIDER).toHaveProperty('vk');
        expect(MEDIA_HOSTS_BY_PROVIDER).toHaveProperty('rutube');
        expect(MEDIA_HOSTS_BY_PROVIDER).toHaveProperty('yandex');

        expect(Object.isFrozen(MEDIA_HOSTS_BY_PROVIDER.youtube)).toBe(true);
        expect(Object.isFrozen(MEDIA_HOSTS_BY_PROVIDER.vk)).toBe(true);
        expect(Object.isFrozen(MEDIA_HOSTS_BY_PROVIDER.rutube)).toBe(true);
        expect(Object.isFrozen(MEDIA_HOSTS_BY_PROVIDER.yandex)).toBe(true);
    });

    it('matchProviderByHost корректно сопоставляет доверенные хосты и отклоняет невалидные', () => {
        expect(matchProviderByHost('www.youtube.com')).toBe('youtube');
        expect(matchProviderByHost('youtu.be')).toBe('youtube');

        expect(matchProviderByHost('vk.com')).toBe('vk');
        expect(matchProviderByHost('vkvideo.ru')).toBe('vk');

        expect(matchProviderByHost('rutube.ru')).toBe('rutube');

        expect(matchProviderByHost('music.yandex.ru')).toBe('yandex');
        expect(matchProviderByHost('music.yandex.com')).toBe('yandex');

        expect(matchProviderByHost('')).toBeNull();
        expect(matchProviderByHost(null)).toBeNull();
        expect(matchProviderByHost(undefined)).toBeNull();
        expect(matchProviderByHost(12345)).toBeNull();
        expect(matchProviderByHost('evil.com')).toBeNull();
        expect(matchProviderByHost('evil.youtube.com')).toBeNull();
        expect(matchProviderByHost('sub.vk.com')).toBeNull();
    });

    it('resolveMediaUrl отклоняет нестроковые входные параметры с сообщением о пустом URL', () => {
        const nonStringInputs = [null, undefined, 12345, {}, []];

        for (const input of nonStringInputs) {
            const result = resolveMediaUrl('video', input);
            expect(result.valid).toBe(false);
            expect(result.provider).toBeNull();
            expect(result.embedUrl).toBeNull();
            expect(result.message).toBe('URL медиа-ресурса не может быть пустым.');
        }
    });

    it('resolveMediaUrl отклоняет несовпадение заявленного типа медиа с фактическим ресурсом', () => {
        // Передача YouTube ссылки как аудио
        const ytAsAudio = resolveMediaUrl('audio', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
        expect(ytAsAudio.valid).toBe(false);
        expect(ytAsAudio.provider).toBeNull();
        expect(ytAsAudio.embedUrl).toBeNull();
        expect(ytAsAudio.message).toBe("Указан media_type='audio', но переданный ресурс не является аудиозаписью.");

        // Передача Яндекс-трека как видео
        const yandexAsVideo = resolveMediaUrl('video', 'https://music.yandex.ru/album/123/track/456');
        expect(yandexAsVideo.valid).toBe(false);
        expect(yandexAsVideo.provider).toBeNull();
        expect(yandexAsVideo.embedUrl).toBeNull();
        expect(yandexAsVideo.message).toBe("Указан media_type='video', но переданный ресурс не является видеозаписью.");

        // Передача прямого аудиофайла как видео
        const directAudioAsVideo = resolveMediaUrl('video', 'https://cdn.example.org/audio.mp3');
        expect(directAudioAsVideo.valid).toBe(false);
        expect(directAudioAsVideo.provider).toBeNull();
        expect(directAudioAsVideo.embedUrl).toBeNull();
        expect(directAudioAsVideo.message).toBe("Указан media_type='video', но переданный ресурс не является видеозаписью.");
    });

    it('resolveMediaUrl возвращает valid=true для типов image и link без встраивания во фрейм', () => {
        const imageUrl = 'https://example.com/images/history_artifact.jpg';
        const imageResult = resolveMediaUrl('image', imageUrl);
        expect(imageResult).toEqual({
            valid: true,
            provider: null,
            embedUrl: null,
            message: null,
        });

        const linkUrl = 'https://wikipedia.org/wiki/Roman_Empire';
        const linkResult = resolveMediaUrl('link', linkUrl);
        expect(linkResult).toEqual({
            valid: true,
            provider: null,
            embedUrl: null,
            message: null,
        });
    });
});
