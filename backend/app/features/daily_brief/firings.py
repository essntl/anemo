"""Scheduled firing for Daily Brief (checked on every worker scheduler tick).

Claims once per local calendar day in the `reminders` ledger so multiple workers never
double-fire. Runs missed by more than an hour (e.g. while the server was off) are skipped.
"""

import uuid
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.features.calendar.models import Reminder
from app.features.daily_brief import service
from app.features.settings import service as settings_service

LEDGER_ID = uuid.UUID("0193a1d0-0000-7000-8000-00000000b4ef")
LEDGER_KIND = "brief"
FIRE_WINDOW = timedelta(hours=1)


async def _claim(db: AsyncSession, day: date) -> bool:
    row = await db.scalar(
        insert(Reminder)
        .values(
            target_type=LEDGER_KIND,
            target_id=LEDGER_ID,
            occurrence_start=datetime.combine(day, time(0), UTC),
        )
        .on_conflict_do_nothing()
        .returning(Reminder.id)
    )
    await db.commit()
    return row is not None


async def fire_due(now: datetime | None = None) -> bool:
    """Queue today's scheduled Daily Brief when due. Returns True if fired."""
    now = now or datetime.now(UTC)
    async with get_sessionmaker()() as db:
        settings = await service.get_settings(db)
        if not settings.enabled or settings.schedule == "manual":
            return False
        tz = await settings_service.user_timezone(db)
        zone = ZoneInfo(tz)
        local_now = now.astimezone(zone)
        day = local_now.date()
        if settings.schedule == "weekdays" and day.weekday() >= 5:
            return False
        scheduled_at = datetime.combine(day, time.fromisoformat(settings.time), zone).astimezone(
            UTC
        )
        if not (scheduled_at <= now < scheduled_at + FIRE_WINDOW):
            return False
        if not await _claim(db, day):
            return False
        await service.trigger_refresh(db, notify_on_done=True)
        return True
