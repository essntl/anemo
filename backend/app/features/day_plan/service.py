"""Day plan & review (docs/specs/31-day-plan.md): plan → do → log → look back.

  plan_out()     today's plan as the Home widget shows it
  form()         what the "Plan your day" form offers (events, open tasks)
  submit()       the form was sent: a planning run starts (runs.py)
  replan()       "what changed?": a re-planning run starts
  apply_plan()   the planning run's set_day_plan call: tasks get today's times and
                 reminders, new tasks are made, the day document gets its Plan
  write_log()    the evening run's write_day_log call: the Log section (numbers from the DB)
  add_note()     the user's note after the log

The plan's structure (which tasks, at what time) is kept in day_plans/day_plan_items;
task changes go through the tasks service, so they are in the activity log and can be
undone like any other change.
"""

import asyncio
import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import Date, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError, Conflict
from app.events import bus
from app.features.calendar import service as calendar
from app.features.day_plan import document, history, overrides, runs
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
from app.features.notifications import service as notifications
from app.features.runs.models import ACTIVE_STATUSES, Run
from app.features.settings import service as settings_service
from app.features.settings.sections import DayPlanSettings
from app.features.tasks import service as tasks
from app.features.tasks.models import Project, Task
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
        if end > start:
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


async def _check_idle(db: AsyncSession, plan: DayPlan) -> None:
    run = await db.get(Run, plan.run_id) if plan.run_id else None
    if run is not None and run.status in ACTIVE_STATUSES:
        raise Conflict("Anemo is still working on today's plan", code="day_plan_busy")


async def submit(db: AsyncSession, body: DayPlanIn) -> DayPlan:
    """The form was sent: keep what it said and start the planning run. Commits."""
    day = await today(db)
    plan = await get_plan(db, day)
    if plan is not None and plan.planned_at is not None:
        raise Conflict("Today is planned already: re-plan it instead", code="day_planned")
    if plan is None:
        plan = DayPlan(day=day, input={})
        db.add(plan)
        await db.flush()
    else:
        await _check_idle(db, plan)
    plan.input = body.model_dump(mode="json")
    picked = list(await db.scalars(select(Task).where(Task.id.in_(body.task_ids))))
    if len(picked) != len(set(body.task_ids)):
        raise AppError("One of the picked tasks no longer exists", code="task_not_found")
    prompt = await runs.plan_prompt(db, plan, picked)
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
    await _check_idle(db, plan)
    found = [(e.item, e.task) for e in await entries(db, plan)]
    prompt = await runs.replan_prompt(db, found, text)
    run = await runs.start(db, "replan", day, prompt)
    plan.run_id, plan.run_kind = run.id, "replan"
    await db.commit()
    await runs.started()
    await notify()
    return plan


async def start_log(db: AsyncSession, plan: DayPlan) -> Run:
    """The evening log's run (firings.py). Commits."""
    facts = await day_facts(db, plan)
    run = await runs.start(db, "log", plan.day, runs.log_prompt(plan.day, render_log(facts)))
    plan.run_id, plan.run_kind = run.id, "log"
    await db.commit()
    await runs.started()
    await notify()
    return run


# -- the day document ----------------------------------------------------------------------


def _span(item: DayPlanItem) -> str:
    start = _hhmm(item.start_time) or ""
    end = _hhmm(item.end_time) if item.end_time else None
    return f"{start}–{end}" if end else start


def render_plan(found: list[Entry]) -> str:
    timed = [e for e in found if e.item.start_time]
    untimed = [e for e in found if not e.item.start_time]
    lines: list[str] = []
    if timed:
        lines += ["### Timeline", ""]
        lines += [f"- {_span(e.item)} · {document.task_link(e.task)}" for e in timed]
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


# -- applying a plan (the set_day_plan tool) -----------------------------------------------


@dataclass
class ItemIn:
    """One task of the plan the agent sent: an existing task (`task_id`) or a new one
    (`title`, optionally in `project`)."""

    task_id: uuid.UUID | None = None
    title: str | None = None
    project: str | None = None
    start: time | None = None
    end: time | None = None


@dataclass
class Applied:
    scheduled: int = 0
    created: list[str] = field(default_factory=list)
    dropped: list[str] = field(default_factory=list)
    kept_done: int = 0


def _before(task: Task) -> dict[str, Any]:
    return {
        "due_date": task.due_date.isoformat() if task.due_date else None,
        "due_time": task.due_time.isoformat() if task.due_time else None,
        "remind_minutes": task.remind_minutes,
    }


def _restore(before: dict[str, Any] | None) -> dict[str, Any]:
    before = before or {}
    due = before.get("due_date")
    return {
        "due_date": date.fromisoformat(due) if due else None,
        "due_time": time.fromisoformat(before["due_time"])
        if due and before.get("due_time")
        else None,
        "remind_minutes": before.get("remind_minutes") if due else None,
    }


async def _validate(
    db: AsyncSession, items: list[ItemIn]
) -> tuple[dict[uuid.UUID, Task], dict[str, Project]]:
    if len(items) > MAX_ITEMS:
        raise AppError(f"A plan has at most {MAX_ITEMS} tasks", code="day_plan_too_long")
    ids = [i.task_id for i in items if i.task_id]
    if len(ids) != len(set(ids)):
        raise AppError("A task is in the plan twice", code="day_plan_duplicate")
    found = {t.id: t for t in await db.scalars(select(Task).where(Task.id.in_(ids)))}
    for i in items:
        if i.task_id and i.task_id not in found:
            raise AppError(f"No task with id {i.task_id}", code="task_not_found")
        if not i.task_id and not (i.title or "").strip():
            raise AppError("A new task needs a title", code="day_plan_title")
        if i.end and not i.start:
            raise AppError("A task with an end time needs a start time", code="day_plan_time")
        if i.start and i.end and i.end <= i.start:
            raise AppError("A task must end after it starts", code="day_plan_time")
    projects = {p.name.casefold(): p for p in await db.scalars(select(Project))}
    for i in items:
        if i.project and i.project.strip().casefold() not in projects:
            raise AppError(f"No project named '{i.project}'", code="project_not_found")
    return found, projects


async def apply_plan(
    db: AsyncSession,
    plan: DayPlan,
    items: list[ItemIn],
    *,
    run_id: uuid.UUID,
    update_note: str | None = None,
) -> Applied:
    """Make `items` the plan (for a re-plan: the rest of the day). Tasks get the day, a
    time and the reminder from the settings; new ones are made and tagged; open plan
    tasks left out are dropped and get their old due date back; finished ones stay.
    Everything is checked before anything changes. Commits (each task change on its own,
    through the tasks service: activity log, undo)."""
    settings = await get_settings(db)
    tz = await settings_service.user_timezone(db)
    found, projects = await _validate(db, items)
    plan_id, day = plan.id, plan.day
    existing = {
        item.task_id: item
        for item in await db.scalars(select(DayPlanItem).where(DayPlanItem.plan_id == plan_id))
    }
    result = Applied()
    wanted = {i.task_id for i in items if i.task_id}
    for task_id, item in existing.items():
        if item.dropped or task_id in wanted:
            continue
        task = await db.get(Task, task_id)
        if task is None:
            continue
        if task.status == "done":
            result.kept_done += 1  # done stays in the plan
            continue
        item.dropped = True
        await db.flush()
        result.dropped.append(task.title)
        await tasks.update_task(db, task, _restore(item.before))
    for position, wish in enumerate(items):
        timed = wish.start is not None
        due = {
            "due_date": day,
            "due_time": wish.start,
            "remind_minutes": settings.remind_minutes if timed else None,
        }
        made = False
        if wish.task_id:
            task = found[wish.task_id]
            before = _before(task)
            if task.status != "done":
                changes = {k: v for k, v in due.items() if getattr(task, k) != v}
                if changes:
                    task = await tasks.update_task(db, task, changes)
                result.scheduled += 1
        else:
            project = projects.get((wish.project or "").strip().casefold())
            task = await tasks.create_task(
                db,
                {
                    "title": (wish.title or "").strip()[:300],
                    "tags": [TAG],
                    "project_id": project.id if project else None,
                    **due,
                },
                created_by="agent",
                run_id=run_id,
            )
            before, made = None, True
            result.created.append(task.title)
            result.scheduled += 1
        kept = existing.get(task.id)
        if kept is None:
            db.add(
                DayPlanItem(
                    plan_id=plan_id,
                    task_id=task.id,
                    start_time=wish.start,
                    end_time=wish.end,
                    position=position,
                    created_for_plan=made,
                    before=before,
                )
            )
        else:
            kept.start_time, kept.end_time, kept.position = wish.start, wish.end, position
            kept.dropped = False
        await db.commit()
    fresh = await db.get(DayPlan, plan_id)
    assert fresh is not None
    first = fresh.planned_at is None
    if first:
        fresh.planned_at = datetime.now(UTC)
    else:
        fresh.updates += 1
    await db.commit()
    found_now = await entries(db, fresh)
    if first:
        picked_ids = [uuid.UUID(t) for t in fresh.input.get("task_ids", [])]
        picked = list(await db.scalars(select(Task).where(Task.id.in_(picked_ids))))
        input_text = render_input(fresh.input, picked)
        plan_text = render_plan(found_now)

        def change(content: str) -> str:
            content = document.set_section(content, "Input", input_text)
            return document.set_section(content, "Plan", plan_text)
    else:
        now = datetime.now(UTC).astimezone(ZoneInfo(tz))
        body = _update_text(update_note or "", found_now, result, tz)
        name = f"Update {now:%H:%M}"

        def change(content: str) -> str:
            return document.set_section(content, name, body, append=True)

    await edit_document(db, fresh, change, author="agent", run_id=run_id)
    await notify()
    return result


def _update_text(note: str, found: list[Entry], result: Applied, tz: str) -> str:
    lines = [f"> {line}" for line in note.strip().splitlines() if line.strip()]
    rest = [e for e in found if e.task.status != "done"]
    if rest:
        lines += ["", "The rest of the day:", ""]
        lines += [
            f"- {_span(e.item)} · {document.task_link(e.task)}"
            if e.item.start_time
            else f"- {document.task_link(e.task)}"
            for e in rest
        ]
    if result.dropped:
        lines += ["", "Dropped: " + ", ".join(result.dropped)]
    return "\n".join(lines).strip()


# -- the evening log -----------------------------------------------------------------------


@dataclass
class DayFacts:
    day: date
    done: list[tuple[Task, int]]  # with focus minutes
    open: list[Task]
    extra: list[tuple[Task, int]]  # finished today, not in the plan
    planned: int
    focus_total: int


async def day_facts(db: AsyncSession, plan: DayPlan) -> DayFacts:
    """What the log says, all from the database (tasks and focus sessions)."""
    tz = await settings_service.user_timezone(db)
    found = await entries(db, plan)
    focus = await focus_minutes(db, plan.day, tz)
    in_plan = {e.task.id for e in found}
    local = cast(func.timezone(tz, Task.completed_at), Date)
    finished = list(
        await db.scalars(
            select(Task).where(Task.status == "done", local == plan.day).order_by(Task.completed_at)
        )
    )
    return DayFacts(
        day=plan.day,
        done=[(e.task, focus.get(e.task.id, 0)) for e in found if done_by(e.task, plan.day, tz)],
        open=[e.task for e in found if not done_by(e.task, plan.day, tz)],
        extra=[(t, focus.get(t.id, 0)) for t in finished if t.id not in in_plan],
        planned=len(found),
        focus_total=sum(focus.values()),
    )


def _with_focus(task: Task, minutes: int) -> str:
    return f"- {document.task_link(task)}" + (f" · {minutes} min focus" if minutes else "")


def render_log(facts: DayFacts, comment: str | None = None, missing: str | None = None) -> str:
    """The Log section. `missing`: why the model's comment isn't there (its run failed);
    the facts are written all the same, so the history has no gaps."""
    lines = [f"**Done** ({len(facts.done)})", ""]
    lines += [_with_focus(t, m) for t, m in facts.done] or ["- (none)"]
    lines += ["", f"**Not done** ({len(facts.open)})", ""]
    lines += [f"- {document.task_link(t)}" for t in facts.open] or ["- (none)"]
    if facts.extra:
        lines += ["", f"**Extra** ({len(facts.extra)})", ""]
        lines += [_with_focus(t, m) for t, m in facts.extra]
    lines += [
        "",
        f"**Totals**: {len(facts.done)} of {facts.planned} planned tasks done · "
        f"{facts.focus_total} min focus",
    ]
    if comment and comment.strip():
        lines += ["", comment.strip()]
    elif missing:
        lines += ["", f"_No comment from the assistant: {missing}._"]
    return "\n".join(lines)


async def write_log(
    db: AsyncSession,
    plan: DayPlan,
    comment: str | None,
    *,
    run_id: uuid.UUID | None,
    missing: str | None = None,
) -> None:
    """The Log section (replacing an earlier one of the day). `missing`: written without
    the model, and why (firings.py). Commits."""
    text = render_log(await day_facts(db, plan), comment, missing)
    plan_id = plan.id
    await edit_document(
        db, plan, lambda c: document.set_section(c, "Log", text), author="agent", run_id=run_id
    )
    fresh = await db.get(DayPlan, plan_id)
    if fresh is not None:
        fresh.log_at = datetime.now(UTC)
        await db.commit()
    await notify()


async def add_note(db: AsyncSession, text: str) -> DayPlan:
    """The user's note about today, added to the Note section. Commits."""
    plan = await get_plan(db, await today(db))
    if plan is None:
        raise Conflict("Plan the day first", code="day_not_planned")
    plan_id = plan.id
    await edit_document(
        db,
        plan,
        lambda c: document.set_section(c, "Note", text.strip(), append=True),
        author="user",
    )
    fresh = await db.get(DayPlan, plan_id)
    assert fresh is not None
    fresh.note_at = datetime.now(UTC)
    await db.commit()
    await notify()
    return fresh


# -- the weekly summary ---------------------------------------------------------------------


async def start_week(db: AsyncSession, day: date) -> Run | None:
    """The weekly summary's run for the week of `day` (firings.py); None when no day of
    it was planned. Commits."""
    facts = await history.week_facts(db, day)
    if facts.days_planned == 0:
        return None
    run = await runs.start(
        db, "week", day, runs.week_prompt(facts.week, history.render_week(facts))
    )
    await db.commit()
    await runs.started()
    return run


async def write_week(
    db: AsyncSession,
    day: date,
    observation: str | None,
    *,
    run_id: uuid.UUID | None,
    missing: str | None = None,
) -> Document:
    """documents/plans/weekly/YYYY-Www.md (replaced if the week has one), and the
    notification that links to it. `missing`: written without the model (no observation),
    and why. Commits."""
    facts = await history.week_facts(db, day)
    body = history.render_week(facts, observation, missing)
    path = document.week_path(day)
    content = document.new_week(day, body)
    doc = await documents.by_path(db, path)
    if doc is None and await asyncio.to_thread(files.resolve(path).is_file):
        await documents.reconcile(db)
        doc = await documents.by_path(db, path)
    if doc is None:
        doc = await documents.create(db, path, content, author="agent", run_id=run_id)
    else:
        doc = await documents.save(
            db, doc, content, base_hash=None, author="agent", run_id=run_id, new_revision=True
        )
    await notifications.create(
        db,
        title=f"Your week {facts.week}",
        body=f"{facts.done} of {facts.planned} planned tasks done on {facts.days_planned} "
        f"planned days.",
        kind="automation",
        link=f"/documents/{doc.id}",
    )
    return doc
