"""Day plan API (docs/specs/31-day-plan.md). Ticking a plan's task off is the tasks API."""

from fastapi import APIRouter, Query

from app.api.deps import Db
from app.features.day_plan import history, service
from app.features.day_plan.schemas import (
    DayPlanIn,
    DayPlanOut,
    FormOut,
    HistoryOut,
    NoteIn,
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
    """Send the form: the planning run starts and applies the plan when it's done."""
    await service.submit(db, body)
    return await service.plan_out(db)


@router.post("/replan", response_model=DayPlanOut, status_code=202)
async def replan_today(body: ReplanIn, db: Db) -> DayPlanOut:
    """ "What changed?": a run updates the rest of today's plan."""
    await service.replan(db, body.text)
    return await service.plan_out(db)


@router.post("/note", response_model=DayPlanOut)
async def add_note(body: NoteIn, db: Db) -> DayPlanOut:
    """Add the user's note about today to the day document's Note section."""
    await service.add_note(db, body.text)
    return await service.plan_out(db)


@router.get("/history", response_model=HistoryOut)
async def get_history(
    db: Db, month: str = Query(pattern=r"^\d{4}-\d{2}$", description="YYYY-MM")
) -> HistoryOut:
    """The "Days" view: each day of the month with planned vs. done and focus minutes,
    the weeks with their summaries, and the planning streaks."""
    return await history.month(db, month)
