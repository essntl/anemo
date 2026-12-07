"""Aggregates every feature router under /api.

Routers in `protected` require a logged-in session for every endpoint.
Only health checks, the login flow, viewing a share link (a frozen copy the owner
chose to share, see features/shares/public_router.py) and the one-time approval buttons
on push notifications (see features/notifications/push_router.py) and the plugin frame
document (the same static page for every plugin, features/plugins/frame_router.py) and
incoming webhooks (signed with the trigger's secret, features/triggers/hooks_router.py)
are reachable without one. The browser extension's WebSocket
(features/extension/router.py) checks its API token itself, in its first message.
"""

from fastapi import APIRouter, Depends

from app.api import health
from app.api.deps import require_session
from app.features.activity.router import router as activity_router
from app.features.appearance.router import router as appearance_router
from app.features.attachments.router import router as attachments_router
from app.features.attention.router import router as attention_router
from app.features.audit.router import router as audit_router
from app.features.auth.router import router as auth_router
from app.features.auto_archive.router import router as auto_archive_router
from app.features.automations.router import router as automations_router
from app.features.automations.scripts_router import router as scripts_router
from app.features.browser_router import router as browser_router
from app.features.calendar import meetings as _meetings  # noqa: F401  (Needs you: prep signals)
from app.features.calendar.router import router as calendar_router
from app.features.calendar.subscriptions_router import public_router as calendar_public_router
from app.features.calendar.subscriptions_router import router as calendar_subscriptions_router
from app.features.capture.router import router as capture_router
from app.features.code_sessions.proxy_router import router as code_proxy_router
from app.features.code_sessions.router import router as code_router
from app.features.conversations.router import router as conversations_router
from app.features.daily_brief.router import router as daily_brief_router
from app.features.daily_notes.router import router as daily_notes_router
from app.features.devices.router import router as devices_router
from app.features.devices.ws import router as devices_ws_router
from app.features.dictation.router import router as dictation_router
from app.features.documents.router import router as documents_router
from app.features.documents.sketch_router import router as sketch_router
from app.features.extension.http_router import router as extension_http_router
from app.features.extension.router import router as extension_router
from app.features.files.router import router as files_router
from app.features.focus.router import router as focus_router
from app.features.handoff.router import router as handoff_router
from app.features.inline.router import router as inline_router
from app.features.links.router import router as links_router
from app.features.mcp.router import router as mcp_router
from app.features.memory.router import router as memory_router
from app.features.music.router import router as music_router
from app.features.notifications.push_router import public_router as push_public_router
from app.features.notifications.push_router import router as push_router
from app.features.notifications.router import router as notifications_router
from app.features.permissions_router import router as permissions_router
from app.features.plugins.chat_router import router as plugin_chat_router
from app.features.plugins.frame_router import router as plugin_frame_router
from app.features.plugins.router import router as plugins_router
from app.features.profiles.router import router as profiles_router
from app.features.projects.router import router as projects_router
from app.features.properties.router import router as properties_router
from app.features.providers.router import router as providers_router
from app.features.research.router import router as research_router
from app.features.runs.agent_router import router as agent_router
from app.features.runs.router import router as runs_router
from app.features.search.router import router as search_router
from app.features.settings.router import router as settings_router
from app.features.shares.public_router import router as shares_public_router
from app.features.shares.router import router as shares_router
from app.features.shell.router import router as shell_router
from app.features.skills.router import router as skills_router
from app.features.stats.router import router as stats_router
from app.features.system_router import router as system_router
from app.features.tasks.router import router as tasks_router
from app.features.trash.router import router as trash_router
from app.features.triggers.hooks_router import router as hooks_router
from app.features.triggers.router import router as triggers_router
from app.features.updates.router import router as updates_router
from app.features.usage.router import router as usage_router
from app.features.views.router import router as views_router
from app.features.voice.router import router as voice_router
from app.web.router import router as web_router

api_router = APIRouter(prefix="/api")
api_router.include_router(health.router)
api_router.include_router(auth_router)  # endpoints declare their own session requirement
api_router.include_router(shares_public_router)  # read-only, by secret link
api_router.include_router(push_public_router)  # one-time approval buttons, by secret token
api_router.include_router(calendar_public_router)  # the published calendar, by secret token
api_router.include_router(extension_router)  # WebSocket; authenticates with an API token
api_router.include_router(devices_ws_router)  # WebSocket; authenticates with a device's token
api_router.include_router(plugin_frame_router)  # the plugin frame document: static, no data
api_router.include_router(hooks_router)  # incoming webhooks; each request is signed (HMAC)
api_router.include_router(code_proxy_router)  # OpenCode LLM proxy; ephemeral job bearer token

protected = APIRouter(dependencies=[Depends(require_session)])
protected.include_router(settings_router)
protected.include_router(audit_router)
protected.include_router(activity_router)
protected.include_router(providers_router)
protected.include_router(conversations_router)
protected.include_router(runs_router)
protected.include_router(attachments_router)
protected.include_router(appearance_router)
protected.include_router(agent_router)
protected.include_router(permissions_router)
protected.include_router(links_router)
protected.include_router(files_router)
protected.include_router(shell_router)
protected.include_router(profiles_router)
protected.include_router(skills_router)
protected.include_router(web_router)
protected.include_router(memory_router)
protected.include_router(documents_router)
protected.include_router(sketch_router)
protected.include_router(daily_notes_router)
protected.include_router(daily_brief_router)
protected.include_router(auto_archive_router)
protected.include_router(tasks_router)
protected.include_router(trash_router)
protected.include_router(projects_router)
protected.include_router(shares_router)
protected.include_router(calendar_router)
protected.include_router(calendar_subscriptions_router)
protected.include_router(attention_router)
protected.include_router(handoff_router)
protected.include_router(focus_router)
protected.include_router(music_router)
protected.include_router(notifications_router)
protected.include_router(push_router)
protected.include_router(extension_http_router)
protected.include_router(capture_router)
protected.include_router(inline_router)
protected.include_router(dictation_router)
protected.include_router(devices_router)
protected.include_router(code_router)
protected.include_router(research_router)
protected.include_router(automations_router)
protected.include_router(scripts_router)
protected.include_router(triggers_router)
protected.include_router(mcp_router)
protected.include_router(browser_router)
protected.include_router(search_router)
protected.include_router(usage_router)
protected.include_router(stats_router)
protected.include_router(system_router)
protected.include_router(updates_router)
protected.include_router(properties_router)
protected.include_router(views_router)
protected.include_router(voice_router)
protected.include_router(plugins_router)
protected.include_router(plugin_chat_router)  # "Continue building with the assistant"
api_router.include_router(protected)
