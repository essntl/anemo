"""Calm workspace: auto-archive columns, daily_briefs table, retire day_plan tables/schedules

Revision ID: 0102
Revises: 0101

Leaves existing documents/plans/*.md files and existing user tasks untouched on upgrade.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0102"
down_revision: str | None = "0101"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Auto-archive metadata on documents, conversations, and tasks.
    op.add_column(
        "documents",
        sa.Column("auto_archived_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "documents",
        sa.Column("done_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "conversations",
        sa.Column("auto_archived_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "conversations",
        sa.Column("keep_active", sa.Boolean(), nullable=False, server_default="false"),
    )
    op.add_column(
        "tasks",
        sa.Column("archived", sa.Boolean(), nullable=False, server_default="false"),
    )
    op.add_column(
        "tasks",
        sa.Column("auto_archived_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "tasks",
        sa.Column("keep_active", sa.Boolean(), nullable=False, server_default="false"),
    )
    op.create_index("ix_tasks_archived", "tasks", ["archived"])

    # Daily Brief rolling history table.
    op.create_table(
        "daily_briefs",
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("content", sa.Text(), server_default="", nullable=False),
        sa.Column("urgent", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("model_label", sa.String(length=200), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column(
            "tool_calls",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="[]",
            nullable=False,
        ),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_daily_briefs_created", "daily_briefs", ["created_at"])

    # Retire built-in Day Plan schedules and tables (documents/plans/*.md & tasks remain intact).
    op.execute(
        sa.text("DELETE FROM automations WHERE created_by IN ('dp.plan', 'dp.log', 'dp.week')")
    )
    op.drop_index("ix_day_plan_overrides_dates", table_name="day_plan_overrides")
    op.drop_table("day_plan_overrides")
    op.drop_index("ix_day_plan_items_task", table_name="day_plan_items")
    op.drop_table("day_plan_items")
    op.drop_table("day_plans")

    # Seed 'done' option on built-in status property for existing installs.
    op.execute(
        sa.text(
            "INSERT INTO property_options (id, definition_id, slug, label, sort_order) "
            "SELECT gen_random_uuid(), d.id, 'done', 'Done', 2 "
            "FROM property_definitions d WHERE d.key = 'status' AND d.builtin "
            "ON CONFLICT (definition_id, slug) DO NOTHING"
        )
    )


def downgrade() -> None:
    op.create_table(
        "day_plans",
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("input", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("planned_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("run_id", sa.UUID(), nullable=True),
        sa.Column("run_kind", sa.String(length=10), nullable=True),
        sa.Column("document_id", sa.UUID(), nullable=True),
        sa.Column("checkin_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("log_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("note_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updates", sa.Integer(), server_default="0", nullable=False),
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["document_id"], ["documents.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("day"),
    )
    op.create_table(
        "day_plan_items",
        sa.Column("plan_id", sa.UUID(), nullable=False),
        sa.Column("task_id", sa.UUID(), nullable=False),
        sa.Column("start_time", sa.Time(), nullable=True),
        sa.Column("end_time", sa.Time(), nullable=True),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("dropped", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("created_for_plan", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("before", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["plan_id"], ["day_plans.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["task_id"], ["tasks.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("plan_id", "task_id"),
    )
    op.create_index("ix_day_plan_items_task", "day_plan_items", ["task_id"])
    op.create_table(
        "day_plan_overrides",
        sa.Column("start_day", sa.Date(), nullable=False),
        sa.Column("end_day", sa.Date(), nullable=False),
        sa.Column("planning_time", sa.Time(), nullable=True),
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_day_plan_overrides_dates", "day_plan_overrides", ["start_day", "end_day"])

    op.drop_index("ix_daily_briefs_created", table_name="daily_briefs")
    op.drop_table("daily_briefs")
    op.drop_index("ix_tasks_archived", table_name="tasks")
    op.drop_column("tasks", "keep_active")
    op.drop_column("tasks", "auto_archived_at")
    op.drop_column("tasks", "archived")
    op.drop_column("conversations", "keep_active")
    op.drop_column("conversations", "auto_archived_at")
    op.drop_column("documents", "done_at")
    op.drop_column("documents", "auto_archived_at")
