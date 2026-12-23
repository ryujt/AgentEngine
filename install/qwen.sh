#!/usr/bin/env bash
# Qwen Code 서버와 콘솔을 Docker 없이 빌드하고 실행한다.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

ENGINE=qwen
ENGINE_LABEL="Qwen Code"
ENGINE_DIR="$REPO_DIR/qwen-code"
ENGINE_BIN="$ENGINE_DIR/target/release/chatengine-rust"
DEFAULT_PORT=3002
DEFAULT_OPENAI_MODEL=gpt-4.1-mini

build_server() {
  (cd "$ENGINE_DIR" && cargo build --release --locked --target-dir "$ENGINE_DIR/target")
}

main
