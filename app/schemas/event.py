"""
Схемы валидации и сериализации исторических событий на базе Pydantic v2.
Определяет строгие контракты создания (EventCreate), частичного обновления (EventUpdate),
сериализации ответа API (EventResponse), выборки диапазона (EventRangeResponse)
и страницы дочерних записей (EventChildrenPage).
"""

from datetime import datetime
from typing import ClassVar

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from app.core.constants import (
    DEFAULT_COUNTRY_CODE,
    EVENT_DESCRIPTION_MAX_LENGTH,
    MAX_EVENT_COUNTRIES,
    TIMELINE_MAX_TIMESTAMP,
    TIMELINE_MIN_TIMESTAMP,
)
from app.core.enums import (
    CalendarSystem,
    EventCategory,
    EventCountry,
    EventRank,
    EventStatus,
)
from app.schemas.media import MediaPayload, MediaPayloadOut


def _canonicalize_country_codes(codes: list[EventCountry]) -> list[EventCountry]:
    """
    Удаляет дубликаты кодов стран и сортирует список в детерминированном
    алфавитном порядке ASCII по строковому значению перечисления EventCountry.
    """
    return sorted(set(codes), key=lambda code: code.value)


class EventCreate(BaseModel):
    """
    Схема валидации входящих данных для создания нового исторического события.
    Исключает поле статуса модерации (назначается системой автоматически)
    и запрещает передачу недокументированных атрибутов.
    """

    # Заголовок исторического события
    title: str = Field(
        ...,
        min_length=1,
        max_length=255,
        description="Заголовок события",
    )

    # Подробное историческое описание (опционально, ограничено системным лимитом)
    description: str | None = Field(
        default=None,
        max_length=EVENT_DESCRIPTION_MAX_LENGTH,
        description="Развернутое описание исторического контекста",
    )

    # Временная метка начала события в секундах Unix (поддерживает даты до н.э.)
    start_date: int = Field(
        ...,
        description="Временная метка начала события в секундах Unix",
    )

    # Временная метка окончания события в секундах Unix (null для одномоментных событий)
    end_date: int | None = Field(
        default=None,
        description="Временная метка окончания события в секундах Unix",
    )

    # Доменная категория события для группировки и фильтрации
    category: EventCategory = Field(
        ...,
        description="Категория события",
    )

    # Список кодов стран события по ISO 3166-1 alpha-2 или XA
    country_codes: list[EventCountry] = Field(
        default_factory=lambda: [EventCountry(DEFAULT_COUNTRY_CODE)],
        min_length=1,
        max_length=MAX_EVENT_COUNTRIES,
        description="Список кодов стран события по ISO 3166-1 alpha-2 или XA (по умолчанию ['RU'])",
    )

    # Уровень детализации временной шкалы, на котором событие становится видимым
    rank: EventRank = Field(
        default=EventRank.YEAR,
        description="Ранг детализации события",
    )

    # Идентификатор родительского макро-события для древовидной иерархии
    parent_id: int | None = Field(
        default=None,
        description="Идентификатор родительского события",
    )

    # Первоисточник данных или библиографическая ссылка
    source: str | None = Field(
        default=None,
        description="Первоисточник или библиографическая ссылка",
    )

    # Календарная система летоисчисления для фиксации оригинальной даты
    calendar_system: CalendarSystem = Field(
        default=CalendarSystem.GREGORIAN_PROLEPTIC,
        description="Календарная система",
    )

    # Типизированный массив медиа-вложений (до 20 проверенных элементов)
    media_payload: MediaPayload | None = Field(
        default=None,
        description="Типизированный массив медиа-вложений",
    )

    # Запрет передачи любых нерегламентированных полей в теле запроса
    model_config = ConfigDict(extra="forbid")

    @field_validator("country_codes", mode="after")
    @classmethod
    def canonicalize_country_codes(cls, value: list[EventCountry]) -> list[EventCountry]:
        """
        Приводит массив кодов стран к каноническому виду: исключает дубликаты
        и упорядочивает элементы по возрастанию строкового кода ASCII.
        """
        return _canonicalize_country_codes(value)

    @model_validator(mode="after")
    def validate_date_boundaries_and_order(self) -> EventCreate:
        """
        Проверяет хронологическую корректность дат:
        - Вхождение start_date и end_date в глобальные границы шкалы платформы;
        - Соответствие условию end_date >= start_date при наличии даты окончания.
        """
        # Валидация диапазона допустимых значений даты начала события
        if not (TIMELINE_MIN_TIMESTAMP <= self.start_date <= TIMELINE_MAX_TIMESTAMP):
            raise ValueError(
                f"Дата начала события выходит за допустимые границы платформы "
                f"[{TIMELINE_MIN_TIMESTAMP}, {TIMELINE_MAX_TIMESTAMP}]."
            )

        # Валидация даты окончания при ее наличии
        if self.end_date is not None:
            if not (TIMELINE_MIN_TIMESTAMP <= self.end_date <= TIMELINE_MAX_TIMESTAMP):
                raise ValueError(
                    f"Дата окончания события выходит за допустимые границы платформы "
                    f"[{TIMELINE_MIN_TIMESTAMP}, {TIMELINE_MAX_TIMESTAMP}]."
                )

            # Проверка хронологической последовательности границ интервала
            if self.end_date < self.start_date:
                raise ValueError("Дата окончания события не может быть меньше даты начала.")

        return self


class EventUpdate(BaseModel):
    """
    Схема валидации для частичного обновления (PATCH) исторического события.
    Все поля опциональны, однако передача null в обязательные поля запрещена.
    Исключает поле статуса модерации (недоступно для публичного изменения).
    """

    # Список полей таблицы, для которых запрещена установка значения null в базе данных
    NON_NULLABLE_UPDATE_FIELDS: ClassVar[set[str]] = {
        "title",
        "start_date",
        "category",
        "country_codes",
        "rank",
        "calendar_system",
    }

    # Опциональное обновление заголовка
    title: str | None = Field(
        default=None,
        min_length=1,
        max_length=255,
        description="Заголовок события",
    )

    # Опциональное обновление описания (ограничено системным лимитом длины)
    description: str | None = Field(
        default=None,
        max_length=EVENT_DESCRIPTION_MAX_LENGTH,
        description="Развернутое описание",
    )

    # Опциональное обновление даты начала
    start_date: int | None = Field(
        default=None,
        description="Временная метка начала",
    )

    # Опциональное обновление даты окончания (передача явного null сбрасывает дату)
    end_date: int | None = Field(
        default=None,
        description="Временная метка окончания (передача null сбрасывает дату окончания)",
    )

    # Опциональное обновление категории события
    category: EventCategory | None = Field(
        default=None,
        description="Категория события",
    )

    # Опциональное обновление списка кодов стран события
    country_codes: list[EventCountry] | None = Field(
        default=None,
        min_length=1,
        max_length=MAX_EVENT_COUNTRIES,
        description="Список кодов стран события по ISO 3166-1 alpha-2 или XA",
    )

    # Опциональное обновление ранга детализации
    rank: EventRank | None = Field(
        default=None,
        description="Ранг детализации",
    )

    # Опциональное обновление идентификатора родительского события
    parent_id: int | None = Field(
        default=None,
        description="Родительское событие",
    )

    # Опциональное обновление источника данных
    source: str | None = Field(
        default=None,
        description="Источник данных",
    )

    # Опциональное обновление календарной системы
    calendar_system: CalendarSystem | None = Field(
        default=None,
        description="Календарная система",
    )

    # Опциональное обновление медиа-вложений
    media_payload: MediaPayload | None = Field(
        default=None,
        description="Медиа-вложения",
    )

    # Запрет передачи неизвестных полей при обновлении
    model_config = ConfigDict(extra="forbid")

    @field_validator("country_codes", mode="after")
    @classmethod
    def canonicalize_country_codes(
        cls,
        value: list[EventCountry] | None,
    ) -> list[EventCountry] | None:
        """
        Приводит переданный массив кодов стран к каноническому виду без дубликатов
        и с детерминированной сортировкой по ASCII.
        """
        if value is None:
            return None
        return _canonicalize_country_codes(value)

    @model_validator(mode="after")
    def validate_patch_rules(self) -> EventUpdate:
        """
        Проверяет бизнес-правила частичного обновления:
        - Защиту от установки null в колонки со строгим ограничением NOT NULL;
        - Попадание измененных меток дат в системные границы шкалы;
        - Корректность соотношения end_date >= start_date при их одновременной передаче.
        """
        # Проверка попытки сброса обязательных полей в null через явную передачу в payload
        for field_name in self.model_fields_set:
            if field_name in self.NON_NULLABLE_UPDATE_FIELDS and getattr(self, field_name) is None:
                raise ValueError(f"Поле '{field_name}' не может быть пустым (null).")

        # Проверка границ даты начала при ее передаче
        if (
            "start_date" in self.model_fields_set
            and self.start_date is not None
            and not (TIMELINE_MIN_TIMESTAMP <= self.start_date <= TIMELINE_MAX_TIMESTAMP)
        ):
            raise ValueError(
                f"Дата начала события выходит за допустимые границы платформы "
                f"[{TIMELINE_MIN_TIMESTAMP}, {TIMELINE_MAX_TIMESTAMP}]."
            )

        # Проверка границ даты окончания при ее передаче
        if (
            "end_date" in self.model_fields_set
            and self.end_date is not None
            and not (TIMELINE_MIN_TIMESTAMP <= self.end_date <= TIMELINE_MAX_TIMESTAMP)
        ):
            raise ValueError(
                f"Дата окончания события выходит за допустимые границы платформы "
                f"[{TIMELINE_MIN_TIMESTAMP}, {TIMELINE_MAX_TIMESTAMP}]."
            )

        # Проверка согласованности интервала при обновлении обоих полей
        if (
            "start_date" in self.model_fields_set
            and "end_date" in self.model_fields_set
            and self.start_date is not None
            and self.end_date is not None
            and self.end_date < self.start_date
        ):
            raise ValueError("Дата окончания события не может быть меньше даты начала.")

        return self


class EventResponse(BaseModel):
    """
    Схема ответа API с полными атрибутами исторического события.
    Исключает служебную колонку end_date_effective и поддерживает маппинг из ORM.
    Схема ответа терпима к историческим данным, записанным в базу данных по ранним
    правилам валидации (использует MediaPayloadOut без повторного парсинга URL
    и без ограничения длины description для обратной совместимости).
    """

    # Уникальный суррогатный идентификатор события в базе данных
    id: int = Field(
        ...,
        description="Первичный ключ события",
    )

    # Краткий заголовок события
    title: str = Field(
        ...,
        description="Заголовок события",
    )

    # Полный исторический контекст (null при отсутствии, без ограничения max_length)
    description: str | None = Field(
        ...,
        description="Описание события",
    )

    # Временная метка начала события в секундах Unix
    start_date: int = Field(
        ...,
        description="Метка начала в секундах Unix",
    )

    # Временная метка окончания события в секундах Unix
    end_date: int | None = Field(
        ...,
        description="Метка окончания в секундах Unix",
    )

    # Тематическая категория события (поддерживает пользовательские категории)
    category: str = Field(
        ...,
        max_length=50,
        description=(
            "Тематическая категория события. Значение переносится из колонки "
            "events.category без ограничения перечислением для поддержки пользовательских категорий."
        ),
    )

    # Список кодов стран события по ISO 3166-1 alpha-2 или XA
    country_codes: list[EventCountry] = Field(
        ...,
        description="Список кодов стран события по ISO 3166-1 alpha-2 или XA",
    )

    # Ранг детализации временной шкалы
    rank: EventRank = Field(
        ...,
        description="Ранг детализации",
    )

    # Идентификатор родительского события
    parent_id: int | None = Field(
        ...,
        description="Идентификатор родителя",
    )

    # Первоисточник информации
    source: str | None = Field(
        ...,
        description="Источник",
    )

    # Календарная система летоисчисления
    calendar_system: CalendarSystem = Field(
        ...,
        description="Календарная система",
    )

    # Типизированный массив медиа-ресурсов для сериализации ответа API
    media_payload: MediaPayloadOut | None = Field(
        ...,
        description="Медиа-данные",
    )

    # Текущий статус модерации события
    status: EventStatus = Field(
        ...,
        description="Статус модерации",
    )

    # Системная временная метка создания записи
    created_at: datetime = Field(
        ...,
        description="Метка времени создания записи",
    )

    # Системная временная метка последнего изменения записи
    updated_at: datetime = Field(
        ...,
        description="Метка времени последнего обновления",
    )

    # Включение режима автоматического считывания атрибутов из ORM-моделей SQLAlchemy
    model_config = ConfigDict(from_attributes=True)


class EventRangeResponse(EventResponse):
    """
    Схема ответа API для интервальной выборки событий таймлайна (/events/range).

    Наследует все атрибуты EventResponse и дополняется счетчиком collapsed_children_count,
    отражающим количество прямых подтвержденных потомков, чей ранг скрыт текущим масштабом.
    Автоматически нормализует значение None в 0 для сущностей, инстанцированных вне подзапроса.
    """

    collapsed_children_count: int = Field(
        default=0,
        ge=0,
        description="Количество скрытых текущим масштабом прямых дочерних событий",
    )

    @field_validator("collapsed_children_count", mode="before")
    @classmethod
    def normalize_collapsed_count(cls, value: object) -> object:
        """
        Преобразует None в 0 для безопасной валидации ORM-объектов,
        у которых атрибут collapsed_children_count не был загружен через with_expression.
        """
        if value is None:
            return 0
        return value


class EventChildrenPage(BaseModel):
    """
    Схема ответа API для постраничной выдачи списка дочерних исторических событий (/events/{event_id}/children).

    Содержит список элементов страницы, общее количество подтвержденных потомков родительского события
    и параметры пагинации (смещение и лимит).
    """

    items: list[EventResponse] = Field(
        default_factory=list,
        description="Список дочерних исторических событий",
    )
    total: int = Field(
        ...,
        ge=0,
        description="Общее количество подтвержденных дочерних событий",
    )
    skip: int = Field(
        default=0,
        ge=0,
        description="Количество пропущенных записей",
    )
    limit: int = Field(
        default=100,
        ge=1,
        description="Предельный размер страницы выборки",
    )

    model_config = ConfigDict(from_attributes=True)


# Декларирование публичного контракта модуля схем событий в алфавитном порядке
__all__: list[str] = [
    "EventChildrenPage",
    "EventCreate",
    "EventRangeResponse",
    "EventResponse",
    "EventUpdate",
]
