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
from datetime import UTC, date, datetime, time, timedelta

from sqlalchemy import exists, literal, select
from sqlalchemy import update as sql_update
from sqlalchemy.dialects.postgresql import JSONB, insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.features.automations import service as automations
from app.features.automations.models import Automation
from app.features.calendar.models import Reminder
from app.features.day_plan import history, overrides, review, runs, service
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
from app.features.runs.models import Run, ToolCall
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
        # Today's planning time: a one-off change of this date first, then the weekly time.
        changes = await overrides.changes(db, day, day)
        if due(planning_time(settings, day, tz, changes), now) and (
            plan is None or plan.planned_at is None
        ):
            if await claim(db, "dp.morning", day):
                await morning(db, day)
                done.append("morning")
        if plan is not None and plan.planned_at is not None and plan.checkin_sent_at is None:
            moment = await checkin_time(db, plan, tz)
            if due(moment, now) and await claim(db, "dp.checkin", day):
                await checkin(db, plan.id)
                done.append("checkin")
        if (
            plan is not None
            and plan.planned_at is not None
            and plan.log_at is None
            and due(log_time(settings, day, tz), now)
            and await claim(db, "dp.log", day)
        ):
            fresh = await db.get(DayPlan, plan.id)
            if fresh is not None:
                done.append(await _log(db, fresh, paused))
        if due(weekly_time(settings, day, tz), now) and await claim(db, "dp.week", day):
            if await history.has_plans(db, day):
                done.append(await _week(db, day, paused))
        # A log or summary whose run failed: the facts all the same (no gaps in the history).
        done += await fill_gaps(db)
    return done


async def _log(db: AsyncSession, plan: DayPlan, paused: bool) -> str:
    """The evening log's run; without the model while automations are paused, or when the
    run can't be started."""
    if paused:
        await review.write_log(db, plan, None, run_id=None, missing=PAUSED)
        return "log-facts"
    plan_id = plan.id
    try:
        await review.start_log(db, plan)
    except Exception:  # noqa: BLE001 - the facts still go in
        log.warning("day plan log run not started", exc_info=True)
        await db.rollback()
        fresh = await db.get(DayPlan, plan_id)
        if fresh is not None:
            await review.write_log(db, fresh, None, run_id=None, missing=NOT_STARTED)
        return "log-facts"
    return "log"


async def _week(db: AsyncSession, day: date, paused: bool) -> str:
    if paused:
        await review.write_week(db, day, None, run_id=None, missing=PAUSED)
        return "week-facts"
    try:
        await review.start_week(db, day)
    except Exception:  # noqa: BLE001 - the facts still go in
        log.warning("day plan week run not started", exc_info=True)
        await db.rollback()
        await review.write_week(db, day, None, run_id=None, missing=NOT_STARTED)
        return "week-facts"
    return "week"


PAUSED = "automations are paused"
NOT_STARTED = "the run could not be started"
ENDED_WITHOUT = "the run ended without writing it"
GAP_DAYS = 3  # how far back a failed run's log or summary is still filled in


def why(run: Run) -> str:
    """Why a run left no comment: its error, in a line."""
    if run.status == "cancelled":
        return "the run was cancelled"
    if run.status == "failed":
        message = " ".join(str((run.error or {}).get("message") or "").split())
        return f"the run failed ({message[:160]})" if message else "the run failed"
    return ENDED_WITHOUT


async def fill_gaps(db: AsyncSession) -> list[str]:
    """Logs and weekly summaries whose run ended (failed, cancelled, or done without
    calling its tool): written now from the facts, with why the model's part is missing."""
    done: list[str] = []
    since = datetime.now(UTC) - timedelta(days=GAP_DAYS)
    ended = list(
        await db.scalars(
            select(Run).where(
                Run.created_at >= since,
                Run.automation_id.in_(
                    select(Automation.id).where(Automation.created_by.in_(("dp.log", "dp.week")))
                ),
                Run.status.in_(("completed", "failed", "cancelled")),
                Run.options["day_plan"]["kind"].astext.in_(("log", "week")),
            )
        )
    )
    for run in ended:
        found = runs.run_day(run)
        if found is None:
            continue
        kind, day = found
        if kind == "log":
            plan = await service.get_plan(db, day)
            if plan is None or plan.log_at is not None or plan.run_id != run.id:
                continue
            await review.write_log(db, plan, None, run_id=None, missing=why(run))
            done.append("log-facts")
        elif not await _wrote_week(db, run):
            await review.write_week(db, day, None, run_id=None, missing=why(run))
            await db.execute(
                sql_update(Run)
                .where(Run.id == run.id)
                .values(options=Run.options.op("||")(literal({"day_plan_filled": True}, JSONB)))
            )
            await db.commit()
            done.append("week-facts")
    return done


async def _wrote_week(db: AsyncSession, run: Run) -> bool:
    """The weekly run wrote its summary, or the summary was written for it already."""
    if (run.options or {}).get("day_plan_filled"):
        return True
    return bool(
        await db.scalar(
            select(
                exists().where(
                    ToolCall.run_id == run.id,
                    ToolCall.tool_name == "write_week_review",
                    ToolCall.status == "succeeded",
                )
            )
        )
    )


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
