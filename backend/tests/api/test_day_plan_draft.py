"""Planning without a model (docs/specs/36-planning.md): the draft, applying it, and
re-plans that never duplicate a task."""

import uuid
from datetime import UTC, date, datetime, time, timedelta

import pytest
from sqlalchemy import select

from app.core.db import get_sessionmaker
from app.features.calendar.models import CalendarEvent, CalendarSubscription
from app.features.calendar.service import SUBSCRIPTION_SOURCE
from app.features.calendar.subscriptions import external_key
from app.features.day_plan import apply, draft
from app.features.day_plan.models import DayPlan
from app.features.documents.models import Document
from app.features.runs.models import Run
from app.features.tasks.models import Task
from tests.api.test_day_plan import read_doc, task
from tests.conftest import requires_db

pytestmark = requires_db


def day() -> date:
    return datetime.now(UTC).date()  # the tests' time zone is UTC


def at(hour: int, minute: int = 0) -> datetime:
    return datetime.combine(day(), time(hour, minute), UTC)


@pytest.fixture(autouse=True)
def morning(monkeypatch):
    """It is 06:00 today: the whole working day is ahead."""
    monkeypatch.setattr(draft, "clock_now", lambda: at(6))


async def switch_on(client, **settings) -> None:
    r = await client.put(
        "/api/settings/day_plan",
        json={
            "enabled": True,
            "work_start": "09:00",
            "work_end": "17:00",
            "focus_start": "09:00",
            "focus_end": "12:00",
            "break_minutes": 10,
            "max_block_minutes": 90,
            **settings,
        },
    )
    assert r.status_code == 200, r.text


async def test_the_draft_fits_the_tasks_around_the_calendar(authed):
    await switch_on(authed)
    meeting = {
        "title": "Stand-up",
        "start_at": at(10).isoformat(),
        "end_at": at(11).isoformat(),
    }
    assert (await authed.post("/api/calendar/events", json=meeting)).status_code == 201
    soon = (day() + timedelta(days=3)).isoformat()
    bank = await task(authed, "Call the bank", due_date=day().isoformat())  # 30 min assumed
    thesis = await task(authed, "Thesis chapter", priority=3, estimate_minutes=60)
    report = await task(authed, "Write the report", priority=1, due_date=soon, estimate_minutes=120)
    later = (day() + timedelta(days=1)).isoformat()
    await task(authed, "Tomorrow's thing", priority=3, do_date=later)  # meant for another day
    await task(authed, "Someday", estimate_minutes=20)  # not urgent, not important, no deadline

    r = await authed.post("/api/day-plan/draft", json={})
    assert r.status_code == 200, r.text
    out = r.json()
    got = [(i["title"], i["start"], i["end"]) for i in out["items"]]
    assert got == [
        ("Call the bank", "09:00", "09:30"),  # due today: first
        ("Thesis chapter", "11:00", "12:00"),  # important: in the focus hours, after the meeting
        ("Write the report", "12:10", "13:40"),  # a break first; 90 of its 120 minutes
    ]
    first, _, last = out["items"]
    assert first["task_id"] == bank["id"] and first["estimated"] is False
    assert last["task_id"] == report["id"] and last["rest_minutes"] == 30
    assert out["items"][1]["task_id"] == thesis["id"]
    assert out["planned_minutes"] == 30 + 60 + 90
    assert out["free_minutes"] == 7 * 60  # 09-17 without the meeting
    assert out["left_out"] == []
    # Nothing changed.
    async with get_sessionmaker()() as db:
        assert await db.scalar(select(DayPlan)) is None


async def test_the_draft_uses_the_picked_tasks_and_hours(authed):
    await switch_on(authed, focus_start=None, focus_end=None)
    a = await task(authed, "Sketch", estimate_minutes=45)
    b = await task(authed, "Big one", estimate_minutes=240)
    await task(authed, "Not picked", priority=3)
    r = await authed.post(
        "/api/day-plan/draft",
        json={
            "hours": [
                {"start": "13:00", "end": "14:00", "busy": False},
                {"start": "13:00", "end": "13:15", "busy": True},
            ],
            "task_ids": [a["id"], b["id"]],
        },
    )
    out = r.json()
    assert [(i["title"], i["start"], i["end"]) for i in out["items"]] == [
        ("Sketch", "13:15", "14:00")
    ]
    assert [w["title"] for w in out["left_out"]] == ["Big one"]
    bad = await authed.post("/api/day-plan/draft", json={"hours": [{"start": "9am", "end": "x"}]})
    assert bad.status_code == 422


async def test_a_calendar_that_is_not_busy_is_planned_over(authed):
    await switch_on(authed, focus_start=None, focus_end=None)
    async with get_sessionmaker()() as db:
        sub = CalendarSubscription(name="Holidays", url_secret_id=uuid.uuid4(), busy=False)
        db.add(sub)
        await db.flush()
        db.add(
            CalendarEvent(
                title="Name day",
                start_at=at(9),
                end_at=at(17),
                source=SUBSCRIPTION_SOURCE,
                external_key=external_key(sub.id, "x"),
                created_by="user",
            )
        )
        await db.commit()
    await task(authed, "Call the bank", due_date=day().isoformat())
    out = (await authed.post("/api/day-plan/draft", json={})).json()
    assert [i["start"] for i in out["items"]] == ["09:00"]
    form = (await authed.get("/api/day-plan/form")).json()
    assert form["hours"] == []  # not busy time either
    assert [e["title"] for e in form["events"]] == ["Name day"]


async def test_applying_a_draft_plans_the_day_without_a_run(authed):
    await switch_on(authed)
    a = await task(authed, "Call the bank", due_date=day().isoformat())
    b = await task(authed, "Water the plants")
    r = await authed.post(
        "/api/day-plan/draft/apply",
        json={
            "items": [
                {"task_id": a["id"], "start": "09:00", "end": "09:30"},
                {"task_id": b["id"]},
            ]
        },
    )
    assert r.status_code == 200, r.text
    plan = r.json()
    assert plan["state"] == "planned" and plan["busy"] is None
    assert [(i["title"], i["start"]) for i in plan["items"]] == [
        ("Call the bank", "09:00"),
        ("Water the plants", None),
    ]
    async with get_sessionmaker()() as db:
        assert await db.scalar(select(Run)) is None
        bank = await db.get(Task, uuid.UUID(a["id"]))
        assert bank is not None and bank.due_time == time(9, 0)
        row = await db.scalar(select(DayPlan))
        assert row is not None
        doc = await db.get(Document, row.document_id)
    text = read_doc(doc.path)
    assert "## Plan" in text and "Call the bank" in text

    # Again: a re-plan with the new draft, one line in the change log.
    r = await authed.post(
        "/api/day-plan/draft/apply",
        json={"items": [{"task_id": a["id"], "start": "10:00", "end": "10:30"}]},
    )
    assert [(i["title"], i["start"]) for i in r.json()["items"]] == [("Call the bank", "10:00")]
    text = read_doc(doc.path)
    assert text.count("Call the bank") >= 1 and "## Changes" in text
    assert "Applied a new draft. Dropped: Water the plants." in text
    assert "## Update " not in text
    missing = await authed.post(
        "/api/day-plan/draft/apply", json={"items": [{"task_id": str(uuid.uuid4())}]}
    )
    assert missing.status_code in (400, 404, 422)


async def test_a_continued_task_is_moved_not_copied(authed):
    """30 Nov: re-planning made "Polish Anemo (continued)" a second task."""
    await switch_on(authed)
    polish = await task(authed, "Polish Anemo", estimate_minutes=120)
    await authed.post(
        "/api/day-plan/draft/apply",
        json={"items": [{"task_id": polish["id"], "start": "09:00", "end": "10:30"}]},
    )
    async with get_sessionmaker()() as db:
        plan = await db.scalar(select(DayPlan))
        assert plan is not None
        result = await apply.apply_plan(
            db,
            plan,
            [
                apply.ItemIn(task_id=uuid.UUID(polish["id"]), start=time(9), end=time(10)),
                apply.ItemIn(title="Polish Anemo (continued)", start=time(14), end=time(15)),
                apply.ItemIn(title="Polish Anemo, part 3"),
            ],
            run_id=None,
            update_note="Moved things.",
        )
        assert result.created == []
        assert result.merged == ["Polish Anemo (continued)", "Polish Anemo, part 3"]
        titles = list(await db.scalars(select(Task.title)))
    assert titles.count("Polish Anemo") == 1 and len(titles) == 1


async def test_a_new_title_alone_matches_an_open_task(authed):
    await switch_on(authed)
    report = await task(authed, "Write the report")
    other = await task(authed, "Read part 1")
    await authed.post(
        "/api/day-plan/draft/apply",
        json={"items": [{"task_id": other["id"], "start": "09:00", "end": "09:30"}]},
    )
    async with get_sessionmaker()() as db:
        plan = await db.scalar(select(DayPlan))
        assert plan is not None
        result = await apply.apply_plan(
            db,
            plan,
            [
                apply.ItemIn(task_id=uuid.UUID(other["id"])),
                apply.ItemIn(title="write the report (continued)"),  # open, not in the plan
                apply.ItemIn(title="Read part 2"),  # another task: "Read part 1" isn't the base
            ],
            run_id=None,
        )
        assert result.created == ["Read part 2"]
        assert result.merged == []
        ids = set(await db.scalars(select(Task.id).where(Task.title == "Write the report")))
    assert ids == {uuid.UUID(report["id"])}


async def test_tasks_keep_an_estimate_and_a_do_date(authed):
    later = (day() + timedelta(days=2)).isoformat()
    made = await task(authed, "Thesis", estimate_minutes=90, do_date=later)
    assert (made["estimate_minutes"], made["do_date"]) == (90, later)
    r = await authed.patch(f"/api/tasks/{made['id']}", json={"estimate_minutes": 45})
    assert (r.json()["estimate_minutes"], r.json()["do_date"]) == (45, later)
    r = await authed.patch(f"/api/tasks/{made['id']}", json={"do_date": None})
    assert r.json()["do_date"] is None and r.json()["due_date"] is None
    bad = await authed.patch(f"/api/tasks/{made['id']}", json={"estimate_minutes": 0})
    assert bad.status_code == 422
