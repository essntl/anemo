"""Applying a day plan (the set_day_plan tool, features/day_plan/service.py): checking the
items, scheduling and making the tasks, dropping the ones left out, the day document."""

import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.features.day_plan import document
from app.features.day_plan.models import DayPlan, DayPlanItem
from app.features.day_plan.service import (
    MAX_ITEMS,
    TAG,
    Entry,
    edit_document,
    entries,
    get_settings,
    notify,
    render_input,
    render_plan,
    span,
)
from app.features.settings import service as settings_service
from app.features.tasks import service as tasks
from app.features.tasks.models import Project, Task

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
            f"- {span(e.item)} · {document.task_link(e.task)}"
            if e.item.start_time
            else f"- {document.task_link(e.task)}"
            for e in rest
        ]
    if result.dropped:
        lines += ["", "Dropped: " + ", ".join(result.dropped)]
    return "\n".join(lines).strip()
