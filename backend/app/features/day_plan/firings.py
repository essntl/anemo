"""Day plan's timed steps, run by the worker's scheduler every half minute
(jobs/scheduler.py), docs/specs/31-day-plan.md:

  morning   "Plan your day" at the weekday's planning time (a notification, no model)
  checkin   the midday check-in at the plan's midpoint (a notification, no model)
  log       the evening log at the log time (an agent run, runs.py)
  week      the weekly summary on Sundays (an agent run)

Each fires at most once per day (the week's: once per week), also with several workers:
it is claimed in the reminders table first, the same once-only record task and event
reminders use. A step more than an hour late (the app was off) is skipped. While
automations are paused (Settings > Automations), the runs don't start; the
notifications still go.
"""

import logging
import uuid
from datetime import UTC, date, datetime, time

from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.features.automations import service as automations
from app.features.calendar.models import Reminder
from app.features.day_plan import service
from app.features.day_plan.models import DayPlan
from app.features.day_plan.timing import (
    due,
    local_day,
    log_time,
    midpoint,
    planning_time,
    weekly_time,
)
from app.features.notifications import service as notifications
from app.features.settings import service as settings_service
from app.features.tasks.schemas import OPEN_STATUSES

log = logging.getLogger(__name__)

# The reminders row of a step is keyed by this id, the step's kind and the day.
LEDGER_ID = uuid.UUID("0193a1d0-0000-7000-8000-00000000da51")
KINDS = ("dp.morning", "dp.checkin", "dp.log", "dp.week")


async def claim(db: AsyncSession, kind: str, day: date) -> bool:
    """Whether this call is the one that does `kind` for `day` (first come). Commits."""
    row = await db.scalar(
        insert(Reminder)
        .values(
            target_type=kind,
            target_id=LEDGER_ID,
            occurrence_start=datetime.combine(day, time(0), UTC),
        )
        .on_conflict_do_nothing()
        .returning(Reminder.id)
    )
    await db.commit()
    return row is not None


async def fire_due(now: datetime | None = None) -> list[str]:
    """Do the steps whose time has come. Returns what was done (for tests and logs)."""
    now = now or datetime.now(UTC)
    done: list[str] = []
    async with get_sessionmaker()() as db:
        settings = await service.get_settings(db)
        if not settings.enabled:
            return done
        tz = await settings_service.user_timezone(db)
        day = local_day(now, tz)
        plan = await service.get_plan(db, day)
        paused = (await automations.protections(db)).paused
        if due(planning_time(settings, day, tz), now) and (plan is None or plan.planned_at is None):
            if await claim(db, "dp.morning", day):
                await morning(db, day)
                done.append("morning")
        if plan is not None and plan.planned_at is not None and plan.checkin_sent_at is None:
            moment = await checkin_time(db, plan, tz)
            if due(moment, now) and await claim(db, "dp.checkin", day):
                await checkin(db, plan.id)
                done.append("checkin")
        if (
            not paused
            and plan is not None
            and plan.planned_at is not None
            and plan.log_at is None
            and due(log_time(settings, day, tz), now)
            and await claim(db, "dp.log", day)
        ):
            fresh = await db.get(DayPlan, plan.id)
            if fresh is not None:
                await service.start_log(db, fresh)
                done.append("log")
        if (
            not paused
            and due(weekly_time(settings, day, tz), now)
            and await claim(db, "dp.week", day)
        ):
            if await service.start_week(db, day) is not None:
                done.append("week")
    return done


async def checkin_time(db: AsyncSession, plan: DayPlan, tz: str) -> datetime | None:
    """The plan's midpoint, as the plan is now (a re-plan moves it). None when it has no
    timed tasks, or when it was planned after its midpoint (a late plan doesn't check in
    at once)."""
    found = await service.entries(db, plan)
    moment = midpoint(plan.day, service.blocks(found), tz)
    if moment is None or plan.planned_at is None or moment <= plan.planned_at:
        return None
    return moment


async def morning(db: AsyncSession, day: date) -> None:
    left = await service.leftovers(db, day)
    body = "What's on today? Anemo plans it with your tasks and calendar."
    if left:
        body += f" {len(left)} task{'s' if len(left) != 1 else ''} left from yesterday."
    await notifications.create(
        db, title="Plan your day", body=body, kind="reminder", link="/home?plan=form"
    )
    await service.notify()


async def checkin(db: AsyncSession, plan_id: uuid.UUID) -> None:
    plan = await db.get(DayPlan, plan_id)
    if plan is None:
        return
    found = await service.entries(db, plan)
    finished = [e for e in found if e.task.status == "done"]
    rest = [e for e in found if e.task.status in OPEN_STATUSES]
    body = f"Done {len(finished)} of {len(found)}."
    if rest:
        names = ", ".join(e.task.title for e in rest[:4]) + (" …" if len(rest) > 4 else "")
        body += f" Left: {names}."
    body += " What changed? Tap to re-plan the rest of the day."
    plan.checkin_sent_at = datetime.now(UTC)
    await db.commit()
    await notifications.create(
        db, title="Midday check-in", body=body, kind="reminder", link="/home?plan=replan"
    )
    await service.notify()
