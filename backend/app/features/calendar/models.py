import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, IdMixin, ProvenanceMixin, SourceMixin, TimestampMixin


class CalendarEvent(Base, IdMixin, TimestampMixin, ProvenanceMixin, SourceMixin):
    """An event, or the first occurrence and rule of a repeating one.

    start_at/end_at are instants. For all-day events they are midnight at the start of
    the first day and midnight after the last day, in the event's time zone `tz`.
    A repeating event has an `rrule` (RFC 5545, e.g. "FREQ=WEEKLY;BYDAY=MO") that is
    expanded in `tz`, so "every Monday 09:00" stays at 09:00 across daylight saving.
    """

    __tablename__ = "calendar_events"
    __table_args__ = (
        Index("ix_calendar_events_range", "start_at", "end_at"),
        Index("ix_calendar_events_project", "project_id"),
        Index(
            "ix_calendar_events_external_key",
            "external_key",
            unique=True,
            postgresql_where=text("external_key IS NOT NULL"),
        ),
        Index("ix_calendar_events_properties", "properties", postgresql_using="gin"),
    )

    title: Mapped[str] = mapped_column(String(300))
    description: Mapped[str] = mapped_column(Text, default="")
    location: Mapped[str] = mapped_column(String(300), default="")
    start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    all_day: Mapped[bool] = mapped_column(Boolean, default=False)
    tz: Mapped[str] = mapped_column(String(64), default="UTC")
    rrule: Mapped[str | None] = mapped_column(String(500))
    # Occurrences of a repeating event end before this (from the rule's UNTIL/COUNT);
    # None: it repeats forever. Lets range queries skip finished series.
    repeat_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    remind_minutes: Mapped[int | None] = mapped_column(Integer)  # before each start
    color: Mapped[str | None] = mapped_column(String(7))
    task_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tasks.id", ondelete="SET NULL")
    )
    project_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="SET NULL")
    )
    created_by: Mapped[str] = mapped_column(String(10), default="user")  # user | agent
    run_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    # Property values (features/properties), validated by properties.service.validate;
    # the same for every occurrence of a repeating event.
    properties: Mapped[dict[str, Any]] = mapped_column(
        JSONB, default=dict, server_default=text("'{}'::jsonb")
    )


class EventException(Base, IdMixin):
    """One occurrence of a repeating event that was cancelled or changed."""

    __tablename__ = "event_exceptions"
    __table_args__ = (UniqueConstraint("event_id", "original_start"),)

    event_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("calendar_events.id", ondelete="CASCADE")
    )
    original_start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    is_cancelled: Mapped[bool] = mapped_column(Boolean, default=False)
    # Changed fields for this occurrence: title, description, location, start_at, end_at.
    override: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)


class Reminder(Base, IdMixin):
    """A reminder that was sent. The unique key makes sure each one fires only once,
    also with several workers."""

    __tablename__ = "reminders"
    __table_args__ = (UniqueConstraint("target_type", "target_id", "occurrence_start"),)

    target_type: Mapped[str] = mapped_column(String(10))  # event | task
    target_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    occurrence_start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    sent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class CalendarSubscription(Base, IdMixin, TimestampMixin):
    """An outside calendar (an ICS/webcal address) whose events are mirrored here, read-only
    (docs/specs/35-calendar-subscriptions.md). Its events are calendar_events with
    source SUBSCRIPTION_SOURCE and external_key "sub:<this id>:<the event's UID>"."""

    __tablename__ = "calendar_subscriptions"

    name: Mapped[str] = mapped_column(String(100))
    # The address can hold a private token (Google's secret address): kept encrypted.
    url_secret_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    # Just the host, to show where it comes from without the token.
    host: Mapped[str] = mapped_column(String(253), default="")
    color: Mapped[str | None] = mapped_column(String(7))
    project_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="SET NULL")
    )
    # Its events make you busy (the planner leaves that time free; spec 33 §5.3).
    busy: Mapped[bool] = mapped_column(Boolean, default=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    refresh_minutes: Mapped[int] = mapped_column(Integer, default=30)
    # Conditional requests: what the server said last time.
    etag: Mapped[str | None] = mapped_column(String(300))
    last_modified: Mapped[str | None] = mapped_column(String(100))
    fetched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    next_fetch_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    failures: Mapped[int] = mapped_column(Integer, default=0)
    last_error: Mapped[str | None] = mapped_column(String(500))
    event_count: Mapped[int] = mapped_column(Integer, default=0)


class CalendarFeed(Base, IdMixin, TimestampMixin):
    """The private address that publishes Anemo's events as ICS. Only a hash of its token
    is kept; a new address replaces the old one, deleting it stops it."""

    __tablename__ = "calendar_feeds"

    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
