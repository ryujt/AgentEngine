# 미수금 원인 조사 에이전트

거래처에 청구했지만 아직 받지 못한 돈을 **미수금**이라고 한다. 이 프로젝트는 AI 에이전트가 **미수금이 남은 이유를 조사하고 정산 담당자에게 다음 조치를 제안하는 과정**을 보여 주는 설계 예제다.

예를 들어 대한상사에 100만 원을 청구했는데 90만 원만 들어왔다. 에이전트는 10만 원의 반품 승인 기록을 찾아 “반품 금액이 장부에 반영됐는지 먼저 확인하세요”라고 제안한다.

Codex는 **스킬**에 적힌 조사 순서에 따라 **API**로 청구서, 입금 내역, 반품 기록, 계약서와 메일을 조회한다. 담당자는 웹에서 근거를 보고 최종 결정을 내린다.

## 예제로 살펴볼 업무

> 이번 달 미수금을 조사하고 거래처별로 어떻게 처리해야 할지 알려줘.

12월 청구액 1,000만 원 중 540만 원이 입금됐다. 네 거래처의 미수금 **460만 원**을 조사하면서 반품, 조건부 할인, 입금 약속처럼 상황에 따라 대응이 어떻게 달라지는지 살펴본다.

[**TO-BE 설계서 읽기**](docs/design/20261224-151903/to-be/system-design-to-be.md) · [**조사 결과 화면 열기**](docs/design/20261224-151903/to-be/details/screens/investigations.html) · [**한 건의 근거 살펴보기**](docs/design/20261224-151903/to-be/details/screens/case-review.html#return)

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

이 폴더는 신규 웹 예제의 **설계와 화면 시안**을 담고 있다. 목표 구성은 React.js 웹, Node.js 업무 API, SQLite 한 파일, AgentEngine의 [Codex 서버](../../codex/README.md)다. Codex는 스킬을 따라 다섯 가지 조회 도구를 쓰고, 사람의 검토 결과는 업무 API가 처리한다. 실제 React 앱과 업무 서버는 이후 구현 범위다.

| 알고 싶은 내용 | 읽을 문서 |
| --- | --- |
| SQLite 스키마, 예제 데이터, 잔액 계산 | [데이터 설계](docs/design/20261224-151903/to-be/system-design-to-be.md#sqlite-데이터-설계) |
| 스킬, MCP 도구, Codex 연결과 응답 검증 | [에이전트 연동](docs/design/20261224-151903/to-be/system-design-to-be.md#codex-연동) |
| 조사부터 후속 확인까지의 협력 | [업무 흐름](docs/design/20261224-151903/to-be/details/job-flow/macro.md) · [서비스 간 흐름](docs/design/20261224-151903/to-be/details/job-flow/system.md) |
| 화면별 동작과 실패 복구 | [화면 이동](docs/design/20261224-151903/to-be/navigation.md) · [화면 배치와 장면별 링크](docs/design/20261224-151903/to-be/screen-layout.md) |
| 구현 후 합격 기준과 이번 검증 결과 | [상태 전이와 테스트 케이스](docs/design/20261224-151903/to-be/scenario-state-analysis.md) · [검증 이력](tests/test-history/README.md) |

구성도는 Mermaid, 업무 흐름·상태·이동·배치는 SmartMD 문법이다. 일반 Markdown 뷰어에서도 도표 바로 아래 설명과 표로 내용을 따라갈 수 있다.
