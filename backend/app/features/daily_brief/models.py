"""Daily Brief: concise scannable daily brief history (rolling last 7 runs in DB)."""

from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, Index, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, IdMixin, TimestampMixin


class DailyBrief(Base, IdMixin, TimestampMixin):
    """One Daily Brief run: 5-10 lines of concise markdown, no side-effect tasks or docs."""

    __tablename__ = "daily_briefs"
    __table_args__ = (Index("ix_daily_briefs_created", "created_at"),)

    status: Mapped[str] = mapped_column(String(16), default="running")  # running|completed|failed
    content: Mapped[str] = mapped_column(Text, default="", server_default="")
    urgent: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    model_label: Mapped[str | None] = mapped_column(String(200))
    error: Mapped[str | None] = mapped_column(Text)
    # Short log of read-only tools invoked during this brief run: [{"tool": "...", "ok": true}]
    tool_calls: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, default=list, server_default="[]"
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
