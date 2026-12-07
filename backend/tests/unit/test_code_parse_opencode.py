"""Unit tests for OpenCode CLI event and model list parsing (parse_opencode.py)."""

from decimal import Decimal
from types import SimpleNamespace

from app.features.code_sessions import parse, parse_opencode


def test_is_opencode_event_and_kind() -> None:
    assert parse_opencode.is_opencode_event({"type": "step_start"}) is True
    assert parse_opencode.is_opencode_event({"type": "tool_use"}) is True
    assert parse_opencode.is_opencode_event({"type": "assistant"}) is False
    assert parse_opencode.is_opencode_event({"event": "init"}) is False

    assert parse.kind({"type": "step_start", "sessionID": "ses_1"}) == "system"
    assert parse.kind({"type": "reasoning", "part": {"text": "hmm"}}) == "assistant"
    assert parse.kind({"type": "text", "part": {"text": "hi"}}) == "assistant"
    assert parse.kind({"type": "tool_use", "part": {"tool": "bash"}}) == "assistant"
    assert parse.kind({"type": "step_finish", "part": {"reason": "tool-calls"}}) == "assistant"
    assert parse.kind({"type": "step_finish", "part": {"reason": "stop"}}) == "result"
    assert parse.kind({"type": "error", "error": {"name": "APIError"}}) == "result"
    assert parse.kind({"type": "retry"}) == "other"


def test_pull_outs_and_incremental_step_accumulation() -> None:
    job = SimpleNamespace(
        num_turns=None,
        result_text=None,
        tokens=None,
        cost_usd=None,
        result_subtype=None,
        is_error=False,
    )

    p1 = parse.pull_outs(
        {
            "type": "tool_use",
            "sessionID": "ses_123_abc",
            "part": {
                "callID": "call_1",
                "tool": "bash",
                "state": {
                    "status": "completed",
                    "input": {"command": "git checkout -b feat/opencode"},
                    "output": "Switched to a new branch 'feat/opencode'\n"
                    "https://github.com/essntl/anemo/pull/205",
                },
            },
        }
    )
    assert p1.session_id == "ses_123_abc"
    assert p1.branch == "feat/opencode"
    assert p1.pr_url == "https://github.com/essntl/anemo/pull/205"

    p2 = parse.pull_outs(
        {
            "type": "step_finish",
            "sessionID": "ses_123_abc",
            "part": {
                "reason": "tool-calls",
                "cost": 0.0125,
                "tokens": {
                    "input": 1000,
                    "output": 200,
                    "reasoning": 50,
                    "cache": {"read": 400, "write": 100},
                },
            },
        }
    )
    parse_opencode.apply_step_pullouts(job, p2)  # type: ignore[arg-type]
    assert job.num_turns == 1
    assert job.cost_usd == Decimal("0.0125")
    assert job.tokens == {
        "input": 1000,
        "output": 250,
        "cache_read": 400,
        "cache_creation": 100,
        "requests": 1,
    }
    assert job.result_subtype is None

    p3 = parse.pull_outs(
        {
            "type": "text",
            "sessionID": "ses_123_abc",
            "part": {"text": "All tests pass now."},
        }
    )
    parse_opencode.apply_step_pullouts(job, p3)  # type: ignore[arg-type]
    assert job.result_text == "All tests pass now."

    p4 = parse.pull_outs(
        {
            "type": "step_finish",
            "sessionID": "ses_123_abc",
            "part": {
                "reason": "stop",
                "cost": 0.0075,
                "tokens": {
                    "input": 500,
                    "output": 100,
                    "cache": {"read": 800, "write": 0},
                },
            },
        }
    )
    parse_opencode.apply_step_pullouts(job, p4)  # type: ignore[arg-type]
    assert job.num_turns == 2
    assert job.cost_usd == Decimal("0.0200")
    assert job.tokens == {
        "input": 1500,
        "output": 350,
        "cache_read": 1200,
        "cache_creation": 100,
        "requests": 2,
    }
    assert job.result_subtype == "success"
    assert job.is_error is False


def test_pull_outs_error_and_rate_limit() -> None:
    pulled = parse.pull_outs(
        {
            "type": "error",
            "sessionID": "ses_err",
            "error": {
                "name": "APIError",
                "data": {"message": "Rate limit exceeded", "statusCode": 429},
            },
        }
    )
    assert pulled.session_id == "ses_err"
    assert pulled.result is not None
    assert pulled.result.is_error is True
    assert pulled.result.failed is True
    assert pulled.result.limit_hit is True
    assert pulled.result.text == "Rate limit exceeded"
    assert pulled.result.subtype == "apierror"


def test_parse_opencode_models_and_format() -> None:
    raw = (
        "\x1b[32mollama/qwen3-coder:30b\x1b[0m\n"
        "lmstudio/deepseek-r1-distill  (loaded)\n"
        "openai/gpt-5.2\n"
        "openrouter/anthropic/claude-sonnet-4.5\n"
        "ollama/qwen3-coder:30b\n"
        "not-a-model-line\n"
        "\n"
    )
    ids = parse_opencode.parse_opencode_models(raw)
    assert ids == [
        "ollama/qwen3-coder:30b",
        "lmstudio/deepseek-r1-distill",
        "openai/gpt-5.2",
        "openrouter/anthropic/claude-sonnet-4.5",
    ]
    ollama = parse_opencode.format_device_model(ids[0])
    assert ollama.provider == "Ollama"
    assert ollama.label == "qwen3-coder:30b"
    assert ollama.local is True
    assert ollama.source == "opencode"

    openai = parse_opencode.format_device_model(ids[2])
    assert openai.provider == "OpenAI"
    assert openai.local is False
