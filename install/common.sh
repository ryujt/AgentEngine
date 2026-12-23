# codex.sh와 qwen.sh가 함께 쓰는 함수 모음. 직접 실행하지 않는다.
# macOS 기본 bash 3.2에서도 동작해야 한다.
#
# codex.sh와 qwen.sh는 select_engine으로 엔진을 고르고 build_server를 정의한 뒤 main을 부른다.
# run.sh와 stop.sh는 엔진마다 run_engine, stop_engine을 부른다.

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONSOLE_DIR="$REPO_DIR/console"
BUILD_DIR="$REPO_DIR/install/.build"
OPENAI_URL="https://api.openai.com/v1"
OLLAMA_LOCAL_URL="http://127.0.0.1:11434"
OLLAMA_CLOUD_URL="https://ollama.com"

SERVER_PID=""
CONSOLE_PID=""
# run.sh는 nohup으로 바꿔 터미널을 닫아도 계속 실행되게 한다.
LAUNCHER=env

# 엔진별 값을 정한다.
select_engine() {
  ENGINE="$1"
  case "$ENGINE" in
    qwen)
      ENGINE_LABEL="Qwen Code"
      ENGINE_DIR="$REPO_DIR/qwen-code"
      ENGINE_BIN="$ENGINE_DIR/target/release/chatengine-rust"
      DEFAULT_PORT=3002
      DEFAULT_OPENAI_MODEL=gpt-4.1-mini
      ;;
    codex)
      ENGINE_LABEL="Codex"
      ENGINE_DIR="$REPO_DIR/codex"
      ENGINE_BIN="$ENGINE_DIR/codex-rs/target/release/chatengine-codex"
      DEFAULT_PORT=3003
      DEFAULT_OPENAI_MODEL=gpt-5
      ;;
    *) die "엔진은 codex 또는 qwen이어야 합니다: $ENGINE" ;;
  esac
  DATA_DIR="${CHATENGINE_DATA_DIR:-$ENGINE_DIR/.chatengine}"
  # 두 엔진의 콘솔을 동시에 띄워도 서로 덮어쓰지 않도록 출력 폴더를 나눈다.
  CONSOLE_OUT="$BUILD_DIR/console-$ENGINE"
  SERVER_LOG="$BUILD_DIR/$ENGINE-server.log"
  CONSOLE_LOG="$BUILD_DIR/$ENGINE-console.log"
}

info() { printf '\n\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m주의:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31m오류:\033[0m %s\n' "$*" >&2; exit 1; }

# ask 변수이름 "질문" ["기본값"]
ask() {
  local _input
  if [ -n "${3:-}" ]; then
    printf '%s [%s]: ' "$2" "$3"
  else
    printf '%s: ' "$2"
  fi
  IFS= read -r _input || die "입력이 끝나 중단합니다."
  printf -v "$1" '%s' "${_input:-${3:-}}"
}

# 입력한 값을 화면에 표시하지 않는다.
ask_secret() {
  local _input
  printf '%s: ' "$2"
  IFS= read -rs _input || die "입력이 끝나 중단합니다."
  printf '\n'
  printf -v "$1" '%s' "$_input"
}

# 이 저장소에서 실행한 서버와 콘솔을 찾는다. 터미널에서 직접 켠 것도 포함한다.
server_pids() {
  ps xww -o pid=,command= | NEEDLE="$ENGINE_BIN" awk '
    { pid = $1; sub(/^ *[0-9]+ +/, "") }
    $0 == ENVIRON["NEEDLE"] { print pid }'
}

console_pids() {
  ps xww -o pid=,command= | NEEDLE="--outDir $CONSOLE_OUT" awk '
    { at = index($0, ENVIRON["NEEDLE"]) }
    at && index($0, "vite.js preview ") && at + length(ENVIRON["NEEDLE"]) == length($0) + 1 { print $1 }'
}

check_requirements() {
  command -v cargo >/dev/null || die "Rust가 필요합니다. https://rustup.rs 에서 설치하세요."
  command -v cc >/dev/null || die "C 컴파일러가 필요합니다. macOS에서는 xcode-select --install을 실행하세요."
  command -v curl >/dev/null || die "curl이 필요합니다."
  command -v npm >/dev/null || die "Node.js 22 이상과 npm이 필요합니다."
  node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' ||
    die "Node.js 22 이상이 필요합니다. 현재 버전: $(node -v)"
  # 같은 데이터 폴더를 두 서버가 함께 쓰지 않게 한다.
  if [ -n "$(server_pids)" ]; then
    die "$ENGINE_LABEL 서버가 이미 실행 중입니다. install/stop.sh $ENGINE 로 종료하세요."
  fi
}

install_console_deps() {
  local stamp="$CONSOLE_DIR/node_modules/.package-lock.json"
  # renderer는 node_modules에 복사되므로 바뀌면 다시 설치해야 한다.
  if [ ! -f "$stamp" ] ||
    [ -n "$(find "$CONSOLE_DIR/package-lock.json" "$CONSOLE_DIR/renderer" -newer "$stamp" -print | head -n 1)" ]; then
    info "콘솔 의존성 설치"
    npm --prefix "$CONSOLE_DIR" ci
  fi
}

# 저장된 설정에서 값 하나를 읽는다. 키는 저장 여부만 필요하므로 "yes"로 출력한다.
saved_setting() {
  node -e '
    const [file, field] = process.argv.slice(1);
    try {
      const value = JSON.parse(require("fs").readFileSync(file, "utf8"))[field] ?? "";
      process.stdout.write(field === "apiKey" ? (value ? "yes" : "") : String(value));
    } catch {}
  ' "$DATA_DIR/settings.json" "$1"
}

# 선택한 공급자가 저장된 설정과 같을 때만 저장된 키와 모델을 다시 쓴다.
same_as_saved() {
  [ "$(saved_setting provider)" = "$PROVIDER" ] && [ "$(saved_setting apiUrl)" = "$API_URL" ]
}

choose_key() {
  local label="$1"
  KEEP_KEY=""
  API_KEY=""
  if same_as_saved && [ -n "$(saved_setting apiKey)" ]; then
    ask_secret API_KEY "$label API 키 (Enter: 저장된 키 사용)"
    if [ -z "$API_KEY" ]; then KEEP_KEY=1; fi
  else
    while [ -z "$API_KEY" ]; do ask_secret API_KEY "$label API 키"; done
  fi
}

# 모델 이름을 직접 입력하거나, 목록이 있으면 번호로 고른다.
choose_model() {
  local default="$1" models="$2" count=0 reply
  if same_as_saved; then default="$(saved_setting model)"; fi
  if [ -n "$models" ]; then
    count="$(printf '%s\n' "$models" | wc -l | tr -d ' ')"
    printf '\n사용할 수 있는 모델:\n'
    printf '%s\n' "$models" | awk '{ printf "  %d) %s\n", NR, $0 }'
  fi
  MODEL=""
  while [ -z "$MODEL" ]; do
    if [ "$count" -gt 0 ]; then
      ask reply "모델 번호 또는 이름" "$default"
    else
      ask reply "모델 이름" "$default"
    fi
    case "$reply" in
      '') ;;
      *[!0-9]*) MODEL="$reply" ;;
      *)
        MODEL="$(printf '%s\n' "$models" | awk -v n="$reply" 'NR == n + 0')"
        if [ -z "$MODEL" ]; then warn "목록에 없는 번호입니다."; fi
        ;;
    esac
  done
}

ollama_models() {
  curl -fsS --max-time 10 "$1/api/tags" 2>/dev/null | node -e '
    let body = "";
    process.stdin.on("data", (chunk) => (body += chunk)).on("end", () => {
      try {
        const names = JSON.parse(body).models
          // 임베딩 전용처럼 대화할 수 없는 모델은 뺀다.
          .filter((model) => !model.capabilities || model.capabilities.includes("completion"))
          .map((model) => model.name);
        process.stdout.write(names.sort().join("\n"));
      } catch { process.exit(1); }
    });
  '
}

choose_provider() {
  local choice models
  info "모델 공급자 설정"
  printf '  1) OpenAI\n  2) Ollama\n'
  while :; do
    ask choice "공급자" 1
    case "$choice" in
      1 | openai) PROVIDER=openai; break ;;
      2 | ollama) PROVIDER=ollama; break ;;
      *) warn "1 또는 2를 입력하세요." ;;
    esac
  done

  if [ "$PROVIDER" = openai ]; then
    API_URL="$OPENAI_URL"
    choose_key OpenAI
    choose_model "$DEFAULT_OPENAI_MODEL" ""
    return
  fi

  printf '\n  1) 로컬 Ollama\n  2) Ollama Cloud\n'
  while :; do
    ask choice "Ollama 위치" 1
    case "$choice" in
      1 | local) API_URL="$OLLAMA_LOCAL_URL"; break ;;
      2 | cloud) API_URL="$OLLAMA_CLOUD_URL"; break ;;
      *) warn "1 또는 2를 입력하세요." ;;
    esac
  done

  if [ "$API_URL" = "$OLLAMA_LOCAL_URL" ]; then
    # 로컬은 키가 필요 없다. 이전에 저장한 다른 공급자의 키는 지운다.
    API_KEY=""
    KEEP_KEY=""
    models="$(ollama_models "$API_URL")" ||
      die "로컬 Ollama($API_URL)에 연결할 수 없습니다. ollama serve를 실행한 뒤 다시 시도하세요."
    if [ -z "$models" ]; then
      die "설치된 Ollama 모델이 없습니다. ollama pull <모델>로 내려받은 뒤 다시 시도하세요."
    fi
  else
    choose_key "Ollama Cloud"
    models="$(ollama_models "$API_URL")" || {
      warn "모델 목록을 가져오지 못했습니다. 이름을 직접 입력하세요."
      models=""
    }
  fi
  choose_model "" "$models"
}

port_in_use() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# free_port 변수이름 시작포트 "용도"
free_port() {
  local port="$2"
  # 바로 다음 번호는 다른 엔진의 기본 포트일 수 있어 10000을 더한 번호부터 찾는다.
  if port_in_use "$port"; then port=$((port + 10000)); fi
  while port_in_use "$port"; do port=$((port + 1)); done
  if [ "$port" != "$2" ]; then warn "${2}번 포트를 이미 사용 중이라 $3에 ${port}번을 사용합니다."; fi
  printf -v "$1" '%s' "$port"
}

build_console() {
  info "콘솔 빌드"
  (
    cd "$CONSOLE_DIR"
    export VITE_DEFAULT_BACKEND="$ENGINE"
    case "$ENGINE" in
      qwen) export VITE_QWEN_API_URL="$SERVER_URL" ;;
      codex) export VITE_CODEX_API_URL="$SERVER_URL" ;;
    esac
    node node_modules/vite/bin/vite.js build --outDir "$CONSOLE_OUT" --emptyOutDir --logLevel warn
  )
  # 서버 주소는 빌드할 때 콘솔에 들어가므로, run.sh가 다시 빌드할지 판단하도록 남긴다.
  printf '%s\n' "$SERVER_URL" >"$CONSOLE_OUT.url"
}

# 셸이나 .env의 공급자 값이 섞이지 않게 비우고 시작한 뒤, 선택한 값을 설정 API로 저장한다.
start_server() {
  info "$ENGINE_LABEL 서버 시작"
  # 터미널 출력이 멈춰도 서버가 함께 멈추지 않도록 로그는 파일에 쓴다.
  "$LAUNCHER" env -u LLM_PROVIDER -u MODEL \
    -u OPENAI_API_KEY -u OPENAI_MODEL -u OPENAI_BASE_URL \
    -u OLLAMA_API_KEY -u OLLAMA_MODEL -u OLLAMA_ENDPOINT \
    -u CHATENGINE_PROVIDER_API_KEY -u CHATENGINE_MODEL -u CHATENGINE_API_URL \
    -u CHATENGINE_API_TOKEN -u CODEX_API_KEY \
    HOST=127.0.0.1 PORT="$SERVER_PORT" \
    CHATENGINE_ROOT="$ENGINE_DIR" \
    CHATENGINE_DATA_DIR="$DATA_DIR" \
    CHATENGINE_ENV_FILE=/dev/null \
    CHATENGINE_CORS_ORIGIN="$CONSOLE_URL" \
    "$ENGINE_BIN" >"$SERVER_LOG" 2>&1 &
  SERVER_PID=$!
  wait_for "$SERVER_URL/api/health" "$SERVER_PID" "$ENGINE_LABEL 서버" "$SERVER_LOG"
}

wait_for() {
  local tries=0
  until curl -fsS --max-time 2 -o /dev/null "$1" 2>/dev/null; do
    kill -0 "$2" 2>/dev/null || {
      tail -n 20 "$4" >&2
      die "$3 시작에 실패했습니다. 위 메시지를 확인하세요."
    }
    tries=$((tries + 1))
    [ "$tries" -lt 120 ] || die "${3}가 60초 안에 응답하지 않았습니다."
    sleep 0.5
  done
}

# 키가 프로세스 목록에 보이지 않도록 표준 입력으로 넘긴다.
save_settings() {
  printf '%s' "$API_KEY" | node -e '
    const [server, provider, apiUrl, model, keepKey] = process.argv.slice(1);
    let apiKey = "";
    process.stdin.on("data", (chunk) => (apiKey += chunk)).on("end", async () => {
      const body = { provider, apiUrl, model };
      if (!keepKey) body.apiKey = apiKey.trim();
      const response = await fetch(`${server}/api/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        console.error(await response.text());
        process.exitCode = 1;
      }
    });
  ' "$SERVER_URL" "$PROVIDER" "$API_URL" "$MODEL" "$KEEP_KEY" || die "모델 설정을 저장하지 못했습니다."
}

start_console() {
  info "콘솔 시작"
  (
    cd "$CONSOLE_DIR"
    exec "$LAUNCHER" node node_modules/vite/bin/vite.js preview \
      --host 127.0.0.1 --port "$CONSOLE_PORT" --strictPort --outDir "$CONSOLE_OUT"
  ) >"$CONSOLE_LOG" 2>&1 &
  CONSOLE_PID=$!
  wait_for "$CONSOLE_URL" "$CONSOLE_PID" "콘솔" "$CONSOLE_LOG"
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM HUP
  if [ -n "$CONSOLE_PID$SERVER_PID" ]; then
    # 터미널 창이 닫히면 출력이 실패하므로 종료를 먼저 한다.
    kill $CONSOLE_PID $SERVER_PID 2>/dev/null || true
    printf '\n서버와 콘솔을 종료합니다.\n' 2>/dev/null || true
    wait 2>/dev/null || true
  fi
  exit "$status"
}

trap_cleanup() {
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM HUP
}

choose_ports() {
  free_port SERVER_PORT "$DEFAULT_PORT" "서버"
  free_port CONSOLE_PORT 4173 "콘솔"
  SERVER_URL="http://127.0.0.1:$SERVER_PORT"
  CONSOLE_URL="http://127.0.0.1:$CONSOLE_PORT"
}

print_status() {
  info "$ENGINE_LABEL 실행 중"
  printf '  콘솔:   %s\n' "$CONSOLE_URL"
  printf '  서버:   %s\n' "$SERVER_URL"
  printf '  로그:   %s\n' "$SERVER_LOG"
  printf '  모델:   %s (%s, %s)\n' "$MODEL" "$PROVIDER" "$API_URL"
}

# codex.sh나 qwen.sh로 빌드와 설정을 마쳤는지 확인한다.
engine_ready() { [ -x "$ENGINE_BIN" ] && [ -f "$DATA_DIR/settings.json" ]; }

# 빌드한 서버와 콘솔을 저장된 설정으로 백그라운드에서 실행한다.
run_engine() {
  engine_ready || die "$ENGINE_LABEL 설치가 끝나지 않았습니다. 먼저 install/$ENGINE.sh를 실행하세요."
  if [ -n "$(server_pids)" ] && [ -n "$(console_pids)" ]; then
    info "$ENGINE_LABEL 서버와 콘솔이 이미 실행 중입니다."
    return
  fi
  # 한쪽만 남아 있으면 정리하고 함께 다시 시작한다.
  stop_engine >/dev/null
  mkdir -p "$BUILD_DIR"
  choose_ports
  if [ ! -f "$CONSOLE_OUT/index.html" ] || [ "$(cat "$CONSOLE_OUT.url" 2>/dev/null)" != "$SERVER_URL" ]; then
    build_console
  fi
  LAUNCHER=nohup
  trap_cleanup
  start_server
  start_console
  # 여기부터는 스크립트가 끝나도 계속 실행한다.
  trap - EXIT INT TERM HUP
  SERVER_PID=""
  CONSOLE_PID=""
  PROVIDER="$(saved_setting provider)"
  API_URL="$(saved_setting apiUrl)"
  MODEL="$(saved_setting model)"
  print_status
  printf '\n종료하려면 install/stop.sh %s 를 실행하세요.\n' "$ENGINE"
}

# 실행 중이 아니면 아무것도 하지 않는다.
stop_engine() {
  local pids tries=0
  pids="$(console_pids; server_pids)"
  [ -n "$pids" ] || return 0
  kill $pids 2>/dev/null || true
  # 서버가 진행 중인 요청을 정리할 시간을 준 뒤에도 남아 있으면 강제로 끝낸다.
  while [ -n "$(console_pids; server_pids)" ]; do
    tries=$((tries + 1))
    if [ "$tries" -gt 30 ]; then
      kill -9 $(console_pids; server_pids) 2>/dev/null || true
      break
    fi
    sleep 0.5
  done
  info "$ENGINE_LABEL 서버와 콘솔을 종료했습니다."
}

main() {
  check_requirements

  info "$ENGINE_LABEL 서버 빌드"
  build_server
  install_console_deps

  choose_provider
  choose_ports
  mkdir -p "$BUILD_DIR"
  build_console

  trap_cleanup
  start_server
  save_settings
  start_console

  print_status
  printf '\n콘솔을 열면 %s 서버가 선택되어 있습니다. 종료하려면 Ctrl+C를 누르세요.\n' "$ENGINE_LABEL"

  # bash 3.2에는 wait -n이 없어 두 프로세스를 주기적으로 확인한다.
  while kill -0 "$SERVER_PID" 2>/dev/null && kill -0 "$CONSOLE_PID" 2>/dev/null; do sleep 1; done
  die "서버 또는 콘솔이 종료되었습니다. 직접 종료한 것이 아니라면 로그를 확인하세요: $SERVER_LOG"
}
