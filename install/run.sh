#!/usr/bin/env bash
# 이미 설치한 서버와 콘솔을 저장된 설정으로 백그라운드에서 실행한다.
# 사용법: run.sh [codex|qwen]   생략하면 설치를 마친 엔진을 모두 실행한다.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if [ $# -gt 0 ]; then
  for name in "$@"; do select_engine "$name"; run_engine; done
  exit
fi

found=""
for name in codex qwen; do
  select_engine "$name"
  if engine_ready; then found=1; run_engine; fi
done
[ -n "$found" ] || die "설치한 엔진이 없습니다. 먼저 install/codex.sh 또는 install/qwen.sh를 실행하세요."
