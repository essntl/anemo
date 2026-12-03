#!/opt/runnerd/bin/python -IB
"""Starts the pinned Antigravity CLI with an environment built from an allowlist.

Installed as /usr/local/bin/agy, so every CLI process in this container (the ACP
sessions the runner spawns, `agy acp --login`, `agy usage`, `agy models`) goes
through it. Replaces the parent's environment with only launch.ALLOWED_ENV and
strips all forbidden billing/secret prefixes.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))

from launch import child_env  # noqa: E402

REAL_CLI = os.environ.get("AGY_REAL_CLI", "/opt/agy/agy")


def main() -> None:
    env = child_env(dict(os.environ))
    for key in ("XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME"):
        if env.get(key):
            os.makedirs(env[key], exist_ok=True)
    os.execve(REAL_CLI, [REAL_CLI, *sys.argv[1:]], env)  # noqa: S606


if __name__ == "__main__":
    main()
