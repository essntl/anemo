"""Models a Google AI subscription can use through Antigravity (provider type `antigravity`).

Curated defaults for when the runner isn't signed in yet, merged with the live list
from `agy models` (cached in Redis by the worker) when it is. Because Antigravity
sends text and images over ACP, `pdf` is off (PDFs are extracted as text).
"""

from app import agy_runner_client
from app.providers.base import DiscoveredModel

_CAPS = {
    "chat": True,
    "streaming": True,
    "tools": True,
    "vision": True,
    "pdf": False,
    "reasoning": True,
    "structured_output": False,
    "embeddings": False,
}

# (model slug, display name, context window, max output)
DEFAULT_MODELS: list[tuple[str, str, int, int]] = [
    ("gemini-4-neon-high", "Gemini 4 Neon (High)", 1_000_000, 65_536),
    ("gemini-4-neon-medium", "Gemini 4 Neon (Medium)", 1_000_000, 65_536),
    ("gemini-4-carbon-high", "Gemini 4 Carbon (High)", 1_000_000, 65_536),
    ("gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)", 1_000_000, 65_536),
    ("gemini-4-hydrogen-medium", "Gemini 4 Hydrogen (Medium)", 1_000_000, 65_536),
    ("gemini-3.8-flash-high", "Gemini 3.8 Flash (High)", 1_000_000, 65_536),
    ("gemini-pro-orchestrator-neon", "Orchestrator (Neon)", 1_000_000, 65_536),
]

_KNOWN_META: dict[str, tuple[str, int, int]] = {
    key: (name, ctx, out) for key, name, ctx, out in DEFAULT_MODELS
}


def default_models() -> list[DiscoveredModel]:
    return [
        DiscoveredModel(
            model_key=key,
            display_name=name,
            capabilities=dict(_CAPS),
            context_window=context,
            max_output=output,
        )
        for key, name, context, output in DEFAULT_MODELS
    ]


def merge_discovered(live: list[dict[str, str]]) -> list[DiscoveredModel]:
    """Turn live `agy models` entries into DiscoveredModels, filling known metadata."""
    if not live:
        return default_models()
    out: list[DiscoveredModel] = []
    seen: set[str] = set()
    for item in live:
        key = item["model_key"]
        if key in seen:
            continue
        seen.add(key)
        meta = _KNOWN_META.get(key)
        name = item.get("display_name") or (meta[0] if meta else key)
        context = meta[1] if meta else 1_000_000
        max_out = meta[2] if meta else 65_536
        out.append(
            DiscoveredModel(
                model_key=key,
                display_name=name,
                capabilities=dict(_CAPS),
                context_window=context,
                max_output=max_out,
            )
        )
    return out


async def subscription_models() -> list[DiscoveredModel]:
    """Live models cached by a worker from `agy models`, else curated defaults."""
    live = await agy_runner_client.read_cached_models()
    return merge_discovered(live)
