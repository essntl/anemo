"""Secrets in plugin requests and OAuth connections (docs/specs/27-plugin-platform-gaps.md
§3, §5): a frame names a key ({{secret:NAME}}, {{oauth:<id>}}) and the server puts it in, for
the plugin's hosts only; the value never comes back (not in a listing, not echoed in a
response, not in the security log); OAuth against a fake provider: connect with state and
PKCE, tokens kept encrypted, refreshed before they expire, revoked on disconnect."""

import json
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
from sqlalchemy import select

from app.core.db import get_sessionmaker
from app.features.audit.models import AuditLog
from app.features.plugins import oauth, service
from app.features.plugins.models import PluginOAuthToken, PluginSecret
from app.features.secrets.models import Secret
from app.web import safe_http
from tests.api.test_plugins import (
    approve,
    call,
    code_of,
    install_zip,
    manifest,
    package_files,
    zipped,
)
from tests.conftest import requires_db

pytestmark = requires_db

PLUGIN = "artem.discord"
KEY = "s3cr3t-value-1234"


def secret_manifest(**changes: Any) -> dict[str, Any]:
    data = manifest(PLUGIN, permissions=["network:api.example.com"])
    data["secrets"] = [
        {"name": "API_KEY", "label": "API key", "help": "From your account page"},
        {"name": "QUERY_KEY", "label": "Query key", "allowInQuery": True},
        {"name": "CLIENT_ID", "label": "Client id"},
        {"name": "CLIENT_SECRET", "label": "Client secret"},
    ]
    data["contributes"]["oauth"] = [
        {
            "id": "acct",
            "provider": "generic",
            "authorizeUrl": "https://auth.example.com/authorize",
            "tokenUrl": "https://auth.example.com/token",
            "revokeUrl": "https://auth.example.com/revoke",
            "scopes": ["read", "messages.read"],
            "clientIdSecret": "CLIENT_ID",
            "clientSecretSecret": "CLIENT_SECRET",
        }
    ]
    data.update(changes)
    return data


async def install(authed, data: dict[str, Any] | None = None) -> dict[str, Any]:
    detail = await install_zip(authed, package_files(data or secret_manifest()))
    return await approve(authed, detail, "1.0.0")


async def put_secret(authed, name: str, value: str) -> dict[str, Any]:
    r = await authed.put(f"/api/plugins/{PLUGIN}/secrets/{name}", json={"value": value})
    assert r.status_code == 200, r.text
    return r.json()


class Remote:
    """A fake API server and OAuth provider: records what it was sent, answers as told."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.token_answers: list[dict[str, Any]] = [
            {"access_token": "AT-1", "refresh_token": "RT-1", "expires_in": 3600, "scope": "read"}
        ]

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.host == "auth.example.com":
            if request.url.path == "/token":
                return httpx.Response(200, json=self.token_answers.pop(0))
            return httpx.Response(200, json={})
        if request.url.path == "/redirect":
            return httpx.Response(302, headers={"location": "https://evil.example.net/"})
        # Echoes what it got, the way a careless API might.
        echo = {"auth": request.headers.get("authorization"), "query": str(request.url.query)}
        return httpx.Response(200, json=echo, headers={"x-echo": request.headers.get("x-key", "")})

    def form(self, i: int) -> dict[str, list[str]]:
        return parse_qs(self.requests[i].content.decode())


def fake_remote(monkeypatch) -> Remote:
    remote = Remote()
    monkeypatch.setattr(safe_http, "transport_override", httpx.MockTransport(remote))
    return remote


async def fetch(authed, url: str, headers: dict[str, str] | None = None, **extra: Any):
    return await call(authed, PLUGIN, "http.fetch", {"url": url, "headers": headers or {}, **extra})


# -- the manifest and the review -------------------------------------------------------------


async def test_oauth_and_scripts_must_name_declared_secrets(authed):
    data = secret_manifest()
    data["contributes"]["oauth"][0]["clientIdSecret"] = "NOPE"
    r = await authed.post(
        "/api/plugins/install/zip",
        files={"file": ("p.zip", zipped(package_files(data)), "application/zip")},
    )
    assert r.status_code == 400 and "There is no secret NOPE" in r.text


async def test_the_review_shows_oauth_as_high_risk_with_its_scopes(authed):
    detail = await install_zip(authed, package_files(secret_manifest()))
    contributions = detail["versions"][0]["contributions"]
    (connection,) = [c for c in contributions if c["kind"] == "oauth"]
    assert connection["risk"] == "high"
    assert (
        "read, messages.read" in connection["detail"] and "auth.example.com" in connection["detail"]
    )
    assert {c["id"] for c in contributions if c["kind"] == "secrets"} >= {"API_KEY", "QUERY_KEY"}


async def test_an_update_that_changes_oauth_waits_for_review(authed):
    await install(authed)
    data = secret_manifest(version="1.1.0")
    data["contributes"]["oauth"][0]["scopes"] = ["read", "messages.read", "guilds"]
    detail = await install_zip(authed, package_files(data))
    assert detail["pending_version"] == "1.1.0" and detail["approved_version"] == "1.0.0"


# -- secrets ---------------------------------------------------------------------------------


async def test_a_secret_is_write_only_and_its_value_is_never_logged(authed):
    await install(authed)
    listing = await put_secret(authed, "API_KEY", KEY)
    api_key = next(s for s in listing["secrets"] if s["name"] == "API_KEY")
    assert api_key["set"] is True and api_key["value_hint"] == "••••1234"
    assert KEY not in json.dumps(listing)
    async with get_sessionmaker()() as db:
        logged = [r.details or {} for r in await db.scalars(select(AuditLog))]
    assert any(d.get("secret") == "API_KEY" for d in logged)
    assert KEY not in json.dumps(logged)
    r = await authed.put(f"/api/plugins/{PLUGIN}/secrets/UNKNOWN", json={"value": "x"})
    assert r.status_code == 404


async def test_fetch_fills_a_header_and_redacts_an_echo(authed, monkeypatch):
    remote = fake_remote(monkeypatch)
    await install(authed)
    await put_secret(authed, "API_KEY", KEY)
    r = await fetch(
        authed,
        "https://api.example.com/me",
        {"Authorization": "Bearer {{secret:API_KEY}}", "X-Key": "{{secret:API_KEY}}"},
    )
    assert r.status_code == 200, r.text
    assert remote.requests[-1].headers["authorization"] == f"Bearer {KEY}"
    result = r.json()["result"]
    assert KEY not in json.dumps(result)  # the frame never sees it
    assert json.loads(result["body"])["auth"] == "Bearer {{secret:API_KEY}}"
    assert result["headers"]["x-echo"] == "{{secret:API_KEY}}"
    async with get_sessionmaker()() as db:
        logged = [r.details or {} for r in await db.scalars(select(AuditLog))]
    assert KEY not in json.dumps(logged, default=str)


async def test_query_secrets_only_where_allowed_and_nowhere_else(authed, monkeypatch):
    remote = fake_remote(monkeypatch)
    await install(authed)
    await put_secret(authed, "API_KEY", KEY)
    await put_secret(authed, "QUERY_KEY", "q&k=1")
    ok = await fetch(authed, "https://api.example.com/x?key={{secret:QUERY_KEY}}&a=1")
    assert ok.status_code == 200, ok.text
    assert parse_qs(urlsplit(str(remote.requests[-1].url)).query)["key"] == ["q&k=1"]
    assert "q&k=1" not in ok.text and "q%26k%3D1" not in ok.text
    for url, headers in (
        ("https://api.example.com/x?key={{secret:API_KEY}}", {}),  # header-only secret
        ("https://api.example.com/{{secret:API_KEY}}", {}),  # the path
        ("https://api.example.com/x", {"A": "{{secret:MISSING}}"}),  # not declared
        ("https://api.example.com/x", {"A": "{{secret:CLIENT_ID}}"}),  # not set
    ):
        r = await fetch(authed, url, headers)
        assert code_of(r) == "invalid_params", (url, r.text)
    r = await fetch(authed, "https://api.example.com/x", body="{{secret:API_KEY}}", method="POST")
    assert code_of(r) == "invalid_params"


async def test_a_secret_goes_only_to_the_plugins_hosts_and_not_along_a_redirect(
    authed, monkeypatch
):
    remote = fake_remote(monkeypatch)
    await install(authed)
    await put_secret(authed, "API_KEY", KEY)
    r = await fetch(authed, "https://other.example.org/x", {"A": "{{secret:API_KEY}}"})
    assert code_of(r) == "permission_denied"
    r = await fetch(authed, "https://api.example.com/redirect", {"A": "{{secret:API_KEY}}"})
    assert r.json()["result"]["status"] == 302
    assert all(req.url.host != "evil.example.net" for req in remote.requests)


async def test_uninstalling_deletes_the_encrypted_values(authed):
    await install(authed)
    await put_secret(authed, "API_KEY", KEY)
    async with get_sessionmaker()() as db:
        ids = list(await db.scalars(select(PluginSecret.secret_id)))
    r = await authed.delete(f"/api/plugins/{PLUGIN}?data=remove")
    assert r.status_code == 204, r.text
    async with get_sessionmaker()() as db:
        assert not list(await db.scalars(select(Secret).where(Secret.id.in_(ids))))


# -- OAuth -----------------------------------------------------------------------------------


async def connect(authed, remote: Remote) -> dict[str, list[str]]:
    await put_secret(authed, "CLIENT_ID", "client-1")
    await put_secret(authed, "CLIENT_SECRET", "client-secret-1")
    r = await authed.post(f"/api/plugins/{PLUGIN}/oauth/acct/connect")
    assert r.status_code == 200, r.text
    url = urlsplit(r.json()["url"])
    params = parse_qs(url.query)
    assert url.netloc == "auth.example.com"
    assert params["code_challenge_method"] == ["S256"] and params["scope"] == ["read messages.read"]
    assert params["redirect_uri"][0].endswith(f"/api/plugins/{PLUGIN}/oauth/acct/callback")
    back = await authed.get(
        f"/api/plugins/{PLUGIN}/oauth/acct/callback",
        params={"code": "CODE-1", "state": params["state"][0]},
    )
    assert back.status_code == 303 and "oauth=connected" in back.headers["location"]
    return params


async def test_connect_exchange_use_refresh_and_disconnect(authed, monkeypatch):
    remote = fake_remote(monkeypatch)
    await install(authed)
    params = await connect(authed, remote)
    exchange = remote.form(-1)
    assert exchange["grant_type"] == ["authorization_code"] and exchange["code"] == ["CODE-1"]
    assert exchange["code_verifier"] and exchange["client_secret"] == ["client-secret-1"]

    listing = (await authed.get(f"/api/plugins/{PLUGIN}/secrets")).json()
    assert listing["oauth"][0]["connected"] is True and "AT-1" not in json.dumps(listing)

    # The state is used up: the same callback again doesn't connect anything.
    again = await authed.get(
        f"/api/plugins/{PLUGIN}/oauth/acct/callback",
        params={"code": "X", "state": params["state"][0]},
    )
    assert "oauth=failed" in again.headers["location"]

    r = await fetch(
        authed, "https://api.example.com/me", {"Authorization": "Bearer {{oauth:acct}}"}
    )
    assert remote.requests[-1].headers["authorization"] == "Bearer AT-1"
    assert "AT-1" not in r.text

    # About to expire: refreshed first, with the refresh token.
    async with get_sessionmaker()() as db:
        row = await db.scalar(select(PluginOAuthToken))
        assert row is not None
        row.expires_at = datetime.now(UTC) + timedelta(seconds=10)
        await db.commit()
    remote.token_answers.append({"access_token": "AT-2", "expires_in": 3600})
    await fetch(authed, "https://api.example.com/me", {"Authorization": "Bearer {{oauth:acct}}"})
    assert remote.form(-2)["grant_type"] == ["refresh_token"]
    assert remote.form(-2)["refresh_token"] == ["RT-1"]
    assert remote.requests[-1].headers["authorization"] == "Bearer AT-2"

    r = await authed.delete(f"/api/plugins/{PLUGIN}/oauth/acct")
    assert r.status_code == 204
    assert remote.requests[-1].url.path == "/revoke" and remote.form(-1)["token"] == ["AT-2"]
    r = await fetch(
        authed, "https://api.example.com/me", {"Authorization": "Bearer {{oauth:acct}}"}
    )
    assert code_of(r) == "invalid_params"
    async with get_sessionmaker()() as db:
        assert await db.scalar(select(PluginOAuthToken)) is None


async def test_a_forged_or_foreign_state_is_refused(authed, monkeypatch):
    fake_remote(monkeypatch)
    await install(authed)
    back = await authed.get(
        f"/api/plugins/{PLUGIN}/oauth/acct/callback", params={"code": "C", "state": "made-up"}
    )
    assert "oauth=failed" in back.headers["location"]
    async with get_sessionmaker()() as db:
        assert await db.scalar(select(PluginOAuthToken)) is None


async def test_connect_needs_the_client_id(authed, monkeypatch):
    fake_remote(monkeypatch)
    await install(authed)
    r = await authed.post(f"/api/plugins/{PLUGIN}/oauth/acct/connect")
    assert r.status_code == 409 and r.json()["error"]["code"] == "plugin_oauth_client_missing"


async def test_presets_fill_the_urls():
    from app.features.plugins.manifest import OAuthItem

    item = OAuthItem.model_validate({"id": "d", "provider": "discord", "clientIdSecret": "CID"})
    authorize, token, revoke = item.urls()
    assert authorize.startswith("https://discord.com/") and token and revoke
    assert oauth.redirect_uri("a.b", "d").endswith("/api/plugins/a.b/oauth/d/callback")


async def test_a_plugins_script_uses_the_plugins_secrets(authed):
    """Scripts use the same names and storage (spec 27 §3): only those the script declares."""
    from app.runtime.script_common import plugin_script_values

    await install(authed)
    await put_secret(authed, "API_KEY", KEY)
    await put_secret(authed, "QUERY_KEY", "other")
    async with get_sessionmaker()() as db:
        plugin = await service.get_plugin(db, PLUGIN)
        headers = {"Authorization": "Bearer {{secret:API_KEY}}", "B": "{{secret:QUERY_KEY}}"}
        found = await plugin_script_values(db, plugin, headers, {"API_KEY"})
    assert found == {"{{secret:API_KEY}}": KEY}
