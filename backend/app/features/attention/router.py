"""Needs you, worked out by rules (docs/specs/38-needs-you.md)."""

from datetime import datetime

from fastapi import APIRouter, Response
from pydantic import BaseModel, Field

from app.api.deps import Db
from app.features.attention import service
from app.features.attention.signals import Signal

router = APIRouter(prefix="/attention", tags=["attention"])


class KeyIn(BaseModel):
    key: str = Field(min_length=1, max_length=200)


class SnoozeIn(KeyIn):
    until: datetime


@router.get("", response_model=list[Signal])
async def get_feed(db: Db) -> list[Signal]:
    """What needs you now, most pressing first (urgent, today, fyi), snoozed ones left out."""
    return await service.feed(db)


@router.post("/snooze", status_code=204)
async def snooze(body: SnoozeIn, db: Db) -> Response:
    """Hide a signal until a time (at most 30 days ahead)."""
    await service.snooze(db, body.key, body.until)
    return Response(status_code=204)


@router.post("/done", status_code=204)
async def done(body: KeyIn, db: Db) -> Response:
    """Finish the task of a task signal (404 when the signal has no task to finish)."""
    await service.done(db, body.key)
    return Response(status_code=204)
