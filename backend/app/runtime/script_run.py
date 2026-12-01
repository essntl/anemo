"""Executes script runs in the worker (docs/specs/08-automation-scripts.md §5–7).

A script run is a run of an automation of kind "script": its approved code runs in the
sandbox (script_sandbox.py) and asks the worker for everything it does. For each request
the worker here:

  - checks the tool is on the approved version's list, and a web address on its hosts,
  - asks the permission engine exactly as the agent loop does (runtime/tool_calls.py),
  - records the call as a tool call of the run (its timeline), runs it as the run's actor
    (provenance: automation:<id>/<run id>) and records what it changed (record_change),
  - and answers.

A call that needs approval follows the automation's `on_ask`. With "pause" the process is
stopped and the run waits for the user, holding no worker. When the run is queued again,
the script starts from the top and every call it already made is answered from its
tool-call rows (the journal, matched by position, tool and arguments) instead of running
again; the approved call then runs, and the script goes on. `anemo.think()` is a
sub-agent run the script run waits for the same way.

Nothing but the approved version, by its hash, ever runs.
"""

import asyncio
import json
import logging
import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.events import bus
from app.features.automations import scripts
from app.features.automations import service as automations
from app.features.automations.models import Automation
from app.features.plugins import gate as plugin_gate
from app.features.plugins import permissions as plugin_permissions
from app.features.profiles import service as profiles
from app.features.profiles.models import AgentProfile
from app.features.runs import service as runs
from app.features.runs.models import Run
from app.features.settings import service as settings_service
from app.features.settings.sections import NavigationSettings
from app.policy.models import Limits, Policy
from app.policy.presets import compile_ceiling, compile_policy, level_for
from app.runtime import subagents
from app.runtime.agent_common import limit_message
from app.runtime.agent_finalize import finalize
from app.runtime.agent_start import pick_up
from app.runtime.lifecycle import drive_until_stopped
from app.runtime.script_common import (
    MAX_LOG_CHARS,
    MAX_RESULT_CHARS,
    Ended,
    answer_text,
    failure_text,
    get_run,
)
from app.runtime.script_sandbox import SandboxLimits, ScriptCrashed, get_runner
from app.runtime.script_steps import ScriptSteps
from app.tools import mcp_tool, registry
from app.tools.base import Tool
from app.tools.builtin.browser import BROWSER_TOOLS
from app.tools.builtin.computer import COMPUTER_TOOLS
from app.web.settings import WebSettings
from app.workspace.access import WorkspaceSettings

log = logging.getLogger(__name__)


class ScriptRun(ScriptSteps):
    """Drives one script run until it ends, waits for the user or a think step, or hits a
    limit."""

    # Its parts, each in its own module: script_base (state), script_calls, script_steps;
    # script_common has what they share.

    async def drive(self) -> Ended:
        async with get_sessionmaker()() as db:
            run = await get_run(db, self.run_id)
            left = self.policy.limits.max_runtime_s - float(run.totals.get("active_s", 0.0))
        if left <= 0:
            return Ended("limit", "time")
        try:
            async with asyncio.timeout(left):
                return await self._talk()
        except TimeoutError:
            return Ended("limit", "time")

    async def _talk(self) -> Ended:
        try:
            process = await get_runner().start(
                self.version.code, scripts.folder(self.automation_id), SandboxLimits()
            )
        except ScriptCrashed as exc:
            return Ended("failed", str(exc))
        try:
            await process.send({"type": "start", "input": self.input})
            position = 0
            while True:
                message = await process.receive()
                if message is None:
                    problem = process.problem()
                    return Ended(
                        "failed",
                        "The script stopped without a result."
                        + (f"\n\n{problem}" if problem else ""),
                    )
                kind = message.get("type")
                if kind == "log":
                    if not self._log(str(message.get("text", ""))):
                        return Ended(
                            "failed",
                            f"The script's log is longer than {MAX_LOG_CHARS:,} characters.",
                        )
                elif kind in ("call", "think", "method"):
                    handle = {"call": self._call, "think": self._think, "method": self._method}
                    reply = await handle[kind](position, message)
                    position += 1
                    if isinstance(reply, Ended):
                        return reply
                    await process.send(reply)
                elif kind == "done":
                    result = message.get("result")
                    if len(json.dumps(result, ensure_ascii=False)) > MAX_RESULT_CHARS:
                        return Ended(
                            "failed", f"The result is larger than {MAX_RESULT_CHARS:,} characters."
                        )
                    return Ended("completed", result=result)
                elif kind == "error":
                    return Ended(
                        "failed", "The script failed: " + str(message.get("message"))[:4000]
                    )
                else:
                    return Ended("failed", "The script sent a message the worker doesn't know.")
        except ScriptCrashed as exc:
            problem = process.problem()
            return Ended(
                "failed", f"The script stopped: {exc}." + (f"\n\n{problem}" if problem else "")
            )
        finally:
            await process.stop()

    async def record(self, ended: Ended) -> None:
        """Save how this segment ended: finished, failed, or waiting for the user or a
        think step."""
        async with get_sessionmaker()() as db:
            run = await get_run(db, self.run_id)
            self.checkpoint_time(run)
            logged = "\n".join(self.segment.log)
            run.options = {
                **run.options,
                "script": {**(run.options.get("script") or {}), "log": logged},
            }
            limits = self.policy.limits
            if ended.kind == "completed":
                run.options = {
                    **run.options,
                    "script": {**run.options["script"], "result": ended.result},
                }
                run.totals = {**run.totals, "text": answer_text(ended.result, self.segment.log)}
                await finalize(db, run, "completed")
            elif ended.kind == "cancelled":
                await finalize(db, run, "cancelled")
            elif ended.kind == "failed":
                run.totals = {**run.totals, "text": failure_text(ended.message, self.segment.log)}
                await finalize(db, run, "failed", error=ended.message[:2000])
            elif ended.kind == "limit":
                note = limit_message(ended.message, limits, own=True)
                run.totals = {**run.totals, "text": failure_text(note, self.segment.log)}
                await finalize(db, run, "failed", error=note)
            elif ended.kind == "blocked":
                run.options = {**run.options, "no_retry": True}  # it would stop the same way
                error = (
                    f"Stopped because an action needed your approval: {ended.message}. "
                    "(This automation is set to stop when approval is needed.)"
                )
                run.totals = {**run.totals, "text": failure_text(error, self.segment.log)}
                await finalize(db, run, "failed", error=error)
            elif ended.kind == "paused":
                run.pause_requested = False
                await runs.set_status(db, run, "paused")
            elif ended.kind == "waiting":
                await runs.set_status(db, run, "waiting_approval")
                await bus.publish_global(
                    "approval.requested",
                    {
                        "run_id": str(run.id),
                        "conversation_id": str(run.conversation_id)
                        if run.conversation_id
                        else None,
                    },
                )
                await automations.on_needs_approval(db, run)
            elif ended.kind == "waiting_child":
                await runs.set_status(db, run, "waiting_subagent")
                await subagents.wake_parent(db, run.id)  # it may have finished already


async def snapshot_script(db: AsyncSession, run: Run, automation: Automation) -> None:
    """Freeze what the run may do, as an agent automation run's snapshot does
    (agent_snapshot.snapshot_run): the profile's permissions, the automation's limits, the
    MCP tools and the parts of the app that are off. Its think steps (sub-agents) inherit
    it; `automation.tools` is what they are offered: the version's think tools."""
    profile = await db.get(AgentProfile, automation.profile_id) if automation.profile_id else None
    settings = await profiles.effective_settings(db, profile)
    cap = (await automations.protections(db)).max_run_minutes * 60
    runtime = min(automation.max_runtime_s or settings.limits.max_runtime_s, cap)
    own: dict[str, Any] = {"max_runtime_s": runtime, "max_subagent_depth": 1}
    if automation.max_tool_calls is not None:
        own["max_tool_calls"] = automation.max_tool_calls
    limits: Limits = settings.limits.model_copy(update=own)
    settings = settings.model_copy(update={"limits": limits, "plan_review": "off"})
    policy, ceiling = compile_policy(settings), compile_ceiling(settings)
    # A plugin's script acts on the permissions the user granted the plugin, not on the
    # agent levels (docs/specs/CONTRACTS-plugins.md §4.3): they are what the user reviewed
    # for it. The ceiling, the fixed rules and the automation's on_ask still apply.
    if owner := await plugin_gate.owner_grants(db, "automation", automation.id):
        policy = plugin_permissions.grants_policy(*owner)
    mcp_refs: list[dict[str, str]] = []
    if level_for(settings, "mcp.*") != "deny":
        mcp_refs, mcp_rules = await mcp_tool.snapshot(db)
        policy.rules = [*mcp_rules, *policy.rules]
    workspace = await settings_service.get_section(db, WorkspaceSettings, "workspace")
    web = await settings_service.get_section(db, WebSettings, "web")
    navigation = await settings_service.get_section(db, NavigationSettings, "navigation")
    version_hash = (run.options.get("script") or {}).get("hash")
    version = await scripts.load_approved(db, automation.id, version_hash or "")
    run.policy = {
        "policy": policy.model_dump(by_alias=True),
        "ceiling": ceiling.model_dump(by_alias=True) if ceiling else None,
        "workspace": workspace.model_dump(),
        "web": web.model_dump(),
        "plan_review": "off",
        "skills": [],
        "profile": {"id": str(profile.id), "name": profile.name} if profile else None,
        "project": None,
        "memory": False,
        "off": list(navigation.off),
        "mcp_tools": mcp_refs,
        "browser": False,
        "my_browser": False,
        "computer": False,
        "automation": {
            "id": str(automation.id),
            "name": automation.name,
            "on_ask": automation.on_ask,
            "notify": automation.notify,
            "tools": list(version.think_tools) if version else [],
            "contacts_allowed": list(automation.contact_tools_allowed or []),
            "limit_fails": True,
        },
        "ancestors": [],
        "time_zone": await settings_service.user_timezone(db),
        "default_model_id": str(profile.default_model_id)
        if profile and profile.default_model_id
        else None,
    }


async def tools_for(
    db: AsyncSession, snapshot: dict[str, Any], names: list[str]
) -> dict[str, Tool]:
    """The tools of the version's list that a script can use now."""
    turned_off = registry.tools_of(snapshot.get("off") or ())
    unusable = {t.name for t in [*BROWSER_TOOLS, *COMPUTER_TOOLS]}
    unusable |= scripts.NOT_FOR_SCRIPTS | scripts.SCRIPT_TOOL_NAMES | turned_off
    found: dict[str, Tool] = {}
    for name in names:
        tool = registry.get(name)
        if tool is not None and name not in unusable:
            found[name] = tool
    if any(n.startswith("mcp__") for n in names):
        for tool in await mcp_tool.for_run(db, snapshot.get("mcp_tools") or []):
            if tool.name in names:
                found[tool.name] = tool
    return found


async def _keep_event(db: AsyncSession, run: Run) -> None:
    """A run started by an event keeps the event's data with it (on its first segment), so
    the script gets the same input after a wait, and after the event is pruned."""
    info = run.options.get("event")
    if not isinstance(info, dict) or not info.get("id"):
        return
    from app.features.triggers.models import TriggerEvent

    try:
        row = await db.get(TriggerEvent, uuid.UUID(str(info["id"])))
    except ValueError:
        row = None
    event = {
        "type": info.get("type"),
        "at": info.get("at"),
        "subject": info.get("subject"),
        "coalesced": info.get("coalesced") or 1,
        "data": row.data if row is not None else None,
    }
    run.options = {**run.options, "script": {**(run.options.get("script") or {}), "event": event}}


async def _prepare(run_id: uuid.UUID) -> ScriptRun | None:
    """Pick the run up and build it from its snapshot (taken now for a new run). None
    when there is nothing to drive."""
    async with get_sessionmaker()() as db:
        run = await db.get(Run, run_id)
        if run is None or not await pick_up(db, run):
            return None
        if not await automations.may_start(db, run):
            return None
        automation = await db.get(Automation, run.automation_id) if run.automation_id else None
        digest = (run.options.get("script") or {}).get("hash") or ""
        version = await scripts.load_approved(db, automation.id, digest) if automation else None
        if automation is None or version is None:
            # Only approved code runs, and only the version the run was started with.
            await finalize(
                db,
                run,
                "failed",
                error="The approved version of this script is gone or was changed, so nothing ran.",
            )
            return None
        if run.policy is None:
            await snapshot_script(db, run, automation)
            await _keep_event(db, run)
        assert run.policy is not None
        policy = Policy.model_validate(run.policy["policy"])
        ceiling = (
            Policy.model_validate(run.policy["ceiling"]) if run.policy.get("ceiling") else None
        )
        workspace = WorkspaceSettings.model_validate(run.policy.get("workspace") or {})
        web = WebSettings.model_validate(run.policy.get("web") or {})
        tools = await tools_for(db, run.policy, list(version.tools))
        actor = runs.actor_for(run)
        await runs.set_status(db, run, "running")  # commits
        return ScriptRun(run, automation, version, tools, policy, ceiling, workspace, web, actor)


async def execute_script_run(run_id: uuid.UUID) -> None:
    """Set the run up, let the script run until it ends or has to wait, then record how."""
    script_run = await _prepare(run_id)
    if script_run is None:
        return
    driven = await drive_until_stopped(run_id, script_run.drive())
    if driven.cancelled:
        ended = Ended("cancelled")
    elif driven.error is not None:
        ended = Ended("failed", driven.error)
    else:
        ended = driven.value or Ended("failed", "The script stopped without a result.")
    await script_run.record(ended)
