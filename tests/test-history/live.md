# Live configured-provider parity

The live verifier uses each host's normal root `.env` bootstrap with fresh temporary settings, session storage, and workspace. It sends the same text request and temporary `write_file` request through Node and Rust, checks semantic markers and tool effects, and removes temporary credentials and logs. Provider credentials and endpoint addresses are never included in this history.

Executions append their command, result, and limits below, including failures. The native Ollama compatibility correction is followed by a passing live Node/Rust run.

- Preparation: `node --check tests/live-parity.mjs` passed before the first provider run.
- Bridge verification attempt 1: `node --test tests/ollama.test.mjs` failed, 3/4 passed. UTF-8/usage/options, bidirectional tools, and token/HTTP-error privacy passed; malformed NDJSON was incorrectly classified as a network failure in metadata. Reported to the bridge owner. This used only a synthetic localhost native provider.
- Bridge correction: the owner classified malformed JSON/native shapes as `INVALID_NATIVE_FRAME` and preserved assistant reasoning history. The root agent reported all 9 `npm test` cases passed, including the five bridge cases and actual-Qwen/native-stream-error integration. A subsequent live parity retry was authorized after these checks.

## live-1794268254062

- Started: 2026-11-09T23:50:51.529Z; ended: 2026-11-09T23:50:54.063Z
- Command: `npm run test:live`; real root .env provider, real local Qwen CLI, isolated temporary workspaces and data directories.
- Result: FAIL — NODE_TEXT_ENGINE_ERROR
- node: root .env provider defaults loaded; key masked and preserved by a partial settings update
- Scope: two top-level requests per runtime (text and temporary-file write); tool requests can make multiple model calls. Max turns 6; timeout 120 seconds per request. Free-form wording is not a parity assertion.
- Privacy: no provider key, model response, or endpoint address is printed or recorded; temporary settings and raw logs are removed after the run.

- Diagnostic command: `node --input-type=module` temporary real-Qwen text probe; result: ENGINE_RESULT/failed. Sanitized provider failure was inspected; key, endpoint, hostname, IP addresses and model identifiers were redacted before tool output. Temporary data removed.

- Route diagnosis: temporary transparent local proxy logged only relative method/path/status; actual Qwen outcome failed; observed POST /v1/chat/completions → HTTP 405. Direct minimal POST to configured OpenAI chat path returned HTTP 405; native Ollama /api/chat returned HTTP 200. No provider hostname, key, body or output was recorded; temporary data removed.

## live-1794268627070

- Started: 2026-11-09T23:56:41.428Z; ended: 2026-11-09T23:57:07.070Z
- Command: `npm run test:live`; real root .env provider, real local Qwen CLI, isolated temporary workspaces and data directories.
- Result: PASS
- node: root .env provider defaults loaded; key masked and preserved by a partial settings update
- node: real configured provider completed the text request with the expected marker
- node: real write_file call, matching successful tool result, exact temporary file content, and expected final marker passed
- rust: root .env provider defaults loaded; key masked and preserved by a partial settings update
- rust: real configured provider completed the text request with the expected marker
- rust: real write_file call, matching successful tool result, exact temporary file content, and expected final marker passed
- Node and Rust used identical bootstrapped provider/model settings and passed the same semantic text/tool expectations
- Both hosts kept provider key, endpoint hostname, bearer token, prompts, and response markers out of diagnostic logs
- Scope: two top-level requests per runtime (text and temporary-file write); tool requests can make multiple model calls. Max turns 6; timeout 120 seconds per request. Free-form wording is not a parity assertion.
- Privacy: no provider key, model response, or endpoint address is printed or recorded; temporary settings and raw logs are removed after the run.

## Final independent read-only review

- Reviewed the final native bridge, engine runner, Node environment bootstrap, and Node host integration after the live pass. No additional must-fix defects were found after the owner narrowed malformed-JSON classification and validated native tool/content shapes.
- Command: `node --input-type=module` with a bridge targeting a deliberately closed localhost port. PASS: HTTP 502 and both response/metadata classify it as `UPSTREAM_NETWORK_ERROR`, confirming fetch `TypeError` is not mislabeled as malformed native output.
- This final review made no paid or external provider calls and did not edit implementation code.

## live-1794271252047

- Started: 2026-11-10T00:40:47.539Z; ended: 2026-11-10T00:40:52.047Z
- Command: `npm run test:live`; real root .env provider, independent native engines, isolated temporary workspaces and data directories.
- Result: FAIL — RUST_TEXT_ENGINE_ERROR
- node: root .env provider defaults loaded; key masked and preserved by a partial settings update
- node: real configured provider completed the text request with the expected marker
- node: real write_file call, matching successful tool result, exact temporary file content, and expected final marker passed
- rust: root .env provider defaults loaded; key masked and preserved by a partial settings update
- Scope: two top-level requests per runtime (text and temporary-file write); tool requests can make multiple model calls. Max turns 6; timeout 120 seconds per request. Free-form wording is not a parity assertion.
- Privacy: no provider key, model response, or endpoint address is printed or recorded; temporary settings and raw logs are removed after the run.

## live-1794271416591

- Started: 2026-11-10T00:43:30.857Z; ended: 2026-11-10T00:43:36.591Z
- Command: `npm run test:live`; real root .env provider, independent native engines, isolated temporary workspaces and data directories.
- Result: FAIL — RUST_TOOL_SUCCESSFUL_WRITE_TOOL_MISSING
- node: root .env provider defaults loaded; key masked and preserved by a partial settings update
- node: real configured provider completed the text request with the expected marker
- node: real write_file call, matching successful tool result, exact temporary file content, and expected final marker passed
- rust: root .env provider defaults loaded; key masked and preserved by a partial settings update
- rust: real configured provider completed the text request with the expected marker
- Scope: two top-level requests per runtime (text and temporary-file write); tool requests can make multiple model calls. Max turns 6; timeout 120 seconds per request. Free-form wording is not a parity assertion.
- Privacy: no provider key, model response, or endpoint address is printed or recorded; temporary settings and raw logs are removed after the run.

## live-1794271611110

- Started: 2026-11-10T00:46:46.677Z; ended: 2026-11-10T00:46:51.110Z
- Command: `npm run test:live`; real root .env provider, independent native engines, isolated temporary workspaces and data directories.
- Result: PASS
- node: root .env provider defaults loaded; key masked and preserved by a partial settings update
- node: real configured provider completed the text request with the expected marker
- node: real write_file call, matching successful tool result, exact temporary file content, and expected final marker passed
- rust: root .env provider defaults loaded; key masked and preserved by a partial settings update
- rust: real configured provider completed the text request with the expected marker
- rust: real write_file call, matching successful tool result, exact temporary file content, and expected final marker passed
- Node and Rust used identical bootstrapped provider/model settings and passed the same semantic text/tool expectations
- Both hosts kept provider key, endpoint hostname, bearer token, prompts, and response markers out of diagnostic logs
- Scope: two top-level requests per runtime (text and temporary-file write); tool requests can make multiple model calls. Max turns 6; timeout 120 seconds per request. Free-form wording is not a parity assertion.
- Privacy: no provider key, model response, or endpoint address is printed or recorded; temporary settings and raw logs are removed after the run.

## live-1794274836522

- Started: 2026-11-10T01:40:34.301Z; ended: 2026-11-10T01:40:36.522Z
- Command: `npm run test:live`; real root .env provider, independent native engines, isolated temporary workspaces and data directories.
- Result: FAIL — NODE_TOOL_SUCCESSFUL_WRITE_TOOL_MISSING
- node: root .env provider defaults loaded; key masked and preserved by a partial settings update
- node: real configured provider completed the text request with the expected marker
- Scope: two top-level requests per runtime (text and temporary-file write); tool requests can make multiple model calls. Max turns 6; timeout 120 seconds per request. Free-form wording is not a parity assertion.
- Privacy: no provider key, model response, or endpoint address is printed or recorded; temporary settings and raw logs are removed after the run.

## live-1794276155700

- Started: 2026-11-10T02:02:29.074Z; ended: 2026-11-10T02:02:35.700Z
- Command: `npm run test:live`; real root .env provider, independent native engines, isolated temporary workspaces and data directories.
- Result: PASS
- node: root .env provider defaults loaded; key masked and preserved by a partial settings update
- node: real configured provider completed the text request with the expected marker
- node: safe tool diagnostics: names=["write_file"], successfulWriteResults=1, errors=0, fileExists=true
- node: real write_file call, matching successful tool result, exact temporary file content, and expected final marker passed
- rust: root .env provider defaults loaded; key masked and preserved by a partial settings update
- rust: real configured provider completed the text request with the expected marker
- rust: safe tool diagnostics: names=["write_file"], successfulWriteResults=1, errors=0, fileExists=true
- rust: real write_file call, matching successful tool result, exact temporary file content, and expected final marker passed
- Node and Rust used identical bootstrapped provider/model settings and passed the same semantic text/tool expectations
- Both hosts kept provider key, endpoint hostname, bearer token, prompts, and response markers out of diagnostic logs
- Scope: two top-level requests per runtime (text and temporary-file write); tool requests can make multiple model calls. Max turns 6; timeout 120 seconds per request. Free-form wording is not a parity assertion.
- Privacy: no provider key, model response, or endpoint address is printed or recorded; temporary settings and raw logs are removed after the run.
