"""An agent step's tool calls: settling each one against the policy, asking for approval,
and running it (runtime/agent.py)."""

import asyncio
import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.features.automations import service as automations
from app.features.runs.models import Approval, Run, ToolCall
from app.policy.models import Grant
from app.providers.base import (
    AttachmentRef,
    ContentBlock,
    Message,
    TextBlock,
    ToolResultBlock,
    ToolUseBlock,
)
from app.runtime import (
    tool_calls,
)
from app.runtime.agent_common import (
    DECIDE_YOURSELF,
    DONE_TOOL_STATUSES,
    INVALID_JSON_KEY,
    plan_listing,
)
from app.runtime.agent_subruns import AgentSubRuns
from app.tools import plugin_tool
from app.tools.base import Tool, ToolResult
from app.tools.builtin.ask import AskUserInput, clean_options
from app.tools.builtin.plan import PlanInput
from app.tools.compact_proxy import (
    CORE_TOOL_NAMES,
    PROXY_TOOL_NAME,
    describe_tool,
    unwrap_proxy_call,
)

log = logging.getLogger(__name__)


class AgentToolCalls(AgentSubRuns):
    def _plan_approved(self, run: Run) -> list[str] | None:
        approved = run.options.get("approved_plan")
        return list(approved) if approved is not None else None

    def _resolve_proxy(self, use: ToolUseBlock) -> tuple[str, ToolUseBlock, str | None]:
        """Classify a tool call: direct, proxy inspect, proxy execute, or malformed proxy."""
        if use.name != PROXY_TOOL_NAME or PROXY_TOOL_NAME in self.tools:
            return "direct", use, None
        target, args, error = unwrap_proxy_call(use.input, invalid_json_key=INVALID_JSON_KEY)
        if error is not None or target is None:
            return "error", use, error or "Invalid use_tool call."
        if args is None:
            return "inspect", ToolUseBlock(id=use.id, name=target, input={}), None
        return "execute", ToolUseBlock(id=use.id, name=target, input=args), None

    async def _process_tools(self, db: AsyncSession, run: Run, uses: list[ToolUseBlock]) -> str:
        """Settle the tool calls of the current step in order. Returns why the run has to
        wait ("waiting", "paused", "blocked", "waiting_child") or "done" once every call
        is settled and the results are handed to the model."""
        rows = await self._step_rows(db, run)
        grants = [Grant.model_validate(g) for g in run.grants]
        for position, use in enumerate(uses):
            row = await self._row_for(db, run, rows, position, use)
            stop = await self._settle_call(db, run, row, use, grants)
            if stop is not None:
                return stop

        if any(r.status == "waiting_child" for r in rows.values()):
            await db.commit()
            return "waiting_child"  # continue when the sub-agents are done
        await self._hand_results_to_model(db, run, rows)
        return "done"

    async def _step_rows(self, db: AsyncSession, run: Run) -> dict[str, ToolCall]:
        """The calls of this step recorded so far (all of them when it is resumed)."""
        return {
            r.provider_call_id: r
            for r in await db.scalars(
                select(ToolCall).where(ToolCall.run_id == run.id, ToolCall.step == run.step)
            )
        }

    async def _row_for(
        self,
        db: AsyncSession,
        run: Run,
        rows: dict[str, ToolCall],
        position: int,
        use: ToolUseBlock,
    ) -> ToolCall:
        row = rows.get(use.id)
        if row is None:
            mode, target_use, _ = self._resolve_proxy(use)
            # Record execute calls under the unwrapped tool name & args so approvals,
            # timelines and audit logs show the real action; inspect calls stay `use_tool`.
            tool_name = target_use.name if mode == "execute" else use.name
            args = (
                target_use.input
                if mode == "execute"
                else ({"name": target_use.name} if mode == "inspect" else use.input)
            )
            row = ToolCall(
                run_id=run.id,
                step=run.step,
                position=position,
                provider_call_id=use.id,
                tool_name=tool_name,
                args=args,
            )
            db.add(row)
            await db.flush()
            rows[use.id] = row
        return row

    async def _settle_call(
        self, db: AsyncSession, run: Run, row: ToolCall, use: ToolUseBlock, grants: list[Grant]
    ) -> str | None:
        """Settle one call, by the state it is in. Returns the outcome that ends the step
        early, or None to go on with the next call. The order of the checks matters: an
        approval that is still pending comes before a pause, a pause before running
        anything (tests/api/test_agent_loop.py)."""
        if row.status in DONE_TOOL_STATUSES:
            return None
        if row.status == "waiting_child":
            await self._collect_subagent(db, run, row)  # done if the sub-agent is
            return None
        mode, resolved_use, proxy_error = self._resolve_proxy(use)
        if mode == "error":
            await self._finish_row(
                db, row, "failed", ToolResult(content=proxy_error or "Invalid call.", is_error=True)
            )
            return None
        if mode == "inspect":
            await self._inspect_deferred(db, row, resolved_use.name)
            return None
        use = resolved_use
        tool = self.tools.get(use.name)
        if row.status == "waiting_approval":
            return await self._resume_decided(db, run, row, use, tool)
        if await self._pause_requested(db):
            await db.commit()
            return "paused"
        if row.status == "running":
            await self._resume_interrupted(db, run, row, use, tool)
            return None
        return await self._decide_new_call(db, run, row, use, tool, grants)

    async def _inspect_deferred(self, db: AsyncSession, row: ToolCall, target_name: str) -> None:
        """Return a deferred tool's standalone JSON schema without touching the prompt prefix."""
        target = self.tools.get(target_name)
        if target is None or target.hidden:
            names = ", ".join(sorted(n for n, t in self.tools.items() if not t.hidden)) or "none"
            await self._finish_row(
                db,
                row,
                "failed",
                ToolResult(
                    content=f"Unknown tool '{target_name}'. Available tools: {names}.",
                    is_error=True,
                ),
            )
            return
        row.capability, row.decision, row.risk = "agent.tools", "allow", "safe"
        await self._finish_row(db, row, "succeeded", ToolResult(content=describe_tool(target)))

    async def _resume_decided(
        self, db: AsyncSession, run: Run, row: ToolCall, use: ToolUseBlock, tool: Tool | None
    ) -> str | None:
        """A call that waited for the user: an approval, a plan review or a question."""
        approval = await db.scalar(select(Approval).where(Approval.tool_call_id == row.id))
        if approval is None or approval.status == "pending":
            await db.commit()
            return "waiting"
        if await self._pause_requested(db):
            await db.commit()
            return "paused"
        if approval.kind == "question":
            asked = _note_question(run, row, approval)
            await self._finish_row(db, row, "succeeded", _answer(approval, row))
            if asked is not None:
                await self._emit("message.question", asked)
            return None
        if approval.status != "approved" or tool is None:
            await self._finish_row(db, row, "denied", _denial(approval))
            return None
        if approval.kind == "plan":
            await self._run_approved_plan(db, run, row, tool, use)
            return None
        await self._execute(db, run, row, tool, tool.Input.model_validate(use.input))
        return None

    async def _resume_interrupted(
        self, db: AsyncSession, run: Run, row: ToolCall, use: ToolUseBlock, tool: Tool | None
    ) -> None:
        """The worker crashed while this call ran. Only safe calls are repeated."""
        if tool is not None and tool.idempotent:
            await self._execute(db, run, row, tool, tool.Input.model_validate(use.input))
            return
        await self._finish_row(
            db,
            row,
            "interrupted",
            ToolResult(
                content="The run was interrupted while this action was running; its "
                "outcome is unknown. Check the current state before retrying.",
                is_error=True,
            ),
        )

    async def _decide_new_call(
        self,
        db: AsyncSession,
        run: Run,
        row: ToolCall,
        use: ToolUseBlock,
        tool: Tool | None,
        grants: list[Grant],
    ) -> str | None:
        """A new call: validate it, then a question goes to the user, plan review comes
        next, and everything else is up to the permission engine."""
        args = await self._validate(db, row, use, tool)
        if args is None or tool is None:
            return None

        if isinstance(args, AskUserInput):
            return await self._new_question(db, run, row, tool, args)

        approved_plan = self._plan_approved(run)
        if self.plan_review == "always" and tool.name == "update_plan":
            titles = [s.title for s in args.steps]
            if titles != approved_plan:
                return await self._ask_plan_review(db, run, row, tool, args)
        elif self.plan_review == "always" and approved_plan is None:
            row.capability, row.decision = tool.capability, "deny"
            row.decision_reason = "the plan has not been approved yet"
            await self._finish_row(
                db,
                row,
                "denied",
                ToolResult(
                    content="The user reviews your plan before you act. Call update_plan "
                    "with your plan first; other tools work once it is approved.",
                    is_error=True,
                ),
            )
            return None

        return await self._decide_by_policy(db, run, row, tool, args, grants)

    async def _new_question(
        self, db: AsyncSession, run: Run, row: ToolCall, tool: Tool, args: AskUserInput
    ) -> str | None:
        row.capability, row.decision = tool.capability, "ask"
        row.decision_reason = "a question for the user"
        row.args = {**row.args, "options": clean_options(args.options)}
        if self.on_ask != "pause":  # nobody is there (the tool is not offered then)
            await self._finish_row(
                db,
                row,
                "succeeded",
                ToolResult(content="Nobody is here to answer. " + DECIDE_YOURSELF),
            )
            return None
        return await self._ask(db, run, row, tool, "question", args.question)

    async def _decide_by_policy(
        self,
        db: AsyncSession,
        run: Run,
        row: ToolCall,
        tool: Tool,
        args: Any,
        grants: list[Grant],
    ) -> str | None:
        await tool.prepare(args, self.ctx)
        verdict = tool_calls.decide(
            tool,
            args,
            self.ctx,
            self.policy,
            ceiling=self.ceiling,
            ancestors=self.ancestors,
            grants=grants,
            ask_contacts=self._asks_contacts(tool),
        )
        actions = verdict.actions
        row.capability = tool.capability
        row.actions = [a.model_dump() for a in actions]
        row.risk = verdict.risk
        evaluation = verdict.evaluation
        row.decision, row.decision_reason = evaluation.decision, evaluation.reason

        if evaluation.decision == "deny":
            await self._finish_row(
                db,
                row,
                "denied",
                ToolResult(
                    content="Not allowed by the user's permission settings "
                    f"({evaluation.reason}). "
                    "Do not retry; continue without it or tell the user.",
                    is_error=True,
                ),
            )
            await self._emit("tool.denied", {"tool_call_id": str(row.id)})
            return None
        if evaluation.decision == "ask":
            summary = "; ".join(a.summary for a in actions if a.summary) or tool.name
            if self.on_ask == "pause" and await self._asked_before(db, run, row):
                return None
            if self.on_ask == "pause":
                return await self._ask(db, run, row, tool, "action", summary)
            # Unattended and set not to wait: the answer is no, never a silent yes.
            row.decision_reason = f"{evaluation.reason}; nobody is here to approve"[:300]
            await self._finish_row(
                db,
                row,
                "denied",
                ToolResult(
                    content="This action needs the user's approval and this unattended "
                    "run does not wait for it. Do not retry; continue without it and "
                    "say in your answer what you could not do.",
                    is_error=True,
                ),
            )
            await self._emit("tool.denied", {"tool_call_id": str(row.id)})
            if self.on_ask == "fail":
                self.blocked_by = summary
                return "blocked"
            return None
        await self._execute(db, run, row, tool, args)
        return None

    async def _hand_results_to_model(
        self, db: AsyncSession, run: Run, rows: dict[str, ToolCall]
    ) -> None:
        # Every call of this step is settled: hand the results to the model.
        ordered = sorted(rows.values(), key=lambda r: r.position)
        results: list[ContentBlock] = [
            ToolResultBlock(
                tool_use_id=r.provider_call_id, content=r.result or "", is_error=r.is_error
            )
            for r in ordered
        ]
        # Images go after all tool results: not every provider accepts them inside a
        # tool result, but all accept them in the user turn that carries the results.
        for r in ordered:
            for image in (r.result_data or {}).get("images", []):
                results.append(TextBlock(text=f"[Image from {r.tool_name}: {image['name']}]"))
                results.append(
                    AttachmentRef(
                        attachment_id=image["attachment_id"], filename=image["name"], kind="image"
                    )
                )
        errors = int(run.totals.get("consecutive_errors", 0))
        for r in ordered:
            errors = errors + 1 if r.is_error else 0
        run.totals = {**run.totals, "consecutive_errors": errors}
        run.transcript = [*run.transcript, Message(role="user", content=results).model_dump()]
        await db.commit()

    async def _validate(
        self, db: AsyncSession, row: ToolCall, use: ToolUseBlock, tool: Tool | None
    ) -> Any:
        """Parsed arguments, or None after recording why the call cannot run."""
        if tool is None:
            names = ", ".join(sorted(n for n, t in self.tools.items() if not t.hidden)) or "none"
            await self._finish_row(
                db,
                row,
                "failed",
                ToolResult(
                    content=f"Unknown tool '{use.name}'. Available tools: {names}.", is_error=True
                ),
            )
            return None
        if INVALID_JSON_KEY in use.input:
            await self._finish_row(
                db,
                row,
                "failed",
                ToolResult(
                    content="The tool arguments were not valid JSON. Try again.", is_error=True
                ),
            )
            return None
        try:
            return tool.Input.model_validate(use.input)
        except ValidationError as exc:
            problems = "; ".join(
                f"{'.'.join(str(p) for p in e['loc']) or 'input'}: {e['msg']}"
                for e in exc.errors()[:5]
            )
            hint = ""
            if self._default_compact() and tool.name not in CORE_TOOL_NAMES:
                hint = (
                    f' Call {PROXY_TOOL_NAME} with only {{"name": "{tool.name}"}} '
                    "to see its parameter schema."
                )
            await self._finish_row(
                db,
                row,
                "failed",
                ToolResult(
                    content=f"Invalid arguments for {tool.name}: {problems}{hint}", is_error=True
                ),
            )
            return None

    async def _ask(
        self, db: AsyncSession, run: Run, row: ToolCall, tool: Tool, kind: str, summary: str
    ) -> str:
        row.status = "waiting_approval"
        approval = Approval(run_id=run.id, tool_call_id=row.id, kind=kind, summary=summary[:500])
        db.add(approval)
        await db.commit()
        await self._emit(
            "approval.requested",
            {
                "approval_id": str(approval.id),
                "tool_call_id": str(row.id),
                "tool": tool.name,
                "kind": kind,
                "summary": approval.summary,
            },
        )
        return "waiting"

    async def _ask_plan_review(
        self, db: AsyncSession, run: Run, row: ToolCall, tool: Tool, args: PlanInput
    ) -> str:
        row.capability, row.decision = tool.capability, "ask"
        row.decision_reason = "plan review is on"
        # Show the proposed plan right away, so the user can review it in context.
        steps = [s.model_dump() for s in args.steps]
        run.plan = steps
        run.plan_version += 1
        await self._emit("plan.updated", {"steps": steps, "proposed": True})
        return await self._ask(db, run, row, tool, "plan", f"Review the plan ({len(steps)} steps)")

    async def _run_approved_plan(
        self, db: AsyncSession, run: Run, row: ToolCall, tool: Tool, use: ToolUseBlock
    ) -> None:
        # The user may have edited the steps when approving; row.args holds the result.
        args = PlanInput.model_validate(row.args)
        edited = row.args != use.input
        await self._execute(db, run, row, tool, args)
        row.result = (
            "The user approved the plan after editing it. Follow this plan:\n"
            + plan_listing(args.model_dump()["steps"])
            if edited
            else "The user approved the plan. Go ahead."
        )
        run.options = {**run.options, "approved_plan": [s.title for s in args.steps]}
        await db.commit()

    async def _execute(
        self, db: AsyncSession, run: Run, row: ToolCall, tool: Tool, args: Any
    ) -> None:
        run.totals = {**run.totals, "tool_calls": run.totals.get("tool_calls", 0) + 1}
        if run.totals["tool_calls"] > self.policy.limits.max_tool_calls:
            await self._finish_row(
                db,
                row,
                "denied",
                ToolResult(
                    content="The tool call limit for this run has been reached.", is_error=True
                ),
            )
            return
        if tool.name == "run_subagent":
            await self._start_subagent(db, run, row, args)
            return
        if isinstance(tool, plugin_tool.PluginToolBase):
            await self._start_plugin_script(db, run, row, tool, args)
            return
        row.status, row.started_at = "running", datetime.now(UTC)
        await db.commit()  # checkpoint: a crash from here on is detected on resume
        self.current_call = self.ctx.call_id = row.id
        await self._emit("tool.started", {"tool_call_id": str(row.id), "tool": tool.name})
        try:
            result = await tool_calls.run_tool(tool, args, self.ctx)
        except asyncio.CancelledError:
            row.status, row.ended_at = "cancelled", datetime.now(UTC)
            await db.commit()
            raise
        if result.data and result.data.get("sources"):
            # Web sources, so citations in the answer can be turned into links.
            sources = [*run.options.get("sources", []), *result.data["sources"]]
            run.options = {**run.options, "sources": sources}
            self.ctx.state["sources"] = sources
        new_plan = self.ctx.state.get("plan")
        if new_plan is not None and new_plan != run.plan:
            run.plan = new_plan
            run.plan_version += 1
        self._checkpoint_time(run)
        await self._note_change(db, run, row, tool, args, result)  # committed with the row
        await self._finish_row(db, row, "failed" if result.is_error else "succeeded", result)

    # -- automation runs -----------------------------------------------------------

    def _asks_contacts(self, tool: Tool) -> bool:
        """Automation runs ask before a tool reaches other people, whatever the policy
        says, unless the automation allows that tool (policy/engine.py)."""
        return tool_calls.asks_contacts(tool, self.automation)

    async def _asked_before(self, db: AsyncSession, run: Run, row: ToolCall) -> bool:
        """An earlier run of the automation already waits for the user's approval of the
        same call: say so instead of asking again (the user would see it twice)."""
        if self.automation is None or not self.automation.get("id"):
            return False
        pending = await automations.pending_duplicate(
            db,
            uuid.UUID(self.automation["id"]),
            self._root_run_id(run),
            row.tool_name,
            row.args,
        )
        if pending is None:
            return False
        row.decision_reason = "an earlier run already asks the user for this"
        await self._finish_row(
            db,
            row,
            "denied",
            ToolResult(
                content="An earlier run of this automation already waits for the user's "
                "approval of exactly this action; it happens if they approve it. Do not ask "
                "again: carry on without it.",
                is_error=True,
            ),
        )
        return True


def _answer(approval: Approval, row: ToolCall) -> ToolResult:
    """The result of an ask_user call: the user's answer, or that it is up to the agent."""
    answer = str(row.args.get("answer") or "").strip()
    if approval.status == "approved" and answer:
        return ToolResult(content=f"The user answered: {answer}")
    if approval.status == "expired":
        return ToolResult(content="Nobody answered within a day. " + DECIDE_YOURSELF)
    return ToolResult(content="The user left this to you. " + DECIDE_YOURSELF)


def _note_question(run: Run, row: ToolCall, approval: Approval) -> dict[str, Any] | None:
    """Remember where in the answer the agent stopped to ask, so the chat can show the
    question and its answer between the text before and after it."""
    questions = list(run.totals.get("questions", []))
    if any(q.get("tool_call_id") == str(row.id) for q in questions):
        return None  # already noted (the step is being processed again)
    answer = str(row.args.get("answer") or "").strip()
    asked = {
        "tool_call_id": str(row.id),
        "at": len(run.totals.get("text", "")),
        "question": str(row.args.get("question") or approval.summary or ""),
        "answer": answer if approval.status == "approved" and answer else None,
    }
    run.totals = {**run.totals, "questions": [*questions, asked]}
    return asked


def _denial(approval: Approval) -> ToolResult:
    if approval.status == "expired":
        return ToolResult(
            content="Nobody answered the approval request within a day, so this was not "
            "allowed. Continue without it and say what you could not do.",
            is_error=True,
        )
    note = f" Their feedback: {approval.reason}" if approval.reason else ""
    if approval.kind == "plan":
        return ToolResult(
            content=f"The user did not approve this plan.{note} Propose a revised plan with "
            "update_plan, or ask the user what they want.",
            is_error=True,
        )
    said = f" The user said: {approval.reason}" if approval.reason else ""
    return ToolResult(content=f"The user did not approve this action.{said}", is_error=True)
