# syntax=docker/dockerfile:1
# Self-contained: builds the vendored codex-rs workspace (codex-rs/, see UPSTREAM.md)
# including the chatengine-server crate. No external source context.
FROM rust:1-bookworm AS build
RUN apt-get update \
    && apt-get install -y --no-install-recommends pkg-config libssl-dev libcap-dev clang cmake protobuf-compiler \
    && rm -rf /var/lib/apt/lists/*
ENV CARGO_NET_GIT_FETCH_WITH_CLI=true
WORKDIR /src/codex-rs
COPY codex-rs ./
# rust-toolchain.toml pins the toolchain; rustup installs it on first use.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/src/codex-rs/target \
    cargo build --release -p chatengine-server --bin chatengine-codex \
    && install -m 0755 target/release/chatengine-codex /usr/local/bin/chatengine-codex

FROM debian:bookworm-slim
# Extra runtime packages, e.g. APT_PACKAGES="postgresql-client" PYTHON_PACKAGES="pandas numpy".
ARG APT_PACKAGES=""
ARG PYTHON_PACKAGES=""
ARG NPM_PACKAGES=""
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates curl wget git tzdata bash procps less unzip zip xz-utils \
        build-essential pkg-config python3 python3-venv python3-pip ripgrep jq nodejs npm \
        $APT_PACKAGES \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 chatengine \
    && useradd --uid 10001 --gid chatengine --home-dir /var/lib/chatengine --create-home --shell /bin/bash chatengine \
    && mkdir -p /app/skills /var/lib/chatengine/data /var/lib/chatengine/workspace /opt/npm-global \
    && python3 -m venv /opt/venv \
    && if [ -n "$PYTHON_PACKAGES" ]; then /opt/venv/bin/pip install --no-cache-dir $PYTHON_PACKAGES; fi \
    && if [ -n "$NPM_PACKAGES" ]; then npm install -g --prefix /opt/npm-global $NPM_PACKAGES; fi \
    && chown -R chatengine:chatengine /app /var/lib/chatengine /opt/venv /opt/npm-global
WORKDIR /app
COPY --from=build /usr/local/bin/chatengine-codex /usr/local/bin/chatengine-codex
COPY --chown=chatengine:chatengine skills ./skills
# The venv and the user npm prefix come first on PATH: `pip install` / `npm i -g` work at runtime.
ENV PATH=/opt/venv/bin:/opt/npm-global/bin:$PATH \
    NPM_CONFIG_PREFIX=/opt/npm-global \
    SHELL=/bin/bash \
    HOST=0.0.0.0 PORT=3003 \
    HOME=/var/lib/chatengine \
    CHATENGINE_ROOT=/app \
    CHATENGINE_ENV_FILE=/app/.env \
    CHATENGINE_DATA_DIR=/var/lib/chatengine/data \
    CHATENGINE_WORKSPACE=/var/lib/chatengine/workspace \
    CHATENGINE_SKILLS_DIR=/app/skills \
    CHATENGINE_CODEX_SANDBOX=danger-full-access \
    TZ=Asia/Seoul
USER chatengine
EXPOSE 3003
HEALTHCHECK --interval=15s --timeout=3s --start-period=30s --retries=3 \
    CMD curl --fail --silent http://127.0.0.1:3003/api/health || exit 1
ENTRYPOINT ["/usr/local/bin/chatengine-codex"]
