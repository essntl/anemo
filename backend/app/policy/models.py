"""Permission policy data model.

A policy is a list of rules over *capabilities* (strings like "fs.write" or
"mcp.github.create_issue"). Tools describe what they are about to do as
Actions; the engine (policy/engine.py) turns each Action into allow / ask / deny.
"""

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

Decision = Literal["allow", "ask", "deny"]
Risk = Literal["safe", "moderate", "dangerous"]


class Scope(BaseModel):
    """Restricts a rule to workspace roots (top-level folders). "*" means any."""

    roots: list[str] = Field(default_factory=lambda: ["*"])


class Rule(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    cap: str = Field(description='Capability or pattern: "fs.write", "fs.*", "mcp.github.*"')
    decision: Decision
    # The rule's decision only applies inside this scope; outside it `else` applies.
    scope: Scope | None = None
    # Risk levels for which `else` applies instead of `decision`.
    unless_risk: list[Risk] = Field(default_factory=list)
    else_: Decision = Field("ask", alias="else")


class Limits(BaseModel):
    max_steps: int = Field(25, ge=1, le=500)
    max_tool_calls: int = Field(100, ge=1, le=5000)
    max_runtime_s: int = Field(1800, ge=10, le=86_400)
    # Longest a single shell command may run before it is stopped.
    max_shell_timeout_s: int = Field(600, ge=10, le=3600)
    # Stop when the run's model costs reach this (only counts calls with a known cost).
    max_cost_usd: float | None = Field(None, ge=0, le=10_000)
    # Stop when the run's tokens (input, cached included, plus output; sub-agents'
    # included) reach this. None: no limit (an automation's own cap sets it).
    max_tokens: int | None = Field(None, ge=1000, le=100_000_000)
    # Stop when this many tool calls in a row failed or were blocked.
    max_consecutive_errors: int = Field(5, ge=1, le=100)
    # How deep sub-agents may nest: 1 = an agent may start sub-agents, but those may
    # not start their own. (Whether sub-agents are allowed at all is a permission.)
    max_subagent_depth: int = Field(1, ge=0, le=3)


class Policy(BaseModel):
    name: str
    default: Decision = "ask"
    rules: list[Rule] = Field(default_factory=list)
    limits: Limits = Field(default_factory=Limits)


class Action(BaseModel):
    """One thing a tool call would do, computed by deterministic code (never the model)."""

    capability: str
    resource: str | None = None  # workspace-relative path, URL, ... when relevant
    risk: Risk = "safe"
    summary: str = ""  # human-readable, shown in approvals and history
    outside_workspace: bool = False  # path resolved outside the workspace: always denied
    # Set when something outside the policy forbids the action outright (e.g. the
    # folder is hidden from agents). Always denied, with this as the reason.
    blocked: str | None = None
    # Set by code for actions the user always wants to see first, whatever the policy
    # says (e.g. a click or typing in the user's own browser): "allow" becomes "ask", and
    # an earlier "allow for this run" doesn't skip it. A deny stays a deny.
    always_ask: str | None = None
    # Set by code for actions that reach other people (a message, an email, a request
    # that changes something on another server, a shell with network). In automation
    # runs these are asked about every time, unless that automation allows the tool
    # (see engine.evaluate's `ask_contacts`).
    contacts_people: bool = False
    # One item of a call that changes many things at once (update_tasks, update_events):
    # what changes on it, and the reference of the object (e.g. /tasks?task=<id>), so the
    # approval can list every item. The call's summary is on its first action; the items'
    # own actions have none, so the summary stays one line however many items there are.
    item: str | None = None
    ref: str | None = None
    # The device's permission profile as one more layer (docs/specs/25-device-permission-
    # profiles.md §3), set by the computer tools: None when the profile leaves it to the
    # policy (Trusted (legacy)). An `ask` from it is never skipped by a run grant.
    device_decision: Decision | None = None
    device_reason: str | None = None
    # For an approval of a command on a computer (spec 25 §6.2): the device, the analysis'
    # rule and effects, the folder "This folder" and "The next hour" would cover, and which
    # of the buttons may be offered. Shown by the approval card; never used to decide.
    device: dict[str, Any] | None = None


class Grant(BaseModel):
    """An "allow for this run" approval: turns later `ask`s for the same kind of action
    into `allow` (never overrides a deny or the ceiling)."""

    capability: str
    resource_prefix: str | None = None


class Evaluation(BaseModel):
    decision: Decision
    reason: str
    rule: str | None = None
