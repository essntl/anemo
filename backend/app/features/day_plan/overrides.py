"""One-off changes of the planning times, "date overrides" (docs/specs/31-day-plan.md §11):
a day or a range of days with another planning time, or skipped. The weekly times in
Settings > Day plan stay as they are; once the dates have passed, they apply again by
themselves.

Overlapping changes are refused (code `override_overlap`): remove the old one first.
Past changes are kept, not cleaned up: they say which past days were skipped, which the
streak treats as off days. The lists the user sees show only the current and upcoming ones.
"""

import uuid
from datetime import date, time, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError, Conflict, NotFound
from app.features.day_plan.models import DayPlanOverride
from app.features.day_plan.schemas import OverrideOut
from app.features.day_plan.timing import Change

MAX_DAYS = 366  # the longest change


def as_change(row: DayPlanOverride) -> Change:
    return Change(start=row.start_day, end=row.end_day, time=row.planning_time)


def out(row: DayPlanOverride) -> OverrideOut:
    return OverrideOut(
        id=row.id,
        start=row.start_day,
        end=row.end_day,
        time=row.planning_time.strftime("%H:%M") if row.planning_time else None,
    )


async def changes(db: AsyncSession, start: date, end: date) -> list[Change]:
    """The changes that touch [start, end], oldest first (the newest wins in timing)."""
    rows = await db.scalars(
        select(DayPlanOverride)
        .where(DayPlanOverride.end_day >= start, DayPlanOverride.start_day <= end)
        .order_by(DayPlanOverride.created_at)
    )
    return [as_change(r) for r in rows]


async def upcoming(db: AsyncSession, today: date) -> list[DayPlanOverride]:
    """The changes that are going on or still to come, soonest first."""
    rows = await db.scalars(
        select(DayPlanOverride)
        .where(DayPlanOverride.end_day >= today)
        .order_by(DayPlanOverride.start_day)
    )
    return list(rows)


async def add(
    db: AsyncSession, start: date, end: date | None, moment: time | None, *, today: date
) -> DayPlanOverride:
    """A new change (`moment` None: skip). Commits."""
    end = end or start
    if end < start:
        raise AppError("The range ends before it starts", code="override_range")
    if end < today:
        raise AppError("Those days have passed", code="override_past")
    if (end - start) > timedelta(days=MAX_DAYS):
        raise AppError(f"A change lasts at most {MAX_DAYS} days", code="override_range")
    overlap = await db.scalar(
        select(DayPlanOverride).where(
            DayPlanOverride.end_day >= start, DayPlanOverride.start_day <= end
        )
    )
    if overlap is not None:
        raise Conflict(
            "Those days already have a change: remove it first",
            code="override_overlap",
            details={"id": str(overlap.id)},
        )
    row = DayPlanOverride(start_day=start, end_day=end, planning_time=moment)
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return row


async def remove(db: AsyncSession, override_id: uuid.UUID) -> None:
    """Commits."""
    row = await db.get(DayPlanOverride, override_id)
    if row is None:
        raise NotFound("No such change", code="override_not_found")
    await db.delete(row)
    await db.commit()
