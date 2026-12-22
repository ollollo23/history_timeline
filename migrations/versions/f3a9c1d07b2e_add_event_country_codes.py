"""add_event_country_codes

Revision ID: f3a9c1d07b2e
Revises: e4b7c2d9a1f3
Create Date: 2026-12-03 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# Идентификаторы ревизий миграций Alembic
revision: str = "f3a9c1d07b2e"
down_revision: str | Sequence[str] | None = "e4b7c2d9a1f3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Локальный автономный перечень всех 196 допустимых кодов стран (195 государств ООН и код XA)
# в каноническом порядке: приоритетные RU и XA, далее 194 кода ISO 3166-1 alpha-2 по алфавиту
_ALLOWED_COUNTRY_CODES: tuple[str, ...] = (
    "RU",
    "XA",
    "AD",
    "AE",
    "AF",
    "AG",
    "AL",
    "AM",
    "AO",
    "AR",
    "AT",
    "AU",
    "AZ",
    "BA",
    "BB",
    "BD",
    "BE",
    "BF",
    "BG",
    "BH",
    "BI",
    "BJ",
    "BN",
    "BO",
    "BR",
    "BS",
    "BT",
    "BW",
    "BY",
    "BZ",
    "CA",
    "CD",
    "CF",
    "CG",
    "CH",
    "CI",
    "CL",
    "CM",
    "CN",
    "CO",
    "CR",
    "CU",
    "CV",
    "CY",
    "CZ",
    "DE",
    "DJ",
    "DK",
    "DM",
    "DO",
    "DZ",
    "EC",
    "EE",
    "EG",
    "ER",
    "ES",
    "ET",
    "FI",
    "FJ",
    "FM",
    "FR",
    "GA",
    "GB",
    "GD",
    "GE",
    "GH",
    "GM",
    "GN",
    "GQ",
    "GR",
    "GT",
    "GW",
    "GY",
    "HN",
    "HR",
    "HT",
    "HU",
    "ID",
    "IE",
    "IL",
    "IN",
    "IQ",
    "IR",
    "IS",
    "IT",
    "JM",
    "JO",
    "JP",
    "KE",
    "KG",
    "KH",
    "KI",
    "KM",
    "KN",
    "KP",
    "KR",
    "KW",
    "KZ",
    "LA",
    "LB",
    "LC",
    "LI",
    "LK",
    "LR",
    "LS",
    "LT",
    "LU",
    "LV",
    "LY",
    "MA",
    "MC",
    "MD",
    "ME",
    "MG",
    "MH",
    "MK",
    "ML",
    "MM",
    "MN",
    "MR",
    "MT",
    "MU",
    "MV",
    "MW",
    "MX",
    "MY",
    "MZ",
    "NA",
    "NE",
    "NG",
    "NI",
    "NL",
    "NO",
    "NP",
    "NR",
    "NZ",
    "OM",
    "PA",
    "PE",
    "PG",
    "PH",
    "PK",
    "PL",
    "PS",
    "PT",
    "PW",
    "PY",
    "QA",
    "RO",
    "RS",
    "RW",
    "SA",
    "SB",
    "SC",
    "SD",
    "SE",
    "SG",
    "SI",
    "SK",
    "SL",
    "SM",
    "SN",
    "SO",
    "SR",
    "SS",
    "ST",
    "SV",
    "SY",
    "SZ",
    "TD",
    "TG",
    "TH",
    "TJ",
    "TL",
    "TM",
    "TN",
    "TO",
    "TR",
    "TT",
    "TV",
    "TZ",
    "UA",
    "UG",
    "US",
    "UY",
    "UZ",
    "VA",
    "VC",
    "VE",
    "VN",
    "VU",
    "WS",
    "YE",
    "ZA",
    "ZM",
    "ZW",
)

# SQL-список строковых литералов допустимых кодов стран для проверочных ограничений CHECK
_ALLOWED_COUNTRIES_SQL: str = ", ".join(f"'{code}'" for code in _ALLOWED_COUNTRY_CODES)


def upgrade() -> None:
    """
    Применение миграции: добавление массива кодов стран country_codes в таблицы
    events и event_submissions, установка проверочных ограничений целостности
    и создание инвертированного GIN-индекса на таблице events.
    """
    # 1. Добавление колонки country_codes в основную таблицу events
    op.add_column(
        "events",
        sa.Column(
            "country_codes",
            postgresql.ARRAY(sa.String(length=2)),
            server_default=sa.text("'{RU}'::character varying[]"),
            nullable=False,
        ),
    )

    # 2. Добавление колонки country_codes в буферную таблицу заявок event_submissions
    op.add_column(
        "event_submissions",
        sa.Column(
            "country_codes",
            postgresql.ARRAY(sa.String(length=2)),
            server_default=sa.text("'{RU}'::character varying[]"),
            nullable=False,
        ),
    )

    # 3. Создание проверочных ограничений целостности для таблицы events
    op.create_check_constraint(
        "ck_events_country_codes_bounds",
        "events",
        "cardinality(country_codes) BETWEEN 1 AND 200 "
        "AND array_ndims(country_codes) = 1 "
        "AND array_position(country_codes, NULL::varchar(2)) IS NULL",
    )
    op.create_check_constraint(
        "ck_events_country_codes_allowed",
        "events",
        f"country_codes <@ ARRAY[{_ALLOWED_COUNTRIES_SQL}]::varchar(2)[]",
    )

    # 4. Создание проверочных ограничений целостности для таблицы event_submissions
    op.create_check_constraint(
        "ck_event_submissions_country_codes_bounds",
        "event_submissions",
        "cardinality(country_codes) BETWEEN 1 AND 200 "
        "AND array_ndims(country_codes) = 1 "
        "AND array_position(country_codes, NULL::varchar(2)) IS NULL",
    )
    op.create_check_constraint(
        "ck_event_submissions_country_codes_allowed",
        "event_submissions",
        f"country_codes <@ ARRAY[{_ALLOWED_COUNTRIES_SQL}]::varchar(2)[]",
    )

    # 5. Создание инвертированного GIN-индекса для фильтрации событий по перекрытию массивов стран
    op.create_index(
        "ix_events_country_codes_gin",
        "events",
        ["country_codes"],
        unique=False,
        postgresql_using="gin",
    )


def downgrade() -> None:
    """
    Откат миграции: удаление GIN-индекса, проверочных ограничений CHECK
    и колонок country_codes из таблиц event_submissions и events в обратном порядке.
    """
    # 1. Удаление инвертированного GIN-индекса с таблицы events
    op.drop_index(
        "ix_events_country_codes_gin",
        table_name="events",
    )

    # 2. Удаление проверочных ограничений целостности с таблицы event_submissions
    op.drop_constraint(
        "ck_event_submissions_country_codes_allowed",
        "event_submissions",
        type_="check",
    )
    op.drop_constraint(
        "ck_event_submissions_country_codes_bounds",
        "event_submissions",
        type_="check",
    )

    # 3. Удаление проверочных ограничений целостности с таблицы events
    op.drop_constraint(
        "ck_events_country_codes_allowed",
        "events",
        type_="check",
    )
    op.drop_constraint(
        "ck_events_country_codes_bounds",
        "events",
        type_="check",
    )

    # 4. Удаление колонки country_codes из таблицы event_submissions
    op.drop_column("event_submissions", "country_codes")

    # 5. Удаление колонки country_codes из таблицы events
    op.drop_column("events", "country_codes")
