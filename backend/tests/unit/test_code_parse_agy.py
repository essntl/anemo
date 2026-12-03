"""Unit tests for Antigravity stream-json and `agy usage` parsing."""

from app.features.code_sessions import limits, parse, parse_agy


def test_kind_and_init_pullouts():
    ev = {
        "event": "init",
        "conversation_id": "conv-agy-1",
        "init": {"cwd": "/work/proj", "model": "gemini-4-neon-high", "tools": ["run_command"]},
    }
    assert parse_agy.is_agy_event(ev)
    assert parse.kind(ev) == "system"
    pulled = parse.pull_outs(ev)
    assert pulled.session_id == "conv-agy-1"
    assert pulled.model == "gemini-4-neon-high"


def test_step_update_branch_and_pr_url():
    user_ev = {
        "event": "step_update",
        "step_update": {"conversation_id": "conv-agy-1", "step_type": "user_input"},
    }
    assert parse.kind(user_ev) == "user"

    tool_ev = {
        "event": "step_update",
        "step_update": {
            "conversation_id": "conv-agy-1",
            "step_index": 2,
            "state": "DONE",
            "step_type": "tool",
            "tool_name": "run_command",
            "tool_info": {
                "name": "run_command",
                "parameters": {"CommandLine": "git checkout -b feat/agy-branch"},
                "output": "Switched to a new branch 'feat/agy-branch'\nhttps://github.com/essntl/anemo/pull/42",
            },
        },
    }
    assert parse.kind(tool_ev) == "assistant"
    pulled = parse.pull_outs(tool_ev)
    assert pulled.branch == "feat/agy-branch"
    assert pulled.pr_url == "https://github.com/essntl/anemo/pull/42"


def test_result_success_and_tokens():
    ev = {
        "event": "result",
        "result": {
            "conversation_id": "conv-agy-1",
            "status": "SUCCESS",
            "response": "All tests pass.",
            "duration_seconds": 4.25,
            "num_turns": 2,
            "usage": {
                "input_tokens": 1200,
                "output_tokens": 300,
                "thinking_tokens": 80,
                "cache_read_tokens": 900,
                "total_tokens": 1500,
            },
        },
    }
    assert parse.kind(ev) == "result"
    pulled = parse.pull_outs(ev)
    assert pulled.result is not None
    assert not pulled.result.failed
    assert pulled.result.duration_ms == 4250
    assert pulled.result.num_turns == 2
    assert pulled.result.text == "All tests pass."
    assert pulled.result.tokens is not None
    assert pulled.result.tokens.as_json() == {
        "input": 1200,
        "output": 300,
        "cache_read": 900,
        "cache_creation": 0,
        "requests": 2,
    }


def test_result_quota_limit_detection():
    ev = {
        "event": "result",
        "result": {
            "conversation_id": "conv-agy-2",
            "status": "ERROR",
            "response": "",
            "error": "429 RESOURCE_EXHAUSTED: Individual quota reached.",
            "duration_seconds": 0.5,
            "num_turns": 1,
        },
    }
    assert limits.is_limit_result(ev)
    pulled = parse.pull_outs(ev)
    assert pulled.result is not None
    assert pulled.result.failed and pulled.result.limit_hit


def test_parse_agy_usage_json():
    raw = """{
      "command": {
        "data": {
          "groups": [
            {
              "id": "gemini",
              "name": "Gemini",
              "buckets": [
                {
                  "id": "gemini-5h",
                  "name": "5-hour",
                  "window": "5h",
                  "remaining_fraction": 0.65,
                  "reset_time": "2026-12-03T18:00:00Z"
                },
                {
                  "id": "gemini-weekly",
                  "name": "Weekly",
                  "window": "weekly",
                  "remaining_fraction": 0.05,
                  "reset_time": "2026-12-10T00:00:00Z"
                }
              ]
            }
          ]
        }
      }
    }"""
    rl = parse_agy.parse_agy_usage(raw)
    assert rl is not None
    assert rl.limit_type == "gemini-weekly"
    assert rl.status == "allowed_warning"
    by_name = {w.name: w for w in rl.windows}
    assert by_name["gemini-5h"].utilization == 0.35
    assert by_name["gemini-weekly"].utilization == 0.95
    assert parse_agy.parse_agy_usage("not json") is None
