# React console verification — 2026-11-10

## Scope and baseline

- Owner: console implementation agent; writes limited to `console/` and this record. Root owns the history index.
- Baseline: `c2d680b` (Initial commit), initially empty `console/`; new React/Vite JavaScript implementation is uncommitted alongside independently owned Node/Rust work.
- Environment: macOS, Node v26.12.1, npm 11.20.0, Chromium through Playwright 1.65.0. Timezone: Asia/Seoul (KST).
- Wall-clock times are approximate to the minute from this session; measured durations are the test runner results.
- Previous history: index states initial implementation has no earlier test history. This is the first console execution record; root's parallel host verification supplies isolated live fixtures.
- Required outcomes: masked key preservation/explicit clear; actual result and inspectable tool inputs/outputs; streaming deduplication; request cancellation and recovery; per-backend session separation; keyboard/IME and mobile layout; successful production build.
- Boundaries: browser → Node/Rust settings and SSE contracts. No real provider credentials are used. Live hosts use a synthetic key and deterministic local OpenAI-compatible provider through the actual Qwen CLI.
- Limits: Chromium desktop plus a 390×844 mobile viewport; no claim of all-browser/device coverage. Screenshot/trace files in `console/test-results/` are ignored, ephemeral local diagnostics; the summaries below remain versioned.

## Runs

### CONSOLE-001 — unit and production build (08:46–08:47 KST)

Command: `cd console && npm test && npm run build`.

Passed: 12 unit tests; Vite production build succeeded. Covered byte-fragmented UTF-8 SSE, CRLF/comment/multiline/final unterminated frames, malformed-event errors, server error messages and Bearer headers, text/thinking final-frame deduplication, partial tool JSON replacement and outputs, failure/session propagation, and whitelisted settings payloads.

Independent review identified an implementation defect before execution: spreading masked GET settings into a PATCH would forward `apiKeySet` and `apiKey: ''`, causing rejection or clearing a saved key. Fixed with explicit editable-field/payload whitelists; regression tests assert omission of both masked/readonly fields on blank saves. Also aligned maxTurns to host bounds 1–100. No outstanding unit failures.

### CONSOLE-002 — browser test discovery (08:48 KST)

Command: `cd console && npm run test:e2e`.

Failed before any test ran: one extra closing parenthesis in the browser test's storage assertion caused syntax parsing failure. Product code was not implicated. Removed the extra parenthesis; follow-up CONSOLE-003.

### CONSOLE-003 — mocked browser journeys (08:48–08:49 KST)

Command: `cd console && npm run test:e2e`.

Passed 4/4 Chromium tests in 2.9s: key replacement, blank-key preservation on second save, explicit deletion and absence from browser storage; one authoritative answer with tool input/output inspection and session continuation; Node→Rust session reset; stop and error recovery; IME Enter suppression and Shift+Enter; 390px mobile menu/settings/composer without horizontal overflow. API boundary was mocked with the documented host contracts; this run alone does not prove actual host/CLI integration. Follow-up CONSOLE-005 covers that boundary.

### CONSOLE-004 — live fixture browser connection (08:50–08:51 KST)

Command: `cd console && CHATENGINE_LIVE_TEST=1 npm run test:e2e -- tests/live-api.spec.js`.

Failed 1/1 at initial health connection. Evidence: `curl` with Origin `http://127.0.0.1:5179` returned HTTP403 `ORIGIN_FORBIDDEN`; APIs intentionally allow console ports5173/4173. Test server had used isolated5179. Classified as test environment mismatch. Changed Playwright to the regular console port5173; no host origin policy relaxation. Follow-up CONSOLE-005.

### CONSOLE-005 — actual Node/Rust/Qwen browser integration (08:51–08:52 KST)

Command: `cd console && CHATENGINE_LIVE_TEST=1 npm run test:e2e -- tests/live-api.spec.js`.

The original test reported 1/1 passed in5.7s against actual Node localhost:3001 and Rust localhost:3002 APIs, actual Qwen CLI, isolated temporary settings, a shared temporary workspace, and a deterministic local model provider owned by root. Subsequent independent screenshot review found the oracle did not establish successful Rust tool execution; this run is **partial verification**, not a successful tool-parity result.

Observed: settings save twice preserves the masked saved key and sends neither `apiKey` nor `apiKeySet`; Node simple result `PARITY_OK`; successful Node `write_file` inputs/output plus final result; follow-up reuses the UUID session; switching to Rust clears session. Rust tool output correctly displayed a real error (`file has not been read in this session`) because the shared filename already existed after Node's write, while the deterministic provider's final text still claimed completion. The test only checked the provider text and input content, so it missed the tool error. Cancellation/fresh-request recovery passed; no browser page errors. Only synthetic fixture content appeared in screenshots.

Follow-up: root provided a fresh fixture and distinct `SCENARIO_TOOL_NODE`/`SCENARIO_TOOL_RUST` paths. Strengthened the browser assertions to require successful actual tool output and zero failed timeline items. Run CONSOLE-007 must establish the corrected outcome.

### CONSOLE-006 — source formatting (08:52 KST)

Command: local repository Prettier over console source/config/tests/docs.

Source, CSS, config, test and README formatting completed. Command exited2 because Prettier could not infer an SVG parser for the standalone favicon; SVG content is unchanged and valid. Follow-up final checks will run on formatted code; this is a formatting-tool limitation, not a product or test result.

### CONSOLE-007 — corrected live tool-success assertions (08:53 KST)

Command: `cd console && CHATENGINE_LIVE_TEST=1 npm run test:e2e -- tests/live-api.spec.js`.

Passed1/1 in7.3s. Fresh root-owned fixture used distinct Node/Rust tool filenames. Both actual tool outputs explicitly reported successful creation (`Successfully created and wrote`), with zero failed timeline entries; prior settings/session/cancellation assertions were retained and passed. This closes the false tool-success oracle in CONSOLE-005. Later provider-selector changes are checked in CONSOLE-008; actual-provider verification is owned by root.

### CONSOLE-008 — final provider/settings/browser regressions (08:54 KST)

Commands: repository Prettier on changed source/tests/docs; `cd console && npm test && npm run build && npm run test:e2e`.

Passed: formatting;12 unit tests; production build (391.14kB JS /119.40kB gzip);6/6 mocked Chromium browser tests in3.0s. One opt-in live test was intentionally skipped because this command did not set `CHATENGINE_LIVE_TEST`; its actual-host result remains CONSOLE-007, predating the provider-selector addition.

New coverage: server `provider:'ollama'` is hydrated/preserved; switching OpenAI→Ollama sends and retains the provider on settings save; readonly fields remain excluded and blank keys preserved. Custom URL is normalized/persisted, optional server Bearer token is sent and kept only in sessionStorage (never localStorage), survives same-tab reload, and an aborted older settings response cannot overwrite the newly selected Rust backend. IME assertion now waits until the composer can otherwise send, avoiding a false-positive disabled-button oracle.

Visual inspection: desktop1440×1000 empty state, 390×844 mobile playground, and mobile settings screenshots show correct menu, cards, provider field, composer placement and no horizontal overflow. Reduced motion and keyboard focus styles are present; streaming log is announced after its busy state clears. No remaining console product defect found in the defined scope. Actual Ollama host/bridge integration is independently owned by root and is not claimed by this mocked browser run.

### CONSOLE-009 — mobile drawer keyboard accessibility (08:55 KST)

Commands: repository Prettier on changed files; `cd console && npm run build && npm run test:e2e -- tests/console.spec.js --grep mobile`.

Passed: production build (391.75kB JS /119.57kB gzip), and1/1 targeted browser test in2.5s. Closed mobile navigation is hidden from keyboard focus; opening moves focus inside the drawer, Tab/Shift+Tab wrap across its controls, Escape closes it and restores focus to the menu button. Existing narrow-viewport layout/settings assertions still passed. This targeted run follows the only UI change after CONSOLE-008; no unrelated suite repetition was needed.

### CONSOLE-010 — final provider-aware actual-host browser integration (08:56 KST)

Command: `cd console && CHATENGINE_LIVE_TEST=1 npm run test:e2e -- tests/live-api.spec.js`.

Passed1/1 in5.7s against root's fresh provider-aware Node/Rust fixture hosts and updated Qwen runner. The current console PATCH includes `provider:'openai'`; both settings saves were accepted while preserving the masked key. Actual CLI simple result, continued session, distinct Node/Rust tool writes, successful actual tool output, zero failed timeline items, backend session reset, abort and fresh-chat recovery all passed with zero page errors. The Rust success screenshot was visually inspected and shows successful creation plus final result. Current ephemeral screenshots: `console/test-results/console-live-node.png` and `console-live-rust.png`.

Final state: required console verification complete. Ollama selection/persistence is browser-tested against the API contract; root owns the separate actual Ollama provider/bridge checks. No remaining console defects or blocked console checks in the agreed scope. Root owns fixture cleanup.

### CONSOLE-011 — Qwen Code / Codex 서버 선택과 Node 서버 제거 (2026-12-08)

변경: 서버 선택지를 Node.js(3001)/Rust(3002)에서 **Qwen Code**(`http://localhost:3002`, `qwen-code/`)와 **Codex**(`http://localhost:3003`, `codex/`)로 교체했다. 사용자 지정 주소는 유지했다. 서버 목록과 저장값 이행은 `console/src/lib/backends.js`가 담당하며, localStorage의 옛 값 `node`/`rust`와 알 수 없는 값은 `qwen`으로 이행한다. 루트 `node/`와 Node 서버에 의존하던 `tests/parity.mjs`, `live-parity.mjs`, `runtime-parity.mjs`, `serve-fixture.mjs`, `standalone.mjs`를 삭제했다.

명령과 결과:
- `cd console && npm test` — 통과 15/15 (신규 `backends.test.js` 2개 포함).
- `cd console && npm run build` — 통과 (396.44 kB JS / 121.70 kB gzip).
- `cd console && npm run test:e2e` — 9개 통과, 1개 건너뜀(`live-api.spec.js`, `CHATENGINE_LIVE_TEST` 미설정). 신규 테스트: 선택기 옵션(Qwen Code/Codex/Custom API, 설정 화면의 포트 표기), 저장된 `node`·`rust` 값의 `qwen` 이행, 기본 요청이 3002로 가고 Codex 전환 후 3003으로 세션 없이 가는지, 새로고침 후 `codex` 선택 유지. 기존 전환·취소·오래된 설정 응답 무시 테스트는 3002→3003 기준으로 바꿔 통과했다.
- `npm run test:skills-sync` (루트) — 통과.

실패/수정: 없음.

다음 참고: `live-api.spec.js`는 Qwen Code/Codex 대상으로 이름만 바꿨다. `SCENARIO_*` 테스트 공급자를 띄우던 `tests/serve-fixture.mjs`가 Node 서버와 함께 삭제되었으므로 실제 호스트 실행은 미실행이다. Codex 서버(3003)는 다른 에이전트가 작성 중이라 실제 연결은 검증하지 않았다(모의 API만 사용).

### CONSOLE-012 — Docker 실서버 브라우저 검증 (2026-12-09)

- 대상은 Qwen Code `chatengine-rust`(3002)와 Codex `chatengine-codex`(13003)이다. 호스트의 기존 3003 서버를 유지하고 Vite의 `VITE_QWEN_API_URL`, `VITE_CODEX_API_URL`로 배포 주소를 선택했다.
- 토큰이 서버 전환 후에도 이전 주소에서 사용한 값으로 전송되는 문제를 수정했다. 토큰 저장·입력을 정규화한 API 주소별로 분리하고 주소를 알 수 없는 기존 세션 토큰은 비웠다. 모의 API 회귀 테스트에서 사용자 지정 주소 변경, 내장 서버 전환, 새로고침, 기존 공용 토큰 폐기를 검사했다.
- `cd console && npm test` 15/15 통과, `npm run build` 통과, `npm run test:e2e -- tests/console.spec.js` 9/9 통과. 지속 실행 중인 콘솔과 충돌을 방지하도록 브라우저 테스트 포트를 분리한 뒤 `npm run test:e2e`를 다시 실행해 9/9 통과했다.
- `cd console && CHATENGINE_LIVE_TEST=1 VITE_QWEN_API_URL=http://127.0.0.1:3002 VITE_CODEX_API_URL=http://127.0.0.1:13003 npm run test:e2e -- tests/live-api.spec.js` 1/1 통과(시나리오 11.4초). Playwright Chromium에서 두 Docker 서버의 실모델을 사용했다. 각 서버의 토큰을 엔진 설정 화면에 입력하고 SSE·도구 출력·완료 응답과 세션 ID를 검증했다. 동일 파일명에 서로 다른 임의 문자열을 저장해 질문 본문에 제공하지 않은 값을 두 엔진이 각각 읽는 것을 확인했다. 두 서버 모두 기존 세션에서 값을 다시 답했고, Codex에서 생성 중지 후 새 세션의 응답도 확인했다.
- 검증 중 모델 설정을 변경하지 않았다. 각 작업공간에 만든 테스트 파일은 실행 후 삭제했다. Docker 테스트는 토큰 노출을 방지하기 위해 브라우저 trace를 끈다.
- 최종 재배포 검증은 Qwen 이미지 `56c6d744e303`과 Codex 이미지 `4ec6414bb5d2`의 Docker 상태가 모두 `healthy`인 것을 확인한 뒤 수행했다. 같은 주소 환경변수로 `npm run test:e2e`를 실행해 배포용 콘솔을 빌드하고 4173번에서 Chromium으로 시나리오 전체를 재검증했다. 1/1 통과, 시나리오 11.3초, 빌드·브라우저 기동 포함 13.7초. 최종 번들에서도 두 API 주소(3002·13003)를 확인했다.

### CONSOLE-013 — Qwen Code 인증 후 설정 저장 (2026-12-09)

- Docker Qwen 서버의 공개 상태 조회는 성공했고 토큰 없는 설정 조회는 401이었다. 이전 화면은 설정 조회가 실패해도 기본 모델 입력란과 비활성 저장 버튼을 표시했다.
- 서버 인증이 필요할 때는 토큰 입력과 파일 위치를 먼저 표시한다. 유효한 토큰으로 설정을 읽은 뒤 모델과 MCP 편집 화면을 연다.
- 콘솔 단위 테스트 15개, Chromium 회귀 테스트 10개 통과. 새 회귀 테스트에서 미인증과 잘못된 토큰을 거쳐 인증 후 모델 변경·저장·새로고침을 확인했다.
- 5173번 콘솔의 새 Chromium 세션에서 실제 Qwen 설정을 읽고 기존 값으로 저장했다. PATCH가 200을 반환했고 모델 키를 전송하지 않았다. 새로고침 후 서비스 설정과 키 등록 상태가 저장 전과 일치했다. 배포용 콘솔의 Docker E2E도 통과해 Qwen과 Codex 실모델의 채팅·도구 출력·후속 대화를 확인했다.

### CONSOLE-014 — SmartMD 표와 다이어그램 (2026-12-09)

- 스크린샷의 Qwen 응답 원문에는 파이프 표의 구분 행과 줄바꿈이 보존돼 있었다. 기존 콘솔은 GFM 표를 해석하지 않아 표를 단락으로 표시했다.
- 5173번 콘솔에서 해당 원문을 재생한 결과 표 5개와 셀 안의 줄바꿈 12개를 확인했다. 시스템 리소스 표는 열 4개와 데이터 행 4개였고, 390px 화면에서 페이지 너비를 넘지 않았다.
- 콘솔 단위 테스트 15개 및 Chromium 회귀 테스트 11개 통과. 회귀 시나리오에서 표의 셀, 인라인 코드와 강조, 줄바꿈, JSON 코드 원문, SmartMD 강조 상자, Mermaid SVG를 확인했다.
- 공유 렌더러의 브라우저 테스트 11개, 어댑터·원본 동기화 테스트 19개 통과. 콘솔과 렌더러 소스만 복사한 임시 디렉터리에서도 콘솔의 `npm ci`와 배포 빌드가 성공했다.
- Docker의 Qwen Code와 Codex를 연결한 콘솔 E2E에서 개별 인증, 도구 출력 스트리밍, 세션 재개 및 취소 후 복구를 확인했다.
