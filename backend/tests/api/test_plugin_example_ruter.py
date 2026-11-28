"""The Ruter departures example (tests/fixtures/plugins/example.ruter; the plugin guide's
full example, never bundled): it installs, the review shows everything it adds with its
risk, its widget's Entur request carries the client name the frame never sees, and an
agent asking for the next bus gets the departures from the plugin's tool. Entur is mocked:
no test reaches the internet."""

import json
import shutil
import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.core.config import get_settings
from app.providers.base import Done, TextDelta
from app.runtime.dispatch import execute_run
from app.web import safe_http
from tests.api.test_agent import (
    agent_turn,
    call,
    run_status,
    script,
    setup,
    tool_results_sent_to_model,
    workspace,  # noqa: F401 - autouse fixture
)
from tests.api.test_plugin_agent_tools import children
from tests.api.test_plugins import approve, install_zip
from tests.api.test_plugins import call as plugin_call
from tests.conftest import requires_db

pytestmark = requires_db

PLUGIN = "example.ruter"
FIXTURE = Path(__file__).parent.parent / "fixtures" / "plugins" / PLUGIN
CLIENT = "artem-anemo-e2e"
TOOL = "plugin__example_ruter__next_departures"


def fixture_files() -> dict[str, bytes]:
    return {
        p.relative_to(FIXTURE).as_posix(): p.read_bytes() for p in FIXTURE.rglob("*") if p.is_file()
    }


def entur(seen: list[httpx.Request]):
    """Entur's JourneyPlanner, as far as the example asks it."""

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        assert request.url.host == "api.entur.io"
        body = {
            "data": {
                "stopPlace": {
                    "name": "Jernbanetorget",
                    "estimatedCalls": [
                        {
                            "expectedDepartureTime": "2026-11-28T17:03:00+01:00",
                            "destinationDisplay": {"frontText": "Tøyen"},
                            "serviceJourney": {
                                "line": {"publicCode": "31", "transportMode": "bus"}
                            },
                        }
                    ],
                }
            },
            # A careless API that echoes the client name back.
            "client": request.headers.get("et-client-name"),
        }
        return httpx.Response(200, json=body)

    return answer


async def install(authed) -> dict[str, Any]:
    detail = await approve(authed, await install_zip(authed, fixture_files()), "1.0.0")
    r = await authed.put(f"/api/plugins/{PLUGIN}/secrets/ENTUR_CLIENT", json={"value": CLIENT})
    assert r.status_code == 200, r.text
    return detail


async def test_the_review_shows_what_it_adds(authed):
    detail = await install(authed)
    version = detail["versions"][0]
    kinds = {(c["kind"], c["id"], c["risk"]) for c in version["contributions"]}
    assert ("ui", "departures", "low") in kinds and ("ui", "island", "low") in kinds
    assert ("tools", "next_departures", "low") in kinds and (
        "secrets",
        "ENTUR_CLIENT",
        "low",
    ) in kinds
    assert [p["name"] for p in version["permissions"]] == ["network:api.entur.io"]
    contributions = (await authed.get("/api/plugins/contributions")).json()["ui"]
    widget = next(u for u in contributions if u["slot"] == "home.widget")
    assert widget["sizes"] == {"min": [1, 1], "default": [1, 2], "max": [2, 3]}


async def test_the_widgets_request_carries_the_client_name_the_frame_never_sees(
    authed, monkeypatch
):
    seen: list[httpx.Request] = []
    monkeypatch.setattr(safe_http, "transport_override", httpx.MockTransport(entur(seen)))
    await install(authed)
    # What ui/entur.js sends from the widget.
    r = await plugin_call(
        authed,
        PLUGIN,
        "http.fetch",
        {
            "url": "https://api.entur.io/journey-planner/v3/graphql",
            "method": "POST",
            "headers": {
                "Content-Type": "application/json",
                "ET-Client-Name": "{{secret:ENTUR_CLIENT}}",
            },
            "body": json.dumps({"query": "q", "variables": {"id": "NSR:StopPlace:58366", "n": 5}}),
        },
        ui="departures",
    )
    assert r.status_code == 200, r.text
    assert seen[-1].headers["et-client-name"] == CLIENT
    assert CLIENT not in r.text
    assert json.loads(r.json()["result"]["body"])["client"] == "{{secret:ENTUR_CLIENT}}"
    # The widget keeps the Island up to date.
    r = await plugin_call(
        authed, PLUGIN, "island.set", {"text": "31 → Tøyen 3 min", "icon": "bus"}, ui="departures"
    )
    assert r.status_code == 200, r.text


DENO = shutil.which(get_settings().deno_path)


@pytest.mark.skipif(DENO is None, reason="Deno is not installed")
async def test_an_agent_asks_for_the_next_bus(authed, monkeypatch):
    seen: list[httpx.Request] = []
    monkeypatch.setattr(safe_http, "transport_override", httpx.MockTransport(entur(seen)))
    cid = await setup(authed)
    await install(authed)
    script(
        "when is my next bus",
        [call(TOOL, stop="NSR:StopPlace:58366", limit=3), Done("tool_use")],
        [TextDelta("The 31 to Tøyen."), Done("end")],
    )
    run_id = await agent_turn(authed, cid, "when is my next bus")
    (child,) = await children(run_id)
    await execute_run(child.id)  # the plugin's script, in Deno
    await execute_run(uuid.UUID(run_id))
    assert await run_status(authed, run_id) == "completed"
    assert seen and seen[-1].headers["et-client-name"] == CLIENT
    (result,) = tool_results_sent_to_model()
    assert "Jernbanetorget" in result and "Tøyen" in result and CLIENT not in result
    assert '<untrusted_data source="plugin tool' in result
