"""Short titles for Claude Code jobs, written by the background model (titles.py): when a
job arrives, the backfill of older jobs, the fallback when the model can't, and where the
title names the job (the API, notifications, code_status)."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, update

from app.core.db import get_sessionmaker
from app.features.code_sessions import titles
from app.features.code_sessions.models import CodeJob
from app.jobs.models import Job
from app.providers.adapters.fake import FakeAdapter
from app.providers.base import Done, ProviderError, TextDelta
from app.tools.builtin import code as code_tools
from tests.api.test_code_sessions import (
    KEY,
    announce,
    computer,
    init,
    job,
    notifications,
    only_job,
    result,
    send,
)
from tests.conftest import requires_db

pytestmark = requires_db

PROMPT = str(job()["prompt"])  # "Fix the login bug" and a second line


@pytest.fixture(autouse=True)
def _clean_scripts(monkeypatch: pytest.MonkeyPatch) -> None:
    FakeAdapter.scripts.clear()
    FakeAdapter.requests.clear()
    monkeypatch.setattr(titles, "_last_backfill", None)


async def models(authed, *, background: bool = True) -> dict[str, str]:  # type: ignore[no-untyped-def]
    """A fake provider: `echo` as the chat model, `scripted` as the background model."""
    pid = (await authed.post("/api/providers", json={"name": "Fake", "type": "fake"})).json()["id"]
    ids = {}
    for key in ("echo", "scripted"):
        r = await authed.post("/api/models", json={"provider_id": pid, "model_key": key})
        assert r.status_code == 201, r.text
        ids[key] = r.json()["id"]
    chosen = {"chat": ids["echo"]}
    if background:
        chosen["background"] = ids["scripted"]
    await authed.put("/api/settings/models", json=chosen)
    return ids


def answers(prompt: str, *events: object) -> None:
    """What the scripted model answers to the title request for `prompt`."""
    FakeAdapter.scripts[titles.TITLE_PROMPT.format(prompt=prompt[: titles.PROMPT_CHARS])] = [
        *events
    ]


async def stored(key: str = KEY) -> CodeJob:
    async with get_sessionmaker()() as db:
        row = await db.scalar(select(CodeJob).where(CodeJob.job_key == key))
    assert row is not None
    return row


async def title_jobs() -> list[Job]:
    async with get_sessionmaker()() as db:
        return list(await db.scalars(select(Job).where(Job.type == titles.JOB_TYPE)))


async def test_a_new_job_gets_a_short_title_from_the_background_model(authed):
    await models(authed)
    answers(PROMPT, TextDelta('Title: "Login form fix."\n'), Done("end"))
    _, ws = await computer(authed)
    await announce(ws)
    # Asked for in the worker, never while the job is stored; once per job.
    await announce(ws)
    (queued,) = await title_jobs()
    shared = await only_job(authed)
    assert queued.payload == {"job_id": shared["id"]} and queued.lane == "background"
    assert shared["short_title"] is None and shared["title"] == "Fix the login bug"

    assert await titles.write(uuid.UUID(shared["id"])) is True
    # The background model wrote it (the chat model is another one).
    assert FakeAdapter.requests[-1].model == "scripted"
    assert "Fix the login bug" in FakeAdapter.requests[-1].messages[0].content[0].text  # type: ignore[union-attr]
    shared = await only_job(authed)
    assert shared["short_title"] == "Login form fix"
    assert shared["title"] == "Fix the login bug"  # the prompt's first line stays
    # A second run of the job (a retry) doesn't ask again.
    assert await titles.write(uuid.UUID(shared["id"])) is False
    assert len(FakeAdapter.requests) == 1

    # The notification and code_status name it by its short title.
    await send(ws, (1, init()), (2, result()))
    await announce(ws, state="done")
    (note,) = await notifications()
    assert note.title == "Claude Code job finished: Login form fix"
    ctx = code_tools.ToolContext(run_id=uuid.uuid4(), emit=None)  # type: ignore[arg-type]
    out = await code_tools.CodeStatus().run(code_tools.StatusInput(job_id=KEY), ctx)
    assert "Task: Login form fix" in out.content
    await ws.disconnect()


async def test_without_a_short_title_the_prompt_names_the_job(authed):
    await models(authed)
    answers(PROMPT, ProviderError("overloaded", retryable=False))
    _, ws = await computer(authed)
    await announce(ws)
    row = await stored()
    assert await titles.write(row.id) is False
    row = await stored()
    assert row.short_title is None and row.short_title_at is not None
    # Asked once: the backfill leaves it alone.
    assert await titles.backfill() == []
    assert len(FakeAdapter.requests) == 1

    await send(ws, (1, init()), (2, result()))
    await announce(ws, state="done")
    (note,) = await notifications()
    assert note.title == "Claude Code job finished: Fix the login bug"
    ctx = code_tools.ToolContext(run_id=uuid.uuid4(), emit=None)  # type: ignore[arg-type]
    out = await code_tools.CodeStatus().run(code_tools.StatusInput(job_id=KEY), ctx)
    assert "Task: Fix the login bug" in out.content
    await ws.disconnect()


async def test_an_empty_answer_leaves_no_title(authed):
    await models(authed)
    answers(PROMPT, TextDelta('  ""  '), Done("end"))
    _, ws = await computer(authed)
    await announce(ws)
    assert await titles.write((await stored()).id) is False
    assert (await only_job(authed))["short_title"] is None
    await ws.disconnect()


async def test_with_no_model_jobs_wait_for_the_backfill(authed, monkeypatch):
    _, ws = await computer(authed)
    await announce(ws)
    row = await stored()
    # No model at all: nothing is asked, and the job isn't marked as tried.
    assert await titles.write(row.id) is False
    assert (await stored()).short_title_at is None
    await titles.backfill_if_due()
    async with get_sessionmaker()() as db:
        assert await db.scalar(select(Job).where(Job.type == titles.BACKFILL_JOB_TYPE)) is None

    # Once there is one, the backfill titles it.
    await models(authed)
    answers(PROMPT, TextDelta("Login form fix"), Done("end"))
    await titles.backfill_if_due()  # not again within 10 minutes
    async with get_sessionmaker()() as db:
        assert await db.scalar(select(Job).where(Job.type == titles.BACKFILL_JOB_TYPE)) is None
    monkeypatch.setattr(titles, "_last_backfill", None)  # 10 minutes later
    await titles.backfill_if_due()
    async with get_sessionmaker()() as db:
        assert await db.scalar(select(Job).where(Job.type == titles.BACKFILL_JOB_TYPE))
    assert await titles.backfill() == [row.id]
    assert (await only_job(authed))["short_title"] == "Login form fix"
    await ws.disconnect()


async def test_the_backfill_goes_in_small_batches_newest_first(authed, monkeypatch):
    await models(authed)
    _, ws = await computer(authed)
    keys = [f"20261123-10150{i}-ab1{i}" for i in range(3)]
    for i, key in enumerate(keys):
        prompt = f"Task number {i}"
        await announce(ws, key, prompt=prompt)
        answers(prompt, TextDelta(f"Task {i}"), Done("end"))
        async with get_sessionmaker()() as db:
            await db.execute(
                update(CodeJob)
                .where(CodeJob.job_key == key)
                .values(started_at=datetime.now(UTC) - timedelta(days=10 - i))
            )
            await db.commit()
    first = await titles.backfill(limit=2)
    assert [(await stored(k)).id for k in (keys[2], keys[1])] == first
    assert (await stored(keys[0])).short_title is None
    assert await titles.backfill(limit=2) == [(await stored(keys[0])).id]
    assert await titles.backfill(limit=2) == []
    assert [(await stored(k)).short_title for k in keys] == ["Task 0", "Task 1", "Task 2"]
    # Each was asked once.
    assert len(FakeAdapter.requests) == 3
    # The periodic task starts nothing more when all have one; and runs at most every
    # 10 minutes.
    await titles.backfill_if_due()
    async with get_sessionmaker()() as db:
        assert await db.scalar(select(Job).where(Job.type == titles.BACKFILL_JOB_TYPE)) is None
    await ws.disconnect()


async def test_a_job_started_by_anemo_is_titled_too(authed):
    from app.features.code_sessions import ingest

    device, _ = await computer(authed)
    started = await ingest.started(
        uuid.UUID(device["id"]),
        ingest.Started(
            job_key="20261124-101500-st01",
            dir="C:\\dev\\anemo",
            project="anemo",
            prompt="Make the inbox fit on phones",
            resume_session=None,
            model=None,
            conversation_id=None,
            run_id=None,
        ),
    )
    (queued,) = await title_jobs()
    assert queued.payload == {"job_id": str(started.id)}
