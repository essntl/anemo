"""per-model compaction threshold and compact toolset toggle

Revision ID: 0103
Revises: 0102
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0103"
down_revision: str | None = "0102"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("models", sa.Column("compact_at_tokens", sa.Integer(), nullable=True))
    op.add_column(
        "models",
        sa.Column("compact_tools", sa.Boolean(), nullable=False, server_default="false"),
    )


def downgrade() -> None:
    op.drop_column("models", "compact_tools")
    op.drop_column("models", "compact_at_tokens")
