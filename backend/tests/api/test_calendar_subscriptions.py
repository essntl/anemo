"""Calendar subscriptions and the published feed (docs/specs/35-calendar-subscriptions.md)."""

import uuid

import httpx

from app.features.calendar import subscriptions
from app.web import safe_http
from tests.conftest import requires_db

pytestmark = requires_db

DEC = {"start": "2026-12-07T00:00:00Z", "end": "2026-12-28T00:00:00Z"}


def feed(*events: str) -> str:
    return "\r\n".join(["BEGIN:VCALENDAR", "X-WR-TIMEZONE:Europe/Oslo", *events, "END:VCALENDAR"])


STANDUP = "\r\n".join(
    [
        "BEGIN:VEVENT",
        "UID:standup@work",
        "SUMMARY:Stand-up",
        "DTSTART;TZID=Europe/Oslo:20261207T090000",
        "DTEND;TZID=Europe/Oslo:20261207T091500",
        "RRULE:FREQ=WEEKLY;BYDAY=MO",
        "EXDATE;TZID=Europe/Oslo:20261214T090000",
        "END:VEVENT",
    ]
)
MOVED = "\r\n".join(
    [
        "BEGIN:VEVENT",
        "UID:standup@work",
        "SUMMARY:Stand-up (late)",
        "RECURRENCE-ID;TZID=Europe/Oslo:20261221T090000",
        "DTSTART;TZID=Europe/Oslo:20261221T110000",
        "DTEND;TZID=Europe/Oslo:20261221T111500",
        "END:VEVENT",
    ]
)
REVIEW = "\r\n".join(
    [
        "BEGIN:VEVENT",
        "UID:review@work",
        "SUMMARY:Review",
        "DTSTART:20261210T130000Z",
        "DURATION:PT1H",
        "END:VEVENT",
    ]
)


class Server:
    """A calendar server: answers with `body` and ETag "v<n>", or 304 when it is unchanged."""

    def __init__(self, body: str) -> None:
        self.body, self.version, self.asked = body, 1, []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.asked.append(dict(request.headers))
        etag = f'"v{self.version}"'
        if request.headers.get("If-None-Match") == etag:
            return httpx.Response(304)
        return httpx.Response(200, text=self.body, headers={"ETag": etag})

    def change(self, body: str) -> None:
        self.body, self.version = body, self.version + 1


async def test_a_subscribed_calendar_is_mirrored_read_only_and_kept_up_to_date(authed, monkeypatch):
    server = Server(feed(STANDUP, MOVED, REVIEW))
    monkeypatch.setattr(safe_http, "transport_override", httpx.MockTransport(server))
    r = await authed.post(
        "/api/calendar/subscriptions",
        json={"name": "Work", "url": "webcal://cal.example.com/work.ics", "color": "#336699"},
    )
    assert r.status_code == 201, r.text
    sub = r.json()
    assert sub["host"] == "cal.example.com" and "url" not in sub
    await subscriptions.fetch(uuid.UUID(sub["id"]))

    events = (await authed.get("/api/calendar/events", params=DEC)).json()
    titles = sorted((e["title"], e["start_at"][:16]) for e in events)
    assert titles == [
        ("Review", "2026-12-10T13:00"),
        ("Stand-up", "2026-12-07T08:00"),  # 14 Dec is cut (EXDATE)
        ("Stand-up (late)", "2026-12-21T10:00"),  # moved (RECURRENCE-ID)
    ]
    assert all(e["color"] == "#336699" for e in events)
    listed = (await authed.get("/api/calendar/subscriptions")).json()[0]
    assert listed["event_count"] == 2 and listed["failures"] == 0

    # Read-only here: the next fetch would undo a change anyway.
    review = next(e for e in events if e["title"] == "Review")
    r = await authed.delete(f"/api/calendar/events/{review['event_id']}")
    assert r.status_code == 409 and r.json()["error"]["code"] == "event_subscribed"

    # Unchanged: one conditional request, nothing written.
    await subscriptions.fetch(uuid.UUID(sub["id"]))
    assert server.asked[-1]["if-none-match"] == '"v1"'
    # The review is gone from the feed: gone here too.
    server.change(feed(STANDUP))
    await subscriptions.fetch(uuid.UUID(sub["id"]))
    events = (await authed.get("/api/calendar/events", params=DEC)).json()
    assert {e["title"] for e in events} == {"Stand-up"}

    # Removing the subscription removes its events.
    assert (await authed.delete(f"/api/calendar/subscriptions/{sub['id']}")).status_code == 204
    assert (await authed.get("/api/calendar/events", params=DEC)).json() == []


async def test_a_failing_calendar_backs_off_and_says_why(authed, monkeypatch):
    monkeypatch.setattr(
        safe_http, "transport_override", httpx.MockTransport(lambda r: httpx.Response(500))
    )
    sub = (
        await authed.post(
            "/api/calendar/subscriptions", json={"name": "Flaky", "url": "https://x.example/c.ics"}
        )
    ).json()
    await subscriptions.fetch(uuid.UUID(sub["id"]))
    await subscriptions.fetch(uuid.UUID(sub["id"]))
    listed = (await authed.get("/api/calendar/subscriptions")).json()[0]
    assert listed["failures"] == 2 and "500" in listed["last_error"]


async def test_only_web_addresses_are_taken(authed):
    for bad in ("file:///etc/passwd", "ftp://x.example/c.ics", "not a url"):
        r = await authed.post("/api/calendar/subscriptions", json={"name": "X", "url": bad})
        assert r.status_code in (400, 422), bad


async def test_the_published_feed_has_your_own_events_and_can_be_stopped(authed):
    from httpx import ASGITransport, AsyncClient

    from app.main_api import create_app

    # Without a login: the address itself is the key.
    client = AsyncClient(transport=ASGITransport(app=create_app()), base_url="http://testserver")
    await authed.post(
        "/api/calendar/events",
        json={
            "title": "Dentist",
            "start_at": "2026-12-09T10:00:00Z",
            "end_at": "2026-12-09T11:00:00Z",
        },
    )
    assert (await authed.get("/api/calendar/feed")).json() == {"active": False, "url": None}
    made = (await authed.post("/api/calendar/feed")).json()
    assert made["active"] and made["url"].endswith(".ics")
    path = "/api" + made["url"].split("/api", 1)[1]
    public = await client.get(path)
    assert public.status_code == 200 and "SUMMARY:Dentist" in public.text
    assert public.headers["content-type"].startswith("text/calendar")
    # A new address replaces the old one; stopping it ends it.
    again = (await authed.post("/api/calendar/feed")).json()
    assert (await client.get(path)).status_code == 404
    assert (await authed.delete("/api/calendar/feed")).status_code == 204
    assert (await client.get("/api" + again["url"].split("/api", 1)[1])).status_code == 404
    await client.aclose()
