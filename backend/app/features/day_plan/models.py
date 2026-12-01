"""Day plan & review (docs/specs/31-day-plan.md): the structure of each day's plan.

The day document (documents/plans/YYYY-MM-DD.md) is for reading and editing; what the
history counts comes from these rows, the tasks and the focus sessions, never from the
document's text.
"""

import uuid
from datetime import date, datetime, time
from typing import Any

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Time,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, IdMixin, TimestampMixin


class DayPlan(Base, IdMixin, TimestampMixin):
    """One day's plan. The row exists from the first time the day is planned (the form
    was sent); `planned_at` is set once the planning run has applied a plan."""

    __tablename__ = "day_plans"

    day: Mapped[date] = mapped_column(Date, unique=True)
    # What the form said: {text, priorities: [..], hours: [{start, end, busy}], task_ids}.
    input: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    planned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The latest run for this day (plan, replan or log) and what it was for.
    run_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    run_kind: Mapped[str | None] = mapped_column(String(10))  # plan | replan | log
    document_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("documents.id", ondelete="SET NULL")
    )
    # The midday check-in went out (it goes at most once a day).
    checkin_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The evening log was written into the day document, and the user's note after it.
    log_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    note_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Re-plans so far (lines of the "Changes" section; "Update HH:MM" sections before).
    updates: Mapped[int] = mapped_column(Integer, default=0, server_default="0")


class DayPlanItem(Base, IdMixin, TimestampMixin):
    """A task in a day's plan: with a planned time (the timeline) or without (the to-do
    list). A task dropped in a re-plan keeps its row (`dropped`), so the log and the
    history know it was planned once; it no longer counts as planned."""

    __tablename__ = "day_plan_items"
    __table_args__ = (
        UniqueConstraint("plan_id", "task_id"),
        Index("ix_day_plan_items_task", "task_id"),
    )

    plan_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("day_plans.id", ondelete="CASCADE")
    )
    task_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tasks.id", ondelete="CASCADE")
    )
    start_time: Mapped[time | None] = mapped_column(Time)
    end_time: Mapped[time | None] = mapped_column(Time)
    position: Mapped[int] = mapped_column(Integer, default=0)
    dropped: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # The task was made for the plan (tagged day-plan).
    created_for_plan: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # Its due date, time and reminder before the plan set them: a task dropped in a
    # re-plan gets them back.
    before: Mapped[dict[str, Any] | None] = mapped_column(JSONB)


class DayPlanOverride(Base, IdMixin, TimestampMixin):
    """A one-off change of the weekly planning times (docs/specs/31-day-plan.md §11) for a
    day or a range of days, both ends included: another planning time (which also turns an
    off weekday on, for those dates), or a skip (no morning prompt; the days count as off).
    Overrides never overlap (the API refuses one that would). Past ones are kept: the
    streak of those days still treats a skipped day as off."""

    __tablename__ = "day_plan_overrides"
    __table_args__ = (Index("ix_day_plan_overrides_dates", "start_day", "end_day"),)

    start_day: Mapped[date] = mapped_column(Date)
    end_day: Mapped[date] = mapped_column(Date)
    # None: skip those days.
    planning_time: Mapped[time | None] = mapped_column(Time)
