"""Daily Brief API: read latest/history, trigger on-demand refresh, list MCP tools."""

from fastapi import APIRouter

from app.api.deps import Db
from app.features.daily_brief import service
from app.features.daily_brief.schemas import (
    DailyBriefMcpToolOut,
    DailyBriefOut,
    DailyBriefStateOut,
)

router = APIRouter(prefix="/daily-brief", tags=["daily-brief"])


@router.get("", response_model=DailyBriefStateOut)
async def get_daily_brief(db: Db) -> DailyBriefStateOut:
    return await service.get_state(db)


@router.post("/refresh", response_model=DailyBriefOut, status_code=202)
async def refresh_daily_brief(db: Db) -> DailyBriefOut:
    brief = await service.trigger_refresh(db, notify_on_done=False)
    return service.brief_out(brief)


@router.get("/mcp-tools", response_model=list[DailyBriefMcpToolOut])
async def list_daily_brief_mcp_tools(db: Db) -> list[DailyBriefMcpToolOut]:
    return await service.list_mcp_tools(db)
