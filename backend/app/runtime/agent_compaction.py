"""Compacting an agent run's context, and wrapping up at a limit (runtime/agent.py)."""

import logging
import uuid
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.features.conversations import compaction as conv_compaction
from app.features.conversations.models import ChatMessage
from app.features.runs import service as runs
from app.features.runs.models import Run
from app.providers.base import (
    Message,
    ProviderError,
    TextBlock,
)
from app.providers.registry import holds_session
from app.runtime import (
    chat_compaction,
    compaction,
)
from app.runtime.agent_common import (
    COMPACT_AT,
    LIMIT_NOTICE,
    context_budget,
    get_run,
    limit_message,
)
from app.runtime.agent_finalize import save_progress
from app.runtime.agent_request import AgentRequests
from app.runtime.history import (
    estimate_tokens,
    load_history,
    resolve_attachments,
)
from app.runtime.screenshots import without_old_screenshots
from app.runtime.streaming import (
    StreamProgress,
    stream_with_fallback,
)
from app.tools.base import COMPACTED_AT

log = logging.getLogger(__name__)


class AgentCompaction(AgentRequests):
    async def _compact_only(self) -> str:
        """A `/compact` run: the chat's summary goes into the run's message (its
        compaction row), read with this chat's system prompt and tools (cached prefix)."""
        if holds_session(self.candidates[0].provider_type):
            raise ProviderError("This provider compacts this chat by itself.", retryable=False)
        async with get_sessionmaker()() as db:
            run = await get_run(db, self.run_id)
            row = await db.get(ChatMessage, run.assistant_message_id)
            assert row is not None and run.conversation_id is not None
            before = await conv_compaction.context_tokens(db, row.conversation_id, row.seq)
            transcript = [Message.model_validate(m) for m in run.transcript]
            rendered = await self._rendered(db, transcript)
            focus = (row.compaction or {}).get("focus")
        self.progress = StreamProgress()
        result = await chat_compaction.summarize(
            self.run_id, self.candidates, self._builder(self._instructed(rendered, focus))
        )
        async with get_sessionmaker()() as db:
            run = await get_run(db, self.run_id)
            row = await db.get(ChatMessage, run.assistant_message_id)
            assert row is not None
            self._append_text(run, result)
            run.model_id = result.model.model_id
            self._add_usage(
                db,
                run,
                result.model,
                result.usage_parts or [result.usage],
                chat_compaction.USAGE_KIND,
            )
            await chat_compaction.save(db, row, result, before)
            await db.commit()
        return "completed"

    async def _compact_first(self, row_id: uuid.UUID) -> None:
        """The turn reached the auto-compact threshold: summarize the chat before its new
        message, then answer from the summary. When that fails, the turn is answered
        from the full history."""
        async with get_sessionmaker()() as db:
            run = await get_run(db, self.run_id)
            row = await db.get(ChatMessage, row_id)
            if row is None or row.status != "streaming":
                return  # already done (or given up) before a restart
            if holds_session(self.candidates[0].provider_type):
                await db.delete(row)  # the session provider compacts the chat itself
                await db.commit()
                return
            before = await conv_compaction.context_tokens(db, row.conversation_id, row.seq)
            history = await load_history(db, row.conversation_id, before_seq=row.seq)
            rendered = await self._rendered(db, history)
        try:
            # Its live text goes to the row's own stream, not into the answer.
            result = await chat_compaction.summarize(
                row_id, self.candidates, self._builder(self._instructed(rendered, None))
            )
        except ProviderError as exc:
            async with get_sessionmaker()() as db:
                row = await db.get(ChatMessage, row_id)
                if row is not None:
                    chat_compaction.fail(row, str(exc))
                    await db.commit()
            return
        async with get_sessionmaker()() as db:
            run = await get_run(db, self.run_id)
            row = await db.get(ChatMessage, row_id)
            answer = await db.get(ChatMessage, run.assistant_message_id)
            assert row is not None and answer is not None
            await chat_compaction.save(db, row, result, before)
            self._add_usage(
                db,
                run,
                result.model,
                result.usage_parts or [result.usage],
                chat_compaction.USAGE_KIND,
            )
            # The new message, with its turn context, now follows the summary.
            history = await load_history(db, row.conversation_id, before_seq=answer.seq)
            run.transcript = [m.model_dump() for m in history]
            await runs.emit(db, run, "chat.compacted", {"message_id": str(row_id)})
            await db.commit()

    async def _maybe_compact(
        self,
        db: AsyncSession,
        run: Run,
        transcript: list[Message],
        keep_share: float,
        *,
        force: bool = False,
    ) -> list[Message]:
        model = self.candidates[0]
        if holds_session(model.provider_type):
            return transcript  # the session provider compacts its own context
        budget = context_budget(model)
        used = estimate_tokens(transcript) + len(self.system) // 4
        # Near the model's limit, or at the per-model / global auto-compact setting if set
        # (a 1M-token model shouldn't carry 700k tokens through every step).
        at = budget * COMPACT_AT
        chat_settings = await conv_compaction.settings(db)
        if chat_settings.auto_compact:
            if model.compact_at_tokens is not None:
                # An explicit per-model threshold overrides the 75% heuristic (still capped
                # by budget when the model's context window is known, so requests fit).
                at = (
                    min(float(model.compact_at_tokens), float(budget))
                    if model.context_window is not None
                    else float(model.compact_at_tokens)
                )
            else:
                at = min(at, chat_settings.compact_at_tokens)
        if not force and used <= at:
            return transcript
        # What is kept is a share of the budget the threshold stands for.
        keep = int(min(budget, at / COMPACT_AT) * keep_share)
        result = await compaction.compact(db, transcript, run.request, keep)
        if result is None:
            return transcript  # nothing to summarize: trimming in the request builder applies
        run.transcript = [m.model_dump() for m in result.transcript]
        run.totals = {**run.totals, "compactions": run.totals.get("compactions", 0) + 1}
        # Tool results from before now are summarized away (code_status reads this).
        run.options = {**run.options, COMPACTED_AT: datetime.now(UTC).isoformat()}
        self._add_usage(db, run, result.model, result.usage, "summarize")
        await runs.emit(
            db,
            run,
            "context.compacted",
            {
                "summarized_messages": result.summarized_messages,
                "tokens_before": used,
                "tokens_after": estimate_tokens(result.transcript),
            },
        )
        await db.flush()
        return result.transcript

    async def _wrap_up(self, limit: str) -> None:
        """One last model call, without tools, so the user gets a summary, not a cut-off."""
        async with get_sessionmaker()() as db:
            run = await get_run(db, self.run_id)
            transcript = [Message.model_validate(m) for m in run.transcript]
            if transcript[-1].role != "user":
                return
            reason = limit_message(limit, self.policy.limits)
            notice = TextBlock(text=LIMIT_NOTICE.format(reason=reason))
            transcript[-1] = Message(role="user", content=[*transcript[-1].content, notice])
            sent = without_old_screenshots(transcript)
            rendered = {
                vision: await resolve_attachments(db, sent, self._render_caps(vision))
                for vision in {bool(m.capabilities.get("vision")) for m in self.candidates}
            }
            had_text = bool(run.totals.get("text"))
        if had_text:
            await self._emit("message.delta", {"text": "\n\n"})
        try:
            # Tools stay declared (some providers require it when the history has
            # tool calls), but any tool call in this answer is ignored.
            result = await stream_with_fallback(
                self.run_id, self.candidates, self._builder(rendered), StreamProgress()
            )
        except ProviderError:
            log.warning("wrap-up after limit failed", extra={"ctx": {"run_id": str(self.run_id)}})
            return
        async with get_sessionmaker()() as db:
            run = await get_run(db, self.run_id)
            if result.text:
                run.transcript = [
                    *run.transcript,
                    Message(role="assistant", content=[TextBlock(text=result.text)]).model_dump(),
                ]
            self._append_text(run, result)
            self._add_usage(db, run, result.model, result.usage_parts or [result.usage], "agent")
            self._checkpoint_time(run)
            await save_progress(db, run)
            await db.commit()

    # -- tool calls ----------------------------------------------------------------
