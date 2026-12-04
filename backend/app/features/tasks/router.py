import uuid
from datetime import date
from typing import Literal

from fastapi import APIRouter, Query

from app.api.deps import Db
from app.features.provenance import service as provenance
from app.features.provenance.schemas import ActorOut
from app.features.tasks import service
from app.features.tasks.models import Task
from app.features.tasks.schemas import (
    ReorderIn,
    TaskIn,
    TaskOut,
    TaskPatch,
    TaskStatus,
)

router = APIRouter(tags=["tasks"])


_DERIVED = {"blocked_by", "created_by_actor", "updated_by_actor", "dropped_properties"}


def _out(
    t: Task, blocked_by: dict[uuid.UUID, list[uuid.UUID]], actors: dict[str, ActorOut]
) -> TaskOut:
    fields = {name: getattr(t, name) for name in TaskOut.model_fields if name not in _DERIVED}
    return TaskOut.model_validate(
        {
            **fields,
            "blocked_by": blocked_by.get(t.id, []),
            "created_by_actor": actors.get(t.created_by_ref or ""),
            "updated_by_actor": actors.get(t.updated_by_ref or ""),
        }
    )


async def _outs(db: Db, tasks: list[Task]) -> list[TaskOut]:
    blocked_by = await service.blocked_by_map(db, [t.id for t in tasks])
    actors = await provenance.describe(
        db, [ref for t in tasks for ref in (t.created_by_ref, t.updated_by_ref)]
    )
    return [_out(t, blocked_by, actors) for t in tasks]


async def _task(db: Db, t: Task) -> TaskOut:
    return (await _outs(db, [t]))[0]


@router.get("/tasks", response_model=list[TaskOut])
async def list_tasks(
    db: Db,
    status: TaskStatus | Literal["open", "all"] = "open",
    project_id: uuid.UUID | None = None,
    tag: str | None = Query(None, max_length=40),
    q: str | None = Query(None, max_length=200),
    due_from: date | None = None,
    due_to: date | None = None,
    parent_id: uuid.UUID | None = None,
    include_archived: bool = False,
) -> list[TaskOut]:
    tasks = await service.list_tasks(
        db,
        status=status,
        project_id=project_id,
        tag=tag,
        q=q,
        due_from=due_from,
        due_to=due_to,
        parent_id=parent_id,
        include_archived=include_archived,
    )
    return await _outs(db, tasks)


@router.get("/tasks/tags", response_model=list[str])
async def list_tags(db: Db) -> list[str]:
    return await service.all_tags(db)


@router.post("/tasks", response_model=TaskOut, status_code=201)
async def create_task(body: TaskIn, db: Db) -> TaskOut:
    return await _task(db, await service.create_task(db, body.model_dump()))


@router.post("/tasks/reorder", status_code=204)
async def reorder_tasks(body: ReorderIn, db: Db) -> None:
    await service.reorder(db, body.status, body.ordered_ids, body.subtasks)


@router.patch("/tasks/{task_id}", response_model=TaskOut)
async def update_task(task_id: uuid.UUID, body: TaskPatch, db: Db) -> TaskOut:
    task = await service.get_task(db, task_id)
    changes = body.model_dump(exclude_unset=True)
    dropped: list[str] = []
    out = await _task(db, await service.update_task(db, task, changes, dropped=dropped))
    return out.model_copy(update={"dropped_properties": dropped})


@router.post("/tasks/{task_id}/detach-source", response_model=TaskOut)
async def detach_source(task_id: uuid.UUID, db: Db) -> TaskOut:
    """Make a synced task an ordinary one: its source fields are cleared."""
    task = await service.get_task(db, task_id)
    return await _task(db, await service.detach_source(db, task))


@router.delete("/tasks/{task_id}", status_code=204)
async def delete_task(task_id: uuid.UUID, db: Db) -> None:
    await service.delete_task(db, await service.get_task(db, task_id))
