# Native standalone Rust engine verification

Scope: `rust/` only. This replaces the earlier process wrapper recorded in `rust.md`; those older results do not verify the independent native engine. No real credentials or developer environment files were read by these tests. Root owns cross-runtime/provider evidence, and the independent tester owns copy-out evidence.

## RUST-INDEPENDENT-20261110-01 — native modules compile

- Environment: macOS, Rust/Cargo 1.99.1; package directory `rust/`. Existing HTTP authentication, settings bootstrap/persistence, and bounded metadata logger retained.
- Command: `cargo fmt --manifest-path rust/Cargo.toml && cargo check --manifest-path rust/Cargo.toml`.
- Purpose: verify reqwest direct HTTP dependency and native agent/provider/tool/skill/session modules compile without an external runtime.
- Result: PASS with two warnings (unused health state and legacy tool-name logger helper); both were subsequently corrected. Cargo.lock updated for reqwest with rustls TLS.

## RUST-INDEPENDENT-20261110-02 — initial module tests

- Commands: `cargo test --manifest-path rust/Cargo.toml --locked` (two attempts while modules were being integrated).
- Result: FAIL at compilation. A test-only closure inferred one shared borrowed argument lifetime across six temporary JSON values. Replaced the closure with a macro that invokes the actual async tool function directly. No runtime failure or credential use.
- Recheck: `cargo fmt --manifest-path rust/Cargo.toml && cargo test --manifest-path rust/Cargo.toml --locked`.
- Result: PASS, 22 tests. Includes private atomic session snapshots/complete-group trimming, tool mode denial and actual writes/searches/unique-edit rejection, traversal/symlink escape rejection, skill overrides and selection, clean shell environment and cancellation, inherited HTTP/settings/logger checks.

## RUST-INDEPENDENT-20261110-03 — native agent HTTP integration

- Command: `cargo fmt --manifest-path rust/Cargo.toml && cargo test --manifest-path rust/Cargo.toml --locked`.
- Result: PASS, 24 tests (1.11 seconds runtime).
- Added actual local HTTP server boundary tests for OpenAI SSE tool argument fragments and native Ollama NDJSON, text/thinking deltas, seven function schemas, selected skill system instructions, progressive `read_skill`, write effects, tool-result frames, increasing SSE sequence, successful full-message snapshot, and resume with a newly initialized app state.
- Failure checks: rejected, empty, and truncated provider responses return `ENGINE_ERROR`; maxTurns returns `MAX_TURNS`; stalled HTTP returns `TIMEOUT`; disconnect releases session/capacity. All failures preserve the previous snapshot bytes. These are product-adapter checks against deterministic local provider fixtures, not evidence of a hosted model's behavior.

## RUST-INDEPENDENT-20261110-04 — build and strict lint

- Command: `cargo build --manifest-path rust/Cargo.toml --locked && cargo clippy --manifest-path rust/Cargo.toml --all-targets --locked -- -D warnings`.
- Result: PARTIAL. Native executable built. Strict lint found style-only issues: eight run arguments, nested `if`, byte-character slice, test default-field reassignment, and lexical scope of a dropped synchronous test guard. Refactored run to obtain state from its admission guard; corrected the other four patterns. No provider/tool/session semantics changed.

## RUST-INDEPENDENT-20261110-05 — strict checks after lint corrections

- Commands: `cargo fmt --manifest-path rust/Cargo.toml && cargo test --manifest-path rust/Cargo.toml --locked && cargo clippy --manifest-path rust/Cargo.toml --all-targets --locked -- -D warnings && cargo build --manifest-path rust/Cargo.toml --locked`.
- Result: PASS. 24 tests, zero-warning strict lint, native debug executable build.

## RUST-INDEPENDENT-20261110-06 — admission ordering and filesystem review

- Root cross-runtime check exposed unknown session validation occurring after empty-key validation. Missing sessions now return 404 before requiring an OpenAI key; a regression covers this combination.
- Added workspace skill-root containment, special-file prechecks, and final-frame enqueue/disconnect check before snapshot commit. There is no await after committing the successful snapshot, so cancellation during blocked final SSE delivery preserves old history.
- Commands: same fmt/test/clippy/build sequence as 05.
- Result: PASS. 24 tests, strict lint and build.

## RUST-INDEPENDENT-20261110-07 — independent critic corrections

- Independent Node owner reviewed Rust boundaries. Accepted findings: cumulative provider response budget must span model calls; shell parent exit must kill descendants holding output pipes; overlapping literal edit matches must be rejected; regular-file opens need nonblocking/no-follow flags on Unix; OpenAI `[DONE]` or a JSON body alone is not proof of successful completion; duplicate tool-call IDs must be rejected before tools execute.
- Root requested consistent unavailable-session ownership responses. Missing/corrupt/legacy snapshots now return 404 `SESSION_NOT_FOUND`; corrupt snapshots log only `session.unavailable` metadata.
- First fmt/test/clippy/build attempt: FAIL in one tool search regression. Canonical path resolution joined an empty path suffix to existing files, adding a trailing separator. Corrected resolution to return the actual canonical file unchanged when the suffix is empty. Lint/build did not run after that failing test.
- Recheck: same fmt/test/clippy/build sequence.
- Result: PASS. 24 tests, strict lint and build. Actual FIFO read/write, dangling symlink write, overlapping edit, prompt shell completion with a surviving background descendant, cumulative two-response byte budget, and missing finish-reason SSE/JSON regressions use product paths. Unix regular file opens now use `O_NONBLOCK | O_NOFOLLOW`, with metadata verification before reads/truncation.

## RUST-INDEPENDENT-20261110-08 — native NDJSON content type compatibility

- Root actual-provider test found Rust's native Ollama request failed while the Node adapter succeeded. Root identified that the provider streams NDJSON while declaring `application/json`; the Rust adapter incorrectly selected whole-body JSON parsing based on that header.
- Corrected native Ollama parsing to always accept newline JSON records regardless of Content-Type; a single complete native JSON response still works. OpenAI retains JSON/SSE selection. The native HTTP integration fixture now intentionally mislabels NDJSON as `application/json`.
- Commands: fmt/test/clippy/build sequence as 05.
- Result: PASS. 24 tests, strict lint, debug build. Actual configured provider rerun remains root-owned evidence.

## RUST-INDEPENDENT-20261110-09 — first-turn cancellation and full native history

- Root and independent critic identified that initial cancellation advertised an init session UUID but left no snapshot to resume. New requests now create an empty private version 1 session before starting SSE/provider work; storage failure returns HTTP 500 `SESSION_SAVE_FAILED` before streaming.
- Added a product SSE test that consumes initial session metadata, disconnects during stalled HTTP, verifies an empty resumable snapshot, resumes the same UUID successfully, and confirms only the successful user/assistant turn was persisted.
- Preserved reasoning history when translating saved assistant `reasoning_content` into native Ollama `thinking`, with a targeted adapter assertion.
- Commands: fmt/test/clippy/build sequence as 05 (initial cancellation regression and subsequent reasoning mapping recheck).
- Result: PASS. 25 tests, strict lint and debug build. All native implementation checks pass locally. Copy-out independent tests and real configured provider outcomes are recorded by their owners.

## RUST-INDEPENDENT-20261110-10 — streamed native tool fragments

- Root's actual-provider run passed Rust text but did not observe a successful write tool. No second full live run was initiated here; root/tester own safe shape diagnostics and actual-provider evidence.
- Static comparison found an independently reproducible adapter defect: native Ollama tool argument strings were overwritten per frame, while OpenAI strings and Node's native adapter append fragments. Native names also needed fragment accumulation, supplied IDs needed preservation, and top-level native call indices needed support.
- Added `native_fragmented_tool_name_and_json_arguments_execute_one_complete_call`: a local HTTP server returns a name and JSON argument string split across two native NDJSON records, then a terminal call result. The public product path must synthesize one complete write tool, actually create its file, send a successful tool result to the provider, and finish successfully. Object-form native arguments remain covered by the existing integration test.
- Commands: fmt/test/clippy/build sequence as 05.
- Result: PASS. 26 tests, strict lint and current native debug executable build. This validates native fragment handling locally; actual-provider rerun remains root-owned.
