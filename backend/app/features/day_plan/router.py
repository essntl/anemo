"""Day plan API (docs/specs/31-day-plan.md). Ticking a plan's task off is the tasks API."""

import uuid
from datetime import time

from fastapi import APIRouter, Query, Response

from app.api.deps import Db
from app.features.attention import service as attention
from app.features.day_plan import apply, draft, history, overrides, review, service
from app.features.day_plan.schemas import (
    DayPlanIn,
    DayPlanOut,
    DraftApplyIn,
    DraftIn,
    DraftOut,
    FormOut,
    HistoryOut,
    NoteIn,
    OverrideIn,
    OverrideOut,
    ReplanIn,
)

router = APIRouter(prefix="/day-plan", tags=["day-plan"])


@router.get("/today", response_model=DayPlanOut)
async def get_today(db: Db) -> DayPlanOut:
    """Today's plan, as the Home widget shows it (state "none" before it is planned)."""
    return await service.plan_out(db)


@router.get("/form", response_model=FormOut)
async def get_form(db: Db) -> FormOut:
    """What the "Plan your day" form offers: today's events (and their busy hours) and
    the open tasks, those left from yesterday and the overdue ones first."""
    return await service.form(db)


@router.post("/plan", response_model=DayPlanOut, status_code=202)
async def plan_today(body: DayPlanIn, db: Db) -> DayPlanOut:
    """Send the form: the planning run starts from the draft (POST /draft) and applies
    the plan when it's done."""
    made = await draft.draft(db, DraftIn(hours=body.hours, task_ids=body.task_ids))
    needs = attention.brief_lines(await attention.feed(db))
    await service.submit(db, body, draft.prompt_lines(made), needs)
    return await service.plan_out(db)


@router.post("/draft", response_model=DraftOut)
async def draft_today(body: DraftIn, db: Db) -> DraftOut:
    """A draft of today's plan without a model (docs/specs/36-planning.md): the tasks in
    the free time, by deadline, priority and estimate. Nothing changes until it's applied."""
    return await draft.draft(db, body)


@router.post("/draft/apply", response_model=DayPlanOut)
async def apply_draft(body: DraftApplyIn, db: Db) -> DayPlanOut:
    """Make a draft today's plan as it is, without a planning run (409 day_plan_busy while
    one is going)."""
    await apply.apply_draft(db, body)
    return await service.plan_out(db)


@router.post("/replan", response_model=DayPlanOut, status_code=202)
async def replan_today(body: ReplanIn, db: Db) -> DayPlanOut:
    """ "What changed?": a run updates the rest of today's plan."""
    await service.replan(db, body.text)
    return await service.plan_out(db)


@router.post("/note", response_model=DayPlanOut)
async def add_note(body: NoteIn, db: Db) -> DayPlanOut:
    """Add the user's note about today to the day document's Note section."""
    await review.add_note(db, body.text)
    return await service.plan_out(db)


@router.get("/history", response_model=HistoryOut)
async def get_history(
    db: Db, month: str = Query(pattern=r"^\d{4}-\d{2}$", description="YYYY-MM")
) -> HistoryOut:
    """The "Days" view: each day of the month with planned vs. done and focus minutes,
    the weeks with their summaries, and the planning streaks."""
    return await history.month(db, month)


@router.get("/overrides", response_model=list[OverrideOut])
async def list_overrides(db: Db) -> list[OverrideOut]:
    """The one-off changes of the planning times going on now or still to come."""
    return [overrides.out(r) for r in await overrides.upcoming(db, await service.today(db))]


@router.post("/overrides", response_model=OverrideOut, status_code=201)
async def add_override(body: OverrideIn, db: Db) -> OverrideOut:
    """Another planning time, or a skip, for a day or a range of days. Overlapping an
    existing change is refused (409 override_overlap)."""
    moment = time.fromisoformat(body.time) if body.time else None
    row = await overrides.add(db, body.start, body.end, moment, today=await service.today(db))
    return overrides.out(row)


@router.delete("/overrides/{override_id}", status_code=204)
async def remove_override(override_id: uuid.UUID, db: Db) -> Response:
    await overrides.remove(db, override_id)
    return Response(status_code=204)
