"""The day plan's look back (features/day_plan/service.py): the facts of a day, the evening
log, notes during the day and the weekly summary."""

import asyncio
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime

from sqlalchemy import Date, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import Conflict
from app.features.day_plan import document, history, runs
from app.features.day_plan.models import DayPlan
from app.features.day_plan.service import (
    done_by,
    edit_document,
    entries,
    focus_minutes,
    get_plan,
    notify,
    today,
)
from app.features.documents import service as documents
from app.features.documents.models import Document
from app.features.notifications import service as notifications
from app.features.runs.models import Run
from app.features.settings import service as settings_service
from app.features.tasks.models import Task
from app.workspace import files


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


async def start_log(db: AsyncSession, plan: DayPlan) -> Run:
    """The evening log's run (firings.py). Commits."""
    facts = await day_facts(db, plan)
    run = await runs.start(db, "log", plan.day, runs.log_prompt(plan.day, render_log(facts)))
    plan.run_id, plan.run_kind = run.id, "log"
    await db.commit()
    await runs.started()
    await notify()
    return run
