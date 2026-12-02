"""What the attention feed remembers (docs/specs/38-needs-you.md): signals put off for a
while (snoozed), and the urgent ones that were already pushed, so each is pushed once."""

from datetime import datetime

from sqlalchemy import DateTime, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin


class AttentionMark(Base, TimestampMixin):
    """One signal's state, by its key ("risk:<task id>", "conflict:<a>:<b>", …). A key that
    no longer comes up is harmless and pruned after a while."""

    __tablename__ = "attention_marks"

    key: Mapped[str] = mapped_column(String(200), primary_key=True)
    # Hidden until then (snoozed).
    snoozed_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # When it was pushed as urgent (pushed once).
    pushed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
