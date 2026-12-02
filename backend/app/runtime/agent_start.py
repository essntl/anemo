"""Starting and resuming agent runs: the job's entry point, picking a run up, the tools it
is offered, preparing an AgentRun and recording how it ended."""

import logging
import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.events import bus
from app.features.automations import service as automations
from app.features.conversations.models import ChatMessage
from app.features.runs import service as runs
from app.features.runs.models import TERMINAL_STATUSES, Run
from app.jobs import queue
from app.policy.engine import evaluate
from app.policy.models import Action, Policy
from app.providers.base import (
    Message,
)
from app.providers.router import NoModelAvailable
from app.runtime import (
    subagents,
)
from app.runtime.agent import AgentRun
from app.runtime.agent_common import MAX_CRASH_RESUMES, get_run, limit_message
from app.runtime.agent_finalize import after_answer, finalize, notify_question, save_progress
from app.runtime.agent_snapshot import resolve_models, session_key_for, snapshot_run
from app.runtime.history import (
    history_cap,
    latest_user_attachment_kinds,
    load_history,
    load_recent_history,
    needs_whole_history,
)
from app.runtime.lifecycle import drive_until_stopped, effort_for
from app.tools import mcp_tool, plugin_tool, registry
from app.tools.base import Tool
from app.tools.builtin import computer
from app.tools.builtin.triggers import trigger_access
from app.web.settings import WebSettings
from app.workspace.access import WorkspaceSettings

log = logging.getLogger(__name__)


async def _answer_message(db: AsyncSession, run: Run) -> tuple[uuid.UUID, uuid.UUID] | None:
    """(message, run) of the chat answer a run works for: its own, or for a sub-agent
    the answer of the agent at the top."""
    current: Run | None = run
    for _ in range(subagents.ABSOLUTE_MAX_DEPTH + 1):
        if current is None:
            return None
        if current.assistant_message_id is not None:
            return current.assistant_message_id, current.id
        current = await db.get(Run, current.parent_run_id) if current.parent_run_id else None
    return None


async def execute_agent_run(run_id: uuid.UUID) -> None:
    """Set the run up, drive its loop until it ends or has to wait, then record how."""
    agent = await _prepare(run_id)
    if agent is None:
        return
    # A worker shutdown is not caught: the job is handed back and resumes from the checkpoint.
    driven = await drive_until_stopped(run_id, agent.drive())
    outcome, error = "completed", None
    if driven.cancelled:
        outcome = "cancelled"
    elif driven.error is not None:
        outcome, error = "failed", driven.error
    elif driven.value is not None:
        outcome = driven.value

    await _record_outcome(run_id, agent, outcome, error)


async def pick_up(db: AsyncSession, run: Run) -> bool:
    """Whether this worker should drive the run now. A stale or duplicate job leaves it
    alone; a run stopped before it started, or interrupted too often, is ended here.
    After a crash the restart is counted (refactor/BUGS.md run-1)."""
    if run.status in TERMINAL_STATUSES:
        return False
    if run.status in ("paused", "waiting_approval", "waiting_subagent"):
        return False  # a stale job: the run continues when it is resumed, approved or woken
    if run.cancel_requested:
        await finalize(db, run, "cancelled")
        return False
    if run.status == "running":
        if await queue.other_worker_has_run(db, run.id):
            return False  # a duplicate job: another worker is executing this run
        # The previous worker died. Resume from the last checkpoint.
        run.attempt += 1
        if run.attempt > MAX_CRASH_RESUMES:
            await finalize(
                db,
                run,
                "failed",
                error="The worker was interrupted repeatedly while running this.",
            )
            return False
        await runs.emit(db, run, "run.restarted", {"attempt": run.attempt})
        if run.totals.get("text"):
            await runs.emit(db, run, "message.delta", {"text": run.totals["text"]})
    return True


async def _event_started(db: AsyncSession, run: Run) -> bool:
    """An event trigger started it (or the run it works for, for a sub-agent)."""
    top = await db.get(Run, run.root_run_id) if run.root_run_id else run
    return bool((top or run).options.get("event"))


def _unattended(run: Run) -> bool:
    """Nobody watches it: an automation's run, or a sub-agent of one."""
    return run.automation_id is not None or bool((run.policy or {}).get("automation"))


async def run_tools(
    db: AsyncSession,
    run: Run,
    policy: Policy,
    ceiling: Policy | None,
    ancestors: list[Policy],
    *,
    web: WebSettings,
    skills: list[str],
    has_chat: bool,
) -> list[Tool]:
    """The tools a run is offered, from its snapshot (`run.policy`): the built-in set for
    its kind and settings, its MCP tools, then an automation's allow-list and a sub-agent's
    chosen tools. Also used by `python -m app.cli request-size`, to show the request a run
    sent."""
    assert run.policy is not None  # the snapshot is taken before the run is driven
    event_started = await _event_started(db, run)
    tools = registry.toolset_for(
        run.kind,
        policy,
        ceiling,
        has_skills=bool(skills),
        has_search=bool(web.search_url()),
        has_memory=bool(run.policy.get("memory")),
        is_automation=run.automation_id is not None,
        unattended=_unattended(run),
        has_browser=bool(run.policy.get("browser")),
        has_computer=bool(run.policy.get("computer")),
        can_spawn=run.kind == "agent"
        and run.depth < min(policy.limits.max_subagent_depth, subagents.ABSOLUTE_MAX_DEPTH),
        can_ask=run.kind == "agent" and run.automation_id is None and run.depth == 0,
        has_chat=has_chat,
        has_phone=run.depth == 0
        and run.options.get("source") == "voice"
        and bool(run.options.get("device_id")),
        event_started=event_started,
        is_subagent=run.parent_run_id is not None,
        ancestors=ancestors,
        off=run.policy.get("off") or (),
    )
    if run.kind == "agent":
        plugin_tools = await plugin_tool.for_run(db, run.policy.get("plugin_tools") or [])
        for tool in [*await mcp_tool.for_run(db, run.policy.get("mcp_tools") or []), *plugin_tools]:
            probe = Action(capability=tool.capability, risk="safe")
            verdict = evaluate(probe, policy, ceiling=ceiling, ancestors=ancestors)
            if verdict.decision != "deny":
                tools.append(tool)
    unattended_by = run.policy.get("automation")  # the automation's settings, if any
    tools = registry.allowed(
        tools, (unattended_by or {}).get("tools"), unattended=unattended_by is not None
    )
    # A sub-agent given a task-specific list: only those (it can only narrow the set).
    chosen = (run.options.get("subagent") or {}).get("tools")
    if chosen:
        tools = registry.allowed(tools, chosen)
    return tools


async def _prepare(run_id: uuid.UUID) -> AgentRun | None:
    """Pick the run up and build its loop from the snapshot (taken now for a new run).
    None when there is nothing to drive."""
    async with get_sessionmaker()() as db:
        run = await db.get(Run, run_id)
        if run is None or not await pick_up(db, run):
            return None
        # Two runs of one automation never work at once: this one may have to wait.
        if not await automations.may_start(db, run):
            return None

        whole = True  # the transcript has the whole conversation
        if not run.transcript:
            assert run.conversation_id is not None
            message = await db.get(ChatMessage, run.assistant_message_id)
            assert message is not None
            history, whole = await load_recent_history(
                db, run.conversation_id, message.seq, max_tokens=await history_cap(db)
            )
            run.transcript = [m.model_dump() for m in history]
        transcript = [Message.model_validate(m) for m in run.transcript]

        if run.policy is None:
            await snapshot_run(db, run, transcript)
        assert run.policy is not None
        policy = Policy.model_validate(run.policy["policy"])
        ceiling = (
            Policy.model_validate(run.policy["ceiling"]) if run.policy.get("ceiling") else None
        )
        workspace = WorkspaceSettings.model_validate(run.policy.get("workspace") or {})
        web = WebSettings.model_validate(run.policy.get("web") or {})
        skills = [s["slug"] for s in run.policy.get("skills") or []]
        ancestors = [Policy.model_validate(p) for p in run.policy.get("ancestors") or []]

        # The answer that files given to the user are attached to (a sub-agent's go to
        # the answer of the agent at the top).
        answer_message = await _answer_message(db, run)

        needs = {"tools"}
        if "image" in latest_user_attachment_kinds(transcript):
            needs.add("vision")
        try:
            candidates = await resolve_models(db, run, needs)
        except NoModelAvailable as exc:
            await finalize(db, run, "failed", error=exc.message)
            return None
        if not whole and needs_whole_history(candidates):
            # The snapshot saved the new message's turn context on its row, so the
            # whole history has it too.
            assert run.conversation_id is not None and run.assistant_message_id is not None
            message = await db.get(ChatMessage, run.assistant_message_id)
            assert message is not None
            transcript = await load_history(db, run.conversation_id, before_seq=message.seq)
            run.transcript = [m.model_dump() for m in transcript]
        tools = await run_tools(
            db, run, policy, ceiling, ancestors, web=web, skills=skills,
            has_chat=answer_message is not None,
        )  # fmt: skip
        uses_browser = bool(run.policy.get("browser"))
        in_project = run.policy.get("project")
        project_id = uuid.UUID(in_project["id"]) if in_project else None
        # The browser belongs to the conversation, so it survives between turns.
        browser_session = run.conversation_id or run.id
        unattended_by = run.policy.get("automation")  # the automation's settings, if any
        automation_id = run.automation_id
        on_ask = (run.policy.get("automation") or {}).get("on_ask", "pause")
        effort = await effort_for(db, run)
        access = trigger_access(
            unattended=_unattended(run),
            event_started=await _event_started(db, run),
            chat_turn=answer_message is not None and run.parent_run_id is None,
        )
        await runs.set_status(db, run, "running")  # commits

    return AgentRun(
        run_id,
        candidates,
        policy,
        ceiling,
        tools,
        workspace,
        web=web,
        system=run.policy.get("system"),
        plan_review=run.policy.get("plan_review", "off"),
        skills=skills,
        usage_kind=run.kind,
        automation_id=automation_id,
        on_ask=on_ask,
        has_browser=uses_browser,
        has_computer=any(t.name in computer.COMPUTER_TOOL_NAMES for t in tools),
        my_browser=bool(run.policy.get("my_browser")),
        browser_session=browser_session,
        ancestors=ancestors,
        project_id=project_id,
        session_key=session_key_for(run),
        turn_context=run.options.get("turn_context"),
        reasoning_effort=effort,
        conversation_id=run.conversation_id,
        answer=answer_message,
        actor=runs.actor_for(run),
        automation=unattended_by,
        access=access,
    )


def _limit_fails(run: Run, agent: AgentRun) -> bool:
    return run.automation_id is not None and bool((agent.automation or {}).get("limit_fails"))


async def _record_outcome(
    run_id: uuid.UUID, agent: AgentRun, outcome: str, error: str | None
) -> None:
    """Save how the loop ended: waiting for the user or sub-agents, paused, stopped by a
    limit, blocked, refused, or finished (with the follow-ups of a completed answer)."""
    async with get_sessionmaker()() as db:
        run = await get_run(db, run_id)
        agent._checkpoint_time(run)
        partial = agent.progress.current
        if outcome in ("cancelled", "failed") and partial is not None:
            AgentRun._append_text(run, partial)  # keep what was streamed before it stopped
        if outcome in ("waiting", "paused"):
            await save_progress(db, run)
            if outcome == "paused":
                run.pause_requested = False
            await runs.set_status(db, run, "waiting_approval" if outcome == "waiting" else "paused")
            if outcome == "waiting":
                await bus.publish_global(
                    "approval.requested",
                    {
                        "run_id": str(run.id),
                        "conversation_id": str(run.conversation_id)
                        if run.conversation_id
                        else None,
                    },
                )
                unattended = ((run.policy or {}).get("automation") or {}).get("id")
                await automations.on_needs_approval(
                    db, run, uuid.UUID(unattended) if unattended else None
                )
                await notify_question(db, run)
        elif outcome == "waiting_child":
            await save_progress(db, run)
            await runs.set_status(db, run, "waiting_subagent")
            # They may all have finished in the meantime: then continue right away.
            await subagents.wake_parent(db, run.id)
        elif outcome == "blocked":
            run.options = {**run.options, "no_retry": True}  # it would stop the same way
            await finalize(
                db,
                run,
                "failed",
                error=f"Stopped because an action needed your approval: {agent.blocked_by}. "
                "(This automation is set to stop when approval is needed.)",
            )
        elif outcome.startswith("limit:") and _limit_fails(run, agent):
            # An automation with limits of its own: reaching one is a failure (a cheap model
            # looping). What it changed until then stays recorded.
            note = limit_message(outcome.removeprefix("limit:"), agent.policy.limits, own=True)
            await finalize(db, run, "failed", error=note, note=f"\n\n_{note}_")
        elif outcome.startswith("limit:"):
            note = limit_message(outcome.removeprefix("limit:"), agent.policy.limits)
            await finalize(db, run, "completed", note=f"\n\n_{note}_")
            await after_answer(db, run)
        elif outcome == "refused":
            await finalize(db, run, "failed", error="The model declined to continue.")
        else:
            await finalize(db, run, outcome, error=error)
            if outcome == "completed":
                await after_answer(db, run)
