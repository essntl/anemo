"""A script's tool calls (runtime/script_run.py): settling each one against the policy,
asking for approval, running it with its secrets, finishing it, and collecting a step's result."""

import asyncio
import logging
from datetime import UTC, datetime
from typing import Any

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.features.automations import scripts
from app.features.automations import service as automations
from app.features.plugins import gate as plugin_gate
from app.features.runs.models import TERMINAL_STATUSES, Approval, Run, ToolCall
from app.policy.models import Grant
from app.runtime import citations, subagents, tool_calls
from app.runtime.script_base import ScriptBase
from app.runtime.script_common import (
    DONE,
    MAX_TOOL_RESULT_CHARS,
    NET_CAPABILITIES,
    NOT_REPEATED,
    SECRET,
    Ended,
    call_answer,
    get_run,
    host_declared,
    parse_json_answer,
    plugin_script_values,
    with_secrets,
    without_secrets,
)
from app.tools.base import Tool, ToolResult

log = logging.getLogger(__name__)


class ScriptCalls(ScriptBase):
    async def _call(self, position: int, message: dict[str, Any]) -> dict[str, Any] | Ended:
        name = str(message.get("tool") or "")[:100]
        args = message.get("args")
        args = args if isinstance(args, dict) else {"__invalid__": args}
        async with get_sessionmaker()() as db:
            run = await get_run(db, self.run_id)
            row = await self._row_at(db, position)
            if row is not None:
                if row.tool_name != name or row.args != args:
                    return Ended("failed", NOT_REPEATED)
                if row.status != "pending":
                    return await self._settle(db, run, row)
            else:
                if run.pause_requested:
                    return Ended("paused")
                row = ToolCall(
                    run_id=run.id,
                    step=0,
                    position=position,
                    provider_call_id=f"script:{position}",
                    tool_name=name,
                    args=args,
                )
                db.add(row)
                await db.flush()
            return await self._decide(db, run, row)

    async def _settle(self, db: AsyncSession, run: Run, row: ToolCall) -> dict[str, Any] | Ended:
        """A call this run made before it last stopped (the journal)."""
        if row.status in DONE:
            return call_answer(row)
        tool = self.tools.get(row.tool_name)
        if row.status == "waiting_approval":
            approval = await db.scalar(select(Approval).where(Approval.tool_call_id == row.id))
            if approval is None or approval.status == "pending":
                return Ended("waiting")
            if approval.status != "approved" or tool is None:
                reason = f" ({approval.reason})" if approval.reason else ""
                return await self._finish(
                    db,
                    row,
                    "denied",
                    ToolResult(content=f"The user said no{reason}.", is_error=True),
                )
            return await self._execute(db, run, row, tool, tool.Input.model_validate(row.args))
        if row.status == "running" and tool is not None and tool.idempotent:
            return await self._execute(db, run, row, tool, tool.Input.model_validate(row.args))
        return await self._finish(
            db,
            row,
            "interrupted",
            ToolResult(
                content="The run was interrupted while this action was running; its outcome "
                "is unknown.",
                is_error=True,
            ),
        )

    async def _refuse(
        self, db: AsyncSession, row: ToolCall, reason: str, content: str
    ) -> dict[str, Any]:
        row.decision, row.decision_reason = "deny", reason[:300]
        await self._emit("tool.denied", {"tool_call_id": str(row.id)})
        return await self._finish(db, row, "denied", ToolResult(content=content, is_error=True))

    async def _decide(self, db: AsyncSession, run: Run, row: ToolCall) -> dict[str, Any] | Ended:
        """A new call: the script's own lists first, then the permission engine."""
        name = row.tool_name
        if name not in self.version.tools:
            return await self._refuse(
                db,
                row,
                "not on the script's list of tools",
                f"{name} is not one of the tools this script declared.",
            )
        tool = self.tools.get(name)
        if tool is None:
            return await self._finish(
                db,
                row,
                "failed",
                ToolResult(
                    content=f"{name} is not available now (a page that is turned off, or an "
                    "MCP server that is not connected).",
                    is_error=True,
                ),
            )
        try:
            args = tool.Input.model_validate(row.args)
        except ValidationError as exc:
            problems = "; ".join(
                f"{'.'.join(str(p) for p in e['loc']) or 'input'}: {e['msg']}"
                for e in exc.errors()[:5]
            )
            return await self._finish(
                db,
                row,
                "failed",
                ToolResult(content=f"Invalid arguments for {name}: {problems}", is_error=True),
            )
        await tool.prepare(args, self.ctx)
        verdict = tool_calls.decide(
            tool,
            args,
            self.ctx,
            self.policy,
            ceiling=self.ceiling,
            grants=[Grant.model_validate(g) for g in run.grants],
            ask_contacts=tool_calls.asks_contacts(tool, self.settings),
        )
        row.capability = tool.capability
        row.actions = [a.model_dump() for a in verdict.actions]
        row.risk = verdict.risk
        row.decision, row.decision_reason = verdict.evaluation.decision, verdict.evaluation.reason
        for action in verdict.actions:
            if action.capability == "shell.network":
                return await self._refuse(
                    db,
                    row,
                    "scripts get no network in the shell",
                    "A script's shell commands get no network.",
                )
            if action.capability in NET_CAPABILITIES and not host_declared(
                action.resource or "", list(self.version.hosts)
            ):
                return await self._refuse(
                    db,
                    row,
                    "the host is not on the script's list",
                    f"{action.resource or 'This address'} is not one of the hosts this "
                    "script declared.",
                )
        if verdict.evaluation.decision == "deny":
            return await self._refuse(
                db,
                row,
                verdict.evaluation.reason,
                f"Not allowed by the user's permission settings ({verdict.evaluation.reason}).",
            )
        if verdict.evaluation.decision == "ask":
            return await self._ask(db, run, row, tool, verdict.summary or tool.name)
        return await self._execute(db, run, row, tool, args)

    async def _ask(
        self, db: AsyncSession, run: Run, row: ToolCall, tool: Tool, summary: str
    ) -> dict[str, Any] | Ended:
        """The call needs the user's approval: the automation's on_ask decides."""
        if self.on_ask == "pause":
            earlier = await automations.pending_duplicate(
                db, self.automation_id, run.id, row.tool_name, row.args
            )
            if earlier is not None:
                return await self._refuse(
                    db,
                    row,
                    "an earlier run already asks the user for this",
                    "An earlier run of this script already waits for the user's approval of "
                    "exactly this action.",
                )
            row.status = "waiting_approval"
            approval = Approval(
                run_id=run.id, tool_call_id=row.id, kind="action", summary=summary[:500]
            )
            db.add(approval)
            await db.commit()
            await self._emit(
                "approval.requested",
                {
                    "approval_id": str(approval.id),
                    "tool_call_id": str(row.id),
                    "tool": tool.name,
                    "kind": "action",
                    "summary": approval.summary,
                },
            )
            return Ended("waiting")
        reason = f"{row.decision_reason}; nobody is here to approve"
        answer = await self._refuse(
            db,
            row,
            reason,
            "This action needs the user's approval and this script does not wait for it.",
        )
        if self.on_ask == "fail":
            return Ended("blocked", summary)
        return answer

    async def _execute(
        self, db: AsyncSession, run: Run, row: ToolCall, tool: Tool, args: Any
    ) -> dict[str, Any] | Ended:
        calls = int(run.totals.get("tool_calls", 0)) + 1
        run.totals = {**run.totals, "tool_calls": calls}
        if calls > self.policy.limits.max_tool_calls:
            await self._finish(
                db,
                row,
                "denied",
                ToolResult(
                    content="The tool call limit for this run has been reached.", is_error=True
                ),
            )
            return Ended("limit", "tool_calls")
        row.status, row.started_at = "running", datetime.now(UTC)
        await db.commit()  # checkpoint: a crash from here on is seen when the run resumes
        self.ctx.call_id = row.id
        await self._emit("tool.started", {"tool_call_id": str(row.id), "tool": tool.name})
        values = await self._secrets_for(db, tool, args)
        if values:
            args = with_secrets(args, values)
        try:
            result = await tool_calls.run_tool(tool, args, self.ctx)
        except asyncio.CancelledError:
            row.status, row.ended_at = "cancelled", datetime.now(UTC)
            await db.commit()
            raise
        if values:
            result = without_secrets(result, values)
        self.checkpoint_time(run)
        change = tool_calls.change_for(tool, args, row.actions, result)
        if change is not None:
            await automations.record_change(db, run.id, change)
        return await self._finish(db, row, "failed" if result.is_error else "succeeded", result)

    async def _secrets_for(self, db: AsyncSession, tool: Tool, args: Any) -> dict[str, str]:
        """The values of the secrets an http_request names in its headers (only those the
        version declares; the host was checked against its list before). A plugin's script
        uses its plugin's secrets and OAuth tokens (spec 27 §3, §5): {placeholder: value}."""
        if tool.name != "http_request":
            return {}
        plugin = await plugin_gate.owner_of(db, "automation", self.automation_id)
        if plugin is not None:
            return await plugin_script_values(db, plugin, args.headers, set(self.version.secrets))
        names = {m for value in args.headers.values() for m in SECRET.findall(value)}
        names &= set(self.version.secrets)
        if not names:
            return {}
        found = await scripts.secret_values(db, self.automation_id, sorted(names))
        return {f"{{{{secret:{name}}}}}": value for name, value in found.items()}

    async def _finish(
        self, db: AsyncSession, row: ToolCall, status: str, result: ToolResult
    ) -> dict[str, Any]:
        row.status = status
        row.result = result.content[:MAX_TOOL_RESULT_CHARS]
        row.result_data = result.data
        row.is_error = result.is_error
        row.ended_at = datetime.now(UTC)
        await db.commit()
        await self._emit("tool.completed", {"tool_call_id": str(row.id), "status": status})
        return call_answer(row)

    # -- plugin methods ------------------------------------------------------------------

    async def _collect(
        self, db: AsyncSession, run: Run, row: ToolCall, as_json: bool
    ) -> dict[str, Any] | Ended:
        """The think step's agent has answered (or not yet: then the run waits on)."""
        child = await subagents.child_of(db, row)
        if child is None:
            return await self._finish(
                db,
                row,
                "failed",
                ToolResult(content="The think step no longer exists.", is_error=True),
            )
        if child.status not in TERMINAL_STATUSES:
            return Ended("waiting_child")
        answer = citations.render(child.totals.get("text", ""), child.options.get("sources"))
        result = subagents.result_for_parent(child, answer.strip())
        subagents.charge_parent(run, child)
        if as_json and not result.is_error:
            try:
                value = parse_json_answer(result.content)
            except ValueError:
                result = ToolResult(
                    content="The think step's answer was not JSON:\n" + result.content[:2000],
                    is_error=True,
                    data=result.data,
                )
            else:
                result = result.model_copy(update={"data": {**(result.data or {}), "value": value}})
        return await self._finish(db, row, "failed" if result.is_error else "succeeded", result)

    # -- the end of a segment ------------------------------------------------------------
