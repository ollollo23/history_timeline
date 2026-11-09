"""
Модуль пакета системного ядра app.core.media для синтаксического разбора,
классификации хостов по единому реестру, строгой валидации идентификаторов
медиа-контента и формирования канонических адресов встраивания (embed_url)
с использованием исключительно примитивов стандартной библиотеки Python
и доменных исключений ядра.
"""

import re
from dataclasses import dataclass
from enum import StrEnum
from typing import Final
from urllib.parse import SplitResult, parse_qs, urlsplit

from app.core.constants import (
    MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER,
    MEDIA_EMBED_HOSTS_BY_PROVIDER,
    MEDIA_HOSTS_BY_PROVIDER,
)
from app.core.exceptions import DomainError

# --- Доменные исключения разбора медиа-ресурсов ---


class MediaParserError(DomainError):
    """Базовое исключение модуля ядра разбора медиа-ресурсов."""

    pass


class UnsupportedMediaProviderError(MediaParserError):
    """
    Исключение, возникающее при передаче URL с неизвестным
    или отсутствующим в белом списке доменным именем.
    """

    pass


class InvalidMediaUrlError(MediaParserError):
    """
    Исключение, возникающее при некорректной структуре URL-адреса,
    наличии управляющих символов, отсутствии обязательных параметров
    или невалидном идентификаторе контента.
    """

    pass


# --- Перечисления и структуры данных ---


class MediaProvider(StrEnum):
    """Регламентированные провайдеры мультимедийного контента платформы."""

    YOUTUBE = "youtube"
    VK = "vk"
    RUTUBE = "rutube"
    YANDEX = "yandex"
    DIRECT = "direct"


class MediaType(StrEnum):
    """Типы поддерживаемых мультимедийных вложений."""

    VIDEO = "video"
    AUDIO = "audio"
    IMAGE = "image"
    LINK = "link"


@dataclass(frozen=True, slots=True)
class ParsedMediaResource:
    """
    Канонический результат синтаксического анализа и валидации медиа-ресурса.

    provider: Строковый идентификатор определенного провайдера.
    media_type: Тип медиа-контента (video или audio).
    embed_url: Сформированный доверенный адрес для iframe-вставки или None для прямого файла.
    raw_url: Исходный валидированный пользовательский URL.
    resource_id: Извлеченный уникальный идентификатор ресурса в системе провайдера.
    """

    provider: str
    media_type: str
    embed_url: str | None
    raw_url: str
    resource_id: str | None


# --- Нормативные константы доверенных доменов и расширений ---


# Формирование типизированного словаря хостов из единого реестра констант ядра
ALLOWED_HOSTS_BY_PROVIDER: Final[dict[MediaProvider, tuple[str, ...]]] = {
    MediaProvider(provider_key): hosts for provider_key, hosts in MEDIA_HOSTS_BY_PROVIDER.items()
}

DIRECT_AUDIO_EXTENSIONS: Final[tuple[str, ...]] = (
    ".mp3",
    ".ogg",
    ".m4a",
    ".wav",
    ".opus",
)


# --- Вспомогательные функции нормализации и сопоставления ---


def normalize_url_host(url: str) -> str:
    """
    Нормализует строковый URL или доменное имя: извлекает хост,
    отсекает схему, учетные данные пользователя (userinfo), сетевые порты,
    преобразует интернационализированные домены IDN в Punycode/ASCII
    и приводит к нижнему регистру.

    Параметры:
    url: Полный URL или имя хоста.

    Возвращает:
    Нормализованную строку хоста в нижнем регистре.
    """
    if not isinstance(url, str):
        return ""

    cleaned = url.strip()
    if not cleaned:
        return ""

    # Отсечение сетевой схемы
    after_scheme = cleaned.split("://", 1)[1] if "://" in cleaned else cleaned

    # Отсечение учетных данных пользователя (user:pass@host)
    if "@" in after_scheme:
        after_scheme = after_scheme.rsplit("@", 1)[1]

    # Отсечение пути, параметров запроса и фрагмента
    for delimiter in ("/", "?", "#"):
        if delimiter in after_scheme:
            after_scheme = after_scheme.split(delimiter, 1)[0]

    authority = after_scheme.strip()
    if not authority:
        return ""

    # Обработка IPv6-адресов в квадратных скобках
    if authority.startswith("["):
        if "]" in authority:
            return authority[1 : authority.index("]")].lower()
        return authority

    # Отсечение сетевого порта для стандартных доменных имен
    if ":" in authority:
        authority = authority.split(":", 1)[0]

    # Отсечение краевых точек
    authority = authority.strip(".")
    if not authority:
        return ""

    authority = authority.lower()

    # Преобразование международных доменных имен IDN в Punycode
    try:
        return authority.encode("idna").decode("ascii")
    except Exception:
        return authority


def match_provider_by_host(host: str) -> MediaProvider | None:
    """
    Проверяет принадлежность нормализованного хоста к белому списку доменов провайдеров.
    Использует строгое сопоставление по точному совпадению FQDN без суффиксного поиска поддоменов.

    Параметры:
    host: Нормализованное доменное имя в нижнем регистре.

    Возвращает:
    Значение перечисления MediaProvider либо None, если хост не входит в доверенный перечень.
    """
    if not host:
        return None

    for provider, domains in ALLOWED_HOSTS_BY_PROVIDER.items():
        if host in domains:
            return provider
    return None


def is_direct_audio_url(url_or_scheme: str, path: str | None = None) -> bool:
    """
    Проверяет, ссылается ли URL на прямой аудиофайл доверенного формата.
    Поддерживает вызов с одним полным URL либо с парой (scheme, path).

    Параметры:
    url_or_scheme: Полный строковый URL либо схема протокола.
    path: Опциональный путь к файлу без параметров query и fragment.

    Возвращает:
    True, если схема равна строго https и расширение файла входит в DIRECT_AUDIO_EXTENSIONS.
    """
    if path is None:
        try:
            parsed = urlsplit(url_or_scheme)
            scheme = parsed.scheme
            path_val = parsed.path
        except Exception:
            return False
    else:
        scheme = url_or_scheme
        path_val = path

    # Прямые медиа-файлы разрешены исключительно по защищенному протоколу https
    if scheme.lower() != "https":
        return False

    if not path_val:
        return False

    path_lower = path_val.lower()
    return any(path_lower.endswith(ext) for ext in DIRECT_AUDIO_EXTENSIONS)


# --- Специализированные обработчики провайдеров мультимедиа ---


def _parse_youtube(parsed: SplitResult, raw_url: str, host: str) -> ParsedMediaResource:
    """
    Разбор ссылок платформы YouTube (полные ссылки, shorts, live, embed и youtu.be).

    Параметры:
    parsed: Распарсенная структура SplitResult.
    raw_url: Исходный адрес ресурса.
    host: Нормализованное имя хоста.

    Возвращает:
    ParsedMediaResource со ссылкой на защищенный iframe youtube-nocookie.com.

    Исключения:
    InvalidMediaUrlError: При неподдерживаемом формате или невалидном идентификаторе контента.
    """
    unsupported_format_msg = (
        f"Неподдерживаемый формат ссылки YouTube: '{raw_url}'. "
        "Поддерживаемые форматы: /watch?v={id}, youtu.be/{id}, /shorts/{id}, /live/{id}, "
        "/embed/{id} (где id — 11 символов)."
    )

    video_id: str | None = None
    path_segments = [seg for seg in parsed.path.split("/") if seg]

    if host == "youtu.be":
        # Короткие ссылки youtu.be требуют ровно один сегмент пути с идентификатором
        if len(path_segments) != 1:
            raise InvalidMediaUrlError(unsupported_format_msg)
        video_id = path_segments[0]
    else:
        # Стандартные форматы видео watch, shorts, live и встраивания embed
        path = parsed.path
        if path == "/watch" or path == "/watch/":
            query_params = parse_qs(parsed.query)
            v_param = query_params.get("v")
            if not v_param or not v_param[0]:
                raise InvalidMediaUrlError(unsupported_format_msg)
            video_id = v_param[0]
        elif len(path_segments) == 2 and path_segments[0] in (
            "shorts",
            "embed",
            "live",
        ):
            video_id = path_segments[1]
        else:
            raise InvalidMediaUrlError(unsupported_format_msg)

    # Строгая проверка длины и символов: ровно 11 допустимых ASCII-знаков
    if not re.fullmatch(r"^[a-zA-Z0-9_-]{11}$", video_id):
        raise InvalidMediaUrlError(
            f"Некорректный формат идентификатора видео YouTube: '{video_id}'. "
            "Ожидается ровно 11 символов (латиница, цифры, дефис, подчеркивание)."
        )

    # Формирование канонического адреса встраивания на базе константы ядра
    canonical_host = MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER["youtube"]
    canonical_embed = f"https://{canonical_host}/embed/{video_id}"

    return ParsedMediaResource(
        provider=MediaProvider.YOUTUBE,
        media_type=MediaType.VIDEO,
        embed_url=canonical_embed,
        raw_url=raw_url,
        resource_id=video_id,
    )


def _parse_vk(parsed: SplitResult, raw_url: str) -> ParsedMediaResource:
    """
    Разбор ссылок платформы VK Video (vk.com, vk.ru и vkvideo.ru).

    Параметры:
    parsed: Распарсенная структура SplitResult.
    raw_url: Исходный адрес ресурса.

    Возвращает:
    ParsedMediaResource со ссылкой на плеер video_ext.php.

    Исключения:
    InvalidMediaUrlError: При неподдерживаемом формате или нечисловых значениях oid/id.
    """
    unsupported_format_msg = (
        f"Неподдерживаемый формат ссылки VK Video: '{raw_url}'. "
        "Поддерживаемые форматы: /video{oid}_{id}, /clip{oid}_{id}, "
        "/video?z=video{oid}_{id}, /video_ext.php?oid={oid}&id={id}."
    )
    invalid_params_msg = (
        f"Некорректные параметры идентификации видео VK в ссылке: '{raw_url}'. "
        "Параметр oid должен быть целым числом, id — положительным числом, "
        "опциональный hash — строкой из латинских букв, цифр, дефиса или подчеркивания."
    )

    oid: str | None = None
    video_id: str | None = None
    hash_val: str | None = None

    path = parsed.path
    query_params = parse_qs(parsed.query)

    # Формат а) Встраиваемый виджет /video_ext.php
    if path == "/video_ext.php":
        oid_param = query_params.get("oid")
        id_param = query_params.get("id")
        if oid_param and oid_param[0] and id_param and id_param[0]:
            oid = oid_param[0]
            video_id = id_param[0]
            # Контракт: пустой параметр hash (например, ?hash=) трактуется как отсутствующий и не включается в embed_url
            hash_param = query_params.get("hash")
            if hash_param and hash_param[0] and hash_param[0].strip():
                hash_val = hash_param[0].strip()
        else:
            raise InvalidMediaUrlError(unsupported_format_msg)

    # Формат б) Прямой путь видео или клипа: /video{oid}_{id} или /clip{oid}_{id}
    elif direct_match := re.fullmatch(r"^/(?:video|clip)([^_/?#]+)_([^/?#]+)/?$", path):
        oid = direct_match.group(1)
        video_id = direct_match.group(2)
        # Контракт: пустой параметр hash (например, ?hash=) трактуется как отсутствующий и не включается в embed_url
        hash_param = query_params.get("hash")
        if hash_param and hash_param[0] and hash_param[0].strip():
            hash_val = hash_param[0].strip()

    # Формат в) Модальная ссылка каталога с query-параметром z
    elif path in ("/video", "/video/", "/clip", "/clip/", "/") and "z" in query_params:
        z_param = query_params.get("z")
        if z_param and z_param[0]:
            z_val = z_param[0]
            if z_match := re.fullmatch(r"^(?:video|clip)([^_/?#]+)_([^/?#]+)(?:/.*)?$", z_val):
                oid = z_match.group(1)
                video_id = z_match.group(2)
                # Контракт: пустой параметр hash (например, ?hash=) трактуется как отсутствующий и не включается в embed_url
                hash_param = query_params.get("hash")
                if hash_param and hash_param[0] and hash_param[0].strip():
                    hash_val = hash_param[0].strip()
            else:
                raise InvalidMediaUrlError(unsupported_format_msg)
        else:
            raise InvalidMediaUrlError(unsupported_format_msg)

    else:
        raise InvalidMediaUrlError(unsupported_format_msg)

    if not oid or not video_id:
        raise InvalidMediaUrlError(unsupported_format_msg)

    # Валидация числовых идентификаторов oid, id и опционального токена hash
    if not re.fullmatch(r"^-?\d+$", oid) or not re.fullmatch(r"^\d+$", video_id):
        raise InvalidMediaUrlError(invalid_params_msg)

    if hash_val is not None and not re.fullmatch(r"^[a-zA-Z0-9_-]+$", hash_val):
        raise InvalidMediaUrlError(invalid_params_msg)

    canonical_host = MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER["vk"]
    canonical_embed = f"https://{canonical_host}/video_ext.php?oid={oid}&id={video_id}"
    if hash_val:
        canonical_embed = f"{canonical_embed}&hash={hash_val}"

    return ParsedMediaResource(
        provider=MediaProvider.VK,
        media_type=MediaType.VIDEO,
        embed_url=canonical_embed,
        raw_url=raw_url,
        resource_id=f"{oid}_{video_id}",
    )


def _parse_rutube(parsed: SplitResult, raw_url: str) -> ParsedMediaResource:
    """
    Разбор ссылок видеохостинга Rutube (стандартные ролики, shorts, embed и приватные видео).

    Параметры:
    parsed: Распарсенная структура SplitResult.
    raw_url: Исходный адрес ресурса.

    Возвращает:
    ParsedMediaResource со ссылкой на канонический плеер /play/embed/{video_id}.

    Исключения:
    InvalidMediaUrlError: При неподдерживаемом формате, невалидном 32-значном hex ID или отсутствии ключа p.
    """
    unsupported_format_msg = (
        f"Неподдерживаемый формат ссылки Rutube: '{raw_url}'. "
        "Поддерживаемые форматы: /video/{id}/, /shorts/{id}/, "
        "/video/private/{id}/?p={token}, /play/embed/{id} (где id — 32 шестнадцатеричных символа)."
    )

    path_segments = [seg for seg in parsed.path.split("/") if seg]
    query_params = parse_qs(parsed.query, keep_blank_values=True)

    video_id: str | None = None
    is_private: bool = False

    if len(path_segments) == 2 and path_segments[0] in ("video", "shorts"):
        video_id = path_segments[1]
    elif len(path_segments) == 3 and path_segments[0] == "play" and path_segments[1] == "embed":
        video_id = path_segments[2]
    elif len(path_segments) == 3 and path_segments[0] == "video" and path_segments[1] == "private":
        video_id = path_segments[2]
        is_private = True
    else:
        raise InvalidMediaUrlError(unsupported_format_msg)

    # Идентификатор обязан состоять строго из 32 шестнадцатеричных символов
    if not re.fullmatch(r"^[a-fA-F0-9]{32}$", video_id):
        raise InvalidMediaUrlError(unsupported_format_msg)

    # Извлечение и валидация ключа доступа p
    p_val: str | None = None
    if "p" in query_params:
        p_val = query_params["p"][0]

    if is_private and not p_val:
        raise InvalidMediaUrlError(
            f"Для приватного видео Rutube '/video/private/{video_id.lower()}/' "
            "обязателен корректный параметр ключа доступа '?p={token}'."
        )

    if p_val is not None and not re.fullmatch(r"^[a-zA-Z0-9_-]+$", p_val):
        raise InvalidMediaUrlError(
            f"Для приватного видео Rutube '/video/private/{video_id.lower()}/' "
            "обязателен корректный параметр ключа доступа '?p={token}'."
        )

    video_id = video_id.lower()
    canonical_host = MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER["rutube"]
    canonical_embed = f"https://{canonical_host}/play/embed/{video_id}"
    if p_val:
        canonical_embed = f"{canonical_embed}?p={p_val}"

    return ParsedMediaResource(
        provider=MediaProvider.RUTUBE,
        media_type=MediaType.VIDEO,
        embed_url=canonical_embed,
        raw_url=raw_url,
        resource_id=video_id,
    )


def _parse_yandex(parsed: SplitResult, raw_url: str) -> ParsedMediaResource:
    """
    Разбор ссылок музыкальной платформы Яндекс.Музыка (треки, альбомы и прямые ссылки на виджет).

    Параметры:
    parsed: Распарсенная структура SplitResult.
    raw_url: Исходный адрес ресурса.

    Возвращает:
    ParsedMediaResource со ссылкой на iframe-виджет трека или альбома на хосте music.yandex.ru.

    Исключения:
    InvalidMediaUrlError: При неподдерживаемой структуре или нечисловых идентификаторах.
    """
    unsupported_format_msg = (
        f"Неподдерживаемый формат ссылки Яндекс.Музыки: '{raw_url}'. "
        "Поддерживаемые форматы: /album/{album_id}/track/{track_id}, /album/{album_id}, "
        "/iframe/#track/{track_id}/{album_id}, /iframe/#album/{album_id} "
        "(где идентификаторы состоят только из цифр)."
    )

    path = parsed.path
    album_id: str | None = None
    track_id: str | None = None

    # Формат а) Трек внутри альбома: /album/{album_id}/track/{track_id}
    if track_match := re.fullmatch(r"^/album/([^/?#]+)/track/([^/?#]+)/?$", path):
        album_id = track_match.group(1)
        track_id = track_match.group(2)

    # Формат б) Альбом целиком: /album/{album_id}
    elif album_match := re.fullmatch(r"^/album/([^/?#]+)/?$", path):
        album_id = album_match.group(1)

    # Формат в) Ссылка на встраиваемый виджет: строго /iframe или /iframe/ с хэш-фрагментом
    elif path in ("/iframe", "/iframe/"):
        fragment = parsed.fragment
        if frag_track_match := re.fullmatch(r"^track/([^/?#]+)/([^/?#]+)/?$", fragment):
            track_id = frag_track_match.group(1)
            album_id = frag_track_match.group(2)
        elif frag_album_match := re.fullmatch(r"^album/([^/?#]+)/?$", fragment):
            album_id = frag_album_match.group(1)
        else:
            raise InvalidMediaUrlError(unsupported_format_msg)

    else:
        raise InvalidMediaUrlError(unsupported_format_msg)

    # Валидация числовых идентификаторов альбома и трека
    if not album_id or not re.fullmatch(r"^\d+$", album_id):
        raise InvalidMediaUrlError(unsupported_format_msg)

    canonical_host = MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER["yandex"]

    if track_id is not None:
        if not re.fullmatch(r"^\d+$", track_id):
            raise InvalidMediaUrlError(unsupported_format_msg)
        canonical_embed = f"https://{canonical_host}/iframe/#track/{track_id}/{album_id}"
        return ParsedMediaResource(
            provider=MediaProvider.YANDEX,
            media_type=MediaType.AUDIO,
            embed_url=canonical_embed,
            raw_url=raw_url,
            resource_id=f"track:{track_id}:{album_id}",
        )

    canonical_embed = f"https://{canonical_host}/iframe/#album/{album_id}"
    return ParsedMediaResource(
        provider=MediaProvider.YANDEX,
        media_type=MediaType.AUDIO,
        embed_url=canonical_embed,
        raw_url=raw_url,
        resource_id=f"album:{album_id}",
    )


# --- Главная точка входа модуля ядра ---


def parse_media_url(url: str) -> ParsedMediaResource:
    """
    Выполняет синтаксический анализ, классификацию и построение адреса встраивания медиа-ресурса.

    Параметры:
    url: Пользовательский URL-адрес для обработки.

    Возвращает:
    Полностью валидированный объект ParsedMediaResource.

    Исключения:
    InvalidMediaUrlError: При синтаксических ошибках, пустом значении, управляющих символах или невалидных ID.
    UnsupportedMediaProviderError: Если хост не относится к доверенному белому списку доменов.
    """
    # 1. Проверка типа и пустого ввода
    if not isinstance(url, str) or not url.strip():
        raise InvalidMediaUrlError("URL медиа-ресурса не может быть пустым.")

    # 2. Защита от управляющих символов ASCII (0x00-0x1F, 0x7F), включая нулевые байты и переносы строк
    if re.search(r"[\x00-\x1f\x7f]", url):
        raise InvalidMediaUrlError("URL содержит недопустимые управляющие символы.")

    # 3. Разбор схемы и структуры URL
    try:
        parsed = urlsplit(url.strip())
    except Exception as exc:
        raise InvalidMediaUrlError(f"Синтаксическая ошибка разбора URL: {exc}") from exc

    scheme = parsed.scheme.lower()
    if not scheme or scheme not in ("http", "https"):
        raise InvalidMediaUrlError(
            f"Недопустимая схема URL: '{parsed.scheme}'. Разрешены только протоколы http и https."
        )

    if not parsed.netloc:
        raise InvalidMediaUrlError("В переданном URL отсутствует доменное имя (хост).")

    # 4. Нормализация хоста
    host = normalize_url_host(parsed.netloc)
    if not host:
        raise InvalidMediaUrlError("Имя хоста не может быть пустым.")

    # 5. Определение провайдера по нормализованному хосту
    provider = match_provider_by_host(host)

    # 6. Обработка недоверенных хостов и прямых HTTPS-аудиофайлов
    if provider is None:
        if is_direct_audio_url(parsed.scheme, parsed.path):
            return ParsedMediaResource(
                provider=MediaProvider.DIRECT,
                media_type=MediaType.AUDIO,
                embed_url=None,
                raw_url=url,
                resource_id=None,
            )
        if scheme == "http" and is_direct_audio_url("https", parsed.path):
            raise InvalidMediaUrlError(
                "Прямые аудиофайлы поддерживаются только по защищенному протоколу https."
            )
        raise UnsupportedMediaProviderError(
            f"Хост '{host}' не поддерживается для безопасного встраивания медиа-ресурсов."
        )

    # 7. Делегирование разбора специализированным парсерам платформ
    if provider == MediaProvider.YOUTUBE:
        return _parse_youtube(parsed, url, host)
    if provider == MediaProvider.VK:
        return _parse_vk(parsed, url)
    if provider == MediaProvider.RUTUBE:
        return _parse_rutube(parsed, url)
    if provider == MediaProvider.YANDEX:
        return _parse_yandex(parsed, url)

    raise UnsupportedMediaProviderError(f"Неизвестный провайдер мультимедиа: '{provider}'.")


# Явное декларирование публичного интерфейса модуля в строгом алфавитном порядке
__all__: list[str] = [
    "ALLOWED_HOSTS_BY_PROVIDER",
    "DIRECT_AUDIO_EXTENSIONS",
    "MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER",
    "MEDIA_EMBED_HOSTS_BY_PROVIDER",
    "MEDIA_HOSTS_BY_PROVIDER",
    "InvalidMediaUrlError",
    "MediaParserError",
    "MediaProvider",
    "MediaType",
    "ParsedMediaResource",
    "UnsupportedMediaProviderError",
    "is_direct_audio_url",
    "match_provider_by_host",
    "normalize_url_host",
    "parse_media_url",
]
