"""Claude Code jobs that computers share with Anemo (docs/specs/code-sessions.md §5.1)."""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any, Literal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, IdMixin, TimestampMixin

State = Literal["running", "done", "failed", "cancelled", "exited_without_result"]
STATES: tuple[str, ...] = ("running", "done", "failed", "cancelled", "exited_without_result")
TERMINAL: frozenset[str] = frozenset(STATES) - {"running"}
CodeEngine = Literal["claude", "antigravity", "opencode"]
CODE_ENGINES: tuple[str, ...] = ("claude", "antigravity", "opencode")
ENGINE_LABELS: dict[str, str] = {
    "claude": "Claude Code",
    "antigravity": "Antigravity",
    "opencode": "OpenCode",
}


def engine_label(engine: str | None) -> str:
    return ENGINE_LABELS.get(engine or "", "Claude Code")


class CodeJob(Base, IdMixin, TimestampMixin):
    """One coding job (Claude Code, Antigravity or OpenCode) on one computer, as its client
    reported it. `job_key` is the job's folder name on that computer."""

    __tablename__ = "code_jobs"
    __table_args__ = (
        UniqueConstraint("device_id", "job_key"),
        CheckConstraint(
            "state IN ('running', 'done', 'failed', 'cancelled', 'exited_without_result')",
            name="state",
        ),
        CheckConstraint(
            "engine IN ('claude', 'antigravity', 'opencode')",
            name="engine",
        ),
        Index("ix_code_jobs_started_at", "started_at"),
        Index("ix_code_jobs_thread_id", "thread_id"),
        Index("ix_code_jobs_device_id_session_id", "device_id", "session_id"),
        Index("ix_code_jobs_project", "project"),
        Index("ix_code_jobs_conversation_id", "conversation_id"),
        Index("ix_code_jobs_run_id", "run_id"),
        Index("ix_code_jobs_resume_state", "resume_state"),
    )

    device_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("devices.id", ondelete="CASCADE")
    )
    job_key: Mapped[str] = mapped_column(String(40))
    engine: Mapped[CodeEngine] = mapped_column(
        String(20), default="claude", server_default="claude"
    )
    job_dir: Mapped[str] = mapped_column(String(1000))
    project: Mapped[str] = mapped_column(String(200))
    dir: Mapped[str] = mapped_column(String(1000))
    # The first non-blank line of the prompt, at most 120 characters.
    title: Mapped[str] = mapped_column(String(200))
    # A few words the background model wrote from the prompt (titles.py), at most 60
    # characters; None until then, or when it couldn't. Shown instead of `title`.
    short_title: Mapped[str | None] = mapped_column(String(80))
    # When the model was asked for it (set before the call: one try per job).
    short_title_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    prompt: Mapped[str] = mapped_column(Text)
    state: Mapped[State] = mapped_column(String(30))
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_event_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The server saw the job running: only then does its end notify (D10).
    seen_running: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    notified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resume_session: Mapped[str | None] = mapped_column(String(100))
    session_id: Mapped[str | None] = mapped_column(String(100))
    # The id of the first job of its thread (its own id when it starts one; D8).
    thread_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    model: Mapped[str | None] = mapped_column(String(200))
    # What Anemo started it with (spec 45 §3): --effort, and the sub-agent model
    # (CLAUDE_CODE_SUBAGENT_MODEL); None: the computer's own settings. Set only when Anemo
    # starts it, never by what the computer reports.
    effort: Mapped[str | None] = mapped_column(String(10))
    subagent_model: Mapped[str | None] = mapped_column(String(10))
    pid: Mapped[int | None] = mapped_column(Integer)
    branch: Mapped[str | None] = mapped_column(String(255))
    branch_from_events: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    pr_url: Mapped[str | None] = mapped_column(String(500))
    # The last TodoWrite list ([{content, status, activeForm?}]) and the seq it came from.
    todos: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, default=list, server_default=text("'[]'::jsonb")
    )
    todos_seq: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # The seq each other pull-out came from ({"session_id", "model", "pr_url", "branch",
    # "result"}): a batch that arrives late doesn't overwrite what a later event said.
    pullout_seqs: Mapped[dict[str, int]] = mapped_column(
        JSONB, default=dict, server_default=text("'{}'::jsonb")
    )
    num_turns: Mapped[int | None] = mapped_column(Integer)
    duration_ms: Mapped[int | None] = mapped_column(Integer)
    cost_usd: Mapped[Decimal | None] = mapped_column(Numeric(12, 6))
    result_text: Mapped[str | None] = mapped_column(Text)
    result_subtype: Mapped[str | None] = mapped_column(String(60))
    is_error: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    stderr_tail: Mapped[str | None] = mapped_column(Text)
    # The highest seq such that 1..seq are all stored: what is acked.
    last_seq: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    event_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    stored_bytes: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # Some events were trimmed or not stored.
    truncated: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # The chat and run of the agent tool that started the job (phase 2); set only when it
    # is started, never by what the computer reports.
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("conversations.id", ondelete="SET NULL")
    )
    run_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("runs.id", ondelete="SET NULL")
    )
    # The images sent with the prompt when Anemo started the job ([{id, name}]: the
    # attachment and the file name on the computer, images.py); set only when it is
    # started. While there are any, `prompt` stays the one Anemo sent: the computer's
    # prompt.txt also lists the images' paths.
    images: Mapped[list[dict[str, str]]] = mapped_column(
        JSONB, default=list, server_default=text("'[]'::jsonb")
    )
    # The last result's token counts ({input, output, cache_read, cache_creation,
    # requests}: requests, the API calls it took, since spec 45).
    tokens: Mapped[dict[str, int] | None] = mapped_column(JSONB)
    # It takes messages while it runs (§15): started by Anemo with `input`, Claude Code
    # reading stream-json from a feeder. A result then doesn't end it; its client's end does.
    input_mode: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # It takes them now (the client's code.job `input`): running, its stdin still open.
    input_open: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # Auto continue (§16). limit_hit: its last result says the usage limit stopped it;
    # limit_resets_at: when that limit resets (its rejected rate_limit_event, else the
    # result's text).
    limit_hit: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    limit_resets_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # None | scheduled | starting | started | cancelled | stopped | failed (resume_note: why)
    resume_state: Mapped[str | None] = mapped_column(String(20))
    resume_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resume_note: Mapped[str | None] = mapped_column(String(300))
    # How many automatic continues in a row led to this job (0: the user started it).
    resume_attempt: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    resumed_job_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("code_jobs.id", ondelete="SET NULL")
    )
    resumed_from: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("code_jobs.id", ondelete="SET NULL")
    )


class CodeUsage(Base, IdMixin, TimestampMixin):
    """The latest subscription usage a computer's jobs run on (one row per computer and
    engine): it stays when no job runs, with the time it was seen."""

    __tablename__ = "code_usage"
    __table_args__ = (UniqueConstraint("device_id", "engine"),)

    device_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("devices.id", ondelete="CASCADE")
    )
    engine: Mapped[CodeEngine] = mapped_column(
        String(20), default="claude", server_default="claude"
    )
    status: Mapped[str | None] = mapped_column(String(40))  # of the deciding window
    limit_type: Mapped[str | None] = mapped_column(String(40))  # that window's name
    resets_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # [{name, utilization, resets_at (ISO), status}], at most 8
    windows: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, default=list, server_default=text("'[]'::jsonb")
    )
    # When it was true: when the event arrived for a running job, else when its job ended.
    observed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    job_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("code_jobs.id", ondelete="SET NULL")
    )


MessageState = Literal["queued", "sending", "sent", "delivered", "followed_up", "held"]
MESSAGE_STATES: tuple[str, ...] = ("queued", "sending", "sent", "delivered", "followed_up", "held")
# Not yet in Claude Code's hands for good: what a job's end sends as a follow-up.
PENDING_MESSAGES: tuple[str, ...] = ("queued", "sending", "sent", "held")


class CodeMessage(Base, IdMixin, TimestampMixin):
    """A message written on the Code page for a thread whose job runs
    (docs/specs/code-sessions.md §15). It goes to the running job (Claude Code takes it in
    at its next step), or, when the job can't take messages or ends first, as the next
    follow-up.

      queued       waiting in Anemo (the job doesn't take messages now, or the computer is away)
      sending      being handed over (claimed, so only one worker sends it)
      sent         in the job's inbox / Claude Code's queue, not taken in yet
      delivered    Claude Code took it in (its echo, `isReplay` with `claude_uuid`, arrived)
      followed_up  sent as (part of) a follow-up job (`follow_up_job_id`)
      held         couldn't be sent by itself (`note` says why): the user sends or drops it
    """

    __tablename__ = "code_messages"
    __table_args__ = (
        CheckConstraint(
            "state IN ('queued', 'sending', 'sent', 'delivered', 'followed_up', 'held')",
            name="state",
        ),
        CheckConstraint("mode IN ('queue', 'now')", name="mode"),
        Index("ix_code_messages_thread_id", "thread_id", "created_at"),
        Index("ix_code_messages_job_id_claude_uuid", "job_id", "claude_uuid"),
        Index("ix_code_messages_state", "state"),
    )

    thread_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    # The job it is for: the thread's running job when it was written (or sent to).
    job_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("code_jobs.id", ondelete="CASCADE")
    )
    prompt: Mapped[str] = mapped_column(Text)
    images: Mapped[list[dict[str, str]]] = mapped_column(
        JSONB, default=list, server_default=text("'[]'::jsonb")
    )
    # queue: at the job's next step; now: interrupt the current one first.
    mode: Mapped[str] = mapped_column(String(10), default="queue", server_default="queue")
    # Other options for the thread from here on ({model?, effort?, subagent_model?}; spec
    # 45 §3): a running job is stopped and its session resumed with them.
    options: Mapped[dict[str, str] | None] = mapped_column(JSONB)
    state: Mapped[MessageState] = mapped_column(String(20), default="queued")
    note: Mapped[str | None] = mapped_column(String(500))  # why it is held or waits
    # The uuid Claude Code knows it by (a new one after a withdrawal and an edit).
    claude_uuid: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    delivered_seq: Mapped[int | None] = mapped_column(Integer)  # its echo in the job's events
    follow_up_job_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("code_jobs.id", ondelete="SET NULL")
    )


EventKind = Literal["system", "assistant", "user", "result", "raw", "other"]


class CodeJobEvent(Base, IdMixin, TimestampMixin):
    """One line of a job's `out.jsonl` (`seq`: its number among the non-blank lines),
    trimmed (docs/specs/code-sessions.md §6), or a stub when the job holds too much."""

    __tablename__ = "code_job_events"
    __table_args__ = (UniqueConstraint("job_id", "seq"),)

    job_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("code_jobs.id", ondelete="CASCADE")
    )
    seq: Mapped[int] = mapped_column(Integer)
    kind: Mapped[EventKind] = mapped_column(String(20))
    event: Mapped[dict[str, Any]] = mapped_column(JSONB)
    size: Mapped[int] = mapped_column(Integer)  # UTF-8 bytes of the stored JSON
    trimmed: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    dropped: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
