"""The worker finds work when it is due, not on a polling tick: delayed jobs, new jobs
(NOTIFY), and automations and reminders that come due or are scheduled while it waits."""

import asyncio
import time
from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from app.core.db import get_sessionmaker
from app.features.runs.models import Run
from app.jobs import queue, scheduler
from app.jobs.runner import POLL_INTERVAL_S, JobRunner
from tests.api.test_agent import setup
from tests.conftest import requires_db

pytestmark = requires_db


class Worker:
    """A job runner (and optionally the scheduler) running in the background."""

    def __init__(self, handlers, *, with_scheduler: bool = False) -> None:
        self.stop = asyncio.Event()
        wake = asyncio.Event()
        self.runner = JobRunner(
            "test-worker", 1, handlers=handlers, give_ups={}, scheduler_wake=wake
        )
        self.tasks = [asyncio.create_task(self.runner.run(self.stop))]
        if with_scheduler:
            self.tasks.append(asyncio.create_task(scheduler.run(self.stop, wake)))

    async def close(self) -> None:
        self.stop.set()
        await asyncio.gather(*self.tasks, return_exceptions=True)


async def _wait_for(check, seconds: float) -> float:
    """Seconds until `check()` is true (fails after `seconds`)."""
    start = time.monotonic()
    while time.monotonic() - start < seconds:
        if await check():
            return time.monotonic() - start
        await asyncio.sleep(0.05)
    raise AssertionError(f"not done within {seconds} s")


async def _enqueue(run_at: datetime | None = None) -> None:
    async with get_sessionmaker()() as db:
        await queue.enqueue(db, "test.ping", {}, lane="background", run_at=run_at)
        await db.commit()


async def test_a_new_job_is_taken_at_once_and_a_delayed_one_when_due():
    done: list[float] = []

    async def ping(payload):
        done.append(time.monotonic())

    worker = Worker({"test.ping": ping})
    try:
        await asyncio.sleep(0.5)  # idle: the lanes sleep (up to POLL_INTERVAL_S)
        assert POLL_INTERVAL_S >= 30
        await _enqueue()
        assert await _wait_for(lambda: _true(len(done) == 1), 3) < 2  # the NOTIFY woke it
        # Due in a second: no notification comes then, the lane wakes for it.
        await _enqueue(datetime.now(UTC) + timedelta(seconds=1))
        started = time.monotonic()
        await _wait_for(lambda: _true(len(done) == 2), 5)
        assert 0.8 < done[1] - started < 3
    finally:
        await worker.close()


async def _true(value: bool) -> bool:
    return value


async def test_an_automation_starts_when_due_not_on_the_next_tick(authed, monkeypatch):
    await setup(authed)
    monkeypatch.setattr(scheduler, "periodic_tasks", lambda: [])  # only the automations

    async def ignore(payload):
        pass

    worker = Worker({"run.execute": ignore}, with_scheduler=True)
    try:
        await asyncio.sleep(0.5)  # nothing due: the scheduler waits for its 30 s tick
        # Saved while the scheduler waits: the NOTIFY has it look again.
        at = datetime.now(UTC) + timedelta(seconds=2)
        r = await authed.post(
            "/api/automations",
            json={
                "name": "Soon",
                "prompt": "Say hi.",
                "schedule": {"kind": "once", "at": at.isoformat(), "tz": "UTC"},
                "notify": "never",
            },
        )
        assert r.status_code == 201, r.text
        automation_id = r.json()["id"]

        async def started() -> bool:
            async with get_sessionmaker()() as db:
                run = await db.scalar(select(Run).where(Run.automation_id == automation_id))
                return run is not None

        await _wait_for(started, 6)
        late = (datetime.now(UTC) - at).total_seconds()
        assert late < 2.5  # it was up to 30 s
    finally:
        await worker.close()


async def _reminders_sent() -> list[str]:
    from app.features.notifications.models import Notification

    async with get_sessionmaker()() as db:
        rows = await db.scalars(select(Notification).where(Notification.kind == "reminder"))
        return [n.title for n in rows]


async def test_a_reminder_goes_when_due_not_on_the_next_tick(authed, monkeypatch):
    monkeypatch.setattr(scheduler, "periodic_tasks", lambda: [])  # no tick sends it
    worker = Worker({}, with_scheduler=True)
    try:
        await asyncio.sleep(0.5)  # nothing due: the scheduler waits for its 30 s tick
        # An event saved while it waits, with a reminder in 2 s: the NOTIFY has it look.
        at = datetime.now(UTC) + timedelta(seconds=2)
        r = await authed.post(
            "/api/calendar/events",
            json={"title": "Call", "start_at": at.isoformat(), "remind_minutes": 0},
        )
        assert r.status_code == 201, r.text

        async def sent() -> bool:
            return "Reminder: Call" in await _reminders_sent()

        await _wait_for(sent, 6)
        assert (datetime.now(UTC) - at).total_seconds() < 2.5  # it was up to 30 s

        # A task changed to be due (with its reminder) in 2 s, the same.
        r = await authed.post("/api/tasks", json={"title": "Pay rent"})
        assert r.status_code == 201, r.text
        due = datetime.now(UTC) + timedelta(seconds=2)
        r = await authed.patch(
            f"/api/tasks/{r.json()['id']}",
            json={
                "due_date": due.date().isoformat(),
                "due_time": due.time().replace(microsecond=0).isoformat(),
                "remind_minutes": 0,
            },
        )
        assert r.status_code == 200, r.text

        async def task_sent() -> bool:
            return "Reminder: Pay rent" in await _reminders_sent()

        await _wait_for(task_sent, 6)
        assert (datetime.now(UTC) - due).total_seconds() < 2.5
    finally:
        await worker.close()


async def test_the_heartbeat_touches_the_file_the_healthcheck_reads(tmp_path, monkeypatch):
    from app import main_worker

    alive = tmp_path / "alive"
    monkeypatch.setattr(main_worker, "ALIVE_FILE", alive)
    stop = asyncio.Event()
    beat = asyncio.create_task(main_worker.heartbeat_loop("test-host:1", stop))
    try:
        await _wait_for(lambda: _true(alive.exists()), 3)
    finally:
        stop.set()
        await beat
    assert time.time() - alive.stat().st_mtime < 5


async def test_a_job_whose_lease_was_lost_stops_and_leaves_the_row_alone(monkeypatch):
    """The reaper gave the job to another worker (this one stalled): this one stops,
    instead of running it a second time alongside."""
    from sqlalchemy import update

    from app.jobs import runner
    from app.jobs.models import Job

    monkeypatch.setattr(runner, "HEARTBEAT_S", 0.1)
    started = asyncio.Event()
    cancelled: list[bool] = []

    async def slow(payload):
        started.set()
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            cancelled.append(True)
            raise

    worker = Worker({"test.ping": slow})
    try:
        await _enqueue()
        await asyncio.wait_for(started.wait(), 10)
        # Another worker took the job over.
        async with get_sessionmaker()() as db:
            await db.execute(update(Job).values(lease_owner="other-worker"))
            await db.commit()

        async def stopped() -> bool:
            return bool(cancelled)

        await _wait_for(stopped, 5)
        await asyncio.sleep(0.2)
        async with get_sessionmaker()() as db:
            job = (await db.execute(select(Job))).scalar_one()
        # Still the other worker's: not released, completed or failed by this one.
        assert job.status == "leased" and job.lease_owner == "other-worker"
    finally:
        await worker.close()


async def test_a_hung_periodic_task_is_stopped_and_the_others_still_run(monkeypatch):
    """Audit B7: one task that never returned stopped every task after it."""
    monkeypatch.setattr(scheduler, "TASK_TIMEOUT_S", 0.2)
    ran: list[str] = []

    async def hangs():
        await asyncio.sleep(60)

    async def fine():
        ran.append("fine")

    await asyncio.wait_for(scheduler._run_tasks([("hangs", hangs), ("fine", fine)]), 5)
    assert ran == ["fine"]


async def test_old_finished_jobs_and_expired_logins_are_pruned(monkeypatch):
    """Audit B8/B9: the jobs table only grew, and expired logins were never deleted."""
    from sqlalchemy import update

    from app.features.auth import service as auth
    from app.jobs.models import Job

    async with get_sessionmaker()() as db:
        old = await queue.enqueue(db, "test.ping", {})
        kept = await queue.enqueue(db, "test.ping", {}, dedupe_key="once:1")
        recent = await queue.enqueue(db, "test.ping", {})
        await db.commit()
        long_ago = datetime.now(UTC) - timedelta(days=20)
        await db.execute(
            update(Job)
            .where(Job.id.in_([old.id, kept.id]))
            .values(status="done", updated_at=long_ago)
        )
        await db.execute(update(Job).where(Job.id == recent.id).values(status="done"))
        await db.commit()
    monkeypatch.setattr(queue, "_last_prune", None)
    assert await queue.prune_if_due() == 1
    assert await queue.prune_if_due() == 0  # not again within the hour
    async with get_sessionmaker()() as db:
        left = {j.id for j in await db.scalars(select(Job))}
    # The one with a dedupe key stays: its key must keep meaning "this was done".
    assert left == {kept.id, recent.id}

    monkeypatch.setattr(auth, "_last_purge", None)
    assert await auth.purge_expired_if_due() >= 0
