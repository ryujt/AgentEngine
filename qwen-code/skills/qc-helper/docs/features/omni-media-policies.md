# Omni 미디어 전략 편성

> 실험 기능: omni 실험 브랜치에서만 사용 가능합니다. 미디어 임시 업로드는 여전히 DashScope 채널을 사용합니다; 추론은 DashScope OpenAI 호환 모드로 사용할 수 있으며, 별도 업로드 설정을 통해 자체 배포 OpenAI 호환 Omni 모델에 연결할 수도 있습니다. 설정 포맷은 실험 진행에 따라 변경될 수 있으며, 이전 버전과의 호환성을 보장하지 않습니다.

이미지, 오디오, 비디오를 멀티모달 모델에 제공할 때 원본 파일은 보통 너무 크거나(1080p 영화 한 편 약 1GB) 너무 길거나(81분 오디오 트랙) 직접 전달하면 업로드 채널 제한을 초과하거나 전체 컨텍스트 창을 소모합니다. **미디어 전략 편성**을 통해 "어떤 미디어, 어떤 조건을 만족하면, 어떤 도구를 사용해, 어떤 품질 저하 형태로 다시 전달할지"를 설정할 수 있으며, 전체 파이프라인은 다음과 같습니다:

```
미디어 식별 → 고정 전략 매칭 → 파생 품질 저하 산출물(staging) → 컨텐츠 주소화 저장(objects) → 공개 표시와 함께 모델에 전달
```

세 가지 철칙이 전 과정을 관통합니다:

1. **손실은 반드시 공개** — 모든 품질 저하 산출물이 모델에 전달될 때, 인접 텍스트 부분은 반드시 `【미디어 품질 저하】`(또는 `【미디어 생략】`/`【미디어 전사】`) 태그를 포함해 무엇이 누락됐는지 설명해야 합니다;
2. **구성 오류 발생 시 즉시 실패** — 전략이 존재하지 않는 도구를 참조하거나, 조건에 잘못된 필드를 사용하거나, 모순되는 조합을 사용할 경우, 시작 시 `OmniPolicyConfigError`를 보고하며 절대 조용히 다운그레이드하지 않습니다;
3. **조건이 판단되지 않으면 거짓이 아님** — 탐지되지 않은 메타데이터 필드는 `unavailable` 삼값 결과를 만들어내며, 전략에 선언된 `onConditionUnavailable`에 따라 처리하고 절대 조용히 `false`로 간주하지 않습니다。

---

## 빠른 시작

프로젝트 `.qwen/settings.json`(또는 사용자 수준 `~/.qwen/settings.json`)에서:

```json
{
  "omni": {
    "enabled": true,
    "processing": {
      "fixedPolicies": {
        "big-image-downsample": {
          "mediaTypes": ["image"],
          "when": [">", ["field", "resource.width"], 3000],
          "toolName": "omni_downsample_image",
          "arguments": { "maxDimension": 1568, "quality": 75 }
        }
      }
    }
  }
}
```

이후 너비가 3000px을 초과하는 모든 이미지(`@` 참조, 도구 결과 또는 URL 수집에서 가져온)는 먼저 다운샘플링된 뒤, `【미디어 품질 저하】원본 4096×3072/8.2MB → 1568×1176/…` 와 함께 모델에 공개 표시되어 전달됩니다; 너비가 기준을 초과하지 않은 이미지는 그대로 전달됩니다.

구성 없이 `fixedPolicies` 가 비어 있으면, 전처리가 전혀 실행되지 않습니다——미디어가 업로드 채널 제한을 초과할 때만 강제 전송 보호(아래 참고)가 백업 역할을 합니다.

### 사용자 정의 추론과 DashScope 업로드 분리

Omni 추론이 자체 배포 주소를 사용할 때도 미디어는 여전히 DashScope에 업로드해야 하면, 독립적인 업로드 채널을 설정합니다:

```json
{
  "omni": {
    "enabled": true,
    "delivery": {
      "upload": {
        "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "apiKeyEnv": "DASHSCOPE_API_KEY",
        "model": "qwen3.5-omni-plus"
      }
    }
  }
}
```

`apiKeyEnv` 에 환경 변수 이름을 입력하고, 평문 key는 입력하지 않습니다; Qwen Code를 시작하기 전에 해당 변수가 이미 값을 가지고 있는지 확인해야 합니다. 세 필드는 모두 동시에 설정되어야 하며, 그렇지 않으면 시작에 실패합니다. 업로드 endpoint/key/model 은 `getPolicy`, 파일 업로드 및 업로드 캐시 only에 사용됩니다; 자체 배포 추론의 endpoint/key는 기존 모델 구성대로 사용되며, 두 세트의 인증 정보는 교차 전송되지 않습니다.

세 필드를 모두 설정하지 않으면 기존 동작을 유지합니다: 현재 추론 구성 자체가 정적 API key가 포함된 DashScope 호환 구성이어야 하며, 동시에 업로드 구성으로도 사용됩니다.

> **프리셋 템플릿**: 설계 문서 4.1–4.9의 9가지 전략(장영상 ASR 체인, 대형 이미지 다운샘플링, 컨텍스트 긴 프레임 추출, 장음성 전사, 문서 이미지 OCR, 대영상 해상도 감소, 세모달 >10MB 초과 백업)이 바로 사용할 수 있는 프리셋 [`omni-fixed-policies-preset.json`](./omni-fixed-policies-preset.json)——그 안의 `omni` 객체를 settings.json에 병합하면 됩니다. 전략은 priority에 따라 실행 순서가 정렬되어 있으며(체인 파생이 조건 분기보다 먼저, 초과 백업이 마지막), ASR 체인에 필요한 타임아웃과 예산 확대도 포함됩니다. 이 프리셋은 `packages/core/src/omni/policy/preset-validation.test.ts`에 의해 지속적으로 검증되어 정상적으로 정규화됩니다.

---

## 구성 개요

```
omni.enabled                                     전체 스위치
omni.processing.fixedPolicies.<id>               전처리 정책(이 문서의 주인공)
omni.processing.transportGuard.policies.<id>     전송 보호 정책(시스템 기본값이 있음, 덮어쓸 수 있지만 삭제할 수 없음)
omni.processing.transportGuard.maxUploadFileBytes  단일 파일 업로드 상한(≤ 1GiB)
omni.processing.policyTools.<toolName>           도구 레벨 설정 / 타임아웃 / 모델 가시성
omni.processing.limits                           각 리소스 별 파생 예산
omni.delivery.upload.baseUrl                     DashScope 업로드 엔드포인트
omni.delivery.upload.apiKeyEnv                   업로드 키의 환경 변수 이름
omni.delivery.upload.model                       업로드 정책에 사용되는 모델 가져오기
omni.delivery.upload.urlTtlHours                 업로드 URL 캐시 기간(≤ 48)
```

---

## fixedPolicies:고정 정책

각 정책은 `정책 id → 구성 객체` 형태의 키-값 쌍입니다. id는 `^[A-Za-z0-9][A-Za-z0-9._-]*$`와 일치해야 하며; 값이 `null`이면 삭제 가능(묘비)이며, 낮은 스코프 구성에서 병합된 동일 이름 정책을 대체합니다. **알 수 없는 키는 모두 오류를 발생시키며**, 무시되지 않습니다.

| 키                       | 타입 / 값                     | 기본                 | 설명                                                                                                                     |
| ------------------------ | ------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `priority`               | 제한된 숫자                        | `0`                  | 실행 순서: priority 내림차순, 동일 점수는 id 오름차순.                                                                                  |
| `mediaTypes`             | `("image"\|"video"\|"audio")[]` | 필수                 | 정책이 적용되는 미디어 모달리티, 비어 있지 않음.                                                                                                |
| `origins`                | `("user"\|"tool"\|"policy")[]`  | `["user","tool"]`    | 어떤 소스의 미디어를 수용할지: 사용자 `@` 참조 / 도구 결과 / 다른 정책의 파생물.                                                         |
| `when`                   | 조건식 배열                  | 설정 안 함(항상 매치)       | 아래 섹션 DSL을 참조하세요.                                                                                                             |
| `onConditionUnavailable` | `"skip"` \| `"run"`             | `"skip"`             | 조건 필드가 감지되지 않을 때 건너뛰거나 그대로 실행(`"abortTurn"` 은 설계 보존값이며, 현재 구성은 거부됩니다).                                            |
| `toolName`               | 문자열                          | 필수                 | 반드시 등록된 미디어 정책 도구여야 함(도구 목록 참조); `tools.disabled`에 의해 제외된 도구는 등록되지 않은 것으로 간주됩니다.                                        |
| `arguments`              | 객체                            | `{}`                 | 도구에 전달되는 고정 파라미터이며, 도구의 `settingsSchema`에 따라 검증됩니다; `inputPath`/`outputDir`/`resourceId`는 오케스트레이터에 의해 순차적으로 주입되며, 이를 구성하면 오류가 발생합니다. |
| `maxRunsPerLineage`      | 양의 정수                          | `1`                  | 동일 리소스 계통에서 해당 정책이 최대 실행 횟수, 순환 방지.                                                                                |
| `onFailure`              | `"continue"` \| `"abort"`       | `"continue"`         | 도구 실패 후에도 뒤이어 정책 매칭을 계속할지, 아니면 현재 루트 리소스의 처리를 중단할지 결정합니다.                                                                      |
| `output.reprocessMedia`  | 부울                            | `false`              | 파생된 항목이 `policy` 출처로 다시 전략 매칭(전략 체인)에 들어갑니다.                                                                         |
| `output.source`          | `"keep"` \| `"omit"`            | `"omit"`             | 원본 미디어를 전달 집합에 유지할지, 파생된 객체가 대체할지를 결정합니다.                                                                                |
| `output.artifacts`       | 선택자 매핑                      | `{ "*": "include" }` | 다중 결과 도구의 분기: `include`는 전달 집합에 들어가고, `retain`는 저장소에만 기록되고 전달되지 않습니다.                                                              |

### output.artifacts 선택자

선택자는 세 가지 형태가 있으며, 매칭 우선순위는 `role:` > `kind:` > `*`입니다; 매핑이 설정됐지만 어떤 선택자도 일치하지 않는 제품은 `retain` 방식으로 처리됩니다:

```json
"output": {
  "artifacts": {
    "role:transcript": "include",
    "kind:image": "retain",
    "*": "include"
  }
}
```

- `kind:<image|video|audio|file>` —— 제품 종류별;
- `role:<token>` —— 도구가 선언한 제품 역할별(예: 전사 도구의 `transcript`);
- `*` —— 백업.

시작 검증은 각 선택자가 실제로 해당 도구가 생성할 수 있는 카테고리/역할인지 확인합니다——절대로 매치되지 않는 선택자는 설정 오류이며, 조용히 무시되는 동작이 아닙니다.

---

## when 조건 DSL

조건은 Mapbox 스타일의 표현식 배열입니다:`[연산자, ...피연산자]`.

```json
[
  "all",
  [">", ["field", "resource.durationMs"], 1200000],
  ["!", ["<", ["field", "resource.sizeBytes"], 1048576]]
]
```

- **비교**:`>` `>=` `<` `<=` `==` `!=`, 정확히 두 피연산자를 가짐, 각각은 `["field", "<네임스페이스.필드>"]` 형태의 참조 또는 리터럴(숫자/문자열/불)이며, 정렬 연산자는 숫자를 요구합니다.
- **조합**:`["all", …]`(AND)、`["any", …]`(OR)、`["!", <expr>]`(NOT), 자유롭게 중첩 가능합니다.
- 임의의 코드, JSONPath 또는 중첩 값 추출 서브표현식은 지원되지 않습니다.

### 사용 가능한 필드

| 네임스페이스    | 필드                        | 의미                                                                           |
| ----------- | --------------------------- | ------------------------------------------------------------------------------ |
| `resource.` | `sizeBytes`                 | 파일 바이트 수                                                                     |
|             | `durationMs`                | 길이(밀리초, 오디오/비디오)                                                             |
|             | `width` / `height`          | 픽셀 가로·세로                                                                       |
|             | `maxWidth` / `maxHeight`    | `width` / `height`의 동일값 별칭                                                  |
|             | `frameRate` / `frameCount`  | 프레임 레이트 / 총 프레임 수                                                                  |
|             | `bitRate`                   | 비트 전송률                                                                         |
|             | `sampleRateHz` / `channels` | 샘플링 레이트 / 채널 수                                                                |
|             | `estimatedTokenCount`       | 해당 리소스의 예상 토큰 소비                                                        |
| `request.`  | `totalEstimatedMediaTokens` | 현재 스케줄링 패스에서 해당 리소스와 파생물의 예상 토큰 총량(리소스별 개별 계산, 리소스 간 합산 아님) |
| `session.`  | `contextWindowTokens`       | 모델 컨텍스트 창                                                                 |
|             | `promptTokenCount`          | 현재 프롬프트가 차지한 토큰                                                         |
|             | `reservedOutputTokens`      | 예약 출력 토큰                                                                 |
|             | `availableContextTokens`    | 남은 사용 가능한 컨텍스트                                                                 |
| `memory.`   | `hasTranscript`             | 이 파일 memory 서브그래프에 이미 전사 산출물(1/0)                                          |
|             | `hasOcr`                    | 이미 OCR 산출물(1/0)                                                             |
|             | `hasCaption` / `hasSummary` | 이미 caption / 요약 산출물(1/0)                                                   |
|             | `hasKeyframes` / `hasClip`  | 이미 키프레임 / 잘라낸 조각 산출물(1/0)                                                 |

`memory.*` 필드가 "이 파일의 미디어 메모리에서 **이미 처리된 것**"에 답함(산출물 role 별 통계, 파생 체인 덮어쓰기——예: "오디오 트랙 추출→전사"의 전사 산출물이 파생 오디오 버전 아래에 연결되고, 비디오 버전에서도 조회 가능). 전형적인 사용법은 §4.1/4.4 의 "memory에 완전한 ASR 결과가 없을 때만 전사":`["==", ["field", "memory.hasTranscript"], 0]`. 메모리가 활성화되지 않았거나, 리소스에 메모리 바인딩이 없거나 저장소를 읽을 수 없을 때, 전체 네임스페이스는 `unavailable`(조용히 거짓으로 처리되지 않음)이고, 행동은 `onConditionUnavailable`에 의해 결정됩니다.

### 3값 논리

필드를 감지하지 못할 경우(이미지에 `durationMs`가 없거나 탐지 실패 등), 비교 결과는 `unavailable`이고 `false`가 아니다. 컴바이너는 강한 Kleene 논리 전파를 사용한다: `all` 안에 확정된 거짓이 있으면 거짓이고, `any` 안에 확정된 참이 있으면 참이며, 그렇지 않으면 `unavailable` 가 상승한다. 최종적으로 해당 전략의 `onConditionUnavailable`에 의해 건너뛰기(기본) 또는 실행이 결정되며, 실행 기록에 누락된 필드가 명시됩니다.

---

## 전략 체인:reprocessMedia + origins

`output.reprocessMedia: true` 파생 객체가 `policy` 소스를 가지고 다시 매칭에 들어가게 하고, `origins: ["policy", …]` 를 선언한 하위 전략이 이어받는다. 전형적인 형태(영화 오디오 트랙 3단계 파이프라인):

```
extract-audio (origins:[user],  reprocessMedia:true, source:keep)
      └─▶ audio-downsample (origins:[policy], when: >100MB, reprocessMedia:true, source:omit)
                └─▶ transcribe (origins:[policy], when: ≤100MB, source:omit)
```

시작 검증은 "게으른 reprocessMedia"를 거부합니다: 어떤 전략이 `reprocessMedia`를 선언했지만, 같은 컬렉션 내에서 `policy` 소스를 받아들이는 전략이 없으면—파생 객체는 영원히 갈 곳이 없으며, 이는 모순된 구성입니다.

방지 오작동을 위한 다중 방어벽:`maxRunsPerLineage`(단일 전략 단일 계통 횟수),`limits.maxLineageDepth`(계통 깊이),`limits.maxPolicyRunsPerRoot`(단일 루트 총 횟수).

---

## policyTools:툴 레벨 설정과 모델 가시성

```json
"policyTools": {
  "omni_transcribe_audio": {
    "settings": { "maxInputBytes": 33554432, "chunkSeconds": 300 },
    "runtime": { "timeoutMs": 1800000 },
    "modelAccess": {
      "enabled": true,
      "defaultArguments": { "chunkSeconds": 180 },
      "lockedArguments": {}
    }
  }
}
```

- **`settings`** —— 이 툴의 기본 조정 가능한 파라미터이며, 툴 `settingsSchema` 로 검증(예: 전사의 `maxInputBytes`, 키프레임의 `sceneThreshold`).
- **`runtime.timeoutMs`** —— 단일 호출의 벽시계 타임아웃. 반드시 staging 청소 유예 창(3600000ms = 1시간)보다 작아야 하며, 그렇지 않으면 복구 청소 시 아직 실행 중인 호출의 임시 디렉터리를 삭제할 수 있어 시작 시 바로 오류가 발생합니다.
- **`modelAccess`** —— 기본적으로 모든 전략 툴은 **모델에 보이지 않으며**, 고정된 전략에 의해서만 구동됩니다. 툴별로 열기:
  - `enabled: true` —— 툴이 모델에 들어가는 툴 목록에 추가되며, 동시에 시스템 프롬프트의 미디어 가이드 섹션에 기록됩니다("공개 및 점진적 이해" 참조);
  - `defaultArguments` —— 매 호출마다 기본 파라미터를 주입하며, 모델이 이를 덮어쓸 수 있음;
  - `lockedArguments` —— 잠금 파라미터: 모델이 볼 수 있는 스키마에서 제외되며, 모델이 강제로 전달하면 강제로 거부됩니다(재시도 가능한 오류). 실행 시 harness가 주입합니다. 같은 키가 defaults와 locked에 동시에 있으면 모순된 구성입니다;
  - `parameterSchema` —— 선택적인 가시 스키마 투영, 원본 스키마를 좁히는 것만 허용하고 새로운 속성을 도입할 수 없습니다.
  - 운용 및 유지보수 전용 파라미터(`baseUrl`, `apiKeyEnv` 등)는 절대 모델이 볼 수 있는 스키마에 포함되지 않습니다.

---

## 전략 툴 일람

내장된 14개의 미디어 전략 툴(앞 8개는 ffmpeg/sharp 기반, 뒤 6개는 모델 호출 포함), 산출물은 모두 강제 공개를 포함합니다:

| 툴                             | 입력 → 출력              | 핵심 파라미터(기본)                                                                                                                        | 전형적인 용도                                                                                                                                                           |
| -------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `omni_downsample_image`          | image → JPEG             | `maxDimension` 1568、`quality` 75、`tokenBudget`(256/1024/2048 토큰 단계, 28px 패치 격자에 흡착)                                      | 초대형 스크린샷 다운샘플링;`tokenBudget` 를 직접 청구 토큰 기준으로 처리                                                                                                                 |
| `omni_convert_image`             | image → JPEG/PNG/WebP    | `format` "jpeg", `quality` 90                                                                                                         | 희귀 포맷을 일반 포맷으로 변환                                                                                                                                                 |
| `omni_clip_image`                | image → PNG 영역         | `x`/`y`/`width`/`height`(픽셀, 필수)                                                                                                   | 지정된 사각형 영역을 자름(policy 형태, 모델 직접 호출과 구분되는 `zoom_image`)                                                                                                        |
| `omni_caption_image`             | image → 텍스트 설명         | `prompt`(기본 전체 설명); 운용 전용:`model`、`baseUrl`、`apiKeyEnv`                                                                       | VL 모델이 시각 콘텐츠를 텍스트로 변환해 컨텍스트에 삽입 (role: caption)                                                                                                                   |
| `omni_ocr_image`                 | image → 텍스트             | `language`(기본 자동), `prompt`(기본 모든 보이는 텍스트 추출); 운용 전용:`model` 등                                                              | OCR로 이미지 텍스트를 추출 (role: ocr), "문서/텍스트 이미지 OCR" 고정 전략을 잠금 해제                                                                                                        |
| `omni_downscale_video`           | video → MP4              | `maxHeight` 480、`fps` 10、`crf` 28                                                                                                   | 해상도/프레임률 이중 감소                                                                                                                                                    |
| `omni_clip_video`                | video → MP4 조각         | `startSec` 0、`durationSec`(기본 끝까지),`crf` 23                                                                                     | 시간 구간 잘라내기                                                                                                                                                       |
| `omni_extract_keyframes`         | video → 다수 JPEG        | `maxFrames` 8、`sceneThreshold` 0.2、`maxDimension` 768、`strategy` "scene"/"uniform"、"fps"、"startSec"/`endSec`、`frameTokenBudget` | **전체 영상 버킷 샘플링**(기본);`uniform` 은 길이에 따라 자동 적응하는 동적 프레임률 균등 샘플링(병렬 seek 프레임 추출), 장영상은 자동으로 샘플링 비율을 낮춤                                                                   |
| `omni_understand_video_segments` | video → 텍스트 이해         | `segmentSeconds` 30(5–60)、`maxParallelSegments` 8、`maxSegmentBytes` 10MiB、`prompt`; 운용 전용:`model` 등                             | **장영상 분할 병렬 이해**: 고정 길이 조각 재인코딩(≤10MB)→ 병렬 Omni 단계별 caption → `[MM:SS-MM:SS]` 텍스트 (role: summary)                                                |
| `omni_extract_audio`             | video → WAV/MP3/M4A      | `format` "wav"、`sampleRateHz` 16000、`channels` 1                                                                                    | 전사를 위해 오디오 트랙 추출                                                                                                                                                     |
| `omni_downsample_audio`          | audio → M4A              | `bitrateKbps` 64、`sampleRateHz` 16000、`channels` 1                                                                                  | 오디오 파일 크기 압축                                                                                                                                                         |
| `omni_clip_audio` | audio → WAV/MP3/M4A 구간 | `startMs`, `durationMs`(≥1000, 기본값은 끝까지), `format` "m4a" | 오디오의 지정 시간 구간을 자릅니다. 비디오 자르기와 대칭인 동작입니다. |
| `omni_transcribe_audio`          | audio → 텍스트 전사         | `chunkSeconds` 180、`maxInputBytes` 10MiB;운영 관리 전용:`model`、`baseUrl`、`apiKeyEnv`                                                    | **장시간 오디오 구간 전사**:`chunkSeconds` 초과 자동 구간 나눔(동시 3, 공유 시간 예산), `[MM:SS-MM:SS]`/`[H:MM:SS-…]` 로 조립; 단일 구간 실패 시 인라인 표기, 전체 실패는 아님; 자동 감지 및 ASR 반복 퇴보 차단을 위해 잘라냄 |
| `omni_caption_audio`             | audio → 텍스트 설명         | `prompt`(기본 의미 설명)、`chunkSeconds` 180;운영 관리 전용:`model` 등                                                                        | Omni 모델이 오디오를 이해: 음성 요약, 음색, 사건, 감정(단어 단위 전사가 아님; 장시간 오디오 동일하게 구간화)(role: caption)                                                                             |

다중 산출물 도구(키프레임)는 한 번의 호출 트랜잭션에서 프레임별로 독립 산출물로 승격됩니다; 전사/caption/OCR/요약 산출물은 미디어 채널이 아니라 텍스트 채널(`【미디어 전사】` 형태)로 전달되며, memory role은 각각 `transcript`/`caption`/`ocr`/`summary` 입니다.

모델이 이러한 도구를 직접 호출할 때, 성공 결과는 각 산출물의 절대 경로를 나열하며, 모델은 즉시 `read_file` 로 클립, 오디오, 키프레임 또는 전사 결과를 읽을 수 있습니다.

---

## transportGuard:전송 가드

전처리는 순수 실험적 의미이며, 가드는 **강제 안전망**: 최종 전달 세트가 여전히 전송 제한(예: DashScope 단일 파일 100MB/1GiB 한도)을 초과하면, 가드 전략은 초과 미디어에 대해 품질 저하 재시도를 수행하고, 공개 시 `(서버 입력 초과, N번째 품질 저하 재시도)` 로 표시하며, 최대 `limits.maxTransportPasses` 회; 여전히 기준에 미치지 못하면 `【미디어 생략】` 알림으로 미디어 자체를 대체합니다.

시스템은 기본적으로 세 개의 가드를 설정합니다(전체 교체 가능, **삭제 불가**):

```json
"transportGuard": {
  "policies": {
    "image-downsample": { "mediaTypes": ["image"], "toolName": "omni_downsample_image" },
    "video-downscale":  { "mediaTypes": ["video"], "toolName": "omni_downscale_video" },
    "audio-downsample": { "mediaTypes": ["audio"], "toolName": "omni_downsample_audio" }
  }
}
```

가드 전략의 세 가지 특수 제약(시작 검증 강제): 병합된 가드 집합은 image/video/audio 삼가지 모달을 모두 포괄해야 하며; `when` 를 선언해서는 안 됩니다("초과" 자체가 트리거 시점); `output.source` 은 반드시 `"omit"` 이어야 합니다(초과 소스가 전달 세트에 남아 있어서는 안 됨).

---

## limits:파생 예산

| 키                       | 기본값  | 설명                                      |
| ------------------------ | ----- | ----------------------------------------- |
| `maxConcurrentResources` | 1     | 동시 처리의 기본 자원 수                        |
| `reservedOutputTokens`   | 8192  | 모델 출력에 예약된 토큰(0이 허용되는 유일한 키) |
| `maxLineageDepth`        | 8     | 전략 체인 최대 깊이                            |
| `maxPolicyRunsPerRoot`   | 64    | 단일 자원의 전략 실행 총 횟수 상한              |
| `maxArtifactsPerRoot`    | 256   | 단일 자원의 산출물 총수 상한                    |
| `maxDerivedBytesPerRoot` | 1 GiB | 단일 자원 파생 바이트 예산(영화 장면에서는 크게 조정 권장)    |
| `maxTransportPasses`     | 3     | 전송 가드 품질 저하 재시도 라운드 수                      |

이미 제출된 배달은 예산 추적의 영향을 받지 않으며; 예산이 소진되면 새로운 파생만 차단합니다.

---

## 공개와 점진적 이해

모델에 전달되는 각 품질 저하 산출물은 공개 텍스트와 인접해 있으며, 세 가지 표기가 있습니다:

- `【미디어 품질 저하】<파일>:원본 … → …,<손실 설명>` —— 손실이 있는 파생물(클립, 다운샘플링, 프레임 추출, 비트레이트 감소);
- `【미디어 전사】<파일>:[시간 구간] 텍스트…` —— 텍스트로 미디어 본체를 대체하는 전사;
- `【미디어 생략】<파일>:…` —— 완전히 전달할 수 없을 때의 자리 표시 알림.

동시에, 시스템 프롬프트는 **Media Delivery (Progressive Understanding)** 섹션을 삽입하여 모델에 다음을 설명합니다: 품질 저하 배달은 "개요이며 전체 내용이 아니다"이며, 증거를 얻지 못한 시간 구간에 결론을 추론하는 것을 금지하고, 정확히 그 `modelAccess.enabled` 도구들을 열거하며, 모델이 더 높은 신뢰도 증거가 필요할 때 **도구를 적극적으로 호출하여 증거를 확보**(특정 구간을 클립, 특정 구간을 다시 프레임 추출, 오디오 구간을 전사)합니다. 어떠한 도구도 제공되지 않을 경우, 해당 섹션은 모델에게 증거 격차를 명확히 설명하도록 요구합니다.

## 캐시 및 저장

- **콘텐츠 주소 지정 라이브러리** `.qwen/omni/objects/sha256/<xx>/<hash>.<ext>` —— 모든 파생 산출물은 콘텐츠 해시로 저장되며, 동일 입력과 동일 전략은 절대 중복 파생되지 않음(품질 저하 캐시 키 = 원본 해시 + 전략 아이덴티티);
- **업로드 캐시** —— DashScope가 임시 업로드한 `oss://` URL을 파일 해시, 업로드 모델, 업로드 엔드포인트/키로 격리하고, `urlTtlHours`(≤ 48h) 내에 재사용; 추론 주소만 변경해도 중복 업로드가 발생하지 않음;
- **격리 구역** `quarantine/<invocationId>/` —— 실패한 파생의 임시 잔여물이 `reason.json`와 함께 격리 구역으로 이동하고, 보존 일수와 용량 예산에 따라 지연 청소; 충돌로 남은 미제출 스테이징이 1시간 너그러운 창을 초과하면 회수됩니다.

---

## 전체 사례:81분 영화 라프

목표: Qwen Code에게 1080p 영화(《Breaking Surface》2020, 81분, 986MB MKV)와 "라프 웹페이지 제작" 프롬프트를 제공하여, 모델이 **전체 영화를 본 적이 없음**에도 불구하고 전체 영화를 포괄하는 인터랙티브 분석 페이지를 생성하도록 합니다.

### 전략 설계

한 편의 영화를 세 가지 증거로 분할하며, 모두 전처리 단계에서 자동으로 완료됩니다:

1. **청각 전면 커버** —— 오디오 트랙 추출 → 용량이 100MB를 초과하면 먼저 비트레이트 압축 → 구간별 전사하여 타임스탬프가 포함된 전체 대사 생성;
2. **시각 전면 커버(희소)** —— 전체 영화를 구간별로 버킷 샘플링한 16개의 키프레임, 각 프레임은 절대 타임스탬프와 함께 공개;
3. **시각 디테일(밀집, 앞부분만)** —— 앞 10분 구간을 클립하여 모델에 "고신뢰 샘플"을 제공, 영화의 질감을 느끼게 함.

### 작업 공간 `.qwen/settings.json`

```json
{
  "omni": {
    "enabled": true,
    "processing": {
      "fixedPolicies": {
        "movie-extract-audio": {
          "priority": 100,
          "mediaTypes": ["video"],
          "origins": ["user"],
          "toolName": "omni_extract_audio",
          "arguments": {
            "format": "wav",
            "sampleRateHz": 16000,
            "channels": 1
          },
          "output": { "reprocessMedia": true, "source": "keep" }
        },
        "movie-audio-downsample": {
          "priority": 90,
          "mediaTypes": ["audio"],
          "origins": ["policy"],
          "when": [">", ["field", "resource.sizeBytes"], 104857600],
          "toolName": "omni_downsample_audio",
          "arguments": {
            "bitrateKbps": 24,
            "sampleRateHz": 16000,
            "channels": 1
          },
          "output": { "reprocessMedia": true, "source": "omit" }
        },
        "movie-transcribe": {
          "priority": 80,
          "mediaTypes": ["audio"],
          "origins": ["policy"],
          "when": ["<=", ["field", "resource.sizeBytes"], 104857600],
          "toolName": "omni_transcribe_audio",
          "output": { "source": "omit" }
        },
        "movie-clip-opening": {
          "priority": 70,
          "mediaTypes": ["video"],
          "origins": ["user"],
          "when": [">", ["field", "resource.durationMs"], 1200000],
          "toolName": "omni_clip_video",
          "arguments": { "startSec": 0, "durationSec": 600 },
          "output": { "source": "omit" }
        },
        "movie-keyframes": {
          "priority": 60,
          "mediaTypes": ["video"],
          "origins": ["user"],
          "toolName": "omni_extract_keyframes",
          "arguments": { "maxFrames": 16, "maxDimension": 960 },
          "output": { "source": "keep" }
        }
      },
      "policyTools": {
        "omni_extract_audio": {
          "modelAccess": { "enabled": true },
          "runtime": { "timeoutMs": 1800000 }
        },
        "omni_downsample_audio": { "runtime": { "timeoutMs": 1800000 } },
        "omni_transcribe_audio": {
          "settings": { "maxInputBytes": 33554432 },
          "modelAccess": { "enabled": true },
          "runtime": { "timeoutMs": 1800000 }
        },
        "omni_clip_video": {
          "modelAccess": { "enabled": true },
          "runtime": { "timeoutMs": 1800000 }
        },
        "omni_extract_keyframes": {
          "modelAccess": { "enabled": true },
          "runtime": { "timeoutMs": 1800000 }
        },
        "omni_downscale_video": {
          "modelAccess": { "enabled": true },
          "runtime": { "timeoutMs": 1800000 }
        }
      },
      "limits": { "maxDerivedBytesPerRoot": 4294967296 }
    }
  }
}
```

구성 포인트를 하나씩 앞서 언급한 메커니즘에 대응시킵니다:

- **우선순위 배치**(100→60) 보장 오디오 트랙 추출이 프레임 추출보다 먼저 진행, 오디오 체인은 "추출→압축→전사" 순으로 연결;
- **전략 체인**:`movie-extract-audio`의 WAV 오디오 트랙(약 150MB)에서 `policy` 소스를 재매칭——100MB 초과 시 `movie-audio-downsample`에 매치되어 24kbps M4A(약 14MB)로 압축, 다시 매칭되어 `movie-transcribe`에 매치;
- **`source` 선택**: 오디오 트랙 및 중간 산출물 모두 `omit`(모델은 원본 오디오를 들을 필요 없음), 키프레임 `keep` 원본 비디오와 앞부분 클립이 함께 존재하도록;
- **`when` 양방향 분기**:`>100MB`와 `≤100MB`가 상호 배제, 압축 전후 각각 별도 경로를 사용하여 중복 전사 방지;
- **`modelAccess` 전체 열기 + 가이드 섹션**: 모델은 임의 구간에 대해 스스로 clip/keyframes/transcribe를 수행하여 증거를 보충할 수 있음;
- **예산 확대**:986MB 원본 영상의 파생 총량(WAV 오디오 트랙 + 클립 + 프레임)이 기본 1GiB를 크게 초과, `maxDerivedBytesPerRoot`에서 4GiB를 언급;
- **전사 `maxInputBytes`에서 32MiB 언급**: 압축 후 14MB인 M4A를 수용.

### 실행

```bash
qwen "다음 @tt10081762_1080p.mkv에 대해 전체 라프를 수행하고 lapian.html을 출력하세요: 영화 소개, 포스터, 주인공 실루엣 SVG, 인터랙티브 타임라인, 주요 이벤트 목록 및 스크린샷……" \
  --approval-mode yolo
```

### 실제 측정 결과(qwen3.5-omni-plus, 실제 DashScope API)

전처리 단계(첫 몇 분, 이후 전체 캐시 적중으로 초당 응답):

- 오디오 체인:4882s 비디오 → WAV → 24kbps M4A → **28 구간 전사, 17725자, 0 구간 실패**, 타임스탬프가 `[0:00:00-0:02:54]`부터 연속적으로 `[1:18:28-1:21:22]`까지 덮어씌워짐;
- 16개의 키프레임 타임스탬프 `@ 152.6s → @ 4729.5s`, 전체 영상에 고르게 펼쳐짐;
- 시작 600s 구간 한 개。

첫 번째 모델 요청이 실제 전달된 내용: 비디오 1 구간 + 이미지 16 장 + 공개 19 항목 + 인라인 전체 전사, 공개 예시:

```
【미디어 저화질】tt10081762_1080p.mkv: 원본 4882s → 구간 [0s–600s] 600s, 구간 외 내용 모두 폐기
【미디어 저화질】tt10081762_1080p.mkv: 원본 비디오 4882s/1920×808 → 키프레임 7/16 @ 1830.8s, 정적 프레임 추출(전체 영상 버킷 샘플링), 시간 연속성 손실
【미디어 저화질】tt10081762_1080p.mkv: 원본 4882s 오디오 → 28구간 전사 텍스트 17725자, 억양/음색/비음성 정보 손실, 인식에 오류가 있을 수 있음
【미디어 전사】tt10081762_1080p.mkv:[0:00:00-0:02:54] Nej! Kom hit! …
```

전송 가드도 실제로 트리거됨: 600s 구간(128.8MB)이 서버에 의해 거부된 후 자동 2단계 저화질 재시도(`480p/24.1MB → 360p/13MB`), 공개 추가 `(서버 입력 초과, N번째 저화질 재시도)`.

모델 측 행동이 점진적 이해 유도를 입증함: 전사와 키프레임을 기반으로 전체 영상 골격을 구축한 후, 모델이 **총 18회 미디어 도구 호출을 능동적으로 시작**(clip 7회, extract_audio 5회, keyframes 4회, transcribe 2회, 오류 없음)으로 핵심 장면에 대한 증거를 보강하고, 최종적으로 생성된 `lapian.html` 타임라인이 `00:00 → 81:22` 전체 영상을 덮음.

### 알려진 경계

- 대용량 전송은 업로드 채널 및 API 속도에 민감함: 업로드 타임아웃 시 `【미디어 생략】`/실패 알림으로 낮은 품질 적용(모델 신뢰 도구 자체 복구), 연속적인 대형 요청이 DashScope 속도 보호를 트리거할 수 있음——재시도만 하면 됨, 전처리 및 업로드 캐시가 재실행을 거의 무 비용으로 보장함;
- 전사는 ASR 기반이며, 고유명사와 다국어가 혼합된 구간은 오류가 있을 수 있음, 공개 텍스트에 "인식에 오류가 있을 수 있음"이라고 고정 선언함;
- 키프레임은 희소 샘플링이며, 단일 프레임 사이의 동적 정보는 영구적으로 손실됨——바로 이것이 모델에 `omni_clip_video`를 제공하는 의미임。
