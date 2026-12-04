"""Worker-side job execution loop.

One claim loop per lane, each with its own concurrency limit, so background work
(automations, indexing) can never block interactive chat/agent turns. Workers
wake instantly on Postgres NOTIFY; an idle lane otherwise sleeps until its next
delayed job or retry is due, and looks again at least every POLL_INTERVAL_S in case a
notification was missed.
"""

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

import asyncpg

from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.jobs import queue
from app.jobs.models import Job

log = logging.getLogger("worker.jobs")

Handler = Callable[[dict[str, Any]], Awaitable[None]]
# Called once a job has failed for good (no retry left), to clean up after it.
GiveUp = Callable[[dict[str, Any]], Awaitable[None]]

# The longest an idle lane sleeps without a notification (was 5 s, when lanes polled:
# 24 claim transactions a minute on an idle worker).
POLL_INTERVAL_S = 60.0
# Not sooner than this after a miss, so a job due "now" by another clock can't spin.
MIN_WAIT_S = 0.05
HEARTBEAT_S = 10.0
REAP_INTERVAL_S = 30.0


def default_handlers() -> dict[str, Handler]:
    from app.runtime.chat import generate_title
    from app.runtime.dispatch import execute_run

    async def run_execute(payload: dict[str, Any]) -> None:
        await execute_run(uuid.UUID(payload["run_id"]))

    async def conversation_title(payload: dict[str, Any]) -> None:
        await generate_title(uuid.UUID(payload["conversation_id"]))

    async def memory_extract(payload: dict[str, Any]) -> None:
        from app.features.memory import extraction

        await extraction.extract(uuid.UUID(payload["conversation_id"]), int(payload["upto_seq"]))

    async def memory_reindex(payload: dict[str, Any]) -> None:
        from app.features.memory import service as memory

        await memory.reindex_all()

    async def calendar_subscription_fetch(payload: dict[str, Any]) -> None:
        from app.features.calendar import subscriptions

        await subscriptions.fetch(uuid.UUID(payload["id"]))

    async def document_index(payload: dict[str, Any]) -> None:
        from app.core.db import get_sessionmaker as sessionmaker
        from app.features.documents import service as documents

        async with sessionmaker()() as db:
            await documents.index_document(db, uuid.UUID(payload["document_id"]))

    async def sketch_transcribe(payload: dict[str, Any]) -> None:
        from app.core.db import get_sessionmaker as sessionmaker
        from app.features.documents import sketch_transcribe as transcription

        async with sessionmaker()() as db:
            await transcription.run(db, payload)

    async def code_messages(payload: dict[str, Any]) -> None:
        from app.features.code_sessions import messages as code_messages_service

        await code_messages_service.run_job(uuid.UUID(payload["thread_id"]))

    async def code_title(payload: dict[str, Any]) -> None:
        from app.features.code_sessions import ingest as code_ingest
        from app.features.code_sessions import titles as code_titles

        job_id = uuid.UUID(payload["job_id"])
        if await code_titles.write(job_id):
            await code_ingest.publish_job(job_id)

    async def code_titles_backfill(payload: dict[str, Any]) -> None:
        from app.features.code_sessions import ingest as code_ingest
        from app.features.code_sessions import titles as code_titles

        for job_id in await code_titles.backfill():
            await code_ingest.publish_job(job_id)

    async def code_continue(payload: dict[str, Any]) -> None:
        from app.features.code_sessions import autocontinue

        await autocontinue.run(uuid.UUID(payload["job_id"]))

    async def notify_deliver(payload: dict[str, Any]) -> None:
        from app.features.notifications import service as notifications

        await notifications.deliver(uuid.UUID(payload["delivery_id"]))

    async def automation_retry(payload: dict[str, Any]) -> None:
        from app.features.automations import service as automations

        failed = payload.get("run_id")  # the run that failed (older jobs don't say)
        await automations.retry_run(
            uuid.UUID(payload["automation_id"]),
            int(payload["retry"]),
            uuid.UUID(failed) if failed else None,
        )

    async def automation_check(payload: dict[str, Any]) -> None:
        from app.features.automations import change_check

        await change_check.run_check(uuid.UUID(payload["automation_id"]))

    async def automation_delete(payload: dict[str, Any]) -> None:
        from app.features.automations import removal

        await removal.delete_with_runs(uuid.UUID(payload["automation_id"]))

    async def mcp_refresh(payload: dict[str, Any]) -> None:
        from app.features.mcp import service as mcp

        await mcp.refresh(uuid.UUID(payload["server_id"]))

    async def capture_save(payload: dict[str, Any]) -> None:
        from app.features.capture import service as capture

        await capture.run(str(payload["capture_id"]), payload["body"])

    async def research_writeup(payload: dict[str, Any]) -> None:
        from app.runtime import research_writeup

        await research_writeup.run(uuid.UUID(payload["session_id"]), str(payload["format"]))

    async def chats_index(payload: dict[str, Any]) -> None:
        from app.features.conversations import recall

        await recall.index_job(uuid.UUID(payload["conversation_id"]))

    async def triggers_dispatch(payload: dict[str, Any]) -> None:
        from app.features.triggers import dispatch

        await dispatch.dispatch()

    async def daily_brief_run(payload: dict[str, Any]) -> None:
        from app.features.daily_brief import runner as daily_brief_runner

        await daily_brief_runner.execute(
            uuid.UUID(payload["brief_id"]),
            send_notification=bool(payload.get("notify", False)),
        )

    return {
        "triggers.dispatch": triggers_dispatch,
        "daily_brief.run": daily_brief_run,
        "automation.retry": automation_retry,
        "automation.check": automation_check,
        "automation.delete": automation_delete,
        "capture.save": capture_save,
        "research.writeup": research_writeup,
        "mcp.refresh": mcp_refresh,
        "notify.deliver": notify_deliver,
        "code.messages": code_messages,
        "code.continue": code_continue,
        "code.title": code_title,
        "code.titles": code_titles_backfill,
        "document.index": document_index,
        "calendar.subscription_fetch": calendar_subscription_fetch,
        "chats.index": chats_index,
        "sketch.transcribe": sketch_transcribe,
        "run.execute": run_execute,
        "conversation.title": conversation_title,
        "memory.extract": memory_extract,
        "memory.reindex": memory_reindex,
    }


def default_give_ups() -> dict[str, GiveUp]:
    from app.runtime.dispatch import give_up_run

    async def run_execute(payload: dict[str, Any]) -> None:
        # Otherwise the run would stay "running" forever (refactor/BUGS.md core-B1).
        await give_up_run(uuid.UUID(payload["run_id"]))

    async def chats_index(payload: dict[str, Any]) -> None:
        from app.features.conversations import recall

        # Otherwise the chat would stay claimed, never embedded (until its next message).
        await recall.give_up_index(uuid.UUID(payload["conversation_id"]))

    async def daily_brief_run(payload: dict[str, Any]) -> None:
        from app.features.daily_brief import runner as daily_brief_runner

        await daily_brief_runner.give_up(uuid.UUID(payload["brief_id"]))

    return {
        "run.execute": run_execute,
        "chats.index": chats_index,
        "daily_brief.run": daily_brief_run,
    }


def _until(due: datetime | None) -> float:
    """Seconds to sleep until `due` (a job's run_at), at most POLL_INTERVAL_S."""
    if due is None:
        return POLL_INTERVAL_S
    return min(POLL_INTERVAL_S, max(MIN_WAIT_S, (due - datetime.now(UTC)).total_seconds()))


class JobRunner:
    def __init__(
        self,
        worker_id: str,
        concurrency: int,
        handlers: dict[str, Handler] | None = None,
        give_ups: dict[str, GiveUp] | None = None,
        scheduler_wake: asyncio.Event | None = None,
    ) -> None:
        self.worker_id = worker_id
        self.handlers = handlers or default_handlers()
        self.give_ups = default_give_ups() if give_ups is None else give_ups
        self.limits = {"interactive": max(1, concurrency), "background": max(1, concurrency // 2)}
        self.wakeups = {lane: asyncio.Event() for lane in self.limits}
        self.running: set[asyncio.Task[None]] = set()
        # Set when an automation's run time changed (the scheduler waits on it).
        self.scheduler_wake = scheduler_wake

    async def run(self, stop: asyncio.Event) -> None:
        loops = [asyncio.create_task(self._lane_loop(lane, stop)) for lane in self.limits]
        loops.append(asyncio.create_task(self._listen(stop)))
        loops.append(asyncio.create_task(self._reaper(stop)))
        await stop.wait()
        for task in loops:
            task.cancel()
        await asyncio.gather(*loops, return_exceptions=True)
        await self._shutdown_running()

    # -- claiming ------------------------------------------------------------

    async def _lane_loop(self, lane: str, stop: asyncio.Event) -> None:
        slots = asyncio.Semaphore(self.limits[lane])
        while not stop.is_set():
            await slots.acquire()
            wait = POLL_INTERVAL_S
            # Cleared before claiming: a job added meanwhile wakes the wait below.
            self.wakeups[lane].clear()
            try:
                async with get_sessionmaker()() as db:
                    job = await queue.claim(db, self.worker_id, [lane])
                    if job is None:
                        wait = _until(await queue.next_due(db, [lane]))
            except Exception:  # noqa: BLE001 - DB hiccup: back off and keep going
                log.warning("claim failed", exc_info=True)
                job, wait = None, POLL_INTERVAL_S
            if job is None:
                slots.release()
                try:
                    await asyncio.wait_for(self.wakeups[lane].wait(), timeout=wait)
                except TimeoutError:
                    pass
                continue
            task = asyncio.create_task(self._execute(job))
            self.running.add(task)

            def on_done(
                t: asyncio.Task[None], slots: asyncio.Semaphore = slots, lane: str = lane
            ) -> None:
                self.running.discard(t)
                slots.release()
                # A failed job may be due again soon (its retry): look again.
                self.wakeups[lane].set()

            task.add_done_callback(on_done)

    async def _listen(self, stop: asyncio.Event) -> None:
        """LISTEN for new-job notifications; reconnects if the DB goes away."""
        dsn = get_settings().database_url.replace("postgresql+asyncpg://", "postgresql://")

        def on_notify(*args: Any) -> None:
            lane = args[3] if len(args) > 3 else ""
            for name, event in self.wakeups.items():
                if not lane or lane == name:
                    event.set()

        def on_schedule(*args: Any) -> None:
            if self.scheduler_wake is not None:
                self.scheduler_wake.set()

        while not stop.is_set():
            conn: asyncpg.Connection | None = None
            try:
                conn = await asyncpg.connect(dsn)
                await conn.add_listener(queue.NOTIFY_CHANNEL, on_notify)
                await conn.add_listener(queue.SCHEDULER_CHANNEL, on_schedule)
                # What was notified while not listening is not heard: look now.
                on_notify()
                on_schedule()
                await stop.wait()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                log.warning("job listener disconnected; retrying", exc_info=True)
                await asyncio.sleep(5)
            finally:
                if conn is not None:
                    await conn.close()

    async def _reaper(self, stop: asyncio.Event) -> None:
        while not stop.is_set():
            try:
                async with get_sessionmaker()() as db:
                    reaped = await queue.reap_expired(db)
                if reaped:
                    log.warning(
                        "requeued jobs with expired leases",
                        extra={"ctx": {"jobs": [str(j.id) for j in reaped]}},
                    )
                    for event in self.wakeups.values():
                        event.set()
            except Exception:  # noqa: BLE001
                log.warning("reaper failed", exc_info=True)
            await asyncio.sleep(REAP_INTERVAL_S)

    # -- executing -------------------------------------------------------------

    async def _execute(self, job: Job) -> None:
        ctx = {"job_id": str(job.id), "type": job.type, "attempt": job.attempts}
        handler = self.handlers.get(job.type)
        if handler is None or job.attempts > job.max_attempts:
            reason = f"no handler for {job.type}" if handler is None else "too many attempts"
            async with get_sessionmaker()() as db:
                await queue.fail(db, job, reason, retry=False)
            await self._give_up(job)
            return
        work: asyncio.Future[None] = asyncio.ensure_future(handler(job.payload))
        lost = asyncio.Event()
        beat = asyncio.create_task(self._heartbeat(job.id, work, lost))
        log.info("job started", extra={"ctx": ctx})
        try:
            await work
        except asyncio.CancelledError:
            if lost.is_set():
                # The lease was lost (reaped while this worker stalled): another worker
                # has the job now, so this one stops and leaves the row alone.
                log.warning("job stopped: its lease was lost", extra={"ctx": ctx})
                return
            # Worker shutting down: give the job back so another worker resumes it.
            async with get_sessionmaker()() as db:
                await queue.release(db, job.id)
            raise
        except Exception as exc:  # noqa: BLE001
            log.exception("job failed", extra={"ctx": ctx})
            async with get_sessionmaker()() as db:
                will_retry = await queue.fail(db, job, f"{type(exc).__name__}: {exc}")
            if not will_retry:
                await self._give_up(job)
        else:
            async with get_sessionmaker()() as db:
                await queue.complete(db, job.id)
            log.info("job done", extra={"ctx": ctx})
        finally:
            beat.cancel()

    async def _give_up(self, job: Job) -> None:
        give_up = self.give_ups.get(job.type)
        if give_up is None:
            return
        try:
            await give_up(job.payload)
        except Exception:  # noqa: BLE001 - cleaning up must not stop the lane
            log.exception("giving up on a job failed", extra={"ctx": {"job_id": str(job.id)}})

    async def _heartbeat(
        self, job_id: uuid.UUID, work: asyncio.Future[None], lost: asyncio.Event
    ) -> None:
        """Renews the lease. If it was lost (the reaper gave the job to another worker),
        stops the job: otherwise two workers would run it at once."""
        while True:
            await asyncio.sleep(HEARTBEAT_S)
            try:
                async with get_sessionmaker()() as db:
                    kept = await queue.heartbeat(db, job_id, self.worker_id)
            except Exception:  # noqa: BLE001 - a database hiccup: try again next beat
                log.warning("heartbeat failed", exc_info=True)
                continue
            if not kept:
                lost.set()
                work.cancel()
                return

    async def _shutdown_running(self, grace_s: float = 20.0) -> None:
        if not self.running:
            return
        log.info("waiting for running jobs", extra={"ctx": {"count": len(self.running)}})
        _, pending = await asyncio.wait(self.running, timeout=grace_s)
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
