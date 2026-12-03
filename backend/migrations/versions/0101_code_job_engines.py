"""Code tab engines: engine column on code_jobs and code_usage

Revision ID: 0101
Revises: 0100
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0101"
down_revision: str | None = "0100"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "code_jobs",
        sa.Column("engine", sa.String(length=20), nullable=False, server_default="claude"),
    )
    op.create_check_constraint(
        "ck_code_jobs_engine",
        "code_jobs",
        "engine IN ('claude', 'antigravity')",
    )
    op.add_column(
        "code_usage",
        sa.Column("engine", sa.String(length=20), nullable=False, server_default="claude"),
    )
    op.drop_constraint("uq_code_usage_device_id", "code_usage", type_="unique")
    op.create_unique_constraint(
        "uq_code_usage_device_id_engine", "code_usage", ["device_id", "engine"]
    )


def downgrade() -> None:
    op.drop_constraint("uq_code_usage_device_id_engine", "code_usage", type_="unique")
    op.create_unique_constraint("uq_code_usage_device_id", "code_usage", ["device_id"])
    op.drop_column("code_usage", "engine")
    op.drop_constraint("ck_code_jobs_engine", "code_jobs", type_="check")
    op.drop_column("code_jobs", "engine")
