"""Needs you, worked out by rules (docs/specs/38-needs-you.md): the signals, snoozing,
"done", the push of urgent ones (once), providers, and the morning brief's lines."""

import uuid
from datetime import UTC, datetime, time, timedelta

from sqlalchemy import select, update

from app.core.db import get_sessionmaker
from app.features.attention import service, signals
from app.features.attention.signals import Signal
from app.features.devices.models import Device
from app.features.notifications.models import Notification
from app.features.tasks.models import Task
from tests.api.test_devices import add as add_device
from tests.conftest import requires_db

pytestmark = requires_db


def today():  # type: ignore[no-untyped-def]
    return datetime.now(UTC).date()  # the tests' time zone is UTC


def at(day_offset: int, hour: int, minute: int = 0) -> datetime:
    return datetime.combine(today() + timedelta(days=day_offset), time(hour, minute), UTC)


async def task(client, title: str, **fields) -> dict:  # type: ignore[no-untyped-def]
    r = await client.post("/api/tasks", json={"title": title, **fields})
    assert r.status_code == 201, r.text
    return r.json()


async def feed(now: datetime) -> dict[str, Signal]:
    async with get_sessionmaker()() as db:
        return {s.key: s for s in await service.feed(db, now)}


async def test_deadlines_at_risk_compare_the_estimate_with_the_free_time(authed):
    tomorrow = (today() + timedelta(days=1)).isoformat()
    later = (today() + timedelta(days=5)).isoformat()
    # 09-17 is free today and tomorrow (16 h) but for a meeting: this needs 17 h.
    big = await task(authed, "Thesis", due_date=tomorrow, estimate_minutes=1020)
    await task(authed, "Small", due_date=later, estimate_minutes=60)
    meeting = {"title": "Board", "start_at": at(1, 10).isoformat(), "end_at": at(1, 12).isoformat()}
    assert (await authed.post("/api/calendar/events", json=meeting)).status_code == 201
    found = await feed(at(0, 6))
    risk = found[f"risk:{big['id']}"]
    assert (risk.level, risk.kind, risk.title) == ("urgent", "risk", "Thesis")
    assert risk.params == {"left": 1020, "free": 840, "due": tomorrow}
    assert risk.reason.startswith("about 17 h left, about 14 h free before ")
    assert not any(k.startswith("risk:") and found[k].title == "Small" for k in found)


async def test_follow_ups_stale_tasks_and_clashes(authed):
    waiting = await task(
        authed, "Hear back from the bank", status="waiting", do_date=today().isoformat()
    )
    stale = await task(authed, "Big important thing", priority=3)
    async with get_sessionmaker()() as db:
        await db.execute(
            update(Task)
            .where(Task.id == uuid.UUID(stale["id"]))
            .values(updated_at=at(0, 6) - timedelta(days=10))  # the feed's clock
        )
        await db.commit()
    for title, start, end in [
        ("Dentist", at(1, 10), at(1, 11)),
        ("Call", at(1, 10, 30), at(1, 11, 30)),
    ]:
        body = {"title": title, "start_at": start.isoformat(), "end_at": end.isoformat()}
        assert (await authed.post("/api/calendar/events", json=body)).status_code == 201
    found = list((await feed(at(0, 6))).values())
    kinds = {s.kind: s for s in found}
    assert (
        kinds["follow_up"].task_id == uuid.UUID(waiting["id"])
        and kinds["follow_up"].level == "today"
    )
    assert kinds["stale"].params == {"days": 10} and kinds["stale"].level == "fyi"
    clash = kinds["conflict"]
    assert clash.title == "Dentist" and clash.params["other"] == "Call"
    # Most pressing first.
    levels = [s.level for s in found]
    assert levels == sorted(levels, key=signals.LEVELS.index)


async def test_a_device_seen_this_week_but_not_for_hours(authed):
    pc = await add_device(authed, "PC")
    async with get_sessionmaker()() as db:
        await db.execute(
            update(Device)
            .where(Device.id == uuid.UUID(pc["id"]))
            .values(last_seen_at=datetime.now(UTC) - timedelta(hours=10))
        )
        await db.commit()
    offline = [s for s in (await feed(datetime.now(UTC))).values() if s.kind == "offline"]
    assert [(s.title, s.params["hours"]) for s in offline] == [("PC", 10)]


async def test_the_api_snoozes_and_finishes(authed):
    waiting = await task(authed, "Chase the invoice", status="waiting", do_date=today().isoformat())
    signals_now = (await authed.get("/api/attention")).json()
    key = next(s["key"] for s in signals_now if s["kind"] == "follow_up")
    r = await authed.post(
        "/api/attention/snooze",
        json={"key": key, "until": (datetime.now(UTC) + timedelta(hours=3)).isoformat()},
    )
    assert r.status_code == 204
    assert all(s["key"] != key for s in (await authed.get("/api/attention")).json())
    bad = await authed.post(
        "/api/attention/snooze", json={"key": key, "until": "2000-01-01T00:00:00Z"}
    )
    assert bad.status_code == 400 and bad.json()["error"]["code"] == "invalid_snooze"

    r = await authed.post("/api/attention/done", json={"key": key})
    assert r.status_code == 204
    async with get_sessionmaker()() as db:
        row = await db.get(Task, uuid.UUID(waiting["id"]))
        assert row is not None and row.status == "done"
    assert (
        await authed.post("/api/attention/done", json={"key": "nothing:here"})
    ).status_code == 404


async def test_urgent_signals_are_pushed_once(authed):
    tomorrow = (today() + timedelta(days=1)).isoformat()
    await task(authed, "Too much", due_date=tomorrow, estimate_minutes=1440)
    async with get_sessionmaker()() as db:
        assert await service.push_urgent(db, at(0, 6)) == 1
        assert await service.push_urgent(db, at(0, 6)) == 0
        notes = list(await db.scalars(select(Notification).where(Notification.title == "Too much")))
    assert (
        len(notes) == 1 and notes[0].kind == "reminder" and notes[0].link.startswith("/tasks?task=")
    )


async def test_providers_add_their_own_and_the_brief_lists_them(authed):
    async def plugin(db, now):  # type: ignore[no-untyped-def]
        return [
            Signal(
                key="plugin:x",
                kind="plugin",
                level="today",
                title="Build failed",
                reason="CI is red",
                link="/settings/plugins",
                actions=["open"],
            )
        ]

    signals.register(plugin)
    try:
        found = await feed(datetime.now(UTC))
        assert found["plugin:x"].title == "Build failed"
        assert service.brief_lines([found["plugin:x"]]) == ["- [today] Build failed: CI is red"]
    finally:
        signals._providers.remove(plugin)  # noqa: SLF001 (the test's own provider)
