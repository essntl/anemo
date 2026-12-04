"""Manual trigger endpoint for running the auto-archive sweep on demand."""

from fastapi import APIRouter

from app.api.deps import Db
from app.features.auto_archive import service

router = APIRouter(prefix="/auto-archive", tags=["auto-archive"])


@router.post("/run", response_model=service.SweepResult)
async def run_auto_archive(db: Db) -> service.SweepResult:
    """Run the auto-archive sweep immediately using current Workspace > Auto-archive settings."""
    return await service.run_sweep(db, force=True)
