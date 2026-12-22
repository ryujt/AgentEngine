[ChatEngine native adapter for project-guides]

이 패키지는 project-guides 저장소의 가이드·프롬프트·예제 스냅샷이다. 원본 기준 커밋: `3b752b691402fa9a96d2ab53761aabaca9f53201`. README.md·install.md의 Claude Code/Codex 설치·훅·$스킬명 안내는 원본 환경 설명이다. ChatEngine에는 이미 등록되어 있으므로 개인 스킬 설치나 훅 변경을 실행하지 않는다. ChatEngine은 `/스킬명` 또는 API의 `skills` 배열로 명시 선택하며, 일반 요청은 카탈로그 설명과 의도에 따라 `read_skill`로 읽는다.

문서·예제·도구 소스는 `read_skill_file`로 읽는다. 워크스페이스용 `read_file`로 설치 폴더를 읽거나 패키지 밖 상대 경로를 사용하지 않는다. 실행 프롬프트를 읽는 것은 그 작업에 필요한 가이드 절만 추가로 읽으라는 뜻이며 모든 자료를 전부 로드하라는 뜻이 아니다.

프로젝트 파일 편집은 현재 approvalMode가 허용할 때만 `write_file`·`edit_file`로 수행한다. 셸 실행은 yolo 모드에서만 `run_shell_command`로 수행한다. 원본의 agent·브라우저·모델 선택·외부 HTTP 작업은 실제 제공된 도구와 권한 안에서만 수행하며, 사용할 수 없으면 그 한계를 보고한다. 에이전트가 있으면 `agent`·`task` 등 실제 네이티브 도구를 사용하고 모델 배정 성공을 추정하지 않는다.

`guides/tools/design-doc-check.mjs`(Node 18+)와 `guides/tools/create-editor-link.py`(Python 3)는 참고·선택 실행 도구다. Rust 서버 자체에는 Node/Python이 필요 없으며 이 도구들의 네이티브 `run_skill_script` 실행기는 등록되어 있지 않다. 실행이 필요하고 yolo 모드 및 해당 런타임이 있으면 `read_skill_file`로 소스 전체를 읽고 응답의 `[skill-resource ...]` 꼬리표를 제외하여 워크스페이스 안에 사본을 저장한 뒤 실행한다. 링크 도구는 사용자의 해당 산출물 전송 요청이 있을 때만 실행한다. 런타임·도구·권한이 없으면 수동 정적 검토와 실행 미검증을 구분한다.

원본 예제 안내의 누락 경로 `examples/as-is/README.md`에는 이 패키지용 탐색 인덱스를 보완했다. README에는 ChatEngine 호출 방법을 추가하고 포함하지 않은 원본 테스트 이력 링크를 설명으로 바꿨다. 나머지 공통 자료와 도구는 원본 사본을 유지한다. 큰 AS-IS·일부 jobflow 예제에는 원래 분석 대상의 소스·문서를 가리키는 외부 상대 경로와 오래된 앵커가 남아 있다. 이 패키지에서 접근 가능한 프로젝트 근거로 취급하지 말고 구조 참고용으로만 사용한다. 새 산출물에는 대상 프로젝트에서 직접 확인한 근거와 전용 가이드의 문법을 적용한다.
