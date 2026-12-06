"""What a run may do and know, frozen when it starts: permissions, folder access, the
profile, skills, MCP tools, the system prompt and the turn context with its memories.
Changing settings later does not affect a run that has started. Also which models
may answer it, and which long-lived model session it continues.
"""

import uuid
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app import browser_client
from app.features.automations import context as automation_context
from app.features.automations import service as automations
from app.features.automations.models import Automation
from app.features.automations.schedule import cache_ttl, stored
from app.features.conversations.models import ChatMessage
from app.features.extension import browser_relay
from app.features.image_generation import service as image_generation
from app.features.memory import service as memory
from app.features.memory.schemas import MemorySettings
from app.features.profiles import service as profiles
from app.features.profiles.models import AgentProfile
from app.features.projects import service as projects
from app.features.runs.models import Run
from app.features.settings import service as settings_service
from app.features.settings.sections import (
    GeneralSettings,
    ModelDefaults,
    NavigationSettings,
    TaskType,
)
from app.features.skills.service import prompt_section as skill_prompt_section
from app.features.skills.service import skills_for_profile
from app.policy.models import Limits
from app.policy.presets import compile_ceiling, compile_policy, level_for
from app.providers.base import (
    Message,
    TextBlock,
)
from app.providers.router import NoModelAvailable, ResolvedModel, RouteRequest, resolve
from app.runtime import memory_context, subagents, turn_context
from app.runtime.agent_prompt import (
    AUTOMATION_ON_ASK,
    AUTOMATION_RESULT,
    AUTOMATION_RESULT_DEFAULT,
    AUTOMATION_SECTION,
    BROWSER_HINT,
    MY_BROWSER_HINT,
    build_system_prompt,
)
from app.runtime.chat import (
    SYSTEM_PROMPT as CHAT_SYSTEM_PROMPT,
)
from app.tools import mcp_tool, plugin_tool
from app.tools.builtin import computer
from app.tools.builtin.browser import BROWSER_TOOLS
from app.tools.builtin.memory import MEMORY_TOOLS
from app.web.settings import WebSettings
from app.workspace.access import WorkspaceSettings

# Chat turns run through the same loop, but only with memory tools and tight limits.
CHAT_LIMITS = Limits(max_steps=8, max_tool_calls=16, max_runtime_s=900)

# For the system prompt's hints: a run limited to other tools doesn't get them.
BROWSER_TOOL_NAMES = {t.name for t in BROWSER_TOOLS} | {"browser_current_tab"}
MEMORY_TOOL_NAMES = {t.name for t in MEMORY_TOOLS}


def _last_user_text(transcript: list[Message]) -> str:
    for message in reversed(transcript):
        if message.role == "user":
            return " ".join(
                b.text
                for b in message.content
                if isinstance(b, TextBlock) and not turn_context.is_context_block(b)
            )
    return ""


async def snapshot_run(db: AsyncSession, run: Run, transcript: list[Message]) -> None:
    """Freeze what the run may do and know (permissions, folder access, profile, skills,
    memories, prompt): changing settings later does not affect a run that has started."""
    chat = run.kind == "chat"
    # It reads a dozen settings sections: one query for all of them.
    await settings_service.load_all(db)
    profile = await db.get(AgentProfile, run.profile_id) if run.profile_id else None
    automation = await db.get(Automation, run.automation_id) if run.automation_id else None
    settings = await profiles.effective_settings(db, profile)
    if chat:
        settings = settings.model_copy(update={"limits": CHAT_LIMITS, "plan_review": "off"})
    if automation is not None:
        # Nobody is there to review a plan; each action is still checked on its own.
        # And nobody watches the clock: the user's cap for scheduled runs applies.
        cap = (await automations.protections(db)).max_run_minutes * 60
        runtime = automation.max_runtime_s or settings.limits.max_runtime_s
        own: dict[str, int | float] = {"max_runtime_s": min(runtime, cap)}
        if automation.max_tool_calls is not None:
            own["max_tool_calls"] = automation.max_tool_calls  # its own limit, not the agent's
        if automation.max_tokens is not None:
            own["max_tokens"] = automation.max_tokens
        if automation.max_cost_usd is not None:
            # The lower of its cap and the agent's own cost limit.
            agent_cost = settings.limits.max_cost_usd
            own["max_cost_usd"] = min(
                automation.max_cost_usd, agent_cost or automation.max_cost_usd
            )
        limits = settings.limits.model_copy(update=own)
        settings = settings.model_copy(update={"plan_review": "off", "limits": limits})
    sub = run.options.get("subagent")
    if sub is not None:
        # A sub-agent gets at most the budget its parent had left, and no plan review.
        limits = subagents.clamp_limits(settings.limits, sub["budget"])
        settings = settings.model_copy(update={"limits": limits, "plan_review": "off"})
    ws_settings = await settings_service.get_section(db, WorkspaceSettings, "workspace")
    web_settings = await settings_service.get_section(db, WebSettings, "web")
    snap_policy, snap_ceiling = compile_policy(settings), compile_ceiling(settings)
    skills = [] if chat else [s.meta() for s in await skills_for_profile(db, profile)]
    profile_off = set(profiles.groups_left_out(profile))
    # MCP tools (agent mode only, not when "MCP tools" is Never or profile leaves mcp out).
    # The user's per-tool choices become rules that come before the general ones.
    mcp_refs: list[dict[str, str]] = []
    if not chat and "mcp" not in profile_off and level_for(settings, "mcp.*") != "deny":
        mcp_refs, mcp_rules = await mcp_tool.snapshot(db)
        snap_policy.rules = [*mcp_rules, *snap_policy.rules]
    # Plugins' agent tools (spec 27 §6): the approved versions of the plugins on now.
    plugin_refs: list[dict[str, str]] = []
    if (
        not chat
        and "plugins" not in profile_off
        and level_for(settings, "plugins.tool.*") != "deny"
    ):
        plugin_refs = await plugin_tool.snapshot(db)
    # The system prompt is the stable part only (see build_system_prompt); the date,
    # time and the memories that fit this message go into the turn context below.
    system = (
        CHAT_SYSTEM_PROMPT if chat else build_system_prompt(profile, skills, settings.plan_review)
    )
    # The tools a run is limited to: an automation's list, a sub-agent's task list (or the
    # list of the automation above it). Hints about tools it won't have are left out.
    sub_tools = (sub or {}).get("tools")
    automation_tools = automation.tool_allowlist if automation is not None else None
    inherited_tools = ((sub or {}).get("automation") or {}).get("tools")
    limited_to = sub_tools or automation_tools or inherited_tools

    def may_have(names: set[str]) -> bool:
        return limited_to is None or bool(names & set(limited_to))

    memory_settings = await memory.get_settings(db)
    # The chat's always-included memories (as they were when it started) and what its
    # earlier turns gave: each memory reaches the model once (runtime/memory_context.py).
    memories = await memory_context.for_turn(db, run, memory_settings)
    if memory_settings.enabled and may_have(MEMORY_TOOL_NAMES):
        system += memory.MEMORY_TOOLS_HINT
    # The chat's project: where its files are, and the user's instructions for it.
    project = await projects.for_conversation(db, run.conversation_id)
    system += projects.prompt_section(project)
    has_sandbox = (
        not chat
        and "browser" not in profile_off
        and browser_client.available()
        and level_for(settings, "browser.use") != "deny"
    )
    if has_sandbox and may_have(BROWSER_TOOL_NAMES):
        system += BROWSER_HINT
    if automation is not None:
        result = AUTOMATION_RESULT.get(automation.notify, AUTOMATION_RESULT_DEFAULT)
        system += AUTOMATION_SECTION.format(name=automation.name, result=result)
        system += AUTOMATION_ON_ASK[automation.on_ask] + "\n"
    # A sub-agent of an unattended run is unattended too.
    inherited = (sub or {}).get("automation")
    # The user's own Chrome (Anemo Companion's browser control): only while it is switched
    # on, and never for an unattended run (nobody there to approve, or to watch).
    my_browser = (
        not chat
        and "browser" not in profile_off
        and automation is None
        and not inherited
        and level_for(settings, "browser.mine") != "deny"
        and await browser_relay.available()
    )
    if my_browser and may_have(BROWSER_TOOL_NAMES):
        system += MY_BROWSER_HINT
    has_browser = has_sandbox or my_browser
    if sub is not None:
        system += subagents.SUBAGENT_SECTION
        if inherited:
            system += AUTOMATION_ON_ASK[inherited["on_ask"]] + "\n"
    general = await settings_service.get_section(db, GeneralSettings, "general")
    # An automation run also learns its state note, what earlier runs wait for, and what
    # the change check found.
    extra = await automation_context.run_context(db, run, general.timezone)
    # A voice request: the user listens on a phone (features/voice).
    extra = "\n\n".join(p for p in (extra, run.options.get("turn_note", "")) if p)
    # Computers that run Anemo Desktop: offered when one is online, and to an unattended
    # run only when its automation lists a computer tool; not at all when the three
    # computer permissions are "Never". One line per online device.
    listed = ((automation and automation.tool_allowlist) or (inherited or {}).get("tools")) or []
    may_use_computers = (
        not chat
        and "computer" not in profile_off
        and any(level_for(settings, cap) != "deny" for cap in computer.COMPUTER_CAPS)
        and (
            (automation is None and not inherited)
            or bool(computer.COMPUTER_TOOL_NAMES & set(listed))
        )
    )
    online_devices = await computer.online_devices() if may_use_computers else []
    has_computer = any(d.kind == "computer" for d in online_devices)
    if has_computer:
        device_lines = computer.turn_context_section([computer.line(d) for d in online_devices])
        extra = "\n\n".join(p for p in (extra, device_lines) if p)
    # Last, after everything else that is stable for the chat.
    system += memories.system_section
    used = await _add_turn_context(
        db, run, transcript, general.timezone, memory_settings, memories, extra=extra
    )
    navigation = await settings_service.get_section(db, NavigationSettings, "navigation")
    # Pictures cost money: a run nobody watches asks before each one (unless switched off).
    if (automation is not None or inherited) and (
        await image_generation.get_settings(db)
    ).ask_in_automations:
        snap_policy = image_generation.ask_in_automations(snap_policy)
    run.options = {**run.options, "memory_context": used}
    run.policy = {
        "policy": snap_policy.model_dump(by_alias=True),
        "ceiling": snap_ceiling.model_dump(by_alias=True) if snap_ceiling else None,
        "workspace": ws_settings.model_dump(),
        "web": web_settings.model_dump(),
        "plan_review": settings.plan_review,
        "skills": skills,
        "profile": {"id": str(profile.id), "name": profile.name} if profile else None,
        "project": {"id": str(project.id), "name": project.name} if project else None,
        "system": system,
        "memory": memory_settings.enabled,
        # The parts of the app that are turned off: their tools are not offered.
        # A profile's tool groups leave the others out the same way.
        "off": sorted({*navigation.off, *profile_off}),
        "mcp_tools": mcp_refs,
        "plugin_tools": plugin_refs,
        # Browser tools are only offered when the browser container is running.
        "browser": has_browser,
        "my_browser": my_browser,
        # A computer that runs Anemo Desktop was online (and may be used by this run).
        "computer": has_computer,
        # Sub-agents inherit this (runtime/subagents.py): the same tools, the same rule
        # for tools that reach other people.
        "automation": {
            "id": str(automation.id),
            "name": automation.name,
            "on_ask": automation.on_ask,
            "notify": automation.notify,
            "tools": automation.tool_allowlist,  # None: the usual toolset
            "contacts_allowed": list(automation.contact_tools_allowed or []),
            # With limits of its own, a run that reaches one fails.
            "limit_fails": automation.max_tool_calls is not None
            or automation.max_runtime_s is not None
            or automation.max_tokens is not None
            or automation.max_cost_usd is not None,
            # Runs come back within the hour: the prompt's stable start is cached that long.
            "cache_ttl": cache_ttl(stored(automation.schedule), datetime.now(UTC)),
        }
        if automation
        else inherited,
        # For a sub-agent: the policies of the agents above it.
        "ancestors": [p for p in (sub or {}).get("ancestors", []) if p],
        "default_model_id": str(profile.default_model_id)
        if profile and profile.default_model_id
        else None,
    }


def session_key_for(run: Run) -> str:
    """Which long-lived model session a run continues (used by claude_code): one per
    conversation and mode; sub-agents and automation runs get their own."""
    if run.parent_run_id is not None or run.automation_id is not None or not run.conversation_id:
        return f"run:{run.id}"
    mode = "agent" if run.kind == "agent" else "chat"
    return f"conv:{run.conversation_id}:{mode}"


async def _add_turn_context(
    db: AsyncSession,
    run: Run,
    transcript: list[Message],
    tz: str,
    memory_settings: MemorySettings,
    memories: memory_context.TurnMemories,
    *,
    extra: str = "",
) -> list[dict[str, str]]:
    """Render the turn context for the run's user message, save it with that message
    (so later runs replay the same bytes) and put it at the end of the message in the
    transcript. Returns the memories the run has (its system prompt's and its turn's)."""
    message = await db.get(ChatMessage, run.user_message_id) if run.user_message_id else None
    last = transcript[-1] if transcript and transcript[-1].role == "user" else None
    known = (message.turn_context if message else None) or turn_context.existing(last)
    if known:
        # Already rendered (and already in the history loaded from the database), e.g.
        # when an answer is regenerated: the same bytes are sent again.
        run.options = {**run.options, "turn_context": known}
        turn = (
            message.turn_memories
            if message is not None and message.turn_memories is not None
            else run.options.get("memory_context", [])
        )
        return memory_context.manifest(memories.snapshot, list(turn))
    section, used = await memory.build_context(
        db, _last_user_text(transcript), memory_settings, given=memories.given
    )
    # A message started with a /skill carries the skill's instructions too.
    skill = skill_prompt_section(message.skill if message else None)
    text = turn_context.render(tz, section, skill, extra)
    if message is not None:
        message.turn_context = text
        message.turn_memories = used
    if transcript and transcript[-1].role == "user":
        transcript[-1] = turn_context.attach(transcript[-1], text)
        run.transcript = [m.model_dump() for m in transcript]
    run.options = {**run.options, "turn_context": text}
    return memory_context.manifest(memories.snapshot, used)


async def resolve_models(db: AsyncSession, run: Run, needs: set[str]) -> list[ResolvedModel]:
    """The conversation's chosen model, else the profile's default, else Settings."""
    if run.kind == "chat":
        candidates = await resolve(
            db,
            RouteRequest(
                task="chat",
                explicit_model_id=run.requested_model_id,
                required_capabilities=frozenset(needs - {"tools"}),
            ),
        )
        # Tools are sent along, so only models that accept them can answer.
        usable = [c for c in candidates if c.capabilities.get("tools")]
        if not usable:
            raise NoModelAvailable("The chat model no longer supports tools.")
        return usable
    profile_default = run.policy.get("default_model_id") if run.policy else None
    # Automations use their own default model when one is set in Settings.
    defaults = await settings_service.get_section(db, ModelDefaults, "models")
    task: TaskType = "automation" if run.automation_id and defaults.automation else "agent"
    if run.requested_model_id is None and profile_default:
        try:
            return await resolve(
                db,
                RouteRequest(
                    task=task,
                    explicit_model_id=uuid.UUID(profile_default),
                    required_capabilities=frozenset(needs),
                ),
            )
        except NoModelAvailable:
            pass  # e.g. the profile's model was disabled: use the normal defaults
    return await resolve(
        db,
        RouteRequest(
            task=task,
            explicit_model_id=run.requested_model_id,
            required_capabilities=frozenset(needs),
        ),
    )
