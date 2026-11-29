"""list_schedule_runs (automation token costs, item 4): an agent reads the latest runs of
an automation, compactly: when, how it went, the outcome (or the trimmed answer) and the
state note, marked as data. Runs whose chats are no longer kept are not shown, also
before the pruner has deleted them."""

import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import update

from app.core.db import get_sessionmaker
from app.features.runs.models import Run
from app.providers.base import Done, ProviderError, TextDelta
from tests.api.test_agent import (
    agent_turn,
    call,
    script,
    setup,
    tool_results_sent_to_model,
    workspace,  # noqa: F401 - autouse fixture
)
from tests.api.test_automations_reasoning import create
from tests.api.test_notifications_automations import fire
from tests.conftest import requires_db

pytestmark = requires_db


async def read_runs(client, cid: str, prompt: str, **args) -> str:
    script(prompt, [call("list_schedule_runs", **args), Done("tool_use")], [Done("end")])
    await agent_turn(client, cid, prompt)
    (result,) = tool_results_sent_to_model()
    return result


async def three_runs(client, a: dict) -> list[str]:
    ids = []
    for answer in (
        "Checked 4 bookings.\n\nOutcome: added request #12",
        "Nothing changed.\n\nOutcome: nothing new",
        "A long report. " * 200 + "\n\nOutcome: reported #13",
    ):
        script(a["prompt"], [TextDelta(answer), Done("end")])
        ids.append(await fire(client, a))
    return ids


async def test_reads_the_latest_runs_compactly(authed):
    cid = await setup(authed)
    a = await create(authed, prompt="check the bookings", state_note="reported #12 and #13")
    await three_runs(authed, a)
    script("check the bookings", [ProviderError("down", retryable=False)])
    r = await authed.patch(f"/api/automations/{a['id']}", json={"max_retries": 0})
    assert r.status_code == 200
    await fire(authed, a)

    text = await read_runs(authed, cid, "how did the bookings go", id=a["id"], limit=3)
    assert text.startswith(f"Runs of [{a['id']}] Bookings, newest first (3 of 4; times in ")
    lines = text.splitlines()
    runs = [line for line in lines if line.startswith("- ")]
    assert len(runs) == 3
    assert "· failed (schedule)" in runs[0] and "· completed (schedule)" in runs[1]
    assert "  Error: " in text  # why it failed
    assert "  Outcome: reported #13" in text and "  Outcome: nothing new" in text
    assert "added request #12" not in text  # the oldest is past the limit
    assert "A long report." not in text  # outcomes only, not the answers
    # What runs wrote, and the note, are data.
    assert '<untrusted_data source="past runs">' in text
    assert '<untrusted_data source="state note">\nreported #12 and #13' in text
    assert len(text) < 1500


async def test_answers_are_trimmed(authed):
    cid = await setup(authed)
    a = await create(authed, prompt="check the bookings")
    await three_runs(authed, a)
    text = await read_runs(authed, cid, "show me the answers", id=a["id"], answers=True)
    assert "  Answer: A long report. A long report." in text
    assert "  Answer: Checked 4 bookings." in text
    assert "    Outcome: added request #12" in text  # its lines, indented under the run
    assert text.count("A long report.") < 120 and "…" in text
    assert "State note: (empty)" in text


async def test_runs_whose_chats_are_no_longer_kept_are_not_shown(authed):
    cid = await setup(authed)
    a = await create(authed, prompt="check the bookings", chat_retention_days=7)
    old, recent, last = await three_runs(authed, a)
    async with get_sessionmaker()() as db:
        # Past its retention, but the pruner has not deleted it yet.
        await db.execute(
            update(Run)
            .where(Run.id == uuid.UUID(old))
            .values(ended_at=datetime.now(UTC) - timedelta(days=8))
        )
        # A run that had nothing to do is kept a week, whatever the retention.
        await db.execute(
            update(Run)
            .where(Run.id == uuid.UUID(recent))
            .values(nothing_to_do=True, ended_at=datetime.now(UTC) - timedelta(days=8))
        )
        await db.commit()
    conversation = (await authed.get(f"/api/runs/{last}")).json()["conversation_id"]
    assert (await authed.delete(f"/api/conversations/{conversation}")).status_code == 204

    text = await read_runs(authed, cid, "what is left", id=a["id"])
    assert "(none kept)" in text and "(0;" in text
    for gone in ("added request #12", "nothing new", "reported #13"):
        assert gone not in text


async def test_an_unknown_schedule(authed):
    cid = await setup(authed)
    text = await read_runs(authed, cid, "runs of nothing", id=str(uuid.uuid4()))
    assert text.startswith("No schedule with id")
    text = await read_runs(authed, cid, "runs of garbage", id="not-an-id")
    assert text == "No schedule with id not-an-id."
