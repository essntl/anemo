"""Finding plugins and their versions, and what the app shows of them
(features/plugins/service.py)."""

import logging
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError, NotFound
from app.features.conversations.models import Conversation
from app.features.plugins import gate, permissions, store
from app.features.plugins.manifest import (
    is_higher,
    load,
)
from app.features.plugins.models import (
    Plugin,
    PluginChat,
    PluginVersion,
)
from app.features.plugins.schemas import (
    PluginAuthorOut,
    PluginChatOut,
    PluginDetailOut,
    PluginFileOut,
    PluginListOut,
    PluginOut,
    PluginSource,
    PluginVersionOut,
)
from app.features.provenance import service as provenance

log = logging.getLogger(__name__)


log = logging.getLogger(__name__)


# -- lookups ---------------------------------------------------------------------------------


async def get_plugin(db: AsyncSession, plugin_id: str) -> Plugin:
    plugin = await db.scalar(select(Plugin).where(Plugin.plugin_id == plugin_id))
    if plugin is None:
        raise NotFound(f"There is no plugin {plugin_id[:64]}", code="plugin_not_found")
    return plugin


async def list_plugins(db: AsyncSession) -> list[Plugin]:
    return list(await db.scalars(select(Plugin).order_by(Plugin.name, Plugin.plugin_id)))


async def versions_of(db: AsyncSession, plugin: Plugin) -> list[PluginVersion]:
    """Every stored version, oldest first."""
    rows = await db.scalars(
        select(PluginVersion)
        .where(PluginVersion.plugin_id == plugin.id)
        .order_by(PluginVersion.number)
    )
    return list(rows)


def approved_of(versions: list[PluginVersion]) -> PluginVersion | None:
    return next((v for v in versions if v.status == "approved"), None)


def pending_of(versions: list[PluginVersion]) -> PluginVersion | None:
    return next((v for v in reversed(versions) if v.status == "pending"), None)


async def version_row(db: AsyncSession, plugin: Plugin, version: str) -> PluginVersion:
    row = await db.scalar(
        select(PluginVersion).where(
            PluginVersion.plugin_id == plugin.id, PluginVersion.version == version
        )
    )
    if row is None:
        raise NotFound(f"The plugin has no version {version[:40]}", code="plugin_version_not_found")
    return row


async def version_files(db: AsyncSession, plugin: Plugin, version: str) -> dict[str, bytes]:
    """The files of one version, checked against their hashes."""
    row = await version_row(db, plugin, version)
    if row.status == "rejected":
        raise NotFound("A rejected version's files are deleted", code="plugin_version_not_found")
    return store.read_all(plugin.plugin_id, row.hash, row.files)


def status_of(plugin: Plugin) -> str:
    if plugin.error:
        return "error"
    if plugin.approved_version_id is None:
        return "needs_review"
    return "enabled" if plugin.enabled else "disabled"


def _made_by_assistant(plugin: Plugin, versions: list[PluginVersion]) -> bool:
    return plugin.source.get("kind") == "assistant" or any(
        v.created_by.startswith("chat:") for v in versions
    )


def plugin_icon_url(plugin: Plugin, version: PluginVersion, manifest: dict[str, Any]) -> str | None:
    icon = manifest.get("icon")
    if not icon:
        return None
    return f"/api/plugins/{plugin.plugin_id}/versions/{version.version}/files/{icon}"


# -- out models ------------------------------------------------------------------------------


def _plugin_out(plugin: Plugin, versions: list[PluginVersion]) -> PluginOut:
    approved = approved_of(versions)
    pending = pending_of(versions)
    shown = approved or (versions[-1] if versions else None)
    manifest = shown.manifest if shown else {}
    return PluginOut(
        id=plugin.plugin_id,
        name=manifest.get("name", plugin.name),
        description=manifest.get("description", ""),
        version=shown.version if shown else "",
        icon_url=plugin_icon_url(plugin, shown, manifest) if shown else None,
        enabled=plugin.enabled,
        status=status_of(plugin),  # type: ignore[arg-type]
        # An *update* waits only when a version runs already; a first version that waits
        # for review is the status needs_review, not an update (contract §5).
        update_pending=pending is not None
        and approved is not None
        and is_higher(pending.version, approved.version),
        made_by_assistant=_made_by_assistant(plugin, versions),
        error=plugin.error,
        source=PluginSource.model_validate(plugin.source),
        ui_count=len(manifest.get("contributes", {}).get("ui", [])),
        updated_at=plugin.updated_at,
    )


async def plugin_out(db: AsyncSession, plugin: Plugin) -> PluginOut:
    await db.refresh(plugin)  # updated_at is set by the database
    return _plugin_out(plugin, await versions_of(db, plugin))


async def list_out(db: AsyncSession) -> PluginListOut:
    return PluginListOut(
        plugins=[await plugin_out(db, p) for p in await list_plugins(db)],
        disabled_all=await gate.kill_switch_on(db),
    )


def _version_out(version: PluginVersion, actors: dict[str, Any]) -> PluginVersionOut:
    manifest = load(version.manifest)
    return PluginVersionOut(
        version=version.version,
        status=version.status,  # type: ignore[arg-type]
        hash=version.hash,
        created_at=version.created_at,
        created_by=actors.get(version.created_by),
        approved_at=version.approved_at,
        manifest=version.manifest,
        permissions=[permissions.permission_info(p) for p in manifest.permissions],
        contributions=permissions.contributions(manifest),
        files=[
            PluginFileOut(path=path, size=int(entry["size"]), sha256=str(entry["sha256"]))
            for path, entry in sorted(version.files.items())
        ],
    )


async def detail(db: AsyncSession, plugin: Plugin) -> PluginDetailOut:
    await db.refresh(plugin)  # updated_at is set by the database
    versions = await versions_of(db, plugin)
    base = _plugin_out(plugin, versions)
    approved, pending = approved_of(versions), pending_of(versions)
    shown = approved or (versions[-1] if versions else None)
    readme = None
    if shown is not None and shown.manifest.get("readme") and shown.status != "rejected":
        try:
            readme = store.read_file(
                plugin.plugin_id, shown.hash, shown.manifest["readme"], shown.files
            ).decode("utf-8")
        except AppError:
            readme = None
    actors = await provenance.describe(db, [v.created_by for v in versions])
    chats = await db.execute(
        select(Conversation.id, Conversation.title)
        .join(PluginChat, PluginChat.conversation_id == Conversation.id)
        .where(PluginChat.plugin_id == plugin.id)
        .order_by(PluginChat.created_at)
    )
    manifest = shown.manifest if shown else {}
    author = manifest.get("author") or {"name": ""}
    return PluginDetailOut(
        **base.model_dump(),
        readme=readme,
        author=PluginAuthorOut(name=author.get("name", ""), url=author.get("url")),
        license=manifest.get("license"),
        approved_version=approved.version if approved else None,
        pending_version=pending.version if pending else None,
        versions=[_version_out(v, actors) for v in reversed(versions)],
        chats=[PluginChatOut(id=cid, title=title) for cid, title in chats],
    )
