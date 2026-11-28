"""A plugin's OAuth connections (docs/specs/27-plugin-platform-gaps.md §5).

The manifest declares them (`contributes.oauth`: a provider preset or the URLs, the scopes,
the names of the secrets that hold the client id and secret, PKCE). The flow:

1. "Connect" in the plugin's settings (Anemo's page, with the password) asks `start()`
   for the provider's address: a one-time `state` (Valkey, 10 minutes, bound to the plugin
   and the connection) and, with PKCE, a code verifier kept next to it.
2. The provider sends the browser back to
   `<PUBLIC_URL>/api/plugins/<plugin>/oauth/<id>/callback`. `finish()` takes the state
   (once), exchanges the code for tokens and stores them encrypted.
3. `access_token()` hands the server the access token for `{{oauth:<id>}}`, refreshing it
   first when it expires within a minute (one refresh at a time per connection).
4. "Disconnect" revokes the token where the provider can, and deletes it.

The tokens never reach a frame, a log, a model or the activity log; the security log
records connect, refresh failures and disconnect by the connection's id only.
"""

import base64
import hashlib
import json
import logging
import secrets as token_source
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlencode

import httpx
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.errors import AppError, Conflict, NotFound
from app.core.redis import get_redis
from app.features.audit import service as audit
from app.features.plugins import secrets
from app.features.plugins.manifest import Manifest, OAuthItem
from app.features.plugins.models import Plugin, PluginOAuthToken
from app.features.plugins.schemas import PluginOAuthOut
from app.features.secrets import service as encrypted
from app.features.settings import service as settings_service
from app.web import safe_http
from app.web.settings import WebSettings

log = logging.getLogger(__name__)

STATE_TTL_S = 10 * 60
REFRESH_EARLY_S = 60
TIMEOUT_S = 20.0
MAX_TOKEN_RESPONSE = 64 * 1024
TOKEN_KIND = "plugin-oauth"  # noqa: S105 - the kind of the secrets rows, not a secret


class OAuthError(AppError):
    status_code = 422
    code = "plugin_oauth_failed"


def connection(manifest: Manifest, oauth_id: str) -> OAuthItem:
    item = next((o for o in manifest.contributes.oauth if o.id == oauth_id), None)
    if item is None:
        raise NotFound(
            f"The plugin has no OAuth connection {oauth_id[:40]}", code="plugin_oauth_not_found"
        )
    return item


def redirect_uri(plugin_id: str, oauth_id: str) -> str:
    """The address to register with the provider (it must reach this Anemo: PUBLIC_URL)."""
    base = get_settings().public_url.rstrip("/")
    return f"{base}/api/plugins/{plugin_id}/oauth/{oauth_id}/callback"


def _challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode()).digest()
    return base64.urlsafe_b64encode(digest).decode().rstrip("=")


async def _client_credentials(
    db: AsyncSession, plugin: Plugin, item: OAuthItem
) -> tuple[str, str | None]:
    names = [
        item.client_id_secret,
        *([item.client_secret_secret] if item.client_secret_secret else []),
    ]
    found = await secrets.values(db, plugin, names)
    client_id = found.get(item.client_id_secret)
    if not client_id:
        raise Conflict(
            f"Set the secret {item.client_id_secret} (the client id) first.",
            code="plugin_oauth_client_missing",
        )
    client_secret = found.get(item.client_secret_secret) if item.client_secret_secret else None
    if item.client_secret_secret and not client_secret:
        raise Conflict(
            f"Set the secret {item.client_secret_secret} (the client secret) first.",
            code="plugin_oauth_client_missing",
        )
    return client_id, client_secret


async def start(db: AsyncSession, plugin: Plugin, manifest: Manifest, oauth_id: str) -> str:
    """The provider's address to send the user to, with a fresh one-time state."""
    item = connection(manifest, oauth_id)
    client_id, _ = await _client_credentials(db, plugin, item)
    authorize, _, _ = item.urls()
    state = token_source.token_urlsafe(32)
    verifier = token_source.token_urlsafe(48) if item.pkce else None
    record = {"plugin": plugin.plugin_id, "oauth": item.id, "verifier": verifier}
    try:
        await get_redis().set(f"plugin-oauth-state:{state}", json.dumps(record), ex=STATE_TTL_S)
    except (RedisError, OSError) as exc:
        raise OAuthError("Anemo can't start the connection right now.") from exc
    params: dict[str, str] = {
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": redirect_uri(plugin.plugin_id, item.id),
        "state": state,
    }
    if item.scopes:
        params["scope"] = " ".join(item.scopes)
    if verifier:
        params["code_challenge"] = _challenge(verifier)
        params["code_challenge_method"] = "S256"
    joiner = "&" if "?" in authorize else "?"
    return authorize + joiner + urlencode(params)


async def token_request(db: AsyncSession, url: str, data: dict[str, str]) -> dict[str, Any]:
    """POST a form to a provider's token (or revoke) endpoint through the guarded client
    (no redirects: the client secret is in the body) and read its JSON answer."""
    web = await settings_service.get_section(db, WebSettings, "web")
    allow = safe_http.parse_allowlist(web.allowed_private_hosts)
    try:
        async with safe_http.client(allow, timeout=TIMEOUT_S) as http:
            http.follow_redirects = False
            response = await http.post(url, data=data, headers={"Accept": "application/json"})
            body, _ = await safe_http.read_limited(response, MAX_TOKEN_RESPONSE)
    except (httpx.HTTPError, safe_http.BlockedAddress) as exc:
        raise OAuthError(f"The provider couldn't be reached ({type(exc).__name__}).") from exc
    try:
        parsed = json.loads(body.decode("utf-8", errors="replace")) if body.strip() else {}
    except ValueError:
        parsed = {}
    if response.status_code >= 400 or not isinstance(parsed, dict):
        error = parsed.get("error") if isinstance(parsed, dict) else None
        # The provider's error code only: its description may echo what was sent.
        raise OAuthError(
            f"The provider refused it ({response.status_code}"
            + (f", {str(error)[:60]}" if error else "")
            + ")."
        )
    return parsed


async def _save_tokens(
    db: AsyncSession, plugin: Plugin, item: OAuthItem, answer: dict[str, Any]
) -> PluginOAuthToken:
    access = answer.get("access_token")
    if not isinstance(access, str) or not access or len(access) > secrets.MAX_VALUE:
        raise OAuthError("The provider sent no access token.")
    refresh = answer.get("refresh_token")
    expires_in = answer.get("expires_in")
    expires_at = None
    if isinstance(expires_in, (int, float)) and expires_in > 0:
        expires_at = datetime.now(UTC) + timedelta(seconds=int(expires_in))
    scope = answer.get("scope")
    granted = scope.split() if isinstance(scope, str) else list(item.scopes)
    row = await db.scalar(
        select(PluginOAuthToken).where(
            PluginOAuthToken.plugin_id == plugin.id, PluginOAuthToken.oauth_id == item.id
        )
    )
    if row is None:
        access_secret = await encrypted.create(db, TOKEN_KIND, access)
        row = PluginOAuthToken(
            plugin_id=plugin.id, oauth_id=item.id, access_secret_id=access_secret.id
        )
        db.add(row)
    else:
        await encrypted.replace(db, row.access_secret_id, access)
    if isinstance(refresh, str) and refresh:
        if row.refresh_secret_id:
            await encrypted.replace(db, row.refresh_secret_id, refresh)
        else:
            row.refresh_secret_id = (await encrypted.create(db, TOKEN_KIND, refresh)).id
    row.expires_at = expires_at
    row.scopes = [s[:200] for s in granted][:30]
    await db.flush()
    return row


async def finish(
    db: AsyncSession,
    plugin: Plugin,
    manifest: Manifest,
    oauth_id: str,
    code: str,
    state: str,
    *,
    ip: str,
) -> None:
    """The provider's callback: the state must be the one start() made for exactly this
    plugin and connection (and is used up), then the code becomes tokens. Commits."""
    item = connection(manifest, oauth_id)
    try:
        raw = await get_redis().getdel(f"plugin-oauth-state:{state[:200]}")
    except (RedisError, OSError):
        raw = None
    record = json.loads(raw) if raw else None
    if not record or record.get("plugin") != plugin.plugin_id or record.get("oauth") != item.id:
        raise OAuthError("This sign-in link has expired or isn't for this plugin: connect again.")
    client_id, client_secret = await _client_credentials(db, plugin, item)
    _, token_url, _ = item.urls()
    data = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": redirect_uri(plugin.plugin_id, item.id),
        "client_id": client_id,
    }
    if client_secret:
        data["client_secret"] = client_secret
    if record.get("verifier"):
        data["code_verifier"] = record["verifier"]
    answer = await token_request(db, token_url, data)
    await _save_tokens(db, plugin, item, answer)
    audit.record(
        db,
        "plugin.oauth_connect",
        target_type="plugin",
        target_id=plugin.plugin_id,
        ip=ip,
        details={"plugin": plugin.plugin_id, "oauth": item.id},
    )
    await db.commit()


async def _token_row(db: AsyncSession, plugin: Plugin, oauth_id: str) -> PluginOAuthToken | None:
    return await db.scalar(
        select(PluginOAuthToken).where(
            PluginOAuthToken.plugin_id == plugin.id, PluginOAuthToken.oauth_id == oauth_id
        )
    )


async def access_token(
    db: AsyncSession, plugin: Plugin, manifest: Manifest, item: OAuthItem
) -> str:
    """The connection's access token for a request (server only), refreshed first when it
    expires within a minute. Raises PlaceholderError when it isn't connected (or the
    refresh failed: the user connects again)."""
    row = await _token_row(db, plugin, item.id)
    if row is None:
        raise secrets.PlaceholderError(
            f"The OAuth connection {item.id} isn't connected: connect it in the plugin's settings."
        )
    soon = datetime.now(UTC) + timedelta(seconds=REFRESH_EARLY_S)
    if row.expires_at is not None and row.expires_at <= soon and row.refresh_secret_id:
        await _refresh(db, plugin, item, row)
        await db.refresh(row)
    elif row.expires_at is not None and row.expires_at <= datetime.now(UTC):
        raise secrets.PlaceholderError(
            f"The OAuth connection {item.id} has expired: connect it again."
        )
    return await encrypted.reveal(db, row.access_secret_id)


async def _refresh(
    db: AsyncSession, plugin: Plugin, item: OAuthItem, row: PluginOAuthToken
) -> None:
    """Swap the refresh token for new tokens (one refresh per connection at a time; a
    second caller waits for the first, then reads what it stored). Commits."""
    lock = get_redis().lock(f"plugin-oauth-refresh:{plugin.plugin_id}:{item.id}", timeout=30)
    async with lock:
        await db.refresh(row)
        if row.expires_at is not None and row.expires_at > datetime.now(UTC) + timedelta(
            seconds=REFRESH_EARLY_S
        ):
            return  # another caller refreshed it meanwhile
        assert row.refresh_secret_id is not None
        refresh = await encrypted.reveal(db, row.refresh_secret_id)
        client_id, client_secret = await _client_credentials(db, plugin, item)
        data = {"grant_type": "refresh_token", "refresh_token": refresh, "client_id": client_id}
        if client_secret:
            data["client_secret"] = client_secret
        _, token_url, _ = item.urls()
        try:
            answer = await token_request(db, token_url, data)
        except OAuthError:
            audit.record(
                db,
                "plugin.oauth_refresh_failed",
                target_type="plugin",
                target_id=plugin.plugin_id,
                details={"plugin": plugin.plugin_id, "oauth": item.id},
            )
            await db.commit()
            raise secrets.PlaceholderError(
                f"The OAuth connection {item.id} couldn't be renewed: connect it again."
            ) from None
        await _save_tokens(db, plugin, item, answer)
        await db.commit()


async def disconnect(
    db: AsyncSession, plugin: Plugin, manifest: Manifest, oauth_id: str, *, ip: str
) -> None:
    """Revoke the token where the provider can (best effort), then delete it. Commits."""
    item = connection(manifest, oauth_id)
    row = await _token_row(db, plugin, item.id)
    if row is None:
        return
    _, _, revoke_url = item.urls()
    if revoke_url:
        try:
            client_id, client_secret = await _client_credentials(db, plugin, item)
            data = {
                "token": await encrypted.reveal(db, row.access_secret_id),
                "client_id": client_id,
            }
            if client_secret:
                data["client_secret"] = client_secret
            await token_request(db, revoke_url, data)
        except AppError:
            log.info(
                "plugin oauth revoke failed",
                extra={"ctx": {"plugin": plugin.plugin_id, "oauth": item.id}},
            )
    held = [row.access_secret_id, row.refresh_secret_id]
    await db.delete(row)
    await db.flush()
    for secret_id in held:
        if secret_id:
            await encrypted.delete(db, secret_id)
    audit.record(
        db,
        "plugin.oauth_disconnect",
        target_type="plugin",
        target_id=plugin.plugin_id,
        ip=ip,
        details={"plugin": plugin.plugin_id, "oauth": item.id},
    )
    await db.commit()


async def listing(db: AsyncSession, plugin: Plugin, manifest: Manifest) -> list[PluginOAuthOut]:
    out: list[PluginOAuthOut] = []
    for item in manifest.contributes.oauth:
        row = await _token_row(db, plugin, item.id)
        authorize, _, revoke = item.urls()
        out.append(
            PluginOAuthOut(
                id=item.id,
                provider=item.provider,
                authorize_host=authorize.split("/")[2] if authorize.count("/") >= 2 else authorize,
                scopes=list(item.scopes),
                granted_scopes=list(row.scopes) if row else [],
                connected=row is not None,
                expires_at=row.expires_at if row else None,
                can_revoke=revoke is not None,
                redirect_uri=redirect_uri(plugin.plugin_id, item.id),
            )
        )
    return out
