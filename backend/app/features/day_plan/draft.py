"""The day plan's draft without a model (docs/specs/36-planning.md).

`schedule()` is the scheduler: a pure function from the free time of a day and the tasks
to fit, in the order they matter, to time blocks. `draft()` gathers its inputs (the
working hours, the busy calendar events, the open tasks) and runs it. It takes well
under a second and costs no tokens; the planning agent starts from it.

Rules:
- A task takes its estimate, or DEFAULT_MINUTES without one. A block is at most
  `max_block` minutes: a longer task gets one block today and the rest is left.
- After each block comes a break of `break_minutes` (the next block starts after it).
- Tasks go in this order: overdue, due today, meant for today (do-date) or left from
  yesterday first; then higher priority; then the nearer deadline and do-date.
- Each goes in the earliest gap it fits; the important ones (priority 2 and 3) try the
  focus hours first. A task that fits nowhere is left out (and listed).
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.features.calendar import occurrences as calendar
from app.features.calendar import subscriptions
from app.features.day_plan.schemas import DraftIn, DraftItemOut, DraftLeftOut, DraftOut
from app.features.day_plan.service import MAX_ITEMS, get_settings, leftovers
from app.features.day_plan.timing import local_day
from app.features.settings import service as settings_service
from app.features.tasks.models import Task
from app.features.tasks.schemas import OPEN_STATUSES

DEFAULT_MINUTES = 30
STEP = 5  # blocks start on a multiple of five minutes
MAX_CANDIDATES = 200

Span = tuple[int, int]  # minutes since midnight, end not included


@dataclass(frozen=True)
class Want:
    """A task to fit into the day."""

    task_id: uuid.UUID
    title: str
    minutes: int
    estimated: bool  # the minutes are the task's own estimate
    priority: int = 0
    urgent: bool = False  # overdue, due or meant for today, left from yesterday
    due: date | None = None
    do: date | None = None


@dataclass(frozen=True)
class Slot:
    want: Want
    start: int
    end: int


def minutes(value: time) -> int:
    return value.hour * 60 + value.minute


def clock(value: int) -> time:
    value = min(value, 24 * 60 - 1)
    return time(value // 60, value % 60)


def order(wants: list[Want]) -> list[Want]:
    """The order tasks are fitted in (see the module's rules). Stable."""
    return sorted(
        wants,
        key=lambda w: (not w.urgent, -w.priority, w.due or date.max, w.do or date.max),
    )


def subtract(free: list[Span], taken: Span) -> list[Span]:
    """`free` without `taken`."""
    out: list[Span] = []
    for a, b in free:
        if taken[1] <= a or taken[0] >= b:
            out.append((a, b))
            continue
        if a < taken[0]:
            out.append((a, taken[0]))
        if taken[1] < b:
            out.append((taken[1], b))
    return out


def free_time(window: Span, busy: list[Span]) -> list[Span]:
    """The gaps of `window` between the busy stretches."""
    free = [window]
    for span in busy:
        free = subtract(free, span)
    return [(a, b) for a, b in free if b > a]


def _first_fit(free: list[Span], length: int, within: Span | None) -> int | None:
    for a, b in free:
        if within is not None:
            a, b = max(a, within[0]), min(b, within[1])
        start = -(-a // STEP) * STEP  # rounded up to the step
        if start + length <= b:
            return start
    return None


def schedule(
    wants: list[Want],
    free: list[Span],
    *,
    max_block: int = 90,
    break_minutes: int = 10,
    focus: Span | None = None,
) -> tuple[list[Slot], list[Want]]:
    """Fit `wants` into the `free` gaps. Returns the blocks (by start time) and the tasks
    that didn't fit."""
    placed: list[Slot] = []
    left: list[Want] = []
    for want in order(wants):
        length = min(want.minutes, max_block)
        start = None
        if focus is not None and want.priority >= 2:
            start = _first_fit(free, length, focus)
        if start is None:
            start = _first_fit(free, length, None)
        if start is None:
            left.append(want)
            continue
        placed.append(Slot(want, start, start + length))
        # The block and a break on each side: the next block never starts right after it.
        free = subtract(free, (start - break_minutes, start + length + break_minutes))
    return sorted(placed, key=lambda s: s.start), left


# -- the draft for today -------------------------------------------------------------------


def span_of(start: str, end: str) -> Span:
    return minutes(time.fromisoformat(start)), minutes(time.fromisoformat(end))


async def busy_events(db: AsyncSession, day: date, tz: str) -> list[Span]:
    """Today's timed events that make you busy (a subscribed calendar can be set not to)."""
    zone = ZoneInfo(tz)
    lo = datetime.combine(day, time(0), zone).astimezone(UTC)
    hi = lo + timedelta(days=1)
    not_busy = await subscriptions.not_busy_prefixes(db)
    out: list[Span] = []
    for occ in await calendar.occurrences(db, lo, hi):
        key = occ.event.external_key or ""
        if occ.event.all_day or any(key.startswith(p) for p in not_busy):
            continue
        start = max(occ.start_at, lo).astimezone(zone)
        end = min(occ.end_at, hi).astimezone(zone)
        end_min = 24 * 60 if end.date() > day else minutes(end.time())
        out.append((minutes(start.time()), end_min))
    return out


async def _wants(db: AsyncSession, day: date, task_ids: list[uuid.UUID]) -> list[Want]:
    query = select(Task).where(Task.status.in_(OPEN_STATUSES))
    if task_ids:
        query = query.where(Task.id.in_(task_ids))
    else:
        # Not meant for a later day.
        query = query.where((Task.do_date.is_(None)) | (Task.do_date <= day))
    query = query.order_by(Task.due_date.asc().nulls_last(), Task.priority.desc())
    tasks = list(await db.scalars(query.limit(MAX_CANDIDATES)))
    left = {t.id for t in await leftovers(db, day)}
    wants = []
    for t in tasks:
        urgent = (
            t.id in left
            or (t.due_date is not None and t.due_date <= day)
            or (t.do_date is not None and t.do_date <= day)
        )
        # Without a pick, only what matters today or soon: urgent, important or due
        # within a week.
        soon = t.due_date is not None and t.due_date <= day + timedelta(days=7)
        if not task_ids and not (urgent or t.priority >= 2 or soon):
            continue
        wants.append(
            Want(
                task_id=t.id,
                title=t.title,
                minutes=t.estimate_minutes or DEFAULT_MINUTES,
                estimated=t.estimate_minutes is not None,
                priority=t.priority,
                urgent=urgent,
                due=t.due_date,
                do=t.do_date,
            )
        )
    return order(wants)[:MAX_ITEMS]


def clock_now() -> datetime:
    """Now (tests set it)."""
    return datetime.now(UTC)


async def draft(db: AsyncSession, body: DraftIn) -> DraftOut:
    """Today's draft: the picked tasks (or, without a pick, the ones that matter today) in
    the free time left from now to the end of the working day."""
    settings = await get_settings(db)
    tz = await settings_service.user_timezone(db)
    now = clock_now().astimezone(ZoneInfo(tz))
    day = local_day(now, tz)
    free_hours = [h for h in body.hours if not h.busy]
    if free_hours:
        windows = [span_of(h.start, h.end) for h in free_hours]
    else:
        windows = [span_of(settings.work_start, settings.work_end)]
    busy = [span_of(h.start, h.end) for h in body.hours if h.busy]
    busy += await busy_events(db, day, tz)
    busy.append((0, minutes(now.time()) + 1))  # the past
    free = [gap for window in windows for gap in free_time(window, busy)]
    focus = (
        span_of(settings.focus_start, settings.focus_end)
        if settings.focus_start and settings.focus_end
        else None
    )
    slots, left = schedule(
        await _wants(db, day, body.task_ids),
        sorted(free),
        max_block=settings.max_block_minutes,
        break_minutes=settings.break_minutes,
        focus=focus,
    )
    return DraftOut(
        day=day,
        items=[
            DraftItemOut(
                task_id=s.want.task_id,
                title=s.want.title,
                start=f"{clock(s.start):%H:%M}",
                end=f"{clock(s.end):%H:%M}",
                minutes=s.end - s.start,
                estimated=s.want.estimated,
                rest_minutes=max(0, s.want.minutes - (s.end - s.start)),
            )
            for s in slots
        ],
        left_out=[DraftLeftOut(task_id=w.task_id, title=w.title, minutes=w.minutes) for w in left],
        free_minutes=sum(b - a for a, b in free),
        planned_minutes=sum(s.end - s.start for s in slots),
    )


def prompt_lines(out: DraftOut) -> list[str]:
    """The draft, for the planning agent's prompt."""
    lines = [f"- {i.start}–{i.end} [{i.task_id}] {i.title}" for i in out.items]
    if out.left_out:
        lines.append("Left out (no room): " + ", ".join(w.title for w in out.left_out))
    return lines or ["(nothing fits)"]
