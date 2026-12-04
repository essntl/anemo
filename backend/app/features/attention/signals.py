"""The attention feed's rules (docs/specs/38-needs-you.md): what needs you now, worked out
from the data, without a model. Each rule returns signals; a signal has a stable key (so it
can be snoozed and is pushed once), a level, a reason and the actions it can take in place.

Rules:
- deadlines at risk: the estimate left (30 min for a task without one, its open subtasks
  added) is more than the free working time before the deadline;
- waiting-for tasks whose follow-up day (the do-date) has come;
- important tasks (high priority) nobody touched for a week;
- calendar clashes: busy events that overlap, today and tomorrow;
- Code jobs that ended with a pull request to review;
- devices that were online this week and haven't been seen for hours.

Plugins and other parts of the app add their own through `register` (a provider: an async
function of the session and now, returning signals).
"""

import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime, time, timedelta
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.features.calendar import occurrences as calendar
from app.features.calendar import subscriptions
from app.features.code_sessions.models import CodeJob
from app.features.devices.models import Device
from app.features.settings import service as settings_service
from app.features.tasks.models import Task
from app.features.tasks.schemas import OPEN_STATUSES

Level = Literal["urgent", "today", "fyi"]
Action = Literal["open", "snooze", "done", "schedule"]
LEVELS: tuple[Level, ...] = ("urgent", "today", "fyi")

RISK_DAYS = 7  # deadlines this many days ahead are checked
STALE_DAYS = 7  # an important task untouched this long
CODE_DAYS = 3  # a pull request from a job that ended this recently
OFFLINE_AFTER = timedelta(hours=6)
SEEN_WITHIN = timedelta(days=7)
MAX_PER_RULE = 20
DEFAULT_TASK_MINUTES = 30
WORK_WINDOW: tuple[int, int] = (9 * 60, 17 * 60)

Span = tuple[int, int]


def _minutes(value: time) -> int:
    return value.hour * 60 + value.minute


def _subtract(free: list[Span], taken: Span) -> list[Span]:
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


def _free_time(window: Span, busy: list[Span]) -> list[Span]:
    free = [window]
    for span in busy:
        free = _subtract(free, span)
    return [(a, b) for a, b in free if b > a]


async def _busy_events(db: AsyncSession, day: date, tz: str) -> list[Span]:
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
        end_min = 24 * 60 if end.date() > day else _minutes(end.time())
        out.append((_minutes(start.time()), end_min))
    return out


class Signal(BaseModel):
    key: str
    kind: str  # risk | follow_up | stale | conflict | review | offline | a provider's own
    level: Level
    title: str
    # In English, for the agent and the morning brief; the app writes its own from `params`.
    reason: str
    params: dict[str, str | int] = {}
    link: str
    actions: list[Action]
    since: datetime | None = None
    task_id: uuid.UUID | None = None


Provider = Callable[[AsyncSession, datetime], Awaitable[list[Signal]]]
_providers: list[Provider] = []


def register(provider: Provider) -> None:
    """Add a source of signals (a plugin, an MCP server, another feature)."""
    if provider not in _providers:
        _providers.append(provider)


def hours(minutes: int) -> str:
    """'about 6 h' / '45 min' for a reason line."""
    if minutes < 60:
        return f"{minutes} min"
    h = round(minutes / 60 * 2) / 2
    return f"about {h:g} h"


# -- the rules ---------------------------------------------------------------------------------


async def deadlines_at_risk(db: AsyncSession, now: datetime, tz: str) -> list[Signal]:
    zone = ZoneInfo(tz)
    local = now.astimezone(zone)
    today = local.date()
    window = WORK_WINDOW
    tasks = list(
        await db.scalars(
            select(Task)
            .where(
                Task.status.in_(OPEN_STATUSES),
                Task.archived.is_(False),
                Task.parent_id.is_(None),
                Task.due_date.is_not(None),
                Task.due_date >= today,
                Task.due_date <= today + timedelta(days=RISK_DAYS),
            )
            .order_by(Task.due_date)
            .limit(100)
        )
    )
    if not tasks:
        return []
    subs: dict[uuid.UUID, int] = {}
    for sub in await db.scalars(
        select(Task).where(
            Task.parent_id.in_([t.id for t in tasks]),
            Task.status.in_(OPEN_STATUSES),
            Task.archived.is_(False),
        )
    ):
        assert sub.parent_id is not None
        subs[sub.parent_id] = subs.get(sub.parent_id, 0) + (
            sub.estimate_minutes or DEFAULT_TASK_MINUTES
        )
    # Free working minutes of each day up to the last deadline (the past left out today).
    last = max(t.due_date for t in tasks if t.due_date)
    free: dict[date, int] = {}
    day = today
    while day <= last:
        busy = await _busy_events(db, day, tz)
        if day == today:
            busy.append((0, _minutes(local.time()) + 1))
        free[day] = sum(b - a for a, b in _free_time(window, busy))
        day += timedelta(days=1)
    out: list[Signal] = []
    for t in tasks:
        assert t.due_date is not None
        left = (t.estimate_minutes or DEFAULT_TASK_MINUTES) + subs.get(t.id, 0)
        room = sum(m for d, m in free.items() if d <= t.due_date)
        if left <= room:
            continue
        when = "today" if t.due_date == today else f"{t.due_date:%a %d %b}"
        out.append(
            Signal(
                key=f"risk:{t.id}",
                kind="risk",
                level="urgent" if t.due_date <= today + timedelta(days=1) else "today",
                title=t.title,
                reason=f"{hours(left)} left, {hours(room)} free before {when}",
                params={"left": left, "free": room, "due": t.due_date.isoformat()},
                link=f"/tasks?task={t.id}",
                actions=["open", "schedule", "snooze"],
                task_id=t.id,
            )
        )
    return out[:MAX_PER_RULE]


async def follow_ups(db: AsyncSession, today: date) -> list[Signal]:
    rows = await db.scalars(
        select(Task)
        .where(
            Task.status == "waiting",
            Task.archived.is_(False),
            Task.do_date.is_not(None),
            Task.do_date <= today,
        )
        .order_by(Task.do_date)
        .limit(MAX_PER_RULE)
    )
    return [
        Signal(
            key=f"follow:{t.id}:{t.do_date}",
            kind="follow_up",
            level="today",
            title=t.title,
            reason="Waiting for someone: time to follow up",
            link=f"/tasks?task={t.id}",
            actions=["open", "done", "snooze"],
            task_id=t.id,
        )
        for t in rows
    ]


async def stale_important(db: AsyncSession, now: datetime) -> list[Signal]:
    rows = await db.scalars(
        select(Task)
        .where(
            Task.status.in_(OPEN_STATUSES),
            Task.archived.is_(False),
            Task.priority >= 3,
            Task.updated_at < now - timedelta(days=STALE_DAYS),
        )
        .order_by(Task.updated_at)
        .limit(MAX_PER_RULE)
    )
    return [
        Signal(
            key=f"stale:{t.id}",
            kind="stale",
            level="fyi",
            title=t.title,
            reason=f"High priority, untouched for {(now - t.updated_at).days} days",
            params={"days": (now - t.updated_at).days},
            link=f"/tasks?task={t.id}",
            actions=["open", "schedule", "done", "snooze"],
            since=t.updated_at,
            task_id=t.id,
        )
        for t in rows
    ]


async def clashes(db: AsyncSession, now: datetime, tz: str) -> list[Signal]:
    zone = ZoneInfo(tz)
    start = datetime.combine(now.astimezone(zone).date(), time(0), zone).astimezone(UTC)
    not_busy = await subscriptions.not_busy_prefixes(db)
    events = [
        o
        for o in await calendar.occurrences(db, max(start, now), start + timedelta(days=2))
        if not o.event.all_day
        and not any((o.event.external_key or "").startswith(p) for p in not_busy)
    ]
    events.sort(key=lambda o: o.start_at)
    out: list[Signal] = []
    for i, a in enumerate(events):
        for b in events[i + 1 :]:
            if b.start_at >= a.end_at:
                break
            at = max(a.start_at, b.start_at).astimezone(zone)
            out.append(
                Signal(
                    key=f"clash:{a.event.id}:{b.event.id}:{at:%Y%m%d%H%M}",
                    kind="conflict",
                    level="today",
                    title=a.title,
                    reason=f"Overlaps {b.title} at {at:%a %H:%M}",
                    params={"other": b.title, "at": at.isoformat()},
                    link=f"/calendar?event={a.event.id}",
                    actions=["open", "snooze"],
                    since=at,
                )
            )
    return out[:MAX_PER_RULE]


async def reviews(db: AsyncSession, now: datetime) -> list[Signal]:
    rows = await db.scalars(
        select(CodeJob)
        .where(CodeJob.pr_url.is_not(None), CodeJob.ended_at >= now - timedelta(days=CODE_DAYS))
        .order_by(CodeJob.ended_at.desc())
        .limit(MAX_PER_RULE)
    )
    return [
        Signal(
            key=f"review:{j.id}",
            kind="review",
            level="fyi",
            title=j.short_title or j.title,
            reason="A pull request is ready for review",
            link=f"/code/{j.id}",
            actions=["open", "snooze"],
            since=j.ended_at,
        )
        for j in rows
    ]


async def offline_devices(db: AsyncSession, now: datetime) -> list[Signal]:
    rows = await db.scalars(
        select(Device).where(
            Device.last_seen_at >= now - SEEN_WITHIN, Device.last_seen_at < now - OFFLINE_AFTER
        )
    )
    return [
        Signal(
            key=f"offline:{d.id}:{d.last_seen_at:%Y%m%d}",
            kind="offline",
            level="fyi",
            title=d.name,
            reason=f"Offline: not seen for {int((now - d.last_seen_at).total_seconds() // 3600)} h",
            params={"hours": int((now - d.last_seen_at).total_seconds() // 3600)},
            link="/settings/devices",
            actions=["open", "snooze"],
            since=d.last_seen_at,
        )
        for d in rows
        if d.last_seen_at is not None
    ]


async def gather(db: AsyncSession, now: datetime) -> list[Signal]:
    """Every rule's signals, most pressing first (not filtered by snoozes)."""
    tz = await settings_service.user_timezone(db)
    today = now.astimezone(ZoneInfo(tz)).date()
    found = [
        *await deadlines_at_risk(db, now, tz),
        *await follow_ups(db, today),
        *await clashes(db, now, tz),
        *await stale_important(db, now),
        *await reviews(db, now),
        *await offline_devices(db, now),
    ]
    for provider in _providers:
        found += await provider(db, now)
    unique: dict[str, Signal] = {}
    for signal in found:
        unique.setdefault(signal.key, signal)  # the first one of a key
    return sorted(unique.values(), key=lambda s: LEVELS.index(s.level))
