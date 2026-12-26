# 업무 서버 내부 흐름

[설계서](../../system-design-to-be.md) · [업무 전체](macro.md) · [서비스 간 흐름](system.md) · [React](web.md) · [업무 서버](receivables.md) · [상태와 테스트](../../scenario-state-analysis.md)

단일 Node.js 서비스의 내부 협력이다. 업무 원장은 Ledger, 실행과 시도는 RunService, 결정·일정은 ReviewService가 쓴다. 트랜잭션은 같은 프로세스 안에서만 공유한다. [스키마와 제약](../../system-design-to-be.md#sqlite-데이터-설계)을 함께 본다.

## 가상 자료를 적재하고 청구서의 버전을 바꾼다

운영자의 독립적인 자료 추가와 정정은 조사 시작 전후에 모두 일어날 수 있다.

```jobflow
orchestrator: Ledger
Object: Ledger, FixtureReader, PostingRules, LedgerStore
Ledger.ImportFixture --> FixtureReader.Parse
FixtureReader.Parse.Valid --> PostingRules.Match
FixtureReader.Parse.Invalid --> Ledger.Reject
PostingRules.Match.Duplicate --> Ledger.ReportExisting
PostingRules.Match.Accept --> LedgerStore.PostAndBump
PostingRules.Match.Conflict --> Ledger.Reject
```

- **Ledger · ImportFixture → FixtureReader · Parse** — Ledger가 가상 자료의 식별자와 금액, 날짜를 읽는다.
- **FixtureReader · Parse [Valid] → PostingRules · Match** — Ledger가 배정과 조정이 어느 청구서에 속하는지 확인한다.
- **FixtureReader · Parse [Invalid] → Ledger · Reject** — 필수 값과 종류별 자료 형식을 만족하지 않으면 반영하지 않는다.
- **PostingRules · Match [Duplicate] → Ledger · ReportExisting** — 이미 반영한 동일 자료의 결과를 재사용한다.
- **PostingRules · Match [Accept] → LedgerStore · PostAndBump** — Ledger가 반영 내역과 청구서 버전 증가를 함께 커밋한다.
- **PostingRules · Match [Conflict] → Ledger · Reject** — 다른 청구서의 증빙이나 모순된 외부 참조는 거부한다.

## 실행을 접수하고 한 건씩 조사한다

RunService는 요청을 짧게 접수한 뒤 실행 대상의 원장과 근거 사본을 한 시점으로 고정한다.

```jobflow
orchestrator: RunService
Object: RunService, Access, Ledger, RunStore, CodexGateway, Validator
RunService.Start --> Access.Check
Access.Check.Denied --> RunService.Reject
Access.Check.Allowed --> RunStore.AcceptOnce
RunService.OnQueued --> Ledger.Snapshot
Ledger.Snapshot.Empty --> RunStore.FinishEmpty
Ledger.Snapshot.Found --> RunStore.SaveCases
RunService.OnCaseReady --> RunStore.Claim
RunStore.Claim.Balance --> RunStore.ShowBalance
RunStore.Claim.Investigate --> CodexGateway.Investigate
CodexGateway.Investigate.Completed --> Validator.Verify
Validator.Verify.Valid --> RunStore.CommitCurrent
Validator.Verify.Invalid --> RunStore.Fail
CodexGateway.Investigate.Failed --> RunStore.Fail
```

- **RunService · Start → Access · Check** — RunService가 사용자와 단계, 입력 조건을 검사한다.
- **Access · Check [Denied] → RunService · Reject** — 허용되지 않으면 실행을 생성하지 않는다.
- **Access · Check [Allowed] → RunStore · AcceptOnce** — RunService가 명령 키로 중복 실행을 막고 원래 번호를 돌려준다.
- **RunService · Queued → Ledger · Snapshot** — RunService가 선택한 기간의 청구서, 잔액과 허용 증빙을 읽는다.
- **Ledger · Snapshot [Empty] → RunStore · FinishEmpty** — 조사 대상이 없으면 0건으로 마친다.
- **Ledger · Snapshot [Found] → RunStore · SaveCases** — RunService가 양수 잔액과 원본 버전을 보관한다.
- **RunService · CaseReady → RunStore · Claim** — 실행기가 대기 건을 한 번만 가져온다.
- **RunStore · Claim [Balance] → RunStore · ShowBalance** — RunService가 모델 호출 없이 잔액만 확정한다.
- **RunStore · Claim [Investigate] → CodexGateway · Investigate** — RunService가 새 시도와 범위를 발급한 뒤 트랜잭션 밖에서 요청한다.
- **CodexGateway · Investigate [Completed] → Validator · Verify** — RunService가 종료 문자열과 실제 도구 기록을 대조한다.
- **Validator · Verify [Valid] → RunStore · CommitCurrent** — RunService가 해당 시도가 활성이고 원래 버전과 같을 때만 결과를 저장한다.
- **Validator · Verify [Invalid] → RunStore · Fail** — 필수 조회 누락이나 인용 오류를 실패로 기록한다.
- **CodexGateway · Investigate [Failed] → RunStore · Fail** — 시간 초과, 거절 또는 스트림 단절의 사유를 기록한다.

각 건의 저장과 함께 실행 건수를 다시 집계한다. 버전이 바뀌었다면 해당 건은 `stale`이다. 재시도는 기존 건의 사본을 그대로 사용하고 `attempt_no`만 늘린다.

## 조회 도구가 돌려줄 수 있는 증빙을 결정한다

EvidenceTools가 Codex의 MCP 요청을 받는다. 브라우저의 사용자 세션으로 이 경로에 접근할 수 없다.

```jobflow
orchestrator: EvidenceTools
Object: EvidenceTools, ScopeRegistry, SnapshotReader, ReadLog
EvidenceTools.Call --> ScopeRegistry.Check
ScopeRegistry.Check.Denied --> EvidenceTools.Reject
ScopeRegistry.Check.Allowed --> SnapshotReader.Select
SnapshotReader.Select.Found --> ReadLog.RecordIds
SnapshotReader.Select.Empty --> ReadLog.RecordEmpty
SnapshotReader.Select.Incomplete --> ReadLog.RecordError
ReadLog.RecordIds --> EvidenceTools.Reply
ReadLog.RecordEmpty --> EvidenceTools.ReplyEmpty
ReadLog.RecordError --> EvidenceTools.Fail
```

- **EvidenceTools · Call → ScopeRegistry · Check** — EvidenceTools가 전용 토큰과 활성 시도, 단계, 호출 한도를 확인한다.
- **ScopeRegistry · Check [Denied] → EvidenceTools · Reject** — 만료된 범위나 비허용 조회면 자료를 숨기고 오류를 반환한다.
- **ScopeRegistry · Check [Allowed] → SnapshotReader · Select** — EvidenceTools가 지정된 청구서의 사본에서 필요한 종류만 읽는다.
- **SnapshotReader · Select [Found] → ReadLog · RecordIds** — 반환할 자료 ID를 시도에 연결한다.
- **SnapshotReader · Select [Empty] → ReadLog · RecordEmpty** — 조회는 성공했으나 자료가 없다는 사실을 남긴다.
- **SnapshotReader · Select [Incomplete] → ReadLog · RecordError** — 읽기 실패나 일부 자료 누락을 오류로 기록한다.
- **ReadLog · RecordIds → EvidenceTools · Reply** — 조회 기록을 남긴 뒤 마스킹한 결과만 전달한다.
- **ReadLog · RecordEmpty → EvidenceTools · ReplyEmpty** — 빈 결과와 조회 완료를 함께 회신한다.
- **ReadLog · RecordError → EvidenceTools · Fail** — 읽을 수 없는 경우 정상적인 빈 배열과 다른 오류를 보낸다.

조회 기록이 저장되지 않아도 결과를 성공으로 인정하지 않는다. 동시에 여러 조회가 들어오면 시도별 호출 순번을 원자적으로 배정한다.

## 중단과 재시도를 구별한다

실행기가 중단을 확정한 시점과 최종 결과 저장 시점 중 앞선 커밋이 우선한다.

```jobflow
orchestrator: RunService
Object: RunService, RunStore, ScopeRegistry, CodexGateway
RunService.Cancel --> RunStore.CancelIfOpen
RunStore.CancelIfOpen.Cancelled --> ScopeRegistry.Revoke
ScopeRegistry.Revoke --> CodexGateway.Disconnect
RunStore.CancelIfOpen.Finished --> RunService.ShowCurrent
RunService.Retry --> RunStore.RequeueFailed
RunStore.RequeueFailed.Stale --> RunService.RequireNewRun
RunService.OnRestart --> RunStore.CloseInterrupted
```

- **RunService · Cancel → RunStore · CancelIfOpen** — 요청자의 권한을 확인한 뒤 대기·실행 중인 건을 닫는다.
- **RunStore · CancelIfOpen [Cancelled] → ScopeRegistry · Revoke** — RunService가 중단 건의 남은 조회 범위를 회수한다.
- **ScopeRegistry · Revoke → CodexGateway · Disconnect** — RunService가 해당 SSE 연결을 정리한다.
- **RunStore · CancelIfOpen [Finished] → RunService · ShowCurrent** — 먼저 끝난 실행을 중단 상태로 바꾸지 않는다.
- **RunService · Retry → RunStore · RequeueFailed** — 원래 실패 건과 자료 버전을 검사해 대기열에 넣는다.
- **RunStore · RequeueFailed [Stale] → RunService · RequireNewRun** — 버전이 달라지면 새 조사를 요구한다.
- **RunService · Restart → RunStore · CloseInterrupted** — 끊긴 활성 시도에 실패를 기록하고 미시작 건만 이어받는다.

## 결정과 일정을 한 번만 저장한다

ReviewService가 DB 쓰기 트랜잭션 안에서 결정, 선택적 일정, 감사 이벤트, 원래 응답을 함께 보관한다.

```jobflow
orchestrator: ReviewService
Object: ReviewService, Access, CommandStore, DecisionRules, ReviewStore
ReviewService.Decide --> Access.Check
Access.Check.Denied --> ReviewService.Reject
Access.Check.Allowed --> CommandStore.Match
CommandStore.Match.Replay --> ReviewService.Existing
CommandStore.Match.Conflict --> ReviewService.Reject
CommandStore.Match.New --> DecisionRules.Validate
DecisionRules.Validate.Invalid --> ReviewService.Reject
DecisionRules.Validate.Record --> ReviewStore.SaveDecision
DecisionRules.Validate.Schedule --> ReviewStore.SaveWithSchedule
ReviewStore.SaveDecision --> CommandStore.Finish
ReviewStore.SaveWithSchedule --> CommandStore.Finish
```

- **ReviewService · Decide → Access · Check** — ReviewService가 사용자의 최신 쓰기 권한을 확인한다.
- **Access · Check [Denied] → ReviewService · Reject** — 권한을 잃은 요청에는 저장 결과를 반환하지 않는다.
- **Access · Check [Allowed] → CommandStore · Match** — ReviewService가 사용자별 요청 키와 본문을 대조한다.
- **CommandStore · Match [Replay] → ReviewService · Existing** — 같은 요청이면 최초 응답을 돌려준다.
- **CommandStore · Match [Conflict] → ReviewService · Reject** — 같은 키의 다른 내용은 거부한다.
- **CommandStore · Match [New] → DecisionRules · Validate** — ReviewService가 자료 버전, 현재 잔액, 선행 결정, 행동과 입력을 검사한다.
- **DecisionRules · Validate [Invalid] → ReviewService · Reject** — 잘못된 대상·입력·오래된 자료를 변경 없이 종료한다.
- **DecisionRules · Validate [Record] → ReviewStore · SaveDecision** — 내부 확인, 초안, 반려의 해당 본문을 기록한다.
- **DecisionRules · Validate [Schedule] → ReviewStore · SaveWithSchedule** — 승인한 일정 결정과 미결 일정 한 건을 기록한다.
- **ReviewStore · SaveDecision → CommandStore · Finish** — ReviewService가 감사 이력과 응답을 포함해 커밋한다.
- **ReviewStore · SaveWithSchedule → CommandStore · Finish** — 일정 생성 결과도 같은 요청 키로 복구할 수 있게 커밋한다.

어느 쓰기에서든 실패하면 관련 변경을 함께 롤백한다. 확인을 요청받은 명령은 현재 권한을 다시 검사하고 원래 주체의 키로만 조회한다.

## 최신 원장으로 일정을 다시 확인한다

검토한 시각과 현재 확인 시각을 따로 보존한다. 위 결정과 동일한 요청 키 규칙을 적용한다.

```jobflow
orchestrator: ReviewService
Object: ReviewService, ReviewStore, Ledger
ReviewService.Recheck --> ReviewStore.CheckDue
ReviewStore.CheckDue.NotReady --> ReviewService.Reject
ReviewStore.CheckDue.Ready --> Ledger.CurrentBalance
Ledger.CurrentBalance.Positive --> ReviewStore.KeepOpen
Ledger.CurrentBalance.Zero --> ReviewStore.Settle
Ledger.CurrentBalance.Negative --> ReviewStore.MarkException
Ledger.CurrentBalance.Unavailable --> ReviewService.KeepPrevious
```

- **ReviewService · Recheck → ReviewStore · CheckDue** — ReviewService가 미결 상태와 기한, 요청 버전을 검사한다.
- **ReviewStore · CheckDue [NotReady] → ReviewService · Reject** — 기한이 오지 않았거나 이미 끝났으면 이전 상태를 유지한다.
- **ReviewStore · CheckDue [Ready] → Ledger · CurrentBalance** — ReviewService가 청구서 ID로 확인 시점의 입금과 조정을 다시 조회한다.
- **Ledger · CurrentBalance [Positive] → ReviewStore · KeepOpen** — 확인 이력과 남은 잔액을 저장하고 일정을 유지한다.
- **Ledger · CurrentBalance [Zero] → ReviewStore · Settle** — 확인 시각과 0원 잔액을 남기고 일정을 마친다.
- **Ledger · CurrentBalance [Negative] → ReviewStore · MarkException** — 초과 입금으로 구분해 별도 대조를 요청한다.
- **Ledger · CurrentBalance [Unavailable] → ReviewService · KeepPrevious** — 원장 오류 시 이전 결과와 확인 이력 수를 유지한다.
