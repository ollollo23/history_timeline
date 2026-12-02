"""
Константы физических и календарных единиц измерения времени,
параметров мультипликативного хэширования выборки, ограничений объема контента
и единого реестра доверенных доменов медиа-встраивания платформы History Timeline.
"""

from typing import Final

# Базовая системная единица измерения времени для всех временных меток проекта
TIME_UNIT: Final[str] = "seconds"
"""
Базовая системная единица измерения времени.
Поля start_date и end_date в системе хранят целое число секунд относительно
эпохи Unix (1970-01-01T00:00:00Z UTC), поддерживают отрицательные значения
для датировки исторических событий до нашей эры (BCE) и строго исключают дробную часть.
"""

# Целочисленные константы пересчета интервалов времени в секунды
SECONDS_PER_MINUTE: Final[int] = 60
SECONDS_PER_HOUR: Final[int] = 3600  # 60 * SECONDS_PER_MINUTE
SECONDS_PER_DAY: Final[int] = 86400  # 24 * SECONDS_PER_HOUR
SECONDS_PER_YEAR_AVG: Final[int] = (
    31557600  # Средний юлианский астрономический год: 365.25 суток по 86400 с
)
SECONDS_PER_CENTURY_AVG: Final[int] = 3155760000  # 100 * SECONDS_PER_YEAR_AVG (31557600 * 100)

# Параметры детерминированного мультипликативного хэширования выборки (метод Кнута)
RANGE_SAMPLE_HASH_MULTIPLIER: Final[int] = 2654435761
"""
Множитель мультипликативного хэширования Кнута (2^32 * (sqrt(5) - 1) / 2).
Используется для детерминированного равномерного перемешивания записей одинаковой
важности (одинаковый depth_level и длительность) в эндпоинте /range, исключая
хронологический перекос и мерцание маркеров при панорамировании усеченной выборки.

Обоснование отсутствия переполнения в PostgreSQL:
При первичном ключе id таблицы events типа INTEGER (максимум 2^31 - 1 = 2 147 483 647)
произведение (2^31 - 1) * 2654435761 равно 5 700 269 002 241 697 467, что строго
меньше максимального значения знакового 64-битного целого BIGINT
(2^63 - 1 = 9 223 372 036 854 775 807). Приведение id к BIGINT перед умножением
гарантирует отсутствие арифметического переполнения при вычислении хэша в SQL.
"""

RANGE_SAMPLE_HASH_MODULUS: Final[int] = 4294967296
"""
Модуль хэширования Кнута (2^32 = 4 294 967 296).
Ограничивает диапазон хэш-значений 32-битным беззнаковым целым числом,
обеспечивая равномерное распределение псевдослучайных весов событий.
"""

# Глобальные допустимые хронологические границы временной шкалы проекта
TIMELINE_MIN_TIMESTAMP: Final[int] = -31557600000000
"""
Нижняя граница таймлайна (приблизительно 1 000 000 лет до н.э.).
Охватывает эпоху плейстоцена и появление рода Homo.
Безопасно укладывается в диапазон PostgreSQL BIGINT и JavaScript Number.MAX_SAFE_INTEGER.
"""

TIMELINE_MAX_TIMESTAMP: Final[int] = 32503680000
"""
Верхняя граница таймлайна (01.01.3000T00:00:00Z UTC).
Предельная хронологическая точка для планирования будущих событий.
"""

# Ограничения объема текстового форматированного контента и атрибутов медиа
EVENT_DESCRIPTION_MAX_LENGTH: Final[int] = 20000
"""
Предельный лимит длины текстового описания исторического события в символах.
Задает ограничение для защиты клиентского парсера Markdown от патологических нагрузок
и катастрофического бэктрекинга, а также ограничивает объем хранения записей в БД.
"""

MEDIA_URL_MAX_LENGTH: Final[int] = 2048
"""
Максимальная допустимая длина строкового URL медиа-ресурса в символах.
Применяется на этапе предварительной валидации до синтаксического разбора адреса
для защиты парсера и регулярных выражений от атак переполнения и избыточных нагрузок.
"""

MEDIA_TITLE_MAX_LENGTH: Final[int] = 255
"""
Максимальная допустимая длина заголовка (подписи) медиа-вложения в символах.
Ограничивает длину текстового атрибута title отдельного элемента в схеме MediaItem.
"""

# Параметры привязки исторических событий к странам и фильтрации (ISO 3166-1 alpha-2)
DEFAULT_COUNTRY_CODE: Final[str] = "RU"
"""
Код страны по умолчанию (Россия, ISO 3166-1 alpha-2) для новых событий,
буферных заявок и начального состояния клиентского фильтра.
"""

ANCIENT_COUNTRY_CODE: Final[str] = "XA"
"""
Пользовательский код из зарезервированного стандартом ISO 3166-1 диапазона XA-XZ
для обозначения древних и глобальных событий вне современных государственных границ.
"""

COUNTRY_CODE_LENGTH: Final[int] = 2
"""
Фиксированная длина двухбуквенного кода страны в стандарте ISO 3166-1 alpha-2.
"""

MAX_EVENT_COUNTRIES: Final[int] = 200
"""
Предельно допустимое количество кодов стран в массиве country_codes
одного исторического события или буферной заявки.
"""

MAX_COUNTRY_FILTER_ITEMS: Final[int] = 200
"""
Предельно допустимое количество значений query-параметра countries в запросе
интервальной выборки /api/v1/events/range (покрывает все 196 кодов с запасом).
"""

# Единый реестр входных и встраиваемых доменов мультимедийных провайдеров
MEDIA_HOSTS_BY_PROVIDER: Final[dict[str, tuple[str, ...]]] = {
    "youtube": (
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "youtu.be",
        "youtube-nocookie.com",
        "www.youtube-nocookie.com",
    ),
    "vk": (
        "vk.com",
        "www.vk.com",
        "vk.ru",
        "www.vk.ru",
        "vkvideo.ru",
        "www.vkvideo.ru",
    ),
    "rutube": (
        "rutube.ru",
        "www.rutube.ru",
    ),
    "yandex": (
        "music.yandex.ru",
        "www.music.yandex.ru",
        "music.yandex.com",
        "www.music.yandex.com",
    ),
}
"""
Словарь соответствия провайдеров кортежам точных полных доменных имен (FQDN).
Используется для первичного распознавания принадлежности пользовательской ссылки
к поддерживаемому сервису и маршрутизации в соответствующий обработчик парсера.
"""

MEDIA_EMBED_HOSTS_BY_PROVIDER: Final[dict[str, tuple[str, ...]]] = {
    "youtube": (
        "youtube-nocookie.com",
        "www.youtube-nocookie.com",
    ),
    "rutube": ("rutube.ru",),
    "vk": ("vk.com",),
    "yandex": ("music.yandex.ru",),
}
"""
Словарь соответствия провайдеров кортежам целевых доменов встраивания.
Определяет строгий перечень хостов, на которых разрешено размещение фреймов,
используемый для генерации директивы CSP frame-src и клиентской валидации.
"""

MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER: Final[dict[str, str]] = {
    "youtube": "www.youtube-nocookie.com",
    "vk": "vk.com",
    "rutube": "rutube.ru",
    "yandex": "music.yandex.ru",
}
"""
Словарь соответствия провайдера его единственному эталонному каноническому хосту встраивания.
Используется серверным парсером ядра и клиентским резолвером для сборки канонического адреса embed_url.
Каждый канонический хост обязан строго входить в список MEDIA_EMBED_HOSTS_BY_PROVIDER соответствующего провайдера.
"""

# Производный плоский список доверенных доменов для встраивания во фреймы
DEFAULT_EMBED_ALLOWED_HOSTS: Final[list[str]] = [
    host for hosts in MEDIA_EMBED_HOSTS_BY_PROVIDER.values() for host in hosts
]
"""
Доверенный белый список хостов для встраивания мультимедиа во фреймы.
Формируется автоматически из реестра MEDIA_EMBED_HOSTS_BY_PROVIDER без дублирования литералов.
"""

# Политика учетных данных и паролей (NIST SP 800-63B-4)
PASSWORD_MIN_LENGTH: Final[int] = 15
"""
Минимальная допустимая длина пароля в символах после нормализации NFKC (NIST SP 800-63B-4).
"""

PASSWORD_MAX_LENGTH: Final[int] = 128
"""
Максимальная допустимая длина пароля в символах после нормализации NFKC.
"""

PASSWORD_EXECUTOR_THREAD_PREFIX: Final[str] = "password-hash"
"""
Префикс имен рабочих потоков выделенного ThreadPoolExecutor для хеширования паролей Argon2id.
"""

EMAIL_MAX_LENGTH: Final[int] = 254
"""
Максимальная допустимая длина адреса электронной почты в символах (RFC 5321).
"""

DISPLAY_NAME_MIN_LENGTH: Final[int] = 2
"""
Минимальная допустимая длина отображаемого имени пользователя в символах.
"""

DISPLAY_NAME_MAX_LENGTH: Final[int] = 64
"""
Максимальная допустимая длина отображаемого имени пользователя в символах.
"""

# Лимиты буферных заявок и пагинации
MAX_PENDING_SUBMISSIONS_PER_USER: Final[int] = 20
"""
Максимальное количество ожидающих модерации заявок (status='pending') на одного автора.
"""

SUBMISSIONS_PAGE_MAX_LIMIT: Final[int] = 100
"""
Максимальный размер страницы при постраничной выборке заявок пользователя.
"""

# Параметры JWT, refresh-токенов и сессионных cookie
REFRESH_TOKEN_BYTES: Final[int] = 32
"""
Длина энтропии случайного refresh-токена в байтах до кодирования в URL-safe Base64.
"""

REFRESH_TOKEN_MIN_LENGTH: Final[int] = 43
"""
Минимальная допустимая длина URL-safe Base64 представления 32-байтного refresh-токена
без символов выравнивания '='.
"""

REFRESH_TOKEN_HASH_LENGTH: Final[int] = 64
"""
Фиксированная длина шестнадцатеричного SHA-256 дайджеста refresh-токена в нижнем регистре.
"""

REFRESH_TOKEN_REUSE_GRACE_SECONDS: Final[int] = 10
"""
Льготное окно (в секундах) для параллельных запросов обновления токена из разных вкладок.
"""

REFRESH_COOKIE_PATH: Final[str] = "/api/v1/auth"
"""
Область действия пути HTTP-only cookie для хранения refresh-токена.
"""

JWT_ALGORITHM: Final[str] = "HS256"
"""
Алгоритм симметричной криптографической подписи JWT access-токенов.
"""

JWT_LEEWAY_SECONDS: Final[int] = 10
"""
Допуск расхождения системных часов (в секундах) при проверке временных меток JWT.
"""

JWT_MAX_TOKEN_LENGTH: Final[int] = 4096
"""
Предельная допустимая длина строки JWT access-токена до криптографического декодирования.
"""

MAX_BEARER_TOKEN_LENGTH: Final[int] = JWT_MAX_TOKEN_LENGTH
"""
Предельная допустимая длина строки Bearer-токена до криптографического декодирования.
"""

ACCESS_TOKEN_TYPE: Final[str] = "access"
"""
Ожидаемое значение поля type в полезной нагрузке выпускаемых access-токенов.
"""

# Явное декларирование публичного интерфейса модуля констант в строгом алфавитном порядке
__all__: list[str] = [
    "ACCESS_TOKEN_TYPE",
    "ANCIENT_COUNTRY_CODE",
    "COUNTRY_CODE_LENGTH",
    "DEFAULT_COUNTRY_CODE",
    "DEFAULT_EMBED_ALLOWED_HOSTS",
    "DISPLAY_NAME_MAX_LENGTH",
    "DISPLAY_NAME_MIN_LENGTH",
    "EMAIL_MAX_LENGTH",
    "EVENT_DESCRIPTION_MAX_LENGTH",
    "JWT_ALGORITHM",
    "JWT_LEEWAY_SECONDS",
    "JWT_MAX_TOKEN_LENGTH",
    "MAX_BEARER_TOKEN_LENGTH",
    "MAX_COUNTRY_FILTER_ITEMS",
    "MAX_EVENT_COUNTRIES",
    "MAX_PENDING_SUBMISSIONS_PER_USER",
    "MEDIA_CANONICAL_EMBED_HOST_BY_PROVIDER",
    "MEDIA_EMBED_HOSTS_BY_PROVIDER",
    "MEDIA_HOSTS_BY_PROVIDER",
    "MEDIA_TITLE_MAX_LENGTH",
    "MEDIA_URL_MAX_LENGTH",
    "PASSWORD_EXECUTOR_THREAD_PREFIX",
    "PASSWORD_MAX_LENGTH",
    "PASSWORD_MIN_LENGTH",
    "RANGE_SAMPLE_HASH_MODULUS",
    "RANGE_SAMPLE_HASH_MULTIPLIER",
    "REFRESH_COOKIE_PATH",
    "REFRESH_TOKEN_BYTES",
    "REFRESH_TOKEN_HASH_LENGTH",
    "REFRESH_TOKEN_MIN_LENGTH",
    "REFRESH_TOKEN_REUSE_GRACE_SECONDS",
    "SECONDS_PER_CENTURY_AVG",
    "SECONDS_PER_DAY",
    "SECONDS_PER_HOUR",
    "SECONDS_PER_MINUTE",
    "SECONDS_PER_YEAR_AVG",
    "SUBMISSIONS_PAGE_MAX_LIMIT",
    "TIMELINE_MAX_TIMESTAMP",
    "TIMELINE_MIN_TIMESTAMP",
    "TIME_UNIT",
]
