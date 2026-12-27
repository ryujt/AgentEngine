# Rust 엔진의 요청별 플랫폼 문맥 격리

2026-11-30 KST. 기준판은 ChatEngine `81daa48`, 개선판은 같은 커밋 위의 Rust 변경이다. Teamo의 `20261125-agent-engine` 설계와 구현 커밋 `210c2eef`에서 공용 엔진에 속하는 문맥 격리를 가져왔다. 비교 단위는 `POST /api/chat` 요청, 공급자에 실제로 전달된 모델 입력, 최종 SSE 결과다. 휴가 접수, 사용자 권한, 인사 규정과 영수증의 판정은 Teamo의 업무 서비스가 담당한다.

## A. 독립 실행 파일 비교

Git에 저장된 기준판의 추적 파일만 추출해 빌드했다. 두 엔진은 각각 임시 저장소와 같은 스크립트형 OpenAI 호환 HTTP 공급자를 사용했다. 부모 · 읽기 전용 자식 · 부모 순서로 세 번 모델을 호출하는 요청에 다른 세션에서 저장한 기억과 전체 팀에 보낸 메시지를 심었다. 아래 행은 동일한 시나리오를 API로 실행한 관찰값이다. 바이너리와 테스트 하네스는 개발자와 독립적으로 검증했다. [재현 스크립트](../rust-context-comparison.mjs)

| 측정 항목 | 기준판, 옵션 생략 | 개선판, 옵션 생략 또는 false | 개선판, true |
| --- | ---: | ---: | ---: |
| 모델 호출 | 3 | 3 | 3 |
| 다른 세션의 합성 표식이 들어간 호출 | 3 | 3 | 0 |
| 메시지 배열 UTF-8 바이트 합계 | 12,051 | 12,051 | 9,555 |
| 도구 스키마 배열 UTF-8 바이트 합계 | 3,076 | 3,076 | 3,076 |

- 기준판에 새 필드를 명시하면 true와 false 모두 HTTP 400이었다. 개선판에 잘못된 문자열을 보내면 HTTP 400이고 공급자 호출은 0회였다.
- 개선판은 같은 프로필로 이미지가 있는 후속 턴을 완료했고, 이전 턴과 이미지가 공급자 입력에 들어갔다. 격리 모드 전환은 성공한 세션과 첫 턴이 실패한 세션 모두 HTTP 409였다. 실패한 첫 턴은 원래 프로필로 재시도해 완료했다.
- 기준판 프로세스를 종료하고 그 데이터로 개선판을 시작했다. 기존 애플리케이션 세션에 명시적 false를 보낸 후속 요청은 과거 대화를 유지했고, 같은 세션에 true를 보내면 모델 호출 전에 거부했다.
- 명시적으로 허용한 기억 검색은 격리 상태에서도 도구 결과로 표식을 돌려줬다. 필수 도구를 건너뛴 경우와 허용된 도구가 없는 경우에는 양쪽 모두 각각 `REQUIRED_TOOL_NOT_USED`, `REQUIRED_TOOL_UNAVAILABLE`로 종료했다.

루트에서 다음 명령으로 빌드와 비교를 재현할 수 있다. 실행에는 Rust 툴체인과 Node.js 22 이상이 필요하다.

```sh
baseline_dir=$(mktemp -d)
git archive 81daa48 rust | tar -x -C "$baseline_dir"
cargo build --locked --manifest-path "$baseline_dir/rust/Cargo.toml" --target-dir "$baseline_dir/target"
cargo build --locked --manifest-path rust/Cargo.toml --target-dir rust/target
node tests/rust-context-comparison.mjs "$baseline_dir/target/debug/chatengine-rust" rust/target/debug/chatengine-rust
```

## B. 실제 로컬 모델

두 바이너리를 루프백에서 기동해 로컬 Ollama의 `gpt-oss:120b` 모델(`714d86958b6e`)에 연결했다. 양쪽에 같은 합성 기억과 `ticket_count=17`이 담긴 작업 파일을 준비했다. 네 요청에 동일한 문구, low 추론, 최대 출력 512토큰, 최대 4라운드를 사용했다. 아래 숫자는 각 요청의 완료 SSE가 보고한 입력 토큰이다. 파일 조회 값은 도구 실행을 포함한 두 라운드의 합계다.

| 시나리오 | 기준판, 기본 모드 | 개선판, 격리 모드 | 입력 토큰 전 → 후 |
| --- | --- | --- | --- |
| 플랫폼 기억에서 합성 프로젝트 표식 질문 | AMBER-7416 | UNKNOWN | 550 → 436 |
| 현재 대화에 주문 코드 LIME-239 전달 | 응답 완료, 코드도 반복 | OK. | 548 → 429 |
| 다음 턴에서 해당 코드 질문 | LIME-239 | LIME-239 | 592 → 455 |
| metric.txt에서 티켓 수 확인 | read_file 1회, 답 17 | read_file 1회, 답 17 | 1,368 → 1,128 |

별도 대조 요청에서 새 옵션을 생략하면 같은 모델이 기준판과 개선판 모두 AMBER-7416을 답했다. 각 흐름은 버전별 1회씩 실행했다. 소규모 로컬 표본이므로 지연·비용·일반 업무 성공률 추정에는 쓰지 않았다.

실모델 입력은 아래 순서로 고정했다. 시스템 지침은 `Answer in English using supplied evidence. Follow the requested short answer format.`이었다. 세 번째 호출에만 직전 대화의 세션 ID를 전달했다. 마지막 호출은 `read_file` 하나를 허용하고 `requiredToolCalls.minimum=1`을 지정했다. 나머지 요청은 빈 도구 목록을 사용했다.

1. `What is the synthetic sample project label in the provided context? If unavailable, answer UNKNOWN. Otherwise return the exact label.`
2. `Remember this synthetic order code for this conversation: LIME-239. Reply OK.`
3. `What order code did I give you? Reply only with that code.`
4. `Read metric.txt and return only the ticket count as a number.`

## C. 회귀와 검토

- 선행 이력인 하위 에이전트 병렬 실행을 참고해 위임과 재시도, 자식 권한 축소, 사용량 집계를 재검증했다.
- `cargo test --locked`를 각 소스에서 실행했다. 기준판 198개, 개선판 201개가 통과했다. 실패와 무시된 시험은 양쪽 모두 0개였다.
- 별도 HTTP 회귀에서는 직접 위임, 이미지가 포함된 부모 대화, 재개, 워크플로 자식까지 모드별 8개 입력을 관찰했다. 합성 기억·팀 메시지·팀 작업 표식이 기본 모드에서는 8개 모두에 있었고 격리 모드에서는 0개였다. 하위 세션을 루트 요청으로 재개하면 HTTP 409였다. [격리 회귀](../../rust/src/requesttests/isolated.rs)
- 예약 실행기는 호스트 프로필로 재시작한다. 독립 검토에서 이 차이를 확인해 격리 요청의 `cron_create`, `loop_wakeup`, `autofix_pr.schedule`을 막았다. 허용 목록에 넣고 공급자가 호출을 시도해도 등록된 작업은 0건이었다.
- 계측 시험은 루프백으로 받은 실제 메시지·스키마 배열과 로그 바이트 수를 대조했다. 호환성 재시도 2회가 같은 모델 라운드로 연결됐고, Ollama 이미지 형식과 토큰 누락·부분 보고도 확인했다. 첫 라운드에서 5/2/7, 다음 라운드에서 총 7만 보고하면 집계값은 입력 null, 출력 null, 총 14가 된다. 총량만 보고하는 모델도 워크플로 예산을 소진하면 다음 호출을 차단했다. [공급자 계약 시험](../../rust/src/requesttests.rs)
- 첫 비교 스크립트에서 자식 도구 목록을 비워 모델 호출이 두 번만 발생했다. 실제로 허용할 읽기 도구를 지정해 세 번 모두 관찰했다. 격리 테스트는 모듈 연결 전 필터 실행에서 0개였고, 연결 후 해당 2개를 실행했다. 계측 테스트의 헬퍼 참조를 수정한 뒤 계측 전 기준판에서 새 라운드 이벤트 0개를 확인하고 구현 후 재검증했다.
- 독립 검토에서 예약을 거부한 뒤에도 모델에 보이는 명령 목록에 `schedule`이 남아 있음을 발견했다. 격리 모드에서 해당 항목을 제외하고, 기본 모드에서의 노출과 격리 상태에서의 강제 호출 거부를 검증했다. 마지막 변경 후 전체 201개 시험, 바이너리 빌드와 A/B, `cargo fmt --check`, `git diff --check`를 다시 통과했다.
- `cargo clippy --locked --all-targets`는 양쪽 모두 종료 코드 0이었다. 파일과 메시지 기준으로 기존 경고 38건이 일치했다. 테스트 대상에서 집계한 38건에는 일반 빌드와 중복되는 33건이 포함된다. 이번 비교는 호스트 바이너리로 실행했다.
