import uuid
from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints

from app.features.settings.sections import HHMM

Line = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class HoursIn(BaseModel):
    """A stretch of the day: busy (taken) or free (for the plan's tasks)."""

    start: HHMM
    end: HHMM
    busy: bool = False


class DayPlanIn(BaseModel):
    """The "Plan your day" form (spec 31 §2b)."""

    text: str = Field("", max_length=4000)  # What's on today
    priorities: list[Line] = Field(default_factory=list, max_length=3)
    hours: list[HoursIn] = Field(default_factory=list, max_length=12)
    task_ids: list[uuid.UUID] = Field(default_factory=list, max_length=60)


class ReplanIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)  # What changed?


class NoteIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)


class PlanItemOut(BaseModel):
    task_id: uuid.UUID
    title: str
    status: str
    done: bool
    start: str | None  # HH:MM
    end: str | None
    project_id: uuid.UUID | None
    focus_minutes: int
    created_for_plan: bool
    # The task's reminder (minutes before its start); None: none of its own.
    remind_minutes: int | None = None


PlanState = Literal["none", "planning", "planned", "failed"]


class DayPlanOut(BaseModel):
    day: date
    enabled: bool  # the feature (Settings > Day plan)
    day_on: bool  # this weekday is switched on
    state: PlanState
    # A run for this day is going: planning, re-planning or writing the log.
    busy: Literal["plan", "replan", "log"] | None
    error: str | None  # why the latest run failed
    input: DayPlanIn | None
    items: list[PlanItemOut]
    document_id: uuid.UUID | None
    midpoint: datetime | None
    checkin_sent_at: datetime | None
    log_at: datetime | None
    note_at: datetime | None
    # Yesterday's plan tasks that are still open.
    leftovers: int
    # The next morning prompt, one-off changes included; None while the feature is off.
    next_prompt: datetime | None


class OverrideIn(BaseModel):
    """A one-off change of the planning times: `start` to `end` (both included; no end: one
    day), at `time` or, without one, skipped."""

    start: date
    end: date | None = None
    time: HHMM | None = None  # None: skip those days


class OverrideOut(BaseModel):
    id: uuid.UUID
    start: date
    end: date
    time: str | None  # HH:MM; None: skipped


class FormTaskOut(BaseModel):
    id: uuid.UUID
    title: str
    project_id: uuid.UUID | None
    due_date: date | None
    due_time: str | None
    priority: int
    overdue: bool
    leftover: bool  # left from yesterday's plan


class FormEventOut(BaseModel):
    title: str
    start: str | None  # HH:MM local; None for an all-day event
    end: str | None
    all_day: bool


class FormOut(BaseModel):
    day: date
    events: list[FormEventOut]
    hours: list[HoursIn]  # busy stretches from today's events
    tasks: list[FormTaskOut]


class HistoryDayOut(BaseModel):
    day: date
    on: bool  # the weekday is switched on (now)
    planned: int  # tasks in the plan; 0: not planned
    done: int
    focus_minutes: int
    document_id: uuid.UUID | None


class HistoryWeekOut(BaseModel):
    week: str  # 2026-W48
    start: date  # its Monday
    days_planned: int
    planned: int
    done: int
    focus_minutes: int
    review_document_id: uuid.UUID | None


class HistoryOut(BaseModel):
    month: str  # 2026-11
    days: list[HistoryDayOut]
    weeks: list[HistoryWeekOut]
    current_streak: int
    longest_streak: int
