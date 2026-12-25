# React 웹 내부 흐름

[설계서](../../system-design-to-be.md) · [업무 전체](macro.md) · [서비스 간 흐름](system.md) · [React](web.md) · [업무 서버](receivables.md) · [상태와 테스트](../../scenario-state-analysis.md)

React 라우트 두 개와 API 클라이언트를 조율한다. 아래 이름은 구현을 위한 제안이다. [장면별 HTML](../../screen-layout.md)에서는 네트워크 요청을 예시 결과로 대신한다.

## 목록을 열고 실행을 추적한다

InvestigationsPage가 화면 수명과 조회 대기를 관리한다. 사용자가 검색해도 합계를 다시 계산하지 않는다.

```jobflow
orchestrator: InvestigationsPage
Object: InvestigationsPage, RunForm, RunApi, Poller, ResultList
InvestigationsPage.Open --> RunApi.Latest
RunApi.Latest.Empty --> RunForm.Show
RunApi.Latest.Found --> Poller.Watch
RunForm.OnSubmit --> RunApi.Start
RunApi.Start.Accepted --> Poller.Watch
RunApi.Start.Rejected --> RunForm.ShowIssue
Poller.OnTick --> RunApi.Read
RunApi.Read.Ok --> ResultList.Render
RunApi.Read.Terminal --> Poller.Stop
RunApi.Read.Offline --> ResultList.ShowReconnect
ResultList.OnSearch --> ResultList.Filter
ResultList.OnOpen --> InvestigationsPage.OpenCase
InvestigationsPage.Unmount --> Poller.Stop
```

- **InvestigationsPage · Open → RunApi · Latest** — 목록이 지정된 실행 번호가 없을 때에만 최근 실행을 묻는다.
- **RunApi · Latest [Empty] → RunForm · Show** — 목록이 실행 이력이 없는 사용자에게 조건 입력을 보여 준다.
- **RunApi · Latest [Found] → Poller · Watch** — 목록이 이전 실행 번호로 진행 조회를 연결한다.
- **RunForm · Submit → RunApi · Start** — 목록이 유효한 조건을 한 요청 키로 제출한다.
- **RunApi · Start [Accepted] → Poller · Watch** — 접수한 실행 번호로 상태 추적을 시작한다.
- **RunApi · Start [Rejected] → RunForm · ShowIssue** — 입력을 남겨 둔 채 단계나 설정을 바꿀 수 있게 한다.
- **Poller · Tick → RunApi · Read** — 목록이 현재 실행에 한해 상태를 조회한다.
- **RunApi · Read [Ok] → ResultList · Render** — 목록이 해당 실행의 금액과 완료한 결과를 그리고 이전 미결 일정을 별도로 표시한다.
- **RunApi · Read [Terminal] → Poller · Stop** — 최종 상태를 표시한 뒤 반복 조회를 종료한다.
- **RunApi · Read [Offline] → ResultList · ShowReconnect** — 연결 오류와 다시 읽기 동작을 표시한다.
- **ResultList · Search → ResultList · Filter** — 목록이 받은 행 중 검색어가 맞는 항목만 표시한다.
- **ResultList · Open → InvestigationsPage · OpenCase** — 선택한 행의 실행과 조사 건 ID로 상세 주소를 만든다. 이전 일정은 원래 실행으로 연결한다.
- **InvestigationsPage · Unmount → Poller · Stop** — 페이지를 나갈 때 조회 대기만 해제한다.

`Read.Ok`는 유효한 응답의 표시, `Read.Terminal`은 그중 종료 조건을 뜻한다. 폴링은 한 번에 한 요청만 보내며 이전 실행의 응답은 적용하지 않는다.

## 실패를 복구하거나 중단한다

조사 취소는 사용자가 직접 누른 경우에만 전송한다.

```jobflow
orchestrator: InvestigationsPage
Object: InvestigationsPage, ResultList, RunApi, Poller
ResultList.OnRetry --> RunApi.Retry
RunApi.Retry.Accepted --> Poller.Watch
RunApi.Retry.Changed --> ResultList.OfferNewRun
ResultList.OnReconnect --> RunApi.Read
ResultList.OnCancel --> RunApi.Cancel
RunApi.Cancel.Confirmed --> Poller.Stop
RunApi.Cancel.Conflict --> RunApi.Read
```

- **ResultList · Retry → RunApi · Retry** — 목록이 실패 건 ID만 골라 서버에 보낸다.
- **RunApi · Retry [Accepted] → Poller · Watch** — 같은 실행 번호에서 새 시도의 진행을 읽는다.
- **RunApi · Retry [Changed] → ResultList · OfferNewRun** — 자료 변경 시 새 조사 시작을 안내한다.
- **ResultList · Reconnect → RunApi · Read** — 목록이 마지막으로 읽던 실행으로 다시 연결한다.
- **ResultList · Cancel → RunApi · Cancel** — 목록이 현재 실행의 중단을 요청한다.
- **RunApi · Cancel [Confirmed] → Poller · Stop** — 중단 상태와 완료한 건을 표시하고 조회를 끝낸다.
- **RunApi · Cancel [Conflict] → RunApi · Read** — 완료와 경합한 경우 서버 상태를 다시 조회한다.

## 근거를 대조하고 결정한다

CaseReviewPage가 조회와 검토 창을 관리한다. 창을 닫는 행동은 어떤 저장 명령도 만들지 않는다.

```jobflow
orchestrator: CaseReviewPage
Object: CaseReviewPage, CaseApi, EvidencePanel, ReviewDialog, CaseResult
CaseReviewPage.Open --> CaseApi.Read
CaseApi.Read.Ok --> EvidencePanel.Show
CaseApi.Read.Ok --> CaseResult.Show
CaseApi.Read.Denied --> CaseReviewPage.Clear
CaseResult.OnCite --> EvidencePanel.Reveal
CaseResult.OnReview --> ReviewDialog.Open
ReviewDialog.OnDismiss --> CaseReviewPage.RestoreFocus
ReviewDialog.OnConfirm --> CaseApi.Decide
CaseApi.Decide.Stored --> CaseApi.Read
CaseApi.Decide.Changed --> CaseResult.Lock
CaseApi.Decide.Unknown --> CaseApi.Lookup
CaseApi.Lookup.Found --> CaseApi.Read
CaseApi.Lookup.Absent --> CaseApi.Decide
```

- **CaseReviewPage · Open → CaseApi · Read** — 상세 화면이 두 식별자로 권한과 근거를 조회한다.
- **CaseApi · Read [Ok] → EvidencePanel · Show** — 상세 화면이 청구서별로 대조할 자료를 제공한다.
- **CaseApi · Read [Ok] → CaseResult · Show** — 같은 응답으로 제안과 현재 결정을 일치시킨다.
- **CaseApi · Read [Denied] → CaseReviewPage · Clear** — 상세 화면이 이전 발췌와 편집값을 지운다.
- **CaseResult · Cite → EvidencePanel · Reveal** — 상세 화면이 선택된 근거를 펼치고 해당 행으로 초점을 보낸다.
- **CaseResult · Review → ReviewDialog · Open** — 승인하거나 반려할 내용을 미리 채운다.
- **ReviewDialog · Dismiss → CaseReviewPage · RestoreFocus** — 편집값을 버리고 원래 버튼으로 돌아간다.
- **ReviewDialog · Confirm → CaseApi · Decide** — 상세 화면이 검증한 본문과 버전, 키를 전송한다.
- **CaseApi · Decide [Stored] → CaseApi · Read** — 상세 화면이 확정된 결과를 다시 읽는다.
- **CaseApi · Decide [Changed] → CaseResult · Lock** — 자료가 바뀌면 결정을 막고 새 조사를 안내한다.
- **CaseApi · Decide [Unknown] → CaseApi · Lookup** — 응답이 불확실하면 같은 명령 키로 조회한다.
- **CaseApi · Lookup [Found] → CaseApi · Read** — 기존 결정과 생성한 후속 내역을 불러온다.
- **CaseApi · Lookup [Absent] → CaseApi · Decide** — 이전 요청 본문이 남아 있으면 같은 키로 다시 전송한다.

권한 오류와 없는 자료는 원문 없는 장면으로 분리한다. 입력 오류는 검토 창에서 고친다. 새로고침 후 본문이 없으면 명령을 조회한 뒤 사용자의 재입력을 기다린다.

## 입금 확인 결과를 비교한다

기한이 지난 미결 일정만 확인할 수 있다. 새 값은 조사 당시 금액과 구분한다.

```jobflow
orchestrator: CaseReviewPage
Object: CaseReviewPage, CaseResult, CaseApi
CaseResult.OnRecheck --> CaseApi.Check
CaseApi.Check.Open --> CaseResult.ShowRemaining
CaseApi.Check.Closed --> CaseResult.ShowOutcome
CaseApi.Check.Conflict --> CaseApi.Read
CaseApi.Check.Unavailable --> CaseResult.ShowRetry
```

- **CaseResult · Recheck → CaseApi · Check** — 상세 화면이 일정 번호와 버전으로 확인을 요청한다.
- **CaseApi · Check [Open] → CaseResult · ShowRemaining** — 남은 금액과 다음 재확인 버튼을 보여 준다.
- **CaseApi · Check [Closed] → CaseResult · ShowOutcome** — 정산 확인과 초과 입금 결과를 구분해 표시한다.
- **CaseApi · Check [Conflict] → CaseApi · Read** — 다른 창에서 이미 확인했다면 최신 기록을 읽는다.
- **CaseApi · Check [Unavailable] → CaseResult · ShowRetry** — 조회가 지연되면 마지막 확인값을 유지한다.
