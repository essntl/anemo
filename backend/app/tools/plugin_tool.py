"""Plugin scripts as agent tools (docs/specs/27-plugin-platform-gaps.md §6).

A plugin's `contributes.tools` item becomes a Tool named `plugin__<id>__<name>` with the
capability `plugins.tool.<plugin id>.<name>` (Settings > Agent permissions > "Plugin tools")
and the plugin's declared risk, so every call goes through the policy engine like any
other tool. Calling it runs the plugin's script with the arguments as its input: the agent
loop starts a script run as a child of its run and the tool call waits for it, holding no
worker, the way it waits for a sub-agent (runtime/agent.py). The script acts on the
plugin's own permissions. What it returns reaches the model only inside an
`<untrusted_data>` block: data, never instructions.

A run offers the tools of the plugins that were enabled and approved when it started
(`snapshot`), and only while that same version is still the approved one (`for_run`).
"""

import json
from typing import Any, ClassVar

from jsonschema import Draft202012Validator
from pydantic import RootModel, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.features.automations import service as automations
from app.features.automations.models import Automation
from app.features.plugins import gate
from app.features.plugins.manifest import ToolItem, agent_tool_name, load
from app.features.plugins.models import Plugin, PluginResource, PluginVersion
from app.features.runs.models import Run
from app.policy.models import Action, Risk
from app.providers.base import ToolSpec
from app.tools.base import Tool, ToolContext, ToolResult
from app.tools.untrusted import untrusted

CAPABILITY_PREFIX = "plugins.tool."
MAX_RESULT_CHARS = 60_000


def capability(plugin_id: str, name: str) -> str:
    return f"{CAPABILITY_PREFIX}{plugin_id}.{name}"


def _input_model(schema: dict[str, Any]) -> type[RootModel[dict[str, Any]]]:
    """Arguments checked against the tool's JSON Schema (checked valid at install)."""
    validator = Draft202012Validator(schema)

    class PluginToolInput(RootModel[dict[str, Any]]):
        @model_validator(mode="after")
        def _matches_schema(self) -> "PluginToolInput":
            problems = sorted(validator.iter_errors(self.root), key=lambda e: list(e.path))
            if problems:
                first = problems[0]
                where = ".".join(str(p) for p in first.path)
                raise ValueError(f"{where + ': ' if where else ''}{first.message}"[:300])
            return self

    return PluginToolInput


class PluginToolBase(Tool):
    """Filled in per tool by build(). The agent loop runs it (it starts a script run);
    `run()` itself only answers when something calls it outside the loop."""

    plugin_id: ClassVar[str]
    plugin_name: ClassVar[str]
    version_hash: ClassVar[str]
    script_id: ClassVar[str]
    risk: ClassVar[Risk]
    schema: ClassVar[dict[str, Any]]
    idempotent = False  # a script may change things: never repeated after a crash
    timeout_s = 600.0

    def spec(self, offered: Any = ()) -> ToolSpec:
        return ToolSpec(name=self.name, description=self.description, input_schema=self.schema)

    def changes(self, args: Any) -> bool:
        return self.risk != "safe"

    def actions(self, args: Any, ctx: ToolContext) -> list[Action]:
        brief = json.dumps(args.root, ensure_ascii=False, default=str)
        return [
            Action(
                capability=self.capability,
                risk=self.risk,
                summary=f"{self.plugin_name}: {self.script_id} {brief[:160]}",
            )
        ]

    async def run(self, args: Any, ctx: ToolContext) -> ToolResult:
        return ToolResult(content="This tool runs in an agent's turn only.", is_error=True)


def build(plugin: Plugin, version: PluginVersion, item: ToolItem) -> Tool:
    attributes = {
        "name": agent_tool_name(plugin.plugin_id, item.name),
        "description": f"[From the plugin “{plugin.name}”] {item.description}",
        "capability": capability(plugin.plugin_id, item.name),
        "Input": _input_model(item.input_schema),
        "plugin_id": plugin.plugin_id,
        "plugin_name": plugin.name,
        "version_hash": version.hash,
        "script_id": item.script,
        "risk": item.risk,
        "schema": {
            **item.input_schema,
            "type": "object",
            "properties": item.input_schema.get("properties", {}),
        },
    }
    return type("PluginTool", (PluginToolBase,), attributes)()  # type: ignore[no-any-return]


async def _running(db: AsyncSession) -> list[tuple[Plugin, PluginVersion]]:
    if await gate.kill_switch_on(db):
        return []
    rows = await db.execute(
        select(Plugin, PluginVersion)
        .join(PluginVersion, PluginVersion.id == Plugin.approved_version_id)
        .where(Plugin.enabled, Plugin.error.is_(None))
        .order_by(Plugin.plugin_id)
    )
    return [(p, v) for p, v in rows.all() if v.manifest.get("contributes", {}).get("tools")]


async def snapshot(db: AsyncSession) -> list[dict[str, str]]:
    """For a starting run: the plugins whose tools it gets (by the version's hash)."""
    return [{"plugin": p.plugin_id, "hash": v.hash} for p, v in await _running(db)]


async def for_run(db: AsyncSession, refs: list[dict[str, str]]) -> list[Tool]:
    """The run's plugin tools now: a plugin switched off, or changed to another version
    since the run started, offers none (the run didn't agree to the new version)."""
    wanted = {ref["plugin"]: ref["hash"] for ref in refs}
    tools: list[Tool] = []
    for plugin, version in await _running(db):
        if wanted.get(plugin.plugin_id) != version.hash:
            continue
        manifest = load(version.manifest)
        tools += [build(plugin, version, item) for item in manifest.contributes.tools]
    return tools


async def start(db: AsyncSession, parent: Run, tool: PluginToolBase, args: Any) -> Run:
    """A run of the tool's script for this call, as a child of the agent's run (the call
    waits for it; finishing it wakes the parent). Raises AppError when it can't start (the
    plugin is off, its script is gone). Adds to the caller's transaction."""
    from app.core.errors import Conflict

    plugin = await db.scalar(select(Plugin).where(Plugin.plugin_id == tool.plugin_id))
    row = (
        await db.scalar(
            select(PluginResource).where(
                PluginResource.plugin_id == plugin.id,
                PluginResource.kind == "scripts",
                PluginResource.item_id == tool.script_id,
            )
        )
        if plugin is not None
        else None
    )
    automation = await db.get(Automation, row.object_id) if row is not None else None
    if automation is None or not automation.enabled:
        raise Conflict(
            f"The plugin's script {tool.script_id} isn't available.", code="plugin_unavailable"
        )
    child = await automations.start_run(db, automation, trigger="tool", script_input=args.root)
    child.parent_run_id = parent.id
    await db.flush()
    return child


def result_for(child: Run, tool_name: str) -> ToolResult:
    """What the agent is told when the script run is done: its result as data."""
    data = {"child_run_id": str(child.id), "plugin_tool": tool_name}
    if child.status == "completed":
        result = (child.options.get("script") or {}).get("result")
        text = json.dumps(result, ensure_ascii=False, indent=1, default=str)
        if len(text) > MAX_RESULT_CHARS:
            text = text[:MAX_RESULT_CHARS] + "\n… (cut off)"
        return ToolResult(content=untrusted(f"plugin tool {tool_name}", text), data=data)
    if child.status == "cancelled":
        return ToolResult(content="The plugin's script was stopped.", is_error=True, data=data)
    reason = (child.error or {}).get("message") or "unknown error"
    return ToolResult(
        content=untrusted(f"plugin tool {tool_name}", f"The plugin's script failed: {reason}"),
        is_error=True,
        data=data,
    )
