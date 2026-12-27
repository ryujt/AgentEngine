# 현재 라운드에서 Workflow 사용을 제안

[English](workflow-intent.md) | [한국어](workflow-intent.zh-CN.md)

후속 일반 입력에 지속적인 선호도를 저장하려면, [세션 수준 Workflow 모드](workflow-mode.zh-CN.md)를 참고하십시오.

`tools.workflowsEnabled`를 활성화한 후, 인간이 제출한 요청에 `ultracode` 또는 기존의
`workflow` 키워드를 추가하면 모델에게 현재 라운드에서 Workflow 도구를 사용하도록 제안할 수 있습니다. 예시:
`ultracode: 이 세 모듈을 확인해 주세요`. 모델은 스스로 작업 흐름이 적용 가능한지 판단합니다. 키워드는 작업 흐름을 직접 시작하거나,
권한을 변경하거나, 모델을 선택하거나 effort를 조정하지 않습니다.

Ink와 OpenTUI의 터미널 입력, IDE 편집기 입력창, Web Shell 입력창은 이 알림을 지원합니다.
알림은 모델 요청에 독립적인 내용으로 추가되며, 표시되는 사용자 메시지는 원문 그대로 유지됩니다. 다음 일반 제출에서는 상속되지 않습니다.
도구 연속 구문 및 자동 재시도는 알림을 다시 추가하지 않습니다.
입력창에 붙여넣은 본문은 인간 원문에 포함되며; 첨부 파일 확장 및 Hook에 의해 추가된 컨텍스트는 포함되지 않습니다.

히스토리 호출 및 Ink Vim 레지스터 붙여넣기도 unknown 입력으로 처리되며, 버퍼를 비우거나 Vim을 종료해도
새로운 인간 입력으로 복구되지 않습니다. Vim 삽입 모드에서의 새로운 입력은 여전히 알림을 트리거할 수 있습니다.

`ultracode`는 전체 인용, 코드 인용 및 경로 형태의 토큰을 제외합니다, 예를 들어 `ultracode.js`,
`x-ultracode`, `ultracode/file`. 기존 `workflow` 호환 규칙은 공백으로 구분된,
경계에 구두점이 포함된 독립 단어를 허용합니다, 예를 들어 `(workflow)`, 그러나 `workflows` 또는
`my-workflow-runner`는 허용하지 않습니다. 두 키워드가 동시에 나타날 경우 알림은 한 번만 추가됩니다.

일반 `qwen -p`, 일반 stdin, 정시 입력 및 SDK 문자열 프롬프트는 자동으로 트리거되지 않습니다.
TypeScript SDK의 스트리밍 입력은 각 원본 인간 메시지마다 출처를 선언할 수 있습니다:

```ts
import { query, type SDKUserMessage } from '@qwen-code/sdk';

async function* messages(): AsyncIterable<SDKUserMessage> {
  yield {
    type: 'user',
    session_id: crypto.randomUUID(),
    parent_tool_use_id: null,
    origin: { kind: 'human' },
    message: { role: 'user', content: 'ultracode: 이 모듈들을 확인해 주세요' },
  };
}

for await (const event of query({ prompt: messages() })) {
  console.log(event);
}
```

애플리케이션이 생성한 컨텍스트, 자동화 메시지, 도구 결과 및 히스토리 재생에서는 `origin`를 생략해야 합니다.
누락되거나 유효하지 않은 출처 선언은 일반 채팅에 영향을 주지 않으며, 단지 키워드 알림을 추가하지 않을 뿐입니다. 출처 선언은 도구 권한을 부여하지 않습니다.
ACP 클라이언트는요청별 `_meta['qwen.submittedPrompt']` 선언을 재사용하여 원본 인간 텍스트를 유지할 수 있습니다;
daemon 사유 메타데이터는 여전히 daemon에 의해 보존됩니다.

`ui.disableWorkflowKeywordTrigger: true`를 설정하면 이러한 진입점에서 두 키워드를 비활성화할 수 있습니다.
터미널 설정 대화창의 **Disable Workflow Keyword Trigger**는 이후 새로운 제출에 즉시 적용됩니다.
워크플로 기능이나 필수 도구를 사용할 수 없을 때도 알림은 추가되지 않습니다. 명명된 워크플로만 실행하도록 허용된 세션은
`{ name, args }`를 사용해 저장된 워크플로를 호출하도록 제안하지만, 스크립트 작성을 제안하지는 않습니다.
