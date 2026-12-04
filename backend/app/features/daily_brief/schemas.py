"""Pydantic schemas for the Daily Brief API."""

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel

BriefStatus = Literal["running", "completed", "failed"]


class DailyBriefToolCallOut(BaseModel):
    tool: str
    ok: bool


class DailyBriefOut(BaseModel):
    id: uuid.UUID
    status: BriefStatus
    content: str
    urgent: bool
    model_label: str | None
    error: str | None
    tool_calls: list[DailyBriefToolCallOut]
    created_at: datetime
    finished_at: datetime | None


class DailyBriefStateOut(BaseModel):
    enabled: bool
    running: bool
    latest: DailyBriefOut | None
    history: list[DailyBriefOut]
    next_run_at: datetime | None


class DailyBriefMcpToolOut(BaseModel):
    capability: str
    server_id: uuid.UUID
    server_name: str
    server_slug: str
    tool_name: str
    description: str
    read_only: bool
    enabled: bool
