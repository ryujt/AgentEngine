# Node and cross-runtime verification

Baseline: initial empty node/, rust/, console/; staged qwen-code submodule preserved at 79a60bc1e2 (0.27.1). No prior history. Times use UTC; individual command results follow below.

Success criteria: both HTTP hosts execute the same actual local Qwen CLI, stream progress/tool events and terminal outcome, persist/validate settings, isolate resumable sessions, cancel/timeout cleanly, and produce correlated secret-free diagnostics. A deterministic local OpenAI-compatible provider verifies the real CLI/tool loop; it does not establish quality or availability of an external model service.

## node-unit-1

- Started/ended: 2026-11-09T23:45:01Z–23:45:02Z; baseline initial Node implementation (uncommitted).
- Command: `npm test`; Node v26.12.1, temporary directories, synthetic process driver.
- PASS: 3 tests. Concurrent partial settings updates preserve secrets and 0600 mode; invalid fields rejected; exact 7-day boundary and mixed timestamp cleanup preserve unrelated files even with recent mtime; malformed/missing result fails; disconnect cancels and health survives.
- Evidence level: real HTTP and subprocess adapter, synthetic CLI; actual Qwen boundary remains for parity run.
- Previous: no prior history. Follow-up: actual Qwen + Rust comparison.

## real-qwen-probe-1
- 2026-11-09T23:45:44.226Z; node inline real HTTP+Qwen CLI probe, local provider, isolated data/workspace; PASS; provider calls 2.

## parity-1794268005926

- Started: 2026-11-09T23:46:30.980Z; ended: 2026-11-09T23:46:45.926Z
- Command: `npm run test:parity`; current uncommitted implementation, real local Qwen CLI and synthetic localhost OpenAI provider; separate data directories.
- Result: PASS
- node: authentication, CORS, invalid settings/input/session, secret preservation/reveal, real Qwen text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- rust: authentication, CORS, invalid settings/input/session, secret preservation/reveal, real Qwen text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- node: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- rust: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- Limit: external hosted model/provider quality and production load are untested. Raw temporary logs removed after assertions.

## node-unit-2

- 2026-11-09T23:54Z; `npm test`; 3/3 PASS after independent Critic reproduced a process-wide crash for an assistant content array containing null.
- Fixed guarded tool metadata extraction and added real HTTP/subprocess malformed-content regression. Tightened existing data/config directory modes and final log secret filtering.
- Previous: reference.md Critic probe FAIL. Follow-up: independent re-probe passed in reference.md.

## node-unit-3

- 2026-11-10T00:00Z; `npm test`; 4/4 PASS after user supplied .env bootstrap requirement.
- Added synthetic Ollama dotenv mapping, process variable override, initial0600 copy, persisted API update precedence including explicit key clear. Existing driver/settings/retention regression tests pass.
- Uses temporary synthetic .env; no user provider credentials loaded. Actual configured provider check delegated separately.

## Timestamp correction

Observed wall clock at correction: 2026-11-09T23:50:17Z. The manually estimated timestamps on node-unit-2 and node-unit-3 above are inaccurate; both occurred before this observation, in the listed execution order. Command results and case counts remain unchanged. Later automatic parity entries use tool-observed ISO timestamps.

## parity-1794268275240

- Started: 2026-11-09T23:50:58.122Z; ended: 2026-11-09T23:51:15.240Z
- Command: `npm run test:parity`; current uncommitted implementation, real local Qwen CLI and synthetic localhost OpenAI provider; separate data directories.
- Result: PASS
- node: authentication, CORS, invalid settings/input/session, secret preservation/reveal, real Qwen text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- rust: authentication, CORS, invalid settings/input/session, secret preservation/reveal, real Qwen text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- node: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- rust: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- Limit: external hosted model/provider quality and production load are untested. Raw temporary logs removed after assertions.

## parity-1794268534834

- Started: 2026-11-09T23:55:17.096Z; ended: 2026-11-09T23:55:34.834Z
- Command: `npm run test:parity`; current uncommitted implementation, real local Qwen CLI and synthetic localhost OpenAI provider; separate data directories.
- Result: PASS
- node: authentication, CORS, invalid settings/input/session, secret preservation/reveal, real Qwen text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- rust: authentication, CORS, invalid settings/input/session, secret preservation/reveal, real Qwen text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- node: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- rust: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- Limit: external hosted model/provider quality and production load are untested. Raw temporary logs removed after assertions.

## parity-1794268618177

- Started: 2026-11-09T23:56:40.147Z; ended: 2026-11-09T23:56:58.177Z
- Command: `npm run test:parity -- --native`; current uncommitted implementation, real local Qwen CLI and synthetic localhost native Ollama provider; separate data directories.
- Result: PASS
- node: authentication, CORS, invalid settings/input/session, secret preservation/reveal, real Qwen text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- rust: authentication, CORS, invalid settings/input/session, secret preservation/reveal, real Qwen text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- node: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- rust: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- Limit: external hosted model/provider quality and production load are untested. Raw temporary logs removed after assertions.

## parity-1794268726351

- Started: 2026-11-09T23:58:27.833Z; ended: 2026-11-09T23:58:46.351Z
- Command: `npm run test:parity`; current uncommitted implementation, real local Qwen CLI and synthetic localhost OpenAI provider; separate data directories.
- Result: PASS
- node: authentication, CORS, invalid settings/input/session, secret preservation/reveal, real Qwen text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- rust: authentication, CORS, invalid settings/input/session, secret preservation/reveal, real Qwen text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- node: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- rust: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- Limit: external hosted model/provider quality and production load are untested. Raw temporary logs removed after assertions.

## parity-1794268744175

- Started: 2026-11-09T23:58:46.556Z; ended: 2026-11-09T23:59:04.175Z
- Command: `npm run test:parity -- --native`; current uncommitted implementation, real local Qwen CLI and synthetic localhost native Ollama provider; separate data directories.
- Result: PASS
- node: authentication, CORS, invalid settings/input/session, secret preservation/reveal, real Qwen text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- rust: authentication, CORS, invalid settings/input/session, secret preservation/reveal, real Qwen text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- node: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- rust: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- Limit: external hosted model/provider quality and production load are untested. Raw temporary logs removed after assertions.

## final-startup-1794268764716
- 2026-11-09T23:59:24.716Z; started production-default local Node3001/Rust3002/React5173 with npm run start:node/start:rust/dev:console.
- PASS: both actual server settings.json copies equal original .env key/model/endpoint/provider in memory, files0600, GET settings masks key, both engines ready, console HTTP200. No key/model/endpoint values recorded. Servers left running for user; synthetic fixture stopped and temporary data removed.
- Separate checks: npm test9/9 passed after bounded-body response/subagent/native-stream-error fixes; Rust22 tests/build/Clippy and console12unit/6browser/build plus real-host UI pass recorded in owner histories. Final OpenAI/native parity follows automatic records.

## final-source-check-1794268787306
- 2026-11-09T23:59:47.306Z; git diff --check PASS, qwen-code git status clean (staged parent submodule preserved). README API example specifies OpenAI provider explicitly after native Ollama default support. No runtime code changed after final passing parity.
- Roles: root Node/engine/integration; Rust developer; React developer; independent reference/Critic/tester. All used inherited session model; no model overrides or cost estimates.

## gitignore-1794270075661
- 2026-11-10T00:21:15.661Z; git check-ignore --stdin: PASS13 generated/secret paths ignored and9 source/lock/example paths retained.
- Initial validation harness treated git check-ignore exit1 (expected for no ignored paths) as an exception; corrected to assert exit status explicitly. No product failure found.
- Node/Rust patterns reviewed independently; build/cache rules are scoped to their directories, and application lockfiles remain tracked.

## parity-1794271130349

- Started: 2026-11-10T00:38:45.320Z; ended: 2026-11-10T00:38:50.349Z
- Command: `npm run test:parity`; current uncommitted implementation, independent native engines and synthetic localhost OpenAI provider; separate data directories.
- Result: FAIL — Expected values to be strictly equal:

400 !== 404

- node: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- Limit: external hosted model/provider quality and production load are untested. Raw temporary logs removed after assertions.

## parity-1794271399247

- Started: 2026-11-10T00:43:09.732Z; ended: 2026-11-10T00:43:19.247Z
- Command: `npm run test:parity`; current uncommitted implementation, independent native engines and synthetic localhost OpenAI provider; separate data directories.
- Result: PASS
- node: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- rust: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- node: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- rust: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- Limit: external hosted model/provider quality and production load are untested. Raw temporary logs removed after assertions.

## parity-1794271408261

- Started: 2026-11-10T00:43:19.446Z; ended: 2026-11-10T00:43:28.261Z
- Command: `npm run test:parity -- --native`; current uncommitted implementation, independent native engines and synthetic localhost native Ollama provider; separate data directories.
- Result: PASS
- node: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- rust: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- node: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- rust: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- Limit: external hosted model/provider quality and production load are untested. Raw temporary logs removed after assertions.

## parity-1794274627283

- Started: 2026-11-10T01:36:58.249Z; ended: 2026-11-10T01:37:07.283Z
- Command: `npm run test:parity`; current uncommitted implementation, independent native engines and synthetic localhost OpenAI provider; separate data directories.
- Result: PASS
- node: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- rust: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- node: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- rust: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- Limit: external hosted model/provider quality and production load are untested. Raw temporary logs removed after assertions.

## parity-1794274627286

- Started: 2026-11-10T01:36:58.250Z; ended: 2026-11-10T01:37:07.286Z
- Command: `npm run test:parity -- --native`; current uncommitted implementation, independent native engines and synthetic localhost native Ollama provider; separate data directories.
- Result: PASS
- node: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- rust: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- node: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- rust: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- Limit: external hosted model/provider quality and production load are untested. Raw temporary logs removed after assertions.

## parity-1794276159063

- Started: 2026-11-10T02:02:29.078Z; ended: 2026-11-10T02:02:39.063Z
- Command: `npm run test:parity`; current uncommitted implementation, independent native engines and synthetic localhost OpenAI provider; separate data directories.
- Result: PASS
- node: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- rust: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- node: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- rust: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- Limit: external hosted model/provider quality and production load are untested. Raw temporary logs removed after assertions.

## parity-1794276168852

- Started: 2026-11-10T02:02:39.309Z; ended: 2026-11-10T02:02:48.852Z
- Command: `npm run test:parity -- --native`; current uncommitted implementation, independent native engines and synthetic localhost native Ollama provider; separate data directories.
- Result: PASS
- node: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- rust: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- node: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- rust: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- Limit: external hosted model/provider quality and production load are untested. Raw temporary logs removed after assertions.

## parity-1794550849996

- Started: 2026-11-13T06:20:40.367Z; ended: 2026-11-13T06:20:49.996Z
- Command: `npm run test:parity`; current uncommitted implementation, independent native engines and synthetic localhost OpenAI provider; separate data directories.
- Result: PASS
- node: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- rust: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- node: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- rust: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- Limit: external hosted model/provider quality and production load are untested. Raw temporary logs removed after assertions.

## parity-1794550859110

- Started: 2026-11-13T06:20:50.151Z; ended: 2026-11-13T06:20:59.110Z
- Command: `npm run test:parity -- --native`; current uncommitted implementation, independent native engines and synthetic localhost native Ollama provider; separate data directories.
- Result: PASS
- node: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- rust: authentication, CORS, invalid settings/input/session, secret preservation/reveal, native agent text+tool+resume, provider error, timeout, disconnect cancellation and recovery passed
- node: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- rust: JSONL correlation, disconnect stop evidence and synthetic secret exclusion passed
- Limit: external hosted model/provider quality and production load are untested. Raw temporary logs removed after assertions.
