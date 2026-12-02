"""Day plan & review (docs/specs/31-day-plan.md): plan → do → log → look back.

  plan_out()     today's plan as the Home widget shows it
  form()         what the "Plan your day" form offers (events, open tasks)
  submit()       the form was sent: a planning run starts (runs.py)
  replan()       "what changed?": a re-planning run starts

apply.py: apply_plan(), the planning run's set_day_plan call (tasks get today's times and
reminders, new tasks are made, the day document gets its Plan). review.py: write_log(),
the evening run's write_day_log call, and add_note(), the user's note after the log.

The plan's structure (which tasks, at what time) is kept in day_plans/day_plan_items;
task changes go through the tasks service, so they are in the activity log and can be
undone like any other change.
"""

import asyncio
import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import Date, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError, Conflict
from app.events import bus
from app.features.calendar import service as calendar
from app.features.calendar import subscriptions
from app.features.day_plan import document, overrides, runs
from app.features.day_plan.models import DayPlan, DayPlanItem
from app.features.day_plan.schemas import (
    DayPlanIn,
    DayPlanOut,
    FormEventOut,
    FormOut,
    FormTaskOut,
    HoursIn,
    PlanItemOut,
)
from app.features.day_plan.timing import (
    NEXT_PROMPT_DAYS,
    Block,
    day_on,
    local_day,
    midpoint,
    next_prompt,
)
from app.features.documents import service as documents
from app.features.documents.models import Document
from app.features.focus.models import FocusSession
from app.features.runs.models import ACTIVE_STATUSES, Run
from app.features.settings import service as settings_service
from app.features.settings.sections import DayPlanSettings
from app.features.tasks.models import Task
from app.features.tasks.schemas import OPEN_STATUSES
from app.workspace import files

log = logging.getLogger(__name__)

TAG = "day-plan"  # on the tasks a plan makes
MAX_FORM_TASKS = 200
MAX_ITEMS = 40


async def get_settings(db: AsyncSession) -> DayPlanSettings:
    return await settings_service.get_section(db, DayPlanSettings, "day_plan")


async def today(db: AsyncSession) -> date:
    return local_day(datetime.now(UTC), await settings_service.user_timezone(db))


async def notify() -> None:
    """Tell the open tabs that a day plan changed (the widget refetches)."""
    await bus.publish_global("day_plan.changed", {})


async def get_plan(db: AsyncSession, day: date) -> DayPlan | None:
    return await db.scalar(select(DayPlan).where(DayPlan.day == day))


@dataclass
class Entry:
    item: DayPlanItem
    task: Task


async def entries(db: AsyncSession, plan: DayPlan, *, dropped: bool = False) -> list[Entry]:
    """The plan's tasks: the timed ones by time, then the others in their order."""
    rows = await db.execute(
        select(DayPlanItem, Task)
        .join(Task, Task.id == DayPlanItem.task_id)
        .where(DayPlanItem.plan_id == plan.id, DayPlanItem.dropped.is_(dropped))
        .order_by(DayPlanItem.start_time.asc().nulls_last(), DayPlanItem.position)
    )
    return [Entry(item, task) for item, task in rows.tuples()]


def done_by(task: Task, day: date, tz: str) -> bool:
    """Finished on `day` or before (a task finished later wasn't done that day)."""
    if task.status != "done" or task.completed_at is None:
        return False
    return local_day(task.completed_at, tz) <= day


def blocks(found: list[Entry]) -> list[Block]:
    return [Block(e.item.start_time, e.item.end_time) for e in found if e.item.start_time]


async def focus_minutes(db: AsyncSession, day: date, tz: str) -> dict[uuid.UUID | None, int]:
    """Focus minutes of a day by task (None: without a task)."""
    local = cast(func.timezone(tz, FocusSession.started_at), Date)
    rows = await db.execute(
        select(FocusSession.task_id, func.sum(FocusSession.minutes))
        .where(FocusSession.phase == "focus", local == day)
        .group_by(FocusSession.task_id)
    )
    return {task_id: int(total or 0) for task_id, total in rows.tuples()}


async def leftovers(db: AsyncSession, day: date) -> list[Task]:
    """The day before's plan tasks that are still open."""
    before = await get_plan(db, day - timedelta(days=1))
    if before is None:
        return []
    return [e.task for e in await entries(db, before) if e.task.status in OPEN_STATUSES]


def _hhmm(value: time | None) -> str | None:
    return value.strftime("%H:%M") if value else None


def _busy(plan: DayPlan) -> str | None:
    return plan.run_kind if plan.run_kind in ("plan", "replan", "log") else None


async def plan_out(db: AsyncSession, day: date | None = None) -> DayPlanOut:
    settings = await get_settings(db)
    tz = await settings_service.user_timezone(db)
    day = day or local_day(datetime.now(UTC), tz)
    plan = await get_plan(db, day)
    left = len(await leftovers(db, day))
    now = datetime.now(UTC)
    changes = await overrides.changes(db, day, day + timedelta(days=NEXT_PROMPT_DAYS))
    base: dict[str, Any] = {
        "day": day,
        "enabled": settings.enabled,
        "day_on": day_on(settings, day, changes),
        "leftovers": left,
        "next_prompt": next_prompt(
            settings,
            changes,
            now,
            tz,
            today_planned=plan is not None and plan.planned_at is not None,
        ),
    }
    if plan is None:
        return DayPlanOut(
            **base,
            state="none",
            busy=None,
            error=None,
            input=None,
            items=[],
            document_id=None,
            midpoint=None,
            checkin_sent_at=None,
            log_at=None,
            note_at=None,
        )
    run = await db.get(Run, plan.run_id) if plan.run_id else None
    running = run is not None and run.status in ACTIVE_STATUSES
    failed = run is not None and run.status in ("failed", "cancelled")
    if running and plan.run_kind == "plan":
        state = "planning"
    elif plan.planned_at is not None:
        state = "planned"
    else:
        state = "failed" if failed or run is None else "planning"
    found = await entries(db, plan)
    focus = await focus_minutes(db, day, tz)
    items = [
        PlanItemOut(
            task_id=e.task.id,
            title=e.task.title,
            status=e.task.status,
            done=e.task.status == "done",
            start=_hhmm(e.item.start_time),
            end=_hhmm(e.item.end_time),
            project_id=e.task.project_id,
            focus_minutes=focus.get(e.task.id, 0),
            created_for_plan=e.item.created_for_plan,
            remind_minutes=e.task.remind_minutes,
        )
        for e in found
    ]
    error = ((run.error or {}).get("message") if failed and run else None) or (
        "The run was cancelled." if failed and run and run.status == "cancelled" else None
    )
    return DayPlanOut(
        **base,
        state=state,
        busy=_busy(plan) if running else None,
        error=error,
        input=DayPlanIn.model_validate(plan.input) if plan.input else None,
        items=items,
        document_id=plan.document_id,
        midpoint=midpoint(day, blocks(found), tz),
        checkin_sent_at=plan.checkin_sent_at,
        log_at=plan.log_at,
        note_at=plan.note_at,
    )


# -- the form ------------------------------------------------------------------------------


def merge_hours(stretches: list[tuple[time, time]]) -> list[HoursIn]:
    """Busy stretches from events, overlapping ones joined."""
    merged: list[list[time]] = []
    for start, end in sorted(stretches):
        if merged and start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return [HoursIn(start=_hhmm(s) or "", end=_hhmm(e) or "", busy=True) for s, e in merged]


async def form(db: AsyncSession) -> FormOut:
    tz = await settings_service.user_timezone(db)
    zone = ZoneInfo(tz)
    day = local_day(datetime.now(UTC), tz)
    lo = datetime.combine(day, time(0), zone).astimezone(UTC)
    hi = lo + timedelta(days=1)
    events: list[FormEventOut] = []
    stretches: list[tuple[time, time]] = []
    not_busy = await subscriptions.not_busy_prefixes(db)
    for occ in await calendar.occurrences(db, lo, hi):
        if occ.event.all_day:
            events.append(FormEventOut(title=occ.title, start=None, end=None, all_day=True))
            continue
        start = max(occ.start_at, lo).astimezone(zone).time()
        end_at = min(occ.end_at, hi - timedelta(minutes=1)).astimezone(zone)
        end = end_at.time()
        events.append(
            FormEventOut(title=occ.title, start=_hhmm(start), end=_hhmm(end), all_day=False)
        )
        free = any((occ.event.external_key or "").startswith(p) for p in not_busy)
        if end > start and not free:
            stretches.append((start, end))
    left = {t.id for t in await leftovers(db, day)}
    open_tasks = list(
        await db.scalars(
            select(Task)
            .where(Task.status.in_(OPEN_STATUSES))
            .order_by(Task.due_date.asc().nulls_last(), Task.priority.desc(), Task.sort_order)
            .limit(MAX_FORM_TASKS)
        )
    )

    def rank(task: Task) -> tuple[int, int]:
        overdue = task.due_date is not None and task.due_date < day
        # Left from yesterday and overdue first, then today's, then the rest.
        first = 0 if task.id in left or overdue else 1 if task.due_date == day else 2
        return first, open_tasks.index(task)

    return FormOut(
        day=day,
        events=events,
        hours=merge_hours(stretches),
        tasks=[
            FormTaskOut(
                id=t.id,
                title=t.title,
                project_id=t.project_id,
                due_date=t.due_date,
                due_time=_hhmm(t.due_time),
                priority=t.priority,
                overdue=t.due_date is not None and t.due_date < day,
                leftover=t.id in left,
            )
            for t in sorted(open_tasks, key=rank)
        ],
    )


# -- starting runs -------------------------------------------------------------------------


async def check_idle(db: AsyncSession, plan: DayPlan) -> None:
    run = await db.get(Run, plan.run_id) if plan.run_id else None
    if run is not None and run.status in ACTIVE_STATUSES:
        raise Conflict("Anemo is still working on today's plan", code="day_plan_busy")


async def submit(
    db: AsyncSession,
    body: DayPlanIn,
    draft_lines: list[str] | None = None,
    needs: list[str] | None = None,
) -> DayPlan:
    """The form was sent: keep what it said and start the planning run, which starts from
    `draft_lines` (the draft without a model, draft.prompt_lines) and knows `needs` (what
    needs the user, attention.brief_lines). Commits."""
    day = await today(db)
    plan = await get_plan(db, day)
    if plan is not None and plan.planned_at is not None:
        raise Conflict("Today is planned already: re-plan it instead", code="day_planned")
    if plan is None:
        plan = DayPlan(day=day, input={})
        db.add(plan)
        await db.flush()
    else:
        await check_idle(db, plan)
    plan.input = body.model_dump(mode="json")
    picked = list(await db.scalars(select(Task).where(Task.id.in_(body.task_ids))))
    if len(picked) != len(set(body.task_ids)):
        raise AppError("One of the picked tasks no longer exists", code="task_not_found")
    prompt = await runs.plan_prompt(db, plan, picked, draft_lines, needs)
    run = await runs.start(db, "plan", day, prompt)
    plan.run_id, plan.run_kind = run.id, "plan"
    await db.commit()
    await runs.started()
    await notify()
    return plan


async def replan(db: AsyncSession, text: str) -> DayPlan:
    """ "What changed?": the agent updates the rest of the day. Commits."""
    day = await today(db)
    plan = await get_plan(db, day)
    if plan is None or plan.planned_at is None:
        raise Conflict("Plan the day first", code="day_not_planned")
    await check_idle(db, plan)
    found = [(e.item, e.task) for e in await entries(db, plan)]
    prompt = await runs.replan_prompt(db, found, text)
    run = await runs.start(db, "replan", day, prompt)
    plan.run_id, plan.run_kind = run.id, "replan"
    await db.commit()
    await runs.started()
    await notify()
    return plan


# -- the day document ----------------------------------------------------------------------


def span(item: DayPlanItem) -> str:
    start = _hhmm(item.start_time) or ""
    end = _hhmm(item.end_time) if item.end_time else None
    return f"{start}–{end}" if end else start


def render_plan(found: list[Entry]) -> str:
    timed = [e for e in found if e.item.start_time]
    untimed = [e for e in found if not e.item.start_time]
    lines: list[str] = []
    if timed:
        lines += ["### Timeline", ""]
        lines += [f"- {span(e.item)} · {document.task_link(e.task)}" for e in timed]
    if untimed:
        lines += ["", "### To do", ""] if lines else ["### To do", ""]
        lines += [f"- {document.task_link(e.task)}" for e in untimed]
    return "\n".join(lines) or "Nothing planned."


def render_input(body: dict[str, Any], picked: list[Task]) -> str:
    lines: list[str] = []
    if (body.get("text") or "").strip():
        lines += [body["text"].strip(), ""]
    if body.get("priorities"):
        lines += ["**Priorities**", ""]
        lines += [f"{i}. {p}" for i, p in enumerate(body["priorities"], 1)]
        lines.append("")
    if body.get("hours"):
        lines += ["**Hours**", ""]
        lines += [
            f"- {h['start']}–{h['end']} {'busy' if h.get('busy') else 'free'}"
            for h in body["hours"]
        ]
        lines.append("")
    if picked:
        lines += ["**Picked tasks**", ""]
        lines += [f"- {document.task_link(t)}" for t in picked]
    return "\n".join(lines).strip() or "(Nothing was filled in.)"


async def _document(db: AsyncSession, plan: DayPlan) -> Document | None:
    doc = await db.get(Document, plan.document_id) if plan.document_id else None
    if doc is not None:
        return doc
    path = document.day_path(plan.day)
    doc = await documents.by_path(db, path)
    if doc is None and await asyncio.to_thread(files.resolve(path).is_file):
        await documents.reconcile(db)  # the file is there but not indexed yet
        doc = await documents.by_path(db, path)
    return doc


async def edit_document(
    db: AsyncSession,
    plan: DayPlan,
    change: Callable[[str], str],
    *,
    author: str,
    run_id: uuid.UUID | None = None,
) -> Document:
    """Apply `change` to the day document (made first if it isn't there). Commits."""
    plan_id = plan.id
    doc = await _document(db, plan)
    if doc is None:
        content = change(document.new_day(plan.day))
        try:
            doc = await documents.create(
                db, document.day_path(plan.day), content, author=author, run_id=run_id
            )
        except Conflict:
            doc = await _document(db, plan)  # made meanwhile
            if doc is None:
                raise
            doc = await _save(db, doc, change, author=author, run_id=run_id)
    else:
        doc = await _save(db, doc, change, author=author, run_id=run_id)
    fresh = await db.get(DayPlan, plan_id)
    if fresh is not None and fresh.document_id != doc.id:
        fresh.document_id = doc.id
        await db.commit()
    return doc


async def _save(
    db: AsyncSession,
    doc: Document,
    change: Callable[[str], str],
    *,
    author: str,
    run_id: uuid.UUID | None,
) -> Document:
    content = await documents.read(db, doc)
    updated = change(content)
    if updated == content:
        return doc
    return await documents.save(db, doc, updated, base_hash=None, author=author, run_id=run_id)
