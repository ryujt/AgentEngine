# ChatEngine Console

Qwen Code 또는 Codex ChatEngine API에 연결하는 React JavaScript 콘솔입니다. 독립 ChatEngine 이벤트를 스트리밍하며 대화, 도구 실행 과정과 결과를 표시합니다.

답변 본문에는 [`renderer/`](renderer/README.md)에 포함된 SmartMD 렌더러를 사용합니다. 마크다운 표와 셀 안의 줄바꿈, 코드 블록, SmartMD 강조 상자를 표시하며, Mermaid 흐름도는 응답이 끝나면 그립니다. 답변 복사는 원본 마크다운을 유지합니다.

## 실행

```sh
npm ci
npm run dev
```

`http://127.0.0.1:5173`을 열고 실행 중인 서버를 선택하세요. 기본 서버는 Qwen Code `http://localhost:3002`(`qwen-code/`, 컨테이너 `chatengine-rust`)와 Codex `http://localhost:3003`(`codex/`, 컨테이너 `chatengine-codex`)입니다. 호스트 포트를 변경한 경우 개발 서버나 빌드를 시작할 때 `VITE_QWEN_API_URL`, `VITE_CODEX_API_URL`로 해당 API 기본 주소를 지정할 수 있습니다. `VITE_DEFAULT_BACKEND`(`qwen` 또는 `codex`)를 지정하면 브라우저에 저장된 선택과 관계없이 그 서버를 선택한 상태로 열립니다. 각 서버는 해당 폴더에서 `docker compose up -d --build --wait`로 실행합니다. 이전 버전에서 저장한 `node`/`rust` 선택값은 Qwen Code로 이행합니다. 엔진 설정에서 사용자 지정 서버 주소와 선택적인 서버 Bearer 토큰을 적용할 수 있습니다. API 서버의 CORS 허용 출처에 콘솔 주소가 포함되어야 합니다.

```sh
npm run build
npm run preview
```

정적 산출물은 `dist/`에 생성됩니다. 기본 미리보기 포트는 `4173`입니다.

## 사용

- **플레이그라운드:** Enter로 전송, Shift+Enter로 줄바꿈합니다. 한글 입력 조합 중 Enter는 메시지를 보내지 않습니다. 중지 버튼으로 현재 요청을 취소하고 `새 대화` 또는 Cmd/Ctrl+K로 세션을 초기화합니다.
- **실행 과정:** 실행 중에는 현재 단계와 경과 시간, 생각 과정, 작업 계획, 도구 입력과 출력을 펼쳐서 실시간으로 표시하고 완료되면 접습니다. 직접 펼치거나 접은 상태는 유지됩니다. 실행 기록에서 요청 ID, 시스템 이벤트, 오류도 확인할 수 있습니다. 명령이 끝나기 전의 출력과 작업 계획은 현재 Codex 서버만 보냅니다. 완료된 결과가 스트리밍 텍스트와 중복되지 않습니다.
- **엔진 설정:** 모델 제공자(OpenAI 호환 또는 Ollama), API 키, 서버 URL, 모델, 승인 모드, 최대 턴 수(1–100), 제한 시간(1–3,600초)을 서버에 저장합니다. API 키를 비워 두면 기존 키를 유지하며, 별도 삭제 체크박스로만 삭제합니다. Ollama URL에 `/v1`이 포함되어 있어도 사용할 수 있습니다.
- **MCP:** 설정 JSON에서 stdio·HTTP 서버를 등록하고 연결 검사로 상태와 도구 수를 확인합니다. `env`·`headers`의 `[REDACTED]`는 기존 비밀 값을 유지합니다. 설정은 선택한 서버에 저장합니다.
- **실행 중 질문:** 서버의 승인·질문 이벤트를 대화 안에서 표시하고 선택 또는 직접 입력한 답변을 전달합니다. 하위 에이전트의 응답은 실행 과정에 표시합니다.
- **서버 전환:** Qwen Code, Codex, 사용자 지정 주소를 바꾸면 현재 요청을 취소하고 새 세션을 시작합니다. 대화 내용은 현재 화면의 메모리에만 유지되며 새로고침 시 초기화됩니다.

서버 선택과 사용자 지정 주소만 `localStorage`에 저장합니다. 선택적인 **서버 액세스 토큰**은 API 주소별로 `sessionStorage`에 저장하며, **모델 API 키**는 브라우저 저장소에 쓰지 않습니다. API 키 입력 값은 저장 또는 서버 전환 후 지워집니다. 이전 버전에서 공용으로 저장한 서버 액세스 토큰은 각 서버의 엔진 설정에서 한 번씩 다시 입력하세요.

## 구성과 API

`src/lib/api.js`는 HTTP 오류와 fetch SSE 읽기를, `src/lib/chat.js`는 호환 스트리밍 프레임의 세션·도구·텍스트 상태를, `src/lib/settings.js`는 편집 가능한 필드와 PATCH 요청을, `src/lib/backends.js`는 서버 목록과 저장값 이행을 담당합니다. `App.jsx`는 반응형 화면과 요청 수명주기를, `RuntimeControls.jsx`는 MCP 설정과 실행 중 질문을 담당합니다.

콘솔은 `GET /api/health`, `GET /api/settings`, `PATCH /api/settings`, `GET /api/mcp`, `POST /api/chat`, `POST /api/interactions/:id`를 사용합니다. 채팅 요청은 `{prompt, sessionId?}`이며 SSE의 `start`, `qwen`, `interaction`, `error`, `done` 이벤트를 읽습니다. `done` 이벤트를 받지 못한 연결 종료는 완료로 표시하지 않습니다. 대화 세션은 엔진 초기화 또는 완료 이벤트에서 받은 ID로 이어갑니다.

## 검증

```sh
npm test
npm run test:e2e
```

브라우저가 없다면 먼저 `npx playwright install chromium`을 실행하세요. 브라우저 테스트는 API를 대역으로 제공하며, 설정 저장·키 보존·취소·오류·입력기·서버 선택(Qwen Code/Codex)과 옛 저장값 이행·서버별 세션·모바일 레이아웃을 검증합니다.

Docker E2E는 두 컨테이너의 현재 모델로 실제 대화를 실행합니다. 로컬 Compose 컨테이너 `chatengine-rust`와 `chatengine-codex`를 먼저 시작하세요. 테스트가 각 컨테이너에서 서버 액세스 토큰을 읽어 브라우저의 엔진 설정에 입력합니다. 모델 키와 서버 설정은 변경하지 않습니다. 브라우저 회귀 테스트는 5175번에서 개발 서버를 실행합니다. Docker E2E는 지정한 API 주소로 `dist/`를 빌드하고 4173번에서 이 배포용 번들을 검증합니다.

```sh
CHATENGINE_LIVE_TEST=1 npm run test:e2e
```

호스트의 Codex 포트를 13003으로 배포한 경우에는 다음과 같이 실행합니다.

```sh
VITE_CODEX_API_URL=http://127.0.0.1:13003 CHATENGINE_LIVE_TEST=1 npm run test:e2e
```

테스트는 두 컨테이너의 작업공간에 이름이 같고 내용이 다른 임시 파일을 만들고 두 모델에 파일명을 전달합니다. 콘솔에 표시된 도구 출력과 최종 응답에서 각각의 내용을 확인하고, 후속 대화의 세션 ID와 응답도 검증합니다. 서버를 전환하거나 생성을 중지한 뒤 새 대화를 시작하는 흐름까지 확인합니다. 테스트 종료 시 임시 파일을 삭제합니다. 실행한 대화는 각 서버의 세션 이력에 남습니다.

실행 결과와 한계는 [콘솔 검증 이력](../tests/test-history/console.md)에 기록합니다. Playwright의 `test-results/`와 `playwright-report/`는 버전 관리에서 제외합니다.
