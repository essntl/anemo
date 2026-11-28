"""A plugin's activity in the Dynamic Island (docs/specs/27-plugin-platform-gaps.md §2): the
declarative state (island.set / island.clear), shared by every tab through the server, the
alert limit of one a minute, muting in Settings > Island, and the island slot's rules."""

from typing import Any

from app.core.redis import get_redis
from app.events import bus
from tests.api.test_plugins import (
    approve,
    call,
    code_of,
    install_zip,
    manifest,
    package_files,
    zipped,
)
from tests.conftest import requires_db

pytestmark = requires_db

PLUGIN = "artem.ruter"


def island_manifest(**changes: Any) -> dict[str, Any]:
    data = manifest(PLUGIN, permissions=[])
    data["contributes"]["ui"].append({"id": "island", "slot": "island", "title": "Departures"})
    data.update(changes)
    return data


async def install(authed, data: dict[str, Any] | None = None) -> dict[str, Any]:
    detail = await install_zip(authed, package_files(data or island_manifest()))
    return await approve(authed, detail, "1.0.0")


async def global_events(after: str) -> list[tuple[str, dict[str, Any]]]:
    batch = await bus.read({bus.GLOBAL_STREAM: after}, None, 100)
    return [bus.decode(fields) for _, entries in batch for _, fields in entries]


async def latest_id() -> str:
    return await bus.latest_global_id() or "0-0"


async def test_set_shows_the_state_to_every_tab_and_clear_removes_it(authed):
    await install(authed)
    await get_redis().delete(f"plugin-island:{PLUGIN}")
    before = await latest_id()
    params = {"text": "31 → Tøyen  3 min", "icon": "bus", "badge": "3", "tone": "info"}
    r = await call(authed, PLUGIN, "island.set", params)
    assert r.status_code == 200, r.text
    assert "expiresAt" in r.json()["result"]

    events = [e for e in await global_events(before) if e[0] == "plugin.island"]
    assert events[-1][1]["plugin"] == PLUGIN
    assert events[-1][1]["state"]["text"] == "31 → Tøyen 3 min"  # whitespace folded

    listed = (await authed.get("/api/plugins/island")).json()["activities"]
    assert [(a["plugin"], a["ui"], a["state"]["badge"]) for a in listed] == [
        (PLUGIN, "island", "3")
    ]

    assert (await call(authed, PLUGIN, "island.clear")).status_code == 200
    assert (await authed.get("/api/plugins/island")).json()["activities"] == []


async def test_the_state_is_short_plain_and_strict(authed):
    await install(authed)
    for bad in (
        {"text": "x" * 41},
        {"text": ""},
        {"text": "ok", "badge": "123456789"},
        {"text": "ok", "progress": 2},
        {"text": "ok", "tone": "red"},
        {"text": "ok", "icon": "<svg>"},
        {"text": "ok", "html": "<b>hi</b>"},
        {"text": "ok", "ttl": 5},
    ):
        assert code_of(await call(authed, PLUGIN, "island.set", bad)) == "invalid_params", bad


async def test_a_plugin_without_an_island_ui_may_not_use_it(authed):
    detail = await install_zip(authed, package_files(manifest("artem.other", permissions=[])))
    await approve(authed, detail, "1.0.0")
    r = await call(authed, "artem.other", "island.set", {"text": "hi"})
    assert code_of(r) == "permission_denied"


async def test_alerts_are_limited_to_one_a_minute(authed):
    await install(authed)
    await get_redis().delete(f"plugin-island-alert:{PLUGIN}")
    before = await latest_id()
    first = await call(authed, PLUGIN, "island.alert", {"text": "Bus in 3 min", "icon": "bus"})
    assert first.json()["result"] == {"shown": True}
    second = await call(authed, PLUGIN, "island.alert", {"text": "Bus in 2 min"})
    assert code_of(second) == "rate_limited"
    alerts = [e for e in await global_events(before) if e[0] == "plugin.island.alert"]
    assert [a[1]["text"] for a in alerts] == ["Bus in 3 min"]
    # No sound: an alert carries only text, an icon and a tone.
    assert set(alerts[0][1]) == {"plugin", "text", "icon", "tone"}


async def test_a_muted_plugin_sends_no_alerts(authed):
    await install(authed)
    await get_redis().delete(f"plugin-island-alert:{PLUGIN}")
    r = await authed.put("/api/settings/island", json={"muted_plugins": [PLUGIN]})
    assert r.status_code == 200, r.text
    before = await latest_id()
    r = await call(authed, PLUGIN, "island.alert", {"text": "Bus in 3 min"})
    assert r.json()["result"] == {"shown": False}
    assert not [e for e in await global_events(before) if e[0] == "plugin.island.alert"]


async def test_switching_the_plugin_off_clears_its_state(authed):
    await install(authed)
    await call(authed, PLUGIN, "island.set", {"text": "hi"})
    r = await authed.patch(f"/api/plugins/{PLUGIN}", json={"enabled": False})
    assert r.status_code == 200, r.text
    assert await get_redis().get(f"plugin-island:{PLUGIN}") is None


async def test_island_slot_rules(authed):
    data = island_manifest()
    data["contributes"]["ui"].append({"id": "second", "slot": "island", "title": "Two"})
    r = await authed.post(
        "/api/plugins/install/zip",
        files={"file": ("p.zip", zipped(package_files(data)), "application/zip")},
    )
    assert r.status_code == 400, r.text
    assert "at most one island activity" in r.text
