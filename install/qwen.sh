#!/usr/bin/env bash
# Qwen Code 서버와 콘솔을 Docker 없이 빌드하고 실행한다.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

select_engine qwen

build_server() {
  (cd "$ENGINE_DIR" && cargo build --release --locked --target-dir "$ENGINE_DIR/target")
}

main
