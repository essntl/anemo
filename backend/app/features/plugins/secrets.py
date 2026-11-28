"""A plugin's secrets (docs/specs/27-plugin-platform-gaps.md §3): keys the user sets in the
plugin's settings, which its frames and scripts only ever *name*.

The manifest declares them (`secrets: [{name, label, help, allowInQuery}]`); the user sets
each value in Settings > Plugins > the plugin (stored encrypted, like MCP header values);
nothing ever reads a value back out to the page. A request names a value as
`{{secret:NAME}}` (or an OAuth connection's access token as `{{oauth:<id>}}`, oauth.py), and
the server puts it in:

- in header values; in the query string only for a secret that allows it; nowhere else
  (not the host, the path or the body), so a value can't be steered somewhere unexpected;
- only for a request to a host the plugin's `network:` permissions cover (the caller
  checked that before);
- and the response is searched for every value that went in: an API that echoes the key
  back gives the plugin the placeholder instead (`redact`).

The plugin's scripts use the same values for the same names (runtime/script_run.py).
Values are never logged, never in the activity or security log (only the name), never
given to a model.
"""

import re
import uuid
from dataclasses import dataclass, field
from urllib.parse import parse_qsl, quote, urlencode, urlsplit, urlunsplit

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError, NotFound
from app.features.plugins.manifest import Manifest
from app.features.plugins.models import Plugin, PluginOAuthToken, PluginSecret
from app.features.plugins.schemas import PluginSecretOut
from app.features.secrets import service as encrypted

SECRET_KIND = "plugin"  # noqa: S105 - the kind of the secrets rows, not a secret
PLACEHOLDER = re.compile(r"\{\{(secret|oauth):([A-Za-z0-9_-]{1,60})\}\}")
MAX_VALUE = 8000


class PlaceholderError(AppError):
    """A request names a secret it can't use (not declared, not set, not allowed there)."""

    status_code = 400
    code = "invalid_params"


# -- the values ------------------------------------------------------------------------------


async def _row(db: AsyncSession, plugin: Plugin, name: str) -> PluginSecret | None:
    return await db.scalar(
        select(PluginSecret).where(PluginSecret.plugin_id == plugin.id, PluginSecret.name == name)
    )


async def listing(db: AsyncSession, plugin: Plugin, manifest: Manifest) -> list[PluginSecretOut]:
    """The declared secrets and whether each is set (with the usual last-four hint)."""
    rows = {
        r.name: r
        for r in await db.scalars(select(PluginSecret).where(PluginSecret.plugin_id == plugin.id))
    }
    out: list[PluginSecretOut] = []
    for item in manifest.secrets:
        row = rows.get(item.name)
        hint = None
        if row is not None:
            secret = await db.get(encrypted.Secret, row.secret_id)
            hint = encrypted.mask(secret.last4 if secret else None)
        out.append(
            PluginSecretOut(
                name=item.name,
                label=item.label,
                help=item.help,
                allow_in_query=item.allow_in_query,
                set=row is not None,
                value_hint=hint,
            )
        )
    return out


def _declared(manifest: Manifest, name: str) -> None:
    if not any(s.name == name for s in manifest.secrets):
        raise NotFound(f"The plugin has no secret {name}", code="plugin_secret_not_found")


async def set_value(
    db: AsyncSession, plugin: Plugin, manifest: Manifest, name: str, value: str
) -> None:
    """Set (or replace) one declared secret's value. Adds to the caller's transaction."""
    _declared(manifest, name)
    row = await _row(db, plugin, name)
    if row is not None:
        await encrypted.replace(db, row.secret_id, value)
        return
    secret = await encrypted.create(db, SECRET_KIND, value)
    db.add(PluginSecret(plugin_id=plugin.id, name=name, secret_id=secret.id))
    await db.flush()


async def clear_value(db: AsyncSession, plugin: Plugin, manifest: Manifest, name: str) -> None:
    """Forget one secret's value. Adds to the caller's transaction."""
    _declared(manifest, name)
    row = await _row(db, plugin, name)
    if row is None:
        raise NotFound("This secret is not set", code="plugin_secret_not_set")
    await encrypted.delete(db, row.secret_id)
    await db.delete(row)
    await db.flush()


async def values(db: AsyncSession, plugin: Plugin, names: list[str]) -> dict[str, str]:
    """The values of these secrets (server only: never logged, never shown, never sent to a
    frame or a model). A secret that is not set is left out."""
    if not names:
        return {}
    rows = await db.scalars(
        select(PluginSecret).where(
            PluginSecret.plugin_id == plugin.id, PluginSecret.name.in_(names)
        )
    )
    return {row.name: await encrypted.reveal(db, row.secret_id) for row in list(rows)}


async def forget_all(db: AsyncSession, plugin_id: uuid.UUID) -> None:
    """Before a plugin is deleted: the encrypted values of its secrets and tokens go too
    (the rows that point at them go with the plugin). Adds to the caller's transaction."""
    ids: list[uuid.UUID] = list(
        await db.scalars(select(PluginSecret.secret_id).where(PluginSecret.plugin_id == plugin_id))
    )
    for token in await db.scalars(
        select(PluginOAuthToken).where(PluginOAuthToken.plugin_id == plugin_id)
    ):
        ids.append(token.access_secret_id)
        if token.refresh_secret_id:
            ids.append(token.refresh_secret_id)
    for secret_id in ids:
        await encrypted.delete(db, secret_id)
    await db.flush()


# -- requests ----------------------------------------------------------------------------------


@dataclass
class Filled:
    """A request with its placeholders filled in, and what went in (to redact it again)."""

    url: str
    headers: dict[str, str]
    used: dict[str, str] = field(default_factory=dict)  # placeholder -> value

    @property
    def substituted(self) -> bool:
        return bool(self.used)


def names_in(*texts: str) -> set[tuple[str, str]]:
    return {(m.group(1), m.group(2)) for text in texts for m in PLACEHOLDER.finditer(text)}


async def fill(
    db: AsyncSession, plugin: Plugin, manifest: Manifest, url: str, headers: dict[str, str]
) -> Filled:
    """Put the plugin's secrets and OAuth tokens into a request's headers and query string.
    The host was checked against the network permissions before. Raises PlaceholderError
    for a placeholder it can't fill, in a place it may not go, or one in the URL elsewhere
    than the query."""
    from app.features.plugins import oauth  # oauth imports this module

    parts = urlsplit(url)
    if PLACEHOLDER.search(parts.scheme + parts.netloc + parts.path + parts.fragment):
        raise PlaceholderError("A secret can only go into a header or the query string.")
    wanted = names_in(parts.query, *headers.values())
    if not wanted:
        return Filled(url=url, headers=dict(headers))
    in_query = names_in(parts.query)
    declared = {s.name: s for s in manifest.secrets}
    connections = {o.id: o for o in manifest.contributes.oauth}
    found: dict[str, str] = {}
    secret_names = [name for kind, name in wanted if kind == "secret"]
    stored = await values(db, plugin, secret_names)
    for kind, name in sorted(wanted):
        placeholder = f"{{{{{kind}:{name}}}}}"
        if kind == "secret":
            item = declared.get(name)
            if item is None:
                raise PlaceholderError(f"The plugin declares no secret {name}.")
            if (kind, name) in in_query and not item.allow_in_query:
                raise PlaceholderError(f"The secret {name} may only go into a header.")
            if name not in stored:
                raise PlaceholderError(
                    f"The secret {name} isn't set: set it in the plugin's settings."
                )
            found[placeholder] = stored[name]
        else:
            connection = connections.get(name)
            if connection is None:
                raise PlaceholderError(f"The plugin has no OAuth connection {name}.")
            if (kind, name) in in_query:
                raise PlaceholderError("An OAuth token may only go into a header.")
            found[placeholder] = await oauth.access_token(db, plugin, manifest, connection)

    def put(text: str) -> str:
        return PLACEHOLDER.sub(lambda m: found.get(m.group(0), m.group(0)), text)

    query = urlencode(
        [(k, put(v)) for k, v in parse_qsl(parts.query, keep_blank_values=True)], quote_via=quote
    )
    filled_headers = {k: put(v) for k, v in headers.items()}
    if any("\r" in v or "\n" in v for v in filled_headers.values()):
        raise PlaceholderError("A secret's value can't go into a header: it has a line break.")
    return Filled(
        url=urlunsplit((parts.scheme, parts.netloc, parts.path, query, parts.fragment)),
        headers=filled_headers,
        used=found,
    )


def redact(text: str, used: dict[str, str]) -> str:
    """Every value that went into the request, as it is or URL-encoded, back to its
    placeholder: a response that echoes a key never hands it to the plugin."""
    for placeholder, value in sorted(used.items(), key=lambda kv: -len(kv[1])):
        if not value:
            continue
        for form in {value, quote(value, safe=""), quote(value)}:
            text = text.replace(form, placeholder)
    return text
