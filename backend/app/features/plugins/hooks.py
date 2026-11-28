"""A plugin's webhooks and triggers (docs/specs/27-plugin-platform-gaps.md §4), the parts
outside the trigger engine:

- `listing()` / `rotate()`: the addresses of a plugin's webhooks for its Settings tab, and a
  new signing secret (shown once, to the user; never to a frame);
- `reply_for()`: a plugin's webhook answers with what its script returned. The request
  waits a little (REPLY_WAIT_S) for the script run its event started; a short JSON result
  is the response body, anything else (too slow, too big, failed) is "accepted". That is
  how a sender gets e.g. `{focus: true}` back.

The request is signed with the webhook's secret (HMAC-SHA256 of `<timestamp>.<body>`, a
timestamp within 5 minutes, replays refused, at most 64 KB: triggers/webhooks.py). Its body
reaches the script as `input.event.data.body`: untrusted data.
"""

import asyncio
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any, Final

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.core.errors import NotFound
from app.features.plugins import gate
from app.features.plugins.models import Plugin, PluginResource
from app.features.plugins.schemas import PluginWebhookOut
from app.features.runs.models import TERMINAL_STATUSES, Run
from app.features.triggers import service as triggers
from app.features.triggers.models import Trigger

REPLY_WAIT_S = 8.0
POLL_S = 0.25
MAX_REPLY_BYTES = 4096


class _NoReply:
    pass


NO_REPLY: Final = _NoReply()


async def _webhook_rows(db: AsyncSession, plugin: Plugin) -> list[tuple[PluginResource, Trigger]]:
    rows = await db.execute(
        select(PluginResource, Trigger)
        .join(Trigger, Trigger.id == PluginResource.object_id)
        .where(
            PluginResource.plugin_id == plugin.id,
            PluginResource.kind == "triggers",
            Trigger.event_type == triggers.WEBHOOK,
        )
        .order_by(PluginResource.item_id)
    )
    return [(r, t) for r, t in rows.all()]


async def listing(db: AsyncSession, plugin: Plugin) -> list[PluginWebhookOut]:
    return [
        PluginWebhookOut(
            id=row.item_id,
            url=triggers.webhook_url(trigger),
            max_per_hour=trigger.max_per_hour,
            fire_count=trigger.fire_count,
            last_fired_at=trigger.last_fired_at,
        )
        for row, trigger in await _webhook_rows(db, plugin)
    ]


async def rotate(db: AsyncSession, plugin: Plugin, hook_id: str) -> str:
    """A new signing secret for one of the plugin's webhooks (the old one stops working).
    Doesn't commit."""
    for row, trigger in await _webhook_rows(db, plugin):
        if row.item_id == hook_id:
            return await triggers.rotate_secret(db, trigger)
    raise NotFound(f"The plugin has no webhook {hook_id[:40]}", code="plugin_webhook_not_found")


def _short_json(value: Any) -> Any:
    try:
        text = json.dumps(value, ensure_ascii=False)
    except (TypeError, ValueError):
        return NO_REPLY
    return value if len(text.encode()) <= MAX_REPLY_BYTES else NO_REPLY


async def reply_for(db: AsyncSession, trigger: Trigger, event_id: uuid.UUID | None) -> Any:
    """What a plugin's script returned for this webhook request, or NO_REPLY (not a
    plugin's webhook, the run didn't finish within REPLY_WAIT_S, failed, or returned
    nothing short enough)."""
    if event_id is None or trigger.automation_id is None:
        return NO_REPLY
    if await gate.owner_of(db, "automation", trigger.automation_id) is None:
        return NO_REPLY
    deadline = asyncio.get_running_loop().time() + REPLY_WAIT_S
    since = datetime.now(UTC) - timedelta(minutes=1)
    while asyncio.get_running_loop().time() < deadline:
        async with get_sessionmaker()() as poll:
            run = await poll.scalar(
                select(Run)
                .where(
                    Run.automation_id == trigger.automation_id,
                    Run.created_at >= since,
                    Run.options["event"]["id"].astext == str(event_id),
                )
                .limit(1)
            )
            if run is not None and run.status in TERMINAL_STATUSES:
                if run.status != "completed":
                    return NO_REPLY
                result = (run.options.get("script") or {}).get("result")
                return NO_REPLY if result is None else _short_json(result)
        await asyncio.sleep(POLL_S)
    return NO_REPLY
