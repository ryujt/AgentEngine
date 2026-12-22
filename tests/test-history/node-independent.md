# Independent native Node engine

Previous evidence: [implementation.md](implementation.md) describes the prior Qwen CLI wrapper and shared-runtime tests. That architecture is deliberately replaced; old tests do not establish native-provider independence.

Scope: `node/` only plus this history. Required observations: copied folder has no sibling runtime dependency; direct localhost OpenAI and native Ollama streaming; tools enforce modes and workspace boundaries; skills load selected/progressive instructions; complete session history survives restart; provider failures, deadlines, disconnects, capacity and malformed inputs preserve service/history. External hosted models and production load are outside the local fixture evidence.

## node-native-syntax-1

- 2026-11-10, Node v26.12.1; `node --check node/src/server.mjs`, provider and tools.
- PASS: all three syntax checks. No behavior claim.

## node-native-test-1

- 2026-11-10; `npm test --prefix node`, real localhost HTTP fixtures and temporary workspace/data.
- PARTIAL/INTERRUPTED: first five cases passed, then disconnect fixture waited forever for an upstream close when cancellation could occur before an upstream request existed. The process was stopped explicitly. Product timeout/error/history checks passed; the disconnect test had an invalid synchronization assumption.
- Fix: await the actual upstream request before cancellation. This changes test synchronization, not product behavior.
- Review findings fixed before the full rerun: normalize Ollama `/v1` endpoints; reject dangling symbolic links before writes; map native Ollama `thinking` and `tool_name`; reject unsuccessful model finish reasons; avoid logging model-provided tool IDs.

## node-native-test-2

- 2026-11-10; `npm test --prefix node`, Node v26.12.1; duration 1209.647458 ms.
- PASS 7/7: direct OpenAI text/thinking/tool streaming, selected skill prefix, actual file writes, strict SSE sequence, restart resume and 0600 history; native Ollama URL/no-key/usage; denial and malformed/unknown tools with MAX_TURNS; traversal/existing and dangling symlink escapes and edit ambiguity; safe provider 429/error logging and timeout history rollback; actual disconnect abort and session recovery; complete-turn context eviction.
- Fixture limit: provider responses are deterministic localhost protocol fixtures. External model behavior/quality is untested. All generated data removed by cleanup.
- Independent copied-folder and cross-runtime evidence is owned by the integration tester in its own history.

## node-native-test-3

- 2026-11-10; `npm test --prefix node`, Node v26.12.1; duration 1211.707209 ms.
- PASS 7/7 after independent copied-folder tester reproduced a product defect: macOS `/var/...` configured workspace aliases differed from canonical `/private/var/...`, so valid absolute workspace paths were rejected. Preserve the configured workspace alias and map it to the canonical boundary before normal lexical/realpath checks. Added a real absolute-path write regression.
- Shell review found a background child could retain stdout pipes after the parent shell exited and delay completion until timeout. Kill its process group on parent exit as well as cancellation/close; real `sleep 60 & printf finished` regression completes promptly.
- Package tests accept additional user-installed skills rather than requiring an exact two-item catalog.
- `git diff --check -- node` PASS; source search found no Qwen CLI/runner/runtime references in `node/`. Independent tester was notified to recopy the changed source before continuing its isolation harness.

## node-native-test-4

- 2026-11-10; `npm test --prefix node`, Node v26.12.1; duration 1216.82525 ms.
- PASS 7/7 after cross-language Critic found synchronous FIFO opens in Rust and root applied the same counterexample to Node writes. File tools now open with NONBLOCK/NOFOLLOW, inspect the opened handle for a regular file before truncating/writing/reading, and read through a bounded buffer. Real `mkfifo` read/write regressions both fail immediately without hanging or writing. Session loads reject nonregular files before opening.
- Token usage now aggregates numeric values across every model call in a request. The real two-call localhost tool loop asserts six input/prompt and eight output/completion tokens rather than reporting only the final call.
- `git diff --check -- node` PASS. Independent integration tester notified to recopy this material change.
- Read-only Rust Critic findings were sent to the Rust owner/root: FIFO open order; provider-byte cap reset each call; background descendants holding shell pipes; overlapping exact-edit ambiguity; missing explicit finish-reason acceptance; duplicate tool-call ID validation. Their fixes and Rust checks remain in the Rust owner's history.
