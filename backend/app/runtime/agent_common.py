"""What every part of the agent loop (runtime/agent*.py) shares: limits, constants and
two small lookups."""

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.features.runs.models import Run
from app.policy.models import Limits
from app.providers.router import ResolvedModel

MAX_CRASH_RESUMES = 2
INVALID_JSON_KEY = "__invalid_json__"
DONE_TOOL_STATUSES = ("succeeded", "failed", "denied", "cancelled", "interrupted")
# Compact when the context is this full; keep this share of it as recent messages.
COMPACT_AT = 0.75
# A first request over this many tokens (estimated) is pointed out in the run's timeline,
# with what made it big: tool specs, system prompt or earlier messages.
LARGE_REQUEST_TOKENS = 50_000
KEEP_RECENT = 0.35
KEEP_RECENT_FORCED = 0.2


LIMIT_NOTICE = (
    "[System notice: this run has reached its limit ({reason}). Do not call any tools. "
    "In a few sentences, tell the user what you did, what is left, and what they could "
    "do next.]"
)


def limit_message(limit: str, limits: Limits, *, own: bool = False) -> str:
    """The note appended to the answer when a limit stops a run. `own`: the limits are
    an automation's own (tool calls and time)."""
    if limit == "steps":
        return f"Stopped after {limits.max_steps} steps (the step limit for agent runs)."
    if limit == "tool_calls" and own:
        return f"Stopped after {limits.max_tool_calls} tool calls (this automation's limit)."
    if limit == "time" and own:
        minutes = max(1, limits.max_runtime_s // 60)
        return f"Stopped: the run reached this automation's time limit ({minutes} min)."
    if limit == "tool_calls":
        return f"Stopped after {limits.max_tool_calls} tool calls (the limit for agent runs)."
    if limit == "time":
        return f"Stopped: the run reached its time limit ({limits.max_runtime_s // 60} min)."
    if limit == "cost" and own:
        return (
            f"Stopped: the run reached this automation's cost cap "
            f"(${limits.max_cost_usd:.2f}, sub-agents included)."
        )
    if limit == "cost":
        return f"Stopped: the run reached its cost limit (${limits.max_cost_usd:.2f})."
    if limit == "tokens" and own:
        return (
            f"Stopped: the run reached this automation's token cap "
            f"({limits.max_tokens:,} tokens, sub-agents included)."
        )
    if limit == "tokens":
        return f"Stopped: the run reached its token limit ({limits.max_tokens:,} tokens)."
    return f"Stopped after {limits.max_consecutive_errors} failed or blocked actions in a row."


# What an ask_user answer says when nobody answers (runtime/agent_calls.py).
DECIDE_YOURSELF = "Use your best judgement, and say in your answer what you chose."


def plan_listing(steps: list[dict[str, Any]]) -> str:
    return "\n".join(f"{i}. {s['title']}" for i, s in enumerate(steps, 1))


def context_budget(model: ResolvedModel) -> int:
    """Tokens available for the conversation in one request to `model`."""
    context = model.context_window or max(32_000, int((model.compact_at_tokens or 0) * 1.25))
    reserve = min(model.max_output or 8_000, context // 4)
    return int((context - reserve) * 0.9)


async def get_run(db: AsyncSession, run_id: uuid.UUID) -> Run:
    run = await db.get(Run, run_id)
    assert run is not None
    return run
