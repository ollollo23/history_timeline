/**
 * Клиентский модуль разбора, валидации и канонизации медиа-ресурсов.
 * Реализует синхронную проверку ссылок на базе стандарта WHATWG URL без обращения к DOM,
 * обеспечивая идентичность логики с серверным модулем ядра app.core.media.parser
 * и соответствие технической спецификации project_info/media_providers_spec.md.
 */

import {
    ALLOWED_DIRECT_AUDIO_EXTENSIONS,
    CANONICAL_EMBED_HOST_BY_PROVIDER,
    MEDIA_HOSTS_BY_PROVIDER,
    normalizeHost,
} from './providers.js';
import { MEDIA_URL_MAX_LENGTH } from '../timeline/constants.js';

/**
 * Сопоставляет нормализованное доменное имя с белым списком провайдеров.
 * Проверка выполняется строго по точному вхождению в кортеж хостов без суффиксного поиска.
 *
 * @param {string} host Нормализованное доменное имя в нижнем регистре.
 * @returns {string|null} Идентификатор провайдера или null при отсутствии совпадений.
 */
export function matchProviderByHost(host) {
    if (!host) {
        return null;
    }

    for (const [provider, hosts] of Object.entries(MEDIA_HOSTS_BY_PROVIDER)) {
        if (hosts.includes(host)) {
            return provider;
        }
    }

    return null;
}

/**
 * Вспомогательная фабрика для формирования стандартизированного объекта ответа валидации.
 *
 * @param {boolean} valid Флаг успешности валидации.
 * @param {string|null} provider Идентификатор провайдера (youtube, vk, rutube, yandex, direct, null).
 * @param {string|null} embedUrl Сформированный канонический адрес встраивания.
 * @param {string|null} message Диагностическое сообщение об ошибке для пользователя.
 * @returns {{valid: boolean, provider: string|null, embedUrl: string|null, message: string|null}}
 */
function createResult(valid, provider = null, embedUrl = null, message = null) {
    return {
        valid,
        provider,
        embedUrl,
        message,
    };
}

/**
 * Выполняет синтаксический анализ, валидацию и канонизацию пользовательского URL медиа-ресурса.
 *
 * @param {string} mediaType Заявленный тип ресурса ('video', 'audio', 'image', 'link').
 * @param {string} rawUrl Пользовательский строковый веб-адрес.
 * @returns {{valid: boolean, provider: string|null, embedUrl: string|null, message: string|null}}
 */
export function resolveMediaUrl(mediaType, rawUrl) {
    // 1. Проверка строкового типа и непустого значения
    if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
        return createResult(false, null, null, 'URL медиа-ресурса не может быть пустым.');
    }

    // 2. Защита от управляющих ASCII-символов строго ДО парсинга new URL()
    // Браузерный конструктор URL автоматически вырезает \t, \r, \n из строки до анализа
    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x1f\x7f]/.test(rawUrl)) {
        return createResult(false, null, null, 'URL содержит недопустимые управляющие символы.');
    }

    // 3. Контроль максимальной допустимой длины веб-адреса
    if (rawUrl.length > MEDIA_URL_MAX_LENGTH) {
        return createResult(
            false,
            null,
            null,
            'Длина URL медиа-ресурса не может превышать ' + MEDIA_URL_MAX_LENGTH + ' символов.'
        );
    }

    const trimmed = rawUrl.trim();

    // 4. Проверка явного присутствия синтаксической схемы протокола
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
        return createResult(
            false,
            null,
            null,
            'В переданном URL отсутствует схема протокола (ожидается https:// или http://).'
        );
    }

    // 5. Синтаксический разбор через WHATWG URL
    let parsed;
    try {
        parsed = new URL(trimmed);
    } catch {
        return createResult(false, null, null, 'Синтаксическая ошибка разбора URL.');
    }

    // 6. Проверка сетевого протокола (разрешены только http и https)
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== 'http:' && protocol !== 'https:') {
        const schemeName = parsed.protocol.replace(/:$/, '');
        return createResult(
            false,
            null,
            null,
            "Недопустимая схема URL: '" + schemeName + "'. Разрешены только протоколы http и https."
        );
    }

    // 7. Нормализация имени хоста (снятие портов, userinfo, замыкающих точек и Punycode)
    const host = normalizeHost(parsed.hostname);
    if (!host) {
        return createResult(false, null, null, 'Имя хоста не может быть пустым.');
    }

    // 8. Для статических изображений и ссылок встраивание во фрейм отключено
    if (mediaType === 'image' || mediaType === 'link') {
        return createResult(true, null, null, null);
    }

    // 9. Сопоставление хоста с белым списком платформенных провайдеров
    const provider = matchProviderByHost(host);

    // 10. Обработка прямых аудиофайлов и неизвестных доменов
    if (provider === null) {
        const pathnameLower = parsed.pathname.toLowerCase();
        const isDirectAudio = ALLOWED_DIRECT_AUDIO_EXTENSIONS.some((ext) =>
            pathnameLower.endsWith(ext)
        );

        if (isDirectAudio) {
            if (protocol !== 'https:') {
                return createResult(
                    false,
                    null,
                    null,
                    'Прямые аудиофайлы поддерживаются только по защищенному протоколу https.'
                );
            }
            if (mediaType === 'video') {
                return createResult(
                    false,
                    null,
                    null,
                    "Указан media_type='video', но переданный ресурс не является видеозаписью."
                );
            }
            return createResult(true, 'direct', null, null);
        }

        return createResult(
            false,
            null,
            null,
            "Хост '" + host + "' не поддерживается для безопасного встраивания медиа-ресурсов."
        );
    }

    // 11. Специализированный разбор ссылок платформы YouTube
    if (provider === 'youtube') {
        const unsupportedYoutubeMsg =
            "Неподдерживаемый формат ссылки YouTube: '" +
            rawUrl +
            "'. Поддерживаемые форматы: /watch?v={id}, youtu.be/{id}, /shorts/{id}, /live/{id}, /embed/{id} (где id — 11 символов).";

        const segments = parsed.pathname.split('/').filter(Boolean);
        let videoId = null;

        if (host === 'youtu.be') {
            if (segments.length !== 1) {
                return createResult(false, null, null, unsupportedYoutubeMsg);
            }
            videoId = segments[0];
        } else {
            if (parsed.pathname === '/watch' || parsed.pathname === '/watch/') {
                videoId = parsed.searchParams.get('v');
                if (!videoId) {
                    return createResult(false, null, null, unsupportedYoutubeMsg);
                }
            } else if (
                segments.length === 2 &&
                (segments[0] === 'shorts' || segments[0] === 'embed' || segments[0] === 'live')
            ) {
                videoId = segments[1];
            } else {
                return createResult(false, null, null, unsupportedYoutubeMsg);
            }
        }

        if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
            return createResult(
                false,
                null,
                null,
                "Некорректный формат идентификатора видео YouTube: '" +
                    videoId +
                    "'. Ожидается ровно 11 символов (латиница, цифры, дефис, подчеркивание)."
            );
        }

        if (mediaType === 'audio') {
            return createResult(
                false,
                null,
                null,
                "Указан media_type='audio', но переданный ресурс не является аудиозаписью."
            );
        }

        const canonicalHost = CANONICAL_EMBED_HOST_BY_PROVIDER.youtube;
        const embedUrl = 'https://' + canonicalHost + '/embed/' + videoId;
        return createResult(true, 'youtube', embedUrl, null);
    }

    // 12. Специализированный разбор ссылок платформы VK Video
    if (provider === 'vk') {
        const unsupportedVkMsg =
            "Неподдерживаемый формат ссылки VK Video: '" +
            rawUrl +
            "'. Поддерживаемые форматы: /video{oid}_{id}, /clip{oid}_{id}, /video?z=video{oid}_{id}, /video_ext.php?oid={oid}&id={id}.";

        let oid = null;
        let videoId = null;

        if (parsed.pathname === '/video_ext.php') {
            oid = parsed.searchParams.get('oid');
            videoId = parsed.searchParams.get('id');
            if (!oid || !videoId) {
                return createResult(false, null, null, unsupportedVkMsg);
            }
        } else {
            const directMatch = parsed.pathname.match(/^\/(?:video|clip)([^_/?#]+)_([^/?#]+)\/?$/);
            if (directMatch) {
                oid = directMatch[1];
                videoId = directMatch[2];
            } else if (
                ['/video', '/video/', '/clip', '/clip/', '/'].includes(parsed.pathname) &&
                parsed.searchParams.has('z')
            ) {
                const zVal = parsed.searchParams.get('z') || '';
                const zMatch = zVal.match(/^(?:video|clip)([^_/?#]+)_([^/?#]+)(?:\/.*)?$/);
                if (zMatch) {
                    oid = zMatch[1];
                    videoId = zMatch[2];
                } else {
                    return createResult(false, null, null, unsupportedVkMsg);
                }
            } else {
                return createResult(false, null, null, unsupportedVkMsg);
            }
        }

        const rawHash = parsed.searchParams.get('hash');
        const hashVal = typeof rawHash === 'string' && rawHash.trim().length > 0 ? rawHash.trim() : null;

        const isValidOid = /^-?\d+$/.test(oid);
        const isValidId = /^\d+$/.test(videoId);
        const isValidHash = hashVal === null || /^[a-zA-Z0-9_-]+$/.test(hashVal);

        if (!isValidOid || !isValidId || !isValidHash) {
            return createResult(
                false,
                null,
                null,
                "Некорректные параметры идентификации видео VK в ссылке: '" +
                    rawUrl +
                    "'. Параметр oid должен быть целым числом, id — положительным числом, опциональный hash — строкой из латинских букв, цифр, дефиса или подчеркивания."
            );
        }

        if (mediaType === 'audio') {
            return createResult(
                false,
                null,
                null,
                "Указан media_type='audio', но переданный ресурс не является аудиозаписью."
            );
        }

        const canonicalHost = CANONICAL_EMBED_HOST_BY_PROVIDER.vk;
        const embedUrl =
            'https://' +
            canonicalHost +
            '/video_ext.php?oid=' +
            oid +
            '&id=' +
            videoId +
            (hashVal ? '&hash=' + hashVal : '');
        return createResult(true, 'vk', embedUrl, null);
    }

    // 13. Специализированный разбор ссылок платформы Rutube
    if (provider === 'rutube') {
        const unsupportedRutubeMsg =
            "Неподдерживаемый формат ссылки Rutube: '" +
            rawUrl +
            "'. Поддерживаемые форматы: /video/{id}/, /shorts/{id}/, /video/private/{id}/?p={token}, /play/embed/{id} (где id — 32 шестнадцатеричных символа).";

        const segments = parsed.pathname.split('/').filter(Boolean);
        let rawId = null;
        let isPrivate = false;

        if (segments.length === 2 && (segments[0] === 'video' || segments[0] === 'shorts')) {
            rawId = segments[1];
            isPrivate = false;
        } else if (segments.length === 3 && segments[0] === 'play' && segments[1] === 'embed') {
            rawId = segments[2];
            isPrivate = false;
        } else if (segments.length === 3 && segments[0] === 'video' && segments[1] === 'private') {
            rawId = segments[2];
            isPrivate = true;
        } else {
            return createResult(false, null, null, unsupportedRutubeMsg);
        }

        if (!/^[a-fA-F0-9]{32}$/.test(rawId)) {
            return createResult(
                false,
                null,
                null,
                "Некорректный формат идентификатора видео Rutube: '" +
                    rawId +
                    "'. Ожидается 32 шестнадцатеричных символа."
            );
        }

        const hasP = parsed.searchParams.has('p');
        const pVal = parsed.searchParams.get('p');

        if ((isPrivate && (!hasP || !pVal)) || (hasP && (!pVal || !/^[a-zA-Z0-9_-]+$/.test(pVal)))) {
            return createResult(
                false,
                null,
                null,
                "Для приватного видео Rutube '/video/private/" +
                    rawId.toLowerCase() +
                    "/' обязателен корректный параметр ключа доступа '?p={token}'."
            );
        }

        if (mediaType === 'audio') {
            return createResult(
                false,
                null,
                null,
                "Указан media_type='audio', но переданный ресурс не является аудиозаписью."
            );
        }

        const canonicalHost = CANONICAL_EMBED_HOST_BY_PROVIDER.rutube;
        const embedUrl =
            'https://' +
            canonicalHost +
            '/play/embed/' +
            rawId.toLowerCase() +
            (pVal ? '?p=' + pVal : '');
        return createResult(true, 'rutube', embedUrl, null);
    }

    // 14. Специализированный разбор ссылок сервиса Яндекс.Музыка
    if (provider === 'yandex') {
        const unsupportedYandexMsg =
            "Неподдерживаемый формат ссылки Яндекс.Музыки: '" +
            rawUrl +
            "'. Поддерживаемые форматы: /album/{album_id}/track/{track_id}, /album/{album_id}, /iframe/#track/{track_id}/{album_id}, /iframe/#album/{album_id} (где идентификаторы состоят только из цифр).";

        let albumId = null;
        let trackId = null;
        let kind = null;

        const trackMatch = parsed.pathname.match(/^\/album\/([^/?#]+)\/track\/([^/?#]+)\/?$/);
        const albumMatch = parsed.pathname.match(/^\/album\/([^/?#]+)\/?$/);

        if (trackMatch) {
            albumId = trackMatch[1];
            trackId = trackMatch[2];
            kind = 'track';
        } else if (albumMatch) {
            albumId = albumMatch[1];
            kind = 'album';
        } else if (parsed.pathname === '/iframe' || parsed.pathname === '/iframe/') {
            const fragment = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash;
            const fragTrackMatch = fragment.match(/^track\/([^/?#]+)\/([^/?#]+)\/?$/);
            const fragAlbumMatch = fragment.match(/^album\/([^/?#]+)\/?$/);

            if (fragTrackMatch) {
                trackId = fragTrackMatch[1];
                albumId = fragTrackMatch[2];
                kind = 'track';
            } else if (fragAlbumMatch) {
                albumId = fragAlbumMatch[1];
                kind = 'album';
            } else {
                return createResult(false, null, null, unsupportedYandexMsg);
            }
        } else {
            return createResult(false, null, null, unsupportedYandexMsg);
        }

        const isNumericAlbum = /^\d+$/.test(albumId);
        const isNumericTrack = kind === 'track' ? /^\d+$/.test(trackId) : true;

        if (!isNumericAlbum || !isNumericTrack) {
            return createResult(
                false,
                null,
                null,
                "Некорректный идентификатор ресурса Яндекс.Музыки в ссылке: '" +
                    rawUrl +
                    "'. Идентификаторы альбома и трека обязаны состоять только из цифр."
            );
        }

        if (mediaType === 'video') {
            return createResult(
                false,
                null,
                null,
                "Указан media_type='video', но переданный ресурс не является видеозаписью."
            );
        }

        const canonicalHost = CANONICAL_EMBED_HOST_BY_PROVIDER.yandex;
        const embedUrl =
            kind === 'track'
                ? 'https://' + canonicalHost + '/iframe/#track/' + trackId + '/' + albumId
                : 'https://' + canonicalHost + '/iframe/#album/' + albumId;

        return createResult(true, 'yandex', embedUrl, null);
    }

    return createResult(
        false,
        null,
        null,
        "Неизвестный провайдер мультимедиа: '" + provider + "'."
    );
}
