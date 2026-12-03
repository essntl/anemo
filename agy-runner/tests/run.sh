#!/bin/sh
# Runs the agy-runner tests inside its image (no account, no network needed).
# From the repository root:
#   docker compose --profile agy build agy-runner
#   docker run --rm -u root -v "$PWD/agy-runner:/src" -w /src \
#     --entrypoint sh anemo-agy-runner:latest /src/tests/run.sh
set -eu
/opt/runnerd/bin/pip install --quiet --no-cache-dir -r /src/requirements-test.txt
cd /src
exec /opt/runnerd/bin/python -B -m pytest -q -p no:cacheprovider tests
