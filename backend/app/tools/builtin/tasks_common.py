"""What the task tools (tools/builtin/tasks.py) share: a task as one line, ids, projects,
changing one task, and what a validation error says."""

import uuid
from datetime import date, time
from typing import Any

from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select

from app.core.errors import AppError
from app.features.projects import service as projects
from app.features.tasks import service
from app.features.tasks.models import Project, Task
from app.features.tasks.schemas import (
    MAX_BLOCKERS,
    MAX_CHECKLIST,
    OPEN_STATUSES,
    ChecklistItem,
    SubtasksChoice,
    TaskStatus,
    clean_rrule,
    clean_tags,
)
from app.tools.base import ToolContext, ToolResult
from app.tools.builtin import linking
from app.tools.builtin import sources as src

PRIORITY = {0: "", 1: "low", 2: "medium", 3: "high"}
NOTES = (
    "Notes (Markdown). Link a workspace file with [name](/files?path=<path>), a document "
    "with [title](/documents/<id>), another task with [title](/tasks?task=<id>)"
)


def task_line(task: Task, projects: dict[uuid.UUID, str], waits_on: int = 0) -> str:
    """One line per task. `waits_on`: how many open tasks it is blocked by."""
    facts = [task.status.replace("_", " ")]
    if task.priority:
        facts.append(f"{PRIORITY[task.priority]} priority")
    if task.due_date:
        when = task.due_date.isoformat() + (f" {task.due_time:%H:%M}" if task.due_time else "")
        facts.append(f"due {when}")
    if task.do_date:
        facts.append(f"do on {task.do_date.isoformat()}")
    if task.estimate_minutes:
        facts.append(f"takes {task.estimate_minutes} min")
    if task.project_id in projects:
        facts.append(f"project {projects[task.project_id]}")
    if task.rrule:
        facts.append(f"repeats {task.rrule}")
    if task.tags:
        facts.append("tags " + ", ".join(task.tags))
    if props := linking.values_text(task.properties, without=("tags",)):
        facts.append(props)
    if task.parent_id:
        facts.append(f"subtask of [{task.parent_id}]")
    if task.checklist:
        ticked = sum(1 for i in task.checklist if i.get("done"))
        facts.append(f"checklist {ticked}/{len(task.checklist)}")
    if waits_on:
        facts.append(f"waits on {waits_on} open task{'s' if waits_on != 1 else ''}")
    facts += src.facts(task)
    return f"[{task.id}] {task.title} ({'; '.join(facts)})"


async def waits_on_counts(db: Any, tasks: list[Task]) -> dict[uuid.UUID, int]:
    """For each task, how many of the tasks it waits on are still open."""
    blocked_by = await service.blocked_by_map(db, [t.id for t in tasks])
    blocker_ids = {b for ids in blocked_by.values() for b in ids}
    open_ids = (
        set(
            await db.scalars(
                select(Task.id).where(Task.id.in_(blocker_ids), Task.status.in_(OPEN_STATUSES))
            )
        )
        if blocker_ids
        else set()
    )
    return {tid: sum(1 for b in ids if b in open_ids) for tid, ids in blocked_by.items()}


def parse_ids(values: list[str]) -> list[uuid.UUID] | str:
    """Task ids as given by the model, or the first one that isn't an id."""
    found: list[uuid.UUID] = []
    for value in values:
        task_id = parse_id(value)
        if task_id is None:
            return value
        found.append(task_id)
    return found


async def project_names(db: Any) -> dict[uuid.UUID, str]:
    return {p.id: p.name for p in await db.scalars(select(Project))}


async def project_id_for(db: Any, name: str | None) -> uuid.UUID | None:
    """The project with this name; created when it does not exist yet."""
    if not name or not name.strip():
        return None
    found: uuid.UUID = (await projects.get_or_create_by_name(db, name)).id
    return found


def parse_id(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value.strip())
    except ValueError:
        return None


SUBTASKS = (
    "Completing a task that has open subtasks: 'finish' them too or 'keep' them open. "
    "Ask the user if unsure."
)


ESTIMATE = "How long it takes, in minutes (day planning fits tasks by this)"
DO_DATE = "The day to work on it, which is not its deadline (that is due_date)"
REPEAT = (
    "Repeat rule (RFC 5545), e.g. FREQ=DAILY, FREQ=WEEKLY;BYDAY=MO,TH or "
    "FREQ=MONTHLY;BYMONTHDAY=1. Needs a due date; finishing the task adds the next one."
)


class UpdateTaskInput(BaseModel):
    id: str = Field(description="The task's id (from list_tasks)")
    title: str | None = Field(None, min_length=1, max_length=300)
    description: str | None = Field(None, max_length=20_000, description=NOTES)
    status: TaskStatus | None = Field(None, description="Use 'done' to complete a task")
    priority: int | None = Field(None, ge=0, le=3)
    due_date: date | None = None
    due_time: time | None = None
    clear_due: bool = Field(False, description="Remove the due date")
    project: str | None = None
    tags: list[str] | None = Field(None, max_length=20)
    remind_minutes: int | None = Field(None, ge=0, le=40_320)
    estimate_minutes: int | None = Field(None, ge=1, le=1440, description=ESTIMATE)
    do_date: date | None = Field(None, description=DO_DATE)
    rrule: str | None = Field(None, max_length=500, description=REPEAT + " Empty: stop repeating.")
    parent_id: str | None = Field(None, description="Make it a subtask of this task")
    clear_parent: bool = Field(False, description="Make a subtask an ordinary task again")
    checklist: list[ChecklistItem] | None = Field(
        None,
        max_length=MAX_CHECKLIST,
        description="The whole checklist, replacing the old one. Keep the ids of items that "
        "stay (from get_task); new items need no id. [] removes it.",
    )
    blocked_by: list[str] | None = Field(
        None,
        max_length=MAX_BLOCKERS,
        description="Ids of the tasks it waits on, replacing the old list. [] removes them.",
    )
    subtasks: SubtasksChoice | None = Field(None, description=SUBTASKS)
    source_url: str | None = Field(None, max_length=1000, description=src.SOURCE_URL)
    properties: dict[str, Any] | None = Field(
        None, max_length=30, description=linking.PROPERTIES_CHANGE
    )
    links_add: list[str] = Field(default_factory=list, max_length=50, description=linking.LINKS_ADD)
    links_remove: list[str] = Field(
        default_factory=list, max_length=50, description=linking.LINKS_REMOVE
    )
    create_value: bool = Field(False, description=linking.CREATE_VALUE)

    @field_validator("rrule")
    @classmethod
    def _rrule(cls, v: str | None) -> str | None:
        return "" if v is not None and not v.strip() else clean_rrule(v)


async def change_task(
    db: Any, task: Task, args: UpdateTaskInput, ctx: ToolContext, *, tool: str = "update_task"
) -> tuple[Task, str] | ToolResult:
    """Apply update_task's arguments to one task: the changed task and its line for the
    model, or the error result. `tool`: the tool to call again (named in a hint)."""
    changes = args.model_dump(
        exclude_unset=True,
        exclude={
            "id",
            "project",
            "clear_due",
            "tags",
            "parent_id",
            "clear_parent",
            "blocked_by",
            "source_url",
            "properties",
            "links_add",
            "links_remove",
            "create_value",
        },
    )
    changes = {k: v for k, v in changes.items() if v is not None}
    if changes.get("rrule") == "":
        changes["rrule"] = None
    if args.tags is not None:
        changes["tags"] = clean_tags(args.tags)
    if args.project is not None:
        changes["project_id"] = await project_id_for(db, args.project)
    if args.clear_due:
        changes["due_date"] = None
    if args.clear_parent:
        changes["parent_id"] = None
    elif args.parent_id:
        parent_id = parse_id(args.parent_id)
        if parent_id is None:
            return ToolResult(content=f"No task with id {args.parent_id}.", is_error=True)
        changes["parent_id"] = parent_id
    if args.blocked_by is not None:
        blocked_by = parse_ids(args.blocked_by)
        if isinstance(blocked_by, str):
            return ToolResult(content=f"No task with id {blocked_by}.", is_error=True)
        changes["blocked_by"] = blocked_by
    if args.properties is not None:
        changes["properties"] = args.properties
    source = src.source_in(None, None, args.source_url)
    if isinstance(source, str):
        return ToolResult(content=source, is_error=True)
    if hidden := await linking.hidden_document(db, ctx, args.links_add):
        return ToolResult(content=hidden, is_error=True)
    repeats = task.rrule is not None and task.status != "done"
    dropped: list[str] = []
    try:
        task = await service.update_task(
            db,
            task,
            changes,
            source_url=source.source_url,
            links_add=args.links_add,
            links_remove=args.links_remove,
            create_values=args.create_value,
            dropped=dropped,
        )
    except AppError as exc:
        hint = (
            f" Call {tool} again with subtasks='finish' or 'keep'."
            if exc.code == "open_subtasks"
            else ""
        )
        return ToolResult(content=exc.message + hint, is_error=True, data=task_problems(exc))
    line = task_line(
        task, await project_names(db), (await waits_on_counts(db, [task])).get(task.id, 0)
    )
    if repeats and task.status == "done":
        line += " It repeats, so the next one was added."
    line += linking.dropped_note(dropped)
    return task, line


def task_problems(exc: Exception) -> dict[str, Any] | None:
    """The property errors, for the UI (as set_document_properties gives them)."""
    if not isinstance(exc, AppError) or exc.code != "property_invalid":
        return None
    details = exc.details if isinstance(exc.details, dict) else {}
    return {"errors": details.get("errors", [])}
