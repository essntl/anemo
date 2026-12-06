"""The state of an agent run (runtime/agent.py) and what every part of it uses: events,
usage, limits, the rendered history."""

import logging
import time
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.actor import USER, Actor
from app.core.db import get_sessionmaker
from app.events import bus
from app.features.attachments import service as attachments
from app.features.attachments.images import PreparedImage
from app.features.runs.models import FileChange, Run
from app.features.usage import service as usage
from app.policy.models import Policy
from app.providers.base import (
    Message,
    ReasoningEffort,
    ToolSpec,
    Usage,
)
from app.providers.router import ResolvedModel
from app.runtime import (
    chat_compaction,
    subagents,
)
from app.runtime.agent_common import get_run
from app.runtime.agent_prompt import build_system_prompt
from app.runtime.history import (
    resolve_attachments,
)
from app.runtime.streaming import (
    StreamProgress,
)
from app.tools.base import Tool, ToolContext, TriggerAccess
from app.web.settings import WebSettings
from app.workspace.access import WorkspaceSettings

log = logging.getLogger(__name__)


class AgentBase:
    """An agent run's state and the small things every part of it uses."""

    def __init__(
        self,
        run_id: uuid.UUID,
        candidates: list[ResolvedModel],
        policy: Policy,
        ceiling: Policy | None,
        tools: list[Tool],
        workspace: WorkspaceSettings | None = None,
        *,
        web: WebSettings | None = None,
        system: str | None = None,
        plan_review: str = "off",
        skills: list[str] | None = None,
        usage_kind: str = "agent",
        automation_id: uuid.UUID | None = None,
        on_ask: str = "pause",
        has_browser: bool = False,
        has_computer: bool = False,
        my_browser: bool = False,
        browser_session: uuid.UUID | None = None,
        ancestors: list[Policy] | None = None,
        project_id: uuid.UUID | None = None,
        session_key: str | None = None,
        turn_context: str | None = None,
        reasoning_effort: ReasoningEffort | None = None,
        conversation_id: uuid.UUID | None = None,
        answer: tuple[uuid.UUID, uuid.UUID] | None = None,
        actor: Actor = USER,
        automation: dict[str, Any] | None = None,
        access: TriggerAccess = "any",
    ) -> None:
        # The automation this run (or the run it is a sub-agent of) belongs to, as in its
        # policy snapshot: which tools reach other people without asking, whether a limit
        # fails the run. None for other runs.
        self.automation = automation
        owner = (automation or {}).get("id")
        self.automation_id_for_usage = uuid.UUID(owner) if owner else automation_id
        # Which model session this run continues (claude_code), and the turn context
        # of its user message (see runtime/turn_context.py).
        self.session_key = session_key
        self.turn_context = turn_context
        self.reasoning_effort = reasoning_effort
        # Claude Code's own auto-compact window (Settings > General > Long chats), set in drive().
        self.compact_window: int | None = None
        # For a sub-agent: the policies of the agents above it (it may do no more).
        self.ancestors = ancestors or []
        self.run_id = run_id
        # Unattended runs: what to do when an action needs approval (pause|deny|fail).
        self.on_ask = on_ask
        self.blocked_by: str | None = None  # the action that stopped an on_ask="fail" run
        self.usage_kind = usage_kind  # "agent", or "chat" for chat turns with memory tools
        # The model call in flight; kept so a cancelled answer keeps what was streamed.
        self.progress = StreamProgress()
        self.candidates = candidates
        self.policy = policy
        self.ceiling = ceiling
        self.tools = {t.name: t for t in tools}
        # Set when the provider refused tools and the run (a chat) goes on without them.
        self.tools_off = False
        # The specs built for the tools offered now (agent_request._specs): the same for
        # every step while the tools are, so built once.
        self.spec_cache: tuple[tuple[bool, bool, tuple[str, ...]], list[ToolSpec]] | None = None
        self.system = system or build_system_prompt(None, [], plan_review)
        self.plan_review = plan_review
        # A computer was online when the run started: the computer tools are offered, and
        # which computers are online is read again before every step (computer.refresh).
        self.has_computer = has_computer
        self.ctx = ToolContext(
            run_id=run_id,
            emit=self._emit,
            workspace=workspace or WorkspaceSettings(),
            record_change=self._record_change,
            # The first candidate is the model normally used; if a fallback without
            # vision takes over, images are replaced by a short note for it.
            can_view_images=bool(candidates and candidates[0].capabilities.get("vision")),
            add_image=self._add_image,
            limits=policy.limits,
            skills=list(skills or []),
            web=web or WebSettings(),
            automation_id=automation_id,
            has_browser=has_browser,
            my_browser=my_browser,
            browser_session=browser_session,
            project_id=project_id,
            conversation_id=conversation_id,
            message_id=answer[0] if answer else None,
            answer_run_id=answer[1] if answer else None,
            actor=actor,
            trigger_access=access,
        )
        self.current_call: uuid.UUID | None = None
        # Active time is counted per worker segment and added up in run.totals, so
        # time spent paused or waiting for approval does not count against the limit.
        self.segment_start = time.monotonic()

    def _render_caps(self, vision: bool) -> dict[str, bool]:
        """What attachments are rendered for: the model's vision, and whether the run
        can copy them to the workspace (then the model is told their ids)."""
        return {"vision": vision, "save_attachment": "save_attachment" in self.tools}

    async def _emit(self, event_type: str, data: dict[str, Any]) -> None:
        await bus.publish_run_event(self.run_id, event_type, data)

    async def _record_change(self, **change: Any) -> None:
        """Called by file tools: keeps a revertible history of workspace changes."""
        async with get_sessionmaker()() as db:
            row = FileChange(run_id=self.run_id, tool_call_id=self.current_call, **change)
            db.add(row)
            await db.commit()
        await self._emit(
            "file.changed",
            {"change_id": str(row.id), "op": change.get("op"), "path": change.get("path")},
        )

    async def _add_image(self, filename: str, image: PreparedImage) -> str:
        """Called by tools that show the model an image: stores a snapshot of it."""
        async with get_sessionmaker()() as db:
            run = await get_run(db, self.run_id)
            att = await attachments.store_image(db, filename, image, run.conversation_id)
            await db.commit()
            return str(att.id)

    # -- accounting and limits -----------------------------------------------------

    def _checkpoint_time(self, run: Run) -> float:
        now = time.monotonic()
        active = float(run.totals.get("active_s", 0.0)) + (now - self.segment_start)
        self.segment_start = now
        run.totals = {**run.totals, "active_s": round(active, 1)}
        return active

    def _limit_reached(self, run: Run) -> str | None:
        limits = self.policy.limits
        totals = run.totals
        if run.step + int(totals.get("child_steps", 0)) >= limits.max_steps:
            return "steps"  # steps of sub-agents count as well
        if totals.get("tool_calls", 0) >= limits.max_tool_calls:
            return "tool_calls"
        active = float(totals.get("active_s", 0.0)) + (time.monotonic() - self.segment_start)
        if active >= limits.max_runtime_s:
            return "time"
        if limits.max_cost_usd is not None and totals.get("cost_usd", 0.0) >= limits.max_cost_usd:
            return "cost"
        if limits.max_tokens is not None and subagents.tokens_used(totals) >= limits.max_tokens:
            return "tokens"
        if totals.get("consecutive_errors", 0) >= limits.max_consecutive_errors:
            return "errors"
        return None

    def _add_usage(
        self,
        db: AsyncSession,
        run: Run,
        model: ResolvedModel,
        used: Usage | list[Usage],
        kind: str,
    ) -> None:
        """One usage record per model request; the run totals add them up."""
        totals = dict(run.totals)
        for part in used if isinstance(used, list) else [used]:
            rec = usage.record(
                db,
                model,
                part,
                kind,
                run_id=run.id,
                conversation_id=run.conversation_id,
                # Its automation, also for a sub-agent: the per-automation totals.
                automation_id=self.automation_id_for_usage,
            )
            totals["input_tokens"] = totals.get("input_tokens", 0) + (part.input_tokens or 0)
            totals["output_tokens"] = totals.get("output_tokens", 0) + (part.output_tokens or 0)
            if part.cached_tokens:
                totals["cache_read_tokens"] = (
                    totals.get("cache_read_tokens", 0) + part.cached_tokens
                )
            if part.cache_creation_tokens:
                totals["cache_creation_tokens"] = (
                    totals.get("cache_creation_tokens", 0) + part.cache_creation_tokens
                )
            if rec.cost_usd is not None:
                totals["cost_usd"] = round(totals.get("cost_usd", 0.0) + float(rec.cost_usd), 6)
            else:
                totals["cost_unknown"] = True
            if part.equivalent_cost_usd is not None:
                # Claude subscription: what this would have cost on the API (information).
                totals["api_equivalent_cost_usd"] = round(
                    totals.get("api_equivalent_cost_usd", 0.0) + part.equivalent_cost_usd, 6
                )
        run.totals = totals

    async def _pause_requested(self, db: AsyncSession) -> bool:
        return bool(await db.scalar(select(Run.pause_requested).where(Run.id == self.run_id)))

    # -- main loop ---------------------------------------------------------------

    async def _options(self) -> dict[str, Any]:
        async with get_sessionmaker()() as db:
            return dict((await get_run(db, self.run_id)).options)

    async def _rendered(
        self, db: AsyncSession, history: list[Message]
    ) -> dict[bool, list[Message]]:
        return {
            vision: await resolve_attachments(db, history, self._render_caps(vision))
            for vision in {bool(m.capabilities.get("vision")) for m in self.candidates}
        }

    @staticmethod
    def _instructed(
        rendered: dict[bool, list[Message]], focus: str | None
    ) -> dict[bool, list[Message]]:
        return {v: chat_compaction.with_instruction(h, focus) for v, h in rendered.items()}
