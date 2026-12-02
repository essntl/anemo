"""Uninstalling a plugin, and what data of it would go (features/plugins/service.py)."""

import asyncio
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.features.audit import service as audit
from app.features.calendar import service as calendar
from app.features.calendar.models import CalendarEvent
from app.features.documents import service as documents
from app.features.documents.models import Document
from app.features.plugins import island, registry, store
from app.features.plugins import secrets as plugin_secrets
from app.features.plugins.models import (
    Plugin,
    PluginAsset,
    PluginStorage,
)
from app.features.plugins.schemas import (
    PluginDataOut,
    PluginResourceOut,
)
from app.features.tasks import service as tasks
from app.features.tasks.models import Task

# -- uninstalling ----------------------------------------------------------------------------


def _written_by(column: Any, plugin: Plugin) -> Any:
    return column.startswith(f"plugin:{plugin.plugin_id}@", autoescape=True)


async def data_summary(db: AsyncSession, plugin: Plugin) -> PluginDataOut:
    """What it created and stores: what each uninstall choice affects."""
    rows = await registry.resources(db, plugin)
    storage = (
        await db.execute(
            select(func.count(), func.coalesce(func.sum(PluginStorage.size), 0)).where(
                PluginStorage.plugin_id == plugin.id
            )
        )
    ).one()
    assets = (
        await db.execute(
            select(func.count(), func.coalesce(func.sum(PluginAsset.size), 0)).where(
                PluginAsset.plugin_id == plugin.id
            )
        )
    ).one()

    async def count(model: Any) -> int:
        return int(
            await db.scalar(
                select(func.count())
                .select_from(model)
                .where(_written_by(model.created_by_ref, plugin))
            )
            or 0
        )

    return PluginDataOut(
        resources=[
            PluginResourceOut(
                kind=r.kind,
                id=r.item_id,
                object_type=r.object_type,
                object_id=r.object_id,
                label=await registry.label_of(db, r),
                owned=r.owned,
            )
            for r in rows
        ],
        storage_keys=int(storage[0]),
        storage_bytes=int(storage[1]),
        asset_count=int(assets[0]),
        asset_bytes=int(assets[1]),
        tasks=await count(Task),
        documents=await count(Document),
        events=await count(CalendarEvent),
    )


async def uninstall(db: AsyncSession, plugin: Plugin, *, keep: bool, ip: str) -> None:
    """Keep its data (what it created stays as the user's; scripts and MCP servers
    switched off) or remove it (what it registered is deleted; tasks, documents and
    events it created go to the trash; its storage is deleted). Files and versions are
    deleted either way. Commits."""
    if keep:
        await registry.release(db, plugin)
    else:
        for row in await registry.resources(db, plugin):
            await registry.remove(db, row)
        await db.commit()
        for task in list(
            await db.scalars(select(Task).where(_written_by(Task.created_by_ref, plugin)))
        ):
            await tasks.delete_task(db, task, deleted_by="user")
        for event in list(
            await db.scalars(
                select(CalendarEvent).where(_written_by(CalendarEvent.created_by_ref, plugin))
            )
        ):
            await calendar.delete_event(db, event, deleted_by="user")
        for doc in list(
            await db.scalars(select(Document).where(_written_by(Document.created_by_ref, plugin)))
        ):
            await documents.remove(db, doc, deleted_by="user")
    audit.record(
        db,
        "plugin.uninstall",
        target_type="plugin",
        target_id=plugin.plugin_id,
        ip=ip,
        details={"plugin": plugin.plugin_id, "data": "keep" if keep else "remove"},
    )
    plugin_id = plugin.plugin_id
    await plugin_secrets.forget_all(db, plugin.id)  # their encrypted values, not just the rows
    await db.delete(plugin)
    await db.commit()
    await island.clear(plugin_id)
    await asyncio.to_thread(store.remove_plugin, plugin_id)
