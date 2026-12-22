"""
Схемы валидации и сериализации для буферного контура пользовательских заявок
на создание и редактирование исторических событий (Pydantic v2).
Переиспользует строгие правила валидации EventCreate и EventUpdate без дублирования,
добавляет контроль версии base_updated_at для оптимистической блокировки при правках
и определяет контракты сериализации ответов SubmissionResponse и SubmissionPage.
"""

from datetime import datetime

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from app.core.enums import (
    CalendarSystem,
    EventCountry,
    EventRank,
    SubmissionOperation,
    SubmissionStatus,
)
from app.schemas.event import EventCreate, EventUpdate, MediaPayloadOut


class SubmissionCreate(EventCreate):
    """
    Схема валидации входящих данных при создании заявки на новое историческое событие.

    Полностью наследует поля, запрет лишних атрибутов (extra="forbid") и валидаторы
    схемы EventCreate, включая проверку хронологических границ, рангов детализации,
    канонизацию списка кодов стран country_codes (по умолчанию ['RU']) и строгую
    канонизацию массива медиа-вложений MediaPayload.
    """


class EventEditProposal(EventUpdate):
    """
    Схема валидации предложения по редактированию опубликованного исторического события.

    Наследует опциональные поля, запрет лишних атрибутов (extra="forbid") и проверки
    схемы EventUpdate (включая канонизацию списка стран country_codes и запрет явного null
    для обязательных колонок), дополняя их обязательной меткой версии base_updated_at
    с часовым поясом для оптимистической блокировки и требованием наличия хотя бы
    одного изменяемого поля.
    """

    # Временная метка последнего обновления события на момент его чтения клиентом
    base_updated_at: AwareDatetime = Field(
        ...,
        description="Метка времени updated_at изменяемого события с часовым поясом",
    )

    @model_validator(mode="after")
    def validate_has_proposed_changes(self) -> EventEditProposal:
        """
        Проверяет, что помимо обязательной версии base_updated_at в запросе
        передано хотя бы одно поле исторического события для модификации
        (включая явную передачу null для очистки необязательных атрибутов).
        """
        proposed_fields = self.model_fields_set - {"base_updated_at"}
        if not proposed_fields:
            raise ValueError(
                "Кроме base_updated_at необходимо передать хотя бы одно поле для изменения события."
            )
        return self


class SubmissionResponse(BaseModel):
    """
    Схема ответа API с полным представлением буферной заявки на создание или правку события.

    Поддерживает прямую сериализацию из ORM-модели EventSubmission (from_attributes=True),
    использует терпимую схему MediaPayloadOut для чтения сохраненного JSONB-массива
    и исключает внутренний идентификатор проверяющего модератора reviewer_id.
    """

    # Служебные атрибуты жизненного цикла заявки
    id: int = Field(
        ...,
        description="Первичный ключ буферной заявки",
    )
    operation: SubmissionOperation = Field(
        ...,
        description="Тип операции заявки (create или update)",
    )
    event_id: int | None = Field(
        ...,
        description="Идентификатор изменяемого события (null для новых событий)",
    )
    status: SubmissionStatus = Field(
        ...,
        description="Текущий статус рассмотрения заявки",
    )
    base_updated_at: datetime | None = Field(
        ...,
        description="Опорная версия события для оптимистической блокировки при правке",
    )

    # Атрибуты полного снимка исторического события
    title: str = Field(
        ...,
        description="Предлагаемый заголовок события",
    )
    description: str | None = Field(
        ...,
        description="Предлагаемое описание события в формате Markdown",
    )
    start_date: int = Field(
        ...,
        description="Предлагаемая временная метка начала в секундах Unix",
    )
    end_date: int | None = Field(
        ...,
        description="Предлагаемая временная метка окончания в секундах Unix",
    )
    category: str = Field(
        ...,
        description="Предлагаемая тематическая категория события",
    )
    country_codes: list[EventCountry] = Field(
        ...,
        description="Предлагаемый список кодов стран события по ISO 3166-1 alpha-2 или XA",
    )
    rank: EventRank = Field(
        ...,
        description="Предлагаемый ранг детализации события",
    )
    parent_id: int | None = Field(
        ...,
        description="Предлагаемый идентификатор родительского события",
    )
    source: str | None = Field(
        ...,
        description="Предлагаемый первоисточник информации",
    )
    calendar_system: CalendarSystem = Field(
        ...,
        description="Предлагаемая календарная система летоисчисления",
    )
    media_payload: MediaPayloadOut | None = Field(
        ...,
        description="Предлагаемый массив медиа-вложений события",
    )

    # Сведения об авторе и результате рассмотрения модератором
    author_id: int = Field(
        ...,
        description="Идентификатор пользователя-автора заявки",
    )
    review_comment: str | None = Field(
        ...,
        description="Комментарий модератора по итогам рассмотрения заявки",
    )
    reviewed_at: datetime | None = Field(
        ...,
        description="Временная метка вынесения модераторского решения",
    )

    # Системные метки времени создания и обновления записи
    created_at: datetime = Field(
        ...,
        description="Временная метка создания заявки",
    )
    updated_at: datetime = Field(
        ...,
        description="Временная метка последнего обновления заявки",
    )

    model_config = ConfigDict(from_attributes=True)


class SubmissionPage(BaseModel):
    """
    Схема ответа API для постраничной выдачи списка заявок пользователя.
    """

    items: list[SubmissionResponse] = Field(
        ...,
        description="Список заявок на текущей странице выборки",
    )
    total: int = Field(
        ...,
        ge=0,
        description="Общее количество заявок, удовлетворяющих критериям фильтрации",
    )
    skip: int = Field(
        ...,
        ge=0,
        description="Количество пропущенных записей выборки",
    )
    limit: int = Field(
        ...,
        ge=1,
        description="Максимальный размер страницы выборки",
    )

    model_config = ConfigDict(extra="forbid")


# Явное декларирование публичного интерфейса модуля в строгом алфавитном порядке
__all__: list[str] = [
    "EventEditProposal",
    "SubmissionCreate",
    "SubmissionPage",
    "SubmissionResponse",
]
