"""Before a meeting (docs/specs/41-meetings.md): a prep signal for an event soon that has
something linked."""

from datetime import UTC, datetime, timedelta

from app.core.db import get_sessionmaker
from app.features.attention import service as attention
from app.features.calendar import meetings  # noqa: F401  (registers the prep signals)
from tests.conftest import requires_db

pytestmark = requires_db


async def event(client, title: str, start: datetime) -> dict:  # type: ignore[no-untyped-def]
    body = {
        "title": title,
        "start_at": start.isoformat(),
        "end_at": (start + timedelta(hours=1)).isoformat(),
    }
    r = await client.post("/api/calendar/events", json=body)
    assert r.status_code == 201, r.text
    return r.json()


async def test_an_event_soon_with_something_linked_asks_to_prepare(authed):
    now = datetime.now(UTC)
    linked = await event(authed, "Budget review", now + timedelta(minutes=20))
    await event(authed, "Coffee", now + timedelta(minutes=10))  # nothing linked: no signal
    await event(authed, "Later", now + timedelta(hours=3))
    doc = (await authed.post("/api/documents", json={"title": "Budget 2027"})).json()
    r = await authed.post(
        f"/api/links/event/{linked['id']}", json={"to": [f"/documents/{doc['id']}"]}
    )
    assert r.status_code < 300, r.text
    async with get_sessionmaker()() as db:
        prep = [s for s in await attention.feed(db, now) if s.kind == "prep"]
    assert [s.title for s in prep] == ["Budget review"]
    assert prep[0].params["documents"] == 1 and prep[0].link == f"/documents/{doc['id']}"
