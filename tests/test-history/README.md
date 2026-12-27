# Test history

## Qwen Code · Codex Docker와 콘솔 (2026-12-09)

- [Qwen Code 배포와 실제 모델 호출](docker-qwen.md) · [Codex 빌드 및 배포](docker-codex.md) · [콘솔 브라우저 E2E](console.md)
- 독립 검증에서 Docker가 두 컨테이너에 서로 다른 Compose 네트워크와 데이터·작업 공간 볼륨을 할당한 것을 확인했다. 5173번 콘솔에서 각 서버 토큰으로 설정을 조회하고 MCP 연결 검사를 실행해 모두 HTTP 200을 받았다. 새로고침 후 Codex에 다시 연결하고 Qwen Code로 돌아갈 때도 인증이 유지됐고 브라우저 오류는 0건이었다. 루트 `npm run test:skills-sync`는 3개 모두 통과했다.
- `codex/codex-rs/`에서 `cargo test --locked -p chatengine-server`를 실행해 서버 테스트 19개가 모두 통과했다.
- Codex 이미지를 교체하는 동안 Qwen Code의 준비 상태를 약 2초 간격으로 확인했다. 112회 모두 성공했고 Qwen Code의 컨테이너 ID도 유지됐다. 교체 후 5173번 콘솔의 두 서버 인증·설정·MCP·재연결 검증을 다시 통과했다.

## Rust platform context

- [요청별 문맥 격리, 이전 바이너리와의 비교 및 로컬 Ollama 검증](rust-platform-context.md)

## Rust Docker always-on

- [Independent deployment review](rust-docker-review.md)

## Language guards and localization

- [Native language guards and private reasoning regression checks](output-language-runtime.md)
- [Korean localization of packaged skill references](skills-korean-localization.md)

## MCP and all bundled skills

- [Integrated acceptance and review fixes](mcp-skills-integration.md)
- [Node MCP transports](node-mcp.md)
- [Rust MCP transports and integration](rust-mcp.md)
- [Node runtime, interactions and extensions](node-native-platform.md)
- [Node isolated JavaScript workflows](node-workflow.md)
- [Node asynchronous Batch API](node-batch.md)
- [Original 18 skill inventory and asset verification](skills-mcp-inventory.md)
- [Rust native platform and embedded workflows](skills-platform-rust.md)
- [Rust verified review publication](rust-review-publication.md)

## Independent native engines

The current acceptance criterion is standalone execution from each server folder, without Qwen, a shared engine directory, or a Node runtime for Rust. Synthetic-provider tests and actual configured-provider tests are recorded separately.

- [Integration, console compatibility and final checks](independent-integration.md)
- [Native Node implementation](node-independent.md)
- [Native Rust implementation](rust-independent.md)
- [Copies outside the repository and independent Critic review](standalone.md)
- [OpenAI / Ollama request and log parity](implementation.md) — new independent runs append after historical wrapper runs
- [Configured provider live tests](live.md) — new independent runs append after historical wrapper runs

## Historical Qwen wrapper verification

These records are preserved for failure history; passing old wrapper tests is not evidence of native engine independence.

- [Initial HTTP hosts and parity](implementation.md)
- [Initial Rust host](rust.md)
- [React console](console.md)
