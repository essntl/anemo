"""Hand a task to Anemo (docs/specs/40-handoff.md)."""

import uuid
from datetime import datetime

from fastapi import APIRouter
from pydantic import BaseModel

from app.api.deps import Db
from app.features.handoff import service

router = APIRouter(prefix="/tasks", tags=["tasks"])


class HandoffOut(BaseModel):
    run_id: uuid.UUID
    status: str  # the run's: queued, running, waiting_approval, …, completed, failed, cancelled
    conversation_id: uuid.UUID | None
    waiting_for_you: bool  # an approval or a question waits
    outcome: str | None
    started_at: datetime
    ended_at: datetime | None


@router.post("/{task_id}/handoff", response_model=HandoffOut, status_code=201)
async def hand_over(task_id: uuid.UUID, db: Db) -> HandoffOut:
    """Hand the task to Anemo: a background run works on it (409 handoff_running while one
    does, 409 task_finished for a finished task)."""
    run = await service.hand_over(db, task_id)
    found = await service.state(db, task_id)
    assert found is not None and found["run_id"] == run.id
    return HandoffOut(**found)


@router.get("/{task_id}/handoff", response_model=HandoffOut | None)
async def get_handoff(task_id: uuid.UUID, db: Db) -> HandoffOut | None:
    """The task's latest handoff (null: never handed over)."""
    found = await service.state(db, task_id)
    return HandoffOut(**found) if found else None
