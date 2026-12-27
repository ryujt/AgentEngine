# Rust host verification history

Target: native Rust HTTP/SSE host in `rust/`. Initial repository had an empty Rust directory and no related history. Rust 1.99.1 and Cargo 1.99.1 on macOS. No provider credentials are read or used during these checks.

## RUST-20261110-01 — implementation validation

- Start: 2026-11-10, Asia/Seoul. State: new uncommitted host implementation; local qwen-code submodule retained.
- Commands: `cargo fmt && cargo check` (working directory `rust/`).
- Expected: compile succeeds; settings validation/persistence, origin/auth/body limits, session UUID checks, safe diagnostic metadata, and record-time log expiry pass.
- Result: FAIL. Initial check found a missing explicit `serde_json::from_str::<Value>` type in a guarded match, plus an unused production import. Corrected both. Unit tests had not yet run. Real CLI protocol/provider integration is coordinated by the root agent and recorded separately.

## RUST-20261110-02 — corrected build and unit checks

- Start: 2026-11-10, Asia/Seoul. Follows RUST-20261110-01 with the compile error corrected and bounded SSE buffering reduced to 2 frames of at most 2 MiB each.
- Commands: `cargo fmt && cargo check && cargo test && cargo build` in `rust/`.
- Expected: compile/build and settings/auth/CORS/body/session/diagnostic-retention tests pass.
- Result: PASS. `cargo check`, six unit/HTTP tests, and `cargo build` passed; executable is `rust/target/debug/chatengine-rust`. No provider calls were used by these tests.

## RUST-20261110-03 — log cap, shutdown, and resource review fixes

- Start: 2026-11-10, Asia/Seoul. Follows RUST-20261110-02. Independent root review identified that lexically sorted random filenames could delete the currently open log file under the 128-file cap. The writer now excludes its current path. Added a two-second logger queue flush barrier, bounded server shutdown, explicit stderr-task abortion, normalized relative paths, and fixed metadata-only method logging.
- Commands: `cargo fmt && cargo test && cargo build && cargo clippy --all-targets -- -D warnings` in `rust/`.
- Expected: eight tests, build, and warnings-as-errors lint pass.
- Result: PASS. Eight tests, build, and strict Clippy lint passed. The active-file-cap regression and shutdown queue barrier now have targeted tests.

## RUST-20261110-04 — cross-runtime settings and stream diagnostics alignment

- Start: 2026-11-10, Asia/Seoul. Follows RUST-20261110-03 and root's successful real-Qwen Node/Rust parity run. Settings now reject CR/LF/NUL in API keys/models and URLs over 2048 characters; Unicode limits use character counts. Stream logs include envelope `seq` and safe Qwen event type.
- Commands: `cargo fmt && cargo test && cargo build && cargo clippy --all-targets -- -D warnings` in `rust/`.
- Expected: nine tests plus build/lint pass, then root reruns final parity against the resulting executable.
- Result: PASS. Nine tests, build, and strict Clippy lint passed. Root coordinated real-Qwen parity also passed before the subsequent requested environment-bootstrap addition.

## RUST-20261110-05 — environment bootstrap and admission/idle-retention regressions

- Start: 2026-11-10, Asia/Seoul. Follows RUST-20261110-04. User requested root `.env` defaults. First startup now imports provider settings into private saved settings; existing saved settings skip import. Parser supports literal quotes/comments/export/multiline without variable expansion or environment mutation. Custom env path makes tests independent of developer credentials.
- Commands: `cargo fmt && cargo test && cargo build && cargo clippy --all-targets -- -D warnings` in `rust/`.
- Expected: environment mapping/parser/persistence precedence, busy/ownership/capacity HTTP statuses, idle writer expiry, earlier regressions, build and lint pass.
- Result: PASS. Fourteen tests passed; debug executable rebuilt; strict Clippy passed with zero warnings. Root/reference agents own actual configured-provider verification and final cross-runtime parity; summaries are linked from the history index. No developer `.env` values were read or printed by this agent's tool commands.

## RUST-20261110-06 — engine completion and cancellation review

- Start: 2026-11-10, Asia/Seoul. Follows RUST-20261110-05. Root review found subagent `result` frames could overwrite main completion; the adapter now aggregates only top-level results. Added nonempty frame-type validation, NUL prompt rejection, normal-exit process-group cleanup, and bounded initial-failure SSE sends.
- Commands: `cargo fmt && cargo test && cargo build && cargo clippy --all-targets -- -D warnings` in `rust/`.
- Expected: sixteen tests (including parent/subagent result ordering, malformed engine frames, and HTTP NUL input), build and strict lint pass.
- Result: PARTIAL. Sixteen tests and build passed. Strict Clippy flagged test-module placement and use of `.last()` on a double-ended test iterator. Corrected both without changing runtime behavior; follows in RUST-20261110-07.

## RUST-20261110-07 — lint corrections

- Start: 2026-11-10, Asia/Seoul. Follows RUST-20261110-06; only test organization/iteration changed.
- Commands: `cargo fmt && cargo test && cargo build && cargo clippy --all-targets -- -D warnings` in `rust/`.
- Expected: sixteen tests, build, and strict lint pass.
- Result: PASS. Sixteen tests, debug build, and strict Clippy all passed. No remaining local failures. Root owns cross-runtime and actual-provider regression results.

## RUST-20261110-08 — native Ollama engine adapter integration

- Start: 2026-11-10, Asia/Seoul. Follows RUST-20261110-07. Actual-provider verification by the reference agent found the configured Ollama provider accepts native `/api/chat` while its `/v1/chat/completions` returns 405. Root owns a shared engine runner/adapter; the Rust host now invokes that runner with the local Qwen CLI and validated `provider` setting (`openai` or `ollama`). `.env` bootstrap sets the provider from `LLM_PROVIDER`; older saved settings default to `openai`. Health requires both CLI and runner files.
- Commands: `cargo fmt && cargo test && cargo build && cargo clippy --all-targets -- -D warnings` in `rust/`.
- Expected: eighteen tests, debug build, and strict lint pass. Root/reference agents verify actual native provider execution and Node/Rust parity through the shared runner separately.
- Result: PASS. Eighteen tests, debug build, and strict Clippy passed. Shared runner was still being authored by root at this point; runner/protocol/provider checks are separate integration evidence and are not represented by the unit-test pass.

## RUST-20261110-09 — bounded native-provider diagnostic metadata

- Start: 2026-11-10, Asia/Seoul. Follows RUST-20261110-08. Shared runner now emits diagnostic-prefixed stderr lines. Rust accumulates at most 8192 bytes per line and discards oversized lines until newline. Only validated provider HTTP status/duration and fixed method/route/failure-code metadata are logged with request/session IDs; raw stderr remains byte-count metadata only.
- Commands: `cargo fmt && cargo test && cargo build && cargo clippy --all-targets -- -D warnings` in `rust/`.
- Expected: twenty tests, build, and strict lint pass. New checks exercise split chunks, oversized-line recovery, ignored unknown/raw stderr, invalid status/duration, and exclusion of injected URL/key/body fields.
- Result: PASS. Twenty tests, debug build, and strict Clippy passed. The updated executable is ready for final shared-runner parity/provider checks by root/reference.

## RUST-20261110-10 — exact public error-code parity

- Start: 2026-11-10, Asia/Seoul. Follows RUST-20261110-09. User explicitly requested equal Node/Rust behavior, so public errors now use the same codes: `UNSUPPORTED_MEDIA_TYPE`, `INVALID_REQUEST`, `CAPACITY_EXCEEDED`, `ENGINE_SPAWN_FAILED`, `ENGINE_ERROR` for a failed main result, and `ENGINE_EXIT` for abnormal exit or missing main result. Safe natural-language messages and existing HTTP statuses are retained.
- Commands: `cargo fmt && cargo test && cargo build && cargo clippy --all-targets -- -D warnings` in `rust/`.
- Expected: twenty-two tests, debug build, and strict lint pass. New cases assert HTTP response codes and main-result/exit failure precedence.
- Result: PASS. Twenty-two tests, debug build, and strict Clippy passed. Only requested public error-code changes and their regression tests were added; final shared OpenAI/native-provider parity is owned by root.
