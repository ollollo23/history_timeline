"""
Модульные тесты изолированного модуля ядра парсинга и валидации медиа-ресурсов app.core.media.parser.
Проверяют корректность разбора ссылок доверенных провайдеров (YouTube, VK, Rutube, Yandex),
прямых HTTPS-аудиофайлов, нормализацию хостов, защиту от фишинга, поддельных доменов,
опасных схем и дефектных идентификаторов контента без сетевых обращений, а также
выполняют параметризованную сверку по эталонному набору тестов tests/fixtures/media_url_cases.json
и валидацию схемы MediaItem.
"""

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.core.constants import (
    EVENT_DESCRIPTION_MAX_LENGTH,
    MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER,
    MEDIA_EMBED_HOSTS_BY_PROVIDER,
    MEDIA_HOSTS_BY_PROVIDER,
    MEDIA_TITLE_MAX_LENGTH,
    MEDIA_URL_MAX_LENGTH,
)
from app.core.media.parser import (
    DIRECT_AUDIO_EXTENSIONS,
    InvalidMediaUrlError,
    MediaParserError,
    MediaProvider,
    MediaType,
    ParsedMediaResource,
    UnsupportedMediaProviderError,
    is_direct_audio_url,
    match_provider_by_host,
    normalize_url_host,
    parse_media_url,
)
from app.schemas.media import MediaItem

# Определение путей к эталонным файлам фикстур
FIXTURE_PATH = Path(__file__).resolve().parent.parent / "fixtures" / "media_url_cases.json"
REGISTRY_FIXTURE_PATH = (
    Path(__file__).resolve().parent.parent / "fixtures" / "media_hosts_registry.json"
)

# Загрузка набора тестовых векторов при сборе тестов pytest
SHARED_MEDIA_CASES: list[dict[str, object]] = (
    json.loads(FIXTURE_PATH.read_text(encoding="utf-8")) if FIXTURE_PATH.exists() else []
)


def generate_case_id(case: dict[str, object]) -> str:
    """
    Генерирует понятный строковый идентификатор сценария для отчета pytest.
    """
    valid_flag = "valid" if case.get("expected_valid") else "invalid"
    provider_name = case.get("expected_provider") or "none"
    url_snippet = str(case.get("input_url", ""))[:35]
    return f"{valid_flag}_{provider_name}_{url_snippet}"


@pytest.mark.unit
@pytest.mark.parametrize("case", SHARED_MEDIA_CASES, ids=generate_case_id)
def test_parse_media_url_shared_fixture_cases(case: dict[str, object]) -> None:
    """
    Кроссплатформенная сверка работы parse_media_url с эталонными тестовыми векторами
    из единого нормативного файла tests/fixtures/media_url_cases.json.
    Сценарии несовпадения типа media_type исключаются, так как сетевой адрес в них валиден для парсера.
    """
    if case.get("type_mismatch") is True:
        pytest.skip("Пропуск проверки parse_media_url для векторов с несовпадением типа media_type")

    input_url = str(case["input_url"])
    expected_valid = bool(case["expected_valid"])
    expected_media_type = str(case["media_type"])
    expected_provider = case["expected_provider"]
    expected_embed_url = case["expected_embed_url"]

    if expected_valid:
        result = parse_media_url(input_url)
        assert isinstance(result, ParsedMediaResource)
        assert result.provider == expected_provider
        assert result.media_type == expected_media_type
        assert result.embed_url == expected_embed_url
    else:
        with pytest.raises(MediaParserError):
            parse_media_url(input_url)


@pytest.mark.unit
@pytest.mark.parametrize("case", SHARED_MEDIA_CASES, ids=generate_case_id)
def test_media_item_model_validate_shared_fixture_cases(
    case: dict[str, object],
) -> None:
    """
    Параметризованная проверка валидации и канонизации медиа-ресурсов через Pydantic-модель MediaItem.
    Проверяет боевой путь десериализации входящих данных API, включая сценарии несовпадения типов.
    """
    input_url = case["input_url"]
    media_type = case["media_type"]
    expected_valid = bool(case["expected_valid"])
    expected_provider = case["expected_provider"]
    expected_embed_url = case["expected_embed_url"]

    if expected_valid:
        item = MediaItem.model_validate({"media_type": media_type, "url": input_url})
        assert item.provider == expected_provider
        assert item.embed_url == expected_embed_url
    else:
        with pytest.raises(ValidationError):
            MediaItem.model_validate({"media_type": media_type, "url": input_url})


@pytest.mark.unit
def test_server_constants_match_registry_fixture() -> None:
    """
    Проверка полного соответствия серверных констант ядра эталонному реестру media_hosts_registry.json.
    """
    assert REGISTRY_FIXTURE_PATH.exists()
    registry = json.loads(REGISTRY_FIXTURE_PATH.read_text(encoding="utf-8"))

    expected_keys = {
        "input_hosts_by_provider",
        "embed_hosts_by_provider",
        "canonical_embed_host_by_provider",
        "media_url_max_length",
        "media_title_max_length",
        "event_description_max_length",
    }
    assert set(registry.keys()) == expected_keys

    assert registry["input_hosts_by_provider"] == {
        k: list(v) for k, v in MEDIA_HOSTS_BY_PROVIDER.items()
    }
    assert registry["embed_hosts_by_provider"] == {
        k: list(v) for k, v in MEDIA_EMBED_HOSTS_BY_PROVIDER.items()
    }
    assert registry["canonical_embed_host_by_provider"] == MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER
    assert registry["media_url_max_length"] == MEDIA_URL_MAX_LENGTH == 2048
    assert registry["media_title_max_length"] == MEDIA_TITLE_MAX_LENGTH == 255
    assert registry["event_description_max_length"] == EVENT_DESCRIPTION_MAX_LENGTH == 20000


@pytest.mark.unit
def test_canonical_embed_host_in_allowed_embed_hosts() -> None:
    """
    Проверка инварианта: канонический хост встраивания каждого провайдера
    обязан входить в кортеж разрешенных хостов встраивания MEDIA_EMBED_HOSTS_BY_PROVIDER.
    """
    for (
        provider,
        canonical_host,
    ) in MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER.items():
        assert provider in MEDIA_EMBED_HOSTS_BY_PROVIDER
        assert canonical_host in MEDIA_EMBED_HOSTS_BY_PROVIDER[provider]


@pytest.mark.unit
def test_yandex_music_strict_iframe_path_validation() -> None:
    """
    Проверка строгой валидации путей виджета Яндекс Музыки:
    разрешены исключительно пути /iframe и /iframe/, а серии слэшей (/iframe//, /iframe///)
    и невалидные сегменты отклоняются с исключением InvalidMediaUrlError.
    """
    valid_track = parse_media_url("https://music.yandex.ru/iframe/#track/123/456")
    assert valid_track.provider == MediaProvider.YANDEX
    assert valid_track.embed_url == "https://music.yandex.ru/iframe/#track/123/456"

    valid_album = parse_media_url("https://music.yandex.ru/iframe/#album/456")
    assert valid_album.provider == MediaProvider.YANDEX
    assert valid_album.embed_url == "https://music.yandex.ru/iframe/#album/456"

    invalid_paths = [
        "https://music.yandex.ru/iframe//#album/456",
        "https://music.yandex.ru/iframe///#album/456",
        "https://music.yandex.ru/iframe/invalid",
    ]
    for invalid_url in invalid_paths:
        with pytest.raises(InvalidMediaUrlError) as exc_info:
            parse_media_url(invalid_url)
        assert "Неподдерживаемый формат ссылки Яндекс.Музыки" in str(exc_info.value)


@pytest.mark.unit
def test_parsers_use_canonical_embed_hosts_from_constants() -> None:
    """
    Проверка использования эталонных канонических хостов из MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER
    при формировании адресов встраивания embed_url всеми парсерами провайдеров.
    """
    yt_res = parse_media_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
    assert yt_res.embed_url is not None
    assert f"https://{MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER['youtube']}/" in yt_res.embed_url
    assert "www.youtube-nocookie.com" in yt_res.embed_url

    vk_res = parse_media_url("https://vk.com/video-22822305_456239018")
    assert vk_res.embed_url is not None
    assert f"https://{MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER['vk']}/" in vk_res.embed_url
    assert "vk.com" in vk_res.embed_url

    rutube_res = parse_media_url("https://rutube.ru/video/a1b2c3d4e5f60718293a4b5c6d7e8f90/")
    assert rutube_res.embed_url is not None
    assert f"https://{MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER['rutube']}/" in rutube_res.embed_url
    assert "rutube.ru" in rutube_res.embed_url

    yandex_res = parse_media_url("https://music.yandex.ru/album/12345/track/67890")
    assert yandex_res.embed_url is not None
    assert f"https://{MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER['yandex']}/" in yandex_res.embed_url
    assert "music.yandex.ru" in yandex_res.embed_url


@pytest.mark.unit
def test_parse_youtube_valid_urls() -> None:
    """
    Проверка корректного распознавания и парсинга допустимых форматов ссылок YouTube:
    полных URL watch, watch со слэшем, мобильных m.youtube.com, коротких youtu.be,
    вертикальных shorts, трансляций live, embed и youtube-nocookie.com.
    Убеждается в формировании канонического embed_url на базе youtube-nocookie.com
    и отсечении паразитных параметров запроса из адреса встраивания.
    """
    valid_urls = [
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://www.youtube.com/watch/?v=dQw4w9WgXcQ",
        "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://youtu.be/dQw4w9WgXcQ",
        "https://www.youtube.com/shorts/dQw4w9WgXcQ",
        "https://www.youtube.com/live/dQw4w9WgXcQ",
        "https://www.youtube.com/embed/dQw4w9WgXcQ",
        "https://youtube-nocookie.com/embed/dQw4w9WgXcQ",
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&feature=shared",
    ]
    expected_resource_id = "dQw4w9WgXcQ"
    expected_embed_url = "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"

    for url in valid_urls:
        resource = parse_media_url(url)

        # Проверка контракта возвращаемой структуры
        assert isinstance(resource, ParsedMediaResource)
        assert resource.provider == MediaProvider.YOUTUBE
        assert resource.media_type == MediaType.VIDEO
        assert resource.resource_id == expected_resource_id
        assert resource.embed_url == expected_embed_url

        # Гарантия отсутствия параметров таймкода и трекинга во фрейме встраивания
        assert "t=" not in resource.embed_url
        assert "feature=" not in resource.embed_url


@pytest.mark.unit
def test_parse_vk_valid_urls() -> None:
    """
    Проверка корректного распознавания и парсинга ссылок VK Video:
    стандартных видео vk.com, vkvideo.ru, видео пользователей с положительным id,
    клипов clip, модальных ссылок каталога с параметром z,
    а также ссылок видеоплеера video_ext.php с сохранением параметра hash.
    """
    # 1. Видео сообщества с отрицательным идентификатором владельца
    res_community = parse_media_url("https://vk.com/video-22822305_456239018")
    assert isinstance(res_community, ParsedMediaResource)
    assert res_community.provider == MediaProvider.VK
    assert res_community.media_type == MediaType.VIDEO
    assert res_community.resource_id == "-22822305_456239018"
    assert res_community.embed_url == "https://vk.com/video_ext.php?oid=-22822305&id=456239018"

    # 2. Домен vkvideo.ru
    res_vkvideo = parse_media_url("https://vkvideo.ru/video-22822305_456239018")
    assert res_vkvideo.provider == MediaProvider.VK
    assert res_vkvideo.resource_id == "-22822305_456239018"
    assert res_vkvideo.embed_url == "https://vk.com/video_ext.php?oid=-22822305&id=456239018"

    # 3. Видео пользователя с положительным идентификатором владельца
    res_user = parse_media_url("https://www.vkvideo.ru/video12345_67890")
    assert res_user.provider == MediaProvider.VK
    assert res_user.resource_id == "12345_67890"
    assert res_user.embed_url == "https://vk.com/video_ext.php?oid=12345&id=67890"

    # 4. Формат клипа без параметра hash
    res_clip = parse_media_url("https://vk.com/clip-22822305_456239018")
    assert res_clip.provider == MediaProvider.VK
    assert res_clip.resource_id == "-22822305_456239018"
    assert res_clip.embed_url == "https://vk.com/video_ext.php?oid=-22822305&id=456239018"

    # 5. Формат клипа с параметром hash
    res_clip_hash = parse_media_url("https://vk.com/clip12345_67890?hash=abc_123-xyz")
    assert res_clip_hash.provider == MediaProvider.VK
    assert res_clip_hash.resource_id == "12345_67890"
    assert (
        res_clip_hash.embed_url
        == "https://vk.com/video_ext.php?oid=12345&id=67890&hash=abc_123-xyz"
    )

    # 6. Модальные ссылки каталога с параметром z
    res_modal_video = parse_media_url(
        "https://vk.com/video?z=video-22822305_456239018%2Fpl_cat_trends"
    )
    assert res_modal_video.provider == MediaProvider.VK
    assert res_modal_video.resource_id == "-22822305_456239018"
    assert res_modal_video.embed_url == "https://vk.com/video_ext.php?oid=-22822305&id=456239018"

    res_modal_clip = parse_media_url("https://vk.com/clip?z=clip12345_67890")
    assert res_modal_clip.provider == MediaProvider.VK
    assert res_modal_clip.resource_id == "12345_67890"
    assert res_modal_clip.embed_url == "https://vk.com/video_ext.php?oid=12345&id=67890"

    # 7. Формат встраиваемого виджета с параметром hash
    res_widget = parse_media_url(
        "https://vk.com/video_ext.php?oid=-22822305&id=456239018&hash=abcdef1234"
    )
    assert res_widget.provider == MediaProvider.VK
    assert res_widget.resource_id == "-22822305_456239018"
    assert "oid=-22822305" in str(res_widget.embed_url)
    assert "id=456239018" in str(res_widget.embed_url)
    assert "hash=abcdef1234" in str(res_widget.embed_url)


@pytest.mark.unit
def test_parse_rutube_valid_urls() -> None:
    """
    Проверка корректного распознавания и парсинга ссылок Rutube:
    стандартных страниц просмотра, вертикальных роликов shorts, встраиваемого плеера play/embed,
    передачи опционального ключа доступа p и приватных видео /video/private/.
    """
    test_id = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
    expected_embed = f"https://rutube.ru/play/embed/{test_id}"

    # 1. Стандартная страница просмотра
    res_std = parse_media_url(f"https://rutube.ru/video/{test_id}/")
    assert isinstance(res_std, ParsedMediaResource)
    assert res_std.provider == MediaProvider.RUTUBE
    assert res_std.media_type == MediaType.VIDEO
    assert res_std.resource_id == test_id
    assert res_std.embed_url == expected_embed

    # 2. Вертикальные видео Rutube Shorts
    res_shorts = parse_media_url(f"https://rutube.ru/shorts/{test_id}/")
    assert res_shorts.provider == MediaProvider.RUTUBE
    assert res_shorts.resource_id == test_id
    assert res_shorts.embed_url == expected_embed

    # 3. Плеер встраивания
    res_embed = parse_media_url(f"https://rutube.ru/play/embed/{test_id}")
    assert res_embed.provider == MediaProvider.RUTUBE
    assert res_embed.resource_id == test_id
    assert res_embed.embed_url == expected_embed

    # 4. Проверка нечувствительности к верхнему регистру в шестнадцатеричном идентификаторе
    upper_id = test_id.upper()
    res_upper = parse_media_url(f"https://rutube.ru/video/{upper_id}/")
    assert res_upper.resource_id == test_id
    assert res_upper.embed_url == expected_embed

    # 5. Стандартное видео с опциональным ключом доступа ?p=
    res_token = parse_media_url(f"https://rutube.ru/video/{test_id}/?p=token_123-abc")
    assert res_token.provider == MediaProvider.RUTUBE
    assert res_token.resource_id == test_id
    assert res_token.embed_url == f"{expected_embed}?p=token_123-abc"

    # 6. Приватное видео с обязательным ключом доступа ?p=
    res_private = parse_media_url(f"https://rutube.ru/video/private/{test_id}/?p=secretKey_1")
    assert res_private.provider == MediaProvider.RUTUBE
    assert res_private.resource_id == test_id
    assert res_private.embed_url == f"{expected_embed}?p=secretKey_1"


@pytest.mark.unit
def test_parse_yandex_valid_urls() -> None:
    """
    Проверка корректного парсинга ссылок сервиса Яндекс.Музыка:
    отдельных треков внутри альбома, альбомов целиком на всех четырех входных хостах
    (music.yandex.ru, www.music.yandex.ru, music.yandex.com, www.music.yandex.com),
    а также прямых ссылок на встраиваемые виджеты /iframe/.
    """
    yandex_hosts = [
        "music.yandex.ru",
        "www.music.yandex.ru",
        "music.yandex.com",
        "www.music.yandex.com",
    ]

    for host in yandex_hosts:
        # 1. Трек внутри альбома
        track_url = f"https://{host}/album/12345/track/67890"
        res_track = parse_media_url(track_url)
        assert isinstance(res_track, ParsedMediaResource)
        assert res_track.provider == MediaProvider.YANDEX
        assert res_track.media_type == MediaType.AUDIO
        assert res_track.embed_url == "https://music.yandex.ru/iframe/#track/67890/12345"
        assert res_track.resource_id == "track:67890:12345"

        # 2. Отдельный альбом
        album_url = f"https://{host}/album/12345"
        res_album = parse_media_url(album_url)
        assert res_album.provider == MediaProvider.YANDEX
        assert res_album.media_type == MediaType.AUDIO
        assert res_album.embed_url == "https://music.yandex.ru/iframe/#album/12345"
        assert res_album.resource_id == "album:12345"

    # 3. Прямые ссылки на iframe-виджеты
    res_widget_track = parse_media_url("https://music.yandex.ru/iframe/#track/67890/12345")
    assert res_widget_track.provider == MediaProvider.YANDEX
    assert res_widget_track.embed_url == "https://music.yandex.ru/iframe/#track/67890/12345"
    assert res_widget_track.resource_id == "track:67890:12345"

    res_widget_album = parse_media_url("https://music.yandex.ru/iframe/#album/12345")
    assert res_widget_album.provider == MediaProvider.YANDEX
    assert res_widget_album.embed_url == "https://music.yandex.ru/iframe/#album/12345"
    assert res_widget_album.resource_id == "album:12345"


@pytest.mark.unit
def test_parse_direct_audio_valid_urls() -> None:
    """
    Проверка корректной обработки прямых HTTPS-ссылок на аудиофайлы
    для всех регламентированных расширений из DIRECT_AUDIO_EXTENSIONS (.mp3, .ogg, .m4a, .wav, .opus).
    Убеждается в сохранении токенов запроса, а также в значениях embed_url=None и resource_id=None.
    """
    for ext in DIRECT_AUDIO_EXTENSIONS:
        audio_url = f"https://cdn.example.org/audio/lecture{ext}"
        assert is_direct_audio_url(audio_url) is True

        res = parse_media_url(audio_url)
        assert isinstance(res, ParsedMediaResource)
        assert res.provider == MediaProvider.DIRECT
        assert res.media_type == MediaType.AUDIO
        assert res.resource_id is None
        assert res.embed_url is None

    # Проверка ссылки с авторизационными токенами и временными фрагментами
    complex_audio_url = "https://cdn.example.org/audio/lecture.mp3?token=secret#t=10"
    assert is_direct_audio_url(complex_audio_url) is True

    res_complex = parse_media_url(complex_audio_url)
    assert res_complex.provider == MediaProvider.DIRECT
    assert res_complex.media_type == MediaType.AUDIO
    assert res_complex.embed_url is None
    assert res_complex.resource_id is None


@pytest.mark.unit
def test_reject_spoofed_and_untrusted_hosts() -> None:
    """
    Проверка блокировки поддельных, фишинговых и недоверенных доменных имен,
    включая неразрешенные поддомены и суффиксные подмены.
    Гарантирует строгое сопоставление по FQDN и возбуждение UnsupportedMediaProviderError.
    """
    spoofed_urls = [
        "https://evil.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://www.evil.vk.com/video1_2",
        "https://youtube.com.evil.net/watch?v=dQw4w9WgXcQ",
        "https://sub.youtu.be/dQw4w9WgXcQ",
        "https://sub.rutube.ru/video/a1b2c3d4e5f60718293a4b5c6d7e8f90/",
        "https://sub.music.yandex.ru/album/123",
        "https://evilyoutube.com/watch?v=dQw4w9WgXcQ",
        "https://fake-rutube.ru/video/a1b2c3d4e5f60718293a4b5c6d7e8f90/",
        "https://vk.com.phishing.org/video1_2",
    ]

    for url in spoofed_urls:
        with pytest.raises(UnsupportedMediaProviderError) as exc_info:
            parse_media_url(url)
        assert "не поддерживается для безопасного встраивания" in str(exc_info.value)


@pytest.mark.unit
def test_reject_unsupported_schemes() -> None:
    """
    Проверка отклонения потенциально опасных псевдопротоколов (javascript, data, vbscript),
    неподдерживаемых сетевых схем (ftp, file) и незащищенного протокола HTTP для прямых аудиофайлов.
    """
    dangerous_urls = [
        "javascript:alert(1)",
        "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
        "vbscript:msgbox(1)",
        "ftp://youtube.com/watch?v=dQw4w9WgXcQ",
        "file:///etc/passwd",
    ]

    for url in dangerous_urls:
        with pytest.raises(
            (
                UnsupportedMediaProviderError,
                InvalidMediaUrlError,
                MediaParserError,
            )
        ):
            parse_media_url(url)

    # Проверка отклонения прямого аудио по незащищенному протоколу HTTP с точным текстом ошибки
    http_audio_url = "http://cdn.example.org/audio.mp3"
    with pytest.raises(InvalidMediaUrlError) as exc_info:
        parse_media_url(http_audio_url)
    assert "https" in str(exc_info.value).lower()


@pytest.mark.unit
def test_normalize_userinfo_and_ports() -> None:
    """
    Проверка безопасной очистки учетных данных (userinfo) и нормализации портов в URL.
    Убеждается, что ссылка с учетными данными распознается по целевому хосту,
    а хост со стандартным портом успешно сопоставляется с доверенным провайдером.
    """
    # Ссылка с внедренными учетными данными очищается и парсится как YouTube
    userinfo_url = "https://user:password@www.youtube.com/watch?v=dQw4w9WgXcQ"
    res_yt = parse_media_url(userinfo_url)
    assert res_yt.provider == MediaProvider.YOUTUBE
    assert res_yt.resource_id == "dQw4w9WgXcQ"

    # Хост с явным указанием порта :443 сопоставляется с Rutube
    rutube_port_url = "https://rutube.ru:443/video/a1b2c3d4e5f60718293a4b5c6d7e8f90/"
    res_rutube = parse_media_url(rutube_port_url)
    assert res_rutube.provider == MediaProvider.RUTUBE
    assert res_rutube.resource_id == "a1b2c3d4e5f60718293a4b5c6d7e8f90"

    # Проверка вспомогательных функций нормализации и сопоставления
    assert match_provider_by_host(normalize_url_host("rutube.ru:443")) == MediaProvider.RUTUBE
    assert (
        match_provider_by_host(normalize_url_host("user:pass@youtube.com")) == MediaProvider.YOUTUBE
    )


@pytest.mark.unit
def test_reject_invalid_resource_identifiers() -> None:
    """
    Проверка строгой валидации идентификаторов медиа-ресурсов.
    Блокирует идентификаторы некорректной длины, содержащие спецсимволы,
    а также нечисловые значения в параметрах маршрутов.
    """
    invalid_identifier_urls = [
        # YouTube: идентификатор длиной 10 символов вместо 11
        "https://www.youtube.com/watch?v=dQw4w9WgXc",
        # YouTube: идентификатор длиной более 11 символов
        "https://www.youtube.com/watch?v=dQw4w9WgXcQextra",
        # YouTube: недопустимый спецсимвол в идентификаторе
        "https://www.youtube.com/watch?v=dQw4w9WgXc!",
        # Rutube: идентификатор длиной 31 символ вместо 32
        "https://rutube.ru/video/a1b2c3d4e5f60718293a4b5c6d7e8f9/",
        # Rutube: идентификатор длиной более 32 символов
        "https://rutube.ru/video/a1b2c3d4e5f60718293a4b5c6d7e8f901/",
        # Rutube: не шестнадцатеричный символ 'g'
        "https://rutube.ru/video/g1b2c3d4e5f60718293a4b5c6d7e8f90/",
        # VK: нечисловые идентификаторы в пути
        "https://vk.com/video-abc_def",
        # VK: отрицательный идентификатор видеозаписи id
        "https://vk.com/video1_-2",
        # VK: нечисловой oid в параметрах виджета
        "https://vk.com/video_ext.php?oid=invalid&id=456",
        # VK: недопустимый спецсимвол в параметре hash
        "https://vk.com/video1_2?hash=bad!hash",
        # Яндекс: нечисловой идентификатор альбома
        "https://music.yandex.ru/album/abc",
        # Яндекс: нечисловой идентификатор трека
        "https://music.yandex.ru/album/123/track/xyz",
    ]

    for url in invalid_identifier_urls:
        with pytest.raises(InvalidMediaUrlError):
            parse_media_url(url)


@pytest.mark.unit
def test_reject_unsupported_provider_paths_with_helpful_messages() -> None:
    """
    Проверка отклонения неподдерживаемых путей на доверенных хостах
    с генерацией подробных подсказок со списком допустимых форматов конкретного провайдера.
    """
    # 1. YouTube: плейлисты, каналы, watch без v, лишние сегменты
    unsupported_youtube = [
        "https://www.youtube.com/playlist?list=PL123",
        "https://www.youtube.com/@channelName",
        "https://www.youtube.com/watch",
        "https://youtu.be/",
        "https://youtu.be/dQw4w9WgXcQ/extra",
    ]
    for url in unsupported_youtube:
        with pytest.raises(InvalidMediaUrlError) as exc_info:
            parse_media_url(url)
        assert "Неподдерживаемый формат ссылки YouTube" in str(exc_info.value)
        assert "/watch?v={id}" in str(exc_info.value)

    # 2. VK: списки видео, посты стены, модальные окна без видео
    unsupported_vk = [
        "https://vk.com/videos-123",
        "https://vk.com/wall-1_2",
        "https://vk.com/video?z=wall-1_2",
    ]
    for url in unsupported_vk:
        with pytest.raises(InvalidMediaUrlError) as exc_info:
            parse_media_url(url)
        assert "Неподдерживаемый формат ссылки VK Video" in str(exc_info.value)
        assert "/video{oid}_{id}" in str(exc_info.value)

    # 3. Rutube: каналы, приватное видео без обязательного токена или с пустым/невалидным p
    with pytest.raises(InvalidMediaUrlError) as exc_channel:
        parse_media_url("https://rutube.ru/channel/123/")
    assert "Неподдерживаемый формат ссылки Rutube" in str(exc_channel.value)

    invalid_private_rutube = [
        "https://rutube.ru/video/private/a1b2c3d4e5f60718293a4b5c6d7e8f90/",
        "https://rutube.ru/video/private/a1b2c3d4e5f60718293a4b5c6d7e8f90/?p=",
        "https://rutube.ru/video/a1b2c3d4e5f60718293a4b5c6d7e8f90/?p=bad!token",
    ]
    for url in invalid_private_rutube:
        with pytest.raises(InvalidMediaUrlError) as exc_private:
            parse_media_url(url)
        assert "обязателен корректный параметр ключа доступа" in str(exc_private.value)

    # 4. Яндекс: исполнители, плейлисты, некорректные хэш-фрагменты
    unsupported_yandex = [
        "https://music.yandex.ru/artist/123",
        "https://music.yandex.ru/iframe/#invalid/123",
    ]
    for url in unsupported_yandex:
        with pytest.raises(InvalidMediaUrlError) as exc_yandex:
            parse_media_url(url)
        assert "Неподдерживаемый формат ссылки Яндекс.Музыки" in str(exc_yandex.value)
        assert "/album/{album_id}/track/{track_id}" in str(exc_yandex.value)


@pytest.mark.unit
def test_normalize_url_host_edge_cases_and_branches() -> None:
    """
    Проверка граничных случаев и ветвлений функции normalize_url_host и match_provider_by_host
    для достижения высокого уровня тестового покрытия.
    """
    # 1. Нестроковые входные данные
    assert normalize_url_host(None) == ""  # type: ignore[arg-type]
    assert normalize_url_host(12345) == ""  # type: ignore[arg-type]

    # 2. Пустые и пробельные строки
    assert normalize_url_host("") == ""
    assert normalize_url_host("   ") == ""

    # 3. Полные URL со схемами
    assert normalize_url_host("https://WWW.YOUTUBE.COM:443/watch?v=1") == "www.youtube.com"
    assert normalize_url_host("http://user:pass@rutube.ru/video/") == "rutube.ru"

    # 4. Некорректный сетевой адрес (ветка исключения urlsplit)
    assert normalize_url_host("http://[invalid_ipv6/path") == "[invalid_ipv6"

    # 5. IPv6 адреса в квадратных скобках и незакрытые скобки
    assert normalize_url_host("[::1]:8080") == "::1"
    assert normalize_url_host("[::1") == "[::1"

    # 6. Строки, сводящиеся к пустому хосту после очистки точек и userinfo
    assert normalize_url_host("...") == ""
    assert normalize_url_host("user:pass@...") == ""

    # 7. Сбой кодирования IDNA при превышении длины метки домена (>63 символов)
    long_label = "a" * 70 + ".com"
    assert normalize_url_host(long_label) == long_label

    # 8. Граничные случаи match_provider_by_host
    assert match_provider_by_host("") is None
    assert match_provider_by_host("unknown-domain.org") is None


@pytest.mark.unit
def test_is_direct_audio_url_all_branches() -> None:
    """
    Проверка всех ветвлений и вариантов вызова вспомогательной функции is_direct_audio_url.
    """
    # 1. Вызов с одним аргументом (полный URL)
    assert is_direct_audio_url("https://cdn.example.org/audio/track.mp3") is True
    assert is_direct_audio_url("http://cdn.example.org/audio/track.mp3") is False

    # 2. Вызов с двумя аргументами (схема и путь)
    assert is_direct_audio_url("https", "/audio/file.mp3") is True
    assert is_direct_audio_url("http", "/audio/file.mp3") is False

    # 3. Пустой путь или отсутствие пути
    assert is_direct_audio_url("https", "") is False
    assert is_direct_audio_url("https://example.com") is False

    # 4. Регистронезависимость схемы и расширения
    assert is_direct_audio_url("HTTPS", "/LECTURE.OPUS") is True

    # 5. Неподдерживаемые расширения файлов
    assert is_direct_audio_url("https", "/video.mp4") is False

    # 6. Некорректный синтаксис URL при разборе urlsplit
    assert is_direct_audio_url("https://[invalid_ipv6_host/audio.mp3") is False


@pytest.mark.unit
def test_reject_malformed_and_control_characters() -> None:
    """
    Проверка реакции парсера на дефектные входные данные, отсутствие сетевой схемы,
    управляющие символы, нестроковые типы и нулевые байты.
    """
    malformed_inputs = [
        "",
        "   ",
        "youtube.com/watch?v=dQw4w9WgXcQ",
        "https://www.youtube.com/watch?v=dQw4w\09WgXcQ",
        "https://www.youtube.com/watch?v=dQw4w\r\n9WgXcQ",
        "https://rutube.ru/video/a1b2c3\x00d4e5f60718293a4b5c6d7e8f90/",
        "https:///watch?v=dQw4w9WgXcQ",
        "https://.../watch",
    ]

    for malformed in malformed_inputs:
        with pytest.raises(InvalidMediaUrlError):
            parse_media_url(malformed)

    # Передача нестрокового значения (None)
    with pytest.raises(InvalidMediaUrlError):
        parse_media_url(None)  # type: ignore[arg-type]


@pytest.mark.unit
def test_normalize_idn_domains() -> None:
    """
    Проверка функции нормализации доменных имен normalize_url_host
    на поддержку интернационализированных доменов (IDN / Punycode) и приведение к нижнему регистру.
    """
    # Приведение к нижнему регистру и отсечение пробелов
    assert normalize_url_host("  WWW.YOUTUBE.COM  ") == "www.youtube.com"

    # Отсечение портов и учетных данных пользователя
    assert normalize_url_host("user:pass@Rutube.Ru:8080") == "rutube.ru"

    # Поддержка интернационализированных доменов (IDN)
    idn_host = normalize_url_host("видео.ру")
    assert idn_host.startswith("xn--") or idn_host == "видео.ру"

    # Поддержка предварительно закодированного Punycode
    punycode_host = normalize_url_host("xn--b1agpe9ac.xn--p1ai")
    assert "xn--" in punycode_host


@pytest.mark.unit
def test_media_parser_exception_hierarchy() -> None:
    """
    Проверка иерархии исключений модуля ядра app.core.media.parser.
    Убеждается, что все специализированные ошибки наследуются от базового класса MediaParserError.
    """
    assert issubclass(UnsupportedMediaProviderError, MediaParserError)
    assert issubclass(InvalidMediaUrlError, MediaParserError)
