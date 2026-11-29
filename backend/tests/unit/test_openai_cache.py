"""Prompt caching in the OpenAI-compatible adapter: Claude models on OpenRouter get cache
markers (they are cached only with them), OpenAI gets a prompt_cache_key that is the same
for requests with the same start, and cache writes are reported."""

from types import SimpleNamespace

from app.providers.adapters.openai_chat import OpenAIChatAdapter, _usage, is_claude
from app.providers.base import ChatRequest, Message, ProviderConfig, ToolSpec

SCHEMA = {"type": "object", "properties": {}}


def adapter(kind: str) -> OpenAIChatAdapter:
    return OpenAIChatAdapter(ProviderConfig(type=kind, base_url=None, api_key="k"))


def request(model: str, **extra) -> ChatRequest:
    return ChatRequest(
        model=model,
        system="You are Anemo.",
        tools=[ToolSpec(name="read_file", description="Read", input_schema=SCHEMA)],
        messages=[Message.user("check the bookings")],
        **extra,
    )


def test_claude_on_openrouter_gets_a_marker_on_the_system_prompt_and_the_end():
    params = adapter("openrouter")._params(request("anthropic/claude-sonnet-5.5"), True)
    system = params["messages"][0]
    assert system["role"] == "system"
    assert system["content"] == [
        {"type": "text", "text": "You are Anemo.", "cache_control": {"type": "ephemeral"}}
    ]
    # The automatic marker for the end of the conversation (moves forward as it grows).
    assert params["extra_body"]["cache_control"] == {"type": "ephemeral"}
    assert params["messages"][1] == {"role": "user", "content": "check the bookings"}


def test_claude_on_openrouter_takes_the_hour_for_an_hourly_automation():
    req = request("anthropic/claude-sonnet-5.5", cache_ttl="1h")
    params = adapter("openrouter")._params(req, True)
    marker = params["messages"][0]["content"][0]["cache_control"]
    assert marker == {"type": "ephemeral", "ttl": "1h"}
    assert params["extra_body"]["cache_control"] == {"type": "ephemeral"}  # 1h comes first


def test_other_models_on_openrouter_are_left_as_they_were():
    """OpenAI, Gemini, DeepSeek, Grok... are cached by the provider without markers."""
    params = adapter("openrouter")._params(request("openai/gpt-5.5"), True)
    assert params["messages"][0] == {"role": "system", "content": "You are Anemo."}
    assert "cache_control" not in params["extra_body"]
    assert "prompt_cache_key" not in params


def test_openai_gets_the_same_cache_key_for_the_same_start():
    a = adapter("openai")._params(request("gpt-5.5"), True)["prompt_cache_key"]
    other_message = request("gpt-5.5")
    other_message.messages = [Message.user("something else")]
    b = adapter("openai")._params(other_message, True)["prompt_cache_key"]
    assert a == b and a.startswith("anemo-")
    changed = request("gpt-5.5")
    changed.system = "Another prompt."
    assert adapter("openai")._params(changed, True)["prompt_cache_key"] != a


def test_local_servers_get_no_new_parameters():
    params = adapter("openai_compatible")._params(request("llama3"), True)
    assert "prompt_cache_key" not in params and "extra_body" not in params
    assert params["messages"][0] == {"role": "system", "content": "You are Anemo."}


def test_is_claude():
    assert is_claude("anthropic/claude-opus-5.5") and is_claude("~anthropic/claude-sonnet-latest")
    assert not is_claude("openai/gpt-5.5") and not is_claude("claude-opus-5-5")


def test_usage_reports_cache_reads_and_writes():
    u = SimpleNamespace(
        prompt_tokens=1000,
        completion_tokens=20,
        completion_tokens_details=None,
        prompt_tokens_details=SimpleNamespace(cached_tokens=800, cache_write_tokens=150),
        model_extra={"cost": 0.001},
    )
    usage = _usage(u)
    assert usage.input_tokens == 1000 and usage.cached_tokens == 800
    assert usage.cache_creation_tokens == 150 and usage.cost_usd == 0.001
    plain = _usage(SimpleNamespace(prompt_tokens=5, completion_tokens=1, model_extra={}))
    assert plain.cached_tokens is None and plain.cache_creation_tokens is None
