"""Worker entrypoint: `python -m app.main_worker`.

Runs background jobs (chat/agent runs, automations, indexing) outside the
request/response cycle, so work continues while no browser is connected.
"""

import asyncio
import logging
import os
import signal
import socket
from pathlib import Path

from app import agy_runner_client, claude_runner_client
from app.core.config import get_settings
from app.core.db import dispose_engine
from app.core.logging import configure_logging
from app.core.redis import close_redis, get_redis
from app.features import parts
from app.features.triggers import files_hook, mcp_listener
from app.features.triggers import listener as trigger_listener
from app.jobs import scheduler
from app.jobs.runner import JobRunner

log = logging.getLogger("worker")

HEARTBEAT_KEY = "worker:heartbeat:{worker_id}"
HEARTBEAT_INTERVAL_S = 10
HEARTBEAT_TTL_S = 45
# Touched with each heartbeat: the Docker healthcheck looks at its age in shell. Starting
# Python for it (`app.cli worker-health`) cost 0.44 s of CPU every 30 s, most of what an
# idle worker container used.
ALIVE_FILE = Path("/tmp/anemo-worker-alive")  # noqa: S108 - inside the container only


def worker_id() -> str:
    return f"{socket.gethostname()}:{os.getpid()}"


async def heartbeat_loop(wid: str, stop: asyncio.Event) -> None:
    redis = get_redis()
    while not stop.is_set():
        try:
            await redis.set(HEARTBEAT_KEY.format(worker_id=wid), "1", ex=HEARTBEAT_TTL_S)
            await asyncio.to_thread(ALIVE_FILE.touch)
        except Exception:  # noqa: BLE001 - keep beating once Redis is back
            log.warning("heartbeat failed", exc_info=True)
        try:
            await asyncio.wait_for(stop.wait(), timeout=HEARTBEAT_INTERVAL_S)
        except TimeoutError:
            pass


RUNNER_STATUS_INTERVAL_S = 30


async def runner_status_loop(stop: asyncio.Event) -> None:
    """The app cannot reach the subscription runners (only workers can), so a worker puts
    their status into Redis for Settings > Providers & Models."""
    while not stop.is_set():
        try:
            await claude_runner_client.publish_status()
        except Exception:  # noqa: BLE001 - try again next time
            log.debug("claude-runner status not published", exc_info=True)
        try:
            await agy_runner_client.publish_status()
        except Exception:  # noqa: BLE001 - try again next time
            log.debug("agy-runner status not published", exc_info=True)
        try:
            await parts.publish()  # which optional containers run (Settings > Advanced)
        except Exception:  # noqa: BLE001 - try again next time
            log.debug("parts status not published", exc_info=True)
        try:
            await asyncio.wait_for(stop.wait(), timeout=RUNNER_STATUS_INTERVAL_S)
        except TimeoutError:
            pass


async def main() -> None:
    settings = get_settings()
    configure_logging(settings.log_level)
    wid = worker_id()
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)

    trigger_listener.install()  # events about tasks, calendar events, documents, code jobs
    files_hook.install(loop)  # file.created events
    log.info("worker starting", extra={"ctx": {"worker_id": wid}})
    beat = asyncio.create_task(heartbeat_loop(wid, stop))
    runner_status = asyncio.create_task(runner_status_loop(stop))
    # The job runner's LISTEN connection sets it when an automation's run time changes.
    scheduler_wake = asyncio.Event()
    periodic = asyncio.create_task(scheduler.run(stop, scheduler_wake))  # reminders, automations
    # Sessions with the MCP servers that triggers wait on (mcp.notification events).
    mcp_listening = asyncio.create_task(mcp_listener.McpListener(wid).run(stop))
    # Returns after `stop` is set and in-flight jobs have finished or been handed back.
    await JobRunner(wid, settings.worker_concurrency, scheduler_wake=scheduler_wake).run(stop)
    log.info("worker stopped")
    beat.cancel()
    periodic.cancel()
    runner_status.cancel()
    await asyncio.gather(beat, periodic, runner_status, return_exceptions=True)
    await asyncio.gather(mcp_listening, return_exceptions=True)  # ends with `stop`
    await dispose_engine()
    await close_redis()


if __name__ == "__main__":
    asyncio.run(main())
