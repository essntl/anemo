"""What automation runs use, and caps on it (automation token costs, item 2): every run's
input, output and cached tokens and its cost, its sub-agents included and each listed on
its own; an automation's total over the last days; and `max_tokens` / `max_cost_usd`,
which stop a run that reaches them and fail it, as the other limits of an automation do."""

import uuid

from app.providers.base import Done, TextDelta, Usage
from app.runtime.dispatch import execute_run
from tests.api.test_agent import (
    call,
    script,
    setup,
    tool_results_sent_to_model,
    workspace,  # noqa: F401 - autouse fixture
)
from tests.api.test_automations_reasoning import create, run_log
from tests.api.test_notifications_automations import fire
from tests.api.test_schedules import approve_all, use
from tests.api.test_subagents import run_all
from tests.conftest import requires_db

pytestmark = requires_db


async def run_of(client, run_id: str) -> dict:
    return (await client.get(f"/api/runs/{run_id}")).json()


async def test_caps_are_saved_shown_and_checked(authed):
    await setup(authed)
    a = await create(authed, max_tokens=200_000, max_cost_usd=0.5)
    assert a["max_tokens"] == 200_000 and a["max_cost_usd"] == 0.5
    plain = await create(authed, name="Plain")
    assert plain["max_tokens"] is None and plain["max_cost_usd"] is None  # no cap by default

    r = await authed.patch(f"/api/automations/{a['id']}", json={"max_tokens": None})
    assert r.status_code == 200 and r.json()["max_tokens"] is None
    assert r.json()["max_cost_usd"] == 0.5  # left as it was
    for bad in ({"max_tokens": 500}, {"max_cost_usd": 0}, {"max_cost_usd": -1}):
        r = await authed.patch(f"/api/automations/{a['id']}", json=bad)
        assert r.status_code == 422, bad


async def test_a_run_that_reaches_its_token_cap_fails_and_counts_its_sub_agents(authed):
    await setup(authed, **{"agent.spawn": "autonomous"})
    a = await create(authed, prompt="research the bookings", max_tokens=10_000)
    script(
        "research the bookings",
        [
            call("run_subagent", task="count the bookings"),
            Usage(input_tokens=3_000, output_tokens=100, cached_tokens=2_000),
            Done("tool_use"),
        ],
        [call("get_current_time"), Usage(input_tokens=1_000, output_tokens=0), Done("tool_use")],
        [TextDelta("never reached"), Done("end")],
    )
    script(
        "count the bookings",
        [TextDelta("3"), Usage(input_tokens=6_000, output_tokens=0), Done("end")],
    )
    run_id = await fire(authed, a)
    await run_all(authed, run_id)

    run = await run_of(authed, run_id)
    # 3,100 of its own, then 6,000 of the sub-agent's (9,100: under the cap, so it went
    # on), then 1,000 more: 10,100, so it stopped before its next request.
    assert run["status"] == "failed" and run["step"] == 2
    assert "token cap (10,000 tokens, sub-agents included)" in run["error"]["message"]
    (entry,) = await run_log(authed, a["id"])
    assert entry["status"] == "failed" and "token cap" in entry["error"]
    assert entry["usage"]["input_tokens"] == 10_000 and entry["usage"]["output_tokens"] == 100
    assert entry["usage"]["cached_tokens"] == 2_000
    (sub,) = entry["subagents"]
    assert sub["task"] == "count the bookings" and sub["status"] == "completed"
    assert sub["depth"] == 1 and sub["parent_run_id"] == run_id
    assert sub["usage"]["input_tokens"] == 6_000
    # No wrap-up: it would spend more than the cap allows.
    assert "never reached" not in (run.get("totals") or {}).get("text", "")

    (total,) = (await authed.get("/api/automations/usage", params={"days": 7})).json()
    assert total["automation_id"] == a["id"] and total["runs"] == 1
    assert total["usage"]["input_tokens"] == 10_000 and total["usage"]["cached_tokens"] == 2_000


async def test_a_sub_agent_gets_only_what_is_left_of_the_cap(authed):
    await setup(authed, **{"agent.spawn": "autonomous"})
    a = await create(authed, prompt="delegate it", max_tokens=10_000)
    script(
        "delegate it",
        [
            call("run_subagent", task="spend a lot"),
            Usage(input_tokens=4_000, output_tokens=0),
            Done("tool_use"),
        ],
        [TextDelta("Outcome: done"), Done("end")],
    )
    script(
        "spend a lot",
        [call("get_current_time"), Usage(input_tokens=7_000, output_tokens=0), Done("tool_use")],
        [TextDelta("never reached"), Done("end")],
    )
    run_id = await fire(authed, a)
    await run_all(authed, run_id)
    (entry,) = await run_log(authed, a["id"])
    (sub,) = entry["subagents"]
    child = await run_of(authed, sub["run_id"])
    assert child["limits"]["max_tokens"] == 6_000  # 10,000 - the parent's 4,000
    assert sub["usage"]["input_tokens"] == 7_000 and child["step"] == 1
    # The parent then reached the cap with it: 11,000.
    assert entry["status"] == "failed" and "token cap" in entry["error"]


async def test_a_run_that_reaches_its_cost_cap_fails(authed):
    await setup(authed)
    models = (await authed.get("/api/models")).json()
    await authed.patch(
        f"/api/models/{models[0]['id']}",
        json={"pricing": {"input_per_mtok": 1000.0, "output_per_mtok": 1000.0}},
    )
    a = await create(authed, prompt="spend", max_cost_usd=0.5)
    usage = Usage(input_tokens=300, output_tokens=100)  # $0.40 per call
    script(
        "spend",
        [call("get_current_time"), usage, Done("tool_use")],
        [call("get_current_time"), usage, Done("tool_use")],
        [TextDelta("never reached"), Done("end")],
    )
    run_id = await fire(authed, a)
    run = await run_of(authed, run_id)
    assert run["status"] == "failed" and run["step"] == 2
    assert "cost cap ($0.50" in run["error"]["message"]
    (entry,) = await run_log(authed, a["id"])
    assert entry["usage"]["cost_usd"] == 0.8 and entry["usage"]["cost_unknown"] is False

    (total,) = (await authed.get("/api/automations/usage", params={"days": 30})).json()
    assert total["usage"]["cost_usd"] == 0.8 and total["days"] == 30


async def test_without_caps_runs_go_on_as_before(authed):
    await setup(authed)
    a = await create(authed, prompt="a long one")
    big = Usage(input_tokens=60_000, output_tokens=1_000)
    script(
        "a long one",
        [call("get_current_time"), big, Done("tool_use")],
        [TextDelta("Outcome: done"), big, Done("end")],
    )
    run_id = await fire(authed, a)
    assert (await run_of(authed, run_id))["status"] == "completed"
    (entry,) = await run_log(authed, a["id"])
    assert entry["usage"]["input_tokens"] == 120_000 and entry["subagents"] == []


async def test_usage_totals_keep_what_deleted_runs_used(authed):
    """Retention deletes a run's chat and the run with it; what it used stays counted."""
    await setup(authed)
    a = await create(authed, prompt="quick check")
    script(
        "quick check", [TextDelta("ok"), Usage(input_tokens=1_234, output_tokens=5), Done("end")]
    )
    run_id = await fire(authed, a)
    conversation = (await run_of(authed, run_id))["conversation_id"]
    assert (await authed.delete(f"/api/conversations/{conversation}")).status_code == 204
    (total,) = (await authed.get("/api/automations/usage")).json()
    assert total["usage"]["input_tokens"] == 1_234 and total["runs"] == 1
    assert (await authed.get("/api/automations/usage", params={"days": 0})).status_code == 422


async def test_the_schedule_tools_set_caps_and_list_the_last_runs_usage(authed):
    cid = await setup(authed, **{"automation.manage": "autonomous"})
    a = await create(authed, prompt="quick check")
    script(
        "quick check",
        [
            TextDelta("ok"),
            Usage(input_tokens=41_000, output_tokens=200, cached_tokens=36_000),
            Done("end"),
        ],
    )
    await fire(authed, a)
    script(
        "cap my schedule",
        [use("update_schedule", id=a["id"], max_tokens=50_000, max_cost=0.25), Done("tool_use")],
        [call("list_schedules"), Done("tool_use")],
        [Done("end")],
    )
    r = await authed.post(
        f"/api/conversations/{cid}/turns", json={"text": "cap my schedule", "mode": "agent"}
    )
    run_id = r.json()["run_id"]
    await execute_run(uuid.UUID(run_id))
    (approval,) = await approve_all(authed, run_id)
    assert "at most 50,000 tokens" in approval["summary"] and "at most $0.25" in approval["summary"]
    saved = (await authed.get(f"/api/automations/{a['id']}")).json()
    assert saved["max_tokens"] == 50_000 and saved["max_cost_usd"] == 0.25
    listing = tool_results_sent_to_model()[-1]
    assert "limits 30 tool calls, 5 min, 50,000 tokens, $0.25" in listing
    assert "Last run used: 41,200 tokens (36,000 cached)" in listing
