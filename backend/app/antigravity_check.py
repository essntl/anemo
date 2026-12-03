"""`python -m app.cli antigravity-check`: checks the Google AI subscription
(Antigravity) provider against the real agy-runner container and subscription.

Run it in the worker container:
    docker compose exec worker python -m app.cli antigravity-check

It runs a short multi-turn agent conversation reading workspace files through
Anemo's normal runtime (with your Agent Permissions) and prints token usage per
turn. Uses a small amount of your Google AI subscription quota.

Options:
  --model KEY   which antigravity model (default: the first enabled one)
  --turns N     number of turns (default 3)
"""

import argparse
import asyncio
import shutil
import sys
import uuid
from pathlib import Path

from sqlalchemy import select

import app.db.models  # noqa: F401 - register every table for ORM resolution
from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.features.conversations import service as conversations
from app.features.providers.models import Model, Provider
from app.features.runs.models import TERMINAL_STATUSES, Run
from app.features.usage.models import UsageRecord

FOLDER = "antigravity-check"
WAIT_S = 600


async def _model(key: str | None) -> Model:
    async with get_sessionmaker()() as db:
        stmt = (
            select(Model)
            .join(Provider)
            .where(Provider.type == "antigravity", Model.enabled.is_(True))
            .order_by(Model.created_at)
        )
        if key:
            stmt = stmt.where(Model.model_key == key)
        model = await db.scalar(stmt)
    if model is None:
        raise SystemExit(
            "No Antigravity subscription model found. Add a 'Google AI subscription "
            "(Antigravity)' provider and a model in Settings > Providers & Models first."
        )
    return model


async def _turn(conv_id: uuid.UUID, model_id: uuid.UUID, text: str) -> uuid.UUID:
    async with get_sessionmaker()() as db:
        run, *_ = await conversations.send_turn(db, conv_id, text, model_id, mode="agent")
        return run.id


async def _wait(run_id: uuid.UUID) -> str:
    for _ in range(WAIT_S * 2):
        async with get_sessionmaker()() as db:
            run = await db.get(Run, run_id)
            assert run is not None
            if run.status in TERMINAL_STATUSES:
                return run.status
        await asyncio.sleep(0.5)
    raise SystemExit(f"run {run_id} did not finish within {WAIT_S}s (is a worker running?)")


async def _usage(run_id: uuid.UUID) -> list[UsageRecord]:
    async with get_sessionmaker()() as db:
        return list(
            await db.scalars(
                select(UsageRecord).where(UsageRecord.run_id == run_id).order_by(UsageRecord.ts)
            )
        )


async def _run(args: argparse.Namespace) -> int:
    model = await _model(args.model)
    print(f"Using model: {model.display_name} ({model.model_key})")
    root = Path(get_settings().workspace_path) / FOLDER
    root.mkdir(parents=True, exist_ok=True)
    try:
        for i in range(1, args.turns + 1):
            (root / f"note-{i}.txt").write_text(f"Antigravity check file {i}\n", encoding="utf-8")
        async with get_sessionmaker()() as db:
            conv = await conversations.create_conversation(
                db, title="Antigravity live check", model_id=model.id, project_id=None
            )
            await db.commit()
            conv_id = conv.id
        for i in range(1, args.turns + 1):
            prompt = f"Read {FOLDER}/note-{i}.txt and reply with its line verbatim."
            run_id = await _turn(conv_id, model.id, prompt)
            status = await _wait(run_id)
            records = await _usage(run_id)
            in_tok = sum(r.input_tokens or 0 for r in records)
            out_tok = sum(r.output_tokens or 0 for r in records)
            cached = sum(r.cached_tokens or 0 for r in records)
            print(f"Turn {i}: status={status} in={in_tok} out={out_tok} cached={cached}")
            if status != "completed":
                return 1
    finally:
        shutil.rmtree(root, ignore_errors=True)
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="antigravity-check")
    parser.add_argument("--model", default=None)
    parser.add_argument("--turns", type=int, default=3)
    return asyncio.run(_run(parser.parse_args(argv)))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
