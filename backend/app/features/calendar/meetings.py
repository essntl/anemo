"""Before a meeting (docs/specs/41-meetings.md): an event starting within PREP_MINUTES that
has linked documents or tasks, or a project, is a Needs-you signal ("prepare"), with what is
linked counted and a link to it. (Its notes: links.service.create_meeting_notes.)
"""

from datetime import datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.refs import ObjectRef
from app.features.attention.signals import Signal, register
from app.features.calendar import occurrences as calendar
from app.features.links import service as links

PREP_MINUTES = 30


async def prep_signals(db: AsyncSession, now: datetime) -> list[Signal]:
    """Events starting within PREP_MINUTES that have something to prepare with."""
    out: list[Signal] = []
    for occ in await calendar.occurrences(db, now, now + timedelta(minutes=PREP_MINUTES)):
        if occ.event.all_day or occ.start_at < now:
            continue
        linked = (await links.links_of(db, ObjectRef("event", occ.event.id))).links
        docs = [i for i in linked.document if i.state == "live"]
        tasks = [i for i in linked.task if i.state == "live"]
        if not (docs or tasks or occ.event.project_id):
            continue
        minutes = max(1, int((occ.start_at - now).total_seconds() // 60))
        out.append(
            Signal(
                key=f"prep:{occ.event.id}:{occ.start_at:%Y%m%d%H%M}",
                kind="prep",
                level="today",
                title=occ.title,
                reason=(
                    f"Starts in {minutes} min: {len(docs)} documents and {len(tasks)} tasks linked"
                ),
                params={"minutes": minutes, "documents": len(docs), "tasks": len(tasks)},
                link=docs[0].ref if docs else f"/calendar?event={occ.event.id}",
                actions=["open", "snooze"],
                since=occ.start_at,
            )
        )
    return out


# Needs you asks every provider (attention.signals); app/api/router.py imports this module, so
# the feed has the prep signals wherever it is served.
register(prep_signals)
