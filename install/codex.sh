#!/usr/bin/env bash
# Codex 서버와 콘솔을 Docker 없이 빌드하고 실행한다.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

ENGINE=codex
ENGINE_LABEL="Codex"
ENGINE_DIR="$REPO_DIR/codex"
ENGINE_BIN="$ENGINE_DIR/codex-rs/target/release/chatengine-codex"
DEFAULT_PORT=3003
DEFAULT_OPENAI_MODEL=gpt-5

build_server() {
  echo "처음에는 Codex 전체를 컴파일하므로 수십 분이 걸릴 수 있습니다."
  # rust-toolchain.toml이 적용되도록 codex-rs 안에서 실행한다.
  (cd "$ENGINE_DIR/codex-rs" &&
    cargo build --release --locked -p chatengine-server --bin chatengine-codex --target-dir "$PWD/target")
}

main
