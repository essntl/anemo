"""The tools of Day plan's own runs (docs/specs/31-day-plan.md, features/day_plan/runs.py).

Only a Day plan run of the right kind may use each one (the run's options say which
day and kind it is), and they are offered to no other run (tools/registry.py). Their
capability, "dayplan.write", is always allowed: switching Day plan on and sending its
form is the user's go-ahead, and each tool can only change today's plan (the tasks in
it, through the tasks service, so every change is in the activity log and can be
undone) and the day's or week's document.
"""

import uuid
from datetime import date, time

from pydantic import BaseModel, Field, field_validator

from app.core.db import get_sessionmaker
from app.core.errors import AppError
from app.features.day_plan import apply, review, service
from app.features.day_plan import runs as day_runs
from app.features.runs.models import Run
from app.policy.models import Action
from app.tools.base import Tool, ToolContext, ToolResult

CAPABILITY = "dayplan.write"


async def _day_of(ctx: ToolContext, kinds: tuple[str, ...]) -> tuple[str, date] | str:
    """(kind, day) of the run, or why this run may not use the tool."""
    async with get_sessionmaker()() as db:
        run = await db.get(Run, ctx.run_id)
        found = day_runs.run_day(run) if run is not None else None
    if found is None or found[0] not in kinds:
        return "This tool only works in Day plan's own runs."
    return found


def _time(value: str | None) -> time | None:
    if value is None or not value.strip():
        return None
    try:
        hours, minutes = value.strip().split(":")
        return time(int(hours), int(minutes))
    except ValueError:
        raise ValueError(f"Not a time (HH:MM): {value}") from None


class PlanItem(BaseModel):
    task_id: str | None = Field(None, description="An existing task's id; leave out for a new task")
    title: str | None = Field(None, max_length=300, description="A new task's title")
    project: str | None = Field(
        None,
        max_length=100,
        description="A new task's project, by name (only if it obviously fits)",
    )
    start: str | None = Field(None, description="Start time today, HH:MM; leave out for no time")
    end: str | None = Field(None, description="End time, HH:MM (with a start)")

    @field_validator("start", "end")
    @classmethod
    def _hhmm(cls, v: str | None) -> str | None:
        _time(v)
        return v


class SetDayPlanInput(BaseModel):
    items: list[PlanItem] = Field(
        max_length=service.MAX_ITEMS,
        description="Today's tasks in order: the timed ones (start, end) and the untimed ones",
    )
    update_note: str | None = Field(
        None,
        max_length=1000,
        description="Re-plans only: what changed, in a line or two (for the day document)",
    )


class SetDayPlan(Tool):
    name = "set_day_plan"
    description = (
        "Apply today's plan: each listed task is due today (at its start time, with a "
        "reminder) or due today without a time; new tasks are made. For a re-plan, the "
        "list is the rest of the day: open plan tasks left out are dropped from today."
    )
    capability = CAPABILITY
    Input = SetDayPlanInput
    idempotent = False

    def actions(self, args: SetDayPlanInput, ctx: ToolContext) -> list[Action]:
        return [
            Action(
                capability=self.capability,
                summary=f"Plan today: {len(args.items)} task{'s' if len(args.items) != 1 else ''}",
            )
        ]

    async def run(self, args: SetDayPlanInput, ctx: ToolContext) -> ToolResult:
        found = await _day_of(ctx, ("plan", "replan"))
        if isinstance(found, str):
            return ToolResult(content=found, is_error=True)
        kind, day = found
        items = []
        for i in args.items:
            task_id = None
            if i.task_id:
                try:
                    task_id = uuid.UUID(i.task_id)
                except ValueError:
                    return ToolResult(content=f"No task with id {i.task_id}.", is_error=True)
            items.append(
                apply.ItemIn(
                    task_id=task_id,
                    title=i.title,
                    project=i.project,
                    start=_time(i.start),
                    end=_time(i.end),
                )
            )
        async with get_sessionmaker()() as db:
            plan = await service.get_plan(db, day)
            if plan is None:
                return ToolResult(content="Today has no plan to set.", is_error=True)
            if kind == "plan" and plan.planned_at is not None:
                return ToolResult(content="Today is planned already.", is_error=True)
            try:
                applied = await apply.apply_plan(
                    db,
                    plan,
                    items,
                    run_id=ctx.run_id,
                    update_note=(args.update_note or "Re-planned.") if kind == "replan" else None,
                )
            except AppError as exc:
                return ToolResult(content=exc.message, is_error=True)
        text = f"Planned {applied.scheduled} task{'s' if applied.scheduled != 1 else ''}"
        if applied.created:
            text += f" ({len(applied.created)} new: {', '.join(applied.created)})"
        if applied.dropped:
            text += f"; dropped from today: {', '.join(applied.dropped)}"
        if applied.merged:
            text += f"; already in the plan, so left out: {', '.join(applied.merged)}"
        return ToolResult(content=text + ". The day document is updated.")


class WriteDayLogInput(BaseModel):
    comment: str | None = Field(
        None, max_length=600, description="At most two sentences on how the day went"
    )


class WriteDayLog(Tool):
    name = "write_day_log"
    description = (
        "Write the evening Log section of today's day document: what was done (with focus "
        "minutes), what wasn't, extra tasks and the totals, from the tasks and the focus "
        "timer. Changes no task."
    )
    capability = CAPABILITY
    Input = WriteDayLogInput
    idempotent = True  # writes the same section again

    def actions(self, args: WriteDayLogInput, ctx: ToolContext) -> list[Action]:
        return [Action(capability=self.capability, summary="Write today's log")]

    async def run(self, args: WriteDayLogInput, ctx: ToolContext) -> ToolResult:
        found = await _day_of(ctx, ("log",))
        if isinstance(found, str):
            return ToolResult(content=found, is_error=True)
        async with get_sessionmaker()() as db:
            plan = await service.get_plan(db, found[1])
            if plan is None:
                return ToolResult(content="That day has no plan.", is_error=True)
            try:
                await review.write_log(db, plan, args.comment, run_id=ctx.run_id)
            except AppError as exc:
                return ToolResult(content=exc.message, is_error=True)
        return ToolResult(content="The log is in the day document.")


class WriteWeekReviewInput(BaseModel):
    observation: str = Field(
        min_length=1, max_length=800, description="ONE honest observation, one or two sentences"
    )


class WriteWeekReview(Tool):
    name = "write_week_review"
    description = (
        "Write this week's summary document (days planned, done vs. planned, focus, tasks "
        "pushed repeatedly, from the plans) with your one observation, and tell the user."
    )
    capability = CAPABILITY
    Input = WriteWeekReviewInput
    idempotent = True

    def actions(self, args: WriteWeekReviewInput, ctx: ToolContext) -> list[Action]:
        return [Action(capability=self.capability, summary="Write the week's summary")]

    async def run(self, args: WriteWeekReviewInput, ctx: ToolContext) -> ToolResult:
        found = await _day_of(ctx, ("week",))
        if isinstance(found, str):
            return ToolResult(content=found, is_error=True)
        async with get_sessionmaker()() as db:
            try:
                doc = await review.write_week(db, found[1], args.observation, run_id=ctx.run_id)
            except AppError as exc:
                return ToolResult(content=exc.message, is_error=True)
        return ToolResult(content=f"Saved as {doc.path}; the user was notified.")


DAY_PLAN_TOOLS: list[Tool] = [SetDayPlan(), WriteDayLog(), WriteWeekReview()]
DAY_PLAN_TOOL_NAMES = frozenset(t.name for t in DAY_PLAN_TOOLS)
