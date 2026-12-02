"""The "Days" history (docs/specs/31-day-plan.md §7) and the weekly summary's numbers
(§8). Everything is counted from the plans' rows, the tasks and the focus sessions,
never from the documents' text.
"""

import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import Date, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.features.day_plan import document, overrides
from app.features.day_plan.models import DayPlan, DayPlanItem
from app.features.day_plan.schemas import HistoryDayOut, HistoryOut, HistoryWeekOut
from app.features.day_plan.timing import day_on, local_day, streaks
from app.features.documents.models import Document
from app.features.focus.models import FocusSession
from app.features.settings import service as settings_service
from app.features.settings.sections import DayPlanSettings
from app.features.tasks.models import Task


@dataclass
class DayCount:
    planned: int = 0
    done: int = 0
    # Plan tasks not done that day (for "pushed repeatedly").
    missed: list[uuid.UUID] = field(default_factory=list)


def _done_by(status: str, completed_at: datetime | None, day: date, tz: str) -> bool:
    return status == "done" and completed_at is not None and local_day(completed_at, tz) <= day


async def day_counts(db: AsyncSession, start: date, end: date, tz: str) -> dict[date, DayCount]:
    """Planned and done plan tasks of each planned day in [start, end] (dropped ones
    don't count)."""
    rows = await db.execute(
        select(DayPlan.day, Task.id, Task.status, Task.completed_at)
        .join(DayPlanItem, DayPlanItem.plan_id == DayPlan.id)
        .join(Task, Task.id == DayPlanItem.task_id)
        .where(DayPlan.day >= start, DayPlan.day <= end, DayPlanItem.dropped.is_(False))
    )
    counts: dict[date, DayCount] = defaultdict(DayCount)
    for day, task_id, status, completed_at in rows.tuples():
        count = counts[day]
        count.planned += 1
        if _done_by(status, completed_at, day, tz):
            count.done += 1
        else:
            count.missed.append(task_id)
    return counts


async def focus_by_day(db: AsyncSession, start: date, end: date, tz: str) -> dict[date, int]:
    local = cast(func.timezone(tz, FocusSession.started_at), Date)
    rows = await db.execute(
        select(local, func.sum(FocusSession.minutes))
        .where(FocusSession.phase == "focus", local >= start, local <= end)
        .group_by(local)
    )
    return {day: int(total or 0) for day, total in rows.tuples()}


async def _documents(db: AsyncSession, paths: list[str]) -> dict[str, uuid.UUID]:
    if not paths:
        return {}
    rows = await db.execute(select(Document.path, Document.id).where(Document.path.in_(paths)))
    return dict(rows.tuples().all())


def parse_month(value: str) -> date:
    try:
        first = date.fromisoformat(f"{value}-01")
    except ValueError:
        raise AppError("Not a month (YYYY-MM)", code="invalid_month") from None
    if not 2000 <= first.year <= 2999:
        raise AppError("Not a month (YYYY-MM)", code="invalid_month")
    return first


def _month_end(first: date) -> date:
    following = (first.replace(day=28) + timedelta(days=4)).replace(day=1)
    return following - timedelta(days=1)


async def planned_days(db: AsyncSession) -> set[date]:
    """Every day that has a plan (the planning run applied one)."""
    return set(await db.scalars(select(DayPlan.day).where(DayPlan.planned_at.is_not(None))))


async def month(db: AsyncSession, value: str) -> HistoryOut:
    settings = await settings_service.get_section(db, DayPlanSettings, "day_plan")
    tz = await settings_service.user_timezone(db)
    first = parse_month(value)
    last = _month_end(first)
    # Whole weeks around the month, for the week rows.
    monday = first - timedelta(days=first.weekday())
    sunday = last + timedelta(days=6 - last.weekday())
    counts = await day_counts(db, monday, sunday, tz)
    focus = await focus_by_day(db, monday, sunday, tz)
    plans = {
        p.day: p
        for p in await db.scalars(
            select(DayPlan).where(
                DayPlan.day >= monday, DayPlan.day <= sunday, DayPlan.planned_at.is_not(None)
            )
        )
    }
    today = local_day(datetime.now(UTC), tz)
    every = await planned_days(db)
    since = min(every, default=None)
    # Whether each day was on: its weekday, or a one-off change (a skip turns it off).
    changes = await overrides.changes(db, min(since or monday, monday), max(today, sunday))

    def is_on(d: date) -> bool:
        return day_on(settings, d, changes)

    days = []
    day = first
    while day <= last:
        plan = plans.get(day)
        count = counts.get(day, DayCount()) if plan else DayCount()
        days.append(
            HistoryDayOut(
                day=day,
                on=is_on(day),
                planned=count.planned,
                done=count.done,
                focus_minutes=focus.get(day, 0),
                document_id=plan.document_id if plan else None,
            )
        )
        day += timedelta(days=1)
    reviews = await _documents(
        db,
        [
            document.week_path(monday + timedelta(weeks=w))
            for w in range((sunday - monday).days // 7 + 1)
        ],
    )
    weeks = []
    start = monday
    # Only weeks that have begun: a future week would only show zeros (none for a later month).
    while start <= sunday and start <= today:
        week_days = [start + timedelta(days=i) for i in range(7)]
        planned = [d for d in week_days if d in plans]
        weeks.append(
            HistoryWeekOut(
                week=document.week_key(start),
                start=start,
                days_planned=len(planned),
                planned=sum(counts[d].planned for d in planned if d in counts),
                done=sum(counts[d].done for d in planned if d in counts),
                focus_minutes=sum(focus.get(d, 0) for d in week_days),
                review_document_id=reviews.get(document.week_path(start)),
            )
        )
        start += timedelta(days=7)
    current, longest = streaks(every, is_on, today, since)
    return HistoryOut(
        month=value,
        days=days,
        weeks=weeks,
        current_streak=current,
        longest_streak=longest,
    )


@dataclass(frozen=True)
class RangePlans:
    """The day plans of a range of days (the Profile page's plan tiles)."""

    days_planned: int
    planned: int  # plan tasks on those days (dropped ones don't count)
    done: int  # of them, done by their day
    current_streak: int  # the planning streak now
    longest_streak: int  # the longest streak ever


async def range_plans(db: AsyncSession, start: date, end: date) -> RangePlans:
    """How the day plans of [start, end] went, and the planning streaks."""
    settings = await settings_service.get_section(db, DayPlanSettings, "day_plan")
    tz = await settings_service.user_timezone(db)
    every = await planned_days(db)
    in_range = {d for d in every if start <= d <= end}
    counts = await day_counts(db, start, end, tz)
    today = local_day(datetime.now(UTC), tz)
    since = min(every, default=None)
    changes = await overrides.changes(db, since or today, today)
    current, longest = streaks(every, lambda d: day_on(settings, d, changes), today, since)
    return RangePlans(
        days_planned=len(in_range),
        planned=sum(counts[d].planned for d in in_range if d in counts),
        done=sum(counts[d].done for d in in_range if d in counts),
        current_streak=current,
        longest_streak=longest,
    )


# -- the weekly summary ---------------------------------------------------------------------


async def has_plans(db: AsyncSession, day: date) -> bool:
    """Whether a day of the week of `day` was planned (else there is no weekly summary)."""
    monday = day - timedelta(days=day.weekday())
    return bool(
        await db.scalar(
            select(func.count())
            .select_from(DayPlan)
            .where(
                DayPlan.day >= monday,
                DayPlan.day <= monday + timedelta(days=6),
                DayPlan.planned_at.is_not(None),
            )
        )
    )


@dataclass
class WeekFacts:
    week: str
    monday: date
    days_planned: int
    planned: int
    done: int
    focus_minutes: int
    # Tasks not done on two or more of the week's plans: (title, how many plans).
    pushed: list[tuple[Task, int]]
    per_day: list[tuple[date, DayCount, int]]


async def week_facts(db: AsyncSession, day: date) -> WeekFacts:
    tz = await settings_service.user_timezone(db)
    monday = day - timedelta(days=day.weekday())
    sunday = monday + timedelta(days=6)
    plans = set(
        await db.scalars(
            select(DayPlan.day).where(
                DayPlan.day >= monday, DayPlan.day <= sunday, DayPlan.planned_at.is_not(None)
            )
        )
    )
    counts = {d: c for d, c in (await day_counts(db, monday, sunday, tz)).items() if d in plans}
    focus = await focus_by_day(db, monday, sunday, tz)
    missed: dict[uuid.UUID, int] = defaultdict(int)
    for count in counts.values():
        for task_id in count.missed:
            missed[task_id] += 1
    repeated = [task_id for task_id, n in missed.items() if n >= 2]
    tasks = {t.id: t for t in await db.scalars(select(Task).where(Task.id.in_(repeated)))}
    pushed = sorted(
        ((tasks[i], missed[i]) for i in repeated if i in tasks), key=lambda p: (-p[1], p[0].title)
    )
    return WeekFacts(
        week=document.week_key(monday),
        monday=monday,
        days_planned=len(plans),
        planned=sum(c.planned for c in counts.values()),
        done=sum(c.done for c in counts.values()),
        focus_minutes=sum(focus.values()),
        pushed=pushed,
        per_day=[(d, counts[d], focus.get(d, 0)) for d in sorted(counts)],
    )


def _minutes(m: int) -> str:
    hours, rest = divmod(m, 60)
    return f"{hours} h {rest} min" if hours else f"{rest} min"


def render_week(
    facts: WeekFacts, observation: str | None = None, missing: str | None = None
) -> str:
    lines = [
        f"- Days planned: {facts.days_planned} of 7",
        f"- Done vs. planned: {facts.done} of {facts.planned} tasks",
        f"- Focus: {_minutes(facts.focus_minutes)}",
        "",
        "## Days",
        "",
    ]
    lines += [
        f"- [{d:%a %d %b}](/{document.day_path(d)}): {c.done} of {c.planned} done"
        f" · {_minutes(f)} focus"
        for d, c, f in facts.per_day
    ] or ["- (no day was planned)"]
    lines += ["", "## Pushed repeatedly", ""]
    lines += [f"- {document.task_link(t)} · unfinished on {n} plans" for t, n in facts.pushed] or [
        "- (none)"
    ]
    if observation and observation.strip():
        lines += ["", "## Observation", "", observation.strip()]
    elif missing:
        lines += ["", "## Observation", "", f"_No observation from the assistant: {missing}._"]
    return "\n".join(lines)
