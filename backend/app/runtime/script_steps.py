"""A script's other steps (runtime/script_run.py): plugin methods and think (a question to
the model)."""

import json
import logging
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.features.automations import service as automations
from app.features.plugins import calls as plugin_calls
from app.features.plugins import gate as plugin_gate
from app.features.runs.models import ToolCall
from app.runtime import subagents
from app.runtime.script_calls import ScriptCalls
from app.runtime.script_common import (
    DONE,
    MAX_THINK_DATA_CHARS,
    METHOD_PREFIX,
    NOT_REPEATED,
    THINK,
    Ended,
    call_answer,
    get_run,
    method_answer,
    method_summary,
    think_task,
)
from app.tools.base import ToolResult

log = logging.getLogger(__name__)


class ScriptSteps(ScriptCalls):
    async def _method(self, position: int, message: dict[str, Any]) -> dict[str, Any] | Ended:
        """anemo.api(method, params): a plugin's method, answered with the contract's JSON
        (plugins.calls.call_from_script). Like a tool call it is a row of the run's journal,
        so after a wait the script gets the recorded answer and nothing is done twice."""
        method = str(message.get("method") or "")[:90]
        params = message.get("params")
        params = params if isinstance(params, dict) else {"__invalid__": params}
        name = METHOD_PREFIX + method
        async with get_sessionmaker()() as db:
            run = await get_run(db, self.run_id)
            row = await self._row_at(db, position)
            if row is not None:
                if row.tool_name != name or row.args != params:
                    return Ended("failed", NOT_REPEATED)
                if row.status in DONE:
                    return method_answer(row)
                if method in plugin_calls.WRITE_METHODS:  # running when the worker stopped
                    return await self._method_done(
                        db,
                        row,
                        error=(
                            "failed",
                            "The run was interrupted during this call; its outcome is unknown.",
                        ),
                    )
            else:
                if run.pause_requested:
                    return Ended("paused")
                row = ToolCall(
                    run_id=run.id,
                    step=0,
                    position=position,
                    provider_call_id=f"script:{position}",
                    tool_name=name,
                    args=params,
                )
                db.add(row)
                await db.flush()
            plugin = await plugin_gate.owner_of(db, "automation", self.automation_id)
            if plugin is None:
                return await self._method_done(
                    db, row, error=("unknown_method", "anemo.api is for a plugin's own scripts.")
                )
            calls = int(run.totals.get("tool_calls", 0)) + 1
            run.totals = {**run.totals, "tool_calls": calls}
            if calls > self.policy.limits.max_tool_calls:
                await self._method_done(
                    db, row, error=("rate_limited", "The tool call limit for this run is reached.")
                )
                return Ended("limit", "tool_calls")
            row.status, row.started_at = "running", datetime.now(UTC)
            row_id = row.id
            await db.commit()  # checkpoint, as for a tool call
            try:
                result = await plugin_calls.call_from_script(db, plugin, method, params)
            except plugin_calls.CallError as exc:
                await db.rollback()  # whatever the method left half done
                again = await db.get(ToolCall, row_id)
                assert again is not None
                return await self._method_done(db, again, error=(exc.code, exc.message))
            self.checkpoint_time(run)
            if method in plugin_calls.WRITE_METHODS:
                await automations.record_change(
                    db, run.id, {"tool": name, "summary": method_summary(method, result)}
                )
            return await self._method_done(db, row, result=result)

    async def _method_done(
        self,
        db: AsyncSession,
        row: ToolCall,
        *,
        result: Any = None,
        error: tuple[str, str] | None = None,
    ) -> dict[str, Any]:
        """Record a method's answer on its journal row (the JSON in result_data) and reply."""
        row.status = "failed" if error else "succeeded"
        row.is_error = error is not None
        row.result_data = (
            {"error": {"code": error[0], "message": error[1]}} if error else {"result": result}
        )
        row.result = error[1] if error else json.dumps(result, ensure_ascii=False)[:2000]
        row.ended_at = datetime.now(UTC)
        await db.commit()
        await self._emit("tool.completed", {"tool_call_id": str(row.id), "status": row.status})
        return method_answer(row)

    # -- think ---------------------------------------------------------------------------

    async def _think(self, position: int, message: dict[str, Any]) -> dict[str, Any] | Ended:
        prompt = str(message.get("prompt") or "")[:20_000]
        data = message.get("data")
        as_json = bool(message.get("json"))
        args = {"prompt": prompt, "data": data, "json": as_json}
        async with get_sessionmaker()() as db:
            run = await get_run(db, self.run_id)
            row = await self._row_at(db, position)
            if row is not None:
                if row.tool_name != THINK or row.args != args:
                    return Ended("failed", NOT_REPEATED)
                if row.status in DONE:
                    return call_answer(row)
                if row.status == "waiting_child":
                    return await self._collect(db, run, row, as_json)
            else:
                if run.pause_requested:
                    return Ended("paused")
                row = ToolCall(
                    run_id=run.id,
                    step=0,
                    position=position,
                    provider_call_id=f"script:{position}",
                    tool_name=THINK,
                    args=args,
                    capability="script.think",
                    actions=[{"capability": "script.think", "summary": f"Think: {prompt[:200]}"}],
                    risk="safe",
                    decision="allow",
                    decision_reason="a model step of the approved script",
                )
                db.add(row)
                await db.flush()
            if len(json.dumps(data, ensure_ascii=False)) > MAX_THINK_DATA_CHARS:
                return await self._finish(
                    db,
                    row,
                    "failed",
                    ToolResult(
                        content="The data for think is larger than "
                        f"{MAX_THINK_DATA_CHARS:,} characters.",
                        is_error=True,
                    ),
                )
            try:
                child = await subagents.spawn(
                    db,
                    run,
                    task=think_task(prompt, data, as_json),
                    profile_name=None,
                    max_depth=1,
                    budget=subagents.remaining_budget(run, self.policy.limits, self.active_s(run)),
                )
            except subagents.SpawnRefused as exc:
                return await self._finish(
                    db, row, "failed", ToolResult(content=str(exc), is_error=True)
                )
            row.status, row.started_at = "waiting_child", datetime.now(UTC)
            row.result_data = {"child_run_id": str(child.id)}
            await db.commit()
            await self._emit(
                "subrun.started", {"tool_call_id": str(row.id), "run_id": str(child.id)}
            )
            return Ended("waiting_child")
