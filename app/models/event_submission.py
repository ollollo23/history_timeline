"""
ORM-модель буферной таблицы теневых копий событий (заявок на публикацию и правку).
Определяет реляционную схему таблицы event_submissions с полным снимком полей события,
метаданными оптимистической блокировки, ограничениями целостности и частичным уникальным индексом.
"""

from datetime import datetime
from typing import Any, Final

from sqlalchemy import (
    BIGINT,
    CheckConstraint,
    ForeignKey,
    Identity,
    Index,
    Integer,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, TIMESTAMP
from sqlalchemy.orm import Mapped, mapped_column

from app.core.constants import (
    COUNTRY_CODE_LENGTH,
    DEFAULT_COUNTRY_CODE,
    MAX_EVENT_COUNTRIES,
    TIMELINE_MAX_TIMESTAMP,
    TIMELINE_MIN_TIMESTAMP,
)
from app.core.enums import (
    CalendarSystem,
    EventCountry,
    EventRank,
    SubmissionOperation,
    SubmissionStatus,
)
from app.models.base import Base

# Строковый перечень разрешенных кодов стран из перечисления EventCountry для SQL-выражений CHECK
_ALLOWED_COUNTRIES_SQL: Final[str] = ", ".join(f"'{country.value}'" for country in EventCountry)


class EventSubmission(Base):
    """
    ORM-модель буферной заявки на создание или редактирование исторического события.

    Поддерживает:
    - Хранение полного снимка предлагаемого состояния события до его одобрения модератором.
    - Разделение операций создания нового события (create) и правки существующего (update).
    - Оптимистическую блокировку при правках через фиксацию метки версии base_updated_at.
    - Защиту от дублирующих ожидающих правок одного события от одного автора через частичный индекс.
    - Проверку реляционных инвариантов дат, рангов, календарных систем, стран и структуры JSONB-медиа.
    - Полный отказ от ORM-связей relationship для исключения ленивых загрузок в asyncpg.
    """

    # Явное закрепление имени буферной таблицы в схеме реляционной базы данных
    __tablename__ = "event_submissions"

    # Декларативные проверочные ограничения целостности и индексы таблицы
    __table_args__ = (
        # Контроль допустимых типов операций над буферной заявкой
        CheckConstraint(
            f"operation IN ("
            f"'{SubmissionOperation.CREATE.value}', "
            f"'{SubmissionOperation.UPDATE.value}')",
            name="ck_event_submissions_operation_allowed",
        ),
        # Контроль допустимых статусов жизненного цикла заявки
        CheckConstraint(
            f"status IN ("
            f"'{SubmissionStatus.PENDING.value}', "
            f"'{SubmissionStatus.APPROVED.value}', "
            f"'{SubmissionStatus.REJECTED.value}', "
            f"'{SubmissionStatus.WITHDRAWN.value}')",
            name="ck_event_submissions_status_allowed",
        ),
        # Обязательность привязки к целевому событию для заявок на редактирование
        CheckConstraint(
            f"operation <> '{SubmissionOperation.UPDATE.value}' OR event_id IS NOT NULL",
            name="ck_event_submissions_update_requires_event",
        ),
        # Обязательность фиксации исходной версии события для заявок на редактирование
        CheckConstraint(
            f"operation <> '{SubmissionOperation.UPDATE.value}' OR base_updated_at IS NOT NULL",
            name="ck_event_submissions_update_requires_base_version",
        ),
        # Синхронность финальных статусов модерации (approved/rejected) и метки времени reviewed_at
        CheckConstraint(
            f"(status IN ('{SubmissionStatus.APPROVED.value}', '{SubmissionStatus.REJECTED.value}') "
            f"AND reviewed_at IS NOT NULL) OR "
            f"(status NOT IN ('{SubmissionStatus.APPROVED.value}', '{SubmissionStatus.REJECTED.value}') "
            f"AND reviewed_at IS NULL)",
            name="ck_event_submissions_review_state",
        ),
        # Бизнес-правило снимка: дата окончания не может предшествовать дате начала
        CheckConstraint(
            "end_date IS NULL OR end_date >= start_date",
            name="ck_event_submissions_end_after_start",
        ),
        # Контроль допустимых уровней детализации (рангов) в снимке события
        CheckConstraint(
            f"rank IN ("
            f"'{EventRank.CENTURY.value}', "
            f"'{EventRank.DECADE.value}', "
            f"'{EventRank.YEAR.value}', "
            f"'{EventRank.MONTH.value}', "
            f"'{EventRank.DAY.value}', "
            f"'{EventRank.HOUR.value}', "
            f"'{EventRank.MINUTE.value}', "
            f"'{EventRank.SECOND.value}')",
            name="ck_event_submissions_rank_allowed",
        ),
        # Контроль поддерживаемых календарных систем в снимке события
        CheckConstraint(
            f"calendar_system IN ("
            f"'{CalendarSystem.GREGORIAN_PROLEPTIC.value}', "
            f"'{CalendarSystem.JULIAN.value}')",
            name="ck_event_submissions_calendar_allowed",
        ),
        # Контроль вхождения даты начала снимка в глобальные физические границы таймлайна
        CheckConstraint(
            f"start_date >= {TIMELINE_MIN_TIMESTAMP} AND start_date <= {TIMELINE_MAX_TIMESTAMP}",
            name="ck_event_submissions_start_date_bounds",
        ),
        # Контроль вхождения даты окончания снимка в глобальные физические границы таймлайна
        CheckConstraint(
            "end_date IS NULL OR ("
            f"end_date >= {TIMELINE_MIN_TIMESTAMP} AND end_date <= {TIMELINE_MAX_TIMESTAMP})",
            name="ck_event_submissions_end_date_bounds",
        ),
        # Контроль формата медиа-вложений снимка: допустим только JSON-массив либо NULL
        CheckConstraint(
            "media_payload IS NULL OR jsonb_typeof(media_payload) = 'array'",
            name="ck_event_submissions_media_payload_is_array",
        ),
        # Контроль размерности, допустимого объема (от 1 до 200) и отсутствия NULL-элементов в country_codes
        CheckConstraint(
            f"cardinality(country_codes) BETWEEN 1 AND {MAX_EVENT_COUNTRIES} "
            "AND array_ndims(country_codes) = 1 "
            f"AND array_position(country_codes, NULL::varchar({COUNTRY_CODE_LENGTH})) IS NULL",
            name="ck_event_submissions_country_codes_bounds",
        ),
        # Контроль принадлежности всех кодов в массиве country_codes справочнику EventCountry
        CheckConstraint(
            f"country_codes <@ ARRAY[{_ALLOWED_COUNTRIES_SQL}]::varchar({COUNTRY_CODE_LENGTH})[]",
            name="ck_event_submissions_country_codes_allowed",
        ),
        # Индекс для очереди модерации по статусу и времени поступления заявки
        Index(
            "ix_event_submissions_status_created_at",
            "status",
            "created_at",
        ),
        # Индекс для выборки личного списка заявок конкретного автора
        Index(
            "ix_event_submissions_author_id_created_at",
            "author_id",
            "created_at",
        ),
        # Индекс для поиска заявок, относящихся к конкретному историческому событию
        Index(
            "ix_event_submissions_event_id",
            "event_id",
        ),
        # Частичный уникальный индекс: не более одной ожидающей заявки на правку события от автора
        Index(
            "uq_event_submissions_pending_update_per_author",
            "author_id",
            "event_id",
            unique=True,
            postgresql_where=text(
                f"status = '{SubmissionStatus.PENDING.value}' "
                f"AND operation = '{SubmissionOperation.UPDATE.value}'"
            ),
        ),
    )

    # --- Служебные колонки жизненного цикла заявки ---

    # Первичный суррогатный ключ со стандартом генерации SQL IDENTITY
    id: Mapped[int] = mapped_column(
        Integer,
        Identity(),
        primary_key=True,
    )

    # Тип предлагаемой операции: создание нового события ('create') или правка ('update')
    operation: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
    )

    # Ссылка на изменяемое событие (NULL для новых событий до момента их одобрения)
    event_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("events.id", ondelete="CASCADE"),
        nullable=True,
    )

    # Временная метка версии события на момент подготовки правки для оптимистической блокировки
    base_updated_at: Mapped[datetime | None] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=True,
    )

    # Текущий статус рассмотрения заявки (pending, approved, rejected, withdrawn)
    status: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        server_default=SubmissionStatus.PENDING.value,
    )

    # Автор заявки (удаление пользователя запрещено при наличии связанных заявок)
    author_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="RESTRICT"),
        nullable=False,
    )

    # Модератор, вынесший решение по заявке (заполняется на этапе рассмотрения в шаге 5б)
    reviewer_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )

    # Комментарий модератора с обоснованием решения (заполняется на этапе рассмотрения)
    review_comment: Mapped[str | None] = mapped_column(
        Text,
        nullable=True,
    )

    # Временная метка вынесения модераторского решения (UTC)
    reviewed_at: Mapped[datetime | None] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=True,
    )

    # Системная временная метка создания заявки (UTC)
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=False,
        server_default=func.now(),
    )

    # Системная временная метка последнего изменения заявки в ORM (UTC)
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    # --- Колонки полного снимка исторического события ---

    # Предлагаемый заголовок исторического события
    title: Mapped[str] = mapped_column(
        String(255),
        nullable=False,
    )

    # Предлагаемое развернутое описание в формате Markdown
    description: Mapped[str | None] = mapped_column(
        Text,
        nullable=True,
    )

    # Предлагаемая временная метка начала события в секундах Unix
    start_date: Mapped[int] = mapped_column(
        BIGINT,
        nullable=False,
    )

    # Предлагаемая временная метка окончания события в секундах Unix (NULL для точечных событий)
    end_date: Mapped[int | None] = mapped_column(
        BIGINT,
        nullable=True,
    )

    # Предлагаемая тематическая категория события
    category: Mapped[str] = mapped_column(
        String(50),
        nullable=False,
    )

    # Предлагаемый массив двухбуквенных кодов стран ISO 3166-1 alpha-2 (или условного кода XA),
    # к которым относится историческое событие (по умолчанию ['RU'])
    country_codes: Mapped[list[str]] = mapped_column(
        ARRAY(String(COUNTRY_CODE_LENGTH)),
        nullable=False,
        server_default=text(f"'{{{DEFAULT_COUNTRY_CODE}}}'::character varying[]"),
    )

    # Предлагаемый уровень детализации (ранг масштаба) события
    rank: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        server_default=EventRank.YEAR.value,
    )

    # Предлагаемый внешний ключ на родительское событие
    parent_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("events.id", ondelete="SET NULL"),
        nullable=True,
    )

    # Предлагаемый библиографический источник или подтверждающая ссылка
    source: Mapped[str | None] = mapped_column(
        Text,
        nullable=True,
    )

    # Предлагаемая календарная система летоисчисления
    calendar_system: Mapped[str] = mapped_column(
        String(24),
        nullable=False,
        server_default=CalendarSystem.GREGORIAN_PROLEPTIC.value,
    )

    # Предлагаемый JSONB-массив проверенных медиа-вложений либо SQL NULL
    media_payload: Mapped[list[dict[str, Any]] | None] = mapped_column(
        JSONB(none_as_null=True),
        nullable=True,
    )


# Явное декларирование публичного интерфейса модуля
__all__: list[str] = ["EventSubmission"]
