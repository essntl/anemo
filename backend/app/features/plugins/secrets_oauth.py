"""A plugin's secrets, OAuth connections and webhooks (spec 27 §3-§5;
features/plugins/service.py)."""

import logging

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError, Conflict, NotFound
from app.features.audit import service as audit
from app.features.plugins import gate, hooks, oauth
from app.features.plugins import secrets as plugin_secrets
from app.features.plugins.calls import CallError
from app.features.plugins.lookups import versions_of
from app.features.plugins.manifest import (
    Manifest,
    load,
)
from app.features.plugins.models import (
    Plugin,
    PluginVersion,
)
from app.features.plugins.schemas import (
    PluginSecretsOut,
    PluginWebhookOut,
)

log = logging.getLogger(__name__)


# -- secrets and OAuth (spec 27 §3, §5) ----------------------------------------------------------


async def _manifest_of(db: AsyncSession, plugin: Plugin, *, approved_only: bool) -> Manifest:
    """The approved version's manifest; before the first approval (approved_only=False) the
    newest version's, so its secrets can be set while it waits for review."""
    if plugin.approved_version_id is not None:
        version = await db.get(PluginVersion, plugin.approved_version_id)
        if version is not None:
            return load(version.manifest)
    if approved_only:
        raise Conflict("Approve the plugin first.", code="plugin_not_approved")
    versions = await versions_of(db, plugin)
    live = [v for v in versions if v.status != "rejected"]
    if not live:
        raise NotFound("The plugin has no version", code="plugin_version_not_found")
    return load(live[-1].manifest)


async def secrets_out(db: AsyncSession, plugin: Plugin) -> PluginSecretsOut:
    manifest = await _manifest_of(db, plugin, approved_only=False)
    return PluginSecretsOut(
        secrets=await plugin_secrets.listing(db, plugin, manifest),
        oauth=await oauth.listing(db, plugin, manifest),
    )


async def set_secret(db: AsyncSession, plugin: Plugin, name: str, value: str, *, ip: str) -> None:
    """Set one of the plugin's declared secrets. The security log gets its name, never the
    value. Commits."""
    manifest = await _manifest_of(db, plugin, approved_only=False)
    await plugin_secrets.set_value(db, plugin, manifest, name, value)
    audit.record(
        db,
        "plugin.secret_set",
        target_type="plugin",
        target_id=plugin.plugin_id,
        ip=ip,
        details={"plugin": plugin.plugin_id, "secret": name},
    )
    await db.commit()


async def clear_secret(db: AsyncSession, plugin: Plugin, name: str, *, ip: str) -> None:
    manifest = await _manifest_of(db, plugin, approved_only=False)
    await plugin_secrets.clear_value(db, plugin, manifest, name)
    audit.record(
        db,
        "plugin.secret_clear",
        target_type="plugin",
        target_id=plugin.plugin_id,
        ip=ip,
        details={"plugin": plugin.plugin_id, "secret": name},
    )
    await db.commit()


async def oauth_start(db: AsyncSession, plugin: Plugin, oauth_id: str) -> str:
    """The provider's sign-in address. Only for an approved plugin that is on."""
    if await gate.kill_switch_on(db):
        raise CallError("unavailable", gate.KILL_SWITCH_ON)
    manifest = await _manifest_of(db, plugin, approved_only=True)
    if not plugin.enabled or plugin.error:
        raise Conflict(f"Switch {plugin.name} on first.", code="plugin_disabled")
    return await oauth.start(db, plugin, manifest, oauth_id)


async def oauth_finish(
    db: AsyncSession,
    plugin: Plugin,
    oauth_id: str,
    code: str | None,
    state: str | None,
    error: str | None,
    *,
    ip: str,
) -> str:
    """The provider's callback: "connected" or "failed" (for the page to say)."""
    if error or not code or not state:
        return "failed"
    try:
        manifest = await _manifest_of(db, plugin, approved_only=True)
        await oauth.finish(db, plugin, manifest, oauth_id, code, state, ip=ip)
    except AppError as exc:
        log.info(
            "plugin oauth not connected",
            extra={"ctx": {"plugin": plugin.plugin_id, "code": exc.code}},
        )
        return "failed"
    return "connected"


async def oauth_disconnect(db: AsyncSession, plugin: Plugin, oauth_id: str, *, ip: str) -> None:
    manifest = await _manifest_of(db, plugin, approved_only=False)
    await oauth.disconnect(db, plugin, manifest, oauth_id, ip=ip)


# -- webhooks (spec 27 §4) -----------------------------------------------------------------------


async def webhooks(db: AsyncSession, plugin: Plugin) -> list[PluginWebhookOut]:
    return await hooks.listing(db, plugin)


async def rotate_webhook_secret(db: AsyncSession, plugin: Plugin, hook_id: str, *, ip: str) -> str:
    """A new signing secret for one of the plugin's webhooks, for the user to copy into the
    sender. The security log records which webhook, never the secret. Commits."""
    secret = await hooks.rotate(db, plugin, hook_id)
    audit.record(
        db,
        "plugin.webhook_secret",
        target_type="plugin",
        target_id=plugin.plugin_id,
        ip=ip,
        details={"plugin": plugin.plugin_id, "webhook": hook_id},
    )
    await db.commit()
    return secret
