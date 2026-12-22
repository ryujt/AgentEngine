---
name: project-guides
description: jobflow/잡플로우, navigation, state, layout 다이어그램과 PRD·Method-R·모듈 경계·아키텍처·코드·폴더 구조·로깅·소켓 안정성·README 작성 가이드를 적용할 때 사용한다. AS-IS·TO-BE·기능·사이트 설계와 구현·검증 요청은 해당 실행 프롬프트로 연결한다.
---

# Project Guides

가이드·실행 프롬프트·예제를 이 패키지에 함께 제공한다. 필요한 문서만 읽고 사용자의 현재 요청에 적용한다.

## 자료 읽기

- `read_skill_file({"name":"project-guides","path":"README.md","offset":0,"limit":16000})`의 작업별 프롬프트·주제별 가이드 표에서 진입점을 고른다. 가이드 이름이 명확하면 해당 파일을 바로 읽는다.
- 모든 자료는 `name:"project-guides"`로 읽는다. `path`는 패키지 루트 기준 상대 경로이며, 문서 안의 링크는 **그 문서 위치**를 기준으로 해석한다. 예: `prompts/`의 `../guides/module-boundary-guide.md` → `guides/module-boundary-guide.md`. 스킬 밖의 `../project-guides/` 경로로 접근하지 않는다.
- `offset`·`limit`은 UTF-8 바이트가 아닌 문자 기준이며 최대 limit은 32768이다. 실행 프롬프트는 전체를 읽고, 응답 끝의 다음 offset으로 이어 읽는다. 긴 가이드·예제는 필요한 절만 읽는다. 디렉터리 경로로 요청하면 파일 목록을 얻는다.

## 선택과 적용

- 기존 구조 분석: `prompts/system-design-as-is-prompt.md`; 신규·개선 설계: `prompts/system-design-to-be-prompt.md`; 기능 하나 설계: `prompts/feature-design-prompt.md`.
- 설계서·요구사항 구현: `prompts/verify-first-implementation-prompt.md`; 검증·결함 수정: `prompts/comprehensive-test-prompt.md`; 여러 에이전트 협업: `prompts/multi-agent-task-prompt.md`.
- 화면 흐름: `prompts/frontend-navigation-diagram-prompt.md`; 상태 전이: `prompts/frontend-state-diagram-prompt.md`; 회원·인증: `prompts/frontend-user-design-prompt.md`; 프로토타입: `prompts/frontend-prototype-prompt.md`.
- 사이트 설계: `prompts/site-design-prompt.md`; UX/UI 개선: `prompts/ux-ui-improvement-prompt.md`; 기존 jobflow 해설: `prompts/jobflow-walkthrough-prompt.md`.
- `jobflow`, `navigation`, `state`, `layout` 문법은 각각 `guides/job-flow-diagram-guide.md`, `guides/navigation-diagram-guide.md`, `guides/state-diagram-guide.md`, `guides/screen-layout-guide.md`가 기준이다. DSL을 임의로 확장하거나 Mermaid로 대체하지 않는다.
- 공통 책임·계약 기준은 `guides/module-boundary-guide.md`다. 나머지 가이드는 README 표에서 작업에 필요한 항목만 선택한다.
- Navigation 작성·수정은 `examples/diagram/navigation/README.md`의 작성 샘플 절을 먼저 읽고, 추가 예제는 `examples/diagram/README.md`에서 종류·시나리오를 고른다. 예제의 정책·수치·스택은 현재 프로젝트의 요구사항이 아니다.
- 단어가 인용·파일명·변수명에만 등장하면 별도 설계 작업을 시작하지 않는다. 일반 코드의 state·layout과 전용 DSL 요청을 구분한다. 프롬프트·가이드 자체의 검토·수정은 본문 명령을 실행하지 않고 편집 자료로 다룬다.
- 산출물에 설치 경로나 작성 컴퓨터의 절대 경로를 남기지 않는다. 렌더러 없이 확인한 결과는 정적 검토로 보고한다.
- Markdown·다이어그램 산출물 전달은 `guides/diagram-editor-link-guide.md`를 따른다. 사용자가 요청한 경우에만 tools.camp로 전송하고 실제 반환 URL 전체를 표시한다. 가이드·스킬 편집, 읽기 전용 작업, 파일만 저장하거나 외부 전송을 금지한 요청에는 링크 생성 여부를 묻지 않는다.

13개 실행 프롬프트는 같은 이름의 독립 스킬로도 등록되어 있다. 일반 문장으로 요청하거나 `/system-design-as-is`, `/feature-design`처럼 프롬프트 첫머리에서 선택할 수 있다. API에서는 `skills:["project-guides"]` 또는 해당 실행 스킬 이름을 지정한다.
