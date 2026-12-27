# 화면 배치와 장면 목록

| 화면 ID | 페이지 이름·Navigation 표기 | 실제 경로·진입점·접근 조건 | 관련 시나리오 | Layout 절·HTML | 근거·확인 상태 |
| --- | --- | --- | --- | --- | --- |
| `investigations` | 미수금 조사 · `목록` | `/investigations` · 홈 또는 최근 실행 · 조회자 이상 | N1~N4, N6~N7 | [배치](#investigations) · [시안](details/screens/investigations.html) | R1~R5 · 16장면 |
| `case-review` | 청구서 검토 · `상세` | `/investigations/:runId/cases/:caseId` · 거래처 선택 또는 직접 진입 · 열람 범위 검사 | N4~N7 | [배치](#case-review) · [시안](details/screens/case-review.html) | R3~R5 · 27장면 |

[설계 근거 R1~R5](system-design-to-be.md#적용-범위와-성공-기준) · [화면 이동 N1~N7](navigation.md) · [브라우저 확인](../../../../tests/test-history/AR-DESIGN-01.md)

제안하는 웹 경로는 두 개다. `/`는 목록으로 보낸다. 실행을 지정할 때 `?runId=…`를 사용한다. 청구서별 데이터와 검토 창은 같은 상세 화면의 장면이다. 하단 ‘시안 장면’ 선택과 HTML의 `#장면ID`는 설계 검토용이다. 기본 장면을 포함해 각 링크에서 같은 가상 자료를 재현한다. 직접 연 대기·진행 장면은 관찰할 수 있도록 멈춘 상태다.

## investigations

**미수금 조사** · [기본 화면](details/screens/investigations.html)

```layout
Screen V 상단 메뉴, 조사 조건, 원장 요약, 이전 미결 일정, 진행 안내, 조사 결과, 계산 안내
상단 메뉴 > 정산노트, 미수금 조사, 자료 구분, 사용자 역할
조사 조건 > 제목과 실행 상태, 기준일, 조사 단계, 조사 시작 또는 중단
원장 요약 > 장부 미수금 : 35, 잔액 대조 : 65
잔액 대조 V 세부 금액, 입금 비율
세부 금액 > 총 청구액, 입금 배정액, 반영 조정액
조사 결과 V 결과 도구, 청구서 행
결과 도구 > 거래처별 조사 건수, 거래처 또는 청구서 검색
청구서 행 > 거래처와 납기, 청구액, 입금액, 미수금, 원인 후보, 다음 행동
```

- **조건과 결과를 구분한다.** 기준일과 단계는 다음 요청의 값이다. 제목 아래 기간과 장부 합계는 마지막으로 접수한 실행에 해당한다. 진행 중에는 입력을 잠그고 중단을 제공한다.
- **총액과 검색 범위를 구분한다.** 짙은 녹색은 조사 당시의 전체 미수금이다. 막대와 범례는 입금 비율과 남은 금액 비율을 보인다. 이름·번호 검색은 결과 행과 표시 건수만 바꾼다. 숫자는 우측 정렬하며 상태를 글자로도 쓴다.
- **조사 결과와 복구**. 실패한 행에는 재시도 필요를 표시한다. 조사 단계가 낮아 근거가 없는 행과 구별한다. 접속이나 권한을 잃으면 이전 금액을 계속 보여 주지 않는다.
- **좁은 폭**. 약 820px 이하에서는 원장 요약과 상세 금액을 위아래로 쌓고 청구서 행을 카드로 바꾼다. 640px 이하에서는 기준일과 조사 단계 아래로 실행 버튼을 내린다. 도표의 숫자는 가로 비중의 예시다.

| 장면 ID·이름 | 관련 시나리오·진입 동작/조건 | 보이는 내용·다음 동작/결과 | HTML의 장면 링크·전환 방법 | 근거·확인/재현 상태 |
| --- | --- | --- | --- | --- |
| `complete` · 메일·후속 조치 | N1·N2·N3·N4·N6·N7 · 기본 화면 또는 3단계 완료 | 네 건의 금액과 조치 후보를 선택한다. | [메일·후속 조치](details/screens/investigations.html#complete) | R2·R3 · 시안 확인 |
| `followups` · 이전 조사의 미결 일정 | N6·N7 · 기한이 남은 일정이 있음 | 기준일을 바꿔도 미결 일정을 별도로 표시한다. 일정 열기로 최초 조사 건을 연다. | [이전 조사의 미결 일정](details/screens/investigations.html#followups) | R5 · 시안 확인 |
| `balances` · 잔액만 | N2 · 잔액만 선택 | 총액 460만 원과 조사 전 상태를 확인한다. | [잔액만](details/screens/investigations.html#balances) | R2 · 시안 확인 |
| `evidence` · 반품·계약 대조 | N2·N4 · 반품·계약 대조 선택 | 두 건은 근거 열람, 두 건은 추가 조사 안내가 보인다. | [반품·계약 대조](details/screens/investigations.html#evidence) | R3 · 시안 확인 |
| `start` · 첫 조사 | N1·N2·N3·N6·N7 · 실행 이력 없음 | 기준일과 단계를 고르고 조사 시작을 누른다. | [첫 조사](details/screens/investigations.html#start) | R1 · 시안 확인 |
| `loading` · 이전 조사 불러오기 | N1 · 직접 진입·새로고침 | 이전 실행을 확인하는 동안 자료를 감춘다. | [이전 조사 불러오기](details/screens/investigations.html#loading) | R1 · 시안 확인 |
| `running` · 조사 진행 중 | N1·N2·N3 · 실행 또는 재시도 접수 | 진행 수와 중단 버튼이 보인다. 직접 연 경우 결과 보기로 전환한다. | [조사 진행 중](details/screens/investigations.html#running) | R3 · 시안 확인 |
| `empty` · 조사 대상 없음 | N2 · 12월 14일 선택 | 대상 0건을 확인하고 기준일을 바꾼다. | [조사 대상 없음](details/screens/investigations.html#empty) | R2 · 시안 확인 |
| `filtered` · 검색 결과 없음 | N4 · 일치하는 검색어 없음 | 검색 초기화로 네 건을 다시 표시한다. | [검색 결과 없음](details/screens/investigations.html#filtered) | R2 · 시안 확인 |
| `partial` · 일부 조회 실패 | N3·N4 · 행복식품 메일 조회 실패 | 세 건은 열람하고 한 건만 다시 조사한다. | [일부 조회 실패](details/screens/investigations.html#partial) | R3 · 시안 확인 |
| `failed` · 전체 조회 실패 | N3 · 모든 건에서 조회 실패 | 장부 금액을 유지하고 전체 재시도한다. | [전체 조회 실패](details/screens/investigations.html#failed) | R3 · 시안 확인 |
| `offline` · Codex 연결 오류 | N2 · AI 준비 검사 실패 | 잔액만 보기로 전환한다. | [Codex 연결 오류](details/screens/investigations.html#offline) | R1 · 시안 확인 |
| `disconnected` · 결과 조회 끊김 | N1·N3 · 결과 조회 중 통신 끊김 | 새 실행을 만들지 않고 같은 조사 결과를 다시 연다. | [결과 조회 끊김](details/screens/investigations.html#disconnected) | R1 · 시안 확인 |
| `cancelled` · 조사 중단 | N3 · 조사 중단 선택 | 완료 자료 요약을 유지하고 새 조사 시작을 허용한다. | [조사 중단](details/screens/investigations.html#cancelled) | R3 · 시안 확인 |
| `denied` · 접근 거부 | N1·N2 · 권한 확인 실패 | 금액을 가리고 복구 후 다시 확인한다. | [접근 거부](details/screens/investigations.html#denied) | R4 · 시안 확인 |
| `readonly` · 조회자 화면 | N1·N4 · 조회자 세션 | 접수 버튼 없이 결과만 열람한다. | [조회자 화면](details/screens/investigations.html#readonly) | R4 · 시안 확인 |

## case-review

**청구서 검토** · [기본 화면](details/screens/case-review.html)

```layout
Screen V 상단 메뉴, 목록 복귀, 청구서 머리말, 잔액 계산, 비교 영역, 검토 안내
상단 메뉴 > 정산노트, 미수금 조사, 자료 구분, 사용자 역할
청구서 머리말 > 거래처와 청구 ID, 결정 상태, 조사 기준일과 단계
잔액 계산 > 청구액, 입금 배정액, 반영 조정액, 조사 당시 미수금
비교 영역 > 대조한 자료 : 54, 조사 의견 : 46
대조한 자료 V 조회 완료 수, 청구서, 입금, 반품, 계약, 관련 메일
조사 의견 V 원인 후보, 판단과 미확인 항목, 인용 자료, 권장 행동 또는 결과, 검토 버튼
```

- **머리말과 계산**. 거래처명, 청구서 ID, 납기, 조사 시점과 당시 잔액이 보인다. 입금 재확인 뒤에도 상단은 조사 당시 금액으로 고정한다. 최신 금액과 확인 시각은 오른쪽 결과 영역에 표시한다.
- **근거와 판단**. 왼쪽에서 청구·입금·반품·계약·메일 자료를 펼친다. 오른쪽 인용 ID를 누르면 같은 자료가 열리고 키보드 초점이 이동한다. 메일을 조회하지 않은 2단계에서는 관련 메일 행을 생략한다.
- **읽기 전용과 충돌**. 읽기 권한만 있거나 이미 결정이 있으면 검토 버튼을 표시하지 않는다. 자료 변경은 새 조사로 안내한다. 대상이 없거나 접근할 수 없으면 자료 대신 복귀 동작을 표시한다.
- **좁은 폭**. 820px 이하에서는 증빙을 먼저, 의견을 그 아래에 둔다. 640px 이하에서는 금액 네 개를 두 줄로 배열하고 기준일을 거래처 아래에 둔다. 모달은 화면 안에서 세로로 스크롤된다.

### 담당자 검토 창

```layout
Dialog V 제목 행, 대상 거래처와 차액, 편집 필드, 입력 오류, 영향 안내, 동작
제목 행 > 조치 이름, 닫기
동작 > 취소, 승인 또는 반려 확정
```

검토 창은 내부 확인, 문안, 재확인 일시, 반려 사유 중 선택한 조치에 필요한 필드만 표시한다. 입력 오류는 같은 창에서 바로 고친다. 저장 중에는 버튼을 잠근다. 닫기·Esc는 저장 없이 원래 청구서로 복귀한다. 반려는 사유와 확정이 모두 필요하다.

| 장면 ID·이름 | 관련 시나리오·진입 동작/조건 | 보이는 내용·다음 동작/결과 | HTML의 장면 링크·전환 방법 | 근거·확인/재현 상태 |
| --- | --- | --- | --- | --- |
| `return` · 대한상사 · 반품 | N4·N5 · 대한상사 선택 | 반품 승인과 조정 0원을 비교한다. | [대한상사 · 반품](details/screens/case-review.html#return) | R3 · 시안 확인 |
| `discount` · 미래유통 · 할인 조건 | N4·N5 · 미래유통 선택 | 10% 조항과 실적 부재를 대조한다. | [미래유통 · 할인 조건](details/screens/case-review.html#discount) | R3 · 시안 확인 |
| `unknown` · 행복식품 · 근거 부족 | N4·N5 · 행복식품 선택 | 정상 조회 후 차액의 근거가 없음을 확인한다. | [행복식품 · 근거 부족](details/screens/case-review.html#unknown) | R3 · 시안 확인 |
| `promise` · 우리산업 · 입금 약속 | N4·N5·N7 · 우리산업 선택 | 메일 M-44와 배정 0원을 확인한다. | [우리산업 · 입금 약속](details/screens/case-review.html#promise) | R3 · 시안 확인 |
| `conflict` · 서로 다른 증빙 | N4·N5 · 서로 다른 설명 두 건 | R-11과 M-15를 대조하고 내부 검토한다. | [서로 다른 증빙](details/screens/case-review.html#conflict) | R3 · 시안 확인 |
| `readonly` · 조회자 화면 | N4 · 조회자 세션 | 조사 의견 열람만 허용한다. | [조회자 화면](details/screens/case-review.html#readonly) | R4 · 시안 확인 |
| `loading` · 상세 불러오기 | N4 · 상세로 직접 진입 | 자료와 권한을 조회한다. | [상세 불러오기](details/screens/case-review.html#loading) | R1 · 시안 확인 |
| `error` · 상세 조회 실패 | N4 · 상세 조회 연결 실패 | 같은 건을 다시 조회한다. | [상세 조회 실패](details/screens/case-review.html#error) | R1 · 시안 확인 |
| `denied` · 접근 거부 | N4·N6 · 권한 만료 | 자료와 입력을 지우고 목록 복귀를 허용한다. | [접근 거부](details/screens/case-review.html#denied) | R4 · 시안 확인 |
| `missing` · 없는 조사 건 | N4 · 실행과 대상 불일치 | 내용 없이 목록으로 복귀한다. | [없는 조사 건](details/screens/case-review.html#missing) | R4 · 시안 확인 |
| `review` · 내부 확인 검토 | N5 · 반품·할인·충돌 확인 선택 | 내부 확인 내용을 수정하고 승인하거나 취소한다. | [내부 확인 검토](details/screens/case-review.html#review) | R4 · 시안 확인 |
| `draft` · 초안 검토 | N5 · 확인 요청 초안 검토 | 제목과 내용을 고치고 저장한다. 외부 발신은 없다. | [초안 검토](details/screens/case-review.html#draft) | R4 · 시안 확인 |
| `schedule` · 일정 검토 | N5 · 재확인 일정 검토 | 약속일 다음 날 09시를 수정하거나 승인한다. | [일정 검토](details/screens/case-review.html#schedule) | R4 · 시안 확인 |
| `reject` · 반려 사유 입력 | N5 · 반려 버튼 선택 | 사유를 입력하고 확정하거나 취소한다. | [반려 사유 입력](details/screens/case-review.html#reject) | R4 · 시안 확인 |
| `invalid` · 입력 오류 | N5·N6 · 필수 항목 누락 | 예시는 빈 본문이다. 내용을 수정해 다시 제출한다. | [입력 오류](details/screens/case-review.html#invalid) | R4 · 시안 확인 |
| `saving` · 저장 중 | N5·N6 · 승인 또는 반려 전송 | 중복 입력을 잠그고 결과를 기다린다. | [저장 중](details/screens/case-review.html#saving) | R4 · 시안 확인 |
| `uncertain` · 저장 결과 확인 중 | N6 · 저장 응답 유실 | 저장 결과 확인으로 이전 초안을 복원한다. | [저장 결과 확인 중](details/screens/case-review.html#uncertain) | R4 · 시안 확인 |
| `stale` · 자료 변경 | N6 · 저장 전 원장 변경 | 결정을 잠그고 새 조사로 이동한다. | [자료 변경](details/screens/case-review.html#stale) | R4 · 시안 확인 |
| `confirmed` · 확인 기록 저장 | N6 · 내부 확인 승인 | 기록한 문구와 원래 잔액을 확인한다. | [확인 기록 저장](details/screens/case-review.html#confirmed) | R4 · 시안 확인 |
| `saved` · 초안 저장 | N6 · 초안 승인 | 문안과 미발송 표시를 확인한다. | [초안 저장](details/screens/case-review.html#saved) | R4 · 시안 확인 |
| `rejected` · 제안 반려 | N6 · 반려 확정 | 사유를 읽고 필요하면 새 조사로 이동한다. | [제안 반려](details/screens/case-review.html#rejected) | R4 · 시안 확인 |
| `scheduled` · 일정 등록 | N6·N7 · 일정 승인 | 예정 시각을 표시하고 기한 전 확인을 잠근다. | [일정 등록](details/screens/case-review.html#scheduled) | R4·R5 · 시안 확인 |
| `due` · 입금 확인 가능 | N7 · 서버 시각이 기한에 도달 | 담당자가 직접 입금 재확인을 누른다. | [입금 확인 가능](details/screens/case-review.html#due) | R5 · 시안 확인 |
| `outstanding` · 일부 입금 | N7 · 300만 원 입금 | 현재 잔액 100만 원을 표시하고 재확인을 허용한다. | [일부 입금](details/screens/case-review.html#outstanding) | R5 · 시안 확인 |
| `paid` · 정산 확인 | N7 · 누계 400만 원 입금 | 현재 잔액 0원을 표시하고 일정을 닫는다. | [정산 확인](details/screens/case-review.html#paid) | R5 · 시안 확인 |
| `overpaid` · 초과 입금 | N7 · 410만 원 입금 | 초과분을 표시하고 별도 대조가 필요함을 안내한다. | [초과 입금](details/screens/case-review.html#overpaid) | R5 · 시안 확인 |
| `checkerror` · 재확인 실패 | N7 · 최신 원장 조회 실패 | 이전 확인값과 일정을 유지하고 다시 확인한다. | [재확인 실패](details/screens/case-review.html#checkerror) | R5 · 시안 확인 |

### 시안의 범위

시안은 로컬 HTML과 공용 [스타일](details/screens/assets/styles.css), [장면 제어](details/screens/assets/preview.js)로 동작한다. 날짜 선택지는 비교용 두 날짜로 제한했다. 변경된 문안과 결과는 현재 시연을 위한 임시 값이다. 다시 열면 기본 예시로 돌아갈 수 있다. 실제 인증, 자료 저장과 모델 실행은 [목표 구조](system-design-to-be.md#목표-구조)에 따라 구현한다.
