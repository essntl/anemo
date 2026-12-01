"""Calendar subscriptions: outside ICS/webcal calendars mirrored here, read-only, and the
private feed that publishes Anemo's own events (docs/specs/35-calendar-subscriptions.md).

Fetching runs in the worker (job "calendar.subscription_fetch", queued by
`queue_due` on the scheduler's tick). It asks with If-None-Match / If-Modified-Since,
through safe_http (the address is the user's choice), and backs off after failures:
twice the refresh interval per failure in a row, at most a day. A fetch that changed
nothing (304) costs one request and no writes.
"""

import hashlib
import logging
import secrets as pysecrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlsplit

import httpx
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.core.errors import AppError, NotFound
from app.features.calendar import ics, recurrence
from app.features.calendar.models import (
    CalendarEvent,
    CalendarFeed,
    CalendarSubscription,
    EventException,
)
from app.features.calendar.service import SUBSCRIPTION_SOURCE, notify
from app.features.secrets import service as secrets
from app.jobs import queue
from app.web import safe_http

log = logging.getLogger(__name__)


MAX_BYTES = 5 * 1024 * 1024
MAX_BACKOFF = timedelta(days=1)
FETCH_TIMEOUT_S = 30.0
# Outside calendars live on the internet; a LAN address is refused (as for web fetches).
_PUBLIC_ONLY = safe_http.parse_allowlist([])


def _now() -> datetime:
    return datetime.now(UTC)


def clean_url(url: str) -> str:
    """https:// for webcal:// (what calendar apps hand out); http(s) only. AppError else."""
    url = url.strip()
    if url.lower().startswith("webcal://"):
        url = "https://" + url[len("webcal://") :]
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise AppError("Use an https:// or webcal:// calendar address", code="invalid_url")
    return url


def external_key(sub_id: uuid.UUID, uid: str) -> str:
    return f"sub:{sub_id}:{uid}"[:200]


async def not_busy_prefixes(db: AsyncSession) -> list[str]:
    """The external-key prefixes of the events of subscriptions that don't make you busy
    (the day plan's draft plans over them)."""
    ids = await db.scalars(
        select(CalendarSubscription.id).where(CalendarSubscription.busy.is_(False))
    )
    return [external_key(i, "") for i in ids]


async def get(db: AsyncSession, sub_id: uuid.UUID) -> CalendarSubscription:
    sub = await db.get(CalendarSubscription, sub_id)
    if sub is None:
        raise NotFound("Calendar subscription not found")
    return sub


async def list_all(db: AsyncSession) -> list[CalendarSubscription]:
    return list(await db.scalars(select(CalendarSubscription).order_by(CalendarSubscription.name)))


async def create(db: AsyncSession, *, name: str, url: str, **fields: Any) -> CalendarSubscription:
    """Adds one and queues its first fetch. Commits."""
    url = clean_url(url)
    secret = await secrets.create(db, "calendar_url", url)
    sub = CalendarSubscription(
        name=name.strip(), url_secret_id=secret.id, host=urlsplit(url).hostname or "", **fields
    )
    sub.next_fetch_at = _now()
    db.add(sub)
    await db.flush()
    await queue.enqueue(db, "calendar.subscription_fetch", {"id": str(sub.id)}, lane="background")
    await db.commit()
    return sub


async def update(db: AsyncSession, sub: CalendarSubscription, **fields: Any) -> None:
    """Changes its settings (a new colour or project applies to its events now). Commits."""
    for key, value in fields.items():
        setattr(sub, key, value)
    events = await db.scalars(
        select(CalendarEvent).where(CalendarEvent.external_key.like(external_key(sub.id, "%")))
    )
    for event in events:
        event.color = sub.color
        event.project_id = sub.project_id
    await db.commit()
    await notify()


async def remove(db: AsyncSession, sub: CalendarSubscription) -> None:
    """Deletes it, its events and its stored address. Commits."""
    await db.execute(
        delete(CalendarEvent).where(CalendarEvent.external_key.like(external_key(sub.id, "%")))
    )
    await secrets.delete(db, sub.url_secret_id)
    await db.delete(sub)
    await db.commit()
    await notify()


async def queue_due(now: datetime | None = None) -> int:
    """Queues a fetch for every enabled subscription whose time has come (the scheduler's
    tick). Moves its next time on first, so a slow fetch isn't queued twice."""
    now = now or _now()
    async with get_sessionmaker()() as db:
        due = list(
            await db.scalars(
                select(CalendarSubscription).where(
                    CalendarSubscription.enabled,
                    CalendarSubscription.next_fetch_at <= now,
                )
            )
        )
        for sub in due:
            sub.next_fetch_at = now + timedelta(minutes=sub.refresh_minutes)
            await queue.enqueue(
                db, "calendar.subscription_fetch", {"id": str(sub.id)}, lane="background"
            )
        await db.commit()
    return len(due)


async def fetch(sub_id: uuid.UUID) -> None:
    """The job: fetch one subscription and mirror its events. Safe to run again."""
    async with get_sessionmaker()() as db:
        sub = await db.get(CalendarSubscription, sub_id)
        if sub is None:
            return
        url = await secrets.reveal(db, sub.url_secret_id)
        headers = {}
        if sub.etag:
            headers["If-None-Match"] = sub.etag
        if sub.last_modified:
            headers["If-Modified-Since"] = sub.last_modified
        try:
            async with safe_http.client(_PUBLIC_ONLY, timeout=FETCH_TIMEOUT_S) as http:
                async with http.stream("GET", url, headers=headers) as response:
                    if response.status_code == 304:
                        _fetched(sub)
                        await db.commit()
                        return
                    response.raise_for_status()
                    body, cut = await safe_http.read_limited(response, MAX_BYTES)
                    etag = response.headers.get("ETag")
                    modified = response.headers.get("Last-Modified")
            if cut:
                raise ValueError("the calendar is larger than 5 MB")
            events, _ = ics.parse(body.decode("utf-8", errors="replace"))
        except (httpx.HTTPError, ValueError) as exc:  # a blocked address is an httpx error too
            _failed(sub, exc)
            await db.commit()
            return
        sub.etag = (etag or "")[:300] or None
        sub.last_modified = (modified or "")[:100] or None
        sub.event_count = await mirror(db, sub, events)
        _fetched(sub)
        await db.commit()
    await notify()


def _fetched(sub: CalendarSubscription) -> None:
    sub.fetched_at = _now()
    sub.failures = 0
    sub.last_error = None
    sub.next_fetch_at = sub.fetched_at + timedelta(minutes=sub.refresh_minutes)


def _failed(sub: CalendarSubscription, exc: Exception) -> None:
    sub.failures += 1
    sub.last_error = (str(exc) or type(exc).__name__)[:500]
    wait = timedelta(minutes=sub.refresh_minutes) * (2 ** min(sub.failures, 10))
    sub.next_fetch_at = _now() + min(wait, MAX_BACKOFF)
    log.info("calendar subscription fetch failed", extra={"ctx": {"id": str(sub.id)}})


async def mirror(db: AsyncSession, sub: CalendarSubscription, events: list[ics.IcsEvent]) -> int:
    """Makes the subscription's events match the feed: new ones added, changed ones
    updated, ones gone from the feed removed; changed and removed occurrences of a
    repeating event become its exceptions. Returns how many events it has. Doesn't commit."""
    masters = {e.uid: e for e in events if e.recurrence_id is None and not e.cancelled}
    overrides = [e for e in events if e.recurrence_id is not None and e.uid in masters]
    existing = {
        ev.external_key: ev
        for ev in await db.scalars(
            select(CalendarEvent).where(CalendarEvent.external_key.like(external_key(sub.id, "%")))
        )
    }
    keep: set[str] = set()
    for uid, item in masters.items():
        key = external_key(sub.id, uid)
        keep.add(key)
        event = existing.get(key)
        if event is None:
            event = CalendarEvent(external_key=key, source=SUBSCRIPTION_SOURCE, created_by="user")
            db.add(event)
        _apply(event, item, sub)
        await db.flush()
        # Exceptions are rebuilt each time: removed and changed occurrences, as the feed says.
        await db.execute(delete(EventException).where(EventException.event_id == event.id))
        for day in item.exdates:
            db.add(EventException(event_id=event.id, original_start=day, is_cancelled=True))
        for change in (o for o in overrides if o.uid == uid):
            db.add(
                EventException(
                    event_id=event.id,
                    original_start=change.recurrence_id,
                    is_cancelled=change.cancelled,
                    override={
                        "title": change.title,
                        "description": change.description,
                        "location": change.location,
                        "start_at": change.start.isoformat() if change.start else None,
                        "end_at": change.end.isoformat() if change.end else None,
                    },
                )
            )
    for old_key, old in existing.items():
        if old_key not in keep:
            await db.delete(old)
    await db.flush()
    return len(keep)


def _apply(event: CalendarEvent, item: ics.IcsEvent, sub: CalendarSubscription) -> None:
    assert item.start is not None and item.end is not None
    rule = None
    if item.rrule:
        try:
            rule = recurrence.normalize_rrule(item.rrule)
        except ValueError:
            rule = None  # a rule we can't expand (e.g. FREQ=HOURLY): its first occurrence
    event.title = item.title
    event.description = item.description
    event.location = item.location
    event.start_at = item.start
    event.end_at = item.end
    event.all_day = item.all_day
    event.tz = item.tz
    event.rrule = rule
    event.repeat_until = recurrence.last_start(item.start, item.tz, rule) if rule else None
    event.color = sub.color
    event.project_id = sub.project_id
    event.synced_at = _now()


def is_subscribed(event: CalendarEvent) -> bool:
    """An event mirrored from a subscription: read-only here."""
    return event.source == SUBSCRIPTION_SOURCE


# -- the published feed -------------------------------------------------------------------


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def feed_exists(db: AsyncSession) -> bool:
    return (await db.scalar(select(CalendarFeed.id).limit(1))) is not None


async def new_feed(db: AsyncSession) -> str:
    """A new private feed address token (the old one stops working). Commits."""
    await db.execute(delete(CalendarFeed))
    token = pysecrets.token_urlsafe(24)
    db.add(CalendarFeed(token_hash=_hash(token)))
    await db.commit()
    return token


async def stop_feed(db: AsyncSession) -> None:
    await db.execute(delete(CalendarFeed))
    await db.commit()


async def feed_ics(db: AsyncSession, token: str) -> str:
    """The published calendar for a feed token: Anemo's own events (not the subscribed
    ones, which their own calendars have). NotFound for a wrong or stopped token."""
    found = await db.scalar(select(CalendarFeed).where(CalendarFeed.token_hash == _hash(token)))
    if found is None:
        raise NotFound("No such calendar")
    rows = await db.scalars(
        select(CalendarEvent).where(
            (CalendarEvent.source.is_(None)) | (CalendarEvent.source != SUBSCRIPTION_SOURCE)
        )
    )
    return ics.write(
        "Anemo",
        [
            ics.FeedEvent(
                uid=f"{e.id}@anemo",
                title=e.title,
                start=e.start_at,
                end=e.end_at,
                all_day=e.all_day,
                tz=e.tz,
                description=e.description,
                location=e.location,
                rrule=e.rrule,
                updated=e.updated_at,
            )
            for e in rows
        ],
    )


async def refresh_soon(db: AsyncSession, sub: CalendarSubscription) -> None:
    """Fetch it now (the Refresh button), whatever its interval. Commits."""
    sub.next_fetch_at = _now()
    await queue.enqueue(db, "calendar.subscription_fetch", {"id": str(sub.id)}, lane="background")
    await db.commit()
