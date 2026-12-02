"""The attention feed (docs/specs/38-needs-you.md): the rules' signals without the snoozed
ones, snoozing, "done" for the task ones, and the push of urgent signals (once each).

Notification levels: an urgent signal is pushed when it first comes up (the scheduler's
tick, `push_urgent_if_due`); the others wait in the app (Needs you, on Home, at the top of
the Inbox and in the Island) and go into the morning brief (the Day plan's prompt). Only
urgent signals are pushed, so a running focus session (which holds everything but urgent)
never holds one.
"""

import logging
import time as clock
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.core.errors import AppError, NotFound
from app.events import bus
from app.features.attention.models import AttentionMark
from app.features.attention.signals import Signal, gather
from app.features.notifications import service as notifications
from app.features.tasks import service as tasks
from app.features.tasks.models import Task

log = logging.getLogger(__name__)

PUSH_EVERY_S = 300.0  # the urgent scan runs at most this often
PRUNE_AFTER = timedelta(days=30)  # marks of signals that went away
MAX_SNOOZE = timedelta(days=30)
_last_push = 0.0


async def notify() -> None:
    """Tell the open tabs the feed changed (Needs you refetches)."""
    await bus.publish_global("attention.changed", {})


async def feed(db: AsyncSession, now: datetime | None = None) -> list[Signal]:
    """What needs you now: every rule's signals, the snoozed ones left out."""
    now = now or datetime.now(UTC)
    found = await gather(db, now)
    snoozed = set(
        await db.scalars(
            select(AttentionMark.key).where(
                AttentionMark.key.in_([s.key for s in found]), AttentionMark.snoozed_until > now
            )
        )
    )
    return [s for s in found if s.key not in snoozed]


async def snooze(db: AsyncSession, key: str, until: datetime) -> None:
    """Hide a signal until `until` (at most 30 days). Commits."""
    now = datetime.now(UTC)
    if until <= now:
        raise AppError("Snooze until a later time", code="invalid_snooze")
    until = min(until, now + MAX_SNOOZE)
    stmt = insert(AttentionMark).values(key=key, snoozed_until=until)
    await db.execute(
        stmt.on_conflict_do_update(
            index_elements=[AttentionMark.key], set_={"snoozed_until": until}
        )
    )
    await db.commit()
    await notify()


async def done(db: AsyncSession, key: str) -> None:
    """The "Done" of a task signal: the task is finished (through the tasks service:
    activity log, undo). Commits."""
    signal = next((s for s in await gather(db, datetime.now(UTC)) if s.key == key), None)
    if signal is None or signal.task_id is None or "done" not in signal.actions:
        raise NotFound("Nothing to finish for this signal")
    task = await db.get(Task, signal.task_id)
    if task is None:
        raise NotFound("Task not found")
    # Open subtasks are finished with it: the signal is about the task as a whole.
    await tasks.update_task(db, task, {"status": "done", "subtasks": "finish"})
    await notify()


async def push_urgent(db: AsyncSession, now: datetime | None = None) -> int:
    """Push each urgent signal once, as a reminder (the kind every destination takes by
    default, sent with high urgency). Returns how many went out. Commits."""
    now = now or datetime.now(UTC)
    sent = 0
    for signal in await feed(db, now):
        if signal.level != "urgent":
            continue
        # Claim it first: several workers may scan at once; only one pushes.
        claimed = await db.execute(
            insert(AttentionMark)
            .values(key=signal.key, pushed_at=now)
            .on_conflict_do_update(
                index_elements=[AttentionMark.key],
                set_={"pushed_at": now},
                where=AttentionMark.pushed_at.is_(None),
            )
            .returning(AttentionMark.key)
        )
        if claimed.first() is None:
            continue
        await db.commit()
        await notifications.create(
            db,
            title=signal.title,
            body=signal.reason,
            kind="reminder",
            level="warning",
            link=signal.link,
        )
        sent += 1
    # Marks of signals long gone.
    await db.execute(
        delete(AttentionMark).where(
            AttentionMark.updated_at < now - PRUNE_AFTER,
            (AttentionMark.snoozed_until.is_(None)) | (AttentionMark.snoozed_until < now),
        )
    )
    await db.commit()
    return sent


async def push_urgent_if_due() -> None:
    """The scheduler's tick: the urgent scan at most every PUSH_EVERY_S."""
    global _last_push
    if clock.monotonic() - _last_push < PUSH_EVERY_S:
        return
    _last_push = clock.monotonic()
    async with get_sessionmaker()() as db:
        sent = await push_urgent(db)
    if sent:
        log.info("attention pushed", extra={"ctx": {"count": sent}})


def brief_lines(signals: list[Signal], limit: int = 12) -> list[str]:
    """The feed for the morning brief (the Day plan's prompt): one line each."""
    return [f"- [{s.level}] {s.title}: {s.reason}" for s in signals[:limit]]
