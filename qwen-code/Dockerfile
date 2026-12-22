# syntax=docker/dockerfile:1
FROM rust:1-bookworm AS build
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src ./src
# One native workflow embeds the packaged palette validator at compile time.
COPY skills ./skills
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/build/target \
    cargo build --release --locked \
    && install -m 0755 target/release/chatengine-rust /usr/local/bin/chatengine-rust

FROM debian:bookworm-slim
# Space-separated pip requirements baked into the run_python environment, e.g. "pandas openpyxl".
ARG PYTHON_PACKAGES=""
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl git tzdata python3 python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 chatengine \
    && useradd --uid 10001 --gid chatengine --home-dir /var/lib/chatengine --create-home chatengine \
    && mkdir -p /app /var/lib/chatengine/data /var/lib/chatengine/workspace \
    && python3 -m venv /opt/venv \
    && if [ -n "$PYTHON_PACKAGES" ]; then /opt/venv/bin/pip install --no-cache-dir $PYTHON_PACKAGES; fi \
    && chown -R chatengine:chatengine /app /var/lib/chatengine /opt/venv
WORKDIR /app
COPY --from=build /usr/local/bin/chatengine-rust /usr/local/bin/chatengine-rust
COPY --chown=chatengine:chatengine skills ./skills
# The venv comes first on PATH, so run_python, python3 and pip use it; the service user owns it.
ENV PATH=/opt/venv/bin:$PATH \
    HOST=0.0.0.0 PORT=3002 \
    CHATENGINE_ROOT=/app \
    CHATENGINE_ENV_FILE=/app/.env \
    CHATENGINE_DATA_DIR=/var/lib/chatengine/data \
    CHATENGINE_WORKSPACE=/var/lib/chatengine/workspace \
    CHATENGINE_SKILLS_DIR=/app/skills \
    TZ=Asia/Seoul
USER chatengine
EXPOSE 3002
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
    CMD curl --fail --silent http://127.0.0.1:3002/api/health || exit 1
ENTRYPOINT ["/usr/local/bin/chatengine-rust"]
