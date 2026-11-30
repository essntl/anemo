"""day plans (docs/specs/31-day-plan.md): each day's plan, the tasks in it, and the
one-off changes of the planning times (date overrides)

Revision ID: 0094
Revises: 0093
Create Date: 2026-11-30 10:00:00.000000

Also registers the document types the feature writes ("day-plan", "week-review") on the
built-in `type` property of installs made before them (new installs get them from
properties.service.BUILTINS).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0094"
down_revision: str | None = "0093"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TYPES = (("day-plan", "Day plan"), ("week-review", "Week review"))


def upgrade() -> None:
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
    for i, (slug, label) in enumerate(TYPES):
        op.execute(
            sa.text(
                "INSERT INTO property_options (id, definition_id, slug, label, sort_order) "
                "SELECT gen_random_uuid(), d.id, :slug, :label, "
                "  (SELECT COALESCE(MAX(o.sort_order), 0) + 1 + :i FROM property_options o "
                "   WHERE o.definition_id = d.id) "
                "FROM property_definitions d WHERE d.key = 'type' AND d.builtin "
                "ON CONFLICT (definition_id, slug) DO NOTHING"
            ).bindparams(slug=slug, label=label, i=i)
        )


def downgrade() -> None:
    # The document types stay: documents may use them by now.
    op.drop_index("ix_day_plan_overrides_dates", table_name="day_plan_overrides")
    op.drop_table("day_plan_overrides")
    op.drop_index("ix_day_plan_items_task", table_name="day_plan_items")
    op.drop_table("day_plan_items")
    op.drop_table("day_plans")
