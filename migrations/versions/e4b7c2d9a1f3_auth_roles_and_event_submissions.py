"""auth_roles_and_event_submissions

Revision ID: e4b7c2d9a1f3
Revises: d7e8f9a0b1c2
Create Date: 2026-11-17 10:00:00.000000

"""

from collections.abc import Sequence

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# Идентификаторы ревизий миграций Alembic
revision: str = "e4b7c2d9a1f3"
down_revision: str | Sequence[str] | None = "d7e8f9a0b1c2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """
    Применение миграции: создание таблиц users, refresh_tokens и event_submissions.

    Формирует реляционный контур аутентификации, ролевой модели доступа,
    ротации сессионных refresh-токенов и буферной таблицы теневых копий событий
    со всеми проверочными ограничениями, внешними ключами и индексами.
    """
    # 1. Создание таблицы учетных записей пользователей users
    op.create_table(
        "users",
        sa.Column("id", sa.Integer(), sa.Identity(), nullable=False),
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column("display_name", sa.String(length=64), nullable=False),
        sa.Column("role", sa.String(length=16), server_default="user", nullable=False),
        sa.Column(
            "is_active",
            sa.Boolean(),
            server_default=sa.text("true"),
            nullable=False,
        ),
        sa.Column(
            "token_version",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column(
            "failed_login_count",
            sa.SmallInteger(),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.Column("locked_until", postgresql.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("last_login_at", postgresql.TIMESTAMP(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            postgresql.TIMESTAMP(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            postgresql.TIMESTAMP(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("email", name="uq_users_email"),
        sa.CheckConstraint("email = lower(email)", name="ck_users_email_lowercase"),
        sa.CheckConstraint("role IN ('user', 'admin')", name="ck_users_role_allowed"),
        sa.CheckConstraint(
            "char_length(btrim(display_name)) > 0",
            name="ck_users_display_name_not_blank",
        ),
        sa.CheckConstraint(
            "failed_login_count >= 0",
            name="ck_users_failed_login_count_non_negative",
        ),
        sa.CheckConstraint(
            "token_version >= 0",
            name="ck_users_token_version_non_negative",
        ),
    )

    # 2. Создание таблицы сессионных токенов обновления refresh_tokens
    op.create_table(
        "refresh_tokens",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("family_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("expires_at", postgresql.TIMESTAMP(timezone=True), nullable=False),
        sa.Column("revoked_at", postgresql.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("replaced_by_id", sa.BigInteger(), nullable=True),
        sa.Column(
            "created_at",
            postgresql.TIMESTAMP(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["replaced_by_id"],
            ["refresh_tokens.id"],
            ondelete="SET NULL",
        ),
        sa.UniqueConstraint("token_hash", name="uq_refresh_tokens_token_hash"),
        sa.CheckConstraint(
            "char_length(token_hash) = 64",
            name="ck_refresh_tokens_token_hash_length",
        ),
        sa.CheckConstraint(
            "expires_at > created_at",
            name="ck_refresh_tokens_expires_after_created",
        ),
    )
    op.create_index(
        "ix_refresh_tokens_user_id",
        "refresh_tokens",
        ["user_id"],
        unique=False,
    )
    op.create_index(
        "ix_refresh_tokens_family_id",
        "refresh_tokens",
        ["family_id"],
        unique=False,
    )
    op.create_index(
        "ix_refresh_tokens_expires_at",
        "refresh_tokens",
        ["expires_at"],
        unique=False,
    )

    # 3. Создание буферной таблицы теневых копий событий event_submissions
    op.create_table(
        "event_submissions",
        sa.Column("id", sa.Integer(), sa.Identity(), nullable=False),
        sa.Column("operation", sa.String(length=16), nullable=False),
        sa.Column("event_id", sa.Integer(), nullable=True),
        sa.Column(
            "base_updated_at",
            postgresql.TIMESTAMP(timezone=True),
            nullable=True,
        ),
        sa.Column(
            "status",
            sa.String(length=16),
            server_default="pending",
            nullable=False,
        ),
        sa.Column("author_id", sa.Integer(), nullable=False),
        sa.Column("reviewer_id", sa.Integer(), nullable=True),
        sa.Column("review_comment", sa.Text(), nullable=True),
        sa.Column("reviewed_at", postgresql.TIMESTAMP(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            postgresql.TIMESTAMP(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            postgresql.TIMESTAMP(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("title", sa.String(length=255), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("start_date", sa.BIGINT(), nullable=False),
        sa.Column("end_date", sa.BIGINT(), nullable=True),
        sa.Column("category", sa.String(length=50), nullable=False),
        sa.Column("rank", sa.String(length=16), server_default="year", nullable=False),
        sa.Column("parent_id", sa.Integer(), nullable=True),
        sa.Column("source", sa.Text(), nullable=True),
        sa.Column(
            "calendar_system",
            sa.String(length=24),
            server_default="gregorian_proleptic",
            nullable=False,
        ),
        sa.Column(
            "media_payload",
            postgresql.JSONB(none_as_null=True),
            nullable=True,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.ForeignKeyConstraint(["event_id"], ["events.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["author_id"], ["users.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["reviewer_id"], ["users.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["parent_id"], ["events.id"], ondelete="SET NULL"),
        sa.CheckConstraint(
            "operation IN ('create', 'update')",
            name="ck_event_submissions_operation_allowed",
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'rejected', 'withdrawn')",
            name="ck_event_submissions_status_allowed",
        ),
        sa.CheckConstraint(
            "operation <> 'update' OR event_id IS NOT NULL",
            name="ck_event_submissions_update_requires_event",
        ),
        sa.CheckConstraint(
            "operation <> 'update' OR base_updated_at IS NOT NULL",
            name="ck_event_submissions_update_requires_base_version",
        ),
        sa.CheckConstraint(
            "(status IN ('approved', 'rejected') AND reviewed_at IS NOT NULL) "
            "OR (status NOT IN ('approved', 'rejected') AND reviewed_at IS NULL)",
            name="ck_event_submissions_review_state",
        ),
        sa.CheckConstraint(
            "end_date IS NULL OR end_date >= start_date",
            name="ck_event_submissions_end_after_start",
        ),
        sa.CheckConstraint(
            "rank IN ('century', 'decade', 'year', 'month', 'day', 'hour', 'minute', 'second')",
            name="ck_event_submissions_rank_allowed",
        ),
        sa.CheckConstraint(
            "calendar_system IN ('gregorian_proleptic', 'julian')",
            name="ck_event_submissions_calendar_allowed",
        ),
        sa.CheckConstraint(
            "start_date >= -31557600000000 AND start_date <= 32503680000",
            name="ck_event_submissions_start_date_bounds",
        ),
        sa.CheckConstraint(
            "end_date IS NULL OR (end_date >= -31557600000000 AND end_date <= 32503680000)",
            name="ck_event_submissions_end_date_bounds",
        ),
        sa.CheckConstraint(
            "media_payload IS NULL OR jsonb_typeof(media_payload) = 'array'",
            name="ck_event_submissions_media_payload_is_array",
        ),
    )
    op.create_index(
        "ix_event_submissions_status_created_at",
        "event_submissions",
        ["status", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_event_submissions_author_id_created_at",
        "event_submissions",
        ["author_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "ix_event_submissions_event_id",
        "event_submissions",
        ["event_id"],
        unique=False,
    )
    op.create_index(
        "uq_event_submissions_pending_update_per_author",
        "event_submissions",
        ["author_id", "event_id"],
        unique=True,
        postgresql_where=sa.text("status = 'pending' AND operation = 'update'"),
    )


def downgrade() -> None:
    """
    Откат миграции: удаление таблиц event_submissions, refresh_tokens и users
    в порядке, обратном зависимостям внешних ключей.
    """
    # 1. Удаление индексов и буферной таблицы заявок event_submissions
    op.drop_index(
        "uq_event_submissions_pending_update_per_author",
        table_name="event_submissions",
    )
    op.drop_index(
        "ix_event_submissions_event_id",
        table_name="event_submissions",
    )
    op.drop_index(
        "ix_event_submissions_author_id_created_at",
        table_name="event_submissions",
    )
    op.drop_index(
        "ix_event_submissions_status_created_at",
        table_name="event_submissions",
    )
    op.drop_table("event_submissions")

    # 2. Удаление индексов и таблицы сессионных токенов refresh_tokens
    op.drop_index(
        "ix_refresh_tokens_expires_at",
        table_name="refresh_tokens",
    )
    op.drop_index(
        "ix_refresh_tokens_family_id",
        table_name="refresh_tokens",
    )
    op.drop_index(
        "ix_refresh_tokens_user_id",
        table_name="refresh_tokens",
    )
    op.drop_table("refresh_tokens")

    # 3. Удаление таблицы учетных записей пользователей users
    op.drop_table("users")
