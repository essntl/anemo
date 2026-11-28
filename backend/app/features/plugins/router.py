"""Plugins over HTTP (docs/specs/CONTRACTS-plugins.md §7): Settings > Plugins, the
review, and the host of plugin frames in Anemo's page. Login required; installing and
approving also need the password entered in the last 15 minutes (RecentAuth), because a
plugin can get network access and unattended code.

The frame document itself is public: frame_router.py. "Continue building with the
assistant" (POST /{plugin}/chat) is chat_router.py.
"""

import uuid
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, Query, Request, UploadFile
from fastapi.responses import RedirectResponse, Response

from app.api.deps import Db, RecentAuth, client_ip
from app.core.errors import AppError
from app.features.plugins import bundled, calls, package, service
from app.features.plugins.models import Plugin
from app.features.plugins.schemas import (
    BundledInstallIn,
    BundledListOut,
    GitInstallIn,
    PluginApproveIn,
    PluginCallIn,
    PluginCallOut,
    PluginContributionsOut,
    PluginDataOut,
    PluginDetailOut,
    PluginDiffOut,
    PluginFrameBundleOut,
    PluginIslandOut,
    PluginListOut,
    PluginOAuthStartOut,
    PluginOut,
    PluginPatchIn,
    PluginSecretIn,
    PluginSecretsOut,
    PluginWebhookSecretOut,
    PluginWebhooksOut,
)

router = APIRouter(prefix="/plugins", tags=["plugins"])

MAX_ZIP = 10 * 1024 * 1024  # compressed; what it unpacks to is capped by package.read_zip


def git_fetcher() -> package.GitFetcher:
    """The fetcher Git installs use (tests replace it)."""
    return package.CliGitFetcher()


# Fixed paths first: "/contributions" and "/bundled" are not plugin ids.


@router.get("", response_model=PluginListOut)
async def list_plugins(db: Db) -> PluginListOut:
    return await service.list_out(db)


@router.get("/contributions", response_model=PluginContributionsOut)
async def contributions(db: Db) -> PluginContributionsOut:
    """What the slots render: enabled plugins' approved versions only."""
    return await service.contributions(db)


@router.get("/island", response_model=PluginIslandOut)
async def island_activities(db: Db) -> PluginIslandOut:
    """The plugins' states in the Dynamic Island now (spec 27 §2)."""
    return await service.island_activities(db)


@router.get("/bundled", response_model=BundledListOut)
async def list_bundled(db: Db) -> BundledListOut:
    return await bundled.list_out(db)


@router.post("/install/zip", response_model=PluginDetailOut, status_code=201)
async def install_zip(file: UploadFile, request: Request, db: Db, _: RecentAuth) -> PluginDetailOut:
    data = await file.read(MAX_ZIP + 1)
    if len(data) > MAX_ZIP:
        raise AppError("A plugin's zip can be at most 10 MB", code="file_too_large")
    version = await service.install_zip(
        db, data, file.filename or "plugin.zip", ip=client_ip(request)
    )
    return await _detail_of(db, version.plugin_id)


@router.post("/install/git", response_model=PluginDetailOut, status_code=201)
async def install_git(
    body: GitInstallIn, request: Request, db: Db, _: RecentAuth
) -> PluginDetailOut:
    version = await service.install_git(
        db, body.url, body.ref, fetcher=git_fetcher(), ip=client_ip(request)
    )
    return await _detail_of(db, version.plugin_id)


@router.post("/install/bundled", response_model=PluginDetailOut, status_code=201)
async def install_bundled(
    body: BundledInstallIn, request: Request, db: Db, _: RecentAuth
) -> PluginDetailOut:
    version = await service.install_bundled(db, body.id, ip=client_ip(request))
    return await _detail_of(db, version.plugin_id)


async def _detail_of(db: Db, plugin_row_id: uuid.UUID) -> PluginDetailOut:
    plugin = await db.get(Plugin, plugin_row_id)
    assert plugin is not None
    return await service.detail(db, plugin)


@router.get("/{plugin}", response_model=PluginDetailOut)
async def get_plugin(plugin: str, db: Db) -> PluginDetailOut:
    return await service.detail(db, await service.get_plugin(db, plugin))


@router.patch("/{plugin}", response_model=PluginOut)
async def switch_plugin(plugin: str, body: PluginPatchIn, request: Request, db: Db) -> PluginOut:
    row = await service.get_plugin(db, plugin)
    await service.set_enabled(db, row, body.enabled, ip=client_ip(request))
    return await service.plugin_out(db, row)


@router.post("/{plugin}/versions/{version}/approve", response_model=PluginDetailOut)
async def approve_version(
    plugin: str, version: str, body: PluginApproveIn, request: Request, db: Db, _: RecentAuth
) -> PluginDetailOut:
    row = await service.get_plugin(db, plugin)
    await service.approve(db, row, version, body.hash, enable=body.enable, ip=client_ip(request))
    return await service.detail(db, row)


@router.delete("/{plugin}/versions/{version}", status_code=204)
async def reject_version(plugin: str, version: str, request: Request, db: Db) -> None:
    row = await service.get_plugin(db, plugin)
    await service.reject(db, row, version, ip=client_ip(request))


@router.get("/{plugin}/versions/{version}/diff", response_model=PluginDiffOut)
async def version_diff(
    plugin: str,
    version: str,
    db: Db,
    against: Annotated[
        str | None, Query(max_length=40, description="Default: the approved one")
    ] = None,
) -> PluginDiffOut:
    return await service.diff(db, await service.get_plugin(db, plugin), version, against)


@router.get(
    "/{plugin}/versions/{version}/files/{path:path}",
    response_class=Response,
    responses={
        200: {
            "content": {
                "text/plain": {},
                "image/png": {},
                "image/webp": {},
                "image/gif": {},
                "image/jpeg": {},
            }
        }
    },
)
async def version_file(plugin: str, version: str, path: str, db: Db) -> Response:
    """One file of a version, for the host and the code view. Never rendered: text is
    text/plain, and nothing in it may run (CSP default-src 'none')."""
    data, media, digest = await service.file_content(
        db, await service.get_plugin(db, plugin), version, path
    )
    return Response(
        data,
        media_type=media,
        headers={
            "Content-Security-Policy": "default-src 'none'",
            "X-Content-Type-Options": "nosniff",
            "X-Plugin-File-Sha256": digest,
            "Cache-Control": "private, no-cache",
        },
    )


@router.get("/{plugin}/versions/{version}/ui/{ui}", response_model=PluginFrameBundleOut)
async def frame_bundle(plugin: str, version: str, ui: str, db: Db) -> PluginFrameBundleOut:
    return await service.frame_bundle(db, await service.get_plugin(db, plugin), version, ui)


@router.get("/{plugin}/data", response_model=PluginDataOut)
async def plugin_data(plugin: str, db: Db) -> PluginDataOut:
    return await service.data_summary(db, await service.get_plugin(db, plugin))


@router.delete("/{plugin}", status_code=204)
async def uninstall(
    plugin: str, request: Request, db: Db, data: Literal["keep", "remove"] = "keep"
) -> None:
    row = await service.get_plugin(db, plugin)
    await service.uninstall(db, row, keep=data == "keep", ip=client_ip(request))


@router.post("/{plugin}/call", response_model=PluginCallOut)
async def plugin_call(plugin: str, body: PluginCallIn, db: Db) -> PluginCallOut:
    """A call from one of the plugin's frames, checked again here (§6.4). An error has
    the contract's code; `confirm_required` carries {token, summary, risk}."""
    row = await service.get_plugin(db, plugin)
    result = await calls.call(
        db,
        row,
        ui=body.ui,
        method=body.method,
        params=body.params,
        confirm_token=body.confirm_token,
        preview_version=body.preview_version,
    )
    return PluginCallOut(result=result)


# -- secrets and OAuth (spec 27 §3, §5) --------------------------------------------------------


@router.get("/{plugin}/secrets", response_model=PluginSecretsOut)
async def list_secrets(plugin: str, db: Db) -> PluginSecretsOut:
    """The plugin's declared secrets (set or not, never their values) and OAuth connections."""
    return await service.secrets_out(db, await service.get_plugin(db, plugin))


@router.put("/{plugin}/secrets/{name}", response_model=PluginSecretsOut)
async def set_secret(
    plugin: str, name: str, body: PluginSecretIn, request: Request, db: Db, _: RecentAuth
) -> PluginSecretsOut:
    """Set one of the plugin's secrets (write-only: it is never shown again)."""
    row = await service.get_plugin(db, plugin)
    await service.set_secret(db, row, name[:60], body.value, ip=client_ip(request))
    return await service.secrets_out(db, row)


@router.delete("/{plugin}/secrets/{name}", response_model=PluginSecretsOut)
async def clear_secret(plugin: str, name: str, request: Request, db: Db) -> PluginSecretsOut:
    row = await service.get_plugin(db, plugin)
    await service.clear_secret(db, row, name[:60], ip=client_ip(request))
    return await service.secrets_out(db, row)


@router.post("/{plugin}/oauth/{oauth_id}/connect", response_model=PluginOAuthStartOut)
async def oauth_connect(plugin: str, oauth_id: str, db: Db, _: RecentAuth) -> PluginOAuthStartOut:
    """The provider's sign-in address to open (a one-time state, 10 minutes)."""
    row = await service.get_plugin(db, plugin)
    return PluginOAuthStartOut(url=await service.oauth_start(db, row, oauth_id[:40]))


@router.get("/{plugin}/oauth/{oauth_id}/callback", response_class=RedirectResponse)
async def oauth_callback(
    plugin: str,
    oauth_id: str,
    request: Request,
    db: Db,
    code: str | None = Query(None, max_length=4000),
    state: str | None = Query(None, max_length=200),
    error: str | None = Query(None, max_length=200),
) -> RedirectResponse:
    """Where the provider sends the browser back. Always goes on to the plugin's page in
    Settings, which says whether it worked (`?oauth=connected|failed`)."""
    row = await service.get_plugin(db, plugin)
    outcome = await service.oauth_finish(
        db, row, oauth_id[:40], code, state, error, ip=client_ip(request)
    )
    page = f"/settings/plugins/{quote(row.plugin_id)}?tab=settings&oauth={outcome}"
    return RedirectResponse(page, status_code=303)


@router.delete("/{plugin}/oauth/{oauth_id}", status_code=204)
async def oauth_disconnect(plugin: str, oauth_id: str, request: Request, db: Db) -> None:
    """Revoke (where the provider can) and forget the connection's tokens."""
    row = await service.get_plugin(db, plugin)
    await service.oauth_disconnect(db, row, oauth_id[:40], ip=client_ip(request))


# -- webhooks (spec 27 §4) ---------------------------------------------------------------------


@router.get("/{plugin}/webhooks", response_model=PluginWebhooksOut)
async def list_webhooks(plugin: str, db: Db) -> PluginWebhooksOut:
    """The addresses of the plugin's webhooks (for its Settings tab)."""
    return PluginWebhooksOut(
        webhooks=await service.webhooks(db, await service.get_plugin(db, plugin))
    )


@router.post("/{plugin}/webhooks/{hook}/secret", response_model=PluginWebhookSecretOut)
async def new_webhook_secret(
    plugin: str, hook: str, request: Request, db: Db, _: RecentAuth
) -> PluginWebhookSecretOut:
    """A new signing secret for the webhook, shown this once (the old one stops working)."""
    row = await service.get_plugin(db, plugin)
    secret = await service.rotate_webhook_secret(db, row, hook[:40], ip=client_ip(request))
    return PluginWebhookSecretOut(secret=secret)
