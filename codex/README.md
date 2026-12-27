# ChatEngine Codex

OpenAI Codex 전체를 HTTP API로 제공하는 **Codex 서버판**이다. 바이너리 `chatengine-codex` 하나가 Codex 런타임(app-server)을 프로세스 안(in-process)에서 상시 실행한다. 이 런타임은 Codex CLI/TUI와 같은 엔진이다. 형제 프로젝트 `qwen-code`(포트 3002)와 같은 콘솔 API 계약을 지키므로, `console`에서 서버 주소만 `http://127.0.0.1:3003`으로 바꾸면 그대로 쓸 수 있다. 여기에 app-server 프로토콜 전체를 `/api/rpc`와 `/api/events`로 노출한다.

```
console / 클라이언트 ──HTTP·SSE──▶ chatengine-codex
                                   ├─ axum 라우터 (인증·CORS·콘솔 계약·편의 라우트)
                                   ├─ Hub: 알림/서버요청 → threadId별 분배, /api/events 브로드캐스트, interaction 보관
                                   └─ InProcessAppServerClient (codex-app-server, codex-core …) ──Responses API──▶ 공급자
```

- **독립 빌드**: `codex-rs/`에 Codex 소스를 가져와 두었다(출처 커밋·갱신 방법은 `UPSTREAM.md`, 라이선스는 `LICENSE`/`NOTICE`). 서버 크레이트는 `codex-rs/chatengine-server`다. 외부 checkout, 별도 `codex` 실행 파일, 자식 프로세스 spawn 없이 동작한다.
- **상주 런타임**: 서버를 시작할 때 `InProcessAppServerClient`를 한 번 띄운다. 모든 요청이 이 런타임을 공유하고, 스레드는 `CODEX_HOME`(`<data>/codex-home`)에 저장된다.
- **설정 변경**: `PATCH /api/settings`는 `config.toml`을 다시 쓰고 런타임을 재시작한다. 진행 중인 chat이 있으면 `409 RUNTIME_BUSY`로 거절해 실행 중인 turn을 보호한다. 재시작 뒤 `/api/rpc` 사용자는 기존 스레드를 `thread/resume`으로 다시 불러와야 한다(chat은 `sessionId`로 자동 재개).
- 바이너리는 arg0 dispatch를 거치므로, 같은 실행 파일이 Codex의 `apply_patch`와 Linux 샌드박스 보조 실행 파일 역할도 한다.

## 로컬 실행

```sh
test -f .env || cp .env.example .env     # LLM_PROVIDER / OPENAI_* / OLLAMA_* (qwen-code와 같은 이름)
cd codex-rs
cargo test -p chatengine-server
cargo build -p chatengine-server --release   # 처음에는 codex 전체를 컴파일하므로 오래 걸린다
cd ..
CHATENGINE_ROOT=$PWD codex-rs/target/release/chatengine-codex
curl http://127.0.0.1:3003/api/health
```

| 변수 | 기본값 | 의미 |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `3003` | 루프백이 아닌 주소에 바인드하려면 `CHATENGINE_API_TOKEN`이 필요하다. |
| `CHATENGINE_API_TOKEN` | 없음 | 설정하면 `/api/health`를 뺀 모든 API에 `Authorization: Bearer`가 필요하다. |
| `CHATENGINE_CORS_ORIGIN` | 없음 | 기본 허용 출처(localhost/127.0.0.1의 5173·4173) 외에 하나를 더 허용한다. |
| `CHATENGINE_ROOT` | 현재 디렉터리 | 아래 기본 경로의 기준 |
| `CHATENGINE_DATA_DIR` | `<root>/.chatengine` | `settings.json`과 `codex-home/`(config.toml, 스레드, 로그, 상태 DB). 디렉터리는 0700, 파일은 0600 |
| `CHATENGINE_WORKSPACE` | `<root>/workspace` | 에이전트 작업 디렉터리(cwd) |
| `CHATENGINE_SKILLS_DIR` | `<root>/skills` | 서버 스킬 폴더(`skills/extraRoots/set`으로 등록) |
| `CHATENGINE_ENV_FILE` | `<root>/.env` | 첫 실행 때 설정 파일을 만드는 데 쓴다. |
| `CHATENGINE_CODEX_SANDBOX` | 없음 | 샌드박스 모드를 강제한다(Docker에서는 `danger-full-access`). |
| `CODEX_RUST_LOG` | `warn` | Codex 내부 로그 필터 |

서버는 시작할 때 `CHATENGINE_API_TOKEN`, `OPENAI_API_KEY`, `OLLAMA_API_KEY`, `CHATENGINE_PROVIDER_API_KEY`, `CODEX_API_KEY`를 읽은 뒤 프로세스 환경에서 지운다. 따라서 에이전트가 실행하는 셸이나 MCP 서버는 이 값을 물려받지 않는다.

### 공급자 연결

현재 Codex 소스(`model-provider-info`)는 `wire_api = "responses"`만 지원한다(`"chat"`은 제거되어 설정 오류가 난다). 그래서 서버는 `config.toml`에 사용자 정의 공급자 `chatengine`을 만들고 모든 스레드가 이 공급자를 쓰게 한다.

```toml
model = "<model>"
model_provider = "chatengine"
[model_providers.chatengine]
name = "ChatEngine"
base_url = "<apiUrl>"                 # ollama이고 /v1로 끝나지 않으면 /v1을 붙인다
wire_api = "responses"
experimental_bearer_token = "<key>"   # 키가 있을 때만. 파일은 0600, 디렉터리는 0700
```

- Ollama는 OpenAI 호환 `/v1/responses`로 연결한다. 로컬(`http://host:11434`)과 Ollama Cloud(`https://ollama.com/v1`) 모두 해당한다. `https://api.ollama.com`은 POST에 301을 반환하므로 `https://ollama.com`으로 바꿔 쓴다.
- 키를 환경 변수(`env_key`)가 아니라 0600 config에 두는 이유는, 키를 프로세스 환경에서 빼 두어야 에이전트가 실행하는 도구가 키를 물려받지 않기 때문이다. `GET /api/settings`는 `apiKey:""`와 `apiKeySet`만 반환한다.

### 승인·샌드박스 (`approvalMode`)

이 서버는 기본적으로 **에이전트가 직접 코드를 작성하고 실행한다**(승인 없음).

| approvalMode | approval_policy | sandbox_mode (로컬) | Docker (`CHATENGINE_CODEX_SANDBOX=danger-full-access`) |
|---|---|---|---|
| `default`, `auto-edit`, `never` | `never` | `workspace-write` + `network_access=true` | danger-full-access |
| `on-request` | `on-request` (샌드박스 밖 실행·권한 확대 시 승인 요청 → interaction) | `workspace-write` | danger-full-access |
| `yolo` | `never` | `danger-full-access` | danger-full-access |
| `plan` | `never` | `read-only` | danger-full-access + `on-request` |

- Codex는 `approval_policy = "untrusted"`를 제거했다(설정하면 시작 오류). 그래서 가장 엄격한 대화형 정책은 `on-request`다.
- 요청마다 `options.approvalPolicy`(`never`, `on-request`, `on-failure`)와 `options.sandbox`로 바꿀 수 있다.
- **Docker 샌드박스**: Codex의 Linux 샌드박스(bubblewrap/landlock)는 user namespace 같은 권한이 필요한데 이 컨테이너는 `cap_drop: ALL`과 `no-new-privileges`로 그런 권한을 모두 제거했다. 그래서 컨테이너를 보안 경계로 보고 `danger-full-access`로 실행한다. 이 모드에는 빠져나갈 샌드박스가 없으므로 `on-request`에서도 명령 승인 요청이 거의 나타나지 않는다. 에이전트는 컨테이너 안의 파일, 볼륨, 네트워크에 접근할 수 있으니 민감한 볼륨을 마운트하지 말 것.
- `maxTurns`는 저장·검증만 한다(Codex에 해당 설정이 없다). `timeoutMs`는 chat 요청 전체 제한 시간이며, 시간이 지나면 `turn/interrupt`를 보내고 `TIMEOUT` 오류를 반환한다.

### 기타 설정 필드

`PATCH /api/settings`는 qwen-code 필드(`provider, apiKey, apiUrl, model, approvalMode, maxTurns, timeoutMs, mcpServers`)와 다음 필드를 받는다.

| 필드 | Codex 설정 |
|---|---|
| `webSearch` | `web_search` = `disabled`(기본), `cached`, `live` |
| `features` | `[features]` 토글(`{ "memories": true, … }`, 목록은 `GET /api/features`) |
| `extraConfig` | 그 밖의 config.toml 키(JSON 형식, 예: `{"memories":{"use_memories":true},"shell_environment_policy":{…},"agents":{…}}`). 공급자, 모델, 승인, 샌드박스, MCP, `web_search`, `features` 키는 전용 필드로만 바꿀 수 있다. |
| `mcpServers` | `{"이름":{"command","args","env"}}` 또는 `{"이름":{"url","headers"}}`를 `[mcp_servers.<이름>]`로 변환한다. GET 응답에서는 `env`/`headers` 값을 가리고, 가려진 값을 그대로 보내면 저장된 값을 유지한다. |

## Docker 상시 실행

Docker Compose 2.30+ 필요. 이 폴더만으로 빌드한다(외부 소스 컨텍스트 없음).

```sh
test -f .env || cp .env.example .env
test -f .env.docker || (umask 077; printf 'CHATENGINE_API_TOKEN=%s\nTZ=Asia/Seoul\n' "$(openssl rand -hex 32)" > .env.docker)
docker compose up -d --build --wait      # 첫 빌드는 codex-rs 전체를 컴파일한다(수십 분)
curl http://127.0.0.1:3003/api/health
docker compose stop    # 중지
docker compose start   # 재시작 (qwen-code의 chatengine-rust와 무관)
```

호스트의 3003번 포트를 이미 사용 중이면 `CHATENGINE_CODEX_HOST_PORT=13003 docker compose up -d --build --wait`로 게시 포트를 바꿀 수 있다. 콘솔에는 `http://127.0.0.1:13003`을 지정한다. 컨테이너 내부 포트는 3003이다.

- 프로젝트 이름은 `chatengine-codex`, 컨테이너 이름도 `chatengine-codex`다. `127.0.0.1:3003`에만 게시하고 `restart: unless-stopped`, uid 10001, `cap_drop: ALL`, `no-new-privileges`를 적용한다. 이름 있는 볼륨은 `data`(설정·CODEX_HOME·스레드)와 `workspace`(작업 디렉터리)다.
- 실행 런타임: bash, git, python3 + venv(`/opt/venv`, PATH 맨 앞, 실행 중 `pip install` 가능), nodejs + npm(전역 prefix `/opt/npm-global`), build-essential, curl, wget, ripgrep, jq, zip/unzip을 포함한다. 패키지를 더 넣으려면 `APT_PACKAGES="..." PYTHON_PACKAGES="pandas" NPM_PACKAGES="typescript" docker compose up -d --build`로 빌드한다.
- `.env`와 `.env.docker`는 실행할 때만 주입하며 이미지에 들어가지 않는다(`.dockerignore`). 값은 따옴표와 인라인 주석 없이 쓴다.

## API

### 콘솔 계약 (qwen-code 호환)

| 메서드·경로 | 설명 |
|---|---|
| `GET /api/health` | 공개. `{"status":"ok","implementation":"codex","engineReady","runtime":"in-process"}` |
| `GET /api/settings[?reveal=true]` / `PATCH /api/settings` | 위 설정. PATCH하면 런타임을 재시작한다. |
| `GET /api/mcp` | `mcpServerStatus/list` 결과를 콘솔 형식(`name, status, toolCount, errorCode`)으로 바꾼 것과 `raw` |
| `POST /api/chat` | `{prompt, sessionId?, options?, skills?}` → SSE. `sessionId`는 Codex threadId다. `options`: `model, effort, approvalPolicy, sandbox, images[]`(http(s) 또는 data:image URL). `skills: ["name"]`는 프롬프트 앞에 `$name` 멘션으로 붙인다. |
| `POST /api/interactions/{id}` | `{answer}`. 승인 요청에는 `Approve` 또는 `Cancel`만 받는다. |
| `DELETE /api/sessions/{id}` | `thread/delete` |
| `GET /api/skills` | `skills/list`(Codex 내장 + `~/.codex/skills` + 서버 `skills/`) |
| `GET /api/tools` | 활성 내장 도구 설명과 MCP 도구 목록(Codex에는 도구 카탈로그 RPC가 없다) |
| `GET /api/runtime` / `POST /api/runtime` | 런타임 상태(generation, 로드된 스레드, 대기 중인 서버 요청, 마지막 오류) / 런타임 재시작 |
| `GET /api/jobs` | 실행 중인 chat과 그 스레드의 백그라운드 터미널(`thread/backgroundTerminals/list`) |

### Codex 프로토콜 전체

| 메서드·경로 | 설명 |
|---|---|
| `POST /api/rpc` | `{method, params}` → `{result}` 또는 `{error:{code,message}}`. app-server-protocol의 **모든 ClientRequest**를 쓸 수 있다(`initialize`는 서버가 이미 보냈으므로 거절). |
| `GET /api/events[?threadId=]` | SSE. 이벤트는 `notification`(`{method, params}`, 모든 ServerNotification), `serverRequest`(`{id, method, params}`), `serverRequest/resolved`, `lagged`다. |
| `GET /api/server-requests` | 응답을 기다리는 서버 요청(승인, 질문, elicitation, `item/tool/call`, 인증 토큰 갱신 등) |
| `POST /api/server-requests/{id}` | `{result: <JSON-RPC result>}` 또는 `{error:{code,message}}`로 직접 응답 |

### 편의 라우트

| 경로 | 프로토콜 메서드 |
|---|---|
| `GET /api/threads?limit=&cursor=&archived=&searchTerm=` | `thread/list` |
| `POST /api/threads` (body: ThreadStartParams, 서버 기본값과 병합) | `thread/start` |
| `GET /api/threads/{id}?includeTurns=` | `thread/read` |
| `DELETE /api/threads/{id}` | `thread/delete` |
| `POST /api/threads/{id}/{action}` (body를 `threadId`와 병합) | `resume`→`thread/resume`, `fork`→`thread/fork`, `archive`/`unarchive`, `compact`→`thread/compact/start`, `rollback`·`revert`→`thread/revert`, `name`→`thread/name/set`, `turn`→`turn/start`, `steer`→`turn/steer`, `interrupt`→`turn/interrupt`(body `turnId`), `review`→`review/start`(기본 target `uncommittedChanges`), `shell`→`thread/shellCommand`, `turns`→`thread/turns/list`, `unsubscribe` |
| `GET /api/models` | `model/list` |
| `GET /api/features` | `experimentalFeature/list` |
| `GET /api/config` | `config/read` |
| `GET /api/account` | `account/read` |

### chat SSE 프레임 대응

모든 프레임은 `{"requestId","seq","timestamp","type","data"}` 형식이다. 순서는 `start` → `qwen`… → (`interaction`) → (`error`) → `done`이다.

| Codex app-server | 콘솔 프레임 (`type` / `data`) |
|---|---|
| 요청 접수 | `start` / `{"implementation":"codex"}` |
| `thread/start`·`thread/resume` 응답 | `qwen` / `{type:"system",subtype:"init",session_id:<threadId>,model,cwd}` |
| `item/started` agentMessage·reasoning | `qwen` / `stream_event` `message_start` |
| `item/agentMessage/delta` | `qwen` / `stream_event` `content_block_delta {delta:{text}}` |
| `item/reasoning/textDelta`·`summaryTextDelta` | `qwen` / `stream_event` `content_block_delta {delta:{thinking}}` |
| `item/completed` agentMessage / reasoning | `qwen` / `assistant` `[{type:"text"}]` / `[{type:"thinking"}]` |
| `item/started` commandExecution·fileChange·mcpToolCall·dynamicToolCall·webSearch·imageView·collabAgentToolCall … | `qwen` / `assistant` `[{type:"tool_use",id:itemId,name,input}]` |
| `item/commandExecution/outputDelta`·`item/mcpToolCall/progress` | `qwen` / `tool_progress` `{tool_use_id,output_delta}` (실행 중 출력) |
| `item/reasoning/summaryPartAdded`(두 번째부터) | `qwen` / `stream_event` `content_block_delta {delta:{thinking:"\n\n"}}` |
| `turn/plan/updated` | `qwen` / `system` `plan_update {explanation,plan:[{step,status}]}` |
| 같은 항목의 `item/completed` | `qwen` / `user` `[{type:"tool_result",tool_use_id,content,is_error}]` |
| `item/completed` plan·contextCompaction, `error`(재시도) | `qwen` / `system` (`plan`·`compaction`·`retry`) |
| `thread/tokenUsage/updated` | 결과 프레임의 `usage`에 반영 |
| `turn/completed` completed | `qwen` / `result {is_error:false,result,usage}` → `done {status:"completed",sessionId,result,exitCode:0}` |
| `turn/completed` failed | `qwen` / `result {is_error:true}` → `error {code:"ENGINE_ERROR"}` → `done {status:"failed"}` |
| interrupted, 연결 끊김, 서버 종료 | `turn/interrupt` → `error` → `done {status:"cancelled"}` |
| 시간 초과 | `turn/interrupt` → `error {code:"TIMEOUT"}` → `done {status:"failed"}` |
| command/fileChange/permissions 승인, MCP elicitation | `interaction {kind:"approval",options:["Approve","Cancel"]}` |
| `item/tool/requestUserInput` | `interaction {kind:"question",questions,options}` |
| 그 밖의 서버 요청(`item/tool/call` 등) | `qwen` / `system subtype:"server_request" {id,method,params}` → `POST /api/server-requests/{id}`로 응답 |
| chat 종료 시 응답하지 않은 요청 | `cancel`/`decline`으로 자동 응답 |

## Codex CLI/TUI 기능 → API 대응표

검증 열: ✅ 이번 작업에서 실제 호출로 확인, 🧪 단위 테스트로만 확인, ➖ 프로토콜 경로만 제공(호출하지 않음).

| CLI/TUI 기능 | API | 검증 | 비고 |
|---|---|---|---|
| 대화(`codex`, `codex exec`) | `POST /api/chat`, `POST /api/threads` + `/turn` | ✅ | |
| 코드 작성·실행(shell, apply_patch, 파일 쓰기) | chat (approval `never`) | ✅ | 로컬과 Docker 모두 확인(아래 e2e) |
| unified exec / PTY, 백그라운드 터미널 | chat, `/api/jobs`, `thread/backgroundTerminals/*`, `command/exec*`, `process/*` | ➖ | 기능 플래그에 따라 다르다 |
| `resume` / `fork` / 아카이브 / 삭제 / 이름 | `sessionId`, `/api/threads/{id}/resume·fork·archive·unarchive·name`, `DELETE` | ✅ resume, ➖ 나머지 | |
| 스레드 목록·읽기 | `GET /api/threads`, `GET /api/threads/{id}` | ✅ | |
| `codex review` / `/review` | `/api/threads/{id}/review` (`review/start`) | ➖ | |
| `/compact`, `/undo`(revert), turn 중단·steer | `compact`, `rollback`, `interrupt`, `steer` | ➖ interrupt는 연결 끊김 경로로 사용 | |
| `/model`, 추론 effort | `GET /api/models`, settings `model`, `options.model/effort` | ✅ model/list | |
| `/approvals`, 샌드박스 | settings `approvalMode`, `options.approvalPolicy/sandbox` | 🧪 | Docker는 위 참고 |
| 승인·질문 대화 | `interaction` → `POST /api/interactions/{id}` | 🧪 | |
| MCP 서버·도구·리소스·OAuth | settings `mcpServers`, `/api/mcp`, `mcpServer/*`, `config/mcpServer/reload` | ✅ 목록 | |
| 스킬(`$skill`) | `/api/skills`, chat `skills`, 서버 `skills/` 폴더, `skills/config/write` | ✅ | |
| 플러그인, 마켓플레이스, 앱(커넥터) | `/api/rpc` `plugin/*`, `marketplace/*`, `app/*` | ➖ | 대부분 ChatGPT 계정이나 OpenAI 백엔드가 필요하다 |
| 웹 검색 | settings `webSearch` | ➖ | 공급자의 Responses API가 `web_search` 도구를 지원해야 한다. Ollama는 지원하지 않아 기본값을 `disabled`로 둔다. |
| 이미지 입력 | chat `options.images`, `turn/start` input `image`/`localImage` | ➖ | 비전 모델이 필요하다(gpt-oss는 텍스트 전용). |
| 멀티 에이전트(하위 에이전트) | `features`/`extraConfig`, `collabAgentToolCall` 항목 | ➖ | 모델의 도구 호출 품질에 좌우된다 |
| 메모리 | `features.memories`, `extraConfig.memories`, `thread/memory/*`, `memory/*` | ➖ | |
| 설정 읽기·쓰기 | `/api/config`, `config/value/write`, `config/batchWrite` | ✅ 읽기 | 런타임 설정 쓰기는 `config.toml`에 저장되지만 다음 PATCH /api/settings 때 다시 생성된다. 영구 설정은 `extraConfig`를 쓸 것. |
| 로그인/인증, 계정, 사용량 | `/api/account`, `account/*` | ➖ | ChatGPT·OpenAI 로그인 흐름은 브라우저 리다이렉트가 필요하다. 이 서버는 사용자 정의 공급자의 bearer 키를 쓴다. |
| 파일 시스템·퍼지 검색·git diff | `fs/*`, `fuzzyFileSearch*`, `gitDiffToRemote` | ➖ | |
| 실시간 음성(`thread/realtime/*`) | `/api/rpc` | ➖ | OpenAI Realtime 전용 |
| 피드백 업로드, remote control, Windows 샌드박스 | `/api/rpc` | ➖ | 서버 환경에서는 의미가 제한된다 |
| TUI 화면 렌더링, 키 바인딩, `/theme`, 클립보드 | — | 제외 | 서버에 해당 개념이 없다 |
| ClientNotification 전송 | — | 제외 | 서버가 `initialized`를 이미 보낸다. 다른 클라이언트 알림은 현재 프로토콜에 없다. |

## 스킬

Codex 스킬 형식(`SKILL.md`)을 쓴다. 폴더 하나가 스킬 하나이며, YAML front matter의 `name`과 `description`은 필수다. 본문은 모델이 따를 지침이다. 필요하면 `scripts/`, `references/`, `assets/`를 같은 폴더에 둔다.

```
skills/
  hello-codex/
    SKILL.md   # ---\nname: hello-codex\ndescription: 언제 쓰는지\n---\n본문
```

Codex 내장 스킬, `CODEX_HOME/skills`, 작업 디렉터리의 `.codex/skills`, 그리고 서버 폴더 `skills/`(`CHATENGINE_SKILLS_DIR`, 런타임을 시작할 때 `skills/extraRoots/set`으로 등록)를 모두 불러온다. 스킬은 프롬프트에 `$hello-codex`로 쓰거나 chat 요청의 `"skills":["hello-codex"]`로 실행한다. Docker 이미지는 `skills/`를 `/app/skills`에 복사하므로, 스킬을 추가했으면 이미지를 다시 빌드해야 한다.

## 한계

- 공급자는 Responses API(`/v1/responses`)를 지원해야 한다. Chat Completions만 제공하는 서버는 쓸 수 없다.
- 설정을 바꾸면 런타임을 재시작한다. 진행 중인 chat이 있으면 거절하고, 로드된 스레드는 다시 불러와야 한다(디스크 기록은 유지된다).
- `maxTurns`는 적용하지 않는다. `requestUserInput`에 질문이 여러 개면 콘솔 답변 하나를 모든 질문에 보낸다(개별 답변은 `/api/server-requests/{id}` 사용).
- 존재하지 않는 `sessionId`로 이어서 실행하면 SSE 안에서 `SESSION_NOT_FOUND`로 끝난다(HTTP 404 아님).
- `/api/events`는 메모리 큐 1024개로 브로드캐스트하므로, 느린 구독자는 `lagged` 이벤트와 함께 일부 이벤트를 놓친다.
