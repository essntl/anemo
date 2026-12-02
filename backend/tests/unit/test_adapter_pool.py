"""Phase 4 (E3): one SDK client per provider settings, not one per model call."""

import asyncio

from app.providers import registry
from app.providers.base import ProviderConfig


def test_the_same_settings_reuse_one_adapter_in_a_loop() -> None:
    async def made() -> tuple[object, object, object]:
        cfg = ProviderConfig(type="anthropic", base_url=None, api_key="k1")
        other = ProviderConfig(type="anthropic", base_url=None, api_key="k2")
        return registry.make_adapter(cfg), registry.make_adapter(cfg), registry.make_adapter(other)

    a, b, c = asyncio.run(made())
    assert a is b and a is not c
    # Another loop gets its own (an httpx client belongs to its loop).
    d, _, _ = asyncio.run(made())
    assert d is not a
