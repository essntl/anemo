"""Applying a day plan (the set_day_plan tool, features/day_plan/service.py): checking the
items, scheduling and making the tasks, dropping the ones left out, the day document."""

import re
import uuid
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, time
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.features.day_plan import document
from app.features.day_plan.models import DayPlan, DayPlanItem
from app.features.day_plan.schemas import DayPlanIn, DraftApplyIn
from app.features.day_plan.service import (
    MAX_ITEMS,
    TAG,
    check_idle,
    edit_document,
    entries,
    get_plan,
    get_settings,
    notify,
    render_input,
    render_plan,
    today,
)
from app.features.settings import service as settings_service
from app.features.tasks import service as tasks
from app.features.tasks.models import Project, Task
from app.features.tasks.schemas import OPEN_STATUSES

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
    merged: list[str] = field(default_factory=list)  # left out: the same task twice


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


# "(continued)", "part 2", "(2)" and the like at the end of a title: the same task.
_SEQUEL = re.compile(
    r"[\s:,–—-]*[(\[]?\s*(?:continued|cont\.?|contd|part\s*\d+|ч\.\s*\d+|"
    r"продолжение|продовження|\d+)\s*[)\]]?\s*$",
    re.IGNORECASE,
)


def plain(title: str) -> str:
    return " ".join(title.split()).casefold()


def base_title(title: str) -> str:
    """A title without a "(continued)" or "part 2" at the end, for matching."""
    title = plain(title)
    return _SEQUEL.sub("", title).strip() or title


async def match_existing(
    db: AsyncSession, plan_id: uuid.UUID, items: list[ItemIn]
) -> tuple[list[ItemIn], list[str]]:
    """New items (a title, no id) that are an open task already (the same title, maybe
    with a "(continued)" or "part 2" added) become that task; one that is then in the
    plan twice is left out (a task has one place in the plan). Returns the items and the
    titles that were kept as one task. Re-planning so never duplicates a task (spec 33
    §5.3)."""
    in_plan = {
        t.id: t
        for t in await db.scalars(
            select(Task)
            .join(DayPlanItem, DayPlanItem.task_id == Task.id)
            .where(DayPlanItem.plan_id == plan_id, Task.status.in_(OPEN_STATUSES))
        )
    }
    out: list[ItemIn] = []
    merged: list[str] = []
    seen = {i.task_id for i in items if i.task_id}
    for item in items:
        if item.task_id is None and (item.title or "").strip():
            base = base_title(item.title or "")
            # The task's own title is the base: "Read part 2" is not "Read part 1".
            match = next((t for t in in_plan.values() if plain(t.title) == base), None)
            if match is None:
                match = await db.scalar(
                    select(Task)
                    .where(Task.status.in_(OPEN_STATUSES), func.lower(Task.title) == base)
                    .order_by(Task.created_at)
                    .limit(1)
                )
            if match is not None:
                if match.id in seen:
                    merged.append(item.title or "")
                    continue
                seen.add(match.id)
                item = replace(item, task_id=match.id, title=None, project=None)
        out.append(item)
    return out, merged


async def apply_plan(
    db: AsyncSession,
    plan: DayPlan,
    items: list[ItemIn],
    *,
    run_id: uuid.UUID | None,
    update_note: str | None = None,
    author: str = "agent",
) -> Applied:
    """Make `items` the plan (for a re-plan: the rest of the day). Tasks get the day, a
    time and the reminder from the settings; new ones are made and tagged; open plan
    tasks left out are dropped and get their old due date back; finished ones stay.
    Everything is checked before anything changes. Commits (each task change on its own,
    through the tasks service: activity log, undo)."""
    settings = await get_settings(db)
    tz = await settings_service.user_timezone(db)
    plan_id, day = plan.id, plan.day
    items, merged = await match_existing(db, plan_id, items)
    found, projects = await _validate(db, items)
    existing = {
        item.task_id: item
        for item in await db.scalars(select(DayPlanItem).where(DayPlanItem.plan_id == plan_id))
    }
    result = Applied(merged=merged)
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
        plan_text = render_plan(found_now)
        line = change_line(update_note or "", result, f"{now:%H:%M}")

        def change(content: str) -> str:
            # One current timeline, and a line in the change log.
            content = document.set_section(content, "Plan", plan_text)
            return document.set_section(content, document.CHANGES, line, append=True)

    await edit_document(db, fresh, change, author=author, run_id=run_id)
    await notify()
    return result


def change_line(note: str, result: Applied, at: str) -> str:
    """One line of the day document's change log: when, what changed, what was dropped."""
    text = " ".join(note.split()) or "Re-planned."
    if result.dropped:
        text += f" Dropped: {', '.join(result.dropped)}."
    return f"- {at} · {text}"


async def apply_draft(db: AsyncSession, body: DraftApplyIn) -> Applied:
    """ "Draft without Anemo": the draft becomes today's plan as it is, without a planning
    run (a day planned already is re-planned with it). Commits."""
    day = await today(db)
    plan = await get_plan(db, day)
    if plan is None:
        plan = DayPlan(day=day, input={})
        db.add(plan)
        await db.flush()
    else:
        await check_idle(db, plan)
    replanning = plan.planned_at is not None
    if not replanning:
        picked = DayPlanIn(task_ids=[i.task_id for i in body.items])
        plan.input = picked.model_dump(mode="json")
    items = [
        ItemIn(
            task_id=i.task_id,
            start=time.fromisoformat(i.start) if i.start else None,
            end=time.fromisoformat(i.end) if i.end else None,
        )
        for i in body.items
    ]
    return await apply_plan(
        db,
        plan,
        items,
        run_id=None,
        update_note="Applied a new draft." if replanning else None,
        author="user",
    )
