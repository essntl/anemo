"""The shape of a plugin's manifest, anemo-plugin.json (features/plugins/manifest.py): every
kind of contribution as a strict model."""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import (
    AliasGenerator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)
from pydantic.alias_generators import to_camel

from app.core.actor import PLUGIN_ID, PLUGIN_VERSION
from app.features.properties.service import KEY_PATTERN, PropertyType
from app.features.settings.sections import HEX_COLOUR

MANIFEST_FILE = "anemo-plugin.json"

ID_PATTERN = PLUGIN_ID.pattern
VERSION_PATTERN = PLUGIN_VERSION.pattern
ITEM_ID_PATTERN = r"^[a-z][a-z0-9-]{0,39}$"
FENCE_PATTERN = r"^[a-z][a-z0-9-]{2,39}$"
EVENT_PATTERN = r"^[a-zA-Z][a-zA-Z0-9_.:-]{0,39}$"  # a sendToUi command's event name
ICON_PATTERN = r"^[a-z0-9]+(-[a-z0-9]+)*$"  # a lucide icon name, e.g. calendar-check
TOOL_NAME_PATTERN = r"^[a-zA-Z0-9_.-]+$"
HOST_PATTERN = r"^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$"
# A permission: one of the fixed names, network:<host> or tools:<tool name>
# (permissions.py has the list; this is only its form).
PERMISSION_PATTERN = (
    r"^([a-z]+:[a-z]+|network:(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?"
    r"(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*|tools:[a-zA-Z0-9_.-]{1,100})$"
)
# Languages Anemo draws itself in chat answers: a plugin can't take them over.
RESERVED_FENCES = frozenset({"mermaid", "chart", "math"})
# Built-in fonts only: a theme can't name the user's own uploads.
UI_FONTS = r"^(default|system|serif|rounded|inter|plex-sans|nunito|source-serif)$"
CODE_FONTS = r"^(default|system|jetbrains-mono|fira-code|plex-mono)$"

MAX_ITEMS = 50  # per kind of contribution

Text = Annotated[str, StringConstraints(strip_whitespace=True)]
ItemId = Annotated[str, StringConstraints(pattern=ITEM_ID_PATTERN)]
PackagePath = Annotated[str, StringConstraints(min_length=1, max_length=200)]
IconName = Annotated[str, StringConstraints(max_length=40, pattern=ICON_PATTERN)]
ToolName = Annotated[
    str, StringConstraints(min_length=1, max_length=100, pattern=TOOL_NAME_PATTERN)
]
HostName = Annotated[str, StringConstraints(min_length=1, max_length=253, pattern=HOST_PATTERN)]
SecretName = Annotated[
    str, StringConstraints(min_length=1, max_length=60, pattern=r"^[A-Z][A-Z0-9_]*$")
]
ObjectKind = Literal["document", "task", "event"]


class Strict(BaseModel):
    """Every manifest object: camelCase keys, unknown keys refused."""

    model_config = ConfigDict(
        extra="forbid",
        alias_generator=AliasGenerator(validation_alias=to_camel, serialization_alias=to_camel),
        populate_by_name=True,
    )


class Item(Strict):
    id: ItemId


class Author(Strict):
    name: str = Field(min_length=1, max_length=100)
    url: str | None = Field(None, max_length=300)  # shown as text, never as a link


class PropertyItem(Item):
    key: str = Field(max_length=60, pattern=KEY_PATTERN)
    label: str = Field(min_length=1, max_length=120)
    type: PropertyType
    applies_to: list[ObjectKind] = Field(min_length=1, max_length=3)
    options: list[Annotated[str, StringConstraints(min_length=1, max_length=120)]] = Field(
        default_factory=list, max_length=200
    )


class SortKey(Strict):
    key: str = Field(min_length=1, max_length=60)
    desc: bool = False


def _documents_only() -> list[ObjectKind]:
    return ["document"]


class ViewQuery(BaseModel):
    """The saved-view query (features/views), the part a plugin may set. Its keys are
    the saved view's own (snake_case), as the contract says."""

    model_config = ConfigDict(extra="forbid")

    types: list[ObjectKind] = Field(default_factory=_documents_only, min_length=1, max_length=3)
    text: str | None = Field(None, max_length=300)
    properties: dict[str, Any] = Field(default_factory=dict, max_length=30)
    sort: list[SortKey] = Field(default_factory=list, max_length=5)
    group_by: str | None = Field(None, max_length=60)
    columns: list[Annotated[str, StringConstraints(max_length=60)]] = Field(
        default_factory=list, max_length=30
    )

    def property_keys(self) -> set[str]:
        """Every property key the query names (filters, sort, grouping, columns)."""
        builtin = {"title", "updated_at", "created_at", "path", "status", "due", "start"}
        keys = set(self.properties) | {s.key for s in self.sort} | set(self.columns)
        if self.group_by:
            keys.add(self.group_by)
        return keys - builtin


class ViewItem(Item):
    name: str = Field(min_length=1, max_length=120)
    layout: Literal["list", "table", "board"] = "list"
    query: ViewQuery = Field(default_factory=ViewQuery)


class TemplateTask(Strict):
    title: str = Field(min_length=1, max_length=300)
    description: str = Field("", max_length=20_000)
    priority: int = Field(0, ge=0, le=3)
    tags: list[Annotated[str, StringConstraints(min_length=1, max_length=40)]] = Field(
        default_factory=list, max_length=20
    )
    checklist: list[Annotated[str, StringConstraints(min_length=1, max_length=300)]] = Field(
        default_factory=list, max_length=50
    )


class TemplateItem(Item):
    kind: Literal["document", "task"]
    title: str = Field(min_length=1, max_length=200)
    file: PackagePath | None = None
    task: TemplateTask | None = None


class Schedule(Strict):
    """When an automation runs, as create_schedule takes it: `rrule` (repeating, from
    `at` or now) and/or `at` (once), in the user's time zone."""

    rrule: str | None = Field(None, min_length=1, max_length=500)
    at: datetime | None = None

    @model_validator(mode="after")
    def _timing(self) -> "Schedule":
        if self.rrule is None and self.at is None:
            raise ValueError("give rrule (repeating), at (once), or both")
        return self


class AutomationItem(Item):
    name: str = Field(min_length=1, max_length=120)
    prompt: str = Field(min_length=1, max_length=8000)
    schedule: Schedule
    tools: list[ToolName] | None = Field(None, max_length=60)


class ScriptItem(Item):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field("", max_length=2000)
    file: PackagePath
    tools: list[ToolName] = Field(default_factory=list, max_length=60)
    hosts: list[HostName] = Field(default_factory=list, max_length=20)
    secrets: list[SecretName] = Field(default_factory=list, max_length=20)
    think_tools: list[ToolName] = Field(default_factory=list, max_length=30)
    schedule: Schedule | Literal["manual"] = "manual"


class McpServerItem(Item):
    name: str = Field(min_length=1, max_length=60)
    transport: Literal["http", "sse", "stdio"]
    url: str | None = Field(None, max_length=1000)
    command: str | None = Field(None, max_length=500)
    args: list[Annotated[str, StringConstraints(max_length=500)]] = Field(
        default_factory=list, max_length=100
    )
    header_names: list[Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9-]{1,60}$")]] = Field(
        default_factory=list, max_length=50
    )
    env_names: list[Annotated[str, StringConstraints(pattern=r"^[A-Za-z_][A-Za-z0-9_]{0,59}$")]] = (
        Field(default_factory=list, max_length=50)
    )


class ProfileItem(Item):
    name: str = Field(min_length=1, max_length=100)
    description: str = Field("", max_length=500)
    instructions: str = Field("", max_length=50_000)
    icon: IconName | None = None
    skills: list[ItemId] = Field(default_factory=list, max_length=MAX_ITEMS)


class SkillItem(Item):
    name: str = Field(min_length=1, max_length=100)
    description: str = Field(min_length=1, max_length=500)
    file: PackagePath
    icon: IconName | None = None
    hint: str = Field("", max_length=120)
    user_invocable: bool = True
    model_invocable: bool = True


class ThemeAppearance(Strict):
    """The part of Settings > Appearance a theme may set (no uploads)."""

    mode: Literal["light", "dark", "system"] | None = None
    accent: str | None = Field(None, pattern=HEX_COLOUR)
    tint: str | None = Field(None, pattern=HEX_COLOUR)
    tint_strength: int | None = Field(None, ge=0, le=100)
    ui_font: str | None = Field(None, pattern=UI_FONTS)
    code_font: str | None = Field(None, pattern=CODE_FONTS)
    glass: bool | None = None
    glass_strength: int | None = Field(None, ge=0, le=100)
    background: Literal["none", "gradient"] | None = None


class ThemeItem(Item):
    name: str = Field(min_length=1, max_length=60)
    appearance: ThemeAppearance


class OpenPage(Strict):
    type: Literal["openPage"]
    page: ItemId


class RunScript(Strict):
    type: Literal["runScript"]
    script: ItemId
    input: Any = None


class NewFromTemplate(Strict):
    type: Literal["newFromTemplate"]
    template: ItemId


class SendToUi(Strict):
    """Delivers `anemo.on('command', {event})` to one of the plugin's own open frames."""

    type: Literal["sendToUi"]
    ui: ItemId
    event: str = Field(min_length=1, max_length=40, pattern=EVENT_PATTERN)


CommandAction = Annotated[
    OpenPage | RunScript | NewFromTemplate | SendToUi, Field(discriminator="type")
]


class CommandItem(Item):
    title: str = Field(min_length=1, max_length=80)
    icon: IconName | None = None
    keywords: list[Annotated[str, StringConstraints(min_length=1, max_length=40)]] = Field(
        default_factory=list, max_length=10
    )
    action: CommandAction


# A Home widget's size in the slots of Home's grid: [columns, rows], each 1 to 3.
WidgetSize = Annotated[list[Annotated[int, Field(ge=1, le=3)]], Field(min_length=2, max_length=2)]


class WidgetSizes(Strict):
    """How big a `home.widget` may be on Home (columns × rows of the usual grid)."""

    min: WidgetSize = Field(default_factory=lambda: [1, 1])
    default: WidgetSize = Field(default_factory=lambda: [1, 1])
    max: WidgetSize = Field(default_factory=lambda: [3, 3])

    @model_validator(mode="after")
    def _ordered(self) -> "WidgetSizes":
        for i, side in enumerate(("columns", "rows")):
            if not self.min[i] <= self.default[i] <= self.max[i]:
                raise ValueError(f"the {side} must be min ≤ default ≤ max")
        return self


class UiItem(Item):
    slot: Literal[
        "object.panel",
        "page",
        "settings",
        "chat.block",
        "overlay",
        "code.panel",
        "home.widget",
        "island",
    ]
    objects: list[ObjectKind] | None = Field(None, min_length=1, max_length=3)
    title: str | None = Field(None, min_length=1, max_length=60)
    icon: IconName | None = None
    # Every slot draws a frame from its entry, except an island activity, whose entry (the
    # view shown when the Island is opened on it) is optional.
    entry: PackagePath | None = None
    height: int | None = Field(None, ge=40, le=800)
    fence: str | None = Field(None, pattern=FENCE_PATTERN)
    sizes: WidgetSizes | None = None


class SecretItem(Strict):
    """A key the user gives the plugin after install (spec 27 §3): stored encrypted, named
    in requests as {{secret:NAME}} and put in by the server, never shown to a frame."""

    name: SecretName
    label: str = Field(min_length=1, max_length=80)
    help: str = Field("", max_length=500)
    # Whether {{secret:NAME}} may also go into a request's query string (some APIs take a
    # key as ?key=...); headers only otherwise.
    allow_in_query: bool = False


OAUTH_PRESETS: dict[str, dict[str, str]] = {
    "discord": {
        "authorize_url": "https://discord.com/oauth2/authorize",
        "token_url": "https://discord.com/api/oauth2/token",
        "revoke_url": "https://discord.com/api/oauth2/token/revoke",
    },
    "google": {
        "authorize_url": "https://accounts.google.com/o/oauth2/v2/auth",
        "token_url": "https://oauth2.googleapis.com/token",
        "revoke_url": "https://oauth2.googleapis.com/revoke",
    },
    "github": {
        "authorize_url": "https://github.com/login/oauth/authorize",
        "token_url": "https://github.com/login/oauth/access_token",
    },
    "spotify": {
        "authorize_url": "https://accounts.spotify.com/authorize",
        "token_url": "https://accounts.spotify.com/api/token",
    },
}
HttpsUrl = Annotated[str, StringConstraints(min_length=9, max_length=500, pattern=r"^https://")]
Scope = Annotated[str, StringConstraints(min_length=1, max_length=200, pattern=r"^[!#-\[\]-~]+$")]


class OAuthItem(Item):
    """An OAuth 2 connection the user makes from the plugin's settings (spec 27 §5): Anemo
    gets the callback, keeps the tokens encrypted and refreshes them; {{oauth:<id>}} names
    the access token in a request. The client id (and secret) are secrets of the plugin."""

    provider: Literal["generic", "discord", "google", "github", "spotify"] = "generic"
    authorize_url: HttpsUrl | None = None
    token_url: HttpsUrl | None = None
    revoke_url: HttpsUrl | None = None
    scopes: list[Scope] = Field(default_factory=list, max_length=30)
    client_id_secret: SecretName
    client_secret_secret: SecretName | None = None
    pkce: bool = True

    def urls(self) -> tuple[str, str, str | None]:
        """(authorize, token, revoke): the manifest's, or the provider preset's."""
        preset = OAUTH_PRESETS.get(self.provider, {})
        return (
            self.authorize_url or preset.get("authorize_url", ""),
            self.token_url or preset.get("token_url", ""),
            self.revoke_url or preset.get("revoke_url"),
        )


class TriggerItem(Item):
    """Runs one of the plugin's scripts when something happens (spec 27 §4): an event of
    the trigger engine (spec 16), or a signed request to the plugin's webhook address. The
    script gets the event as `input.event` (a webhook's body is untrusted data); for a
    webhook, what the script returns (JSON, at most 4 KB) is the response body."""

    event: str | None = Field(None, min_length=1, max_length=60)
    webhook: bool = False
    filter: dict[str, Any] = Field(default_factory=dict, max_length=10)
    script: ItemId
    max_per_hour: int = Field(60, ge=1, le=120)


MAX_TOOL_NAME = 64  # providers limit tool names to 64 of [a-zA-Z0-9_-]
MAX_SCHEMA_CHARS = 8000


def agent_tool_name(plugin_id: str, name: str) -> str:
    """The name an agent calls a plugin's tool by: plugin__<id with . as _>__<name>
    (artem.ruter, next_departures -> plugin__artem_ruter__next_departures). Plugin ids have
    no underscores, so two plugins never map to the same name."""
    return f"plugin__{plugin_id.replace('.', '_')}__{name}"


class ToolItem(Strict):
    """An agent tool implemented by one of the plugin's scripts (spec 27 §6): the agent's
    arguments are the script's `input.input`, what it returns is the tool's result (data
    for the model, never instructions). Checked by the policy engine with its `risk`."""

    name: str = Field(min_length=1, max_length=40, pattern=r"^[a-z][a-z0-9_]{0,39}$")
    description: str = Field(min_length=1, max_length=1000)
    input_schema: dict[str, Any] = Field(default_factory=lambda: {"type": "object"})
    script: ItemId
    risk: Literal["safe", "moderate", "dangerous"] = "moderate"


class Contributes(Strict):
    properties: list[PropertyItem] = Field(default_factory=list, max_length=MAX_ITEMS)
    views: list[ViewItem] = Field(default_factory=list, max_length=MAX_ITEMS)
    templates: list[TemplateItem] = Field(default_factory=list, max_length=MAX_ITEMS)
    automations: list[AutomationItem] = Field(default_factory=list, max_length=MAX_ITEMS)
    scripts: list[ScriptItem] = Field(default_factory=list, max_length=MAX_ITEMS)
    mcp_servers: list[McpServerItem] = Field(default_factory=list, max_length=10)
    profiles: list[ProfileItem] = Field(default_factory=list, max_length=MAX_ITEMS)
    skills: list[SkillItem] = Field(default_factory=list, max_length=MAX_ITEMS)
    themes: list[ThemeItem] = Field(default_factory=list, max_length=MAX_ITEMS)
    commands: list[CommandItem] = Field(default_factory=list, max_length=MAX_ITEMS)
    ui: list[UiItem] = Field(default_factory=list, max_length=MAX_ITEMS)
    oauth: list[OAuthItem] = Field(default_factory=list, max_length=5)
    triggers: list[TriggerItem] = Field(default_factory=list, max_length=10)
    tools: list[ToolItem] = Field(default_factory=list, max_length=20)


class Manifest(Strict):
    manifest_version: Literal[1]
    id: str = Field(min_length=3, max_length=64, pattern=ID_PATTERN)
    version: str = Field(max_length=40, pattern=VERSION_PATTERN)
    name: str = Field(min_length=1, max_length=40)
    description: str = Field(min_length=1, max_length=200)
    author: Author
    license: str | None = Field(None, max_length=100, pattern=r"^[A-Za-z0-9.+() -]+$")
    icon: PackagePath | None = None
    readme: PackagePath | None = None
    permissions: list[
        Annotated[str, StringConstraints(max_length=300, pattern=PERMISSION_PATTERN)]
    ] = Field(default_factory=list, max_length=50)
    contributes: Contributes = Field(default_factory=Contributes)
    secrets: list[SecretItem] = Field(default_factory=list, max_length=20)

    def as_json(self) -> dict[str, Any]:
        """The manifest as stored (camelCase, defaults left out)."""
        data: dict[str, Any] = self.model_dump(mode="json", by_alias=True, exclude_none=True)
        return data
