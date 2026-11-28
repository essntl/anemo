"""plugin secrets and oauth tokens

Revision ID: 0091
Revises: 0090
Create Date: 2026-11-28 16:00:00.000000

docs/specs/27-plugin-platform-gaps.md §3 and §5: the values the user set for a plugin's
declared secrets, and the tokens of its OAuth connections (both encrypted in `secrets`).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0091"
down_revision: str | None = "0090"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _times() -> list[sa.Column]:
    return [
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
    ]


def upgrade() -> None:
    op.create_table(
        "plugin_secrets",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("plugin_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", sa.String(length=60), nullable=False),
        sa.Column("secret_id", postgresql.UUID(as_uuid=True), nullable=False),
        *_times(),
        sa.ForeignKeyConstraint(["plugin_id"], ["plugins.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["secret_id"], ["secrets.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("plugin_id", "name", name="uq_plugin_secrets_name"),
    )
    op.create_index("ix_plugin_secrets_plugin_id", "plugin_secrets", ["plugin_id"])
    op.create_table(
        "plugin_oauth_tokens",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("plugin_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("oauth_id", sa.String(length=40), nullable=False),
        sa.Column("access_secret_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("refresh_secret_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("scopes", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        *_times(),
        sa.ForeignKeyConstraint(["plugin_id"], ["plugins.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["access_secret_id"], ["secrets.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["refresh_secret_id"], ["secrets.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("plugin_id", "oauth_id", name="uq_plugin_oauth_tokens"),
    )
    op.create_index("ix_plugin_oauth_tokens_plugin_id", "plugin_oauth_tokens", ["plugin_id"])


def downgrade() -> None:
    op.drop_index("ix_plugin_oauth_tokens_plugin_id", table_name="plugin_oauth_tokens")
    op.drop_table("plugin_oauth_tokens")
    op.drop_index("ix_plugin_secrets_plugin_id", table_name="plugin_secrets")
    op.drop_table("plugin_secrets")
