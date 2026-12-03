# syntax=docker/dockerfile:1
# agy-runner: Google Antigravity CLI sessions for Anemo's "Google AI subscription
# (Antigravity)" provider.
# Optional: started with `docker compose --profile antigravity up -d`. Holds the Antigravity
# CLI login (in the agy-config volume, mounted here only); has no workspace, no
# database access and none of Anemo's secrets.
FROM python:3.13-slim

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl tini \
    && rm -rf /var/lib/apt/lists/*

# Pinned official Antigravity CLI release with SHA-512 verification (multi-arch).
ARG TARGETARCH
ARG AGY_VERSION=1.5.23
RUN set -eu; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "${arch}" in \
        amd64) \
            url="https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.23-4790387785728000/linux-x64/cli_linux_x64.tar.gz"; \
            sha512="cc4e39f1b45ea810ffebb0616d0d411202462429078fc95bd70ca944f6d9845c55b07c2a768107b19460aa8b7cdd83ec6894d050d43eba56dcee36414ca88397"; \
            ;; \
        arm64) \
            url="https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.23-4790387785728000/linux-arm/cli_linux_arm64.tar.gz"; \
            sha512="88cae256113f33260a6bff218c23e69724f07d2e62a50637b0195b5082abd73e7d2189fde58ed7ee8d6014b1720e71feab529f9a3579ddc26834c3c9eeeaa4e3"; \
            ;; \
        *) \
            echo "unsupported architecture: ${arch}" >&2; \
            exit 1; \
            ;; \
    esac; \
    curl -fsSL "${url}" -o /tmp/agy.tar.gz; \
    echo "${sha512}  /tmp/agy.tar.gz" | sha512sum -c -; \
    mkdir -p /opt/agy /tmp/agy-extract; \
    tar -xzf /tmp/agy.tar.gz -C /tmp/agy-extract; \
    mv /tmp/agy-extract/antigravity /opt/agy/agy; \
    chmod 755 /opt/agy/agy; \
    rm -rf /tmp/agy.tar.gz /tmp/agy-extract; \
    HOME=/tmp AGY_CLI_DISABLE_AUTO_UPDATE=true /opt/agy/agy --version | grep -qF "${AGY_VERSION}" \
        || { echo "expected agy ${AGY_VERSION}" >&2; exit 1; }

COPY requirements.txt /opt/runnerd/requirements.txt
RUN python -m venv /opt/runnerd && /opt/runnerd/bin/pip install --no-cache-dir \
    -r /opt/runnerd/requirements.txt

COPY runnerd/ /opt/runnerd/app/
# `agy` on PATH is the wrapper that starts the real CLI with an allowlisted environment,
# so `docker compose exec -it agy-runner agy acp --login` and runner-spawned sessions
# get the exact same clean environment.
RUN chmod 755 /opt/runnerd/app/cli_exec.py && ln -s /opt/runnerd/app/cli_exec.py /usr/local/bin/agy

ARG PUID=1000
ARG PGID=1000
RUN groupadd -g ${PGID} agy && useradd -u ${PUID} -g agy -m -d /home/agy -s /bin/sh agy \
    && mkdir -p /tmp/agy-work /run/agy-runner /home/agy/.gemini \
    && chown -R agy:agy /tmp/agy-work /run/agy-runner /home/agy

USER agy
ENV HOME=/home/agy \
    XDG_CACHE_HOME=/tmp/agy-cache \
    XDG_CONFIG_HOME=/tmp/agy-config \
    XDG_DATA_HOME=/tmp/agy-data \
    AGY_REAL_CLI=/opt/agy/agy \
    RUNNER_CLI_PATH=/usr/local/bin/agy \
    RUNNER_WORK_ROOT=/tmp/agy-work \
    AGY_CLI_DISABLE_AUTO_UPDATE=true \
    PYTHONDONTWRITEBYTECODE=1
WORKDIR /home/agy
EXPOSE 7200
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/opt/runnerd/bin/uvicorn", "--app-dir", "/opt/runnerd/app", "app:app", "--host", "0.0.0.0", "--port", "7200", "--no-access-log"]
