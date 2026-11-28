"""A plugin's activity in the Dynamic Island (docs/specs/27-plugin-platform-gaps.md §2).

A plugin with an `island` UI may show one small, declarative state in the Island
(`island.set`: an icon, at most 40 characters of text, a badge, a progress, a tone) and
flash a brief alert (`island.alert`). It never draws HTML in the closed Island; its
optional `entry` is a frame shown only when the user opens the Island on it.

The state lives in Valkey (it is a passing status, not data: it expires, by default after
30 minutes) and every open tab hears of a change as the global event `plugin.island`, so a
script or a webhook can update it as well as a frame. Alerts go out as
`plugin.island.alert`: at most one a minute per plugin (counted here, so many frames or
tabs can't get around it), never with a sound, and none for a plugin the user muted in
Settings > Island (the page hides a muted plugin's state too).

Everything in here is best-effort: without Valkey the Island simply shows nothing.
"""

import json
import logging
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from pydantic import BaseModel
from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import get_redis
from app.events import bus
from app.features.settings import service as settings_service
from app.features.settings.sections import IslandSettings

log = logging.getLogger(__name__)

Tone = Literal["accent", "success", "info", "warning", "error"]
DEFAULT_TTL_S = 30 * 60
MIN_TTL_S = 60
MAX_TTL_S = 12 * 60 * 60
ALERT_EVERY_S = 60
STATE_EVENT = "plugin.island"
ALERT_EVENT = "plugin.island.alert"


class IslandState(BaseModel):
    """What the closed Island shows for a plugin (all plain text; drawn by Anemo)."""

    icon: str | None = None
    text: str
    badge: str | None = None
    progress: float | None = None
    tone: Tone = "accent"
    updated_at: datetime
    expires_at: datetime


def _key(plugin_id: str) -> str:
    return f"plugin-island:{plugin_id}"


async def set_state(
    plugin_id: str,
    *,
    text: str,
    icon: str | None,
    badge: str | None,
    progress: float | None,
    tone: Tone | None,
    ttl_s: int | None,
) -> IslandState:
    """Store the plugin's state (replacing the last one) and tell every open tab."""
    now = datetime.now(UTC)
    ttl = max(MIN_TTL_S, min(MAX_TTL_S, ttl_s or DEFAULT_TTL_S))
    state = IslandState(
        icon=icon,
        text=text,
        badge=badge,
        progress=progress,
        tone=tone or "accent",
        updated_at=now,
        expires_at=now + timedelta(seconds=ttl),
    )
    try:
        await get_redis().set(_key(plugin_id), state.model_dump_json(), ex=ttl)
    except (RedisError, OSError):
        log.warning("island state not stored", extra={"ctx": {"plugin": plugin_id}})
    await bus.publish_global(
        STATE_EVENT, {"plugin": plugin_id, "state": state.model_dump(mode="json")}
    )
    return state


async def clear(plugin_id: str) -> None:
    """Take the plugin's state out of the Island (its call, or the plugin was switched off)."""
    try:
        await get_redis().delete(_key(plugin_id))
    except (RedisError, OSError):
        log.warning("island state not cleared", extra={"ctx": {"plugin": plugin_id}})
    await bus.publish_global(STATE_EVENT, {"plugin": plugin_id, "state": None})


async def state_of(plugin_id: str) -> IslandState | None:
    try:
        raw = await get_redis().get(_key(plugin_id))
    except (RedisError, OSError):
        return None
    if not raw:
        return None
    try:
        return IslandState.model_validate(json.loads(raw))
    except ValueError:
        return None


async def muted(db: AsyncSession) -> set[str]:
    section = await settings_service.get_section(db, IslandSettings, "island")
    return set(section.muted_plugins)


async def alert(
    db: AsyncSession, plugin_id: str, *, text: str, icon: str | None, tone: Tone | None
) -> Literal["shown", "muted", "rate_limited"]:
    """A brief attention moment ("Bus in 3 min"): visual only, one a minute per plugin."""
    if plugin_id in await muted(db):
        return "muted"
    try:
        first = await get_redis().set(
            f"plugin-island-alert:{plugin_id}", "1", nx=True, ex=ALERT_EVERY_S
        )
    except (RedisError, OSError):
        first = True  # without Valkey there is no limit to keep, and no event either
    if not first:
        return "rate_limited"
    data: dict[str, Any] = {
        "plugin": plugin_id,
        "text": text,
        "icon": icon,
        "tone": tone or "accent",
    }
    await bus.publish_global(ALERT_EVENT, data)
    return "shown"
