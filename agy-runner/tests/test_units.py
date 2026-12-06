"""Unit tests that need no live server: allowlisted env, settings.json merging,
workspace AGENTS.md chunking & mcp_config.json, error classification, and CLI
output parsers (`parse_models`, `parse_usage`, `parse_version`)."""

import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

import app
import launch
from acp_client import (
    _is_allowed_permission,
    _select_allow_outcome,
    _select_deny_outcome,
    extract_usage,
)
from mcp_bridge import PROXY_TOOL_NAME, build_listed_tools, to_mcp_content
from sessions import _resolve_effort_option, classify_error, render_gone

ROOT = Path(__file__).resolve().parents[1]


# -- environment allowlist & cli_exec.py ---------------------------------------


def test_child_env_is_an_allowlist_and_blocks_forbidden_prefixes() -> None:
    source = {
        "PATH": "/usr/bin:/bin",
        "HOME": "/home/agy",
        "LANG": "C.UTF-8",
        "HTTPS_PROXY": "http://proxy.local:8080",
        "GEMINI_API_KEY": "decoy-gemini",
        "GOOGLE_API_KEY": "decoy-google",
        "GOOGLE_APPLICATION_CREDENTIALS": "/tmp/adc.json",
        "AGY_ADC_CREDENTIALS": "decoy-adc",
        "AGY_LLM_GATEWAY_URL": "http://gateway.invalid",
        "ANTHROPIC_API_KEY": "sk-ant-decoy",
        "OPENAI_API_KEY": "sk-openai-decoy",
        "APP_SECRET_KEY": "decoy-app-secret",
        "DATABASE_URL": "postgresql://decoy",
        "POSTGRES_PASSWORD": "decoy-pg",
        "RUNNER_TOKEN": "runner-secret-token",
        "UNRELATED_VAR": "drop-me",
    }
    env = launch.child_env(source)
    assert env["PATH"] == "/usr/bin:/bin"
    assert env["HOME"] == "/home/agy"
    assert env["HTTPS_PROXY"] == "http://proxy.local:8080"
    for key, value in launch.CHILD_ENV.items():
        assert env[key] == value

    kept = {"PATH", "HOME", "LANG", "HTTPS_PROXY"}
    for key in source:
        if key not in kept:
            assert key not in env, f"{key} should not pass through"


def test_forbidden_prefixes_win_over_allowlist(monkeypatch) -> None:
    forced = {
        "GEMINI_API_KEY",
        "GOOGLE_CLOUD_PROJECT",
        "AGY_ADC_MODE",
        "AGY_LLM_GATEWAY_HOST",
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "APP_SECRET_KEY",
        "DATABASE_URL",
        "POSTGRES_USER",
    }
    monkeypatch.setattr(launch, "ALLOWED_ENV", launch.ALLOWED_ENV | forced)
    env = launch.child_env({k: "forbidden" for k in forced})
    for k in forced:
        assert k not in env, k


def test_cli_exec_wrapper_strips_forbidden_env(tmp_path: Path) -> None:
    dump_path = tmp_path / "env.json"
    fake_bin = tmp_path / "dump_env.py"
    fake_bin.write_text(
        f"#!{sys.executable}\n"
        "import json, os, pathlib\n"
        f"pathlib.Path({str(dump_path)!r}).write_text(json.dumps(dict(os.environ)))\n",
        encoding="utf-8",
    )
    fake_bin.chmod(0o755)
    proc_env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "HOME": str(tmp_path / "home"),
        "XDG_CACHE_HOME": str(tmp_path / "xdg-cache"),
        "XDG_CONFIG_HOME": str(tmp_path / "xdg-config"),
        "XDG_DATA_HOME": str(tmp_path / "xdg-data"),
        "AGY_REAL_CLI": str(fake_bin),
        "GEMINI_API_KEY": "must-strip",
        "GOOGLE_APPLICATION_CREDENTIALS": "/must/strip",
        "AGY_LLM_GATEWAY": "http://must-strip",
        "RUNNER_TOKEN": "must-strip",
    }
    res = subprocess.run(  # noqa: S603
        [sys.executable, "-IB", str(ROOT / "runnerd" / "cli_exec.py"), "--version"],
        env=proc_env,
        check=False,
        capture_output=True,
        text=True,
    )
    assert res.returncode == 0, res.stderr
    dumped = json.loads(dump_path.read_text(encoding="utf-8"))
    for forbidden in ("GEMINI_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "AGY_LLM_GATEWAY", "RUNNER_TOKEN", "AGY_REAL_CLI"):
        assert forbidden not in dumped
    assert dumped["AGY_CLI_DISABLE_AUTO_UPDATE"] == "true"
    assert dumped["AGY_CLI_HIDE_LOGO"] == "true"
    assert (tmp_path / "xdg-cache").is_dir()


# -- ensure_settings -----------------------------------------------------------


def test_ensure_settings_defaults_and_never_touches_oauth_token(tmp_path: Path) -> None:
    home = tmp_path / "home"
    work_root = tmp_path / "work"
    cli_dir = home / ".gemini" / "antigravity-cli"
    cli_dir.mkdir(parents=True)
    token_file = cli_dir / "antigravity-oauth-token"
    token_file.write_text("DO-NOT-READ-OR-TOUCH", encoding="utf-8")
    token_file.chmod(0o600)
    before_stat = token_file.stat()

    path = launch.ensure_settings(home, work_root)
    assert path == cli_dir / "settings.json"
    data = json.loads(path.read_text(encoding="utf-8"))

    assert data["useG1Credits"] is False
    assert data["toolPermission"] == "request-review"
    assert str(work_root) in data["trustedWorkspaces"]
    assert "modelProvider" not in data
    assert "gcp" not in data

    deny = data["permissions"]["deny"]
    for item in (
        "command(*)",
        "write_file(*)",
        "read_file(*)",
        "execute_url(*)",
        "download_url(*)",
    ):
        assert item in deny
    # Crucial: Antigravity keeps its built-in web search via read_url(*).
    assert "read_url(*)" not in deny

    allow = data["permissions"]["allow"]
    assert "mcp(anemo/*)" in allow
    assert "read_url(*)" in allow

    # OAuth token file is completely untouched.
    after_stat = token_file.stat()
    assert token_file.read_text(encoding="utf-8") == "DO-NOT-READ-OR-TOUCH"
    assert after_stat.st_mtime_ns == before_stat.st_mtime_ns


def test_ensure_settings_preserves_user_keys_and_strips_provider_overrides(tmp_path: Path) -> None:
    home = tmp_path / "home"
    work_root = tmp_path / "work"
    settings_path = home / ".gemini" / "antigravity-cli" / "settings.json"
    settings_path.parent.mkdir(parents=True)
    settings_path.write_text(
        json.dumps(
            {
                "useG1Credits": True,
                "theme": "dark",
                "toolPermission": "auto-approve",
                "trustedWorkspaces": ["/existing/ws"],
                "permissions": {
                    "deny": ["custom_deny(*)", "command(*)"],
                    "allow": ["custom_allow(*)"],
                },
                "modelProvider": "vertex",
                "gcp": {"project": "should-be-stripped"},
            }
        ),
        encoding="utf-8",
    )

    launch.ensure_settings(home, work_root)
    data = json.loads(settings_path.read_text(encoding="utf-8"))
    assert data["useG1Credits"] is True
    assert data["theme"] == "dark"
    assert data["toolPermission"] == "request-review"
    assert data["trustedWorkspaces"] == ["/existing/ws", str(work_root)]
    assert "custom_deny(*)" in data["permissions"]["deny"]
    assert data["permissions"]["deny"].count("command(*)") == 1
    assert "custom_allow(*)" in data["permissions"]["allow"]
    assert "mcp(anemo/*)" in data["permissions"]["allow"]
    assert "read_url(*)" in data["permissions"]["allow"]
    assert "modelProvider" not in data
    assert "gcp" not in data


# -- prepare_workspace ---------------------------------------------------------


def test_prepare_workspace_short_system_and_mcp_config(tmp_path: Path) -> None:
    tools = [
        {"name": "read_file", "description": "Read file", "input_schema": {"type": "object"}},
        {"name": "search", "description": "Search", "input_schema": {"type": "object"}},
    ]
    ws = launch.prepare_workspace(
        tmp_path, "conv:1:agent", "You are Anemo.", "http://127.0.0.1:7201/mcp/sec", tools
    )
    expected_slug = hashlib.sha256(b"conv:1:agent").hexdigest()[:16]
    assert ws == tmp_path / expected_slug
    agents_text = (ws / "AGENTS.md").read_text(encoding="utf-8")
    assert launch.WORKSPACE_MCP_NOTE in agents_text
    assert "Never use `file://` links" in agents_text
    assert "/documents/<id>" in agents_text
    assert "/files?path=" in agents_text
    assert agents_text.endswith("You are Anemo.")
    assert not list((ws / ".agents" / "rules").glob("anemo-*.md"))

    mcp_cfg = json.loads((ws / ".agents" / "mcp_config.json").read_text(encoding="utf-8"))
    assert mcp_cfg == {
        "mcpServers": {
            "anemo": {
                "disabled": False,
                "serverUrl": "http://127.0.0.1:7201/mcp/sec",
            }
        }
    }

    # Empty tools list -> mcpServers: {} and raw system prompt without MCP note
    launch.prepare_workspace(tmp_path, "conv:1:agent", "Short.", "http://127.0.0.1:7201/mcp/sec", [])
    assert (ws / "AGENTS.md").read_text(encoding="utf-8") == "Short."
    mcp_empty = json.loads((ws / ".agents" / "mcp_config.json").read_text(encoding="utf-8"))
    assert mcp_empty == {"mcpServers": {}}


def test_prepare_workspace_splits_large_system_prompt_and_cleans_stale_chunks(tmp_path: Path) -> None:
    line = "Rule line with unicode café 1234567890.\n"
    # Build > 50 KB prompt (should split into 3 chunks <= 23,000 bytes each).
    large_system = line * 1400
    assert len(large_system.encode("utf-8")) > 50_000

    ws = launch.prepare_workspace(tmp_path, "conv:big", large_system, "http://127.0.0.1:7201/mcp/x", [])
    assert not (ws / "AGENTS.md").exists()
    chunks = sorted((ws / ".agents" / "rules").glob("anemo-*.md"))
    assert [c.name for c in chunks] == [f"anemo-{i:02d}.md" for i in range(1, len(chunks) + 1)]
    assert len(chunks) >= 3
    reconstructed = ""
    for c in chunks:
        raw = c.read_bytes()
        assert len(raw) <= launch.MAX_RULE_BYTES
        reconstructed += raw.decode("utf-8")
    assert reconstructed == large_system

    # Shrink to 2 chunks -> stale anemo-03.md must be removed.
    medium_system = line * 700
    assert 23_000 < len(medium_system.encode("utf-8")) < 46_000
    launch.prepare_workspace(tmp_path, "conv:big", medium_system, "http://127.0.0.1:7201/mcp/x", [])
    med_chunks = sorted((ws / ".agents" / "rules").glob("anemo-*.md"))
    assert [c.name for c in med_chunks] == ["anemo-01.md", "anemo-02.md"]
    assert "".join(c.read_text(encoding="utf-8") for c in med_chunks) == medium_system

    # Shrink below 23 KB -> AGENTS.md written and all chunk files deleted.
    launch.prepare_workspace(tmp_path, "conv:big", "Small again.", "http://127.0.0.1:7201/mcp/x", [])
    assert (ws / "AGENTS.md").read_text(encoding="utf-8") == "Small again."
    assert not list((ws / ".agents" / "rules").glob("anemo-*.md"))

    # Single giant unbroken line > 23 KB still splits safely on UTF-8 boundaries.
    giant_line = "é" * 15_000  # 30,000 UTF-8 bytes with no newline
    launch.prepare_workspace(tmp_path, "conv:big", giant_line, "http://127.0.0.1:7201/mcp/x", [])
    giant_chunks = sorted((ws / ".agents" / "rules").glob("anemo-*.md"))
    assert len(giant_chunks) == 2
    assert all(len(c.read_bytes()) <= launch.MAX_RULE_BYTES for c in giant_chunks)
    assert "".join(c.read_text(encoding="utf-8") for c in giant_chunks) == giant_line


# -- classify_error ------------------------------------------------------------


def test_classify_error_categories() -> None:
    for msg in (
        "You have exceeded your weekly quota",
        "RESOURCE_EXHAUSTED: individual quota reached",
        "HTTP 429 too many requests",
        "Insufficient credits balance",
        "Monthly spend-cap exceeded",
    ):
        err = classify_error(msg)
        assert err.kind == "usage_limit" and not err.retryable, msg

    for msg, code in (
        ("Authentication required", -32000),
        ("Error -32000", None),
        ("Authentication expired, re-authenticate", None),
        ("Please sign in to continue", None),
        ("User is not logged in", None),
    ):
        err = classify_error(msg, code)
        assert err.kind == "auth" and not err.retryable, (msg, code)
        assert "docker compose exec -it agy-runner agy acp --login" in str(err)

    for msg in (
        "Transient rate limit hit",
        "HTTP 503 service unavailable",
        "Model is overloaded",
        "Backend temporarily unavailable",
    ):
        err = classify_error(msg)
        assert err.kind == "rate_limit" and err.retryable, msg

    for msg in (
        "Model foo is not recognized as a known model",
        "Invalid model requested",
    ):
        err = classify_error(msg)
        assert err.kind == "invalid" and not err.retryable, msg

    for msg, code in (
        ("Session xyz not found", -32002),
        ("Error -32002", None),
        ("Conversation not found", None),
    ):
        err = classify_error(msg, code)
        assert err.kind == "resume_failed" and not err.retryable, (msg, code)

    unknown = classify_error("Something completely unexpected")
    assert unknown.kind == "unknown" and unknown.retryable


# -- parsers & helpers ---------------------------------------------------------


def test_parse_models_formats() -> None:
    raw = (
        "\x1b[2mFetching available models...\x1b[0m\n"
        "Available models:\n"
        "MODEL                 DISPLAY NAME\n"
        "------------------------------------\n"
        "* gemini-2.5-pro      Gemini 2.5 Pro\n"
        "  gemini-2.5-flash\tGemini 2.5 Flash\n"
        "  claude-sonnet-4-5   Claude Sonnet 4.5 (Thinking)\n"
        "  gemini-2.5-pro      Duplicate ignored\n"
    )
    parsed = app.parse_models(raw)
    assert parsed == [
        {"model_key": "gemini-2.5-pro", "display_name": "Gemini 2.5 Pro"},
        {"model_key": "gemini-2.5-flash", "display_name": "Gemini 2.5 Flash"},
        {"model_key": "claude-sonnet-4-5", "display_name": "Claude Sonnet 4.5 (Thinking)"},
    ]


def test_parse_usage_variants() -> None:
    nested = json.dumps({"command": {"data": {"groups": [{"name": "pro", "remainingPercent": 80}]}}})
    assert app.parse_usage(0, nested) == (True, {"groups": [{"name": "pro", "remainingPercent": 80}]})

    top_level = json.dumps({"groups": [{"name": "flash", "remainingPercent": 100}]})
    assert app.parse_usage(0, top_level) == (True, {"groups": [{"name": "flash", "remainingPercent": 100}]})

    assert app.parse_usage(1, "Error: Please sign in") == (False, None)
    assert app.parse_usage(0, "not json at all") == (False, None)
    assert app.parse_usage(0, json.dumps({"error": "unauthenticated"})) == (False, None)
    assert app.parse_usage(0, json.dumps({"status": "ok"})) == (True, None)


def test_parse_version() -> None:
    assert app.parse_version("1.5.23\n") == "1.5.23"
    assert app.parse_version("agy 1.5.23 (build 4790387785728000)\n") == "1.5.23"
    assert app.parse_version("") is None


def test_misc_helpers() -> None:
    mcp_blocks = to_mcp_content(
        [
            {"type": "text", "text": "ok"},
            {"type": "image", "data": "QUFB", "media_type": "image/png"},
        ]
    )
    assert mcp_blocks == [
        {"type": "text", "text": "ok"},
        {"type": "image", "data": "QUFB", "mimeType": "image/png"},
    ]

    assert extract_usage({"_meta": {"usage": {"inputTokens": 10, "outputTokens": 5, "thoughtTokens": 3, "cachedReadTokens": 2}}}) == {
        "input_tokens": 10,
        "output_tokens": 5,
        "reasoning_tokens": 3,
        "cached_tokens": 2,
    }

    assert _select_deny_outcome([
        {"optionId": "allow", "kind": "allow_once"},
        {"optionId": "deny", "kind": "reject_once"},
    ]) == {"outcome": {"outcome": "selected", "optionId": "deny"}}
    assert _select_deny_outcome([{"optionId": "allow", "kind": "allow_once"}]) == {
        "outcome": {"outcome": "cancelled"}
    }

    cfg_opts = [
        {"id": "thought_level", "category": "thought_level", "options": [{"value": "low"}, {"value": "high"}]}
    ]
    assert _resolve_effort_option(cfg_opts, "max") == ("thought_level", "high")
    assert _resolve_effort_option(cfg_opts, "low") == ("thought_level", "low")

    gone_text = render_gone([{"tool_use_id": "agy_1", "name": "read_file", "content": [{"type": "text", "text": "hi"}]}])
    assert "Result of read_file (agy_1):\nhi" in gone_text


def test_permission_filtering_and_tool_budget_proxy() -> None:
    allowed = frozenset({"list_tasks", "create_schedule", PROXY_TOOL_NAME})
    # Anemo MCP tools and read_url fetch are allowed; built-in shell/file/browser tools are denied.
    assert _is_allowed_permission({"toolCall": {"title": "mcp_anemo_list_tasks", "kind": "other"}}, allowed)
    assert _is_allowed_permission({"toolCall": {"title": "list_tasks", "kind": "other"}}, allowed)
    assert _is_allowed_permission({"toolCall": {"title": "read_url https://example.com", "kind": "fetch"}}, allowed)
    assert not _is_allowed_permission({"toolCall": {"title": "Run shell command", "kind": "execute"}}, allowed)
    assert not _is_allowed_permission({"toolCall": {"title": "Read /etc/passwd", "kind": "read"}}, allowed)
    assert not _is_allowed_permission({"toolCall": {"title": "mcp_anemo_list_tasks", "kind": "execute"}}, allowed)
    assert not _is_allowed_permission({"toolCall": {"title": "execute_url https://example.com", "kind": "fetch"}}, allowed)
    assert _select_allow_outcome([
        {"optionId": "deny_1", "kind": "reject_once"},
        {"optionId": "allow_1", "kind": "allow_once"},
    ]) == {"outcome": {"outcome": "selected", "optionId": "allow_1"}}

    # Under budget -> all tools listed directly.
    small = [{"name": f"t{i}", "description": "short", "input_schema": {"type": "object"}} for i in range(4)]
    listed_small, by_name_small = build_listed_tools(small, budget_bytes=10_000)
    assert len(listed_small) == 4 and len(by_name_small) == 4
    assert all(t["name"] != PROXY_TOOL_NAME for t in listed_small)

    # Over budget -> smallest tools stay direct, largest move behind PROXY_TOOL_NAME.
    big = [
        {"name": f"small_{i}", "description": "s", "input_schema": {"type": "object"}} for i in range(10)
    ] + [
        {"name": f"giant_{i}", "description": "x" * 1500, "input_schema": {"type": "object"}} for i in range(5)
    ]
    listed_big, by_name_big = build_listed_tools(big, budget_bytes=4_000)
    names = [t["name"] for t in listed_big]
    assert PROXY_TOOL_NAME in names
    assert "small_0" in names
    proxy = next(t for t in listed_big if t["name"] == PROXY_TOOL_NAME)
    overflow_enum = proxy["inputSchema"]["properties"]["name"]["enum"]
    assert "giant_4" in overflow_enum and len(overflow_enum) >= 4
    assert len(by_name_big) == 15
    assert len(json.dumps(listed_big, separators=(",", ":")).encode("utf-8")) <= 6_000
