"""Calendar events: storing them, and listing the occurrences in a date range."""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.actor import current_actor
from app.core.errors import AppError, Conflict, NotFound
from app.events import bus
from app.features.activity import service as activity
from app.features.calendar import recurrence
from app.features.calendar.models import CalendarEvent, EventException

# Others import these from here (`X as X` marks a re-export).
from app.features.calendar.occurrences import MAX_RANGE as MAX_RANGE
from app.features.calendar.occurrences import Occurrence as Occurrence
from app.features.calendar.occurrences import actor_refs as actor_refs
from app.features.calendar.occurrences import base_occurrence as base_occurrence
from app.features.calendar.occurrences import event_out as event_out
from app.features.calendar.occurrences import find_events as find_events
from app.features.calendar.occurrences import occurrences as occurrences
from app.features.calendar.schemas import EventIn, OccurrenceIn
from app.features.links import index as links_index
from app.features.links import targets
from app.features.properties import items as item_properties
from app.features.provenance import sources
from app.features.provenance.schemas import SourceIn
from app.features.tasks.models import Project, Task
from app.features.trash import service as trash
from app.features.trash.models import TrashedItem
from app.jobs import queue

DEFAULT_DURATION = timedelta(hours=1)


# Events mirrored from a calendar subscription (subscriptions.py): read-only here, as the
# next fetch would undo a change anyway.
SUBSCRIPTION_SOURCE = "calendar-sub"


def check_editable(event: CalendarEvent) -> None:
    if event.source == SUBSCRIPTION_SOURCE:
        raise Conflict(
            "This event comes from a subscribed calendar: change it there.",
            code="event_subscribed",
        )


async def notify() -> None:
    await bus.publish_global("calendar.changed", {})


async def get_event(db: AsyncSession, event_id: uuid.UUID) -> CalendarEvent:
    event = await db.get(CalendarEvent, event_id)
    if event is None:
        raise NotFound("Event not found")
    return event


def _times(body: EventIn) -> tuple[datetime, datetime]:
    """start_at/end_at instants for an event as entered."""
    if body.all_day:
        assert body.start_date is not None
        last = body.end_date or body.start_date
        return (
            recurrence.local_midnight(body.start_date, body.tz),
            recurrence.local_midnight(last + timedelta(days=1), body.tz),
        )
    assert body.start_at is not None
    return body.start_at, body.end_at or body.start_at + DEFAULT_DURATION


def _apply(event: CalendarEvent, body: EventIn) -> None:
    event.title = body.title.strip()
    event.description = body.description
    event.location = body.location
    event.all_day = body.all_day
    event.tz = body.tz
    event.start_at, event.end_at = _times(body)
    event.rrule = body.rrule
    event.remind_minutes = body.remind_minutes
    event.color = body.color
    event.task_id = body.task_id
    event.project_id = body.project_id
    event.repeat_until = None
    if body.rrule:
        last = recurrence.last_start(event.start_at, event.tz, body.rrule)
        event.repeat_until = last + (event.end_at - event.start_at) if last else None


async def create_event(
    db: AsyncSession,
    body: EventIn,
    *,
    created_by: str = "user",
    run_id: uuid.UUID | None = None,
    source: SourceIn | None = None,
    links: list[str] | None = None,
    create_values: bool = False,
) -> CalendarEvent:
    """`source`: where a synced event comes from. A key that is taken (by an event, or
    one in the trash) creates nothing: ExternalKeyTaken. `body.properties` are validated
    (AppError code property_invalid; `create_values` allows new values of a closed
    list); `links`: references of items to link it to (each must exist)."""
    key = source.external_key if source else None
    await sources.check_key(db, "event", CalendarEvent, key)
    refs = [targets.as_ref(r) for r in links or []]
    event = CalendarEvent(created_by=created_by, run_id=run_id)
    _apply(event, body)
    sources.record_created(event, source)
    await item_properties.set_properties(
        db, event, "event", body.properties or {}, create_values=create_values
    )
    if refs:
        await targets.check_linkable(db, refs)
    db.add(event)
    try:
        await db.flush()
    except IntegrityError:
        # Another request made an event with this key at the same moment.
        await db.rollback()
        await sources.check_key(db, "event", CalendarEvent, key)
        raise
    if refs:
        await links_index.add_explicit(db, "event", event.id, refs)
    await links_index.refresh_inline(db, "event", event.id, event.description)
    await activity.created(db, "event", event.id, event.title)
    await _wake_for_reminder(db, event.remind_minutes)
    await db.commit()
    await db.refresh(event)
    await notify()
    return event


def _fields(event: CalendarEvent) -> tuple[Any, ...]:
    """What _apply sets, to tell whether a save changed anything."""
    return (
        event.title,
        event.description,
        event.location,
        event.all_day,
        event.tz,
        event.start_at,
        event.end_at,
        event.rrule,
        event.remind_minutes,
        event.color,
        event.task_id,
        event.project_id,
    )


async def update_event(
    db: AsyncSession,
    event: CalendarEvent,
    body: EventIn,
    *,
    source_url: str | None = None,
    links_add: list[str] | None = None,
    links_remove: list[str] | None = None,
    create_values: bool = False,
    dropped: list[str] | None = None,
) -> CalendarEvent:
    """Replace the event's fields with `body`. `source_url`: a new link to the original of
    a synced event (its key can't change). `body.properties`: the values to change (None
    removes one; left out, they stay), validated as on create. Moving it to another
    project drops the values not allowed there; their keys are added to `dropped`.
    `links_add` / `links_remove`: references of items to link it to, or no longer."""
    check_editable(event)
    logged = activity.snapshot(event, activity.EVENT_FIELDS)  # for the activity log
    before = (event.start_at, event.rrule, event.all_day, event.tz)
    fields = _fields(event)
    old_project = event.project_id
    url_changed = sources.set_source_url(event, source_url)  # refused on an ordinary event
    _apply(event, body)
    changed = url_changed or fields != _fields(event)
    changed = (
        await item_properties.set_properties(
            db,
            event,
            "event",
            body.properties or {},
            create_values=create_values,
            merge=True,
            project_changed=event.project_id != old_project,
            dropped=dropped,
        )
        or changed
    )
    if links_add or links_remove:
        changed = (
            await links_index.change_explicit(
                db, "event", event.id, links_add or [], links_remove or []
            )
            or changed
        )
    if changed:
        sources.record_changed(event, synced=source_url is not None)
    if before != (event.start_at, event.rrule, event.all_day, event.tz):
        # Changes to single occurrences no longer line up with the new schedule.
        await db.execute(delete(EventException).where(EventException.event_id == event.id))
    await links_index.refresh_inline(db, "event", event.id, event.description)
    await _log_change(db, event, logged)
    await _wake_for_reminder(db, event.remind_minutes)
    await db.commit()
    await db.refresh(event)
    await notify()
    return event


async def _wake_for_reminder(db: AsyncSession, remind_minutes: int | None) -> None:
    """A reminder was set or moved: the scheduler looks at its time on commit, so one due
    before its next tick goes on time. Doesn't commit."""
    if remind_minutes is not None:
        await queue.wake_scheduler(db)


async def delete_event(
    db: AsyncSession, event: CalendarEvent, *, deleted_by: str = "user"
) -> TrashedItem:
    """Move an event (a repeating one: the whole series, with its changed and cancelled
    occurrences) to the trash; restore_event puts it back."""
    check_editable(event)
    exceptions = await db.scalars(select(EventException).where(EventException.event_id == event.id))
    payload = {
        "event": trash.row_to_json(event),
        "exceptions": [trash.row_to_json(e) for e in exceptions],
        # Its own links go with it (and come back on restore); links to it stay.
        "links": await links_index.drop_outgoing(db, "event", event.id),
    }
    item = trash.put(
        db, "event", event.id, event.title, payload, deleted_by, external_key=event.external_key
    )
    await db.delete(event)
    await db.flush()
    await activity.deleted(db, "event", event.id, event.title, item.id)
    await db.commit()
    await notify()
    return item


async def restore_event(db: AsyncSession, item: TrashedItem) -> CalendarEvent:
    """Put a deleted event back, under its old id, with its changed and cancelled
    occurrences. A task or project it belonged to that is gone is dropped from it.
    A trash entry for one cancelled occurrence puts that occurrence back instead."""
    if "occurrence" in item.payload:
        return await _restore_occurrence(db, item)
    values = trash.row_values(CalendarEvent, item.payload.get("event") or {})
    if await db.get(CalendarEvent, values["id"]) is not None:
        raise Conflict("That event exists already", code="already_restored")
    if values.get("task_id") and await db.get(Task, values["task_id"]) is None:
        values["task_id"] = None
    if values.get("project_id") and await db.get(Project, values["project_id"]) is None:
        values["project_id"] = None
    event = CalendarEvent(**values)
    event.updated_by_ref = current_actor().ref  # putting it back is a change
    db.add(event)
    await db.flush()
    await links_index.restore_explicit(db, "event", event.id, item.payload.get("links"))
    await links_index.refresh_inline(db, "event", event.id, event.description)
    for row in item.payload.get("exceptions") or []:
        db.add(EventException(**trash.row_values(EventException, row)))
    await activity.restored(db, "event", event.id, event.title)
    await db.delete(item)
    await db.commit()
    await db.refresh(event)
    await notify()
    return event


async def _restore_occurrence(db: AsyncSession, item: TrashedItem) -> CalendarEvent:
    event = await db.get(CalendarEvent, item.item_id)
    if event is None:
        raise Conflict(
            "The event itself was deleted; restore the event first", code="event_deleted"
        )
    row = await db.scalar(
        select(EventException).where(
            EventException.event_id == event.id,
            EventException.original_start == datetime.fromisoformat(item.payload["occurrence"]),
        )
    )
    # No row: the event's schedule changed since, and cancelled occurrences went with it.
    if row is not None:
        row.is_cancelled = False
        event.updated_by_ref = current_actor().ref  # putting it back is a change
        if not row.override:
            await db.delete(row)
    await activity.record(
        db,
        action="restored",
        object_type="event",
        object_id=str(event.id),
        summary=f"Restored {item.title}",
        # Undone by cancelling the occurrence again (from the calendar): no undo here.
    )
    await db.delete(item)
    await db.commit()
    await notify()
    return event


async def _log_change(db: AsyncSession, event: CalendarEvent, before: dict[str, Any]) -> None:
    """An activity entry for what changed since `before` (a snapshot). No commit."""
    after = activity.snapshot(event, activity.EVENT_FIELDS)
    await activity.changed(db, "event", event.id, event.title, before, after)


async def detach_source(db: AsyncSession, event: CalendarEvent) -> CalendarEvent:
    """Make a synced event an ordinary one (see provenance.sources.detach)."""
    sources.detach(event)
    await db.commit()
    await db.refresh(event)
    await notify()
    return event


async def set_occurrence(
    db: AsyncSession,
    event: CalendarEvent,
    original_start: datetime,
    body: OccurrenceIn,
    *,
    changed_by: str = "user",
) -> None:
    """Cancel or change a single occurrence of a repeating event. A cancelled occurrence
    gets an entry in the trash, so it can be put back."""
    check_editable(event)
    if not event.rrule:
        raise AppError("This event does not repeat; change the event itself", code="not_recurring")
    if not recurrence.is_occurrence(event.start_at, event.tz, event.rrule, original_start):
        raise NotFound("The event has no occurrence at that time")
    original_start = original_start.astimezone(UTC)
    row = await db.scalar(
        select(EventException).where(
            EventException.event_id == event.id, EventException.original_start == original_start
        )
    )
    if row is None:
        row = EventException(event_id=event.id, original_start=original_start, override={})
        db.add(row)
    before = (bool(row.is_cancelled), dict(row.override or {}))
    when = original_start.astimezone(recurrence.zone(event.tz))
    if body.cancelled and not row.is_cancelled:
        item = trash.put(
            db,
            "event",
            event.id,
            f"{event.title} ({when:%Y-%m-%d %H:%M} only)",
            {"occurrence": original_start.isoformat()},
            changed_by,
        )
        await db.flush()
        await activity.record(
            db,
            action="deleted",
            object_type="event",
            object_id=str(event.id),
            summary=f"Cancelled “{event.title}” on {when:%Y-%m-%d %H:%M}"[:300],
            undo={"kind": "trash_restore", "trash_id": str(item.id)},
        )
    row.is_cancelled = body.cancelled
    override = dict(row.override)
    for key, value in body.model_dump(exclude_unset=True, exclude={"cancelled"}).items():
        if value is None:
            override.pop(key, None)
        else:
            override[key] = (
                value.astimezone(UTC).isoformat() if isinstance(value, datetime) else value
            )
    row.override = override
    if (bool(row.is_cancelled), override) != before:
        sources.record_changed(event)
        if override != before[1]:
            await activity.record(
                db,
                action="changed",
                object_type="event",
                object_id=str(event.id),
                # Not undoable from the log: the occurrence's own changes are in the calendar.
                summary=f"Changed “{event.title}” on {when:%Y-%m-%d %H:%M} only"[:300],
            )
    await _wake_for_reminder(db, event.remind_minutes)
    await db.commit()
    await notify()


async def set_properties(
    db: AsyncSession, event: CalendarEvent, values: dict[str, Any]
) -> CalendarEvent:
    """Set (or, with None, remove) some property values of an event, leaving the others
    and everything else as it is (a table or board view edits one cell). Commits."""
    check_editable(event)
    logged = activity.snapshot(event, activity.EVENT_FIELDS)
    if await item_properties.set_properties(db, event, "event", values, merge=True):
        sources.record_changed(event)
        await _log_change(db, event, logged)
    await db.commit()
    await db.refresh(event)
    await notify()
    return event
