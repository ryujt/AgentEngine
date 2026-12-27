---
name: verify-first-implementation
description: 설계서 구현·요구사항 구현·검증 우선 구현 요청. 작은 단위와 설계 가정을 먼저 검증하고 재사용 단위로 확정해 조립한다. 외부 가정이 없는 한 모듈의 작은 수정에는 쓰지 않는다
---

# 검증 우선 구현 프롬프트

1. 공통 자료 스킬을 `read_skill({"name":"project-guides"})`로 읽어 ChatEngine 리소스 접근 방법과 실행 제약을 확인한다.
2. `read_skill_file({"name":"project-guides","path":"prompts/verify-first-implementation-prompt.md","offset":0,"limit":32768})`로 실행 프롬프트를 **전체** 읽는다. 응답 끝에 다음 offset이 있으면 이어 읽는다.
3. 현재 사용자 요청과 `/스킬명` 뒤의 인자를 프롬프트의 입력으로 반영한다. 요청 범위와 대상 프로젝트의 제약에 맞춰 적용하며, 인용·파일명·변수명만으로 작업을 확대하지 않는다. 프롬프트 자체의 수정·검토는 편집 작업으로 다룬다.
4. 프롬프트 안의 상대 링크는 **해당 프롬프트 파일** 기준으로 해석하고, 공통 자료 스킬 안의 경로로 정규화하여 `read_skill_file`에 전달한다. 필요한 가이드 절만 읽고 연결 문서를 재귀적으로 모두 펼치지 않는다.
5. Navigation 작성·수정이면 공통 자료의 `examples/diagram/navigation/README.md`에서 작성 샘플 절을 먼저 읽는다. 추가 예제는 `examples/diagram/README.md`에서 종류·시나리오를 고른다.
6. 산출물에 설치 경로나 작성 컴퓨터의 절대 경로를 남기지 않는다. 실행·렌더링하지 않은 검증은 정적 검토 또는 미검증으로 구분한다.
