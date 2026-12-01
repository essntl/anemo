"""Tasks and projects. Used by the API (the user) and by the agent tools."""

import uuid
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from dateutil.rrule import rrulestr
from sqlalchemy import Text, case, cast, delete, func, literal_column, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.actor import current_actor
from app.core.errors import AppError, Conflict, NotFound
from app.core.ids import uuid7
from app.events import bus
from app.features.activity import service as activity
from app.features.calendar.models import CalendarEvent
from app.features.focus.models import FocusSession
from app.features.links import index as links_index
from app.features.links import targets
from app.features.links.models import TaskFile
from app.features.notifications import service as notifications
from app.features.properties import items as item_properties
from app.features.properties import service as properties
from app.features.properties.filters import property_conditions
from app.features.provenance import sources
from app.features.provenance.schemas import SourceIn
from app.features.settings.service import user_timezone
from app.features.tasks.models import Project, Task, TaskDependency
from app.features.tasks.schemas import OPEN_STATUSES, ChecklistItem, clean_checklist
from app.features.trash import service as trash
from app.features.trash.models import TrashedItem
from app.jobs import queue


async def notify() -> None:
    """Tell open tabs to refresh their task lists."""
    await bus.publish_global("tasks.changed", {})


async def get_task(db: AsyncSession, task_id: uuid.UUID) -> Task:
    task = await db.get(Task, task_id)
    if task is None:
        raise NotFound("Task not found")
    return task


async def get_project(db: AsyncSession, project_id: uuid.UUID) -> Project:
    project = await db.get(Project, project_id)
    if project is None:
        raise NotFound("Project not found")
    return project


async def list_tasks(
    db: AsyncSession,
    *,
    status: str = "open",
    project_id: uuid.UUID | None = None,
    tag: str | None = None,
    q: str | None = None,
    due_from: date | None = None,
    due_to: date | None = None,
    parent_id: uuid.UUID | None = None,
    source: str | None = None,
    external_key: str | None = None,
    property_filter: dict[str, Any] | None = None,
    limit: int = 2000,
) -> list[Task]:
    """`property_filter`: the shape of properties/filters.py (labels are turned into
    slugs; an unknown key or value is AppError code property_invalid)."""
    stmt = select(Task)
    if property_filter:
        checked = await properties.check_filter(db, property_filter)
        stmt = stmt.where(*property_conditions(Task.properties, checked))
    if source:
        stmt = stmt.where(Task.source == source.strip().lower())
    if external_key:
        stmt = stmt.where(Task.external_key == external_key.strip())
    if parent_id:
        stmt = stmt.where(Task.parent_id == parent_id)
    if status == "open":
        stmt = stmt.where(Task.status.in_(OPEN_STATUSES))
    elif status != "all":
        stmt = stmt.where(Task.status == status)
    if project_id:
        stmt = stmt.where(Task.project_id == project_id)
    if tag:
        stmt = stmt.where(Task.tags.contains([tag.lower()]))
    if q:
        like = f"%{q}%"
        stmt = stmt.where(
            Task.title.ilike(like) | Task.description.ilike(like) | checklist_text().ilike(like)
        )
    if due_from:
        stmt = stmt.where(Task.due_date >= due_from)
    if due_to:
        stmt = stmt.where(Task.due_date <= due_to)
    # Open tasks first, so the limit can only ever drop old finished ones (audit B4: a long
    # list used to lose open tasks past the 500th row without a sign).
    finished = case((Task.status.in_(("done", "cancelled")), 1), else_=0)
    stmt = stmt.order_by(finished, Task.sort_order, Task.created_at).limit(limit)
    return list(await db.scalars(stmt))


def checklist_text() -> Any:
    """The texts of a task's checklist items, as one searchable string (SQL)."""
    texts = func.jsonb_path_query_array(Task.checklist, literal_column("'$[*].text'::jsonpath"))
    return cast(texts, Text)


def is_open(status: str) -> bool:
    return status in OPEN_STATUSES


async def blocked_by_map(
    db: AsyncSession, task_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[uuid.UUID]]:
    """For each of these tasks, the tasks it waits on (in the order they were added)."""
    found: dict[uuid.UUID, list[uuid.UUID]] = {}
    if not task_ids:
        return found
    rows = await db.execute(
        select(TaskDependency.task_id, TaskDependency.blocker_id)
        .where(TaskDependency.task_id.in_(task_ids))
        .order_by(TaskDependency.created_at, TaskDependency.blocker_id)
    )
    for task_id, blocker_id in rows:
        found.setdefault(task_id, []).append(blocker_id)
    return found


async def blockers(db: AsyncSession, task_id: uuid.UUID) -> list[Task]:
    """The tasks this one waits on."""
    stmt = (
        select(Task)
        .join(TaskDependency, TaskDependency.blocker_id == Task.id)
        .where(TaskDependency.task_id == task_id)
        .order_by(TaskDependency.created_at)
    )
    return list(await db.scalars(stmt))


async def dependents(db: AsyncSession, task_id: uuid.UUID) -> list[Task]:
    """The tasks that wait on this one."""
    stmt = (
        select(Task)
        .join(TaskDependency, TaskDependency.task_id == Task.id)
        .where(TaskDependency.blocker_id == task_id)
        .order_by(TaskDependency.created_at)
    )
    return list(await db.scalars(stmt))


async def subtasks(db: AsyncSession, parent_id: uuid.UUID) -> list[Task]:
    stmt = select(Task).where(Task.parent_id == parent_id).order_by(Task.created_at)
    return list(await db.scalars(stmt))


async def _open_blocker_count(db: AsyncSession, task_id: uuid.UUID) -> int:
    count = await db.scalar(
        select(func.count())
        .select_from(TaskDependency)
        .join(Task, Task.id == TaskDependency.blocker_id)
        .where(TaskDependency.task_id == task_id, Task.status.in_(OPEN_STATUSES))
    )
    return int(count or 0)


async def _next_order(db: AsyncSession, status: str) -> int:
    highest = await db.scalar(select(func.max(Task.sort_order)).where(Task.status == status))
    return int(highest or 0) + 1


def _check(task: Task) -> None:
    if task.due_time is not None and task.due_date is None:
        raise AppError("A due time needs a due date", code="invalid_due")
    if task.rrule is not None and task.due_date is None:
        raise AppError("A repeating task needs a due date", code="invalid_repeat")
    if task.remind_minutes is not None and task.due_date is None:
        raise AppError("A reminder needs a due date", code="invalid_reminder")


async def create_task(
    db: AsyncSession,
    fields: dict[str, Any],
    *,
    created_by: str = "user",
    run_id: uuid.UUID | None = None,
    source: SourceIn | None = None,
    create_values: bool = False,
) -> Task:
    """`source`: where a synced task comes from. A key that is taken (by a task, or one
    in the trash) creates nothing: ExternalKeyTaken.

    `properties` are validated (AppError code property_invalid; `create_values` allows
    new values of a closed list); a `tags` property joins the `tags`. `links`:
    references of items to link it to (each must exist)."""
    fields = dict(fields)
    blocked_by = fields.pop("blocked_by", None) or []
    fields.pop("subtasks", None)
    values = fields.pop("properties", None) or {}
    links = [targets.as_ref(r) for r in fields.pop("links", None) or []]
    fields["checklist"] = _checklist(fields.get("checklist"))
    if fields.get("project_id"):
        await get_project(db, fields["project_id"])
    key = source.external_key if source else None
    await sources.check_key(db, "task", Task, key)
    task = Task(**fields, created_by=created_by, run_id=run_id)
    sources.record_created(task, source)
    await item_properties.store_tags(db, task, list(task.tags or []))
    await item_properties.set_properties(db, task, "task", values, create_values=create_values)
    await _check_parent(db, task, task.parent_id, new=True)
    task.sort_order = await _next_order(db, task.status)
    if task.status == "done":
        task.completed_at = datetime.now(UTC)
    _check(task)
    db.add(task)
    try:
        await db.flush()
    except IntegrityError:
        # Another request made a task with this key at the same moment.
        await db.rollback()
        await sources.check_key(db, "task", Task, key)
        raise
    if blocked_by:
        await _set_blockers(db, task, blocked_by)
    if links:
        await targets.check_linkable(db, links)
        await links_index.add_explicit(db, "task", task.id, links)
    await links_index.refresh_inline(db, "task", task.id, task.description)
    await activity.created(db, "task", task.id, task.title)
    await _wake_for_reminder(db, task)
    await db.commit()
    await db.refresh(task)
    await notify()
    return task


async def update_task(
    db: AsyncSession,
    task: Task,
    changes: dict[str, Any],
    *,
    source_url: str | None = None,
    links_add: list[str] | None = None,
    links_remove: list[str] | None = None,
    create_values: bool = False,
    dropped: list[str] | None = None,
) -> Task:
    """`changes` holds only the fields to change (None clears a field).

    `blocked_by` replaces what the task waits on; `subtasks` ("finish" or "keep") says
    what happens to open subtasks when the task is finished (without it that is refused).
    `source_url`: a new link to the original of a synced task (its key can't change).
    `properties`: values to set (None removes one), validated as on create.
    `links_add` / `links_remove`: references of items to link it to, or no longer.
    Moving it to another project drops the values not allowed there; their keys are
    added to `dropped`.
    """
    changes = dict(changes)
    logged = await task_snapshot(db, task, "blocked_by" in changes)  # for the activity log
    choice = changes.pop("subtasks", None)
    blocked_by = changes.pop("blocked_by", None)
    values = changes.pop("properties", None)
    if "checklist" in changes:
        changes["checklist"] = _checklist(changes["checklist"])
    changed = any(getattr(task, key) != value for key, value in changes.items())
    before = task.project_id, list(task.tags or []), dict(task.properties or {})
    if "tags" in changes:
        await item_properties.store_tags(db, task, list(changes.pop("tags") or []))
    moved = "project_id" in changes and changes["project_id"] != task.project_id
    if values is not None or moved:
        if changes.get("project_id"):
            await get_project(db, changes["project_id"])
        task.project_id = changes.get("project_id", task.project_id)
        try:
            changed = (
                await item_properties.set_properties(
                    db,
                    task,
                    "task",
                    values or {},
                    create_values=create_values,
                    merge=True,
                    project_changed=moved,
                    dropped=dropped,
                )
                or changed
            )
        except AppError:
            task.project_id, task.tags, task.properties = before
            raise
    if links_add or links_remove:
        changed = (
            await links_index.change_explicit(
                db, "task", task.id, links_add or [], links_remove or []
            )
            or changed
        )
    if blocked_by is not None:
        current = (await blocked_by_map(db, [task.id])).get(task.id, [])
        changed = changed or set(blocked_by) != set(current)  # the order is not a change
    changed = sources.set_source_url(task, source_url) or changed
    if changed:
        sources.record_changed(task, synced=source_url is not None)
    if changes.get("project_id"):
        await get_project(db, changes["project_id"])
    if "parent_id" in changes:
        await _check_parent(db, task, changes["parent_id"])
    finishing = changes.get("status") == "done" and task.status != "done"
    open_subtasks = await _open_subtasks(db, task.id, choice) if finishing else []

    old_status = task.status
    for key, value in changes.items():
        setattr(task, key, value)
    if task.status != old_status:
        task.completed_at = datetime.now(UTC) if task.status == "done" else None
        task.sort_order = await _next_order(db, task.status)
    if task.due_date is None:
        task.due_time = None
        task.remind_minutes = None
    _check(task)
    if task.status == "done" and old_status != "done":
        await _repeat(db, task)
    ready = await _status_changed(db, task, old_status)
    if choice == "finish":
        for sub in open_subtasks:
            ready += await _finish(db, sub)
    if blocked_by is not None:
        await _set_blockers(db, task, blocked_by)
    if "description" in changes:
        await links_index.refresh_inline(db, "task", task.id, task.description)
    await _log_change(db, task, logged)
    await _wake_for_reminder(db, task)
    await db.commit()
    await db.refresh(task)
    await _tell_ready(db, ready)
    await notify()
    return task


async def _wake_for_reminder(db: AsyncSession, task: Task) -> None:
    """A reminder was set or its due time moved: the scheduler looks at it on commit, so
    one due before its next tick goes on time. Doesn't commit."""
    if task.remind_minutes is not None and is_open(task.status):
        await queue.wake_scheduler(db)


async def task_snapshot(db: AsyncSession, task: Task, blockers: bool = False) -> dict[str, Any]:
    """The task's fields as the activity log keeps them (with what it waits on, when
    that may change)."""
    found = activity.snapshot(task, activity.TASK_FIELDS)
    if blockers:
        waits_on = (await blocked_by_map(db, [task.id])).get(task.id, [])
        found["blocked_by"] = [str(b) for b in waits_on]
    return found


async def _log_change(db: AsyncSession, task: Task, before: dict[str, Any]) -> None:
    """An activity entry for what changed since `before` (task_snapshot). No commit."""
    after = await task_snapshot(db, task, "blocked_by" in before)
    activity.without_moved_rule(before, after)
    action = "completed" if activity.task_completed(before, after) else "changed"
    await activity.changed(db, "task", task.id, task.title, before, after, action=action)


def _checklist(items: Any) -> list[dict[str, object]]:
    return clean_checklist([ChecklistItem.model_validate(i) for i in items or []])


async def _check_parent(
    db: AsyncSession, task: Task, parent_id: uuid.UUID | None, *, new: bool = False
) -> None:
    """Subtasks are one level deep: a parent is never a subtask, a subtask has none."""
    if parent_id is None:
        return
    if not new and parent_id == task.id:
        raise AppError("A task can't be a subtask of itself", code="invalid_parent")
    parent = await db.get(Task, parent_id)
    if parent is None:
        raise AppError("That parent task doesn't exist", code="invalid_parent")
    if parent.parent_id is not None:
        raise AppError("A subtask can't have subtasks of its own", code="invalid_parent")
    if not new and await db.scalar(select(Task.id).where(Task.parent_id == task.id).limit(1)):
        raise AppError("A task with subtasks can't become a subtask", code="invalid_parent")


async def _open_subtasks(db: AsyncSession, task_id: uuid.UUID, choice: str | None) -> list[Task]:
    """The open subtasks of a task that is being finished; refused without a choice."""
    found = [t for t in await subtasks(db, task_id) if is_open(t.status)]
    if found and choice is None:
        _refuse_open(len(found))
    return found


def _refuse_open(n: int) -> None:
    raise Conflict(
        f"This task has {n} open subtask{'s' if n != 1 else ''}: finish them too, "
        "or keep them open?",
        code="open_subtasks",
        details={"open_subtasks": n},
    )


async def _set_status(db: AsyncSession, task: Task, status: str) -> None:
    task.status = status
    task.completed_at = datetime.now(UTC) if status == "done" else None
    task.sort_order = await _next_order(db, status)


async def _finish(db: AsyncSession, task: Task) -> list[Task]:
    """Finish a task (a subtask, along with its parent). Returns tasks now ready."""
    old_status = task.status
    logged = await task_snapshot(db, task)
    sources.record_changed(task)
    await _set_status(db, task, "done")
    await _repeat(db, task)
    await _log_change(db, task, logged)
    return await _status_changed(db, task, old_status)


async def _status_changed(db: AsyncSession, task: Task, old_status: str) -> list[Task]:
    """What waits on `task` follows it: when the last open task a *blocked* task waits on
    is finished, that one moves to "to do" (returned, to be told about); when a finished
    one is opened again, what was "to do" and waits on it is blocked again."""
    was_open, now_open = is_open(old_status), is_open(task.status)
    if was_open == now_open:
        return []
    ready: list[Task] = []
    await db.flush()
    for waiting in await dependents(db, task.id):
        if not now_open and waiting.status == "blocked":
            if await _open_blocker_count(db, waiting.id) == 0:
                await _set_status(db, waiting, "todo")
                ready.append(waiting)
        elif now_open and waiting.status == "todo":
            await _set_status(db, waiting, "blocked")
    return ready


async def _tell_ready(db: AsyncSession, ready: list[Task]) -> None:
    """A notification for each task that no longer waits on anything."""
    for task in ready:
        await notifications.create(
            db,
            title=f"Ready to start: {task.title}"[:200],
            body="Everything it was waiting on is done.",
            kind="reminder",
            link=f"/tasks?task={task.id}",
        )


async def _downstream(db: AsyncSession, task_id: uuid.UUID) -> set[uuid.UUID]:
    """Every task that waits on this one, directly or through others."""
    found: set[uuid.UUID] = set()
    frontier = {task_id}
    while frontier:
        rows = await db.scalars(
            select(TaskDependency.task_id).where(TaskDependency.blocker_id.in_(frontier))
        )
        frontier = set(rows) - found - {task_id}
        found |= frontier
    return found


async def _set_blockers(db: AsyncSession, task: Task, blocker_ids: list[uuid.UUID]) -> None:
    """Replace what `task` waits on. Loops are refused. Getting an open blocker moves a
    "to do" task to "blocked"; losing the last open one moves a blocked task back."""
    wanted = list(dict.fromkeys(blocker_ids))
    if task.id in wanted:
        raise AppError("A task can't wait on itself", code="dependency_cycle")
    found = {t.id: t for t in await db.scalars(select(Task).where(Task.id.in_(wanted)))}
    if len(found) != len(wanted):
        raise AppError("One of those tasks doesn't exist", code="invalid_blocker")
    old = set((await blocked_by_map(db, [task.id])).get(task.id, []))
    added = [b for b in wanted if b not in old]
    if added:
        downstream = await _downstream(db, task.id)
        for blocker_id in added:
            if blocker_id in downstream:
                raise AppError(
                    f"“{found[blocker_id].title}” already waits on this task, so this task "
                    "can't wait on it",
                    code="dependency_cycle",
                )
    removed = old - set(wanted)
    if removed:
        await db.execute(
            delete(TaskDependency).where(
                TaskDependency.task_id == task.id, TaskDependency.blocker_id.in_(removed)
            )
        )
    now = datetime.now(UTC)
    for n, blocker_id in enumerate(added):
        # Distinct times keep the order they were given in.
        db.add(
            TaskDependency(
                task_id=task.id, blocker_id=blocker_id, created_at=now + timedelta(microseconds=n)
            )
        )
    await db.flush()
    if not added and not removed:
        return
    open_count = await _open_blocker_count(db, task.id)
    if open_count and task.status == "todo" and any(is_open(found[b].status) for b in added):
        await _set_status(db, task, "blocked")
    elif not open_count and task.status == "blocked" and removed:
        await _set_status(db, task, "todo")


def next_due(rule: str, due: date, today: date) -> date | None:
    """The day the next one is due: the rule's next day after `due`, but not in the
    past (finishing a task that is three weeks late makes one, not three)."""
    parsed = rrulestr(rule, dtstart=datetime.combine(due, time.min))  # noqa: DTZ001 - local days
    after = parsed.after(datetime.combine(due, time.min))  # type: ignore[union-attr]  # noqa: DTZ001
    if after is not None and after.date() < today:
        after = parsed.after(datetime.combine(today, time.min), inc=True)  # type: ignore[union-attr]  # noqa: DTZ001
    return after.date() if after is not None else None


async def _repeat(db: AsyncSession, done: Task) -> None:
    """A repeating task was just finished: add the next one and give it the rule."""
    if done.rrule is None or done.due_date is None:
        return
    today = datetime.now(ZoneInfo(await user_timezone(db))).date()
    due = next_due(done.rrule, done.due_date, today)
    if due is not None:
        following = Task(
            id=uuid7(),
            title=done.title,
            description=done.description,
            priority=done.priority,
            due_date=due,
            due_time=done.due_time,
            remind_minutes=done.remind_minutes,
            estimate_minutes=done.estimate_minutes,
            rrule=done.rrule,
            tags=list(done.tags),
            properties=dict(done.properties or {}),
            project_id=done.project_id,
            parent_id=done.parent_id,
            # The same steps, all to do again.
            checklist=[{**item, "done": False} for item in done.checklist],
            status="todo",
            sort_order=await _next_order(db, "todo"),
            created_by=done.created_by,
            # The same series, made now: a synced task's key stays with the one done.
            created_by_ref=done.created_by_ref,
            updated_by_ref=current_actor().ref,
        )
        db.add(following)
        await db.flush()
        # It links to what the finished one links to.
        await links_index.copy_explicit(db, "task", done.id, following.id)
        await links_index.refresh_inline(db, "task", following.id, following.description)
    # It no longer repeats, so finishing it again after reopening makes no second copy.
    done.rrule = None


async def delete_task(db: AsyncSession, task: Task, *, deleted_by: str = "user") -> TrashedItem:
    """Move a task to the trash (restore_task puts it back). Its subtasks stay, as
    ordinary tasks; what waited on it no longer does (and a blocked task with nothing
    left to wait on moves back to "to do")."""
    waiting = await dependents(db, task.id)
    payload = await _snapshot(db, task)
    # Its own links go with it (and come back on restore); links to it stay.
    payload["links"] = await links_index.drop_outgoing(db, "task", task.id)
    item = trash.put(
        db,
        "task",
        task.id,
        task.title,
        payload,
        deleted_by,
        external_key=task.external_key,
    )
    await db.delete(task)
    await db.flush()
    await activity.deleted(db, "task", task.id, task.title, item.id)
    for other in waiting:
        if other.status == "blocked" and await _open_blocker_count(db, other.id) == 0:
            await _set_status(db, other, "todo")
    await db.commit()
    await notify()
    return item


async def _snapshot(db: AsyncSession, task: Task) -> dict[str, Any]:
    """The task and everything the database drops or unlinks when it is deleted."""

    async def ids(stmt: Any) -> list[str]:
        return [str(i) for i in await db.scalars(stmt)]

    files = await db.scalars(select(TaskFile).where(TaskFile.task_id == task.id))
    return {
        "task": trash.row_to_json(task),
        "subtasks": await ids(select(Task.id).where(Task.parent_id == task.id)),
        "blocked_by": await ids(
            select(TaskDependency.blocker_id)
            .where(TaskDependency.task_id == task.id)
            .order_by(TaskDependency.created_at)
        ),
        "blocks": await ids(
            select(TaskDependency.task_id).where(TaskDependency.blocker_id == task.id)
        ),
        "files": [{"path": f.path, "added_at": f.added_at.isoformat()} for f in files],
        "events": await ids(select(CalendarEvent.id).where(CalendarEvent.task_id == task.id)),
        "focus_sessions": await ids(select(FocusSession.id).where(FocusSession.task_id == task.id)),
    }


def _uuids(values: Any) -> list[uuid.UUID]:
    return [uuid.UUID(str(v)) for v in values or []]


async def restore_task(db: AsyncSession, item: TrashedItem) -> Task:
    """Put a deleted task back, under its old id, with what can still be linked to it:

    - its subtasks, when they still exist and are still ordinary tasks without subtasks of
      their own (a subtask that is in the trash itself is linked when it is restored);
    - its parent, when that still exists and is not a subtask now (a parent in the trash
      takes it back when that one is restored);
    - what it waited on and what waited on it, unless that would now make a loop. Statuses
      are left as they are: a task that moved from "blocked" to "to do" when this one was
      deleted is not moved back;
    - its attached files, calendar events and focus sessions that have no task now.
    """
    data = item.payload
    values = trash.row_values(Task, data.get("task") or {})
    task_id: uuid.UUID = values["id"]
    if await db.get(Task, task_id) is not None:
        raise Conflict("That task exists already", code="already_restored")
    if values.get("project_id") and await db.get(Project, values["project_id"]) is None:
        values["project_id"] = None
    parent_id = values.get("parent_id")
    if parent_id is not None:
        parent = await db.get(Task, parent_id)
        if parent is None:
            await _remember_subtask(db, parent_id, task_id)
        if parent is None or parent.parent_id is not None:
            values["parent_id"] = None
    task = Task(**values)
    task.updated_by_ref = current_actor().ref  # putting it back is a change
    task.sort_order = await _next_order(db, task.status)
    # Its tags property follows its tags (a copy from before properties has none).
    await item_properties.store_tags(db, task, list(task.tags or []))
    db.add(task)
    await db.flush()
    await links_index.restore_explicit(db, "task", task.id, data.get("links"))
    await links_index.refresh_inline(db, "task", task.id, task.description)

    children = _uuids(data.get("subtasks"))
    if children and task.parent_id is None:
        parents = select(Task.parent_id).where(Task.parent_id.is_not(None))
        await db.execute(
            update(Task)
            .where(Task.id.in_(children), Task.parent_id.is_(None), Task.id.not_in(parents))
            .values(parent_id=task.id)
        )
    for child_id in children:
        await _remember_parent(db, child_id, task.id)

    now = datetime.now(UTC)
    pairs = [(task.id, b) for b in _uuids(data.get("blocked_by"))]
    pairs += [(t, task.id) for t in _uuids(data.get("blocks"))]
    for n, (waiting_id, blocker_id) in enumerate(pairs):
        other = blocker_id if waiting_id == task.id else waiting_id
        if await db.get(Task, other) is None:
            continue
        if blocker_id == waiting_id or blocker_id in await _downstream(db, waiting_id):
            continue
        db.add(
            TaskDependency(
                task_id=waiting_id,
                blocker_id=blocker_id,
                created_at=now + timedelta(microseconds=n),
            )
        )
        await db.flush()

    for f in data.get("files") or []:
        await db.execute(
            insert(TaskFile)
            .values(task_id=task.id, path=f["path"], added_at=datetime.fromisoformat(f["added_at"]))
            .on_conflict_do_nothing(index_elements=["task_id", "path"])
        )
    for model, key in ((CalendarEvent, "events"), (FocusSession, "focus_sessions")):
        wanted = _uuids(data.get(key))
        if wanted:
            await db.execute(
                update(model)
                .where(model.id.in_(wanted), model.task_id.is_(None))
                .values(task_id=task.id)
            )
    await activity.restored(db, "task", task.id, task.title)
    await db.delete(item)
    await db.commit()
    await db.refresh(task)
    await notify()
    return task


async def _trashed_task(db: AsyncSession, task_id: uuid.UUID) -> TrashedItem | None:
    return await db.scalar(
        select(TrashedItem)
        .where(TrashedItem.kind == "task", TrashedItem.item_id == task_id)
        .order_by(TrashedItem.deleted_at.desc())
        .limit(1)
    )


async def _remember_subtask(db: AsyncSession, parent_id: uuid.UUID, child_id: uuid.UUID) -> None:
    """The parent is in the trash: note the subtask there, so restoring the parent takes
    it back. No commit (part of a restore)."""
    parent = await _trashed_task(db, parent_id)
    if parent is not None and str(child_id) not in (parent.payload.get("subtasks") or []):
        subtasks = [*(parent.payload.get("subtasks") or []), str(child_id)]
        parent.payload = {**parent.payload, "subtasks": subtasks}


async def _remember_parent(db: AsyncSession, child_id: uuid.UUID, parent_id: uuid.UUID) -> None:
    """The subtask is in the trash: restoring it later puts it under its parent again.
    No commit (part of a restore)."""
    child = await _trashed_task(db, child_id)
    if child is not None:
        row = {**(child.payload.get("task") or {}), "parent_id": str(parent_id)}
        child.payload = {**child.payload, "task": row}


async def reorder(
    db: AsyncSession, status: str, ordered_ids: list[uuid.UUID], choice: str | None = None
) -> None:
    tasks = {t.id: t for t in await db.scalars(select(Task).where(Task.id.in_(ordered_ids)))}
    open_subtasks: list[Task] = []
    if status == "done":
        # Subtasks dropped into "done" along with their parent need no question.
        for parent in tasks.values():
            if parent.status != "done":
                open_subtasks += [
                    t for t in await _open_subtasks(db, parent.id, "keep") if t.id not in tasks
                ]
        if open_subtasks and choice is None:
            _refuse_open(len(open_subtasks))
    now = datetime.now(UTC)
    ready: list[Task] = []
    for position, task_id in enumerate(ordered_ids, start=1):
        found = tasks.get(task_id)
        if found is None:
            continue
        task = found
        if task.status != status:
            old_status = task.status
            logged = await task_snapshot(db, task)
            sources.record_changed(task)
            task.status = status
            task.completed_at = now if status == "done" else None
            if status == "done":
                await _repeat(db, task)
            await _log_change(db, task, logged)
            ready += await _status_changed(db, task, old_status)
        task.sort_order = position
    if choice == "finish":
        for sub in open_subtasks:
            ready += await _finish(db, sub)
    await db.commit()
    await _tell_ready(db, ready)
    await notify()


async def detach_source(db: AsyncSession, task: Task) -> Task:
    """Make a synced task an ordinary one (see provenance.sources.detach)."""
    sources.detach(task)
    await db.commit()
    await db.refresh(task)
    await notify()
    return task


async def all_tags(db: AsyncSession) -> list[str]:
    rows = await db.scalars(select(Task.tags).where(func.jsonb_array_length(Task.tags) > 0))
    return sorted({tag for tags in rows for tag in tags})
