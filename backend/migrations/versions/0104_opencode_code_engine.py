"""Add OpenCode engine to code_jobs and widen model column for provider/model IDs.

Revision ID: 0104
Revises: 0103
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0104"
down_revision: str | None = "0103"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint("ck_code_jobs_engine", "code_jobs", type_="check")
    op.create_check_constraint(
        "ck_code_jobs_engine",
        "code_jobs",
        "engine IN ('claude', 'antigravity', 'opencode')",
    )
    op.alter_column(
        "code_jobs",
        "model",
        existing_type=sa.String(length=100),
        type_=sa.String(length=200),
        existing_nullable=True,
    )


def downgrade() -> None:
    op.alter_column(
        "code_jobs",
        "model",
        existing_type=sa.String(length=200),
        type_=sa.String(length=100),
        existing_nullable=True,
    )
    op.drop_constraint("ck_code_jobs_engine", "code_jobs", type_="check")
    op.create_check_constraint(
        "ck_code_jobs_engine",
        "code_jobs",
        "engine IN ('claude', 'antigravity')",
    )
