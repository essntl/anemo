"""The fixed way every Antigravity CLI process is started.

Everything here is deliberate: Antigravity must act as a model only, under the
user's own Google AI subscription (ToS §6 compliance). It gets an allowlisted
environment (never API keys, ADC, Vertex/GCP credentials or Anemo secrets),
restricted tool permissions (no shell, file write, URL execution or credential
reads — while preserving Antigravity's built-in web search via read_url(*)),
and an isolated per-session workspace carrying Anemo's system prompt and loopback
MCP bridge config.
"""

import hashlib
import json
import logging
import os
from pathlib import Path
from typing import Any

log = logging.getLogger("agy-runner")

# Per-session scratch workspaces live here (on the /tmp tmpfs in production).
WORK_ROOT = os.environ.get("RUNNER_WORK_ROOT", "/tmp/agy-work")  # noqa: S108

# HOME holds ~/.gemini/ (the agy-config volume, mounted in this container only).
# The runner never reads, copies or logs antigravity-oauth-token.
HOME = os.environ.get("HOME", "/home/agy")
XDG_CACHE_HOME = os.environ.get("XDG_CACHE_HOME", "/tmp/agy-cache")  # noqa: S108
XDG_CONFIG_HOME = os.environ.get("XDG_CONFIG_HOME", "/tmp/agy-config")  # noqa: S108
XDG_DATA_HOME = os.environ.get("XDG_DATA_HOME", "/tmp/agy-data")  # noqa: S108

# The CLI wrapper (cli_exec.py) that strips the environment to ALLOWED_ENV before
# exec'ing the pinned Antigravity binary.
CLI_PATH = os.environ.get("RUNNER_CLI_PATH", "/usr/local/bin/agy")

# How long an idle ACP process stays warm after its turn before eviction.
IDLE_S = float(os.environ.get("RUNNER_IDLE_S", "900"))

# Loopback Streamable HTTP MCP bridge settings.
MCP_HOST = os.environ.get("RUNNER_MCP_HOST", "127.0.0.1")
MCP_PORT = int(os.environ.get("RUNNER_MCP_PORT", "7201"))

# Short batch window to collect parallel MCP tool calls from the same model step.
TOOL_BATCH_S = float(os.environ.get("RUNNER_TOOL_BATCH_S", "0.05"))

BRIDGE_NAME = "anemo"

# Antigravity documents a 24 KB limit per rule file; stay safely under it.
MAX_RULE_BYTES = 23_000

# Environment variables forced on every CLI invocation.
CHILD_ENV: dict[str, str] = {
    "AGY_CLI_DISABLE_AUTO_UPDATE": "true",
    "AGY_CLI_HIDE_LOGO": "true",
}

# What cli_exec.py lets through to the CLI. Anything else in the runner's
# environment is dropped, whatever it is called.
ALLOWED_ENV = frozenset(
    {
        "PATH",
        "HOME",
        "XDG_CACHE_HOME",
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
        "LANG",
        "LC_ALL",
        "TZ",
        "TERM",
        "PWD",
        "TMPDIR",
        *CHILD_ENV,
        # Outbound proxy and CA settings, for networks that need them.
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "NO_PROXY",
        "https_proxy",
        "http_proxy",
        "no_proxy",
        "NODE_EXTRA_CA_CERTS",
        "SSL_CERT_FILE",
    }
)

# Never passed on, even if someone adds them to ALLOWED_ENV: none of these may
# ever switch Antigravity to API/Vertex billing or expose Anemo secrets.
FORBIDDEN_ENV_PREFIXES = (
    "GEMINI_",
    "GOOGLE_",
    "AGY_ADC",
    "AGY_LLM_GATEWAY",
    "ANTHROPIC_",
    "OPENAI_",
    "APP_SECRET",
    "DATABASE_",
    "POSTGRES",
)

# Tool permissions enforced in ~/.gemini/antigravity-cli/settings.json.
# All local shell/file/browser tools are denied inside the container (the user's
# Anemo workspace, files, shell and browser are exposed through the `anemo` MCP
# bridge and governed by Anemo's PolicyEngine), while `read_url(*)` stays allowed
# so Antigravity keeps its built-in web lookup capability.
REQUIRED_DENY: tuple[str, ...] = (
    "command(*)",
    "write_file(*)",
    "read_file(*)",
    "execute_url(*)",
    "download_url(*)",
)
REQUIRED_ALLOW: tuple[str, ...] = (
    f"mcp({BRIDGE_NAME}/*)",
    "read_url(*)",
)


def child_env(source: dict[str, str]) -> dict[str, str]:
    """The CLI's environment: allowlisted names only, forbidden prefixes never."""
    env = {
        k: v
        for k, v in source.items()
        if k in ALLOWED_ENV and not k.upper().startswith(FORBIDDEN_ENV_PREFIXES)
    }
    env.update(CHILD_ENV)
    env.setdefault("PATH", "/usr/local/bin:/usr/bin:/bin")
    env.setdefault("LANG", "C.UTF-8")
    env.setdefault("HOME", HOME)
    env.setdefault("XDG_CACHE_HOME", XDG_CACHE_HOME)
    env.setdefault("XDG_CONFIG_HOME", XDG_CONFIG_HOME)
    env.setdefault("XDG_DATA_HOME", XDG_DATA_HOME)
    return env


def _merge_unique(existing: Any, required: tuple[str, ...]) -> list[str]:
    items = [x for x in existing if isinstance(x, str)] if isinstance(existing, list) else []
    seen = set(items)
    for req in required:
        if req not in seen:
            items.append(req)
            seen.add(req)
    return items


def _atomic_write(path: Path, text: str, mode: int | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp.{os.getpid()}")
    tmp.write_text(text, encoding="utf-8")
    if mode is not None:
        tmp.chmod(mode)
    tmp.replace(path)


def ensure_settings(home: Path, work_root: Path) -> Path:
    """Safely merge Anemo's guardrails into <home>/.gemini/antigravity-cli/settings.json.

    Preserves existing user keys (such as useG1Credits), defaults useG1Credits to
    False, locks toolPermission to request-review, adds work_root to
    trustedWorkspaces, enforces deny/allow lists (keeping read_url(*) allowed),
    and strips modelProvider and gcp so billing can never switch away from the
    user's subscription. Never reads, logs or touches antigravity-oauth-token.
    """
    settings_path = home / ".gemini" / "antigravity-cli" / "settings.json"
    data: dict[str, Any] = {}
    if settings_path.is_file():
        try:
            loaded = json.loads(settings_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                data = loaded
            else:
                log.warning("settings.json was not a JSON object; resetting managed settings")
        except (OSError, ValueError):
            log.warning("settings.json could not be parsed; resetting managed settings")

    data.setdefault("useG1Credits", False)
    data["toolPermission"] = "request-review"
    data["trustedWorkspaces"] = _merge_unique(data.get("trustedWorkspaces"), (str(work_root),))

    raw_perms = data.get("permissions")
    perms: dict[str, Any] = dict(raw_perms) if isinstance(raw_perms, dict) else {}
    perms["deny"] = _merge_unique(perms.get("deny"), REQUIRED_DENY)
    perms["allow"] = _merge_unique(perms.get("allow"), REQUIRED_ALLOW)
    data["permissions"] = perms

    # Never allow provider overrides or GCP/Vertex config to linger.
    data.pop("modelProvider", None)
    data.pop("gcp", None)

    _atomic_write(settings_path, json.dumps(data, indent=2, sort_keys=True) + "\n", mode=0o600)
    return settings_path


def _split_long_line(line: str, max_bytes: int) -> list[str]:
    """Split a single line that exceeds max_bytes on UTF-8 character boundaries."""
    chunks: list[str] = []
    buf: list[str] = []
    size = 0
    for ch in line:
        ch_bytes = len(ch.encode("utf-8"))
        if size + ch_bytes > max_bytes and buf:
            chunks.append("".join(buf))
            buf = [ch]
            size = ch_bytes
        else:
            buf.append(ch)
            size += ch_bytes
    if buf:
        chunks.append("".join(buf))
    return chunks


def _split_rule_chunks(text: str, max_bytes: int = MAX_RULE_BYTES) -> list[str]:
    """Split text on line boundaries so every chunk is <= max_bytes UTF-8 bytes."""
    chunks: list[str] = []
    current: list[str] = []
    current_bytes = 0
    for line in text.splitlines(keepends=True):
        line_bytes = len(line.encode("utf-8"))
        if line_bytes > max_bytes:
            if current:
                chunks.append("".join(current))
                current = []
                current_bytes = 0
            chunks.extend(_split_long_line(line, max_bytes))
            continue
        if current_bytes + line_bytes > max_bytes and current:
            chunks.append("".join(current))
            current = [line]
            current_bytes = line_bytes
        else:
            current.append(line)
            current_bytes += line_bytes
    if current:
        chunks.append("".join(current))
    return chunks


def _remove_stale_chunks(rules_dir: Path, keep: set[str]) -> None:
    if not rules_dir.is_dir():
        return
    for old in rules_dir.glob("anemo-*.md"):
        if old.name not in keep:
            old.unlink(missing_ok=True)


WORKSPACE_MCP_NOTE = (
    "Workspace note: This directory is an empty session scratch folder, not the user's "
    "Anemo workspace. Use the `anemo` MCP server tools (e.g. `mcp_anemo_*`) to inspect or "
    "modify the user's Anemo workspace, files, documents, tasks, calendar, memory, settings, "
    "devices, or shell rather than local filesystem or terminal tools.\n\n"
    "Link format: Never use `file://` links — this chat runs in the Anemo web app, where "
    "`file://` links do not work. Link Anemo items with app paths instead: "
    "`[Title](/documents/<id>)` (using the `/documents/<id>` link returned by document tools, "
    "or `/documents/<folder>/<name>.md`), `[name](/files?path=<workspace-relative-path>)` "
    "for other workspace files, `[Title](/tasks?task=<id>)` for tasks, "
    "`[Title](/calendar?event=<id>)` for events, and `[Title](/c/<id>)` for chats.\n\n"
)


def prepare_workspace(
    work_root: Path,
    session_key: str,
    system: str,
    mcp_url: str,
    tools: list[dict[str, Any]],
) -> Path:
    """Create and populate the isolated per-session workspace directory."""
    slug = hashlib.sha256(session_key.encode("utf-8")).hexdigest()[:16]
    workspace = work_root / slug
    agents_dir = workspace / ".agents"
    rules_dir = agents_dir / "rules"
    agents_dir.mkdir(parents=True, exist_ok=True)

    full_system = f"{WORKSPACE_MCP_NOTE}{system}" if (tools and system) else (
        WORKSPACE_MCP_NOTE.strip() if tools else system
    )

    agents_md = workspace / "AGENTS.md"
    if not full_system:
        agents_md.unlink(missing_ok=True)
        _remove_stale_chunks(rules_dir, set())
    elif len(full_system.encode("utf-8")) <= MAX_RULE_BYTES:
        _atomic_write(agents_md, full_system)
        _remove_stale_chunks(rules_dir, set())
    else:
        agents_md.unlink(missing_ok=True)
        rules_dir.mkdir(parents=True, exist_ok=True)
        chunks = _split_rule_chunks(full_system, MAX_RULE_BYTES)
        written: set[str] = set()
        for idx, chunk in enumerate(chunks, start=1):
            name = f"anemo-{idx:02d}.md"
            _atomic_write(rules_dir / name, chunk)
            written.add(name)
        _remove_stale_chunks(rules_dir, written)

    # ACP receives mcpServers directly in session/new & session/resume; keep a matching
    # .agents/mcp_config.json using agy's serverUrl schema as a fallback/inspection copy.
    if tools:
        mcp_config: dict[str, Any] = {
            "mcpServers": {
                BRIDGE_NAME: {
                    "disabled": False,
                    "serverUrl": mcp_url,
                }
            }
        }
    else:
        mcp_config = {"mcpServers": {}}
    _atomic_write(agents_dir / "mcp_config.json", json.dumps(mcp_config, indent=2, sort_keys=True) + "\n")
    return workspace
