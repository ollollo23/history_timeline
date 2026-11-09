"""
Схемы валидации и сериализации мультимедийных ресурсов исторического события на базе Pydantic v2.
Определяет строгий контракт ввода (MediaItem, MediaPayload) для сохранения в PostgreSQL JSONB
и терпимый контракт вывода (MediaItemOut, MediaPayloadOut) для безопасной сериализации ответов API.
"""

import re
from collections.abc import Iterator
from typing import Literal

from pydantic import (
    AnyHttpUrl,
    BaseModel,
    ConfigDict,
    Field,
    RootModel,
    field_validator,
    model_validator,
)

from app.core.constants import MEDIA_TITLE_MAX_LENGTH, MEDIA_URL_MAX_LENGTH
from app.core.media.parser import MediaParserError, parse_media_url


class MediaItem(BaseModel):
    """
    Схема валидации отдельного мультимедийного ресурса исторического события при сохранении.
    Строго ограничивает типы контента, валидирует URL, определяет провайдера
    и формирует безопасный канонический embed_url для встраивания во фрейм.
    """

    # Тип подключаемого медиа-контента
    media_type: Literal["image", "video", "audio", "link"] = Field(
        ...,
        description="Тип медиа-ресурса",
    )

    # Веб-адрес ресурса с протоколом http или https
    url: AnyHttpUrl = Field(
        ...,
        description="Валидный веб-адрес медиа-ресурса с протоколом http или https",
    )

    # Заголовок или подпись под медиа-материалом
    title: str | None = Field(
        default=None,
        max_length=MEDIA_TITLE_MAX_LENGTH,
        description="Название или краткая подпись к медиа-файлу",
    )

    # Внешний сервис размещения или прямой источник для видео- и аудио-материалов
    provider: Literal["youtube", "vk", "rutube", "yandex", "direct"] | None = Field(
        default=None,
        description="Внешний сервис размещения или прямой источник для видео- и аудио-материалов",
    )

    # Канонический адрес для безопасного встраивания ресурса в iframe (формируется сервером)
    embed_url: str | None = Field(
        default=None,
        description="Канонический URL для безопасного встраивания ресурса в iframe (формируется исключительно сервером)",
    )

    # Запрет передачи любых недекларированных ключей в теле полезной нагрузки
    model_config = ConfigDict(extra="forbid")

    @field_validator("url", mode="before")
    @classmethod
    def validate_raw_url(cls, value: object) -> object:
        """
        Предварительная проверка строки URL до парсинга AnyHttpUrl.
        Защищает парсер от атак переполнения (ReDoS) и немедленно отклоняет
        наличие управляющих ASCII-символов (0x00-0x1F, 0x7F).
        """
        if value is None:
            return value

        url_str = value if isinstance(value, str) else str(value)
        if len(url_str) > MEDIA_URL_MAX_LENGTH:
            raise ValueError(
                f"Длина URL медиа-ресурса не может превышать {MEDIA_URL_MAX_LENGTH} символов (передано {len(url_str)})."
            )

        if re.search(r"[\x00-\x1f\x7f]", url_str):
            raise ValueError("URL содержит недопустимые управляющие символы.")

        return value

    @model_validator(mode="after")
    def validate_media_resource(self) -> MediaItem:
        """
        Модельный валидатор согласования медиа-ресурса с модулем ядра app.core.media.parser:
        - Для video и audio: проверяет хост по белому списку, валидирует идентификатор,
          сверяет заявленный провайдер и генерирует доверенный embed_url.
        - Для image и link: сбрасывает embed_url в None и запрещает сторонних провайдеров.
        """
        raw_url = str(self.url)

        if self.media_type in ("video", "audio"):
            # Вызов изолированного модуля ядра app.core.media.parser для синтаксического анализа и классификации URL
            try:
                parsed = parse_media_url(raw_url)
            except MediaParserError as error:
                raise ValueError(str(error)) from error

            # Проверка соответствия заявленного типа контента фактически обнаруженному ресурсу
            if self.media_type == "video" and parsed.media_type != "video":
                raise ValueError(
                    "Указан media_type='video', но переданный ресурс не является видеозаписью."
                )
            if self.media_type == "audio" and parsed.media_type != "audio":
                raise ValueError(
                    "Указан media_type='audio', но переданный ресурс не является аудиозаписью."
                )

            # Защита от подмены провайдера клиентом при несовпадении с фактическим хостом
            if self.provider is not None and self.provider != parsed.provider:
                raise ValueError(
                    f"Заявленный провайдер '{self.provider}' не соответствует "
                    f"фактическому домену URL '{parsed.provider}'."
                )

            # Автоматическое заполнение провайдера при его отсутствии во входящих данных
            if self.provider is None:
                self.provider = parsed.provider

            # Принудительная запись канонического адреса встраивания (перезапись любых клиентских данных)
            self.embed_url = parsed.embed_url

        else:
            # Для статических изображений и ссылок встраивание во фрейм отключено
            self.embed_url = None

            # Изображения и ссылки не поддерживают провайдеров сторонних видео- и аудиоплееров
            if self.provider is not None and self.provider != "direct":
                raise ValueError(
                    f"Для media_type='{self.media_type}' провайдер '{self.provider}' недопустим. "
                    "Допускается только direct или null."
                )

        return self


class MediaPayload(RootModel[list[MediaItem]]):
    """
    Корневая схема коллекции медиа-вложений исторического события при создании и обновлении.
    Ограничивает максимальный объем коллекции до 20 элементов и предоставляет
    прозрачный интерфейс доступа по индексу, длины и итерации.
    """

    # Корневой список элементов медиа с ограничением максимального количества
    root: list[MediaItem] = Field(
        default_factory=list,
        max_length=20,
        description="Список медиа-вложений события (не более 20 элементов)",
    )

    def __iter__(self) -> Iterator[MediaItem]:
        """
        Делегирует итерацию внутреннему списку элементов.
        Позволяет выполнять цикл for item in media_payload:.
        """
        return self.root.__iter__()

    def __getitem__(self, item: int | slice) -> MediaItem | list[MediaItem]:
        """
        Делегирует доступ по индексу или срезу внутреннему списку элементов.
        Позволяет обращаться по синтаксису media_payload[0].
        """
        return self.root[item]

    def __len__(self) -> int:
        """
        Возвращает количество медиа-вложений в коллекции.
        Позволяет использовать стандартную функцию len(media_payload).
        """
        return len(self.root)


class MediaItemOut(BaseModel):
    """
    Схема отдельного медиа-элемента для сериализации ответов API (чтение из базы данных).
    Использует строковые примитивы без валидаторов, белых списков хостов и ограничений длины,
    обеспечивая устойчивость к историческим записям ранних версий и исключая сбои 500 Internal Server Error.
    Клиентский слой безопасности перепроверяет полученные данные перед монтированием в DOM.
    """

    # Тип медиа-ресурса в строковом представлении
    media_type: str = Field(
        ...,
        description="Тип медиа-ресурса",
    )

    # Веб-адрес медиа-ресурса
    url: str = Field(
        ...,
        description="Веб-адрес медиа-ресурса",
    )

    # Название или краткая подпись к медиа-файлу
    title: str | None = Field(
        default=None,
        description="Название или краткая подпись к медиа-файлу",
    )

    # Внешний сервис размещения или прямой источник
    provider: str | None = Field(
        default=None,
        description="Внешний сервис размещения или прямой источник",
    )

    # Канонический URL для встраивания ресурса в iframe
    embed_url: str | None = Field(
        default=None,
        description="Канонический URL для встраивания ресурса в iframe",
    )

    # Игнорирование дополнительных устаревших полей и поддержка чтения из ORM-объектов
    model_config = ConfigDict(
        extra="ignore",
        from_attributes=True,
    )


class MediaPayloadOut(RootModel[list[MediaItemOut]]):
    """
    Корневая схема коллекции медиа-вложений для сериализации ответов API.
    Не ограничивает максимальное количество элементов при чтении и сохраняет
    интерфейс доступа по индексу, длины и итерации.
    """

    # Корневой список элементов медиа без ограничения длины
    root: list[MediaItemOut] = Field(
        default_factory=list,
        description="Список медиа-вложений события для сериализации ответа API",
    )

    @model_validator(mode="before")
    @classmethod
    def filter_corrupted_payload(cls, data: object) -> object:
        """
        Предварительная фильтрация поврежденных и структурно некорректных элементов полезной нагрузки.
        Реализует паттерн Tolerant Reader: отбрасывает элементы, не являющиеся объектами либо
        не содержащие обязательных строковых ключей url и media_type.
        """
        if isinstance(data, cls):
            return data

        is_dict_root = isinstance(data, dict) and "root" in data
        if is_dict_root:
            raw_items = data["root"]
        elif isinstance(data, list):
            raw_items = data
        else:
            return {"root": []} if isinstance(data, dict) else []

        if not isinstance(raw_items, list):
            return {"root": []} if is_dict_root else []

        filtered: list[object] = []
        for item in raw_items:
            if (
                isinstance(item, dict)
                and isinstance(item.get("url"), str)
                and isinstance(item.get("media_type"), str)
            ):
                filtered.append(item)

        return {"root": filtered} if is_dict_root else filtered

    def __iter__(self) -> Iterator[MediaItemOut]:
        """
        Делегирует итерацию внутреннему списку элементов вывода.
        Позволяет выполнять цикл for item in media_payload_out:.
        """
        return self.root.__iter__()

    def __getitem__(self, item: int | slice) -> MediaItemOut | list[MediaItemOut]:
        """
        Делегирует доступ по индексу или срезу внутреннему списку элементов вывода.
        Позволяет обращаться по синтаксису media_payload_out[0].
        """
        return self.root[item]

    def __len__(self) -> int:
        """
        Возвращает количество медиа-вложений в коллекции вывода.
        Позволяет использовать стандартную функцию len(media_payload_out).
        """
        return len(self.root)


# Явный экспорт публичных компонентов модуля валидации и сериализации медиа в алфавитном порядке
__all__: list[str] = [
    "MediaItem",
    "MediaItemOut",
    "MediaPayload",
    "MediaPayloadOut",
]
