"""
Интеграционный тест контроля соответствия схемы базы данных PostgreSQL 18
после накатки миграций Alembic (upgrade head) декларативным ORM-моделям SQLAlchemy.
Использует alembic.autogenerate.compare_metadata для выявления расхождений (schema drift)
по таблицам, столбцам, типам данных, server_default, индексам и ограничениям целостности.
"""

from collections.abc import Sequence
from typing import Any, Final

import pytest
from alembic.autogenerate import compare_metadata
from alembic.runtime.migration import MigrationContext
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import AsyncConnection

from app.models import Base, Event, EventSubmission, RefreshToken, User

# Множество всех таблиц предметной области, обязательных к регистрации в Base.metadata
EXPECTED_DOMAIN_TABLES: Final[frozenset[str]] = frozenset(
    {
        Event.__tablename__,
        User.__tablename__,
        RefreshToken.__tablename__,
        EventSubmission.__tablename__,
    }
)

# Явный реестр исключений для конструкций PostgreSQL, которые Alembic не способен
# сопоставить однозначно (например, функциональные выражения индексов).
# Добавление пар (diff_operation, object_name) допускается исключительно
# после ручной верификации ревизии миграции.
KNOWN_NON_COMPARABLE_CONSTRUCTS: Final[frozenset[tuple[str, str]]] = frozenset(
    {
        # Функциональный GiST-индекс ix_events_int8range_gist по выражению
        # int8range(start_date, end_date_effective, '[]') в таблице events создается
        # ревизией миграции a1b2c3d4e5f6_add_gist_range_index и не поддается
        # однозначному автосравнению в alembic.autogenerate.compare_metadata
        ("remove_index", "ix_events_int8range_gist"),
    }
)


def _flatten_alembic_diffs(raw_diffs: Sequence[Any]) -> list[tuple[Any, ...]]:
    """
    Преобразует результат compare_metadata в плоский список кортежей операций.
    Вложенные списки модификаций одного столбца вида [('modify_type', ...), ...]
    разворачиваются в отдельные кортежи для унифицированной фильтрации и диагностики.
    """
    flattened: list[tuple[Any, ...]] = []
    for item in raw_diffs:
        if isinstance(item, list):
            for sub_item in item:
                if isinstance(sub_item, tuple):
                    flattened.append(sub_item)
                else:
                    flattened.append((sub_item,))
        elif isinstance(item, tuple):
            flattened.append(item)
        else:
            flattened.append((item,))
    return flattened


def _extract_diff_signature(diff_tuple: tuple[Any, ...]) -> tuple[str, str]:
    """
    Извлекает каноническую сигнатуру (operation, target_name) из кортежа расхождения Alembic
    для сопоставления с белым списком KNOWN_NON_COMPARABLE_CONSTRUCTS.
    """
    if not diff_tuple:
        return ("", "")

    operation = str(diff_tuple[0])

    # Операции уровня таблиц, индексов и ограничений целостности
    if len(diff_tuple) == 2:
        target_obj = diff_tuple[1]
        target_name = getattr(target_obj, "name", None) or str(target_obj)
        return (operation, str(target_name))

    # Операции уровня столбцов конкретной таблицы
    if len(diff_tuple) >= 4 and isinstance(diff_tuple[2], str):
        column_ref = diff_tuple[3]
        column_name = getattr(column_ref, "name", column_ref)
        return (operation, f"{diff_tuple[2]}.{column_name}")

    # Прочие форматы диагностических кортежей Alembic
    return (operation, repr(diff_tuple[1:]))


def _filter_unexpected_diffs(raw_diffs: Sequence[Any]) -> list[tuple[Any, ...]]:
    """
    Возвращает список расхождений Alembic, не входящих в явный реестр исключений
    KNOWN_NON_COMPARABLE_CONSTRUCTS.
    """
    return [
        diff_item
        for diff_item in _flatten_alembic_diffs(raw_diffs)
        if _extract_diff_signature(diff_item) not in KNOWN_NON_COMPARABLE_CONSTRUCTS
    ]


@pytest.mark.integration
@pytest.mark.asyncio
async def test_database_schema_matches_models_metadata_after_upgrade_head(
    apply_migrations: None,
    db_connection: AsyncConnection,
) -> None:
    """
    Проверяет отсутствие расхождений (schema drift) между физической схемой тестовой БД
    после выполнения alembic upgrade head и метаданными ORM-моделей Base.metadata.
    """
    registered_tables = set(Base.metadata.tables.keys())
    assert EXPECTED_DOMAIN_TABLES.issubset(registered_tables), (
        "Не все модели зарегистрированы в Base.metadata: "
        f"отсутствуют {EXPECTED_DOMAIN_TABLES - registered_tables}"
    )

    def _inspect_and_compare(sync_conn: Connection) -> list[Any]:
        migration_ctx = MigrationContext.configure(
            connection=sync_conn,
            opts={
                "compare_type": True,
                "compare_server_default": True,
            },
        )
        assert migration_ctx.get_current_revision() is not None, (
            "В тестовой БД не применены миграции Alembic (alembic_version пуст)."
        )
        return compare_metadata(migration_ctx, Base.metadata)

    raw_diffs = await db_connection.run_sync(_inspect_and_compare)
    unexpected_diffs = _filter_unexpected_diffs(raw_diffs)

    assert unexpected_diffs == [], (
        "Обнаружено расхождение между миграциями Alembic (upgrade head) и Base.metadata:\n"
        + "\n".join(repr(diff) for diff in unexpected_diffs)
    )
