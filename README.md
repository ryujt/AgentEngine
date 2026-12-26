# AgentEngine

Qwen Code와 Codex 기반 AI 에이전트 엔진을 하나의 공통 HTTP·SSE API로 제공하고, 웹 콘솔에서 골라 쓸 수 있게 한 프로젝트입니다. 클라이언트는 같은 API로 대화, 도구 실행, MCP 연동을 사용하고 서버 주소만 바꿔 엔진을 전환합니다.

| 폴더 | 역할 | 기본 주소 |
| --- | --- | --- |
| [`qwen-code/`](qwen-code/README.md) | Qwen Code의 스킬을 포함한 독립 Rust 에이전트 서버 | `http://127.0.0.1:3002` |
| [`codex/`](codex/README.md) | OpenAI Codex 런타임을 내장한 Rust 서버 | `http://127.0.0.1:3003` |
| [`console/`](console/README.md) | 엔진을 선택해 대화하고 설정하는 React 콘솔 | `http://127.0.0.1:5173` |
| [`examples/receivables-agent/`](examples/receivables-agent/README.md) | Codex 서버를 엔진으로 쓰는 미수금 조사 React 예제 | `http://127.0.0.1:4310` |

패키지·컨테이너·환경 변수 이름에는 기존 이름인 `chatengine`과 `CHATENGINE_`을 사용합니다.

## 설치 스크립트로 실행(Docker 없이)

서버와 콘솔을 빌드하고, 모델 공급자(OpenAI, 로컬 Ollama, Ollama Cloud)와 키·모델을 물어본 뒤 함께 실행합니다. 엔드포인트는 자동으로 정합니다. Rust, Node.js 22 이상, C 컴파일러가 필요합니다. Codex는 첫 빌드에 수십 분이 걸릴 수 있습니다.

macOS·Linux:

```sh
./install/qwen.sh     # Qwen Code
./install/codex.sh    # Codex
```

Windows(PowerShell 5.1 이상, Visual Studio Build Tools의 "C++를 사용한 데스크톱 개발" 필요):

```powershell
powershell -ExecutionPolicy Bypass -File install\qwen.ps1
powershell -ExecutionPolicy Bypass -File install\codex.ps1
```

콘솔은 `http://127.0.0.1:4173`에서 열리고, 실행한 엔진이 처음부터 선택되어 있습니다. 서버(3002, 3003)나 콘솔 포트를 이미 사용 중이면 10000을 더한 번호부터 빈 포트를 찾습니다. 설정과 세션은 각 서버 폴더의 `.chatengine/`에, 서버 로그는 `install/.build/`에 저장합니다. 종료하려면 Ctrl+C를 누릅니다.

한 번 설치한 뒤에는 빌드나 질문 없이 저장된 설정으로 백그라운드에서 켜고 끌 수 있습니다. `codex` 또는 `qwen`을 지정하면 그 엔진만, 생략하면 설치를 마친 엔진 전부에 적용합니다. `stop`은 위의 설치 스크립트로 켠 서버도 종료합니다. 소스를 바꿨거나 모델을 새로 고르려면 설치 스크립트를 다시 실행하세요.

```sh
./install/run.sh codex
./install/stop.sh codex
```

```powershell
powershell -ExecutionPolicy Bypass -File install\run.ps1 codex
powershell -ExecutionPolicy Bypass -File install\stop.ps1 codex
```

Windows용 Codex 스크립트는 에이전트가 작업 폴더에 파일을 쓸 수 있도록 `extraConfig`의 `windows.sandbox`를 `unelevated`로 설정합니다. 이미 지정한 값이 있으면 바꾸지 않습니다.

## 빠른 시작(Docker)

Docker Compose 2.30 이상과 Node.js 22 이상이 필요합니다. 두 서버는 서로 독립적이므로 하나만 실행해도 됩니다.

### 1. 서버 설정

사용할 서버 폴더에서 설정 파일을 만듭니다. 다음은 `qwen-code` 예이며, Codex는 첫 줄의 폴더만 `codex`로 바꿉니다.

```sh
cd qwen-code
test -f .env || cp .env.example .env
test -f .env.docker || (umask 077; printf 'CHATENGINE_API_TOKEN=%s\nTZ=Asia/Seoul\n' "$(openssl rand -hex 32)" > .env.docker)
```

`.env`에 모델 공급자, 주소, 모델, API 키를 입력합니다. OpenAI 호환 API와 Ollama를 지원합니다. Codex 서버의 공급자는 Responses API(`/v1/responses`)를 제공해야 합니다.

### 2. 서버 실행

저장소 루트에서 실행합니다. Codex는 첫 빌드에 수십 분이 걸릴 수 있습니다.

```sh
npm run docker:qwen:up       # Qwen Code, 3002번 포트
npm run docker:codex:up      # Codex, 3003번 포트

curl http://127.0.0.1:3002/api/health
```

중지할 때는 `npm run docker:qwen:down` 또는 `npm run docker:codex:down`을 사용합니다. 설정과 세션은 Docker 볼륨에 남습니다.

### 3. 콘솔 실행

```sh
npm --prefix console ci
npm run dev:console
```

1. `http://127.0.0.1:5173`을 열고 서버를 선택합니다.
2. **엔진 설정 → 서버 액세스 토큰**에 해당 서버의 `.env.docker`에 있는 `CHATENGINE_API_TOKEN` 값을 입력합니다.
3. **연결 적용**을 누르고 대화를 시작합니다.

### 포트 변경

3003번 포트를 이미 사용 중이면 Codex의 호스트 포트를 바꾸고 콘솔에도 같은 주소를 지정합니다.

```sh
CHATENGINE_CODEX_HOST_PORT=13003 npm run docker:codex:up
VITE_CODEX_API_URL=http://127.0.0.1:13003 npm run dev:console
```

## 공통 API

| 메서드 | 경로 | 동작 |
| --- | --- | --- |
| GET | `/api/health` | 서버 준비 상태 확인(인증 불필요) |
| GET/PATCH | `/api/settings` | 공급자, 모델, 승인 모드, 시간 제한, MCP 설정 조회·저장 |
| GET | `/api/mcp` | MCP 연결과 도구 상태 조회 |
| POST | `/api/chat` | `{prompt, sessionId?}`를 받아 SSE로 응답 |
| POST | `/api/interactions/:id` | 실행 중 승인·질문에 `{answer}`로 응답 |

`/api/chat`은 `start`, `qwen`, `interaction`, `error`, `done` 이벤트를 보냅니다. 이벤트 이름 `qwen`은 두 서버가 함께 사용합니다. `done`에 담긴 `sessionId`를 다음 요청에 보내면 대화를 이어갑니다.

```sh
curl -N http://127.0.0.1:3002/api/chat \
  -H "Authorization: Bearer $CHATENGINE_API_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"현재 작업 공간을 설명해줘"}'
```

실행 전에 `CHATENGINE_API_TOKEN` 셸 변수에 서버 토큰을 지정하세요. 서버별 추가 API와 환경 변수는 각 폴더의 README에 있습니다.

## 개발과 검증

```sh
npm run test:console                                       # 콘솔 단위 테스트
npm --prefix console run test:e2e                          # 콘솔 브라우저 테스트(API 대역 사용)
npm run test:skills-sync                                   # 스킬 동기화 스크립트 테스트
(cd qwen-code && cargo test --locked)                      # Qwen Code 서버
(cd codex/codex-rs && cargo test --locked -p chatengine-server)  # Codex 서버
```

브라우저 테스트를 처음 실행하기 전에 `console/`에서 `npx playwright install chromium`을 실행합니다. 두 컨테이너와 실제 모델을 사용하는 검증은 [콘솔 README](console/README.md#검증)를 참고하세요. 이전 실행 결과는 [검증 이력](tests/test-history/README.md)에 있습니다.

## 보안과 제약

- 에이전트는 파일을 수정하고 명령을 실행할 수 있습니다. Docker 구성은 `127.0.0.1`에만 포트를 게시하며, 루프백이 아닌 주소에 바인드하려면 `CHATENGINE_API_TOKEN`이 필요합니다.
- Codex 컨테이너는 컨테이너 자체를 보안 경계로 사용하고 내부에서는 `danger-full-access`로 실행합니다. 민감한 볼륨을 마운트하지 마세요.
- `.env`와 `.env.docker`에는 비밀 값이 있으므로 커밋하지 않습니다.
- 콘솔의 대화 화면은 새로고침하면 초기화됩니다.

## 상세 문서

- [Qwen Code 서버](qwen-code/README.md): 설정, API, 스킬, MCP, 작업 실행
- [Codex 서버](codex/README.md): 설정, 샌드박스, Codex 프로토콜 API
- [스킬 호환성](docs/skills-compatibility.md)
- [Rust 에이전트 하네스 설계 조사](docs/design/rust-agent-harness-workflow.md)

일부 설계·이력 문서는 작성 당시의 `rust/`, `node/` 경로를 사용합니다. 현재 Rust 서버는 `qwen-code/`이며 Node 서버는 저장소에 없습니다.

## 라이선스와 출처

- `codex/`: OpenAI Codex에서 가져온 코드를 포함합니다. [Apache-2.0](codex/LICENSE), [고지](codex/NOTICE), [출처 커밋](codex/UPSTREAM.md)
- `qwen-code/skills/`: Qwen Code에서 가져온 스킬을 포함합니다. [Apache-2.0](qwen-code/skills/UPSTREAM-LICENSE), [고지](qwen-code/skills/UPSTREAM-NOTICE.md)
- `console/renderer/`: [렌더러 출처](console/renderer/README.md)를 참고하세요.
- `docs/etc/`의 『하네스 엔지니어링 (제2판)』 PDF: 저작자 양병석, 저작자표시-비영리-변경금지 라이선스입니다.
