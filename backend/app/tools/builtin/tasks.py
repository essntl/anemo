"""Task tools: look at and manage the user's to-do list.

Looking is always allowed; changes need the "Manage tasks" permission
(tasks.write). Deleting counts as dangerous, so the default level asks first; a
deleted task goes to the trash (features/trash), where only the user can restore it.
Tasks can have a checklist, subtasks (one level deep) and tasks they wait on
("blocked by"), properties (client, tags, ...; features/properties: the same ones as
documents) and links to documents, events, other tasks and chats (features/links).
"""

from datetime import date, time
from typing import Any

from pydantic import BaseModel, Field, field_validator

from app.core.db import get_sessionmaker
from app.core.errors import AppError
from app.core.refs import ObjectRef
from app.features.links import service as links
from app.features.provenance import service as provenance
from app.features.provenance.sources import ExternalKeyTaken
from app.features.tasks import service
from app.features.tasks.models import Task
from app.features.tasks.schemas import (
    MAX_BLOCKERS,
    MAX_CHECKLIST,
    OPEN_STATUSES,
    TaskStatus,
    clean_rrule,
    clean_tags,
)
from app.policy.models import Action
from app.tools.base import Tool, ToolContext, ToolResult
from app.tools.builtin import linking
from app.tools.builtin import sources as src
from app.tools.builtin.tasks_bulk import UpdateTasks
from app.tools.builtin.tasks_common import (
    DO_DATE,
    NOTES,
    REPEAT,
    UpdateTaskInput,
    change_task,
    parse_id,
    parse_ids,
    project_id_for,
    project_names,
    task_line,
    task_problems,
    waits_on_counts,
)
from app.tools.builtin.workspace import path_action


class ListTasksInput(BaseModel):
    status: TaskStatus | None = Field(None, description="Default: all open tasks")
    project: str | None = Field(None, description="Project name")
    query: str | None = Field(None, max_length=200, description="Words in the title or notes")
    due_before: date | None = Field(None, description="Only tasks due on or before this day")
    parent_id: str | None = Field(None, description="Only the subtasks of this task")
    source: str | None = Field(None, max_length=40, description=src.LIST_SOURCE)
    external_key: str | None = Field(
        None,
        max_length=200,
        description=src.LIST_EXTERNAL_KEY + " (whatever its status, unless status is given)",
    )
    properties: dict[str, Any] | None = Field(
        None, max_length=30, description=linking.PROPERTY_FILTER
    )
    include_archived: bool = Field(False, description="Include archived tasks")


class ListTasks(Tool):
    name = "list_tasks"
    description = (
        "List the user's tasks with their ids, status, due dates and projects, and whether "
        "they are subtasks, have a checklist or wait on other tasks. get_task shows one in full."
    )
    capability = "tasks.read"
    Input = ListTasksInput

    async def run(self, args: ListTasksInput, ctx: ToolContext) -> ToolResult:
        async with get_sessionmaker()() as db:
            projects = await project_names(db)
            project_id = next(
                (
                    pid
                    for pid, name in projects.items()
                    if name.lower() == (args.project or "").lower()
                ),
                None,
            )
            if args.project and project_id is None:
                names = ", ".join(sorted(projects.values())) or "none"
                return ToolResult(content=f"No project '{args.project}'. Projects: {names}.")
            parent_id = parse_id(args.parent_id) if args.parent_id else None
            if args.parent_id and parent_id is None:
                return ToolResult(content=f"No task with id {args.parent_id}.", is_error=True)
            # A lookup by key finds the task whether it is open or not.
            key = args.external_key.strip() if args.external_key else None
            try:
                tasks = await service.list_tasks(
                    db,
                    status=args.status or ("all" if key else "open"),
                    project_id=project_id,
                    q=args.query,
                    due_to=args.due_before,
                    parent_id=parent_id,
                    source=args.source,
                    external_key=key,
                    property_filter=args.properties,
                    include_archived=args.include_archived,
                    limit=200,
                )
            except AppError as exc:
                return ToolResult(content=exc.message, is_error=True)
            waits = await waits_on_counts(db, tasks)
            trashed = await src.in_trash(db, "task", key) if key and not tasks else ""
        if not tasks:
            return ToolResult(content=f"No tasks match.{trashed}")
        tasks.sort(key=lambda t: (t.due_date is None, t.due_date or date.max, -t.priority))
        return ToolResult(
            content="\n".join(task_line(t, projects, waits.get(t.id, 0)) for t in tasks)
        )


class GetTaskInput(BaseModel):
    id: str = Field(description="The task's id (from list_tasks)")


class GetTask(Tool):
    name = "get_task"
    description = (
        "One task in full: its notes, checklist (with item ids), subtasks, the tasks it "
        "waits on (blocked by) and the tasks that wait on it, its properties, its links and "
        "what links to it, where a synced task came from and who created and last changed it."
    )
    capability = "tasks.read"
    Input = GetTaskInput

    async def run(self, args: GetTaskInput, ctx: ToolContext) -> ToolResult:
        task_id = parse_id(args.id)
        async with get_sessionmaker()() as db:
            task = await db.get(Task, task_id) if task_id else None
            if task is None:
                return ToolResult(content=f"No task with id {args.id}.", is_error=True)
            projects = await project_names(db)
            blockers = await service.blockers(db, task.id)
            waiting = await service.dependents(db, task.id)
            subtasks = await service.subtasks(db, task.id)
            parent = await db.get(Task, task.parent_id) if task.parent_id else None
            waits = sum(1 for b in blockers if b.status in OPEN_STATUSES)
            lines = [task_line(task, projects, waits)]
            if parent is not None:
                lines.append(f"Subtask of: {task_line(parent, projects)}")
            notes = task.description.strip() or "(none)"
            lines.append("Notes:\n" + await provenance.plugin_text(db, task.updated_by_ref, notes))
            if task.checklist:
                lines.append(
                    "Checklist:\n"
                    + "\n".join(
                        f"- [{'x' if i.get('done') else ' '}] {i.get('text')} (id {i.get('id')})"
                        for i in task.checklist
                    )
                )
            for title, group in (
                ("Subtasks", subtasks),
                ("Waits on (blocked by)", blockers),
                ("Blocks (waiting on this one)", waiting),
            ):
                if group:
                    lines.append(
                        f"{title}:\n" + "\n".join("- " + task_line(t, projects) for t in group)
                    )
            ref = ObjectRef("task", task.id)
            facts = [f"reference {ref.url}"]
            if props := linking.values_text(task.properties):
                facts.append(f"properties: {props}")
            lines.append("; ".join(facts) + ".")
            if linked := await linking.links_text(db, ref, ctx):
                lines.append(linked)
            if details := src.details(task):
                lines.append(details)
            if made := await provenance.summary(db, task.created_by_ref, task.updated_by_ref):
                lines.append(made)
        return ToolResult(content="\n\n".join(lines))


class CreateTaskInput(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    description: str = Field("", max_length=20_000, description=NOTES)
    due_date: date | None = None
    due_time: time | None = Field(None, description="Local time of day, e.g. 14:30")
    priority: int = Field(0, ge=0, le=3, description="0 none, 1 low, 2 medium, 3 high")
    project: str | None = Field(None, description="Project name (created if new)")
    tags: list[str] = Field(default_factory=list, max_length=20)
    remind_minutes: int | None = Field(
        None, ge=0, le=40_320, description="Remind this long before it is due"
    )
    estimate_minutes: int | None = Field(None, ge=1, le=1440)
    do_date: date | None = Field(None, description=DO_DATE)
    rrule: str | None = Field(None, max_length=500, description=REPEAT)
    parent_id: str | None = Field(
        None,
        description="Make it a subtask of this task (one level deep: not of a subtask). "
        "Without a project it gets the parent's project.",
    )
    checklist: list[str] = Field(
        default_factory=list, max_length=MAX_CHECKLIST, description="Checklist items (steps)"
    )
    blocked_by: list[str] = Field(
        default_factory=list,
        max_length=MAX_BLOCKERS,
        description="Ids of tasks this one waits on; while any is open it is blocked",
    )
    source: str | None = Field(None, max_length=40, description=src.SOURCE)
    external_key: str | None = Field(None, max_length=200, description=src.EXTERNAL_KEY)
    source_url: str | None = Field(None, max_length=1000, description=src.SOURCE_URL)
    properties: dict[str, Any] = Field(
        default_factory=dict, max_length=30, description=linking.PROPERTIES
    )
    links: list[str] = Field(default_factory=list, max_length=50, description=linking.LINKS)
    create_value: bool = Field(False, description=linking.CREATE_VALUE)

    @field_validator("rrule")
    @classmethod
    def _rrule(cls, v: str | None) -> str | None:
        return clean_rrule(v)


class CreateTask(Tool):
    name = "create_task"
    description = (
        "Add a task to the user's to-do list. Projects say whose work it is; properties "
        "(client, tags, ...) say what it is about."
    )
    capability = "tasks.write"
    Input = CreateTaskInput
    idempotent = False

    def actions(self, args: CreateTaskInput, ctx: ToolContext) -> list[Action]:
        action = Action(capability=self.capability, summary=f"Add task: {args.title[:150]}")
        action = linking.with_links(action, args.links)
        return [linking.create_value_note(action, args.create_value)]

    async def run(self, args: CreateTaskInput, ctx: ToolContext) -> ToolResult:
        source = src.source_in(args.source, args.external_key, args.source_url)
        if isinstance(source, str):
            return ToolResult(content=source, is_error=True)
        async with get_sessionmaker()() as db:
            try:
                fields = args.model_dump(
                    exclude={
                        "project",
                        "tags",
                        "parent_id",
                        "checklist",
                        "blocked_by",
                        "source",
                        "external_key",
                        "source_url",
                        "create_value",
                    }
                )
                fields["tags"] = clean_tags(args.tags)
                parent = None
                if args.parent_id:
                    parent_id = parse_id(args.parent_id)
                    parent = await db.get(Task, parent_id) if parent_id else None
                    if parent is None:
                        return ToolResult(
                            content=f"No task with id {args.parent_id}.", is_error=True
                        )
                    fields["parent_id"] = parent.id
                # Without a named project: the parent's, or the project of the chat this
                # run belongs to.
                fields["project_id"] = (
                    await project_id_for(db, args.project)
                    or (parent.project_id if parent else None)
                    or ctx.project_id
                )
                fields["checklist"] = [{"text": t} for t in args.checklist if t.strip()]
                blocked_by = parse_ids(args.blocked_by)
                if isinstance(blocked_by, str):
                    return ToolResult(content=f"No task with id {blocked_by}.", is_error=True)
                fields["blocked_by"] = blocked_by
                if hidden := await linking.hidden_document(db, ctx, args.links):
                    return ToolResult(content=hidden, is_error=True)
                task = await service.create_task(
                    db,
                    fields,
                    created_by="agent",
                    run_id=ctx.run_id,
                    source=source,
                    create_values=args.create_value,
                )
            except ExternalKeyTaken as exc:
                existing = None
                if exc.item is not None:
                    waits = (await waits_on_counts(db, [exc.item])).get(exc.item.id, 0)
                    existing = task_line(exc.item, await project_names(db), waits)
                text = src.taken(
                    exc, line=existing, update_tool="update_task", trash_place="Tasks > Trash"
                )
                return ToolResult(content=text, data={"existing": exc.details}, changed=False)
            except (AppError, ValueError) as exc:
                return ToolResult(
                    content=getattr(exc, "message", str(exc)),
                    is_error=True,
                    data=task_problems(exc),
                )
            line = task_line(
                task, await project_names(db), (await waits_on_counts(db, [task])).get(task.id, 0)
            )
            linked = (
                f" Linked to {len(args.links)} item{'s' if len(args.links) != 1 else ''}."
                if args.links
                else ""
            )
        return ToolResult(
            content=f"Added: {line} (reference /tasks?task={task.id}).{linked}",
            data={"task": {"id": str(task.id), "title": task.title}},
        )


class UpdateTask(Tool):
    name = "update_task"
    description = (
        "Change a task: complete it, rename it, move its due date, and so on. A synced "
        "task's source and external_key can't be changed. Several tasks at once: update_tasks."
    )
    capability = "tasks.write"
    Input = UpdateTaskInput
    idempotent = False

    def actions(self, args: UpdateTaskInput, ctx: ToolContext) -> list[Action]:
        what = "Complete a task" if args.status == "done" else "Change a task"
        action = Action(capability=self.capability, summary=what)
        action = linking.with_links(action, args.links_add, args.links_remove)
        return [linking.create_value_note(action, args.create_value)]

    async def run(self, args: UpdateTaskInput, ctx: ToolContext) -> ToolResult:
        task_id = parse_id(args.id)
        async with get_sessionmaker()() as db:
            task = await db.get(Task, task_id) if task_id else None
            if task is None:
                return ToolResult(content=f"No task with id {args.id}.", is_error=True)
            outcome = await change_task(db, task, args, ctx)
        if isinstance(outcome, ToolResult):
            return outcome
        task, line = outcome
        return ToolResult(
            content=f"Updated: {line}", data={"task": {"id": str(task.id), "title": task.title}}
        )


class DeleteTaskInput(BaseModel):
    id: str


class DeleteTask(Tool):
    name = "delete_task"
    description = (
        "Move a task to the trash. Reversible, but only by the user (Tasks > Trash); you "
        "cannot restore it. To finish a task use update_task with status 'done' instead. "
        "Its subtasks stay, as ordinary tasks, and become its subtasks again on restore."
    )
    capability = "tasks.write"
    Input = DeleteTaskInput
    idempotent = False

    def actions(self, args: DeleteTaskInput, ctx: ToolContext) -> list[Action]:
        return [Action(capability=self.capability, risk="dangerous", summary="Delete a task")]

    async def run(self, args: DeleteTaskInput, ctx: ToolContext) -> ToolResult:
        task_id = parse_id(args.id)
        async with get_sessionmaker()() as db:
            task = await db.get(Task, task_id) if task_id else None
            if task is None:
                return ToolResult(content=f"No task with id {args.id}.", is_error=True)
            title = task.title
            await service.delete_task(db, task, deleted_by="agent")
        return ToolResult(
            content=f"Moved the task “{title}” to the trash. The user can restore it from "
            "Tasks > Trash."
        )


class TaskFilesInput(BaseModel):
    task_id: str = Field(description="The task's id (from list_tasks)")


class ListTaskFiles(Tool):
    name = "list_task_files"
    description = "The files attached to a task (workspace paths)."
    capability = "tasks.read"
    Input = TaskFilesInput

    async def run(self, args: TaskFilesInput, ctx: ToolContext) -> ToolResult:
        task_id = parse_id(args.task_id)
        async with get_sessionmaker()() as db:
            task = await db.get(Task, task_id) if task_id else None
            if task is None:
                return ToolResult(content=f"No task with id {args.task_id}.", is_error=True)
            attached = await links.list_files(db, task.id)
        if not attached:
            return ToolResult(content=f"“{task.title}” has no attachments.")
        return ToolResult(
            content="\n".join(
                f"{f.path}{'' if f.exists else ' (missing: moved to the trash?)'}" for f in attached
            )
        )


class AttachFileInput(BaseModel):
    task_id: str = Field(description="The task's id (from list_tasks)")
    path: str = Field(description="A workspace file, e.g. projects/thesis/draft.pdf")


class AttachFileToTask(Tool):
    name = "attach_file_to_task"
    description = (
        "Attach a workspace file to a task. The file stays where it is; the task links to it "
        "(and keeps doing so when the file is moved or renamed)."
    )
    capability = "tasks.write"
    extra_capabilities = ("fs.read",)
    Input = AttachFileInput
    idempotent = True

    def actions(self, args: AttachFileInput, ctx: ToolContext) -> list[Action]:
        return [
            Action(capability=self.capability, summary="Attach a file to a task"),
            path_action(ctx, "fs.read", args.path, "Attach", "read"),
        ]

    async def run(self, args: AttachFileInput, ctx: ToolContext) -> ToolResult:
        task_id = parse_id(args.task_id)
        async with get_sessionmaker()() as db:
            task = await db.get(Task, task_id) if task_id else None
            if task is None:
                return ToolResult(content=f"No task with id {args.task_id}.", is_error=True)
            try:
                await links.attach(db, task, args.path)
            except AppError as exc:
                return ToolResult(content=exc.message, is_error=True)
        return ToolResult(content=f"Attached {args.path} to “{task.title}”.")


TASK_TOOLS: list[Tool] = [
    ListTasks(),
    GetTask(),
    CreateTask(),
    UpdateTask(),
    DeleteTask(),
    UpdateTasks(),
    ListTaskFiles(),
    AttachFileToTask(),
]
