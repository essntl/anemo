"""Runs an agent step starts (sub-agents, plugin scripts), noting changes, and finishing a
tool call's row (runtime/agent.py)."""

import asyncio
import logging
import time
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.features.automations import service as automations
from app.features.runs.models import TERMINAL_STATUSES, Run, ToolCall
from app.runtime import (
    citations,
    outputs,
    subagents,
    tool_calls,
)
from app.runtime.agent_compaction import AgentCompaction
from app.tools import plugin_tool
from app.tools.base import Tool, ToolResult

log = logging.getLogger(__name__)


class AgentSubRuns(AgentCompaction):
    def _root_run_id(self, run: Run) -> uuid.UUID:
        return run.root_run_id or run.id

    async def _note_change(
        self, db: AsyncSession, run: Run, row: ToolCall, tool: Tool, args: Any, result: ToolResult
    ) -> None:
        """Automation runs: a call that changed something goes into the run's list of
        changes (a sub-agent's into the automation run it works for)."""
        if self.automation is None:
            return
        change = tool_calls.change_for(tool, args, row.actions, result)
        if change is not None:
            await automations.record_change(db, self._root_run_id(run), change)

    # -- sub-agents ----------------------------------------------------------------

    async def _start_subagent(self, db: AsyncSession, run: Run, row: ToolCall, args: Any) -> None:
        """Start a sub-agent for this tool call. The call stays open ("waiting_child")
        until the sub-agent has finished; see runtime/subagents.py."""
        active = float(run.totals.get("active_s", 0.0)) + (time.monotonic() - self.segment_start)
        try:
            child = await subagents.spawn(
                db,
                run,
                task=args.task,
                profile_name=args.profile,
                tools=args.tools,
                model_name=args.model,
                max_depth=self.policy.limits.max_subagent_depth,
                budget=subagents.remaining_budget(run, self.policy.limits, active),
            )
        except subagents.SpawnRefused as exc:
            await self._finish_row(db, row, "failed", ToolResult(content=str(exc), is_error=True))
            return
        row.status, row.started_at = "waiting_child", datetime.now(UTC)
        row.result_data = {"child_run_id": str(child.id)}
        await db.commit()
        await self._emit("tool.started", {"tool_call_id": str(row.id), "tool": "run_subagent"})
        await self._emit("subrun.started", {"tool_call_id": str(row.id), "run_id": str(child.id)})

    async def _start_plugin_script(
        self, db: AsyncSession, run: Run, row: ToolCall, tool: Any, args: Any
    ) -> None:
        """A plugin's agent tool (spec 27 §6): its script runs as a child run and the call
        waits for it ("waiting_child"), as for a sub-agent; _collect_subagent picks up its
        result as data."""
        try:
            child = await plugin_tool.start(db, run, tool, args)
        except AppError as exc:
            await self._finish_row(
                db, row, "failed", ToolResult(content=exc.message, is_error=True)
            )
            return
        row.status, row.started_at = "waiting_child", datetime.now(UTC)
        row.result_data = {"child_run_id": str(child.id)}
        await db.commit()
        await self._emit("tool.started", {"tool_call_id": str(row.id), "tool": tool.name})

    async def _collect_subagent(self, db: AsyncSession, run: Run, row: ToolCall) -> None:
        """If the call's sub-agent has finished, turn its answer into the call's result
        and charge what it used to this run. Otherwise leave the call waiting."""
        child = await subagents.child_of(db, row)
        if child is None:
            await self._finish_row(
                db,
                row,
                "failed",
                ToolResult(content="The sub-agent no longer exists.", is_error=True),
            )
            return
        await db.refresh(child)
        if child.status not in TERMINAL_STATUSES:
            return
        if child.kind == "script":  # a plugin tool's script: its result, as data
            result = plugin_tool.result_for(child, row.tool_name)
            await self._finish_row(db, row, "failed" if result.is_error else "succeeded", result)
            return
        answer = citations.render(child.totals.get("text", ""), child.options.get("sources"))
        result = subagents.result_for_parent(child, answer.strip())
        subagents.charge_parent(run, child)
        await self._finish_row(db, row, "failed" if result.is_error else "succeeded", result)

    async def _finish_row(
        self, db: AsyncSession, row: ToolCall, status: str, result: ToolResult
    ) -> None:
        # Long results: the model gets the start and end, the full text is saved.
        content, saved = await asyncio.to_thread(outputs.clip, self.run_id, row.id, result.content)
        data = dict(result.data or {})
        if saved is not None:
            data["output"] = {"chars": saved}
        if result.images:
            name = data.get("path") or row.tool_name
            data["images"] = [{"attachment_id": i, "name": name} for i in result.images]
        row.status, row.result, row.result_data = status, content, data or None
        row.is_error = result.is_error
        row.ended_at = datetime.now(UTC)
        await db.commit()
        await self._emit("tool.completed", {"tool_call_id": str(row.id), "status": status})
