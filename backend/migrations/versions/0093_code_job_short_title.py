"""code job short titles: a few words the background model writes from the prompt

Revision ID: 0093
Revises: 0092
Create Date: 2026-11-29 18:00:00.000000

`short_title`: at most 60 characters ("Token costs round"), shown instead of the prompt's
first line (`title`) wherever a job is named. `short_title_at`: when the model was asked
for it, so a job whose call failed isn't asked again by the backfill.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0093"
down_revision: str | None = "0092"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("code_jobs", sa.Column("short_title", sa.String(length=80), nullable=True))
    op.add_column(
        "code_jobs", sa.Column("short_title_at", sa.DateTime(timezone=True), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("code_jobs", "short_title_at")
    op.drop_column("code_jobs", "short_title")
