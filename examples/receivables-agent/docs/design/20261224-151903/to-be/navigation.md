# 미수금 조사 화면 이동

[설계서](system-design-to-be.md) · [업무 API 경로](system-design-to-be.md#웹-업무-api) · [장면별 배치](screen-layout.md) · [상태와 테스트](scenario-state-analysis.md)

두 React 페이지의 제안 동작이다. 본문의 `/start` 등은 업무 API 표와 대응한다. 화면 확인 링크는 해당 장면을 로컬 가상 자료로 연다. 제품의 주소와 시안의 파일명은 [배치 문서](screen-layout.md)에 대응시켰다.

## N1 최근 조사를 다시 연다

조회자와 담당자는 `/investigations`를 직접 열거나 상단 ‘미수금 조사’를 선택한다. 실행 ID가 주소에 있으면 그 조회를 우선한다.

```navigation
목록 --> 목록(이전 조사 불러오기) : 목록 열기
목록(이전 조사 불러오기) --> (/latest) : 최근 조사 요청
목록(이전 조사 불러오기) --> (/run) : 지정한 실행 다시 열기
(/latest) --> 목록(첫 조사) : 이력 없음
(/latest) --> (/run) : 최근 실행 있음
(/latest) --> 목록(접근 거부) : 권한 없음
(/run) --> 목록(메일·후속 조치) : 결과 수신
(/run) --> 목록(조회자 화면) : 조회 전용
(/run) --> 목록(조사 진행 중) : 아직 진행 중
(/run) --> 목록(접근 거부) : 권한 변경
(/run) --> 목록(결과 조회 끊김) : 연결 실패
목록(결과 조회 끊김) --> (/run) : 같은 실행 다시 조회
목록(접근 거부) --> (/latest) : 권한 복구 후 재확인
```

대기할 때 다른 실행의 자료를 잠시 보여 주지 않는다. 조회자는 실행·결정 버튼 없이 내역을 읽는다. 최근 실행의 단계별 결과는 N2, 진행·오류 복구는 N3으로 이어진다. `/latest` 자체가 끊기면 같은 연결 오류 장면에서 최근 실행부터 다시 요청한다.

#### 화면 확인 링크

| 페이지 | 기본 화면과 장면 | Layout |
| --- | --- | --- |
| 미수금 조사 · `목록` | [기본](details/screens/investigations.html) · [이전 조사 불러오기](details/screens/investigations.html#loading) · [첫 조사](details/screens/investigations.html#start) · [접근 거부](details/screens/investigations.html#denied) · [메일·후속 조치](details/screens/investigations.html#complete) · [조회자 화면](details/screens/investigations.html#readonly) · [조사 진행 중](details/screens/investigations.html#running) · [결과 조회 끊김](details/screens/investigations.html#disconnected) | [배치](screen-layout.md#investigations) |

## N2 기준일과 단계를 정해 조사한다

담당자가 목록 상단에서 기준일과 조사 단계를 고르고 ‘조사 시작’을 누른다. 12월 14일은 빈 결과, 24일은 네 건으로 준비했다.

```navigation
목록 --> (validate) : 기준일과 단계 선택
목록(첫 조사) --> (validate) : 첫 실행
(validate) --> 목록 : 잘못된 값 수정
(validate) --> (/start) : 조사 시작
(/start) --> 목록(Codex 연결 오류) : AI 준비 실패
목록(Codex 연결 오류) --> (/start) : 잔액만 선택
(/start) --> 목록(접근 거부) : 쓰기 거절
(/start) --> 목록(조사 진행 중) : 실행 접수
목록(조사 진행 중) --> (/run) : 진행 조회
(/run) --> 목록(조사 대상 없음) : 대상 없음
(/run) --> 목록(잔액만) : 잔액 산출
(/run) --> 목록(반품·계약 대조) : 반품과 계약 대조
(/run) --> 목록(메일·후속 조치) : 메일과 조치까지 확인
목록(조사 대상 없음) --> (validate) : 다른 기준일 선택
```

실제 화면은 접수한 실행 ID로 결과를 조회한다. 금액만 보거나 대상이 없으면 모델 호출이 필요 없다. 시안은 고정 선택지로 날짜 오류를 방지하고 이 두 가지 빠른 결과의 대기를 생략한다. `evidence` 단계의 단서 없는 건은 메일 단계에서 추가 조사한다.

#### 화면 확인 링크

| 페이지 | 기본 화면과 장면 | Layout |
| --- | --- | --- |
| 미수금 조사 · `목록` | [기본](details/screens/investigations.html) · [첫 조사](details/screens/investigations.html#start) · [Codex 연결 오류](details/screens/investigations.html#offline) · [접근 거부](details/screens/investigations.html#denied) · [조사 진행 중](details/screens/investigations.html#running) · [조사 대상 없음](details/screens/investigations.html#empty) · [잔액만](details/screens/investigations.html#balances) · [반품·계약 대조](details/screens/investigations.html#evidence) · [메일·후속 조치](details/screens/investigations.html#complete) | [배치](screen-layout.md#investigations) |

## N3 중단하거나 실패한 건만 다시 조사한다

담당자는 진행 중인 실행을 중단할 수 있다. 일부 또는 전체 조회가 실패했다면 이미 끝낸 건을 유지한 채 실패 건만 다시 요청한다.

```navigation
목록(조사 진행 중) --> (/cancel) : 조사 중단
(/cancel) --> 목록(조사 중단) : 미완료 건 중단
(/cancel) --> (/run) : 이미 완료되어 최신 상태 확인
목록(조사 진행 중) --> (/run) : 진행 확인
(/run) --> 목록(일부 조회 실패) : 일부 실패
(/run) --> 목록(전체 조회 실패) : 전체 실패
(/run) --> 목록(결과 조회 끊김) : 응답 유실
목록(결과 조회 끊김) --> (/run) : 결과 다시 조회
목록(일부 조회 실패) --> (/retry) : 실패 한 건 재시도
목록(전체 조회 실패) --> (/retry) : 실패 전체 재시도
(/retry) --> 목록(조사 진행 중) : 선행 결과 보존
(/retry) --> 목록(첫 조사) : 재시도 불가로 새 조사 선택
(/run) --> 목록(메일·후속 조치) : 조사 완료
목록(조사 중단) --> 목록(첫 조사) : 새 조사 준비
```

진행 중에 창을 닫아도 중단하지 않는다. 실패한 원인이 자료 버전 변경이면 새 조사를 권한다. 중단한 건을 다시 열면 저장을 막는다. 시안의 진행 중 장면은 직접 열면 멈춰 있고 ‘결과 보기’로 마칠 수 있다. 폼에서 시작하면 예시 결과로 전환한다.

#### 화면 확인 링크

| 페이지 | 기본 화면과 장면 | Layout |
| --- | --- | --- |
| 미수금 조사 · `목록` | [기본](details/screens/investigations.html) · [조사 진행 중](details/screens/investigations.html#running) · [조사 중단](details/screens/investigations.html#cancelled) · [일부 조회 실패](details/screens/investigations.html#partial) · [전체 조회 실패](details/screens/investigations.html#failed) · [결과 조회 끊김](details/screens/investigations.html#disconnected) · [첫 조사](details/screens/investigations.html#start) · [메일·후속 조치](details/screens/investigations.html#complete) | [배치](screen-layout.md#investigations) |

## N4 거래처를 찾고 근거를 대조한다

목록의 거래처명이나 청구서 번호로 검색한다. 유효한 결과를 선택하거나 `/investigations/:runId/cases/:caseId`를 직접 열어 상세를 읽는다.

```navigation
목록 --> (filter) : 거래처 또는 청구서 검색
(filter) --> 목록(검색 결과 없음) : 일치 항목 없음
목록(검색 결과 없음) --> 목록 : 검색 초기화
(filter) --> 목록 : 해당 행 표시
목록 --> 상세 : 조사 결과 선택
상세 --> 상세(상세 불러오기) : 진입 또는 새로고침
상세(상세 불러오기) --> (/case) : 두 ID와 권한 확인
(/case) --> 상세 : 자료와 의견 표시
(/case) --> 상세(조회자 화면) : 조회자
(/case) --> 상세(접근 거부) : 권한 없음
(/case) --> 상세(없는 조사 건) : 없는 조합
(/case) --> 상세(상세 조회 실패) : 접속 실패
상세(상세 조회 실패) --> (/case) : 다시 조회
상세 --> 상세 : 인용 ID로 자료 펼치기
상세 --> 목록 : 조사 목록 복귀
```

조회자의 자료 열람은 허용하고 승인 버튼은 숨긴다. 입금, 반품, 계약, 메일을 선택하면 해당 발췌를 펼친다. 모순된 증빙은 양쪽을 함께 표시한다. 접근 거부·없는 대상·오류일 때도 ‘조사 목록’으로 돌아갈 수 있다. 복귀 시 같은 실행을 다시 읽는다. 검색은 화면에 표시되는 행만 좁힌다.

#### 화면 확인 링크

| 페이지 | 기본 화면과 장면 | Layout |
| --- | --- | --- |
| 미수금 조사 · `목록` | [기본](details/screens/investigations.html) · [검색 결과 없음](details/screens/investigations.html#filtered) · [메일·후속 조치](details/screens/investigations.html#complete) · [반품·계약 대조](details/screens/investigations.html#evidence) · [일부 조회 실패](details/screens/investigations.html#partial) · [조회자 화면](details/screens/investigations.html#readonly) | [배치](screen-layout.md#investigations) |
| 청구서 검토 · `상세` | [기본](details/screens/case-review.html) · [상세 불러오기](details/screens/case-review.html#loading) · [조회자 화면](details/screens/case-review.html#readonly) · [접근 거부](details/screens/case-review.html#denied) · [없는 조사 건](details/screens/case-review.html#missing) · [상세 조회 실패](details/screens/case-review.html#error) · [대한상사 · 반품](details/screens/case-review.html#return) · [미래유통 · 할인 조건](details/screens/case-review.html#discount) · [행복식품 · 근거 부족](details/screens/case-review.html#unknown) · [우리산업 · 입금 약속](details/screens/case-review.html#promise) · [서로 다른 증빙](details/screens/case-review.html#conflict) | [배치](screen-layout.md#case-review) |

## N5 제안을 검토하고 내용을 수정한다

담당자는 완료 또는 일부 실패한 실행 안에서 검증된 청구서 한 건을 연다. 원인 후보와 근거에 따라 검토할 양식이 달라진다.

```navigation
상세 --> 상세(내부 확인 검토) : 내부 확인 기록
상세 --> 상세(초안 검토) : 확인 요청 문안
상세 --> 상세(일정 검토) : 입금 재확인 일시
상세 --> 상세(반려 사유 입력) : 반려 사유
상세(내부 확인 검토) --> (validate_decision) : 기록 승인
상세(초안 검토) --> (validate_decision) : 초안 승인
상세(일정 검토) --> (validate_decision) : 일정 승인
상세(반려 사유 입력) --> (validate_decision) : 반려 확정
(validate_decision) --> 상세(입력 오류) : 입력 수정 필요
상세(입력 오류) --> (validate_decision) : 수정 후 제출
(validate_decision) --> 상세(저장 중) : 최종 내용으로 요청
```

닫기·취소·Esc는 원래 건으로 복귀하며 서버에 보내지 않는다. 사유가 공백이거나 약속일 이전의 시각이면 같은 창에 머문다. 입력 오류 직접 링크는 대표적인 빈 본문을 보여 준다. 허용한 형식만 N6의 결정 요청으로 이어진다.

#### 화면 확인 링크

| 페이지 | 기본 화면과 장면 | Layout |
| --- | --- | --- |
| 청구서 검토 · `상세` | [기본](details/screens/case-review.html) · [내부 확인 검토](details/screens/case-review.html#review) · [초안 검토](details/screens/case-review.html#draft) · [일정 검토](details/screens/case-review.html#schedule) · [반려 사유 입력](details/screens/case-review.html#reject) · [입력 오류](details/screens/case-review.html#invalid) · [저장 중](details/screens/case-review.html#saving) · [대한상사 · 반품](details/screens/case-review.html#return) · [미래유통 · 할인 조건](details/screens/case-review.html#discount) · [행복식품 · 근거 부족](details/screens/case-review.html#unknown) · [우리산업 · 입금 약속](details/screens/case-review.html#promise) · [서로 다른 증빙](details/screens/case-review.html#conflict) | [배치](screen-layout.md#case-review) |

## N6 결정 저장과 충돌을 확인한다

승인 또는 반려를 제출하면 중복 입력을 막고 요청 결과를 기다린다. 저장 응답과 권한을 다시 확인하기 전에는 성공 표시를 하지 않는다.

```navigation
상세(저장 중) --> (/decide) : 요청 키와 버전 전송
(/decide) --> 상세(저장 결과 확인 중) : 응답 끊김
상세(저장 결과 확인 중) --> (/command) : 같은 요청 확인
(/command) --> (/decide) : 미반영이면 같은 키와 본문
(/command) --> (/case) : 이전 기록 확인
(/decide) --> (/case) : 저장 완료 또는 기존 결정
(/decide) --> 상세(입력 오류) : 내용 수정
(/decide) --> 상세(접근 거부) : 권한 회수
(/decide) --> 상세(자료 변경) : 입금이나 증빙 변경
상세(자료 변경) --> 목록(첫 조사) : 최신 자료로 새 조사
(/case) --> 상세(확인 기록 저장) : 내부 확인 기록
(/case) --> 상세(초안 저장) : 미발송 초안
(/case) --> 상세(일정 등록) : 일정 등록
(/case) --> 상세(제안 반려) : 반려 확정
상세(제안 반려) --> 목록(첫 조사) : 새 조사 준비
상세(일정 등록) --> 목록(이전 조사의 미결 일정) : 목록 복귀
```

담당자가 목록으로 돌아가면 해당 행의 후속 상태를 확인한다. 저장 중에는 같은 결정을 다시 생성하지 않는다. 자료 변경은 새 조사로, 다른 창의 선행 결정은 기존 기록 열람으로 연결한다. 저장 결과 확인 중 장면은 기존 초안이 복구되는 예다.

#### 화면 확인 링크

| 페이지 | 기본 화면과 장면 | Layout |
| --- | --- | --- |
| 미수금 조사 · `목록` | [기본](details/screens/investigations.html) · [첫 조사](details/screens/investigations.html#start) · [메일·후속 조치](details/screens/investigations.html#complete) · [이전 조사의 미결 일정](details/screens/investigations.html#followups) | [배치](screen-layout.md#investigations) |
| 청구서 검토 · `상세` | [기본](details/screens/case-review.html) · [저장 중](details/screens/case-review.html#saving) · [저장 결과 확인 중](details/screens/case-review.html#uncertain) · [입력 오류](details/screens/case-review.html#invalid) · [접근 거부](details/screens/case-review.html#denied) · [자료 변경](details/screens/case-review.html#stale) · [확인 기록 저장](details/screens/case-review.html#confirmed) · [초안 저장](details/screens/case-review.html#saved) · [일정 등록](details/screens/case-review.html#scheduled) · [제안 반려](details/screens/case-review.html#rejected) | [배치](screen-layout.md#case-review) |

## N7 약속일 이후 최신 입금을 확인한다

담당자가 일정이 등록된 청구서를 다시 연다. 시안은 일정 등록 뒤 하단 ‘기한 도래 보기’로 12월 30일을 재현한다.

```navigation
목록 --> 목록(이전 조사의 미결 일정) : 원래 실행과 연결된 일정 표시
목록(이전 조사의 미결 일정) --> 상세 : 일정 열기
목록 --> 상세 : 일정 등록된 거래처 선택
상세 --> (/case) : 일정과 서버 시각 확인
(/case) --> 상세(일정 등록) : 기한 전
(/case) --> 상세(입금 확인 가능) : 기한 도래
상세(입금 확인 가능) --> (/check) : 입금 재확인
(/check) --> 상세(일부 입금) : 잔액 남음
상세(일부 입금) --> (/check) : 추가 입금 후 재확인
(/check) --> 상세(정산 확인) : 잔액 0원
(/check) --> 상세(초과 입금) : 초과 입금
(/check) --> 상세(재확인 실패) : 조회 실패
상세(재확인 실패) --> (/check) : 다시 확인
(/check) --> (/case) : 이미 확인한 버전
상세(초과 입금) --> 목록(첫 조사) : 별도 대조 시작
상세(정산 확인) --> 목록 : 조사 목록으로 복귀
```

최근 조사가 빈 결과여도 미결 일정을 열 수 있다. 일정은 최초로 승인한 조사 건에 연결한다. 정상 경로는 300만 원 일부 입금과 100만 원 추가 입금을 차례로 확인한다. 이미 끝난 일정에는 재확인 버튼을 제공하지 않는다. 조회 오류가 나면 기존 결과를 남긴다. 초기 400만 원은 조사 시점 값으로 유지한다.

#### 화면 확인 링크

| 페이지 | 기본 화면과 장면 | Layout |
| --- | --- | --- |
| 미수금 조사 · `목록` | [기본](details/screens/investigations.html) · [첫 조사](details/screens/investigations.html#start) · [메일·후속 조치](details/screens/investigations.html#complete) · [이전 조사의 미결 일정](details/screens/investigations.html#followups) | [배치](screen-layout.md#investigations) |
| 청구서 검토 · `상세` | [기본](details/screens/case-review.html) · [일정 등록](details/screens/case-review.html#scheduled) · [입금 확인 가능](details/screens/case-review.html#due) · [일부 입금](details/screens/case-review.html#outstanding) · [정산 확인](details/screens/case-review.html#paid) · [초과 입금](details/screens/case-review.html#overpaid) · [재확인 실패](details/screens/case-review.html#checkerror) · [우리산업 · 입금 약속](details/screens/case-review.html#promise) | [배치](screen-layout.md#case-review) |
