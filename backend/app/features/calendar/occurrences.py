"""Reading the calendar (features/calendar/service.py): an event as the API shows it, the
occurrences of events in a range (repeating ones expanded, changed occurrences applied),
and finding events."""

import re
import uuid
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy import ColumnElement, or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.features.calendar import recurrence
from app.features.calendar.models import CalendarEvent, EventException
from app.features.calendar.schemas import EventOut, OccurrenceOut
from app.features.properties import service as properties
from app.features.properties.filters import property_conditions
from app.features.provenance.schemas import ActorOut

MAX_RANGE = timedelta(days=400)


def _local_day(instant: datetime, tz: str) -> date:
    return instant.astimezone(recurrence.zone(tz)).date()


def event_out(event: CalendarEvent, actors: dict[str, ActorOut] | None = None) -> EventOut:
    """`actors`: provenance.describe() of the event's actor references (without it they
    are left out)."""
    actors = actors or {}
    return EventOut(
        id=event.id,
        title=event.title,
        description=event.description,
        location=event.location,
        all_day=event.all_day,
        start_at=event.start_at,
        end_at=event.end_at,
        start_date=_local_day(event.start_at, event.tz) if event.all_day else None,
        end_date=_local_day(event.end_at - timedelta(seconds=1), event.tz)
        if event.all_day
        else None,
        tz=event.tz,
        rrule=event.rrule,
        remind_minutes=event.remind_minutes,
        color=event.color,
        task_id=event.task_id,
        project_id=event.project_id,
        created_by=event.created_by,
        source=event.source,
        external_key=event.external_key,
        source_url=event.source_url,
        synced_at=event.synced_at,
        edited_by_user_at=event.edited_by_user_at,
        created_by_actor=actors.get(event.created_by_ref or ""),
        updated_by_actor=actors.get(event.updated_by_ref or ""),
        properties=event.properties or {},
    )


def actor_refs(events: list[CalendarEvent]) -> list[str | None]:
    """The actor references of these events, for provenance.describe()."""
    return [ref for e in events for ref in (e.created_by_ref, e.updated_by_ref)]


@dataclass
class Occurrence:
    event: CalendarEvent
    original_start: datetime
    start_at: datetime
    end_at: datetime
    title: str
    description: str
    location: str
    changed: bool = False

    def out(self, actors: dict[str, ActorOut] | None = None) -> OccurrenceOut:
        e = self.event
        base = event_out(e, actors).model_dump()
        base.update(
            title=self.title,
            description=self.description,
            location=self.location,
            start_at=self.start_at,
            end_at=self.end_at,
            start_date=_local_day(self.start_at, e.tz) if e.all_day else None,
            end_date=_local_day(self.end_at - timedelta(seconds=1), e.tz) if e.all_day else None,
        )
        return OccurrenceOut(
            **base,
            event_id=e.id,
            original_start=self.original_start,
            recurring=bool(e.rrule),
            changed=self.changed,
        )


def base_occurrence(event: CalendarEvent, start: datetime) -> Occurrence:
    """The occurrence of `event` that starts at `start`, as the series has it (no changes
    to single occurrences applied)."""
    return Occurrence(
        event=event,
        original_start=start,
        start_at=start,
        end_at=start + (event.end_at - event.start_at),
        title=event.title,
        description=event.description,
        location=event.location,
    )


def _with_override(occ: Occurrence, override: dict[str, Any]) -> Occurrence:
    changes: dict[str, Any] = {"changed": True}
    for key in ("title", "description", "location"):
        if override.get(key) is not None:
            changes[key] = override[key]
    for key in ("start_at", "end_at"):
        if override.get(key):
            changes[key] = datetime.fromisoformat(override[key]).astimezone(UTC)
    if "start_at" in changes and "end_at" not in changes:
        changes["end_at"] = changes["start_at"] + (occ.end_at - occ.start_at)
    return replace(occ, **changes)


def _matching(
    source: str | None,
    external_key: str | None,
    query: str | None,
    property_filter: dict[str, Any] | None = None,
) -> list[ColumnElement[bool]]:
    """Conditions for list_events' filters: the source, the key, words in the text, and
    property values (`property_filter`, already checked: properties.check_filter)."""
    found: list[ColumnElement[bool]] = []
    if property_filter:
        found += property_conditions(CalendarEvent.properties, property_filter)
    if source:
        found.append(CalendarEvent.source == source.strip().lower())
    if external_key:
        found.append(CalendarEvent.external_key == external_key.strip())
    if query and query.strip():
        # The words as they are: % and _ match only themselves.
        words = re.sub(r"([\\%_])", r"\\\1", query.strip())
        like = f"%{words}%"
        found.append(
            CalendarEvent.title.ilike(like, escape="\\")
            | CalendarEvent.description.ilike(like, escape="\\")
            | CalendarEvent.location.ilike(like, escape="\\")
        )
    return found


async def find_events(
    db: AsyncSession,
    *,
    source: str | None = None,
    external_key: str | None = None,
    query: str | None = None,
    property_filter: dict[str, Any] | None = None,
    limit: int = 200,
) -> list[CalendarEvent]:
    """Events matching the filters, whenever they are (a repeating one once, as its
    series), the latest first. `property_filter`: as in list_tasks (checked here)."""
    checked = await properties.check_filter(db, property_filter) if property_filter else None
    stmt = select(CalendarEvent).where(*_matching(source, external_key, query, checked))
    return list(await db.scalars(stmt.order_by(CalendarEvent.start_at.desc()).limit(limit)))


async def occurrences(
    db: AsyncSession,
    range_start: datetime,
    range_end: datetime,
    project_id: uuid.UUID | None = None,
    *,
    source: str | None = None,
    external_key: str | None = None,
    query: str | None = None,
    property_filter: dict[str, Any] | None = None,
    with_reminder: bool = False,
) -> list[Occurrence]:
    """Every event occurrence overlapping [range_start, range_end), sorted by start.
    `with_reminder`: only events that have a reminder (the reminders' check every half
    minute expanded every repeating event for four weeks, then dropped most of them).
    With `project_id`, only that project's events; `source`, `external_key`, `query` and
    `property_filter` narrow them as in find_events."""
    if range_end <= range_start or range_end - range_start > MAX_RANGE:
        raise AppError("Choose a range of at most 400 days", code="invalid_range")
    checked = await properties.check_filter(db, property_filter) if property_filter else None
    events = list(
        await db.scalars(
            select(CalendarEvent).where(
                *_matching(source, external_key, query, checked),
                CalendarEvent.project_id == project_id if project_id else true(),
                CalendarEvent.remind_minutes.is_not(None) if with_reminder else true(),
                CalendarEvent.start_at < range_end,
                or_(
                    # one-off events that overlap the range
                    CalendarEvent.rrule.is_(None) & (CalendarEvent.end_at >= range_start),
                    # repeating events that have not ended before it
                    CalendarEvent.rrule.is_not(None)
                    & (
                        CalendarEvent.repeat_until.is_(None)
                        | (CalendarEvent.repeat_until >= range_start)
                    ),
                ),
            )
        )
    )
    repeating = [e.id for e in events if e.rrule]
    exceptions: dict[uuid.UUID, dict[datetime, EventException]] = {}
    if repeating:
        for exc in await db.scalars(
            select(EventException).where(EventException.event_id.in_(repeating))
        ):
            exceptions.setdefault(exc.event_id, {})[exc.original_start] = exc

    found: list[Occurrence] = []
    for event in events:
        if not event.rrule:
            found.append(base_occurrence(event, event.start_at))
            continue
        duration = event.end_at - event.start_at
        changed = exceptions.get(event.id, {})
        seen: set[datetime] = set()
        starts = recurrence.expand(
            event.start_at, event.tz, event.rrule, range_start, range_end, duration
        )
        # Occurrences moved into this range from outside it are added too.
        starts += [s for s in changed if s not in starts]
        for start in starts:
            if start in seen:
                continue
            seen.add(start)
            occ = base_occurrence(event, start)
            exception = changed.get(start)
            if exception is not None:
                if exception.is_cancelled:
                    continue
                occ = _with_override(occ, exception.override)
            if occ.end_at >= range_start and occ.start_at < range_end:
                found.append(occ)
    return sorted(found, key=lambda o: (o.start_at, o.title))
