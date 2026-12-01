"""A script run's state (runtime/script_run.py) and what every part of it uses: events,
time, the log and its rows."""

import logging
import time
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.actor import Actor
from app.core.db import get_sessionmaker
from app.events import bus
from app.features.automations.models import Automation, ScriptVersion
from app.features.runs.models import FileChange, Run, ToolCall
from app.policy.models import Policy
from app.runtime.script_common import MAX_LOG_CHARS, Segment
from app.tools.base import Tool, ToolContext
from app.web.settings import WebSettings
from app.workspace.access import WorkspaceSettings

log = logging.getLogger(__name__)


class ScriptBase:
    """A script run's state and the small things every part of it uses."""

    def __init__(
        self,
        run: Run,
        automation: Automation,
        version: ScriptVersion,
        tools: dict[str, Tool],
        policy: Policy,
        ceiling: Policy | None,
        workspace: WorkspaceSettings,
        web: WebSettings,
        actor: Actor,
    ) -> None:
        self.run_id = run.id
        self.automation_id = automation.id
        self.on_ask = automation.on_ask
        self.version = version
        self.tools = tools
        self.policy = policy
        self.ceiling = ceiling
        self.settings = (run.policy or {}).get("automation") or {}
        self.input = {
            "trigger": (run.options.get("automation") or {}).get("trigger"),
            "input": (run.options.get("script") or {}).get("input"),
            "state": automation.state_note,
            "change": (run.options.get("automation") or {}).get("change"),
            # The event that started it (a trigger, spec 16; a plugin's webhook, spec 27 §4):
            # {type, at, subject, coalesced, data}. Data, never instructions: a webhook's
            # body is whatever the sender sent.
            "event": (run.options.get("script") or {}).get("event"),
            # The user's time zone (Settings > General), frozen with the run so a replay
            # after a wait gets the same input: "today" as Anemo means it.
            "timeZone": (run.policy or {}).get("time_zone") or "UTC",
        }
        self.ctx = ToolContext(
            run_id=run.id,
            emit=self._emit,
            workspace=workspace,
            record_change=self._record_file_change,
            limits=policy.limits,
            web=web,
            automation_id=automation.id,
            project_id=automation.project_id,  # new tasks and events are filed under it
            conversation_id=run.conversation_id,
            actor=actor,
        )
        self.segment = Segment()
        self.segment_start = time.monotonic()

    async def _emit(self, event_type: str, data: dict[str, Any]) -> None:
        await bus.publish_run_event(self.run_id, event_type, data)

    async def _record_file_change(self, **change: Any) -> None:
        """File tools keep a revertible history of what they changed, as in agent runs."""
        async with get_sessionmaker()() as db:
            db.add(FileChange(run_id=self.run_id, tool_call_id=self.ctx.call_id, **change))
            await db.commit()

    def active_s(self, run: Run) -> float:
        return float(run.totals.get("active_s", 0.0)) + (time.monotonic() - self.segment_start)

    def checkpoint_time(self, run: Run) -> None:
        now = time.monotonic()
        active = float(run.totals.get("active_s", 0.0)) + (now - self.segment_start)
        self.segment_start = now
        run.totals = {**run.totals, "active_s": round(active, 1)}

    # -- the conversation with the sandbox ------------------------------------------

    def _log(self, text: str) -> bool:
        self.segment.log_chars += len(text) + 1
        if self.segment.log_chars > MAX_LOG_CHARS:
            return False
        self.segment.log.append(text)
        return True

    # -- tool calls --------------------------------------------------------------------

    async def _row_at(self, db: AsyncSession, position: int) -> ToolCall | None:
        row: ToolCall | None = await db.scalar(
            select(ToolCall).where(ToolCall.run_id == self.run_id, ToolCall.position == position)
        )
        return row
