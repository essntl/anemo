"""Code jobs' effort and sub-agent model, and a message's new options (docs/specs/45-code-commands.md §3)

Revision ID: 0099
Revises: 0098
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "0099"
down_revision: str | None = "0098"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("code_jobs", sa.Column("effort", sa.String(10), nullable=True))
    op.add_column("code_jobs", sa.Column("subagent_model", sa.String(10), nullable=True))
    op.add_column("code_messages", sa.Column("options", JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("code_messages", "options")
    op.drop_column("code_jobs", "subagent_model")
    op.drop_column("code_jobs", "effort")
