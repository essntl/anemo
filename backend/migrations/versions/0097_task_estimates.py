"""tasks get an estimate and a do-date (spec 36: planning)

Revision ID: 0097
Revises: 0096
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0097"
down_revision: str | None = "0096"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("tasks", sa.Column("estimate_minutes", sa.Integer(), nullable=True))
    op.add_column("tasks", sa.Column("do_date", sa.Date(), nullable=True))


def downgrade() -> None:
    op.drop_column("tasks", "do_date")
    op.drop_column("tasks", "estimate_minutes")
