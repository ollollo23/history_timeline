"""
Пакет системного ядра для синтаксического разбора, классификации и канонизации
URL мультимедийных ресурсов без зависимостей от транспортного слоя и ORM.
"""

from app.core.media.parser import (
    ALLOWED_HOSTS_BY_PROVIDER,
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

# Явное декларирование публичного интерфейса пакета в строгом алфавитном порядке
__all__: list[str] = [
    "ALLOWED_HOSTS_BY_PROVIDER",
    "DIRECT_AUDIO_EXTENSIONS",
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
