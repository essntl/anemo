import uuid

from app.features.settings.sections import ModelDefaults
from app.features.usage.service import estimate_cost
from app.providers.adapters.anthropic import to_anthropic_messages
from app.providers.adapters.openai_chat import to_openai_messages
from app.providers.base import (
    Message,
    ReasoningBlock,
    TextBlock,
    ToolResultBlock,
    ToolUseBlock,
    Usage,
)
from app.providers.catalog import anthropic_uses_adaptive_thinking, guess_capabilities
from app.providers.router import RouteRequest, candidate_ids


def test_capability_guesses():
    assert guess_capabilities("claude-opus-5-5")["reasoning"]
    assert guess_capabilities("claude-haiku-4-5")["tools"]
    assert not guess_capabilities("claude-haiku-4-5")["reasoning"]
    assert guess_capabilities("anthropic/claude-sonnet-5-5")["vision"]
    emb = guess_capabilities("text-embedding-3-small")
    assert emb["embeddings"] and not emb["chat"]
    assert guess_capabilities("qwen2.5:7b")["tools"]


def test_speech_to_text_models_are_their_own_kind():
    for key in ("whisper-1", "gpt-4o-transcribe", "gpt-4o-mini-transcribe", "whisper-large-v3"):
        caps = guess_capabilities(key)
        assert caps["transcription"], key
        # Not chat models, even though gpt-4o-* matches the chat rules first.
        assert not caps["chat"] and not caps["tools"] and not caps["vision"], key
    assert not guess_capabilities("gpt-4o")["transcription"]
    assert not guess_capabilities("gpt-4o-mini-tts")["transcription"]


def test_adaptive_thinking_detection():
    assert anthropic_uses_adaptive_thinking("claude-opus-5-5")
    assert anthropic_uses_adaptive_thinking("claude-sonnet-4-6")
    assert not anthropic_uses_adaptive_thinking("claude-haiku-4-5")
    assert not anthropic_uses_adaptive_thinking("claude-sonnet-4-5")


def test_route_candidates_order_and_dedupe():
    a, b, c = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    d = ModelDefaults(chat=a, title=b, fallbacks={"title": [c], "chat": [a]})
    assert candidate_ids(RouteRequest(task="title"), d) == [b, c, a]
    assert candidate_ids(RouteRequest(task="agent"), d) == [a]
    assert candidate_ids(RouteRequest(task="chat", explicit_model_id=c), d) == [c, a]
    # Embeddings never silently fall back to a chat model.
    assert candidate_ids(RouteRequest(task="embeddings"), d) == []
    # Nor does speech to text; the dictation clean-up does use the chat model.
    assert candidate_ids(RouteRequest(task="transcription"), d) == []
    assert candidate_ids(RouteRequest(task="dictation"), d) == [a]


def test_small_background_tasks_take_the_background_model_before_the_chat_model():
    chat, small, title = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    d = ModelDefaults(chat=chat, background=small)
    for task in ("memory", "summarization", "title"):
        assert candidate_ids(RouteRequest(task=task), d) == [small, chat]  # type: ignore[arg-type]
    # A model set for the task itself still comes first; other tasks are unchanged.
    assert candidate_ids(RouteRequest(task="title"), d.model_copy(update={"title": title})) == [
        title,
        small,
        chat,
    ]
    assert candidate_ids(RouteRequest(task="agent"), d) == [chat]
    assert candidate_ids(RouteRequest(task="inline"), d) == [chat]


def _tool_conversation() -> list[Message]:
    return [
        Message.user("list files"),
        Message(
            role="assistant",
            content=[
                ReasoningBlock(text="thinking", provider="anthropic", signature="sig"),
                ReasoningBlock(text="other vendor", provider="openrouter"),
                TextBlock(text="Let me check."),
                ToolUseBlock(id="t1", name="fs_list", input={"path": "."}),
            ],
        ),
        Message(role="user", content=[ToolResultBlock(tool_use_id="t1", content="a.txt")]),
    ]


def test_openai_conversion_uses_tool_role_messages():
    out = to_openai_messages("be brief", _tool_conversation())
    assert out[0] == {"role": "system", "content": "be brief"}
    assert out[2]["tool_calls"][0]["function"]["name"] == "fs_list"
    assert out[3] == {"role": "tool", "tool_call_id": "t1", "content": "a.txt"}
    assert all(m.get("content") != "thinking" for m in out)


def test_anthropic_conversion_keeps_only_signed_own_reasoning():
    out = to_anthropic_messages(_tool_conversation())
    assistant = out[1]["content"]
    assert assistant[0] == {"type": "thinking", "thinking": "thinking", "signature": "sig"}
    assert [b["type"] for b in assistant] == ["thinking", "text", "tool_use"]
    assert out[2]["content"][0]["type"] == "tool_result"


def test_cost_estimate():
    u = Usage(input_tokens=1_000_000, output_tokens=500_000)
    assert estimate_cost(u, {"input_per_mtok": 2.0, "output_per_mtok": 10.0}) == 7.0
    assert estimate_cost(u, None) is None
    assert (
        estimate_cost(
            Usage(input_tokens=None, output_tokens=3), {"input_per_mtok": 1, "output_per_mtok": 1}
        )
        is None
    )


def test_openai_compatible_context_window_and_max_output_extraction():
    from app.providers.adapters.openai_chat import extract_context_window, extract_max_output

    # vLLM
    assert extract_context_window({"id": "qwen", "max_model_len": 131_072}) == 131_072
    # LM Studio: loaded_context_length preferred over max_context_length / context_length
    assert (
        extract_context_window(
            {"id": "qwen", "loaded_context_length": 65_536, "max_context_length": 262_144}
        )
        == 65_536
    )
    assert extract_context_window({"id": "qwen", "context_length": 262_144}) == 262_144
    # llama.cpp server
    assert extract_context_window({"id": "gemma", "meta": {"n_ctx_train": 131_072}}) == 131_072
    # OpenAI / missing / invalid values
    assert extract_context_window({"id": "gpt-4o"}) is None
    assert extract_context_window({"id": "bad", "max_model_len": True}) is None
    assert extract_context_window({"id": "bad", "max_model_len": 0}) is None

    assert extract_max_output({"id": "m", "max_output_tokens": 16_384}) == 16_384
    assert (
        extract_max_output({"id": "m", "top_provider": {"max_completion_tokens": 8_192}}) == 8_192
    )
    assert extract_max_output({"id": "m"}) is None


def test_context_budget_scales_with_compact_at_tokens_when_window_unknown():
    from app.providers.base import ProviderConfig
    from app.providers.router import ResolvedModel
    from app.runtime.agent_common import context_budget

    def _model(window: int | None, compact_at: int | None) -> ResolvedModel:
        return ResolvedModel(
            model_id=uuid.uuid4(),
            provider_id=uuid.uuid4(),
            provider_name="Local",
            provider_type="openai_compatible",
            model_key="local-256k",
            display_name="Local 256k",
            capabilities={"chat": True, "tools": True},
            context_window=window,
            max_output=None,
            pricing=None,
            provider_options={},
            config=ProviderConfig(type="openai_compatible", base_url=None, api_key=None),
            compact_at_tokens=compact_at,
        )

    # Unknown window + no override still uses conservative 32k assumption -> 21,600 budget.
    assert context_budget(_model(None, None)) == 21_600
    # Unknown window + per-model compact_at_tokens=160k expands budget so trim_to_budget
    # does not truncate history before compaction fires.
    assert context_budget(_model(None, 160_000)) > 160_000
    # Explicit 256k context window gives a large budget directly.
    assert context_budget(_model(262_144, None)) > 200_000
