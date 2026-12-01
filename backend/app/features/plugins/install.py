"""Installing a plugin version (files, a zip, git or a bundled one), checking it, and the
review that applies it: approve, reject, enable (features/plugins/service.py)."""

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.actor import Actor
from app.core.errors import Conflict, NotFound
from app.features.audit import service as audit
from app.features.mcp.models import McpServer
from app.features.plugins import island, package, registry, store
from app.features.plugins.lookups import pending_of, version_row, versions_of
from app.features.plugins.manifest import (
    MANIFEST_FILE,
    Manifest,
    is_higher,
    load,
    semver_key,
    view_keys,
)
from app.features.plugins.models import (
    Plugin,
    PluginChat,
    PluginResource,
    PluginVersion,
)
from app.features.plugins.package import PackageError, ValidationIssue
from app.features.plugins.schemas import (
    PluginSource,
)
from app.features.plugins.uninstall import uninstall
from app.features.profiles.models import AgentProfile
from app.features.properties import service as properties
from app.features.properties.models import PropertyDefinition
from app.features.skills.models import Skill

# -- installing ------------------------------------------------------------------------------


async def _owned_ids(db: AsyncSession, plugin: Plugin | None, object_type: str) -> set[uuid.UUID]:
    if plugin is None:
        return set()
    rows = await db.scalars(
        select(PluginResource.object_id).where(
            PluginResource.plugin_id == plugin.id, PluginResource.object_type == object_type
        )
    )
    return set(rows)


async def check_install(
    db: AsyncSession, manifest: Manifest, plugin: Plugin | None, source_kind: str
) -> list[ValidationIssue]:
    """What the database says against this manifest: names that are taken, property
    types that differ, view keys that don't exist, fences another plugin draws."""
    problems: list[tuple[str, str]] = []
    c = manifest.contributes
    if c.properties or c.views:
        await properties.ensure_builtins(db)  # "tags", "status", ... exist from the start
    if manifest.id.startswith("anemo.") and source_kind != "bundled":
        problems.append(
            ("id", "Ids starting with anemo. are reserved for plugins shipped with Anemo.")
        )
    for i, prop in enumerate(c.properties):
        found = await db.scalar(
            select(PropertyDefinition).where(PropertyDefinition.key == prop.key)
        )
        if found is not None and found.type != prop.type:
            problems.append(
                (
                    f"contributes.properties[{i}].key",
                    f"Anemo has a property “{prop.key}” of type {found.type} already: use that "
                    f"type ({found.type}) or another key.",
                )
            )
    if missing := view_keys(manifest):
        known = set(
            await db.scalars(
                select(PropertyDefinition.key).where(PropertyDefinition.key.in_(missing))
            )
        )
        for key in sorted(missing - known):
            problems.append(
                (
                    "contributes.views",
                    f"A view uses the property “{key}”, which neither Anemo nor this plugin has: "
                    "declare it in contributes.properties.",
                )
            )
    own_skills = await _owned_ids(db, plugin, "skill")
    for i, skill in enumerate(c.skills):
        other = await db.scalar(select(Skill.id).where(Skill.slug == skill.id))
        if other is not None and other not in own_skills:
            problems.append(
                (
                    f"contributes.skills[{i}].id",
                    f"A skill /{skill.id} exists already: choose another id.",
                )
            )
    own_profiles = await _owned_ids(db, plugin, "profile")
    for i, profile in enumerate(c.profiles):
        other = await db.scalar(select(AgentProfile.id).where(AgentProfile.name == profile.name))
        if other is not None and other not in own_profiles:
            problems.append(
                (
                    f"contributes.profiles[{i}].name",
                    f"A profile named “{profile.name}” exists already.",
                )
            )
    own_servers = await _owned_ids(db, plugin, "mcp_server")
    for i, server in enumerate(c.mcp_servers):
        other = await db.scalar(select(McpServer.id).where(McpServer.name == server.name))
        if other is not None and other not in own_servers:
            problems.append(
                (
                    f"contributes.mcpServers[{i}].name",
                    f"An MCP server named “{server.name}” exists already.",
                )
            )
    used = await fences_in_use(db, exclude=plugin.id if plugin else None)
    for i, ui in enumerate(c.ui):
        if ui.fence and ui.fence in used:
            problems.append(
                (
                    f"contributes.ui[{i}].fence",
                    f"The plugin {used[ui.fence]} draws “{ui.fence}” blocks already: choose "
                    "another fence.",
                )
            )
    return [ValidationIssue(MANIFEST_FILE, f"{f}: {m}", f) for f, m in problems]


async def fences_in_use(db: AsyncSession, exclude: uuid.UUID | None = None) -> dict[str, str]:
    """{fence: plugin name} of the enabled plugins' approved versions."""
    used: dict[str, str] = {}
    for plugin, version in await running_plugins(db):
        if plugin.id == exclude:
            continue
        for ui in version.manifest.get("contributes", {}).get("ui", []):
            if ui.get("fence"):
                used[ui["fence"]] = plugin.name
    return used


async def running_plugins(db: AsyncSession) -> list[tuple[Plugin, PluginVersion]]:
    """Enabled plugins without an error, with their approved version."""
    rows = await db.execute(
        select(Plugin, PluginVersion)
        .join(PluginVersion, PluginVersion.id == Plugin.approved_version_id)
        .where(Plugin.enabled, Plugin.error.is_(None))
        .order_by(Plugin.name)
    )
    return [(p, v) for p, v in rows.all()]


def _validate(files: dict[str, bytes]) -> Manifest:
    report = package.validate_files(files)
    if not report.ok or report.manifest is None:
        raise PackageError(report.errors)
    return report.manifest


async def _drop_version(db: AsyncSession, plugin: Plugin, version: PluginVersion) -> None:
    """Delete a pending version row and its files (unless another version has them)."""
    others = await db.scalar(
        select(func.count())
        .select_from(PluginVersion)
        .where(
            PluginVersion.plugin_id == plugin.id,
            PluginVersion.hash == version.hash,
            PluginVersion.id != version.id,
            PluginVersion.status != "rejected",
        )
    )
    await db.delete(version)
    await db.flush()
    if not others:
        store.remove(plugin.plugin_id, version.hash)


async def _store_version(
    db: AsyncSession,
    plugin: Plugin,
    manifest: Manifest,
    files: dict[str, bytes],
    versions: list[PluginVersion],
    by: str,
) -> PluginVersion:
    digest = package.package_hash(files)
    store.write(plugin.plugin_id, digest, files)
    version = PluginVersion(
        plugin_id=plugin.id,
        version=manifest.version,
        number=max((v.number for v in versions), default=0) + 1,
        manifest=manifest.as_json(),
        files=package.file_hashes(files),
        hash=digest,
        status="pending",
        created_by=by,
    )
    db.add(version)
    await db.flush()
    return version


async def install_files(
    db: AsyncSession, files: dict[str, bytes], *, source: PluginSource, by: str
) -> PluginVersion:
    """A new plugin (needs review, disabled) or a new pending version of the same id.
    Identical files to a stored version: that version, nothing new. Raises PackageError
    (plugin_invalid, details.errors) or Conflict (plugin_version_not_higher). Doesn't
    commit (the files are on disk already; an uncommitted version leaves an unused
    folder, nothing more)."""
    manifest = _validate(files)
    plugin = await db.scalar(select(Plugin).where(Plugin.plugin_id == manifest.id))
    if issues := await check_install(db, manifest, plugin, source.kind):
        raise PackageError(issues)
    digest = package.package_hash(files)
    if plugin is None:
        plugin = Plugin(
            plugin_id=manifest.id,
            name=manifest.name,
            enabled=False,
            source=source.model_dump(),
            created_by=by,
        )
        db.add(plugin)
        await db.flush()
        return await _store_version(db, plugin, manifest, files, [], by)
    versions = await versions_of(db, plugin)
    same = next((v for v in versions if v.hash == digest and v.status != "rejected"), None)
    if same is not None:
        return same  # re-uploading identical files is a no-op
    newest = max(versions, key=lambda v: semver_key(v.version), default=None)
    if newest is not None and not is_higher(manifest.version, newest.version):
        raise Conflict(
            f"Version {manifest.version} isn't higher than {newest.version}, which is stored "
            "already: raise the version in anemo-plugin.json.",
            code="plugin_version_not_higher",
        )
    for old in [v for v in versions if v.status == "pending"]:
        await _drop_version(db, plugin, old)  # one version waits for review at a time
    plugin.source = _merged_source(plugin.source, source)
    if plugin.approved_version_id is None:
        plugin.name = manifest.name
    return await _store_version(db, plugin, manifest, files, await versions_of(db, plugin), by)


def _merged_source(old: dict[str, Any], new: PluginSource) -> dict[str, Any]:
    """The newest install's source, keeping the chats the plugin was built in."""
    chats = list(dict.fromkeys([*old.get("conversation_ids", []), *new.conversation_ids]))
    return new.model_copy(update={"conversation_ids": chats}).model_dump()


async def save_pending_files(
    db: AsyncSession, plugin: Plugin, changes: dict[str, bytes | None], *, by: str
) -> PluginVersion:
    """An assistant's change (`None` deletes a file), starting from the pending version
    or else the newest one. It replaces the pending version, and its version must be
    higher than the approved one (and every other stored one). Never touches the
    approved version, never approves or enables. Doesn't commit."""
    versions = await versions_of(db, plugin)
    pending = pending_of(versions)
    base = pending or (versions[-1] if versions else None)
    if base is None:
        raise NotFound("The plugin has no version to change", code="plugin_version_not_found")
    files = store.read_all(plugin.plugin_id, base.hash, base.files)
    for path, data in changes.items():
        if data is None:
            files.pop(path, None)
        else:
            files[path] = data
    manifest = _validate(files)
    if manifest.id != plugin.plugin_id:
        raise PackageError(
            [ValidationIssue(MANIFEST_FILE, "id: A plugin's id never changes.", "id")]
        )
    if issues := await check_install(db, manifest, plugin, plugin.source.get("kind", "assistant")):
        raise PackageError(issues)
    digest = package.package_hash(files)
    if pending is not None and pending.hash == digest:
        return pending
    others = [v for v in versions if v is not pending]
    newest = max(others, key=lambda v: semver_key(v.version), default=None)
    if newest is not None and not is_higher(manifest.version, newest.version):
        raise Conflict(
            f"Version {manifest.version} isn't higher than {newest.version}: raise the "
            "version in anemo-plugin.json.",
            code="plugin_version_not_higher",
        )
    if pending is not None:
        await _drop_version(db, plugin, pending)
    if plugin.approved_version_id is None:
        plugin.name = manifest.name
    return await _store_version(db, plugin, manifest, files, await versions_of(db, plugin), by)


async def link_chat(db: AsyncSession, plugin: Plugin, conversation_id: uuid.UUID) -> None:
    """Remember a chat that builds this plugin (shown on its page). Doesn't commit."""
    exists = await db.scalar(
        select(PluginChat.id).where(
            PluginChat.plugin_id == plugin.id, PluginChat.conversation_id == conversation_id
        )
    )
    if exists is None:
        db.add(PluginChat(plugin_id=plugin.id, conversation_id=conversation_id))
    chats = list(plugin.source.get("conversation_ids", []))
    if str(conversation_id) not in chats:
        plugin.source = {**plugin.source, "conversation_ids": [*chats, str(conversation_id)]}
    await db.flush()


async def install_zip(db: AsyncSession, data: bytes, filename: str, *, ip: str) -> PluginVersion:
    files = package.read_zip(data)
    version = await install_files(
        db, files, source=PluginSource(kind="zip", label=filename[:300] or "upload.zip"), by="user"
    )
    await _installed(db, version, ip)
    await _apply_if_granted(db, version, ip)
    return version


async def install_git(
    db: AsyncSession, url: str, ref: str | None, *, fetcher: package.GitFetcher, ip: str
) -> PluginVersion:
    fetched = await fetcher.fetch(package.check_git_url(url), ref)
    source = PluginSource(kind="git", label=url[:300], url=url, ref=ref, commit=fetched.commit)
    version = await install_files(db, fetched.files, source=source, by="user")
    await _installed(db, version, ip)
    await _apply_if_granted(db, version, ip)
    return version


async def install_bundled(db: AsyncSession, plugin_id: str, *, ip: str) -> PluginVersion:
    from app.features.plugins import bundled

    files = bundled.files_of(plugin_id)
    source = PluginSource(kind="bundled", label="Shipped with Anemo")
    version = await install_files(db, files, source=source, by="user")
    await _installed(db, version, ip)
    await _apply_if_granted(db, version, ip)
    return version


async def applies_without_review(db: AsyncSession, plugin: Plugin, version: PluginVersion) -> bool:
    """Whether an update the user installed (zip, Git, bundled) applies at once.

    Permissions are granted to the plugin, not to a version (plugin.granted_permissions):
    an update runs without a new review when the plugin has an approved version, the
    update asks for no permission the plugin wasn't granted, it adds or changes no
    MCP server (a server, a `stdio` one above all, runs code that isn't in the package),
    and it adds no overlay (a layer over Anemo's whole window is reviewed on its own).
    Anything else waits for the user. Changes an assistant saves never come through here:
    they always wait (save_pending_files)."""
    if version.status != "pending" or plugin.approved_version_id is None:
        return False
    approved = await db.get(PluginVersion, plugin.approved_version_id)
    if approved is None:
        return False
    if not set(version.manifest.get("permissions", [])) <= set(plugin.granted_permissions or []):
        return False
    if _has_overlay(version.manifest) and not _has_overlay(approved.manifest):
        return False
    # OAuth connections (their providers and scopes), triggers (what starts its code,
    # webhooks above all) and agent tools are always reviewed (spec 27).
    for key in ("oauth", "triggers", "tools"):
        if version.manifest.get("contributes", {}).get(key, []) != approved.manifest.get(
            "contributes", {}
        ).get(key, []):
            return False
    return bool(_mcp_servers(version.manifest) == _mcp_servers(approved.manifest))


def _mcp_servers(manifest: dict[str, Any]) -> Any:
    return manifest.get("contributes", {}).get("mcpServers", [])


def _has_overlay(manifest: dict[str, Any]) -> bool:
    return any(u.get("slot") == "overlay" for u in manifest.get("contributes", {}).get("ui", []))


async def _apply_if_granted(db: AsyncSession, version: PluginVersion, ip: str) -> None:
    """Approve an update the user installed when it needs nothing new (see
    applies_without_review). The plugin keeps its switch as it was. Commits."""
    plugin = await db.get(Plugin, version.plugin_id)
    assert plugin is not None
    if await applies_without_review(db, plugin, version):
        await approve(
            db, plugin, version.version, version.hash, enable=False, ip=ip, automatic=True
        )


async def _installed(db: AsyncSession, version: PluginVersion, ip: str) -> None:
    plugin = await db.get(Plugin, version.plugin_id)
    assert plugin is not None
    audit.record(
        db,
        "plugin.install",
        target_type="plugin",
        target_id=plugin.plugin_id,
        ip=ip,
        details={"plugin": plugin.plugin_id, "version": version.version, "hash": version.hash},
    )
    await db.commit()


# -- review ----------------------------------------------------------------------------------


async def stop_plugin(db: AsyncSession, plugin: Plugin, message: str) -> None:
    plugin.error = message[:1000]
    await db.commit()


async def approve(
    db: AsyncSession,
    plugin: Plugin,
    version: str,
    digest: str,
    *,
    enable: bool,
    ip: str,
    automatic: bool = False,
) -> None:
    """The user approves the version they reviewed (`digest`: its package hash, 409
    plugin_changed if it isn't). Its contributions are created or updated, then it is
    the one that runs (the previous one superseded), and its permissions are what the
    plugin is granted from now on. `automatic`: an update that asked for nothing new
    (applies_without_review), recorded as such. Commits."""
    row = await version_row(db, plugin, version)
    if row.hash != digest:
        raise Conflict(
            "The plugin changed since you looked at it: review it again.", code="plugin_changed"
        )
    if row.status == "rejected":
        raise Conflict(
            "This version was rejected: install it again.", code="plugin_version_rejected"
        )
    if row.status != "approved":
        files = store.read_all(plugin.plugin_id, row.hash, row.files)
        if package.package_hash(files) != row.hash:
            raise store.FilesChanged("The plugin's files don't match their hash")
        manifest = load(row.manifest)
        if issues := await check_install(db, manifest, plugin, plugin.source.get("kind", "zip")):
            raise PackageError(issues)
        by = Actor.plugin(plugin.plugin_id, row.version).ref
        try:
            await registry.sync(db, plugin, manifest, files, by=by)
        except registry.RegisterError as exc:
            await stop_plugin(db, plugin, exc.message)
            raise
        for other in await versions_of(db, plugin):
            if other.status == "approved" and other.id != row.id:
                other.status = "superseded"
        row.status, row.approved_at = "approved", datetime.now(UTC)
        plugin.approved_version_id, plugin.name, plugin.error = row.id, manifest.name, None
        plugin.granted_permissions = list(manifest.permissions)
    audit.record(
        db,
        "plugin.approve",
        target_type="plugin",
        target_id=plugin.plugin_id,
        ip=ip,
        details={
            "plugin": plugin.plugin_id,
            "version": row.version,
            "hash": row.hash,
            "automatic": automatic,
        },
    )
    await db.flush()
    if enable and not plugin.enabled:
        await set_enabled(db, plugin, True, ip=ip)
    await db.commit()


async def reject(db: AsyncSession, plugin: Plugin, version: str, *, ip: str) -> bool:
    """Discard a pending version (kept in the history, its files deleted). A plugin
    that never had an approved version and has nothing left to review is uninstalled.
    Returns whether the plugin still exists. Commits."""
    row = await version_row(db, plugin, version)
    if row.status != "pending":
        raise Conflict(
            "Only a version waiting for review can be rejected.", code="plugin_not_pending"
        )
    row.status = "rejected"
    audit.record(
        db,
        "plugin.reject",
        target_type="plugin",
        target_id=plugin.plugin_id,
        ip=ip,
        details={"plugin": plugin.plugin_id, "version": row.version},
    )
    await db.flush()
    others = await db.scalar(
        select(func.count())
        .select_from(PluginVersion)
        .where(
            PluginVersion.plugin_id == plugin.id,
            PluginVersion.hash == row.hash,
            PluginVersion.status != "rejected",
        )
    )
    if not others:
        store.remove(plugin.plugin_id, row.hash)
    if plugin.approved_version_id is None and pending_of(await versions_of(db, plugin)) is None:
        await db.commit()
        await uninstall(db, plugin, keep=True, ip=ip)
        return False
    await db.commit()
    return True


async def set_enabled(db: AsyncSession, plugin: Plugin, enabled: bool, *, ip: str) -> None:
    """The plugin's switch. Only an approved plugin can be on; its scripts, automations
    and MCP servers are switched with it. Commits."""
    if enabled == plugin.enabled:
        return
    if enabled:
        if plugin.approved_version_id is None:
            raise Conflict("Approve the plugin before switching it on.", code="plugin_not_approved")
        version = await db.get(PluginVersion, plugin.approved_version_id)
        used = await fences_in_use(db, exclude=plugin.id)
        for ui in (version.manifest if version else {}).get("contributes", {}).get("ui", []):
            if ui.get("fence") in used:
                raise Conflict(
                    f"The plugin {used[ui['fence']]} draws “{ui['fence']}” blocks already: "
                    "switch it off first.",
                    code="plugin_fence_taken",
                )
    plugin.enabled = enabled
    await registry.switch(db, plugin, enabled)
    if not enabled:
        await island.clear(plugin.plugin_id)
    audit.record(
        db,
        "plugin.enable" if enabled else "plugin.disable",
        target_type="plugin",
        target_id=plugin.plugin_id,
        ip=ip,
        details={"plugin": plugin.plugin_id},
    )
    await db.commit()
