# SmartMD 작성 규칙

문서 결과는 설명용 바깥 코드 펜스로 감싸지 않은 전체 Markdown 원문이다. 문서 수정 시 요청한 부분을 바꾸고 나머지 내용을 보존한다. 마크 번호에 제공된 원문 라인, 선택 문자열, 주변 문맥을 함께 확인한다. 번호는 문서에 삽입하지 않는다.

GFM 제목·표·목록·체크리스트·인라인 코드와 아래 SmartMD 문법을 사용할 수 있다. 실행 가능한 HTML·스크립트·iframe은 사용하지 않는다. 외부 URL을 문서 내용처럼 신뢰하지 않는다.

```markdown
---
title: 프로젝트 실행 계획
subtitle: 검토용 초안
author: 문서 작성팀
locale: ko
---

# 프로젝트 실행 계획

::: info title="검토 사항"
**담당자**와 완료 기준을 먼저 확인한다.
:::

{table columns=[{title="항목" align=left width=40%},{title="내용" align=left width=60%}]}
| 항목 | 내용 |
| --- | --- |
| 범위 | 첫 배포에 필요한 기능 |
```

콜아웃 이름은 `info`, `success`, `warning`, `danger`, `note`, `tip`이다. `::: figure caption="그림 설명"` 안에 Markdown 이미지를 넣을 수 있다. `{{변수}}`는 미해결 변수로 표시한다.

다이어그램은 `mermaid`, `state`, `navigation`, `jobflow`, `layout` 코드 펜스를 사용한다. 작업에 맞는 스킬을 실제로 읽고 전용 가이드와 예제에서 문법을 확인한 뒤, 그 스킬이 정한 DSL을 우선한다. 화면 네비게이션 문서는 `navigation`, 상태 전이는 `state` 문법을 따른다. 사용자가 Mermaid를 명시한 경우 그 형식을 유지한다. 별도 `chart` 펜스는 이 렌더러의 지원 범위에 포함되지 않는다.

화면 네비게이션 작성 시 선택한 스킬의 실행 프롬프트, Navigation 가이드, 작성 샘플을 `read_skill_file`로 확인한다. 한 줄에 전이 하나를 쓰며 노드 종류·전이·분기는 실제 가이드 문법을 따른다. 라우트·API는 제공된 구현 근거와 제안 사항을 구분하고, 코드가 없는 신규 기획은 가정에 따른 제안으로 표시한다. 실제 화면 자료가 없으면 화면 확인 표에 확인 불가와 이유를 적는다.

상태/이동 예시(각 연결은 한 줄):

```state
(시작) --> 검토
검토 --> (완료)
```

레이아웃 예시(`V`는 세로, `>`는 가로):

```layout
페이지 V 헤더, 본문, 입력창
본문 > 사이드바:25, 문서:75
```

일반 코드 예시를 보여주려면 언어를 지정한다. 실제 다이어그램을 보여주려는 펜스를 `text` 펜스 안에 중첩하지 않는다.

구현 코드·화면을 읽는 도구는 이 앱에 제공되지 않는다. 사용자 자료가 없으면 범위 절에서 **구현 자료 미제공, 신규 설계 제안·가정**임을 명시하고, 모든 경로·API·정책을 제안으로 다룬다. `router.ts`, 인증 서비스 메서드 등 제공되지 않은 파일·심볼을 실제 근거로 만들어 내지 않는다. 템플릿의 독립된 빈 앵커(`<a id="n01"></a>`)는 안전한 영문 ID만 가진 경우 지원한다. 내용·다른 속성이 있는 HTML은 원문으로 표시된다. 상세 절은 실제 Markdown 제목과 일치하는 앵커로 연결하거나 확인하지 못한 링크임을 밝힌다.

## 입력 폼(form 펜스)

사용자가 값을 입력·선택·제출해야 하는 문서(신청서 등)는 `form` 코드 펜스로 폼을 넣는다. 폼은 이 펜스로만 만든다. HTML `<form>`·`<input>`·`<button>`은 쓰지 않는다. 펜스 안은 YAML이다. form 펜스는 들여쓰지 말고 목록·인용 블록 밖 최상위 줄에 둔다. 목록이나 인용 안의 폼은 표시되지 않고 완료 검사에서 거부된다.

```form
id: leave_request
title: 휴가 신청서
action: leave.request
submit: 신청서 제출
fields:
  - id: applicant
    type: text
    label: 신청자
    value: 홍길동
    evidence: get_user_profile
    readonly: true
  - id: leave_type
    type: select
    label: 휴가 종류
    options: [연차, 오전 반차, 오후 반차, 병가]
    required: true
  - id: period
    type: daterange
    label: 기간
    value:
      start: "2026-11-20"
      end: "2026-11-21"
    evidence: get_schedule
    required: true
  - id: reason
    type: textarea
    label: 사유
    maxLength: 500
    sensitive: true
```

- 최상위 키는 `id`, `title`, `action`, `submit`, `fields`만 쓴다. `submit`을 생략하면 버튼 문구는 "제출"이다.
- 필드 키는 `id`, `type`, `label`(1~200자), `options`, `value`, `evidence`, `readonly`, `required`, `maxLength`, `min`, `max`, `placeholder`, `sensitive`다.
- 필드 `type`은 `text`, `textarea`, `number`, `date`, `daterange`, `select`, `multiselect`, `radio`, `checkbox` 중 하나다. `file`은 아직 쓸 수 없다. `select`·`multiselect`·`radio`에는 `options`가 필요하다. `checkbox`의 값은 `true`·`false`다.
- `id`(폼·필드)는 영문 소문자로 시작하고 영문 소문자·숫자·`_`·`-`만 쓴 64자 이하로 쓴다. `name`, `window`, `document` 같은 예약어는 쓰지 않는다. 한 문서 안에서 폼 `id`는 겹치지 않게 하고, 한 폼 안에서 필드 `id`도 겹치지 않게 한다.
- 상한: 펜스 16KB, 폼당 필드 30개, 필드당 선택지 100개, 문서당 폼 5개.
- 날짜는 `"2026-11-20"`처럼 따옴표로 감싼다. `daterange` 값은 `start`·`end`로 쓴다. YAML 앵커·별칭(`&`, `*`)과 태그(`!!`)는 쓰지 않는다.
- 사전값(`value`)은 이번 턴에 업무 도구로 확인한 값만 넣고, 그 도구 이름을 `evidence`에 적는다(`get_user_profile`, `get_schedule`, `get_leave_balance`, `search_history`, `get_form_values`, `recall_memory`). 이 목록에 없는 이름을 적거나, 이번 턴에 호출하지 않은 도구를 근거로 새 값·바꾼 값을 넣으면 완료 검사에서 거부된다. 직전 개정과 같은 값은 도구를 다시 호출하지 않아도 그대로 둘 수 있다. 개인정보를 추측해 넣지 않는다.
- 사용자가 골라야 할 값은 `value` 없이 둔다. 단, `recall_memory`가 돌려준 `input_default` 기억이 있으면 그 값을 `value`로 제안하고 `evidence: recall_memory`를 단다.
- 개인 사정·건강처럼 민감한 값을 받는 필드는 `sensitive: true`로 둔다. `readonly`, `required`, `sensitive`는 `true`·`false`만 쓴다.
- 수정 요청이 와도 같은 폼 `id`를 유지하고, 요청받지 않은 필드의 `value`는 그대로 둔다.
- 이미 제출된 폼의 펜스는 바꾸거나 지우지 않는다. 제출 뒤에는 제출값을 다시 묻지 않는다.
- `action`은 지금 따르는 스킬이 허용한 폼 액션만 쓴다. 허용된 액션이 없으면 `action` 줄을 쓰지 않는다(값 저장만 된다). 액션이 쓰는 필드는 스킬이 안내한 형식·선택지·`required`·`maxLength`를 그대로 따른다.
- 본문에서 제출값을 보여 줄 때는 form 펜스 밖에 `{{form.<폼 id>.<필드 id>}}`를 쓴다(예: `{{form.leave_request.period}}`). 제출 전에는 "(미제출)"로 표시된다.
