# 미수금 원인 조사 에이전트

거래처에 청구했지만 아직 받지 못한 돈을 **미수금**이라고 한다. 이 프로젝트는 AI 에이전트가 **미수금이 남은 이유를 조사하고 정산 담당자에게 다음 조치를 제안하는 과정**을 보여 주는 React.js 예제다.

예를 들어 대한상사에 100만 원을 청구했는데 90만 원만 들어왔다. 에이전트는 10만 원의 반품 승인 기록을 찾아 “반품 금액이 장부에 반영됐는지 먼저 확인하세요”라고 제안한다.

Codex는 **스킬**에 적힌 조사 순서에 따라 **API**로 청구서, 입금 내역, 반품 기록, 계약서와 메일을 조회한다. 담당자는 웹에서 근거를 보고 최종 결정을 내린다.

## 예제로 살펴볼 업무

> 이번 달 미수금을 조사하고 거래처별로 어떻게 처리해야 할지 알려줘.

12월 청구액 1,000만 원 중 540만 원이 입금됐다. 네 거래처의 미수금 **460만 원**을 조사하면서 반품, 조건부 할인, 입금 약속처럼 상황에 따라 대응이 어떻게 달라지는지 살펴본다.

[**TO-BE 설계서 읽기**](docs/design/20261224-151903/to-be/system-design-to-be.md) · [**조사 결과 화면 열기**](docs/design/20261224-151903/to-be/details/screens/investigations.html) · [**한 건의 근거 살펴보기**](docs/design/20261224-151903/to-be/details/screens/case-review.html#return)

## 실행하기

Node.js 24 이상과 [Codex 서버](../../codex/README.md) 실행 파일이 필요하다. 실행 파일이 없으면 AI 조사 없이 잔액만 조회한다. 첫 빌드에는 수십 분이 걸릴 수 있다.

```sh
# 저장소 루트에서 한 번만
(cd codex/codex-rs && cargo build -p chatengine-server --release)

cd examples/receivables-agent
npm install
LLM_PROVIDER=ollama OLLAMA_ENDPOINT=http://127.0.0.1:11434 OLLAMA_MODEL=gpt-oss:120b npm start
```

OpenAI를 쓰려면 `LLM_PROVIDER=openai OPENAI_API_KEY=… OPENAI_MODEL=…`을 지정한다. 변수를 생략하면 `codex/.env`를 읽는다. 공급자는 Responses API와 도구 호출을 지원해야 한다.

청구서 한 건의 조사는 설계에 따라 90초로 제한한다. 한 건에 모델을 대여섯 번 부르므로 다른 작업이 같은 모델 서버를 쓰고 있으면 시간 초과가 날 수 있다. 그때는 화면에서 실패한 건만 재시도하거나 `AR_ENGINE_TIMEOUT_SEC=600`처럼 제한을 늘린다.

`npm start`는 웹을 빌드하고 업무 서버(4310), MCP 조회 도구(4311), 이 예제 전용 Codex 서버(3013)를 띄운다. 기존 콘솔이 쓰는 3003번 서버와 설정은 건드리지 않는다. 터미널에 나온 **담당자 또는 조회자 주소**를 브라우저에서 연다. 자료는 `~/.receivables-agent`에 저장한다.

| 옵션·변수 | 의미 |
| --- | --- |
| `-- --now 2026-12-30T09:00:00+09:00` | 시연 시계의 시작 시각. 기본값은 예제 기준일인 2026년 12월 24일 오전 10시다. |
| `-- --real-clock` | 실제 시각을 쓴다. |
| `-- --no-engine` | Codex 서버 없이 잔액만 조회한다. |
| `AR_PORT`, `AR_MCP_PORT`, `AR_ENGINE_PORT`, `AR_DATA_DIR` | 포트와 자료 폴더를 바꾼다. |

### 따라 해 보기

1. 담당자로 들어가 ‘메일·후속 조치’ 단계로 조사를 시작한다. 네 건, 460만 원과 거래처별 원인 후보가 나온다.
2. **우리산업**에서 약속일 다음 날 재확인 일정을 승인한다.
3. 앱을 끝내고 가상 입금을 넣은 뒤 12월 30일로 다시 연다. 새로 출력된 주소로 들어가 미결 일정에서 입금을 재확인하면 잔액 0원으로 닫힌다.

```sh
node scripts/fixture.mjs add-payment --invoice I-104 --amount 4000000 --date 2026-12-29
npm start -- --now 2026-12-30T09:00:00+09:00
```

`node scripts/fixture.mjs`만 실행하면 반품 반영, 메일 추가, 권한 변경, 초기화 명령을 볼 수 있다.

### 코드 구조

| 위치 | 역할 |
| --- | --- |
| `web/src` | React 화면. 업무 API만 호출한다. |
| `server/src/agent` | Codex 채팅 스트림, MCP 조회 도구, 결과 검증 |
| `server/src/runs`, `ledger`, `review` | 조사 실행기, 잔액 계산과 스냅샷, 결정과 재확인 |
| `server/src/contracts.ts` | 모듈과 웹이 함께 쓰는 계약 |
| `skills/receivable-investigation` | Codex가 따르는 조사 스킬 |
| `scripts/start.mjs` | 업무 서버와 전용 Codex 서버를 함께 실행 |

### 검증하기

```sh
npm run typecheck && npm test   # 타입 검사와 단위 테스트
npm run test:engine             # 실제 Codex 서버 + 가짜 모델
npm run build && npm run test:e2e   # 브라우저 검증. 업무 API 대역(ui)과 실제 앱(app)
node tests/live/live-model.mjs  # 실제 모델. 로컬 Ollama의 gpt-oss:120b를 쓴다
```

결과와 한계는 [검증 이력](tests/test-history/README.md)에 있다.

## 시안 둘러보기

로컬에서 `docs/design/20261224-151903/to-be/details/screens/investigations.html`을 브라우저로 열면 된다. 설치나 계정이 필요 없다. 시안의 거래처·청구·메일은 모두 가상이며 저장과 재조회는 화면에서만 재현한다.

1. **미수금 조사**에서 4건의 장부 잔액을 확인한다. 조사 단계를 바꿔 같은 자료에서 무엇을 더 알 수 있는지 비교한다.
2. **대한상사**의 반품 승인액과 장부 반영액을 대조한다. **미래유통**은 할인 조건이 충족됐는지 살펴본다.
3. **행복식품**에서 확인 요청 초안을 검토하고 저장한다. **우리산업**은 약속한 날짜가 지난 뒤 입금 여부를 다시 확인한다.
4. 하단의 **시안 장면**에서 일부 조회 실패, 반려, 자료 변경 등 예외 상황을 직접 연다. 원본 자료나 실제 메일함에는 영향이 없다.

## SQLite로 예제 금액 확인하기

`node:sqlite`를 사용할 수 있는 Node.js 환경에서 이 예제 폴더를 열고 아래 명령을 실행한다. 설계서에 실린 SQL을 그대로 가져와 메모리에서 실행하므로 별도 DB 파일이나 모델 연결이 필요 없다. 아래는 macOS·Linux 셸 예시다.

```sh
node --input-type=module <<'NODE'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const path = 'docs/design/20261224-151903/to-be/system-design-to-be.md'
const source = readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
const blocks = [...source.matchAll(/^\x60{3}sql\n([\s\S]*?)\n\x60{3}$/gm)]
if (blocks.length !== 3) throw new Error('설계서의 SQL 블록을 확인해 주세요.')
const [schema, sample, query] = blocks.map(match => match[1])
const db = new DatabaseSync(':memory:')
try {
  db.exec(schema)
  db.exec(sample)
  const rows = db.prepare(query).all()
  console.table(rows.map(({ name, balance_won }) => ({ name, balance_won })))
  const total = rows.reduce((sum, row) => sum + row.balance_won, 0)
  console.log(rows.length + '건 · ' + total.toLocaleString('ko-KR') + '원')
} finally {
  db.close()
}
NODE
```

마지막 줄이 **4건 · 4,600,000원**이면 기본 자료와 잔액 조회가 일치한다.

## 구현 기준

이 폴더는 **설계, 화면 시안, 실행되는 구현**을 담고 있다. 구성은 React.js 웹, Node.js 업무 API, SQLite 한 파일, AgentEngine의 [Codex 서버](../../codex/README.md)다. Codex는 스킬을 따라 다섯 가지 조회 도구를 쓰고, 사람의 검토 결과는 업무 API가 처리한다.

| 알고 싶은 내용 | 읽을 문서 |
| --- | --- |
| SQLite 스키마, 예제 데이터, 잔액 계산 | [데이터 설계](docs/design/20261224-151903/to-be/system-design-to-be.md#sqlite-데이터-설계) |
| 스킬, MCP 도구, Codex 연결과 응답 검증 | [에이전트 연동](docs/design/20261224-151903/to-be/system-design-to-be.md#codex-연동) |
| 조사부터 후속 확인까지의 협력 | [업무 흐름](docs/design/20261224-151903/to-be/details/job-flow/macro.md) · [서비스 간 흐름](docs/design/20261224-151903/to-be/details/job-flow/system.md) |
| 화면별 동작과 실패 복구 | [화면 이동](docs/design/20261224-151903/to-be/navigation.md) · [화면 배치와 장면별 링크](docs/design/20261224-151903/to-be/screen-layout.md) |
| 합격 기준과 검증 결과 | [상태 전이와 테스트 케이스](docs/design/20261224-151903/to-be/scenario-state-analysis.md) · [검증 이력](tests/test-history/README.md) |

구성도는 Mermaid, 업무 흐름·상태·이동·배치는 SmartMD 문법이다. 일반 Markdown 뷰어에서도 도표 바로 아래 설명과 표로 내용을 따라갈 수 있다.
