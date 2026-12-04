import secrets
import uuid
from datetime import date, datetime, time
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.features.calendar.recurrence import normalize_rrule
from app.features.provenance.schemas import ActorOut

# "waiting": on someone or something else (an answer, a delivery); still open.
TaskStatus = Literal["todo", "in_progress", "waiting", "blocked", "done", "cancelled"]
OPEN_STATUSES = ("todo", "in_progress", "waiting", "blocked")
COLOR = r"^#[0-9a-fA-F]{6}$"


def clean_tags(tags: list[str]) -> list[str]:
    """Lowercase, no '#', no blanks, no duplicates (order kept)."""
    cleaned = [t.strip().lstrip("#").lower()[:40] for t in tags]
    return list(dict.fromkeys(t for t in cleaned if t))[:20]


def clean_rrule(rule: str | None) -> str | None:
    """A repeat rule as stored (blank: none). COUNT is not supported: each task is one."""
    if not rule or not rule.strip():
        return None
    rule = normalize_rrule(rule)
    if "COUNT=" in rule:
        raise ValueError("use UNTIL to end a repeating task, not COUNT")
    return rule


MAX_CHECKLIST = 100
MAX_BLOCKERS = 50
MAX_PROPERTIES = 30
MAX_LINKS = 50  # references given in one call
PROPERTIES = (
    'Property values (features/properties), e.g. {"client": "ludmyla-doula"}: select '
    "values are slugs, a multi_select a list, dates YYYY-MM-DD. tags is the same list as "
    "`tags`. On a change: the keys given are set, null removes one."
)
# What happens to a parent's open subtasks when it is finished.
SubtasksChoice = Literal["finish", "keep"]


class ChecklistItem(BaseModel):
    """One step inside a task. A new item may leave out its id; it is given one."""

    id: str = Field("", max_length=40)
    text: str = Field(min_length=1, max_length=500)
    done: bool = False

    @field_validator("text")
    @classmethod
    def _text(cls, v: str) -> str:
        v = " ".join(v.split())
        if not v:
            raise ValueError("a checklist item needs text")
        return v


def clean_checklist(items: list[ChecklistItem]) -> list[dict[str, object]]:
    """As stored: every item with its own id (new ones and duplicates get a fresh one)."""
    seen: set[str] = set()
    out: list[dict[str, object]] = []
    for item in items:
        item_id = item.id.strip()
        if not item_id or item_id in seen:
            item_id = secrets.token_hex(4)
        seen.add(item_id)
        out.append({"id": item_id, "text": item.text, "done": item.done})
    return out


class TaskIn(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    description: str = Field("", max_length=20_000)
    status: TaskStatus = "todo"
    priority: int = Field(0, ge=0, le=3)
    due_date: date | None = None
    due_time: time | None = None  # only with a due_date
    remind_minutes: int | None = Field(None, ge=0, le=40_320)
    estimate_minutes: int | None = Field(None, ge=1, le=1440, description="How long it takes")
    do_date: date | None = Field(None, description="The day to work on it (not its deadline)")
    rrule: str | None = Field(None, max_length=500, description="Repeat, e.g. FREQ=WEEKLY;BYDAY=MO")
    tags: list[str] = Field(default_factory=list, max_length=20)
    project_id: uuid.UUID | None = None
    parent_id: uuid.UUID | None = Field(None, description="Makes it a subtask of this task")
    checklist: list[ChecklistItem] = Field(default_factory=list, max_length=MAX_CHECKLIST)
    blocked_by: list[uuid.UUID] = Field(
        default_factory=list, max_length=MAX_BLOCKERS, description="Tasks this one waits on"
    )
    properties: dict[str, Any] = Field(
        default_factory=dict, max_length=MAX_PROPERTIES, description=PROPERTIES
    )
    links: list[str] = Field(
        default_factory=list,
        max_length=MAX_LINKS,
        description="References of items to link it to: /documents/<id>, /calendar?event=<id>, "
        "/tasks?task=<id>, /c/<id>",
    )

    @field_validator("tags")
    @classmethod
    def _tags(cls, v: list[str]) -> list[str]:
        return clean_tags(v)

    @field_validator("rrule")
    @classmethod
    def _rrule(cls, v: str | None) -> str | None:
        return clean_rrule(v)


class TaskPatch(BaseModel):
    title: str | None = Field(None, min_length=1, max_length=300)
    description: str | None = Field(None, max_length=20_000)
    status: TaskStatus | None = None
    priority: int | None = Field(None, ge=0, le=3)
    due_date: date | None = None
    due_time: time | None = None
    remind_minutes: int | None = Field(None, ge=0, le=40_320)
    estimate_minutes: int | None = Field(None, ge=1, le=1440)
    do_date: date | None = None
    rrule: str | None = Field(None, max_length=500)
    tags: list[str] | None = Field(None, max_length=20)
    project_id: uuid.UUID | None = None
    parent_id: uuid.UUID | None = None
    checklist: list[ChecklistItem] | None = Field(None, max_length=MAX_CHECKLIST)
    blocked_by: list[uuid.UUID] | None = Field(None, max_length=MAX_BLOCKERS)
    properties: dict[str, Any] | None = Field(
        None, max_length=MAX_PROPERTIES, description=PROPERTIES
    )
    archived: bool | None = None
    keep_active: bool | None = None
    subtasks: SubtasksChoice | None = Field(
        None,
        description="Finishing a task with open subtasks: also finish them, or keep them open. "
        "Without it, finishing such a task is refused (409 open_subtasks).",
    )

    @field_validator("tags")
    @classmethod
    def _tags(cls, v: list[str] | None) -> list[str] | None:
        return clean_tags(v) if v is not None else None

    @field_validator("rrule")
    @classmethod
    def _rrule(cls, v: str | None) -> str | None:
        return clean_rrule(v)


class TaskOut(BaseModel):
    id: uuid.UUID
    title: str
    description: str
    status: TaskStatus
    priority: int
    due_date: date | None
    due_time: time | None
    remind_minutes: int | None
    estimate_minutes: int | None = None
    do_date: date | None = None
    rrule: str | None
    completed_at: datetime | None
    archived: bool = False
    auto_archived_at: datetime | None = None
    keep_active: bool = False
    tags: list[str]
    project_id: uuid.UUID | None
    parent_id: uuid.UUID | None
    checklist: list[ChecklistItem]
    blocked_by: list[uuid.UUID] = Field(description="The tasks this one waits on (open or not)")
    sort_order: int
    created_by: str
    created_at: datetime
    updated_at: datetime
    # Where a synced task came from (all None for ordinary ones); see db.base.SourceMixin.
    source: str | None = None
    external_key: str | None = None
    source_url: str | None = None
    synced_at: datetime | None = None
    edited_by_user_at: datetime | None = Field(
        None, description="When the user last changed this synced task by hand"
    )
    created_by_actor: ActorOut | None = Field(None, description="Who made it (None: unknown)")
    updated_by_actor: ActorOut | None = Field(None, description="Who changed it last")
    properties: dict[str, Any] = Field(
        default_factory=dict, description="Property values; `tags`: the slugs the tags name"
    )
    dropped_properties: list[str] = Field(
        default_factory=list,
        description="Property keys this change dropped: not allowed in the project it moved to",
    )


class ReorderIn(BaseModel):
    """The tasks of one board column, in their new order (moves them to `status`)."""

    status: TaskStatus
    ordered_ids: list[uuid.UUID] = Field(max_length=500)
    subtasks: SubtasksChoice | None = None  # see TaskPatch
