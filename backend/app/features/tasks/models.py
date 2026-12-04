import uuid
from datetime import date, datetime, time
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    Time,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func, text

from app.db.base import Base, IdMixin, ProvenanceMixin, SourceMixin, TimestampMixin


class Project(Base, IdMixin, TimestampMixin):
    """A piece of work with its own chats, tasks, events, documents and files
    (see features/projects/service.py)."""

    __tablename__ = "projects"

    name: Mapped[str] = mapped_column(String(100), unique=True)
    # Folder name under projects/ and documents/. Set once; renaming keeps it.
    slug: Mapped[str] = mapped_column(String(80), unique=True)
    color: Mapped[str] = mapped_column(String(7), default="#6b7280")  # #rrggbb
    archived: Mapped[bool] = mapped_column(Boolean, default=False)
    # Extra instructions for the assistant in every chat of this project.
    instructions: Mapped[str] = mapped_column(Text, default="", server_default="")
    # What a new chat in this project starts with.
    default_model_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("models.id", ondelete="SET NULL")
    )
    default_profile_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("agent_profiles.id", ondelete="SET NULL")
    )


class Task(Base, IdMixin, TimestampMixin, ProvenanceMixin, SourceMixin):
    __tablename__ = "tasks"
    __table_args__ = (
        Index("ix_tasks_status_due", "status", "due_date"),
        Index("ix_tasks_project", "project_id"),
        Index("ix_tasks_parent", "parent_id"),
        Index(
            "ix_tasks_external_key",
            "external_key",
            unique=True,
            postgresql_where=text("external_key IS NOT NULL"),
        ),
        Index("ix_tasks_properties", "properties", postgresql_using="gin"),
        Index("ix_tasks_archived", "archived"),
    )

    title: Mapped[str] = mapped_column(String(300))
    description: Mapped[str] = mapped_column(Text, default="")  # Markdown
    status: Mapped[str] = mapped_column(String(12), default="todo")  # see schemas.TaskStatus
    priority: Mapped[int] = mapped_column(SmallInteger, default=0)  # 0 none .. 3 high
    # A calendar day, and optionally a time of day in the user's time zone
    # (Settings > General). A task without a time is due "on that day".
    due_date: Mapped[date | None] = mapped_column(Date)
    due_time: Mapped[time | None] = mapped_column(Time)
    remind_minutes: Mapped[int | None] = mapped_column(Integer)  # before it is due
    # How long it takes, in minutes (planning: docs/specs/36-planning.md); None: not said.
    estimate_minutes: Mapped[int | None] = mapped_column(Integer)
    # The day you mean to work on it (not its deadline, which is due_date).
    do_date: Mapped[date | None] = mapped_column(Date)
    # Repeats (RFC 5545, e.g. "FREQ=WEEKLY;BYDAY=MO"): finishing it makes the next one,
    # due on the rule's next day, and the rule moves to that one.
    rrule: Mapped[str | None] = mapped_column(String(500))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    archived: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    auto_archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    keep_active: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # The task's tags, as they always were. They are also its `tags` property: the
    # same list is kept in `properties["tags"]` (see _mirror_tags), so property filters,
    # views and counts see them. Write the tags here, never into `properties`.
    tags: Mapped[list[str]] = mapped_column(JSONB, default=list)
    # Property values (features/properties), validated by properties.service.validate.
    properties: Mapped[dict[str, Any]] = mapped_column(
        JSONB, default=dict, server_default=text("'{}'::jsonb")
    )
    project_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="SET NULL")
    )
    sort_order: Mapped[int] = mapped_column(Integer, default=0)  # position within its status
    created_by: Mapped[str] = mapped_column(String(10), default="user")  # user | agent
    run_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    # A subtask belongs to this task (one level deep: a parent is never a subtask itself).
    # Deleting the parent keeps its subtasks, as ordinary tasks.
    parent_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tasks.id", ondelete="SET NULL")
    )
    # Quick steps inside the task: [{"id": "a1b2c3d4", "text": "…", "done": false}, …]
    checklist: Mapped[list[dict[str, object]]] = mapped_column(
        JSONB, default=list, server_default="[]"
    )


class TaskDependency(Base):
    """`task_id` waits on (is blocked by) `blocker_id`. Deleting either removes it."""

    __tablename__ = "task_dependencies"
    __table_args__ = (
        CheckConstraint("task_id <> blocker_id", name="not_self"),
        Index("ix_task_dependencies_blocker", "blocker_id"),
    )

    task_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tasks.id", ondelete="CASCADE"), primary_key=True
    )
    blocker_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tasks.id", ondelete="CASCADE"), primary_key=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
