"""Compact toolset proxy (`use_tool`): keeps core tools direct and defers the rest.

Sending 100+ built-in and MCP tool schemas on every request costs ~25–30k tokens of
cold prefill (slow on local LLMs). Putting less-frequent tools and MCP servers behind a
single fixed proxy tool keeps the prompt prefix static (KV-cache friendly across turns)
while cutting first-request tool tokens to ~5–7k.

How it works:
- Core everyday tools (`CORE_TOOL_NAMES`) stay directly in `tools` with full schemas.
- Deferred tools are listed by name + one-line summary in `use_tool`'s description, with
  their exact names in `use_tool`'s `name` enum.
- Calling `use_tool({"name": "<tool>"})` (no `arguments`) returns that tool's complete,
  self-contained JSON schema as a normal tool result (no prefix mutation).
- Calling `use_tool({"name": "<tool>", "arguments": {...}})` unwraps and executes the
  real tool through the normal validation, permission policy and approval flow.
"""

import json
import re
from typing import Any

from app.providers.base import ToolSpec
from app.tools.base import Tool
from app.tools.say_once import say_once

PROXY_TOOL_NAME = "use_tool"
# Only compact when the full toolset is big enough to be worth deferring (small allowlisted
# runs, such as Chat mode or focused automations, keep their tools direct).
COMPACT_MIN_CHARS = 18_000
MIN_DEFERRED_TOOLS = 4

# Everyday tools kept directly in `tools` even when compact_tools is enabled.
CORE_TOOL_NAMES: frozenset[str] = frozenset(
    {
        # Agent workflow
        "update_plan",
        "ask_user",
        "load_skill",
        "read_tool_output",
        "get_current_time",
        # Workspace files & chat attachments
        "list_files",
        "read_file",
        "find_files",
        "write_file",
        "edit_file",
        "create_folder",
        "move_path",
        "delete_path",
        "save_attachment",
        "attach_file",
        # Documents
        "list_documents",
        "search_documents",
        "read_document",
        "write_document",
        "edit_document",
        # Web & shell
        "web_search",
        "read_web_page",
        "run_shell",
        # Memory
        "remember",
        "search_memory",
    }
)

_MCP_PREFIX = re.compile(r"^\[From the MCP server [“\"]([^”\"]+)[”\"]\]\s*")
_CATALOG_BUDGET = 6_000
_CATALOG_HARD_CAP = 10_000


def _spec_chars(specs: list[ToolSpec]) -> int:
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


def _short_summary(description: str, limit: int) -> str:
    """First line/sentence of a tool description, trimmed cleanly to `limit` chars."""
    text = " ".join((description or "").split())
    text = _MCP_PREFIX.sub(r"[\1] ", text)
    if not text:
        return ""
    # Prefer stopping at the first sentence if it fits reasonably.
    sentence = text.split(". ", 1)[0].rstrip(".")
    chosen = sentence if 12 <= len(sentence) <= limit else text
    if len(chosen) <= limit:
        return chosen
    cut = chosen[: limit - 1].rsplit(" ", 1)[0]
    return (cut if len(cut) >= limit // 2 else chosen[: limit - 1]).rstrip(" ,;:") + "…"


def _catalog(deferred: list[Tool]) -> str:
    """One compact, deterministic catalog of deferred tools (sorted by name)."""
    for limit in (75, 45):
        entries = []
        for tool in deferred:
            summary = _short_summary(tool.description, limit)
            entries.append(f"{tool.name}: {summary}" if summary else tool.name)
        text = "; ".join(entries)
        if len(text) <= _CATALOG_BUDGET:
            return text
    names_only = ", ".join(t.name for t in deferred)
    if len(names_only) <= _CATALOG_HARD_CAP:
        return names_only
    return names_only[: _CATALOG_HARD_CAP - 1].rsplit(",", 1)[0] + "…"


def build_specs(tools: list[Tool], *, compact: bool = False) -> list[ToolSpec]:
    """The tool specs for a run (hidden tools excluded, sorted by name).

    With `compact=False`, every offered tool is listed directly (with `say_once`
    deduplication). With `compact=True`, core tools stay direct and the rest are folded
    into `use_tool` whenever the full list exceeds `COMPACT_MIN_CHARS`.
    """
    offered = sorted((t for t in tools if not t.hidden), key=lambda t: t.name)
    if not offered:
        return []
    all_names = frozenset(t.name for t in offered)
    full = say_once([t.spec(all_names) for t in offered])
    if not compact:
        return full

    direct = [t for t in offered if t.name in CORE_TOOL_NAMES]
    deferred = [t for t in offered if t.name not in CORE_TOOL_NAMES]
    if len(deferred) < MIN_DEFERRED_TOOLS or _spec_chars(full) <= COMPACT_MIN_CHARS:
        return full

    # Direct tools only cross-reference other direct tools (never deferred ones).
    direct_names = frozenset(t.name for t in direct)
    direct_specs = say_once([t.spec(direct_names) for t in direct])
    proxy = ToolSpec(
        name=PROXY_TOOL_NAME,
        description=(
            "Inspect or invoke an additional tool not listed directly. Call with only `name` "
            "to read its full parameter schema; call with `name` and `arguments` to run it "
            "(for zero-argument tools, pass `arguments: {}` directly). "
            f"Available tools: {_catalog(deferred)}"
        ),
        input_schema={
            "type": "object",
            "properties": {
                "name": {
                    "type": "string",
                    "enum": [t.name for t in deferred],
                    "description": "Exact tool name from the list above",
                },
                "arguments": {
                    "type": "object",
                    "description": "Arguments for the tool. Omit to inspect its parameters first",
                },
            },
            "required": ["name"],
        },
    )
    return sorted([*direct_specs, proxy], key=lambda s: s.name)


def describe_tool(tool: Tool) -> str:
    """A deferred tool's standalone spec as compact JSON (no pointers to other tools)."""
    spec = tool.spec(())
    return json.dumps(
        {"name": spec.name, "description": spec.description, "input_schema": spec.input_schema},
        ensure_ascii=False,
        separators=(",", ":"),
    )


def unwrap_proxy_call(
    raw_input: dict[str, Any], *, invalid_json_key: str
) -> tuple[str | None, dict[str, Any] | None, str | None]:
    """Parse a `use_tool` call's input into `(target_name, arguments_or_None, error)`.

    `arguments_or_None` is `None` for an inspect call, or a dict for an execute call.
    """
    if invalid_json_key in raw_input:
        return None, None, "The tool arguments were not valid JSON. Try again."
    name = raw_input.get("name")
    if not isinstance(name, str) or not name.strip():
        return None, None, "Invalid arguments for use_tool: 'name' must be a non-empty tool name."
    target = name.strip()
    if "arguments" not in raw_input or raw_input["arguments"] is None:
        return target, None, None
    args = raw_input["arguments"]
    err_obj = "Invalid arguments for use_tool: 'arguments' must be a JSON object."
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except json.JSONDecodeError:
            return target, None, err_obj
    if not isinstance(args, dict):
        return target, None, err_obj
    return target, args, None
