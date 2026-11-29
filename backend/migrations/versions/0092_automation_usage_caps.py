"""automation token and cost caps

Revision ID: 0092
Revises: 0091
Create Date: 2026-11-29 13:00:00.000000

Automation token costs, item 2 (docs/specs/automation-token-costs/2-run-usage-caps.md):
an optional cap per automation on the tokens and the cost of one run (sub-agents
included), next to max_tool_calls and max_runtime_s. None: no cap, as before.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0092"
down_revision: str | None = "0091"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("automations", sa.Column("max_tokens", sa.Integer(), nullable=True))
    op.add_column("automations", sa.Column("max_cost_usd", sa.Numeric(10, 4), nullable=True))


def downgrade() -> None:
    op.drop_column("automations", "max_cost_usd")
    op.drop_column("automations", "max_tokens")
