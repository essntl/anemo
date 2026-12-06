"""Building the model request of an agent step and saving what came back (runtime/agent.py)."""

import json
import logging

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.features.providers import service as providers_service
from app.features.runs import service as runs
from app.features.runs.models import Run
from app.providers.base import (
    ChatRequest,
    ContentBlock,
    Message,
    ProviderError,
    TextBlock,
    ToolSpec,
    ToolUseBlock,
)
from app.providers.registry import holds_session
from app.providers.router import ResolvedModel
from app.runtime.agent_base import AgentBase
from app.runtime.agent_common import INVALID_JSON_KEY, LARGE_REQUEST_TOKENS, context_budget, get_run
from app.runtime.history import (
    CHARS_PER_TOKEN,
    estimate_tokens,
    trim_to_budget,
)
from app.runtime.streaming import (
    RequestBuilder,
    StreamResult,
)
from app.tools.compact_proxy import build_specs

log = logging.getLogger(__name__)


class AgentRequests(AgentBase):
    async def _tools_rejected(self, exc: ProviderError) -> bool:
        """The provider refused the request because of its tools. Remember that for the
        model, so the next request is right from the start. Returns whether this run can
        carry on without tools: a chat can (it only loses the memory tools), an agent cannot."""
        async with get_sessionmaker()() as db:
            run = await get_run(db, self.run_id)
            if exc.model_id is not None:
                await providers_service.set_capability(db, exc.model_id, "tools", False)
            is_chat = run.kind == "chat"
            await db.commit()
        log.info(
            "model refused tools",
            extra={"ctx": {"run_id": str(self.run_id), "model_id": str(exc.model_id)}},
        )
        self.tools_off = is_chat
        return is_chat

    def _default_compact(self) -> bool:
        candidates = getattr(self, "candidates", ())
        return bool(candidates and candidates[0].compact_tools)

    def _specs(self, *, compact: bool | None = None) -> list[ToolSpec]:
        """The tool specs every request of the run sends."""
        # Sorted by name, so the tool list (the start of every prompt) is the same
        # bytes on every request of a run and across runs: a prompt-cache prefix.
        # Hidden tools: old names that are still executed, but never offered.
        use_compact = self._default_compact() if compact is None else compact
        offered = sorted((t for t in self.tools.values() if not t.hidden), key=lambda t: t.name)
        key = (self.tools_off, use_compact, tuple(t.name for t in offered))
        # Building every tool's JSON schema took a few ms per step and gave the same result:
        # built once, again only if the tools offered change.
        if self.spec_cache is not None and self.spec_cache[0] == key:
            return list(self.spec_cache[1])
        specs = [] if self.tools_off else build_specs(offered, compact=use_compact)
        self.spec_cache = (key, specs)
        return list(specs)

    async def _note_request_size(
        self, db: AsyncSession, run: Run, rendered: dict[bool, list[Message]]
    ) -> None:
        """The first request's size, estimated, on the run (its details show it); a
        `request.large` event when it is over LARGE_REQUEST_TOKENS, so the timeline says
        what made it big. Part of the step's transaction: doesn't commit."""
        primary = self.candidates[0]
        messages = rendered[bool(primary.capabilities.get("vision"))]
        specs = self._specs(compact=primary.compact_tools)
        parts = {
            "system": len(self.system) // CHARS_PER_TOKEN,
            "tools": sum(len(json.dumps(s.model_dump())) for s in specs) // CHARS_PER_TOKEN,
            "messages": estimate_tokens(messages),
        }
        tokens = sum(parts.values())
        run.totals = {**run.totals, "first_request_tokens": tokens}
        if tokens >= LARGE_REQUEST_TOKENS:
            await runs.emit(db, run, "request.large", {"tokens": tokens, **parts})

    def _builder(self, rendered: dict[bool, list[Message]]) -> RequestBuilder:
        def build(model: ResolvedModel) -> ChatRequest:
            history = rendered[bool(model.capabilities.get("vision"))]
            return ChatRequest(
                model=model.model_key,
                system=self.system,
                # Session-holding providers keep (and compact) the conversation themselves;
                # trimming here would make every request look like an edited history.
                messages=history
                if holds_session(model.provider_type)
                else trim_to_budget(history, context_budget(model)),
                tools=self._specs(compact=model.compact_tools),
                reasoning=bool(model.capabilities.get("reasoning")),
                reasoning_effort=self.reasoning_effort,
                output_limit=model.max_output,
                provider_options=model.provider_options,
                session_key=self.session_key,
                turn_context=self.turn_context,
                compact_window=self.compact_window,
                # An hourly automation (and its sub-agents): see automations.schedule.cache_ttl.
                cache_ttl=(self.automation or {}).get("cache_ttl"),
            )

        return build

    def _save_model_output(self, db: AsyncSession, run: Run, result: StreamResult) -> None:
        blocks: list[ContentBlock] = list(result.reasoning_blocks)
        if result.text:
            blocks.append(TextBlock(text=result.text))
        for call in result.tool_calls:
            args = (
                call.arguments
                if call.arguments is not None
                else {INVALID_JSON_KEY: call.raw_arguments[:2000]}
            )
            blocks.append(ToolUseBlock(id=call.id, name=call.name, input=args))
        if blocks:
            run.transcript = [
                *run.transcript,
                Message(role="assistant", content=blocks).model_dump(),
            ]
        run.step += 1
        self._append_text(run, result)
        run.model_id = result.model.model_id
        label = f"{result.model.display_name} · {result.model.provider_name}"
        run.totals = {**run.totals, "model_label": label}
        self._add_usage(
            db, run, result.model, result.usage_parts or [result.usage], self.usage_kind
        )
        self._checkpoint_time(run)

    @staticmethod
    def _append_text(run: Run, result: StreamResult) -> None:
        texts = list(run.totals.get("texts", []))
        if result.text:
            texts.append(result.text)
        run.totals = {
            **run.totals,
            "texts": texts,
            "text": "\n\n".join(texts),
            "reasoning": run.totals.get("reasoning", "") + result.reasoning_text,
        }
        if result.text and result.first_text_at is not None:
            runs.note_first_text(run, result.first_text_at)  # the answer's time to first text

    async def _inject_notes(
        self, db: AsyncSession, run: Run, transcript: list[Message]
    ) -> list[Message]:
        """Messages from the user while the run was paused (or plan edits) are added to
        the next model input, after the latest tool results."""
        notes: list[str] = list(run.options.get("notes", []))
        if not notes:
            return transcript
        blocks = [
            TextBlock(text=f"[Message from the user while you were working]\n{n}") for n in notes
        ]
        if transcript[-1].role == "user":
            transcript[-1] = Message(role="user", content=[*transcript[-1].content, *blocks])
        else:
            transcript.append(Message(role="user", content=list(blocks)))
        run.transcript = [m.model_dump() for m in transcript]
        run.options = {**run.options, "notes": []}
        await db.flush()
        return transcript
