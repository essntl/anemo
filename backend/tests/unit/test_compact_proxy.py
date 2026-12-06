"""Compact toolset proxy (`use_tool`): cache stability, savings, inspect & unwrap."""

import json
from types import SimpleNamespace

from jsonschema import Draft202012Validator

from app.tools.compact_proxy import (
    CORE_TOOL_NAMES,
    PROXY_TOOL_NAME,
    build_specs,
    describe_tool,
    unwrap_proxy_call,
)
from app.tools.mcp_tool import build as build_mcp_tool
from app.tools.registry import BUILTIN_TOOLS, get


def _total_chars(specs) -> int:
    return sum(
        len(
            json.dumps(
                {"name": s.name, "description": s.description, "input_schema": s.input_schema},
                ensure_ascii=False,
                separators=(",", ":"),
            )
        )
        for s in specs
    )


def test_compact_specs_shrink_full_toolset_and_stay_deterministic():
    full = build_specs(list(BUILTIN_TOOLS), compact=False)
    compact = build_specs(list(BUILTIN_TOOLS), compact=True)
    compact_again = build_specs(list(BUILTIN_TOOLS), compact=True)

    # Exact byte-for-byte determinism across calls (KV-cache prefix stability).
    assert compact == compact_again

    full_chars = _total_chars(full)
    compact_chars = _total_chars(compact)
    assert compact_chars < full_chars * 0.35

    names = {s.name for s in compact}
    assert PROXY_TOOL_NAME in names
    assert names - {PROXY_TOOL_NAME} <= CORE_TOOL_NAMES

    proxy = next(s for s in compact if s.name == PROXY_TOOL_NAME)
    Draft202012Validator.check_schema(proxy.input_schema)
    deferred_enum = proxy.input_schema["properties"]["name"]["enum"]
    expected_deferred = sorted(
        t.name for t in BUILTIN_TOOLS if not t.hidden and t.name not in CORE_TOOL_NAMES
    )
    assert deferred_enum == expected_deferred


def test_compact_specs_do_not_leave_dangling_cross_references():
    compact = build_specs(list(BUILTIN_TOOLS), compact=True)
    direct_names = {s.name for s in compact if s.name != PROXY_TOOL_NAME}
    deferred_names = {t.name for t in BUILTIN_TOOLS if not t.hidden} - direct_names
    for spec in compact:
        if spec.name == PROXY_TOOL_NAME:
            continue
        blob = json.dumps(
            {"description": spec.description, "input_schema": spec.input_schema},
            ensure_ascii=False,
        )
        for deferred in deferred_names:
            assert f"As in {deferred}" not in blob, (spec.name, deferred)


def test_compact_specs_include_mcp_tools_in_proxy_catalog():
    server = SimpleNamespace(
        id="00000000-0000-0000-0000-000000000001", slug="booking", name="Booking"
    )
    row = SimpleNamespace(
        name="search_hotels",
        description="Search hotels by city and dates for a trip.",
        input_schema={"type": "object", "properties": {"city": {"type": "string"}}},
        risk="safe",
        risk_override=None,
        annotations={},
    )
    mcp_tool = build_mcp_tool(server, row)  # type: ignore[arg-type]
    compact = build_specs([*BUILTIN_TOOLS, mcp_tool], compact=True)
    proxy = next(s for s in compact if s.name == PROXY_TOOL_NAME)
    assert mcp_tool.name in proxy.input_schema["properties"]["name"]["enum"]
    assert f"{mcp_tool.name}: [Booking]" in proxy.description


def test_small_toolsets_stay_direct_even_when_compact_requested():
    small = [get("read_file"), get("create_task"), get("list_tasks"), get("web_search")]
    assert build_specs(small, compact=True) == build_specs(small, compact=False)


def test_describe_tool_returns_self_contained_schema():
    # update_schedule normally points to create_schedule when both are offered; standalone
    # describe_tool must include its full fields and event types.
    payload = json.loads(describe_tool(get("update_schedule")))
    assert payload["name"] == "update_schedule"
    Draft202012Validator.check_schema(payload["input_schema"])
    text = json.dumps(payload, ensure_ascii=False)
    assert "As in create_schedule" not in text
    assert "FREQ=DAILY" in text
    assert "code_job.* (filter fields:" in text


def test_unwrap_proxy_call_handles_inspect_execute_and_errors():
    key = "__invalid__"

    # Inspect call (missing or null arguments)
    assert unwrap_proxy_call({"name": "create_task"}, invalid_json_key=key) == (
        "create_task",
        None,
        None,
    )
    assert unwrap_proxy_call(
        {"name": " create_task ", "arguments": None}, invalid_json_key=key
    ) == (
        "create_task",
        None,
        None,
    )

    # Execute call (dict or JSON-encoded object string)
    assert unwrap_proxy_call(
        {"name": "create_task", "arguments": {"title": "Buy milk"}}, invalid_json_key=key
    ) == ("create_task", {"title": "Buy milk"}, None)
    assert unwrap_proxy_call({"name": "list_tasks", "arguments": "{}"}, invalid_json_key=key) == (
        "list_tasks",
        {},
        None,
    )

    # Errors
    _, _, err = unwrap_proxy_call({key: "{bad"}, invalid_json_key=key)
    assert err and "valid JSON" in err
    _, _, err = unwrap_proxy_call({}, invalid_json_key=key)
    assert err and "'name'" in err
    _, _, err = unwrap_proxy_call(
        {"name": "create_task", "arguments": [1, 2]}, invalid_json_key=key
    )
    assert err and "JSON object" in err
    _, _, err = unwrap_proxy_call(
        {"name": "create_task", "arguments": "not json"}, invalid_json_key=key
    )
    assert err and "JSON object" in err
