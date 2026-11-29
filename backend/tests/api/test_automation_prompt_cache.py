"""Prompt caching across automation runs (automation token costs, item 1): two runs of the
same automation send the same start (tools, then the system prompt) byte for byte, and
everything that changes from run to run (the date and time, the state note, memories that
fit) comes after it, at the end of the run's message. Sub-agents of a run likewise.

An hourly automation asks the provider to keep that start for an hour
(automations.schedule.cache_ttl); a daily one keeps the provider's default."""

import json

from app.providers.adapters.fake import FakeAdapter
from app.providers.base import ChatRequest, Done, TextDelta
from app.runtime import turn_context
from tests.api.test_agent import (
    call,
    script,
    setup,
    workspace,  # noqa: F401 - autouse fixture
)
from tests.api.test_automations_reasoning import create
from tests.api.test_notifications_automations import fire
from tests.api.test_subagents import run_all
from tests.conftest import requires_db

pytestmark = requires_db


def stable_start(req: ChatRequest) -> str:
    """What a provider caches across runs: the tools, then the system prompt."""
    tools = [t.model_dump() for t in req.tools]
    return json.dumps(tools, sort_keys=True) + "\n" + (req.system or "")


def first_message_before_context(req: ChatRequest) -> list[str]:
    first = req.messages[0]
    return [
        b.text for b in first.content if b.type == "text" and not turn_context.is_context_block(b)
    ]


def context_of(req: ChatRequest) -> str:
    return turn_context.existing(req.messages[0]) or ""


async def test_two_runs_of_an_automation_send_the_same_start(authed):
    await setup(authed)
    a = await create(authed, prompt="check the bookings", notify="agent_decides")
    script(
        "check the bookings",
        [call("update_automation_state", note="reported booking #12"), Done("tool_use")],
        [TextDelta("Outcome: reported #12"), Done("end")],
    )
    await fire(authed, a)
    first = FakeAdapter.requests[-2]  # the run's first request (before the tool result)
    then = FakeAdapter.requests[-1]

    script("check the bookings", [TextDelta("Outcome: nothing new"), Done("end")])
    await fire(authed, a)  # an hour later
    second = FakeAdapter.requests[-1]

    # Tools in a fixed order, the system prompt without a date: the same bytes.
    assert [t.name for t in first.tools] == sorted(t.name for t in first.tools)
    assert stable_start(second) == stable_start(first)
    assert stable_start(then) == stable_start(first)  # and on every step of a run
    # The prompt itself is the same too, up to the turn context at its end.
    assert first_message_before_context(second) == first_message_before_context(first)
    assert first.messages[0].content[-1].text == context_of(first)
    # What changed between the runs is in the turn context, not before it.
    assert "Current date and time" in context_of(first)
    assert "Current date and time" not in (first.system or "")
    assert "reported booking #12" not in context_of(first)
    assert "reported booking #12" in context_of(second)
    assert "reported booking #12" not in (second.system or "")
    # Hourly: the start is kept for an hour, so the next run reads it.
    assert first.cache_ttl == "1h" and second.cache_ttl == "1h"


async def test_a_daily_automation_keeps_the_default_cache_lifetime(authed):
    await setup(authed)
    daily = {"kind": "cron", "cron": "0 8 * * *", "tz": "UTC"}
    a = await create(authed, prompt="morning summary", schedule=daily)
    script("morning summary", [TextDelta("done"), Done("end")])
    await fire(authed, a)
    assert FakeAdapter.requests[-1].cache_ttl is None


async def test_sub_agents_of_a_run_send_the_same_start(authed):
    await setup(authed, **{"agent.spawn": "autonomous"})
    a = await create(authed, prompt="research the bookings")
    script(
        "research the bookings",
        [
            call("run_subagent", task="count the bookings", tools=["list_tasks"]),
            call("run_subagent", task="count the guests", tools=["list_tasks"]),
            Done("tool_use"),
        ],
        [TextDelta("Outcome: counted"), Done("end")],
    )
    script("count the bookings", [TextDelta("3"), Done("end")])
    script("count the guests", [TextDelta("5"), Done("end")])
    run_id = await fire(authed, a)
    await run_all(authed, run_id)

    tasks = (["count the bookings"], ["count the guests"])
    subs = [r for r in FakeAdapter.requests if first_message_before_context(r)[:1] in tasks]
    assert len(subs) == 2
    assert stable_start(subs[0]) == stable_start(subs[1])
    assert "list_tasks" in [t.name for t in subs[0].tools]
    # They belong to an hourly automation: the same lifetime as its runs.
    assert {s.cache_ttl for s in subs} == {"1h"}
