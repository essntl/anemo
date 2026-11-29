"""Short titles for Claude Code jobs (a few words, "Token costs round"), written by the
background model from the prompt.

A new job enqueues `code.title` (`enqueue`); `write` asks the model in the worker, so
starting a job never waits for it. Jobs from before, or whose job ran while no model was
set up, are titled by `backfill`, which the scheduler starts at most every 10 minutes
(`backfill_if_due`), a small batch at a time. Each job is asked once (`short_title_at`):
when the call fails, it keeps no short title and its prompt's first line names it.
Nothing here logs the prompt or the title.
"""

import logging
import time
import uuid
from datetime import UTC, datetime
from typing import Protocol

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.features.code_sessions.models import CodeJob
from app.features.usage import service as usage
from app.jobs import queue
from app.providers.base import ChatRequest, Message, ProviderError, TextDelta, Usage
from app.providers.registry import make_adapter
from app.providers.router import NoModelAvailable, ResolvedModel, RouteRequest, resolve

log = logging.getLogger(__name__)

JOB_TYPE = "code.title"
BACKFILL_JOB_TYPE = "code.titles"
MAX_SHORT_TITLE = 60
PROMPT_CHARS = 2000  # of the job's prompt: its start names the task
BACKFILL_BATCH = 20
BACKFILL_EVERY_S = 600.0
USAGE_KIND = "title"

TITLE_PROMPT = (
    "Write a short, specific title (2 to 6 words, at most 60 characters) for a coding task "
    "given to an AI coding agent with the instructions below, for a list of such tasks, "
    "e.g. 'Token costs round' or 'Inbox mobile overflow fix'. Reply with the title only, "
    "no quotes or punctuation at the end.\n\n<instructions>\n{prompt}\n</instructions>"
)

_last_backfill: float | None = None


class _Named(Protocol):
    @property
    def short_title(self) -> str | None: ...
    @property
    def title(self) -> str: ...


def display_title(job: _Named) -> str:
    """What names a job: its short title, else its prompt's first line (`title`). The
    frontend's `jobTitle()` (features/code/jobTitle.ts) is the same rule."""
    return job.short_title or job.title


def clean(text: str) -> str:
    """The model's answer as a title: one line, no quotes or markup around it, at most
    MAX_SHORT_TITLE characters (cut at a word when it can be)."""
    line = next((ln for ln in text.splitlines() if ln.strip()), "")
    line = " ".join(line.split()).strip(" \"'`“”‘’«».#*")
    if line.lower().startswith("title:"):
        line = line[len("title:") :].strip(" \"'`“”‘’«»")
    if len(line) > MAX_SHORT_TITLE:
        cut = line[:MAX_SHORT_TITLE]
        space = cut.rfind(" ")
        line = (cut[:space] if space >= MAX_SHORT_TITLE // 2 else cut).rstrip(" ,;:-")
    return line


async def enqueue(db: AsyncSession, job_id: uuid.UUID) -> None:
    """Ask for the job's short title in the worker. Part of the change that made the
    job: doesn't commit."""
    await queue.enqueue(db, JOB_TYPE, {"job_id": str(job_id)}, dedupe_key=f"code-title:{job_id}")


async def _model(db: AsyncSession) -> ResolvedModel | None:
    try:
        # The title task: Settings > Models' title model, else the background model,
        # else the chat model (providers/router.py), as chat titles do.
        return (await resolve(db, RouteRequest(task="title")))[0]
    except NoModelAvailable:
        return None


async def _ask(db: AsyncSession, model: ResolvedModel, prompt: str) -> str:
    req = ChatRequest(
        model=model.model_key,
        messages=[Message.user(TITLE_PROMPT.format(prompt=prompt[:PROMPT_CHARS]))],
        reasoning_effort="low",
        provider_options=model.provider_options,
    )
    parts: list[str] = []
    used = Usage()
    async for event in make_adapter(model.config).stream_chat(req):
        if isinstance(event, TextDelta):
            parts.append(event.text)
        elif isinstance(event, Usage):
            used = event
    usage.record(db, model, used, USAGE_KIND)
    return "".join(parts)


async def write(job_id: uuid.UUID) -> bool:
    """Write the job's short title (the `code.title` job). True when it got one (the
    caller publishes the change). No model set up: nothing, and the job isn't marked,
    so the backfill tries it once there is one. Safe to run again: a job is asked once."""
    async with get_sessionmaker()() as db:
        model = await _model(db)
        if model is None:
            return False
        # Claim it in its own short transaction: ingestion locks the job's row, and the
        # model call can take seconds.
        prompt = await db.scalar(
            update(CodeJob)
            .where(
                CodeJob.id == job_id,
                CodeJob.short_title.is_(None),
                CodeJob.short_title_at.is_(None),
            )
            .values(short_title_at=datetime.now(UTC))
            .returning(CodeJob.prompt)
        )
        await db.commit()
        if prompt is None or not prompt.strip():
            return False
        try:
            title = clean(await _ask(db, model, prompt))
        except ProviderError as exc:
            await db.commit()  # the usage, if any was recorded
            log.warning(
                "code job title failed",
                extra={"ctx": {"job_id": str(job_id), "error": type(exc).__name__}},
            )
            return False
        if title:
            await db.execute(
                update(CodeJob)
                .where(CodeJob.id == job_id, CodeJob.short_title.is_(None))
                .values(short_title=title)
            )
        await db.commit()
        return bool(title)


async def untitled(db: AsyncSession, limit: int = BACKFILL_BATCH) -> list[uuid.UUID]:
    """Jobs never asked for a short title, newest first."""
    rows = await db.scalars(
        select(CodeJob.id)
        .where(CodeJob.short_title.is_(None), CodeJob.short_title_at.is_(None))
        .order_by(CodeJob.started_at.desc())
        .limit(limit)
    )
    return list(rows)


async def backfill(limit: int = BACKFILL_BATCH) -> list[uuid.UUID]:
    """Title up to `limit` jobs that have no short title (the `code.titles` job): the
    ones that got one, for the caller to publish."""
    async with get_sessionmaker()() as db:
        if await _model(db) is None:
            return []
        ids = await untitled(db, limit)
    return [job_id for job_id in ids if await write(job_id)]


async def backfill_if_due() -> None:
    """The worker's periodic task (every 30 s): at most every 10 minutes, a `code.titles`
    job when some job has no short title and a model can write it."""
    global _last_backfill
    now = time.monotonic()
    if _last_backfill is not None and now - _last_backfill < BACKFILL_EVERY_S:
        return
    _last_backfill = now
    async with get_sessionmaker()() as db:
        if not await untitled(db, 1) or await _model(db) is None:
            return
        await queue.enqueue(db, BACKFILL_JOB_TYPE, {})
        await db.commit()
