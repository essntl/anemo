"""Read-only task listing and tag query helpers."""

import uuid
from datetime import date
from typing import Any

from sqlalchemy import Text, case, cast, func, literal_column, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.features.properties import service as properties
from app.features.properties.filters import property_conditions
from app.features.tasks.models import Task
from app.features.tasks.schemas import OPEN_STATUSES


def checklist_text() -> Any:
    """The texts of a task's checklist items, as one searchable string (SQL)."""
    texts = func.jsonb_path_query_array(Task.checklist, literal_column("'$[*].text'::jsonpath"))
    return cast(texts, Text)


async def list_tasks(
    db: AsyncSession,
    *,
    status: str = "open",
    project_id: uuid.UUID | None = None,
    tag: str | None = None,
    q: str | None = None,
    due_from: date | None = None,
    due_to: date | None = None,
    parent_id: uuid.UUID | None = None,
    source: str | None = None,
    external_key: str | None = None,
    property_filter: dict[str, Any] | None = None,
    include_archived: bool = False,
    limit: int = 2000,
) -> list[Task]:
    """`property_filter`: the shape of properties/filters.py (labels are turned into
    slugs; an unknown key or value is AppError code property_invalid)."""
    stmt = select(Task)
    if not include_archived and not external_key:
        stmt = stmt.where(Task.archived.is_(False))
    if property_filter:
        checked = await properties.check_filter(db, property_filter)
        stmt = stmt.where(*property_conditions(Task.properties, checked))
    if source:
        stmt = stmt.where(Task.source == source.strip().lower())
    if external_key:
        stmt = stmt.where(Task.external_key == external_key.strip())
    if parent_id:
        stmt = stmt.where(Task.parent_id == parent_id)
    if status == "open":
        stmt = stmt.where(Task.status.in_(OPEN_STATUSES))
    elif status != "all":
        stmt = stmt.where(Task.status == status)
    if project_id:
        stmt = stmt.where(Task.project_id == project_id)
    if tag:
        stmt = stmt.where(Task.tags.contains([tag.lower()]))
    if q:
        like = f"%{q}%"
        stmt = stmt.where(
            Task.title.ilike(like) | Task.description.ilike(like) | checklist_text().ilike(like)
        )
    if due_from:
        stmt = stmt.where(Task.due_date >= due_from)
    if due_to:
        stmt = stmt.where(Task.due_date <= due_to)
    # Open tasks first, so the limit can only ever drop old finished ones (audit B4: a long
    # list used to lose open tasks past the 500th row without a sign).
    finished = case((Task.status.in_(("done", "cancelled")), 1), else_=0)
    stmt = stmt.order_by(finished, Task.sort_order, Task.created_at).limit(limit)
    return list(await db.scalars(stmt))


async def all_tags(db: AsyncSession) -> list[str]:
    rows = await db.scalars(select(Task.tags).where(func.jsonb_array_length(Task.tags) > 0))
    return sorted({tag for tags in rows for tag in tags})
