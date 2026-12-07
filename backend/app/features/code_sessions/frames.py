"""The messages a computer sends about its Claude Code jobs (docs/device-contracts.md §7):
`code.job` and `code.events` as they arrive, and the `code.ack` answer. Validation only;
ingest.py stores them.
"""

from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.features.code_sessions import trim
from app.features.code_sessions.models import CodeEngine, State

JOB_ID = r"^\d{8}-\d{6}-[A-Za-z0-9]{4}$"
MAX_EVENTS = 200
MAX_SEQ = 10_000_000


def _aware(value: datetime | None) -> datetime | None:
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=UTC)  # the contract says with an offset; assume UTC
    return value


class JobIn(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str = Field(max_length=40, pattern=JOB_ID)
    engine: CodeEngine = "claude"
    device_job_dir: str = Field(max_length=1000)
    project: str = Field(max_length=200)
    dir: str = Field(max_length=1000)
    started: datetime
    prompt: str = Field(max_length=20_000)
    resume_session: str | None = Field(None, max_length=100)
    model: str | None = Field(None, max_length=200)
    pid: int | None = Field(None, ge=0, le=2**31 - 1)
    state: State
    ended: datetime | None = None
    branch: str | None = Field(None, max_length=255)
    stderr_tail: str | None = Field(None, max_length=4000)
    # It takes messages now (§15, Anemo Desktop 1.9.0; older clients don't send it).
    input: bool = False

    @field_validator(
        "device_job_dir",
        "project",
        "dir",
        "prompt",
        "resume_session",
        "model",
        "branch",
        "stderr_tail",
        mode="before",
    )
    @classmethod
    def storable(cls, value: Any) -> Any:
        """Postgres takes no NUL character in text, and pydantic no lone surrogate: either
        would fail the frame, and the client would resend the job forever."""
        return trim.clean_text(value) if isinstance(value, str) else value

    @field_validator("started", "ended")
    @classmethod
    def with_offset(cls, value: datetime | None) -> datetime | None:
        return _aware(value)


class JobFrame(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: Literal["code.job"]
    job: JobIn


class EventItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    seq: int = Field(ge=1, le=MAX_SEQ)
    event: dict[str, Any]
    trimmed: bool = False

    @field_validator("event", mode="before")
    @classmethod
    def storable(cls, value: Any) -> Any:
        """Cleaned before it is validated: a lone surrogate would fail the frame."""
        return trim.clean(value) if isinstance(value, dict) else value


class EventsFrame(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: Literal["code.events"]
    job_id: str = Field(max_length=40, pattern=JOB_ID)
    events: list[EventItem] = Field(min_length=1, max_length=MAX_EVENTS)


def ack(job_key: str, seq: int) -> dict[str, Any]:
    return {"type": "code.ack", "job_id": job_key, "seq": seq}
