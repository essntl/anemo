"""Unit tests for the Antigravity ACP adapter (session ledger, ToS one-shot refusal, errors)."""

import pytest

from app.providers.adapters import antigravity
from app.providers.adapters.antigravity import AntigravityAdapter, plan, runner_effort
from app.providers.antigravity_models import default_models, merge_discovered
from app.providers.base import (
    ChatRequest,
    Done,
    ImageBlock,
    Message,
    ProviderConfig,
    ProviderError,
    ReasoningDelta,
    TextBlock,
    TextDelta,
    ToolCall,
    ToolResultBlock,
    ToolSpec,
    ToolUseBlock,
    Usage,
)
from tests.fake_agy_runner import FakeAgyRunner, call, say


def _adapter() -> AntigravityAdapter:
    return AntigravityAdapter(ProviderConfig(type="antigravity", base_url=None, api_key=None))


def _req(
    messages: list[Message],
    *,
    session_key: str | None = "conv:1:agent",
    model: str = "gemini-4-neon-high",
    system: str = "You are Anemo.",
    tools: list[ToolSpec] | None = None,
) -> ChatRequest:
    return ChatRequest(
        model=model,
        messages=messages,
        system=system,
        tools=tools or [],
        session_key=session_key,
    )


async def test_stateless_oneshot_is_refused(monkeypatch):
    FakeAgyRunner().install(monkeypatch, memory_store=True)
    with pytest.raises(ProviderError) as exc:
        async for _ in _adapter().stream_chat(_req([Message.user("Title this")], session_key=None)):
            pass
    assert not exc.value.retryable
    assert "session" in str(exc.value).lower()


async def test_embed_and_transcribe_are_refused():
    adapter = _adapter()
    with pytest.raises(ProviderError) as exc1:
        await adapter.embed("gemini-4-neon-high", ["hi"])
    assert not exc1.value.retryable
    with pytest.raises(ProviderError) as exc2:
        await adapter.transcribe("gemini-4-neon-high", b"abc", filename="a.wav", content_type="wav")
    assert not exc2.value.retryable


async def test_multi_turn_session_sends_delta_and_tracks_usage(monkeypatch):
    fake = FakeAgyRunner()
    fake.install(monkeypatch, memory_store=True)
    fake.replies.append([{"type": "thinking", "text": "hmm"}, *say("hello")])
    fake.replies.append(say("second"))

    m1 = Message.user("first")
    events1 = [e async for e in _adapter().stream_chat(_req([m1]))]
    assert any(isinstance(e, ReasoningDelta) and e.text == "hmm" for e in events1)
    assert any(isinstance(e, TextDelta) and e.text == "hello" for e in events1)
    assert any(isinstance(e, Usage) and e.input_tokens == 120 for e in events1)
    assert any(isinstance(e, Done) and e.stop_reason == "end" for e in events1)
    assert fake.bodies[0]["agy_session_id"] is None

    m2 = Message(role="assistant", content=[TextBlock(text="hello")])
    m3 = Message.user("follow up")
    events2 = [e async for e in _adapter().stream_chat(_req([m1, m2, m3]))]
    assert any(isinstance(e, TextDelta) and e.text == "second" for e in events2)
    assert fake.bodies[1]["agy_session_id"] in fake.sessions
    assert fake.bodies[1]["input"] == {
        "type": "message",
        "content": [{"type": "text", "text": "follow up"}],
    }


async def test_tool_call_and_results_including_image(monkeypatch):
    fake = FakeAgyRunner()
    fake.install(monkeypatch, memory_store=True)
    fake.replies.append([call("read_file", "c1", path="a.txt")])
    fake.replies.append(say("done"))

    u1 = Message.user("read a.txt")
    evs1 = [e async for e in _adapter().stream_chat(_req([u1]))]
    assert any(isinstance(e, ToolCall) and e.id == "c1" and e.name == "read_file" for e in evs1)
    assert any(isinstance(e, Done) and e.stop_reason == "tool_use" for e in evs1)

    a1 = Message(role="assistant", content=[ToolUseBlock(id="c1", name="read_file", input={})])
    r1 = Message(
        role="user",
        content=[
            ToolResultBlock(tool_use_id="c1", content="file contents"),
            ImageBlock(media_type="image/png", data="AAAA"),
        ],
    )
    evs2 = [e async for e in _adapter().stream_chat(_req([u1, a1, r1]))]
    assert any(isinstance(e, TextDelta) and e.text == "done" for e in evs2)
    sent = fake.bodies[1]["input"]
    assert sent["type"] == "tool_results"
    assert sent["results"][0]["tool_use_id"] == "c1"
    assert sent["results"][0]["content"][1]["type"] == "image"


async def test_edited_history_starts_new_session_cleanly(monkeypatch):
    fake = FakeAgyRunner()
    fake.install(monkeypatch, memory_store=True)
    fake.replies.append(say("a1"))
    fake.replies.append(say("a2"))

    m1 = Message.user("first")
    _ = [e async for e in _adapter().stream_chat(_req([m1]))]
    first_sid = fake.bodies[0]["agy_session_id"]
    assert first_sid is None

    # Edit first user message -> starts a fresh session rather than mutating history
    edited = Message.user("first edited")
    _ = [e async for e in _adapter().stream_chat(_req([edited]))]
    assert fake.bodies[1]["agy_session_id"] is None
    assert fake.bodies[1]["input"]["content"] == [{"type": "text", "text": "first edited"}]


async def test_resume_failed_retries_once_with_new_session(monkeypatch):
    fake = FakeAgyRunner()
    mem = fake.install(monkeypatch, memory_store=True)
    assert mem is not None
    mem.rows["conv:1:agent"] = {
        "v": antigravity.STATE_VERSION,
        "agy_session_id": "stale-sid",
        "model": "gemini-4-neon-high",
        "system_hash": antigravity._hash("You are Anemo."),
        "ledger": [{"r": "u", "fp": antigravity._fp([TextBlock(text="old")]), "n": 1}],
    }
    fake.fail_starts.append(
        {"type": "error", "kind": "resume_failed", "retryable": False, "message": "not found"}
    )
    fake.replies.append(say("recovered"))

    msgs = [Message.user("old"), Message.user("new")]
    evs = [e async for e in _adapter().stream_chat(_req(msgs))]
    assert any(isinstance(e, TextDelta) and e.text == "recovered" for e in evs)
    assert len(fake.bodies) == 2
    assert fake.bodies[0]["agy_session_id"] == "stale-sid"
    assert fake.bodies[1]["agy_session_id"] is None


async def test_quota_error_is_non_retryable_429(monkeypatch):
    fake = FakeAgyRunner()
    fake.install(monkeypatch, memory_store=True)
    fake.fail_next = {
        "type": "error",
        "kind": "usage_limit",
        "retryable": True,  # adapter must force non-retryable for usage_limit
        "message": "Individual quota reached",
    }
    with pytest.raises(ProviderError) as exc:
        async for _ in _adapter().stream_chat(_req([Message.user("hi")])):
            pass
    assert exc.value.status == 429
    assert not exc.value.retryable


def test_effort_and_models_helpers():
    assert runner_effort("off") == "low"
    assert runner_effort("high") == "high"
    assert runner_effort(None) is None
    defaults = default_models()
    assert any(m.model_key == "gemini-4-neon-high" for m in defaults)
    merged = merge_discovered(
        [
            {"model_key": "gemini-4-neon-high", "display_name": "Gemini 4 Neon (High)"},
            {"model_key": "gemini-future-1", "display_name": "Gemini Future"},
        ]
    )
    assert [m.model_key for m in merged] == ["gemini-4-neon-high", "gemini-future-1"]
    assert merged[1].context_window == 1_000_000
    assert plan({}, _req([Message.user("hi")])).new_session is True
