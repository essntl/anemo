"""Adapter for the OpenAI Chat Completions API and everything compatible with it:
OpenAI, OpenRouter, Ollama, vLLM, LM Studio, llama.cpp server, ...

Reasoning effort goes to OpenAI (`reasoning_effort`) and OpenRouter (`reasoning.effort`)
only; other servers differ too much to guess. Low, medium and high are the levels every
reasoning model there accepts, so "off" is sent as low and "max" as high.

Prompt caching: OpenAI caches long prompt prefixes by itself; a `prompt_cache_key` (the
same for requests that start with the same system prompt and tools) sends them to the
same cache. OpenRouter caches most models by itself too, but Claude models there only
with markers, as on Anthropic's own API: one on the system prompt (it covers the tools
before it, the stable start of every request) and the automatic one on the end of the
conversation (top-level `cache_control`).
"""

import hashlib
import json
import logging
from collections.abc import AsyncIterator
from typing import Any

import httpx
import openai

from app.providers.base import (
    ChatRequest,
    DiscoveredModel,
    Done,
    EmbedResult,
    ImageBlock,
    Message,
    ProviderConfig,
    ProviderError,
    ProviderEvent,
    ReasoningBlock,
    ReasoningComplete,
    ReasoningDelta,
    ReasoningEffort,
    StopReason,
    TextBlock,
    TextDelta,
    ToolCall,
    ToolResultBlock,
    ToolUseBlock,
    TranscriptionResult,
    Usage,
)
from app.providers.catalog import guess_capabilities

log = logging.getLogger(__name__)

OPENAI_EFFORT: dict[ReasoningEffort, str] = {
    "off": "low",
    "low": "low",
    "medium": "medium",
    "high": "high",
    "max": "high",
}

_FINISH: dict[str, StopReason] = {
    "stop": "end",
    "tool_calls": "tool_use",
    "function_call": "tool_use",
    "length": "max_tokens",
    "content_filter": "refusal",
}


def to_openai_messages(system: str | None, messages: list[Message]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    if system:
        out.append({"role": "system", "content": system})
    for msg in messages:
        if msg.role == "user":
            parts: list[dict[str, Any]] = []
            for block in msg.content:
                if isinstance(block, ToolResultBlock):
                    # Tool results are separate "tool" role messages in this API.
                    out.append(
                        {
                            "role": "tool",
                            "tool_call_id": block.tool_use_id,
                            "content": block.content,
                        }
                    )
                elif isinstance(block, TextBlock):
                    parts.append({"type": "text", "text": block.text})
                elif isinstance(block, ImageBlock):
                    parts.append(
                        {
                            "type": "image_url",
                            "image_url": {"url": f"data:{block.media_type};base64,{block.data}"},
                        }
                    )
            if parts:
                if len(parts) == 1 and parts[0]["type"] == "text":
                    out.append({"role": "user", "content": parts[0]["text"]})
                else:
                    out.append({"role": "user", "content": parts})
        else:
            text = "".join(b.text for b in msg.content if isinstance(b, TextBlock))
            calls = [
                {
                    "id": b.id,
                    "type": "function",
                    "function": {"name": b.name, "arguments": json.dumps(b.input)},
                }
                for b in msg.content
                if isinstance(b, ToolUseBlock)
            ]
            entry: dict[str, Any] = {"role": "assistant", "content": text or None}
            if calls:
                entry["tool_calls"] = calls
            out.append(entry)  # ReasoningBlocks are not replayed on this API
    return out


def is_claude(model: str) -> bool:
    """An Anthropic model on OpenRouter ("anthropic/claude-...", "~anthropic/...")."""
    return model.split("/", 1)[0].lstrip("~") == "anthropic"


def mark_system_for_cache(messages: list[dict[str, Any]], ttl: str | None) -> None:
    """A cache marker on the system prompt (OpenRouter's form for Claude models): the
    tools and the system prompt are then read from the cache by later requests."""
    if not messages or messages[0]["role"] != "system":
        return
    marker: dict[str, str] = {"type": "ephemeral"}
    if ttl:
        marker["ttl"] = ttl
    text = messages[0]["content"]
    messages[0]["content"] = [{"type": "text", "text": text, "cache_control": marker}]


def prompt_cache_key(req: ChatRequest) -> str:
    """The same for every request that starts with the same system prompt and tools, so
    OpenAI routes them to the same prompt cache."""
    names = ",".join(t.name for t in req.tools)
    digest = hashlib.sha256(f"{req.system or ''}|{names}".encode()).hexdigest()
    return f"anemo-{digest[:24]}"


def _map_error(exc: Exception) -> ProviderError:
    if isinstance(exc, openai.APIStatusError):
        retryable = exc.status_code == 429 or exc.status_code >= 500
        msg = f"{exc.status_code}: {_short(exc.message)}"
        return ProviderError(msg, retryable=retryable, status=exc.status_code)
    if isinstance(exc, (openai.APIConnectionError, openai.APITimeoutError, httpx.HTTPError)):
        return ProviderError(f"Connection failed: {exc}", retryable=True)
    return ProviderError(str(exc), retryable=False)


def _short(text: str, limit: int = 300) -> str:
    return text if len(text) <= limit else text[:limit] + "…"


class OpenAIChatAdapter:
    def __init__(self, cfg: ProviderConfig) -> None:
        self.cfg = cfg
        self.is_openrouter = cfg.type == "openrouter"
        self.is_openai = cfg.type == "openai"
        headers = dict(cfg.headers)
        if self.is_openrouter:
            headers.setdefault("X-Title", "anemo")
        self.client = openai.AsyncOpenAI(
            base_url=cfg.base_url or None,
            api_key=cfg.api_key or "not-needed",  # local servers often need no key
            default_headers=headers or None,
            timeout=cfg.timeout_s,
            max_retries=0,  # retries/fallbacks are decided by the model router
        )

    def _params(self, req: ChatRequest, with_usage: bool) -> dict[str, Any]:
        params: dict[str, Any] = {
            "model": req.model,
            "messages": to_openai_messages(req.system, req.messages),
            "stream": True,
        }
        if with_usage:
            params["stream_options"] = {"include_usage": True}
        if req.tools:
            params["tools"] = [
                {
                    "type": "function",
                    "function": {
                        "name": t.name,
                        "description": t.description,
                        "parameters": t.input_schema,
                    },
                }
                for t in req.tools
            ]
        if req.max_tokens:
            # OpenAI's newer models only accept max_completion_tokens.
            key = "max_completion_tokens" if self.is_openai else "max_tokens"
            params[key] = req.max_tokens
        extra: dict[str, Any] = {}
        if self.is_openrouter:
            extra["usage"] = {"include": True}  # OpenRouter then reports cost
            if is_claude(req.model):
                mark_system_for_cache(params["messages"], req.cache_ttl)
                extra["cache_control"] = {"type": "ephemeral"}  # the conversation's end
            if req.reasoning:
                extra["reasoning"] = {"effort": OPENAI_EFFORT[req.reasoning_effort or "medium"]}
        elif self.is_openai:
            if req.reasoning and req.reasoning_effort:
                params["reasoning_effort"] = OPENAI_EFFORT[req.reasoning_effort]
            if req.system or req.tools:
                params["prompt_cache_key"] = prompt_cache_key(req)
        if extra:
            params["extra_body"] = extra
        return params

    async def stream_chat(self, req: ChatRequest) -> AsyncIterator[ProviderEvent]:
        try:
            stream = await self.client.chat.completions.create(**self._params(req, True))
        except openai.BadRequestError as exc:
            # Some compatible servers reject stream_options; retry once without it.
            if "stream_options" not in str(exc):
                raise _map_error(exc) from exc
            try:
                stream = await self.client.chat.completions.create(**self._params(req, False))
            except Exception as exc2:  # noqa: BLE001
                raise _map_error(exc2) from exc2
        except Exception as exc:  # noqa: BLE001
            raise _map_error(exc) from exc

        pending: dict[int, dict[str, str]] = {}  # tool calls arrive in fragments, by index
        reasoning_parts: list[str] = []
        finish: StopReason = "end"
        try:
            async for chunk in stream:
                if chunk.usage is not None:
                    yield _usage(chunk.usage)
                if not chunk.choices:
                    continue
                choice = chunk.choices[0]
                delta = choice.delta
                extra = delta.model_extra or {}
                # OpenRouter uses "reasoning"; DeepSeek-style servers use "reasoning_content".
                reasoning = extra.get("reasoning") or extra.get("reasoning_content")
                if isinstance(reasoning, str) and reasoning:
                    reasoning_parts.append(reasoning)
                    yield ReasoningDelta(reasoning)
                if delta.content:
                    yield TextDelta(delta.content)
                for tc in delta.tool_calls or []:
                    slot = pending.setdefault(tc.index, {"id": "", "name": "", "args": ""})
                    if tc.id:
                        slot["id"] = tc.id
                    if tc.function and tc.function.name:
                        slot["name"] += tc.function.name
                    if tc.function and tc.function.arguments:
                        slot["args"] += tc.function.arguments
                if choice.finish_reason:
                    finish = _FINISH.get(choice.finish_reason, "end")
        except Exception as exc:  # noqa: BLE001
            raise _map_error(exc) from exc

        if reasoning_parts:
            yield ReasoningComplete(
                ReasoningBlock(text="".join(reasoning_parts), provider=self.cfg.type)
            )
        for index in sorted(pending):
            slot = pending[index]
            try:
                args = json.loads(slot["args"]) if slot["args"].strip() else {}
                if not isinstance(args, dict):
                    args = None
            except json.JSONDecodeError:
                args = None
            yield ToolCall(
                id=slot["id"] or f"call_{index}",
                name=slot["name"],
                arguments=args,
                raw_arguments=slot["args"],
            )
        if pending and finish == "end":
            finish = "tool_use"
        yield Done(finish)

    async def embed(self, model: str, texts: list[str]) -> EmbedResult:
        try:
            response = await self.client.embeddings.create(model=model, input=texts)
        except Exception as exc:  # noqa: BLE001
            raise _map_error(exc) from exc
        ordered = sorted(response.data, key=lambda d: d.index)
        tokens = response.usage.prompt_tokens if response.usage else None
        return EmbedResult(vectors=[list(d.embedding) for d in ordered], input_tokens=tokens)

    async def transcribe(
        self,
        model: str,
        audio: bytes,
        *,
        filename: str,
        content_type: str,
        language: str | None = None,
        prompt: str | None = None,
    ) -> TranscriptionResult:
        """Speech to text (OpenAI, and servers that offer the same endpoint: Groq,
        faster-whisper, speaches, ...)."""
        params: dict[str, Any] = {"model": model, "file": (filename, audio, content_type)}
        if language:
            params["language"] = language
        if prompt:
            params["prompt"] = prompt
        try:
            response = await self.client.audio.transcriptions.create(**params)
        except Exception as exc:  # noqa: BLE001
            raise _map_error(exc) from exc
        text = response if isinstance(response, str) else getattr(response, "text", "")
        used = getattr(response, "usage", None)
        tokens_in = getattr(used, "input_tokens", None) if used is not None else None
        tokens_out = getattr(used, "output_tokens", None) if used is not None else None
        return TranscriptionResult(
            text=(text or "").strip(),
            input_tokens=tokens_in if isinstance(tokens_in, int) else None,
            output_tokens=tokens_out if isinstance(tokens_out, int) else None,
        )

    async def list_models(self) -> list[DiscoveredModel]:
        if self.is_openrouter:
            return await self._list_openrouter()
        try:
            page = await self.client.models.list()
        except Exception as exc:  # noqa: BLE001
            raise _map_error(exc) from exc
        return [
            DiscoveredModel(
                model_key=m.id,
                capabilities=guess_capabilities(m.id),
                context_window=extract_context_window(m),
                max_output=extract_max_output(m),
            )
            for m in page.data
        ]

    async def _list_openrouter(self) -> list[DiscoveredModel]:
        """OpenRouter's model list includes context length, modalities and prices. It
        lists models that write text unless asked, so image models are asked for too
        (for generate_image); that second list is optional."""
        url = (self.cfg.base_url or "https://openrouter.ai/api/v1").rstrip("/") + "/models"
        headers = {"Authorization": f"Bearer {self.cfg.api_key}"}
        try:
            async with httpx.AsyncClient(timeout=30) as http:
                resp = await http.get(url, headers=headers)
                resp.raise_for_status()
                listed = list(resp.json().get("data", []))
                try:
                    images = await http.get(
                        url, headers=headers, params={"output_modalities": "image"}
                    )
                    images.raise_for_status()
                    listed += images.json().get("data", [])
                except (httpx.HTTPError, ValueError):
                    log.warning("openrouter image models not listed")
        except httpx.HTTPError as exc:
            raise _map_error(exc) from exc
        models = []
        seen: set[str] = set()
        for m in listed:
            if m["id"] in seen:
                continue
            seen.add(m["id"])
            caps = guess_capabilities(m["id"])
            supported = set(m.get("supported_parameters") or [])
            architecture = m.get("architecture") or {}
            modalities = set(architecture.get("input_modalities") or [])
            caps.update(
                tools="tools" in supported,
                reasoning="reasoning" in supported or caps["reasoning"],
                structured_output="structured_outputs" in supported,
                vision="image" in modalities,
                pdf="file" in modalities,
            )
            if "image" in (architecture.get("output_modalities") or []):
                # A model that draws: for generate_image, not for chats.
                caps.update(image_generation=True, chat=False, streaming=False, tools=False)
            pricing = None
            price = m.get("pricing") or {}
            try:
                pricing = {
                    "input_per_mtok": float(price["prompt"]) * 1_000_000,
                    "output_per_mtok": float(price["completion"]) * 1_000_000,
                }
            except (KeyError, TypeError, ValueError):
                pass
            models.append(
                DiscoveredModel(
                    model_key=m["id"],
                    display_name=m.get("name"),
                    capabilities=caps,
                    context_window=m.get("context_length"),
                    max_output=(m.get("top_provider") or {}).get("max_completion_tokens"),
                    pricing=pricing,
                )
            )
        return models


def _usage(u: Any) -> Usage:
    details = getattr(u, "completion_tokens_details", None)
    prompt_details = getattr(u, "prompt_tokens_details", None)
    extra = getattr(u, "model_extra", None) or {}
    cost = extra.get("cost")
    return Usage(
        input_tokens=u.prompt_tokens,
        output_tokens=u.completion_tokens,
        reasoning_tokens=getattr(details, "reasoning_tokens", None) if details else None,
        cached_tokens=getattr(prompt_details, "cached_tokens", None) if prompt_details else None,
        # OpenRouter reports what was written to the cache (Claude models, priced higher).
        cache_creation_tokens=_int(getattr(prompt_details, "cache_write_tokens", None))
        if prompt_details
        else None,
        cost_usd=float(cost) if isinstance(cost, (int, float)) else None,
    )


def _int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _pos_int(value: Any) -> int | None:
    n = _int(value)
    return n if n is not None and n > 0 else None


def _model_extras(model: Any) -> dict[str, Any]:
    """Extra non-standard fields returned by OpenAI-compatible servers (vLLM, LM Studio,
    llama.cpp, ...), kept on the SDK model's `model_extra` or dict keys."""
    if isinstance(model, dict):
        return model
    extra = getattr(model, "model_extra", None)
    return extra if isinstance(extra, dict) else {}


def extract_context_window(model: Any) -> int | None:
    """Best-effort context window from an OpenAI-compatible `/v1/models` entry."""
    extra = _model_extras(model)
    for key in (
        "loaded_context_length",
        "context_length",
        "max_context_length",
        "max_model_len",
        "context_window",
        "n_ctx",
    ):
        val = _pos_int(extra.get(key)) or _pos_int(getattr(model, key, None))
        if val is not None:
            return val
    meta = extra.get("meta")
    if isinstance(meta, dict):
        return _pos_int(meta.get("n_ctx_train"))
    return None


def extract_max_output(model: Any) -> int | None:
    """Best-effort max output tokens from an OpenAI-compatible `/v1/models` entry."""
    extra = _model_extras(model)
    for key in ("max_output_tokens", "max_completion_tokens"):
        val = _pos_int(extra.get(key)) or _pos_int(getattr(model, key, None))
        if val is not None:
            return val
    top = extra.get("top_provider")
    if isinstance(top, dict):
        return _pos_int(top.get("max_completion_tokens"))
    return None
