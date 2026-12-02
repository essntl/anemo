"""Day plan & review end to end (docs/specs/31-day-plan.md): the form, the planning and
re-planning runs (the fake `agent` model plays the agent: it plans the picked tasks an
hour each from 09:00), the timed steps (morning, check-in, log, weekly summary) and the
history."""

import uuid
from datetime import UTC, date, datetime, time, timedelta

import pytest
from sqlalchemy import select

from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.features.automations.models import Automation
from app.features.day_plan import firings, runs
from app.features.day_plan.models import DayPlan, DayPlanItem
from app.features.documents.models import Document
from app.features.focus.models import FocusSession
from app.features.runs.models import Run
from app.features.tasks.models import Task
from app.providers.adapters.fake import FakeAdapter
from app.providers.base import Done
from app.runtime.dispatch import execute_run
from app.tools import registry
from app.tools.base import ToolContext
from app.workspace import files
from tests.api.test_agent import agent_turn, call, script
from tests.api.test_agent import setup as chat_setup
from tests.conftest import requires_db

pytestmark = requires_db


@pytest.fixture(autouse=True)
def workspace():
    root = get_settings().workspace_path
    yield root


async def setup(client, model: str = "agent", **settings) -> str:
    pid = (await client.post("/api/providers", json={"name": "F", "type": "fake"})).json()["id"]
    mid = (
        await client.post(
            "/api/models",
            json={"provider_id": pid, "model_key": model, "capabilities": {"tools": True}},
        )
    ).json()["id"]
    await client.put("/api/settings/models", json={"chat": mid})
    r = await client.put(
        "/api/settings/day_plan", json={"enabled": True, "model_id": mid, **settings}
    )
    assert r.status_code == 200, r.text
    return mid


async def task(client, title: str, **fields) -> dict:
    r = await client.post("/api/tasks", json={"title": title, **fields})
    assert r.status_code == 201, r.text
    return r.json()


async def get_task(client, task_id: str) -> dict:
    found = (await client.get("/api/tasks", params={"status": "all"})).json()
    return next(t for t in found if t["id"] == task_id)


async def today() -> date:
    return datetime.now(UTC).date()  # the tests' time zone is UTC


async def drive(client) -> dict:
    """Run the day's latest run to its end, then the plan as the widget sees it."""
    plan = (await client.get("/api/day-plan/today")).json()
    async with get_sessionmaker()() as db:
        row = await db.scalar(select(DayPlan).where(DayPlan.day == await today()))
        assert row is not None and row.run_id is not None
        run_id = row.run_id
    await execute_run(run_id)
    async with get_sessionmaker()() as db:
        run = await db.get(Run, run_id)
        assert run is not None and run.status == "completed", (run.status, run.error, plan)
    return (await client.get("/api/day-plan/today")).json()


def read_doc(path: str) -> str:
    return files.read_text(path, 1_000_000)[0]


async def plan_two(client) -> tuple[dict, dict, dict]:
    await setup(client)
    a = await task(client, "Write the report", remind_minutes=None)
    b = await task(client, "Call the bank")
    c = await task(client, "Water the plants")
    r = await client.post(
        "/api/day-plan/plan",
        json={
            "text": "School run at 8, then a quiet day.",
            "priorities": ["Report"],
            "hours": [{"start": "09:00", "end": "17:00", "busy": False}],
            "task_ids": [a["id"], b["id"], c["id"]],
        },
    )
    assert r.status_code == 202, r.text
    assert r.json()["state"] == "planning" and r.json()["busy"] == "plan"
    return a, b, c


# -- settings and the form -------------------------------------------------------------------


async def test_the_feature_is_off_until_switched_on(authed):
    shipped = (await authed.get("/api/settings")).json()["day_plan"]
    assert shipped["enabled"] is False
    assert [d["on"] for d in shipped["days"]] == [True] * 5 + [False] * 2
    plan = (await authed.get("/api/day-plan/today")).json()
    assert plan["enabled"] is False and plan["state"] == "none" and plan["items"] == []
    # Nothing goes out while it's off.
    assert await firings.fire_due(datetime.now(UTC)) == []
    bad = await authed.put("/api/settings/day_plan", json={"log_time": "7pm"})
    assert bad.status_code == 422


async def test_the_form_puts_leftovers_and_overdue_tasks_first(authed):
    day = await today()
    later = await task(authed, "Someday", due_date=(day + timedelta(days=9)).isoformat())
    late = await task(authed, "Overdue one", due_date=(day - timedelta(days=3)).isoformat())
    left = await task(authed, "Left from yesterday")
    done = await task(authed, "Finished")
    await authed.patch(f"/api/tasks/{done['id']}", json={"status": "done"})
    async with get_sessionmaker()() as db:
        plan = DayPlan(day=day - timedelta(days=1), input={}, planned_at=datetime.now(UTC))
        db.add(plan)
        await db.flush()
        db.add(DayPlanItem(plan_id=plan.id, task_id=uuid.UUID(left["id"]), position=0))
        await db.commit()
    start = datetime.combine(day, time(13, 0), UTC)
    r = await authed.post(
        "/api/calendar/events",
        json={
            "title": "Dentist",
            "start_at": start.isoformat(),
            "end_at": (start + timedelta(hours=1)).isoformat(),
        },
    )
    assert r.status_code == 201, r.text

    form = (await authed.get("/api/day-plan/form")).json()
    titles = [t["title"] for t in form["tasks"]]
    assert "Finished" not in titles
    assert set(titles[:2]) == {"Overdue one", "Left from yesterday"} and titles[-1] == "Someday"
    by_title = {t["title"]: t for t in form["tasks"]}
    assert by_title["Left from yesterday"]["leftover"] and by_title["Overdue one"]["overdue"]
    assert not by_title["Someday"]["overdue"] and later["id"] == by_title["Someday"]["id"]
    assert late["id"] == by_title["Overdue one"]["id"]
    assert form["events"] == [
        {"title": "Dentist", "start": "13:00", "end": "14:00", "all_day": False}
    ]
    assert form["hours"] == [{"start": "13:00", "end": "14:00", "busy": True}]
    assert (await authed.get("/api/day-plan/today")).json()["leftovers"] == 1


# -- planning --------------------------------------------------------------------------------


async def test_planning_schedules_the_tasks_and_writes_the_day_document(authed):
    a, b, c = await plan_two(authed)
    plan = await drive(authed)
    day = (await today()).isoformat()

    assert plan["state"] == "planned" and plan["busy"] is None
    assert [(i["title"], i["start"], i["end"]) for i in plan["items"]] == [
        ("Write the report", "09:00", "10:00"),
        ("Call the bank", "10:00", "11:00"),
        ("Water the plants", None, None),
    ]
    # Each item carries its task's reminder (the Island shows "Next" from then on).
    assert [i["remind_minutes"] for i in plan["items"]] == [5, 5, None]
    report = await get_task(authed, a["id"])
    assert (report["due_date"], report["due_time"], report["remind_minutes"]) == (
        day,
        "09:00:00",
        5,
    )
    plants = await get_task(authed, c["id"])
    assert plants["due_date"] == day and plants["due_time"] is None
    assert plants["remind_minutes"] is None
    assert plan["midpoint"].startswith(f"{day}T10:00")

    # The day document, with its properties and sections.
    async with get_sessionmaker()() as db:
        doc = await db.get(Document, uuid.UUID(plan["document_id"]))
        assert doc is not None and doc.path == f"documents/plans/{day}.md"
    text = read_doc(doc.path)
    assert text.startswith(f"---\ntype: day-plan\ndate: {day}\n---\n")
    assert "## Input" in text and "School run at 8" in text and "1. Report" in text
    assert (
        "## Plan" in text and f"- 09:00–10:00 · [Write the report](/tasks?task={a['id']})" in text
    )
    assert f"### To do\n\n- [Water the plants](/tasks?task={c['id']})" in text
    props = (await authed.get(f"/api/documents/{doc.id}")).json()
    assert props["properties"]["type"] == "day-plan"

    # The changes are the automation run's, in the activity log (so they can be undone).
    changes = (await authed.get("/api/activity", params={"object_id": a["id"]})).json()["items"]
    changed = changes[0]
    assert changed["action"] == "changed" and changed["actor"]["kind"] == "automation"
    assert "due_time" in changed["fields"]
    undo = await authed.post(f"/api/activity/{changed['id']}/undo")
    assert undo.status_code == 200, undo.text
    assert (await get_task(authed, a["id"]))["due_date"] is None

    # Planned once: the form is not sent again.
    again = await authed.post("/api/day-plan/plan", json={"task_ids": []})
    assert again.status_code == 409 and again.json()["error"]["code"] == "day_planned"
    del b


async def test_the_runs_are_automation_runs_with_a_fixed_tool_list(authed):
    await plan_two(authed)
    async with get_sessionmaker()() as db:
        automation = await db.scalar(select(Automation).where(Automation.created_by == "dp.plan"))
        assert automation is not None
        # Someone widens it on the Automations page...
        automation.tool_allowlist = ["run_shell", "set_day_plan"]
        automation.on_ask = "pause"
        await db.commit()
        automation_id = automation.id
    # ...it is put back before the next run.
    await drive(authed)
    await authed.post("/api/day-plan/replan", json={"text": "The bank is closed."})
    async with get_sessionmaker()() as db:
        automation = await db.get(Automation, automation_id)
        assert automation is not None
        assert automation.tool_allowlist == runs.tools_for("dp.plan")
        assert automation.on_ask == "deny" and automation.notify == "never"
        assert automation.enabled is False and automation.next_run_at is None
        run = await db.scalar(
            select(Run).where(Run.automation_id == automation_id).order_by(Run.created_at.desc())
        )
        assert run is not None and run.options["day_plan"]["kind"] == "replan"
    # Not by hand.
    r = await authed.post(f"/api/automations/{automation_id}/run")
    assert r.status_code == 409 and r.json()["error"]["code"] == "automation_builtin"
    # Its usage is counted with the other automations'.
    assert (await authed.get(f"/api/automations/{automation_id}/runs")).status_code == 200


async def test_the_planning_tools_refuse_any_other_run(authed):
    cid = await chat_setup(authed)
    script("plan it", [call("set_day_plan", items=[]), Done("tool_use")], [Done("end")])
    await agent_turn(authed, cid, "plan it")
    # Not even offered to a chat's agent, and a call anyway changes nothing.
    offered = {t.name for t in FakeAdapter.requests[-1].tools or []}
    assert "set_day_plan" not in offered and "list_tasks" in offered
    assert (await authed.get("/api/day-plan/today")).json()["state"] == "none"
    tool = registry.get("set_day_plan")
    assert tool is not None
    result = await tool.run(tool.Input(items=[]), ToolContext(run_id=uuid.uuid4(), emit=_emit))
    assert result.is_error and "only works in Day plan's own runs" in result.content


async def _emit(kind: str, data: dict) -> None:
    return None


# -- during the day --------------------------------------------------------------------------


async def test_a_replan_moves_drops_and_logs_the_change(authed):
    a, b, c = await plan_two(authed)
    await drive(authed)
    original_due = (await today() + timedelta(days=4)).isoformat()
    async with get_sessionmaker()() as db:
        # "Call the bank" had a due date before the plan took it.
        item = await db.scalar(select(DayPlanItem).where(DayPlanItem.task_id == uuid.UUID(b["id"])))
        assert item is not None
        item.before = {"due_date": original_due, "due_time": None, "remind_minutes": 15}
        await db.commit()
    await authed.patch(f"/api/tasks/{a['id']}", json={"status": "done"})
    # The fake re-plan keeps only "Water the plants" (open, and listed as · open last).
    r = await authed.post("/api/day-plan/replan", json={"text": "The bank is closed today."})
    assert r.status_code == 202 and r.json()["busy"] == "replan"
    plan = await drive(authed)

    titles = [i["title"] for i in plan["items"]]
    assert "Call the bank" not in titles  # dropped from today...
    assert "Write the report" in titles  # ...the finished one stays
    bank = await get_task(authed, b["id"])
    assert (bank["due_date"], bank["remind_minutes"]) == (original_due, 15)  # ...and back
    async with get_sessionmaker()() as db:
        row = await db.scalar(select(DayPlan))
        assert row is not None and row.updates == 1
        doc = await db.get(Document, row.document_id)
    text = read_doc(doc.path)
    # One current timeline, and a line in the change log (spec 33 §5.3).
    assert "## Update " not in text and text.count("## Plan") == 1
    assert text.index("## Plan") < text.index("## Changes")
    assert " · The bank is closed today. Dropped: Call the bank." in text
    timeline = text.split("## Plan")[1].split("## Changes")[0]
    assert "Call the bank" not in timeline and "Write the report" in timeline
    # The midpoint follows: only "Write the report" (09:00-10:00) is timed now.
    assert plan["midpoint"].startswith(f"{await today()}T09:30")
    del c


async def test_replan_needs_a_plan_and_one_run_at_a_time(authed):
    await setup(authed)
    r = await authed.post("/api/day-plan/replan", json={"text": "x"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "day_not_planned"
    await plan_two_again(authed)
    r = await authed.post("/api/day-plan/replan", json={"text": "x"})
    assert r.status_code == 409  # still planning


async def plan_two_again(client) -> None:
    t = await task(client, "One more")
    r = await client.post("/api/day-plan/plan", json={"task_ids": [t["id"]]})
    assert r.status_code == 202, r.text


async def _set_planned_at(moment: datetime) -> None:
    async with get_sessionmaker()() as db:
        plan = await db.scalar(select(DayPlan))
        assert plan is not None
        plan.planned_at = moment
        await db.commit()


async def notes(client) -> list[dict]:
    return (await client.get("/api/notifications")).json()


async def test_the_check_in_goes_once_at_the_midpoint_and_follows_changes(authed):
    await plan_two(authed)
    await drive(authed)
    day = await today()
    await _set_planned_at(datetime.combine(day, time(7, 0), UTC))
    before = len(await notes(authed))
    # The midpoint of 09:00-11:00 is 10:00: not yet at 09:59.
    assert "checkin" not in await firings.fire_due(datetime.combine(day, time(9, 59), UTC))
    # A later plan moves it: one more task until 15:00 (as a re-plan would).
    async with get_sessionmaker()() as db:
        item = await db.scalar(select(DayPlanItem).where(DayPlanItem.start_time.is_(None)))
        assert item is not None
        item.start_time, item.end_time = time(14, 0), time(15, 0)
        await db.commit()
    assert "checkin" not in await firings.fire_due(datetime.combine(day, time(10, 0), UTC))
    at_noon = datetime.combine(day, time(12, 0), UTC)
    assert "checkin" in await firings.fire_due(at_noon)
    assert "checkin" not in await firings.fire_due(at_noon + timedelta(minutes=1))  # once
    after = await notes(authed)
    assert len(after) == before + 1
    note = after[0]
    assert note["title"] == "Midday check-in" and note["link"] == "/home?plan=replan"
    assert "Done 0 of 3." in note["body"] and "Write the report" in note["body"]
    assert (await authed.get("/api/day-plan/today")).json()["checkin_sent_at"] is not None


async def test_a_plan_made_after_its_midpoint_does_not_check_in(authed):
    await plan_two(authed)
    await drive(authed)
    day = await today()
    await _set_planned_at(datetime.combine(day, time(10, 30), UTC))
    assert await firings.fire_due(datetime.combine(day, time(10, 31), UTC)) == []


async def test_the_morning_notification_goes_once_on_days_that_are_on(authed):
    day = await today()
    days = [{"on": i == day.weekday(), "time": "07:30"} for i in range(7)]
    await setup(authed, days=days)
    at = datetime.combine(day, time(7, 30), UTC)
    assert await firings.fire_due(at - timedelta(minutes=1)) == []
    assert await firings.fire_due(at) == ["morning"]
    assert await firings.fire_due(at + timedelta(minutes=1)) == []
    [note] = await notes(authed)
    assert note["title"] == "Plan your day" and note["link"] == "/home?plan=form"
    # No model ran.
    async with get_sessionmaker()() as db:
        assert await db.scalar(select(Run)) is None


async def test_no_morning_notification_on_an_off_day_or_once_planned(authed):
    day = await today()
    days = [{"on": i != day.weekday(), "time": "07:30"} for i in range(7)]
    await setup(authed, days=days)
    at = datetime.combine(day, time(7, 30), UTC)
    assert await firings.fire_due(at) == []
    # An off day can still be planned by hand.
    t = await task(authed, "Weekend chore")
    r = await authed.post("/api/day-plan/plan", json={"task_ids": [t["id"]]})
    assert r.status_code == 202
    assert (await authed.get("/api/day-plan/today")).json()["day_on"] is False


# -- the evening -----------------------------------------------------------------------------


async def test_the_evening_log_and_the_note(authed):
    a, b, c = await plan_two(authed)
    await drive(authed)
    day = await today()
    extra = await task(authed, "Unplanned errand")
    await authed.patch(f"/api/tasks/{a['id']}", json={"status": "done"})
    await authed.patch(f"/api/tasks/{extra['id']}", json={"status": "done"})
    async with get_sessionmaker()() as db:
        start = datetime.combine(day, time(9, 0), UTC)
        for minutes, task_id in ((25, a["id"]), (20, a["id"]), (15, None)):
            db.add(
                FocusSession(
                    started_at=start,
                    ended_at=start + timedelta(minutes=minutes),
                    minutes=minutes,
                    phase="focus",
                    task_id=uuid.UUID(task_id) if task_id else None,
                )
            )
        await db.commit()
    # A note waits for the log in the widget, but the API takes it any time.
    log_at = datetime.combine(day, time(22, 0), UTC)
    assert await firings.fire_due(log_at) == ["log"]
    assert await firings.fire_due(log_at) == []  # once
    plan = await drive(authed)
    assert plan["log_at"] is not None
    async with get_sessionmaker()() as db:
        doc = await db.get(Document, uuid.UUID(plan["document_id"]))
    text = read_doc(doc.path)
    log = text.split("## Log", 1)[1]
    assert f"**Done** (1)\n\n- [Write the report](/tasks?task={a['id']}) · 45 min focus" in log
    assert f"- [Call the bank](/tasks?task={b['id']})" in log.split("**Not done** (2)")[1]
    assert "**Extra** (1)" in log and "Unplanned errand" in log
    assert "**Totals**: 1 of 3 planned tasks done · 60 min focus" in log
    assert "A fake day." in log
    # Nothing was moved: open tasks keep today's date.
    assert (await get_task(authed, b["id"]))["due_date"] == day.isoformat()

    r = await authed.post("/api/day-plan/note", json={"text": "Tired but fine."})
    assert r.status_code == 200 and r.json()["note_at"] is not None
    text = read_doc(doc.path)
    assert text.rstrip().endswith("## Note\n\nTired but fine.")
    del c


async def test_no_log_without_a_plan_and_the_facts_without_a_model_while_paused(authed):
    await setup(authed)
    day = await today()
    assert await firings.fire_due(datetime.combine(day, time(22, 0), UTC)) == []
    await plan_two_again(authed)
    await drive(authed)
    await authed.put("/api/settings/automations", json={"paused": True})
    assert await firings.fire_due(datetime.combine(day, time(22, 0), UTC)) == ["log-facts"]
    plan = (await authed.get("/api/day-plan/today")).json()
    assert plan["log_at"] is not None
    async with get_sessionmaker()() as db:
        doc = await db.get(Document, uuid.UUID(plan["document_id"]))
        # No model ran for it.
        log_runs = await db.scalars(select(Run).where(Run.request.like("Write the evening log%")))
        assert list(log_runs) == []
    text = read_doc(doc.path).split("## Log", 1)[1]
    assert "**Totals**: 0 of 1 planned tasks done" in text
    assert "_No comment from the assistant: automations are paused._" in text


async def test_a_log_run_that_writes_nothing_still_leaves_the_facts(authed):
    await plan_two(authed)
    await drive(authed)
    day = await today()
    # The log's run uses a model that answers without calling its tool.
    mid = await setup(authed, model="scripted")
    assert mid
    assert await firings.fire_due(datetime.combine(day, time(22, 0), UTC)) == ["log"]
    plan = await drive(authed)
    assert plan["log_at"] is None  # the run wrote nothing...
    assert "log-facts" in await firings.fire_due(datetime.combine(day, time(22, 1), UTC))
    plan = (await authed.get("/api/day-plan/today")).json()
    assert plan["log_at"] is not None  # ...so the facts went in after it
    async with get_sessionmaker()() as db:
        doc = await db.get(Document, uuid.UUID(plan["document_id"]))
    log = read_doc(doc.path).split("## Log", 1)[1]
    assert "**Done** (0)" in log and "**Totals**: 0 of 3 planned tasks done" in log
    assert "_No comment from the assistant: the run ended without writing it._" in log
    # Once only.
    assert "log-facts" not in await firings.fire_due(datetime.combine(day, time(22, 2), UTC))


# -- looking back ----------------------------------------------------------------------------


async def _past_plan(day: date, done: int, open_: int, titles: list[str] | None = None) -> None:
    async with get_sessionmaker()() as db:
        plan = DayPlan(day=day, input={}, planned_at=datetime.combine(day, time(8), UTC))
        db.add(plan)
        await db.flush()
        names = titles or [f"Task {day} {i}" for i in range(done + open_)]
        for i, title in enumerate(names):
            found = await db.scalar(select(Task).where(Task.title == title))
            if found is None:
                found = Task(title=title, status="todo")
                db.add(found)
                await db.flush()
            if i < done:
                found.status = "done"
                found.completed_at = datetime.combine(day, time(12), UTC)
            db.add(DayPlanItem(plan_id=plan.id, task_id=found.id, position=i))
        await db.commit()


async def test_history_counts_from_the_database(authed):
    await setup(authed, days=[{"on": True, "time": "08:00"}] * 7)
    day = await today()
    first = day.replace(day=1)
    await _past_plan(first, done=2, open_=1)
    if day > first:
        await _past_plan(first + timedelta(days=1), done=0, open_=1)
    async with get_sessionmaker()() as db:
        start = datetime.combine(first, time(9), UTC)
        db.add(FocusSession(started_at=start, ended_at=start, minutes=50, phase="focus"))
        db.add(FocusSession(started_at=start, ended_at=start, minutes=5, phase="short_break"))
        await db.commit()
    r = await authed.get("/api/day-plan/history", params={"month": f"{first:%Y-%m}"})
    assert r.status_code == 200, r.text
    out = r.json()
    by_day = {d["day"]: d for d in out["days"]}
    assert len(out["days"]) >= 28
    one = by_day[first.isoformat()]
    assert (one["planned"], one["done"], one["focus_minutes"]) == (3, 2, 50)
    week = next(w for w in out["weeks"] if w["start"] <= first.isoformat())
    assert week["days_planned"] >= 1 and week["focus_minutes"] >= 50
    assert out["longest_streak"] == (2 if day > first else 1)
    assert by_day[first.isoformat()]["on"] is True
    bad = await authed.get("/api/day-plan/history", params={"month": "2026-13"})
    assert bad.status_code in (400, 422)


async def test_history_lists_no_future_weeks(authed):
    await setup(authed)
    day = await today()
    monday = day - timedelta(days=day.weekday())
    out = (await authed.get("/api/day-plan/history", params={"month": f"{day:%Y-%m}"})).json()
    starts = [w["start"] for w in out["weeks"]]
    # Up to and including the current week, nothing after it.
    assert starts and starts[-1] == monday.isoformat()
    assert all(s <= monday.isoformat() for s in starts)
    later = day.replace(day=1) + timedelta(days=70)  # two months on: its weeks are all ahead
    ahead = (await authed.get("/api/day-plan/history", params={"month": f"{later:%Y-%m}"})).json()
    assert ahead["weeks"] == []
    assert len(ahead["days"]) >= 28


async def test_the_weekly_summary_on_sunday(authed):
    await setup(authed)
    sunday = await today() - timedelta(days=(await today()).weekday() + 1)  # last Sunday
    monday = sunday - timedelta(days=6)
    # "Taxes" is left open on two plans: pushed repeatedly.
    await _past_plan(monday, done=1, open_=1, titles=["Gym", "Taxes"])
    await _past_plan(monday + timedelta(days=1), done=0, open_=1, titles=["Taxes"])
    at = datetime.combine(sunday, time(20, 0), UTC)
    assert await firings.fire_due(at - timedelta(minutes=1)) == []
    assert await firings.fire_due(at) == ["week"]
    assert await firings.fire_due(at) == []
    async with get_sessionmaker()() as db:
        run = await db.scalar(select(Run).order_by(Run.created_at.desc()))
        assert run is not None and run.options["day_plan"]["kind"] == "week"
        automation = await db.get(Automation, run.automation_id)
        assert automation is not None and automation.created_by == "dp.week"
    await execute_run(run.id)
    year, week, _ = sunday.isocalendar()
    path = f"documents/plans/weekly/{year}-W{week:02d}.md"
    text = read_doc(path)
    assert text.startswith("---\ntype: week-review\n")
    assert "- Days planned: 2 of 7" in text and "- Done vs. planned: 1 of 3 tasks" in text
    assert "Taxes" in text.split("## Pushed repeatedly")[1] and "unfinished on 2 plans" in text
    assert "## Observation\n\nA fake observation." in text
    [note] = await notes(authed)
    assert note["title"] == f"Your week {year}-W{week:02d}"
    assert note["link"].startswith("/documents/")


async def test_a_weekly_summary_without_a_model_while_paused(authed):
    await setup(authed)
    sunday = await today() - timedelta(days=(await today()).weekday() + 1)
    await _past_plan(sunday - timedelta(days=6), done=1, open_=1, titles=["Gym", "Taxes"])
    await authed.put("/api/settings/automations", json={"paused": True})
    assert await firings.fire_due(datetime.combine(sunday, time(20, 0), UTC)) == ["week-facts"]
    year, week, _ = sunday.isocalendar()
    text = read_doc(f"documents/plans/weekly/{year}-W{week:02d}.md")
    assert "- Done vs. planned: 1 of 2 tasks" in text
    assert "## Observation\n\n_No observation from the assistant: automations are paused._" in text
    [note] = await notes(authed)
    assert note["title"] == f"Your week {year}-W{week:02d}"


# -- one-off changes (date overrides) ----------------------------------------------------------


async def test_overrides_are_added_listed_refused_when_they_overlap_and_removed(authed):
    await setup(authed)
    day = await today()
    later = (day + timedelta(days=2)).isoformat()
    r = await authed.post("/api/day-plan/overrides", json={"start": later, "time": "09:30"})
    assert r.status_code == 201, r.text
    one = r.json()
    assert (one["start"], one["end"], one["time"]) == (later, later, "09:30")
    skip = {
        "start": (day + timedelta(days=5)).isoformat(),
        "end": (day + timedelta(days=8)).isoformat(),
    }
    r = await authed.post("/api/day-plan/overrides", json=skip)
    assert r.status_code == 201 and r.json()["time"] is None
    # Overlaps are refused; so are past days and a range that ends before it starts.
    overlap = {"start": (day + timedelta(days=7)).isoformat()}
    r = await authed.post("/api/day-plan/overrides", json=overlap)
    assert r.status_code == 409 and r.json()["error"]["code"] == "override_overlap"
    past = {
        "start": (day - timedelta(days=3)).isoformat(),
        "end": (day - timedelta(days=1)).isoformat(),
    }
    assert (await authed.post("/api/day-plan/overrides", json=past)).json()["error"][
        "code"
    ] == "override_past"
    back = {"start": later, "end": day.isoformat()}
    assert (await authed.post("/api/day-plan/overrides", json=back)).json()["error"][
        "code"
    ] == "override_range"
    bad = await authed.post("/api/day-plan/overrides", json={"start": later, "time": "9h"})
    assert bad.status_code == 422
    listed = (await authed.get("/api/day-plan/overrides")).json()
    assert [o["start"] for o in listed] == [later, skip["start"]]
    assert (await authed.delete(f"/api/day-plan/overrides/{one['id']}")).status_code == 204
    assert len((await authed.get("/api/day-plan/overrides")).json()) == 1
    assert (await authed.delete(f"/api/day-plan/overrides/{one['id']}")).status_code == 404


async def test_the_morning_prompt_follows_the_changes(authed):
    day = await today()
    # Today's weekday is off in the weekly times...
    await setup(authed, days=[{"on": i != day.weekday(), "time": "07:30"} for i in range(7)])
    assert (await authed.get("/api/day-plan/today")).json()["day_on"] is False
    # ...but this date gets a prompt at 10:15.
    r = await authed.post(
        "/api/day-plan/overrides", json={"start": day.isoformat(), "time": "10:15"}
    )
    assert r.status_code == 201
    plan = (await authed.get("/api/day-plan/today")).json()
    assert plan["day_on"] is True
    assert await firings.fire_due(datetime.combine(day, time(7, 30), UTC)) == []
    assert await firings.fire_due(datetime.combine(day, time(10, 15), UTC)) == ["morning"]


async def test_a_skipped_day_gets_no_prompt_and_the_next_prompt_says_when(authed):
    day = await today()
    await setup(authed, days=[{"on": True, "time": "07:30"}] * 7)
    r = await authed.post("/api/day-plan/overrides", json={"start": day.isoformat()})
    assert r.status_code == 201
    assert await firings.fire_due(datetime.combine(day, time(7, 30), UTC)) == []
    plan = (await authed.get("/api/day-plan/today")).json()
    assert plan["day_on"] is False
    tomorrow = (day + timedelta(days=1)).isoformat()
    assert plan["next_prompt"].startswith(f"{tomorrow}T07:30")
    # Off: no next prompt at all.
    await authed.put("/api/settings/day_plan", json={"enabled": False})
    assert (await authed.get("/api/day-plan/today")).json()["next_prompt"] is None
