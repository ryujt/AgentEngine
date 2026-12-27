# MCP·전체 스킬 독립 실행 통합 검증

2026-11-10. 대상은 독립 Node/Rust 서버의 MCP, 원본 18개 스킬과 원본 참조 파일, 자체 실행 도구, React 소비자다. 외부 게시/유료 batch 작업은 로컬 공급자·프로세스·HTTP fixture로 검증하며 실제 원격 PR 댓글이나 batch 결제는 실행하지 않는다.

## 범위와 역할

- Root: 서버 조립, Node 스킬 리소스·런타임, 콘솔, 권한 경계, 통합·독립 복사 검증.
- node_mcp: Node MCP, QuickJS 워크플로, schema 검증, batch API 및 작성자와 다른 관점의 Node 런타임 테스트.
- rust_mcp: Rust MCP와 서버·에이전트 통합, 실제 HTTP/도구 승인 테스트.
- skill_inventory: 원본 전수 조사·라이선스/해시 이식, Rust 전용 실행 플랫폼·QuickJS, Node 구현 상호 검토.
- 모델은 생성 당시 상속 설정을 사용했다. 비용을 추정하지 않는다.

## Root 실행 기록

- `node --test node/tests/skills-upstream.test.mjs`: 2/2 통과. 양쪽 원본 패키지 해시 일치, 18개 지침 선택·점진 로딩, 큰 review, qc-helper docs, 명시 선택 제한, 경로/심볼릭 링크 차단, 실제 palette validator 실행.
- `node --check node/src/platform.mjs`: 통과.
- `node --test node/tests/platform.test.mjs`: 9/9 통과. 실제 공급자 하위 에이전트, 워크플로 사용량, 예약 재시작·권한 하향, 팀 메시지·취소, admission 경쟁, 실제 Git finder/verifier, 사용자 승인 대기·HTTP 응답, 승인한 확장의 skill/MCP 연결 및 비활성화.
- `node --test node/tests/platform-safety.test.mjs`: 5/5 통과. PR origin 불일치 거절, 게시 전 검증 필수, 실제 pre-commit 훅 유지·실패 시 commit/push 중단, 지정 변경 파일만 stage, batch 수집 권한 하향, 확장 secret masking/외부 manifest 심볼릭 링크 차단, 일반 디렉터리 glob.
- `npm run test:parity`: 통과. 두 서버의 OpenAI 프로토콜 텍스트·실제 도구·세션 재개·입력/인증/CORS/오류/시간 제한·연결 취소·복구·로그 의미 동등성.
- `npm run test:parity -- --native`: 통과. 같은 검증을 Ollama native NDJSON으로 실행.
- `npm --prefix console test`: 13/13 통과. 하위 에이전트 프레임이 주 대화/session/usage를 덮어쓰지 않으며 승인 질문은 유지하는 회귀 검사 포함.
- `npm --prefix console run build`: 통과.

## 상호 검토와 수정

1. 기존 workflow Node vm host callback 탈출 위험 → 별도 QuickJS WASM 실행기로 교체.
2. 하위 에이전트 admission await 경쟁 → 동기 예약 및 실패/취소 정리.
3. PR repo 불일치·Git hooks 우회·전체 stage → origin 식별 일치, stale-head 검사, hooks 유지, 명시 파일 stage, 필수 검증 성공 및 실제 사용자 승인 후 게시.
4. batch 부분 응답 오류의 선행 파일 생성·실패 작업 재시도 누락 → 전체 응답 사전 검사, 항목별 배송 기록, 종료 실패 재시도 및 변경 source/기존 target 보류.
5. 예약 batch의 예전 높은 권한 유지 → 현재 설정과 생성 권한의 최솟값 적용.
6. 확장 목록 secret 노출·manifest 외부 symlink → 마스킹 및 패키지 경계 검사.
7. 하위 대화가 콘솔 최종 응답을 오염 → 별도 과정 항목으로 표시.

상세 작성자 실행 이력은 node-mcp.md, rust-mcp.md, node-native-platform.md, node-workflow.md, skills-mcp-inventory.md와 Rust 플랫폼 이력에 보존한다.

- `npm --prefix console run test:e2e -- console.spec.js`: 8/8 통과. 실제 브라우저에서 MCP JSON 저장·비밀 값 placeholder 보존·접속 상태 표시·실행 중 승인 질문 렌더/응답 POST를 검증(HTTP 대역 사용). 기존 모바일/IME/취소/서버 전환/키 저장 검증 포함.
- 추가 안전장치 검증 1차: 18개 중 17개 통과, 새 테스트의 지역 변수 `fixture`가 fixture 함수와 충돌한 TDZ 오류 1건. 제품 오류가 아닌 테스트 작성 오류이며 이름을 `fixturePath`로 수정했다.
- 수정 후 `node --test node/tests/platform-safety.test.mjs`: 7/7 통과. 실제 stdio MCP의 명시 read-only 도구는 허용하고 쓰기 도구는 direct/generic 경로 모두 거절한다. 128개 모델 도구 제한 밖의 발견 도구는 generic 호출로 접근 가능함을 별도 검증했다.
- `npm run test:standalone -- --node`: 통과. Node 폴더만 저장소 밖으로 복사한 후 `npm ci`, 전체 자체 테스트, OpenAI/Ollama 실제 HTTP 모델 대역 및 파일 부작용·세션 재시작·취소·권한/경로/FIFO·로그 검사를 통과했다.
- `node --test node/tests/platform-safety.test.mjs` 최종 확장: 8/8 통과. 실제 Git worktree에 격리한 delegate, 팀 내 이름으로 peer 메시지, 자신에게 할당한 task만 수정하는 worker 권한 포함.
- 현재 `.env` 실제 모델 검증 1차는 텍스트 성공 후 Node가 요구한 `write_file` 성공 이벤트를 내보내지 않아 실패했다(`live.md`). 파일 효과를 확인하지 않고 성공으로 처리하지 않았으며, 별도 담당자가 provider/agent 경계와 절대·상대 경로 요청을 제한 횟수로 진단 중이다.
- `npm --prefix node test` 최종: 49/49 통과(2.68초). 전체 기존 엔진·MCP·batch·플랫폼·원본 스킬·QuickJS 검증 포함. workflow는 정적 import/시계/난수·비리터럴 메타데이터를 유료 호출 전에 거절하고, 수정한 소스의 동일한 완료 호출 prefix만 재사용하며, 실패 호출의 명시 재시도와 중첩 child journal 재개를 검증한다.

- Node 예산 기본값을 원본 워크플로의 제어 흐름에 맞춰 미지정 시 `total:null`, 알려진 사용량에서 `remaining():Infinity`로 수정했다. 실제 토큰 사용량이 없으면 spent/remaining은 null이다. `npm --prefix node test` 50/50, console unit 13/13 및 production build 통과.
- Node 패키지 최신 소스의 두 번째 독립 복사 검증도 통과했다. 명시 예산/재개 제한, 모든 원본 자산, 새로운 네이티브 의존성을 포함한다.
- 게시 승인에서 실제 보고서 본문/확장 선언(비밀 값 마스킹)을 확인할 수 있는 preview를 추가했다. Rust도 저장된 보고서·본문·대상·HEAD를 승인 지문으로 고정하여 에이전트 재실행 없이 게시하도록 구현했다. 원격 GitHub 게시를 실제 실행한 것은 아니며 Git/gh fixture에서 본문·HEAD·origin 변조, 중복/불확실 게시 거절을 검증했다.

## native-runtime-parity-1794276150380
- Started 2026-11-10T02:02:29.076Z; ended 2026-11-10T02:02:30.380Z.
- Command: `node tests/runtime-parity.mjs`. Local deterministic HTTP model and MCP fixtures; actual independent engines, QuickJS and child model calls.
- Result: FAIL — Expected values to be strictly deep-equal: + actual - expected { + spent: 28, - spent: 14, total: null, uncapped: true, values: [ { marker: 'one' .
- node: real HTTP MCP discovery/invocation and QuickJS workflow with two actual provider child calls, identical structured results, 14 real total tokens, cached resume without repeated child calls, uncapped budget and sequential SSE passed

- 최종 소스 1차 Rust 독립 복사 검증 통과: 자체 59개 테스트·빌드와 두 프로토콜의 HTTP 파일 작업, 재시작·세션·취소·보안 경계를 Node 없는 PATH로 확인했다.
- `CHATENGINE_LIVE_TEST=1 npm --prefix console run test:e2e`: 9/9 통과, skip 없음. 실제 최신 독립 Node/Rust 호스트+로컬 모델 fixture와 8개 UI HTTP 대역 사례. MCP 저장·상태/보고서 미리보기/실제 답변 POST, 서버 전환·진짜 파일 도구·취소 복구 포함.
- `npm run test:live` 최종 1차 통과: 두 서버 모두 기존 루트 `.env`의 동일 공급자/모델로 텍스트 및 실제 파일 쓰기를 수행했다. 키/주소/프롬프트/결과가 진단 로그에 노출되지 않음을 확인했다. 앞선 도구 호출 누락 1회는 재현 점검 두 번과 최종 실행에서 재현되지 않았으며 원인을 확정하지 않는다.
- 신규 `test:runtime-parity`에서 Node는 완료했으나 Rust 하위 에이전트가 `structured_output` 이후 불필요한 추가 모델 호출을 수행하여 실제 토큰이 Node 14 대 Rust 28이 되는 차이를 재현했다. 결과 기대값을 완화하지 않고 구조화 출력의 종료 처리를 수정해 재검증한다.

## native-runtime-parity-1794276310583
- Started 2026-11-10T02:05:09.403Z; ended 2026-11-10T02:05:10.583Z.
- Command: `node tests/runtime-parity.mjs`. Local deterministic HTTP model and MCP fixtures; actual independent engines, QuickJS and child model calls.
- Result: PASS.
- node: real HTTP MCP discovery/invocation and QuickJS workflow with two actual provider child calls, identical structured results, 14 real total tokens, cached resume without repeated child calls, uncapped budget and sequential SSE passed
- rust: real HTTP MCP discovery/invocation and QuickJS workflow with two actual provider child calls, identical structured results, 14 real total tokens, cached resume without repeated child calls, uncapped budget and sequential SSE passed
- Node/Rust native runtime outcomes match for the same public requests

## native-runtime-parity-1794276387437
- Started 2026-11-10T02:06:26.936Z; ended 2026-11-10T02:06:27.437Z.
- Command: `node tests/runtime-parity.mjs`. Local deterministic HTTP model and MCP fixtures; actual independent engines, QuickJS and child model calls.
- Result: PASS.
- node: real HTTP MCP discovery/invocation and QuickJS workflow with two actual provider child calls, identical structured results, 14 real total tokens, cached resume without repeated child calls, uncapped budget and sequential SSE passed
- rust: real HTTP MCP discovery/invocation and QuickJS workflow with two actual provider child calls, identical structured results, 14 real total tokens, cached resume without repeated child calls, uncapped budget and sequential SSE passed
- Node/Rust native runtime outcomes match for the same public requests

## Final acceptance, 2026-11-10

- Node 전체 50/50, Rust 전체 59/59 통과. Node 의존성 설치·스킬 무결성·MCP·워크플로, Rust fmt/check/debug/release 빌드 통과.
- 최신 Rust 소스로 독립 복사 검증을 다시 통과했다. 폴더 자체 테스트·빌드, OpenAI/Ollama native, 파일 효과·세션 재시작·타임아웃·취소·권한·로그 검사를 수행했고 실행 PATH에 Node가 없다.
- `npm run test:runtime-parity` 최종 통과. Rust 구조화 출력 직후 검증한 값을 반환하고 대화의 assistant/tool 결과 쌍과 최종 assistant를 저장하도록 수정했다. 불필요한 모델 호출을 없앴으며, 두 서버 모두 실제 하위 HTTP 호출 2회/실제 총 토큰 14/같은 구조화 결과/캐시 재개 시 추가 호출 없음/순차 SSE를 확인했다. 기대값을 완화하지 않았다.
- OpenAI 및 Ollama의 일반 API·요청/로그 동등성 검사 통과. 실제 `.env` 공급자의 텍스트·파일 쓰기 검사 통과. 브라우저 9/9, console unit 13/13 및 production build 통과.
- 최종 기동 smoke 1차는 검증 스크립트에서 environmentDefaults를 잘못된 모듈에서 import해 실행 전에 실패했다. 실제 소유 모듈 environment.mjs로 수정한 검증에서 양 서버의 원래 dotenv 설정 일치, 마스킹, 설정 파일0600, 20개 스킬과 공통 네이티브/MCP 도구, React 응답200을 확인했다. 제품 코드는 바꾸지 않았다.
- 최신 로컬 Node3001, Rust3002, React5173을 사용자를 위해 실행 상태로 남겼다. 테스트 fixture 호스트와 임시 작업공간은 종료·제거했다.
- 후보 소스 387개 파일의 실제 credential 값 포함 여부 및 .env/cache/build/test 출력 ignore·배포 lockfile 추적을 검사해 통과했다. 원본 qwen-code 체크아웃은 수정하지 않았다.
- 실제 원격 PR 댓글/푸시 자동화, 유료 Batch 제출, zvec 전역 설치는 로컬 fixture 검증으로 대체했다. 이력에 기록한 실제 제공자 호출·사용자가 요청한 저장소 최종 push는 별도다.

- Staged diff 검사의 engine.test.mjs 한 줄 후행 공백을 제거했다. 원본 이식 자산은 바이트 보존 대상으로 검사에서 제외했고, 자체 코드의 staged diff 검사와 마지막 자산 무결성 검사를 다시 통과했다. 공백 수정으로 동작 테스트를 반복하지 않았다.

## native-runtime-parity-1794396835093
- Started 2026-11-11T11:33:54.577Z; ended 2026-11-11T11:33:55.093Z.
- Command: `node tests/runtime-parity.mjs`. Local deterministic HTTP model and MCP fixtures; actual independent engines, QuickJS and child model calls.
- Result: PASS.
- node: real HTTP MCP discovery/invocation and QuickJS workflow with two actual provider child calls, identical structured results, 14 real total tokens, cached resume without repeated child calls, uncapped budget and sequential SSE passed
- rust: real HTTP MCP discovery/invocation and QuickJS workflow with two actual provider child calls, identical structured results, 14 real total tokens, cached resume without repeated child calls, uncapped budget and sequential SSE passed
- Node/Rust native runtime outcomes match for the same public requests
