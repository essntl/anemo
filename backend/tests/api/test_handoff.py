"""Hand a task to Anemo (docs/specs/40-handoff.md): a background run with the task as its
brief; the task shows it, and when it ends the chat is linked and the task waits for review."""

import uuid

from sqlalchemy import select

from app.core.db import get_sessionmaker
from app.features.notifications.models import Notification
from app.features.runs.models import Run
from app.runtime.dispatch import execute_run
from tests.api.test_day_plan import get_task, setup, task
from tests.conftest import requires_db

pytestmark = requires_db


async def test_a_handed_task_runs_and_comes_back_for_review(authed):
    await setup(authed)
    made = await task(
        authed,
        "Draft the offsite agenda",
        description="Three sessions, lunch at 12.",
        checklist=[{"text": "Ask Ola for the room", "done": False}],
    )
    assert (await authed.get(f"/api/tasks/{made['id']}/handoff")).json() is None

    r = await authed.post(f"/api/tasks/{made['id']}/handoff")
    assert r.status_code == 201, r.text
    started = r.json()
    assert started["status"] == "queued" and started["waiting_for_you"] is False
    again = await authed.post(f"/api/tasks/{made['id']}/handoff")
    assert again.status_code == 409 and again.json()["error"]["code"] == "handoff_running"
    assert (await get_task(authed, made["id"]))["status"] == "in_progress"

    async with get_sessionmaker()() as db:
        run = await db.get(Run, uuid.UUID(started["run_id"]))
        assert run is not None
        assert "Work on this task: Draft the offsite agenda" in run.request
        assert (
            "Three sessions, lunch at 12." in run.request
            and "- [ ] Ask Ola for the room" in run.request
        )
    await execute_run(uuid.UUID(started["run_id"]))

    state = (await authed.get(f"/api/tasks/{made['id']}/handoff")).json()
    assert state["status"] == "completed" and state["ended_at"]
    after = await get_task(authed, made["id"])
    assert after["status"] == "waiting"  # for your review
    links = (await authed.get(f"/api/links/task/{made['id']}")).json()["links"]
    assert [c["id"] for c in links["chat"]] == [started["conversation_id"]]
    async with get_sessionmaker()() as db:
        note = await db.scalar(
            select(Notification).where(Notification.link == f"/tasks?task={made['id']}")
        )
    assert note is not None and note.title == "Anemo finished: Draft the offsite agenda"


async def test_a_finished_or_missing_task_cannot_be_handed(authed):
    await setup(authed)
    done = await task(authed, "Old thing", status="done")
    r = await authed.post(f"/api/tasks/{done['id']}/handoff")
    assert r.status_code == 409 and r.json()["error"]["code"] == "task_finished"
    assert (await authed.post(f"/api/tasks/{uuid.uuid4()}/handoff")).status_code == 404
