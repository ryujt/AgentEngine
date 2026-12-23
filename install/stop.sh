#!/usr/bin/env bash
# 실행 중인 서버와 콘솔을 종료한다. codex.sh나 qwen.sh로 켠 것도 종료한다.
# 사용법: stop.sh [codex|qwen]   생략하면 모두 종료한다.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if [ $# -eq 0 ]; then set -- codex qwen; fi
found=""
for name in "$@"; do
  select_engine "$name"
  if [ -n "$(console_pids; server_pids)" ]; then found=1; stop_engine; fi
done
[ -n "$found" ] || echo "실행 중인 서버나 콘솔이 없습니다."
