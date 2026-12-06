"""Executes agent-mode runs in the worker.

An agent run is a loop: ask the model -> it may request tool calls -> each call is
checked by the permission engine -> allowed calls run, denied calls return an
explanation, and calls that need approval *suspend the run*. Suspended runs hold
no worker; approving (or denying) re-queues the run and it continues exactly
where it stopped, because the transcript and every tool call are checkpointed
in the database after each change.

The same suspend/resume path serves:
  - approvals ("may the agent do this?") and plan reviews ("is this plan OK?")
  - pause/resume by the user (honoured between steps and between tool calls)
  - crash recovery (another worker resumes from the last checkpoint)

Runs started by an automation are unattended. What happens when an action needs
approval is the automation's choice: wait and notify, refuse it and carry on, or
stop the run. It never becomes a silent yes.

Security note: the model only ever *requests* tool calls. Whether one runs is
decided here, by code, from the policy snapshot taken when the run started.
"""

import logging
import uuid

from app.core.db import get_sessionmaker
from app.features.conversations import compaction as conv_compaction
from app.providers.base import (
    Message,
    ProviderError,
    ToolUseBlock,
)
from app.providers.catalog import rejects_tools
from app.providers.registry import holds_session
from app.runtime import (
    compaction,
)
from app.runtime.agent_calls import AgentToolCalls
from app.runtime.agent_common import KEEP_RECENT, KEEP_RECENT_FORCED, get_run
from app.runtime.agent_finalize import save_progress
from app.runtime.history import (
    resolve_attachments,
)
from app.runtime.screenshots import without_old_screenshots
from app.runtime.streaming import (
    StreamProgress,
    stream_with_fallback,
)
from app.tools.builtin import computer

log = logging.getLogger(__name__)


class AgentRun(AgentToolCalls):
    """Drives one agent run until it finishes, needs approval, is paused, or hits a limit.

    The parts it is made of, each in its own module: agent_base (state), agent_request,
    agent_compaction, agent_subruns and agent_calls; agent_start starts and resumes it.
    """

    async def drive(self) -> str:
        """Runs the loop; when a limit stops it, the model writes a short wrap-up. A
        `/compact` run only writes the chat's summary; a turn that reached the
        auto-compact threshold writes it first (docs/specs/24-chat-compaction.md)."""
        options = await self._options()
        async with get_sessionmaker()() as db:
            override = self.candidates[0].compact_at_tokens if self.candidates else None
            threshold = override or (await conv_compaction.settings(db)).compact_at_tokens
            self.compact_window = max(20_000, threshold)
        if options.get("compact"):
            return await self._compact_only()
        if options.get("compact_first"):
            await self._compact_first(uuid.UUID(options["compact_first"]))
        outcome = await self.run()
        # A cap on spending: no wrap-up, which would spend more.
        if outcome.startswith("limit:") and outcome not in ("limit:cost", "limit:tokens"):
            await self._wrap_up(outcome.removeprefix("limit:"))
        return outcome

    async def run(self) -> str:
        """Returns "completed", "waiting", "paused", "blocked", "refused" or
        "limit:<which>"."""
        forced_compaction = False
        while True:
            async with get_sessionmaker()() as db:
                run = await get_run(db, self.run_id)
                self.ctx.state["plan"] = run.plan
                self.ctx.state["sources"] = list(run.options.get("sources", []))
                if self.has_computer:
                    await computer.refresh(self.ctx)
                transcript = [Message.model_validate(m) for m in run.transcript]
                last = transcript[-1]
                uses = [b for b in last.content if isinstance(b, ToolUseBlock)]
                if last.role == "assistant" and uses:
                    outcome = await self._process_tools(db, run, uses)
                    if outcome in ("waiting", "paused", "blocked", "waiting_child"):
                        return outcome
                    continue
                if last.role == "assistant":
                    return "completed"  # finished before a crash, only not finalized
                # A safe point: the previous step is fully settled.
                if run.pause_requested:
                    return "paused"
                if limit := self._limit_reached(run):
                    return f"limit:{limit}"
                transcript = await self._inject_notes(db, run, transcript)
                transcript = await self._maybe_compact(db, run, transcript, KEEP_RECENT)
                # Older screenshots are not sent again (runtime/screenshots.py).
                sent = without_old_screenshots(transcript)
                rendered = {
                    vision: await resolve_attachments(db, sent, self._render_caps(vision))
                    for vision in {bool(m.capabilities.get("vision")) for m in self.candidates}
                }
                had_text = bool(run.totals.get("text"))
                if "first_request_tokens" not in run.totals:
                    await self._note_request_size(db, run, rendered)
                await db.commit()

            if had_text:
                await self._emit("message.delta", {"text": "\n\n"})
            try:
                self.progress = StreamProgress()
                result = await stream_with_fallback(
                    self.run_id, self.candidates, self._builder(rendered), self.progress
                )
            except ProviderError as exc:
                if not self.tools_off and rejects_tools(str(exc), exc.status):
                    if await self._tools_rejected(exc):
                        continue  # a chat: answer without tools
                    raise ProviderError(
                        f"{exc}. This model did not accept tools, which Agent mode needs. "
                        "It is now marked as not supporting tools; if that is wrong, turn it "
                        "back on under Settings > Providers & Models.",
                        retryable=False,
                        status=exc.status,
                    ) from exc
                # The context was too long after all: compact harder and retry once.
                if (
                    forced_compaction
                    or not compaction.is_context_error(exc)
                    or holds_session(self.candidates[0].provider_type)
                ):
                    raise
                forced_compaction = True
                async with get_sessionmaker()() as db:
                    run = await get_run(db, self.run_id)
                    transcript = [Message.model_validate(m) for m in run.transcript]
                    await self._maybe_compact(db, run, transcript, KEEP_RECENT_FORCED, force=True)
                    await db.commit()
                continue
            forced_compaction = False

            async with get_sessionmaker()() as db:
                run = await get_run(db, self.run_id)
                self._save_model_output(db, run, result)
                self.progress.current = None  # saved
                await save_progress(db, run)
                await db.commit()
            if result.stop_reason == "refusal":
                return "refused"
            if not result.tool_calls:
                return "completed"

    # -- chat compaction -----------------------------------------------------------
