"""Maps provider types to adapters and builds a connected adapter for a provider row."""

import asyncio
import hashlib
import json
import weakref
from collections import OrderedDict
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.features.providers.models import Provider
from app.features.secrets import service as secrets
from app.providers.adapters.anthropic import AnthropicAdapter
from app.providers.adapters.antigravity import AntigravityAdapter
from app.providers.adapters.claude_code import ClaudeCodeAdapter
from app.providers.adapters.fake import FakeAdapter
from app.providers.adapters.openai_chat import OpenAIChatAdapter
from app.providers.base import ProviderAdapter, ProviderConfig

PROVIDER_TYPES: dict[str, dict[str, Any]] = {
    "openai": {
        "label": "OpenAI",
        "adapter": OpenAIChatAdapter,
        "base_url": "https://api.openai.com/v1",
        "needs_key": True,
    },
    "anthropic": {
        "label": "Anthropic",
        "adapter": AnthropicAdapter,
        "base_url": "https://api.anthropic.com",
        "needs_key": True,
    },
    "openrouter": {
        "label": "OpenRouter",
        "adapter": OpenAIChatAdapter,
        "base_url": "https://openrouter.ai/api/v1",
        "needs_key": True,
    },
    # Gemini through Google's OpenAI-compatible endpoint: chat models with the OpenAI
    # adapter, image models with providers/images.py. The key is from Google AI Studio.
    "google": {
        "label": "Google Gemini",
        "adapter": OpenAIChatAdapter,
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "needs_key": True,
    },
    "openai_compatible": {
        "label": "OpenAI-compatible (Ollama, vLLM, LM Studio, ...)",
        "adapter": OpenAIChatAdapter,
        "base_url": "http://host.docker.internal:11434/v1",
        "needs_key": False,
    },
    # Your own Claude subscription, through the Claude Code CLI in the optional
    # claude-runner container (docs/claude-code.md). No key: the CLI signs itself in;
    # the runner's address comes from the worker's configuration.
    "claude_code": {
        "label": "Claude subscription (Claude Code)",
        "adapter": ClaudeCodeAdapter,
        "base_url": None,
        "needs_key": False,
        "holds_session": True,
        "subscription": True,
    },
    # Your own Google AI subscription, through the Antigravity CLI over ACP in the
    # optional agy-runner container (docs/antigravity.md). Strictly session-backed:
    # chat, agent and automation runs only (no stateless one-off background inference).
    "antigravity": {
        "label": "Google AI subscription (Antigravity)",
        "adapter": AntigravityAdapter,
        "base_url": None,
        "needs_key": False,
        "holds_session": True,
        "subscription": True,
        "allowed_tasks": frozenset({"chat", "agent", "automation"}),
    },
    "fake": {
        "label": "Fake provider (testing)",
        "adapter": FakeAdapter,
        "base_url": None,
        "needs_key": False,
    },
}


def holds_session(provider_type: str | None) -> bool:
    """Whether the provider holds and compacts its own conversation session."""
    return bool(PROVIDER_TYPES.get(provider_type or "", {}).get("holds_session"))


def is_subscription(provider_type: str | None) -> bool:
    """Whether the provider bills a flat subscription (no per-token price, no API key)."""
    return bool(PROVIDER_TYPES.get(provider_type or "", {}).get("subscription"))


def allowed_tasks(provider_type: str | None) -> frozenset[str] | None:
    """Tasks this provider may handle, or None when any task is allowed."""
    val = PROVIDER_TYPES.get(provider_type or "", {}).get("allowed_tasks")
    return val if isinstance(val, frozenset) else None


def fake_enabled() -> bool:
    s = get_settings()
    return s.enable_fake_provider or s.env == "test"


def available_types() -> list[str]:
    return [t for t in PROVIDER_TYPES if t != "fake" or fake_enabled()]


async def build_config(db: AsyncSession, provider: Provider) -> ProviderConfig:
    api_key = (
        await secrets.reveal(db, provider.api_key_secret_id) if provider.api_key_secret_id else None
    )
    headers: dict[str, str] = {}
    if provider.headers_secret_id:
        headers = json.loads(await secrets.reveal(db, provider.headers_secret_id))
    return ProviderConfig(
        type=provider.type,
        base_url=provider.base_url or PROVIDER_TYPES[provider.type]["base_url"],
        api_key=api_key,
        headers=headers,
    )


# Adapters that keep a connection pool (an SDK client) are made once per provider settings
# and event loop, and reused: making one per request meant a new pool and TLS handshake for
# every model call. They hold nothing else between requests. Per loop, because an httpx
# client belongs to the loop it was made in (tests run each test in a loop of its own).
_POOLED = (AnthropicAdapter, OpenAIChatAdapter)
_MAX_POOLED = 16
# key -> (the loop it was made in, the adapter); the loop is checked, as ids get reused.
_Pooled = tuple[weakref.ref[asyncio.AbstractEventLoop], ProviderAdapter]
_pool: OrderedDict[tuple[Any, ...], _Pooled] = OrderedDict()


def _pool_key(cfg: ProviderConfig) -> tuple[Any, ...] | None:
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return None  # not in a loop: nothing to pool for
    secret = hashlib.sha256((cfg.api_key or "").encode()).hexdigest()
    headers = tuple(sorted((cfg.headers or {}).items()))
    return (id(loop), cfg.type, cfg.base_url, secret, headers, cfg.timeout_s)


def make_adapter(cfg: ProviderConfig) -> ProviderAdapter:
    if cfg.type == "fake" and not fake_enabled():
        raise ValueError("The fake provider is disabled (ENABLE_FAKE_PROVIDER=false)")
    kind = PROVIDER_TYPES[cfg.type]["adapter"]
    key = _pool_key(cfg) if kind in _POOLED else None
    if key is not None and key in _pool:
        made_in, pooled = _pool[key]
        if made_in() is asyncio.get_running_loop():
            _pool.move_to_end(key)
            return pooled
        del _pool[key]
    adapter: ProviderAdapter = kind(cfg)
    if key is not None:
        _pool[key] = (weakref.ref(asyncio.get_running_loop()), adapter)
        while len(_pool) > _MAX_POOLED:
            _pool.popitem(last=False)
    return adapter
