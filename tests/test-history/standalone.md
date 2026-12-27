# Standalone native runtime verification

## Scope and evidence baseline

- Goal: copied `node/` and `rust/` folders must build/test and serve native chat, tools, skills and durable sessions without the repository, Qwen CLI or shared runner. Rust must serve with no Node executable on its runtime `PATH`.
- Existing `implementation.md`, `rust.md` and `live.md` entries exercised the former Qwen/shared-runner implementation. They do not establish native implementation correctness or folder independence.
- Test owner: independent Tester/Critic. Product implementations belong to the Node and Rust developers; this owner changes only `tests/standalone.mjs` and this history.
- Environment: temporary copied folders outside the repository; synthetic localhost OpenAI and native Ollama providers; explicit missing dotenv file and synthetic credentials. Production dotenv files are excluded from copies and provider configuration.
- Required checks: copied-folder unit checks/build; source dependency boundaries; real file write effects and denial; text and streamed envelopes; skill selection reaching the model; session continuation after process restart; provider errors, timeout, admission/cancellation recovery, instance isolation, FIFO read/write denial and secret-free logs.
- Limits: deterministic provider fixtures establish runtime behavior, not external model quality, hosted-provider availability, production load or unrestricted shell sandboxing.

## standalone-pending

- State at record creation: PENDING, recorded before running unfinished native code. The test harness is being authored while the native implementations are in progress.
- Planned command: `node tests/standalone.mjs`.
- Expected evidence: actual copied application processes and copied Rust test/build; only the model boundary is synthetic. Tool success requires observed filesystem effects and matching tool-result evidence; assistant prose alone does not count.


## standalone-harness-syntax

- Observed: 2026-11-10T00:35:46.771528+00:00.
- Command: `node --check tests/standalone.mjs`.
- Result: PASS; checks harness syntax only. Native application execution is still pending.

## standalone-1794271042405

- Started: 2026-11-10T00:37:21.022Z; ended: 2026-11-10T00:37:22.405Z.
- Command: `node tests/standalone.mjs`; copied folders outside repository; synthetic OpenAI/native Ollama model boundary.
- Result: FAIL — copied Node unit catalog assertion observed the integration-only isolation-check skill in addition to the two packaged skills.
- Classification/correction: test fixture interference. Moved custom skill creation after copied unit checks; no product defect inferred from this run.
- Both source copies exclude repository siblings, dotenv files, caches and prior workspaces; source dependency checks passed.
- Scratch copies and raw fixture logs removed after execution. External provider quality/load are outside this evidence.

## standalone-1794271057218

- Started: 2026-11-10T00:37:35.664Z; ended: 2026-11-10T00:37:37.218Z.
- Command: `node tests/standalone.mjs`; copied folders outside repository; synthetic OpenAI/native Ollama model boundary.
- Result: FAIL — absolute-inside file write produced no file after both provider relative-write checks passed.
- Classification/correction: product defect. On macOS, the configured temporary workspace used the /var alias while the tool canonicalized it to /private/var and rejected the original absolute alias. Node owner preserved configured alias equivalence while maintaining realpath bounds; subsequent copied-folder checks passed.
- Both source copies exclude repository siblings, dotenv files, caches and prior workspaces; source dependency checks passed.
- node: copied-folder unit checks passed.
- node/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- node/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- Scratch copies and raw fixture logs removed after execution. External provider quality/load are outside this evidence.

## standalone-1794271104996

- Started: 2026-11-10T00:38:22.086Z; ended: 2026-11-10T00:38:24.996Z.
- Command: `node tests/standalone.mjs --node`; copied folders outside repository; synthetic OpenAI/native Ollama model boundary.
- Result: PASS.
- node source copies exclude repository siblings, dotenv files, caches and prior workspaces; source dependency checks passed.
- node: copied-folder unit checks passed.
- node/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- node/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- node: approval/path denials, restart continuation, session isolation, provider error, timeout/max turns, session busy/capacity, disconnect recovery and secret-free logs passed.
- Scratch copies and raw fixture logs removed after execution. External provider quality/load are outside this evidence.

## standalone-1794271117187

- Started: 2026-11-10T00:38:18.629Z; ended: 2026-11-10T00:38:37.187Z.
- Command: `node tests/standalone.mjs --rust`; copied folders outside repository; synthetic OpenAI/native Ollama model boundary.
- Result: FAIL — foreign-instance session check returned 400 while the test expected 404.
- Classification/correction: incomplete test precondition. The foreign Rust instance had no configured API key and rejected settings first. Configured the synthetic provider before checking session ownership; final run returned 404. At that snapshot Node checked session ownership first. Rust owner later aligned validation order before the final copied-folder runs.
- rust source copies exclude repository siblings, dotenv files, caches and prior workspaces; source dependency checks passed.
- rust: copied-folder unit checks and build passed.
- rust/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- Scratch copies and raw fixture logs removed after execution. External provider quality/load are outside this evidence.

## standalone-1794271173155

- Started: 2026-11-10T00:39:13.096Z; ended: 2026-11-10T00:39:33.155Z.
- Command: `node tests/standalone.mjs`; copied folders outside repository; synthetic OpenAI/native Ollama model boundary.
- Result: PASS.
- node and rust source copies exclude repository siblings, dotenv files, caches and prior workspaces; source dependency checks passed.
- node: copied-folder unit checks passed.
- node/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- node/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- node: approval/path denials, restart continuation, session isolation, provider error, timeout/max turns, session busy/capacity, disconnect recovery and secret-free logs passed.
- rust: copied-folder unit checks and build passed.
- rust/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust: approval/path denials, restart continuation, session isolation, provider error, timeout/max turns, session busy/capacity, disconnect recovery and secret-free logs passed with node-free runtime PATH.
- Scratch copies and raw fixture logs removed after execution. External provider quality/load are outside this evidence.

## Independent review closeout

- Reviewed the native Node agent/provider/session/tools/skills/server modules and corresponding Rust provider/engine/session/tools/skills/server modules, without editing their implementations.
- Concrete findings addressed by implementation owners and exercised in final verification: empty provider completions must fail; public provider failures use ENGINE_ERROR; absolute-inside macOS path aliases work; existing and dangling symlink escapes remain denied. Truncation rejection is checked on both provider wires.
- Final standalone PASS exercises all seven tools through actual copied processes. Read/edit/list/search/read_skill require successful tool-result evidence; write/edit additionally require resulting file contents; shell requires its actual output. Permission denial requires an error tool result and unchanged or absent outside files.
- Remaining scope limits: no unrestricted shell sandbox claim; no production model quality, remote provider availability, sustained load or attacker-controlled local data-directory claim. Earlier review observations about Node snapshot symlinks/size checks and workspace skill-root escapes were addressed by the owners before final verification; no current blocker remains from that review.

## standalone-1794271225929

- Started: 2026-11-10T00:40:07.867Z; ended: 2026-11-10T00:40:25.929Z.
- Command: `node tests/standalone.mjs --rust`; copied folders outside repository; synthetic OpenAI/native Ollama model boundary.
- Result: PASS.
- rust source copies exclude repository siblings, dotenv files, caches and prior workspaces; source dependency checks passed.
- rust: copied-folder unit checks and build passed.
- rust/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust: approval/path denials, restart continuation, session isolation, provider error, timeout/max turns, session busy/capacity, disconnect recovery and secret-free logs passed with node-free runtime PATH.
- Scratch copies and raw fixture logs removed after execution. External provider quality/load are outside this evidence.

## standalone-1794271319616

- Started: 2026-11-10T00:41:38.730Z; ended: 2026-11-10T00:41:59.616Z.
- Command: `node tests/standalone.mjs`; copied folders outside repository; synthetic OpenAI/native Ollama model boundary.
- Result: PASS.
- node and rust source copies exclude repository siblings, dotenv files, caches and prior workspaces; source dependency checks passed.
- node: copied-folder unit checks passed.
- node/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- node/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- node: approval/path denials, restart continuation, session isolation, provider error, timeout/max turns, session busy/capacity, disconnect recovery and secret-free logs passed.
- rust: copied-folder unit checks and build passed.
- rust/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust: approval/path denials, restart continuation, session isolation, provider error, timeout/max turns, session busy/capacity, disconnect recovery and secret-free logs passed with node-free runtime PATH.
- Scratch copies and raw fixture logs removed after execution. External provider quality/load are outside this evidence.

## Final special-file regression closeout

- The last full `node tests/standalone.mjs` PASS above copied both owners' latest sources after FIFO fixes and provider/session/shell review changes.
- Actual Unix named pipes were created in each copied workspace. Model-issued read_file and write_file calls both returned error tool results within a 3-second fetch bound under a 1-second request timeout; each named pipe remained a FIFO afterward. This verifies denial without blocking or replacing the special file.
- The copied Rust executable and its actual run_shell_command call ran with a private PATH containing only sh and no Node binary. The test harness itself used Node outside the copied applications.
- Harness reporting text was clarified afterward to name FIFO and empty/truncated-response checks explicitly; assertion behavior did not change after the final passing run.

## Follow-up provider and first-turn cancellation regressions — pending

- Root's actual-provider/UI review found two additional Rust boundary defects after the earlier copied-folder passes: native Ollama can label NDJSON as application/json; cancelling the first model request before completion must retain the initialized empty v1 session for resume.
- The independent harness now labels one native NDJSON fixture application/json. Its cancellation case captures system.init session_id, waits until the synthetic upstream receives the request, aborts before any completion, and requires a successful subsequent request using the same new session ID.
- Rust owner confirmed source/build readiness. Planned command: `node tests/standalone.mjs --rust`; the result follows separately.

## standalone-1794271417060

- Started: 2026-11-10T00:43:18.731Z; ended: 2026-11-10T00:43:37.060Z.
- Command: `node tests/standalone.mjs --rust`; copied folders outside repository; synthetic OpenAI/native Ollama model boundary.
- Result: PASS.
- rust source copies exclude repository siblings, dotenv files, caches and prior workspaces; source dependency checks passed.
- rust: copied-folder unit checks and build passed.
- rust/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust: approval/path/FIFO denials, restart continuation, first-turn abort/resume, session isolation, provider auth/empty/truncation errors, timeout/max turns, session busy/capacity, disconnect recovery and secret-free logs passed with node-free runtime PATH.
- Scratch copies and raw fixture logs removed after execution. External provider quality/load are outside this evidence.

## Targeted actual-provider Rust tool diagnosis — pending

- Trigger: root live-1794271416591 completed Rust text but could not find a successful write_file result.
- Authorized probe: one isolated Rust tool request using the original root dotenv configuration, same live-file prompt, maximum six model calls, 120-second timeout. A transparent local proxy forwards unchanged request/response bodies while retaining only safe shape metadata.
- Output restrictions: tool names, argument keys/types and path-match booleans, tool-result error categories, file-existence/content booleans; no credentials, endpoint/model identifiers, raw arguments or model prose. Temporary settings/logs/workspace are removed afterward.

## actual-rust-tool-probe-1794271561048

- Started: 2026-11-10T00:45:58.950Z; ended: 2026-11-10T00:46:01.048Z.
- Command: one temporary Rust-only actual-provider tool diagnostic through a transparent local proxy; same prompt as tests/live-parity.mjs.
- Safe observations: {"result":"PROBE_COMPLETED","providerRequests":[{"messageRoles":["system","user"],"toolNames":["list_files","read_file","write_file","edit_file","search_files","run_shell_command","read_skill"],"stream":true,"httpStatus":200,"responseType":"application/json"},{"messageRoles":["system","user","assistant","tool"],"toolNames":["list_files","read_file","write_file","edit_file","search_files","run_shell_command","read_skill"],"stream":true,"httpStatus":200,"responseType":"application/json"}],"providerReplies":[{"toolCallsType":"array","calls":[{"name":"write_file","functionKeys":["index","name","arguments"],"argumentsType":"object","validJson":true,"argumentKeys":["file_path","content"],"filePathType":"string","contentType":"string","requestedPathMatch":true,"requestedContentMatch":true}]},{"textChunk":true,"textLength":15,"containsToolMarkup":false},{"textChunk":true,"textLength":8,"containsToolMarkup":false}],"tools":[{"name":"write_file","idType":"string","inputType":"object","argumentKeys":["content","file_path"],"requestedPathMatch":true,"requestedContentMatch":true}],"toolResults":[{"isError":false,"category":"SUCCESS"}],"httpStatus":200,"status":"completed","errorCodes":[],"fileExists":true,"exactContent":true,"finalMarker":true,"secretFreeLogs":true}
- Scope: exactly one top-level tool request; provider calls are counted in the metadata. No raw text/arguments, credentials, endpoint/model identifiers or production files were printed or retained. Scratch workspace/settings/logs removed.

### Actual probe interpretation

- Result: PASS for the single requested actual Rust tool probe: one native write_file call with object arguments, matching successful tool result, exact temporary file content and final marker. Two upstream HTTP requests returned 200; both responses were labeled application/json. Diagnostic logs passed secret/endpoint/prompt exclusion checks.
- The rebuilt Rust executable timestamp preceded probe startup, so this exercised the fragment-fixed binary. The sample contained no fragmented names/string arguments and cannot independently prove the cause of the earlier live failure. The owner-confirmed fragmented-native-call defect is supported by static analysis and its local regression; attributing that particular earlier actual response to fragmentation remains an inference.
- No unchanged actual-provider retry was made. All probe-owned workspace/settings/raw logs were removed.

## standalone-1794271618935

- Started: 2026-11-10T00:46:39.552Z; ended: 2026-11-10T00:46:58.935Z.
- Command: `node tests/standalone.mjs --rust`; copied folders outside repository; synthetic OpenAI/native Ollama model boundary.
- Result: PASS.
- rust source copies exclude repository siblings, dotenv files, caches and prior workspaces; source dependency checks passed.
- rust: copied-folder unit checks and build passed.
- rust/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust: approval/path/FIFO denials, restart continuation, first-turn abort/resume, session isolation, provider auth/empty/truncation errors, timeout/max turns, session busy/capacity, disconnect recovery and secret-free logs passed with node-free runtime PATH.
- Scratch copies and raw fixture logs removed after execution. External provider quality/load are outside this evidence.

### Fragmented-native-call independence closeout

- The latest copied Rust run adds a deterministic native NDJSON fixture splitting the function name into write_ plus file and splitting the JSON argument string across two frames. The copy must reassemble the call, emit a successful tool result, and produce the exact expected file content.
- Result: PASS with the current fragment codec; copied Cargo tests/build and the full Rust standalone matrix also passed under the Node-free runtime PATH. This is synthetic codec evidence, separate from the one successful actual-provider object-argument sample above.

## standalone-1794274898148

- Started: 2026-11-10T01:41:32.720Z; ended: 2026-11-10T01:41:38.148Z.
- Command: `node tests/standalone.mjs --node`; copied folders outside repository; synthetic OpenAI/native Ollama model boundary.
- Result: PASS.
- node source copies exclude repository siblings, dotenv files, caches and prior workspaces; source dependency checks passed.
- node: copied-folder unit checks passed.
- node/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- node/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- node: approval/path/FIFO denials, restart continuation, first-turn abort/resume, session isolation, provider auth/empty/truncation errors, timeout/max turns, session busy/capacity, disconnect recovery and secret-free logs passed.
- Scratch copies and raw fixture logs removed after execution. External provider quality/load are outside this evidence.

## standalone-1794275857117

- Started: 2026-11-10T01:57:32.076Z; ended: 2026-11-10T01:57:37.117Z.
- Command: `node tests/standalone.mjs --node`; copied folders outside repository; synthetic OpenAI/native Ollama model boundary.
- Result: PASS.
- node source copies exclude repository siblings, dotenv files, caches and prior workspaces; source dependency checks passed.
- node: copied-folder unit checks passed.
- node/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- node/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- node: approval/path/FIFO denials, restart continuation, first-turn abort/resume, session isolation, provider auth/empty/truncation errors, timeout/max turns, session busy/capacity, disconnect recovery and secret-free logs passed.
- Scratch copies and raw fixture logs removed after execution. External provider quality/load are outside this evidence.

## standalone-1794276179305

- Started: 2026-11-10T02:02:29.052Z; ended: 2026-11-10T02:02:59.305Z.
- Command: `node tests/standalone.mjs --rust`; copied folders outside repository; synthetic OpenAI/native Ollama model boundary.
- Result: PASS.
- rust source copies exclude repository siblings, dotenv files, caches and prior workspaces; source dependency checks passed.
- rust: copied-folder unit checks and build passed.
- rust/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust: approval/path/FIFO denials, restart continuation, first-turn abort/resume, session isolation, provider auth/empty/truncation errors, timeout/max turns, session busy/capacity, disconnect recovery and secret-free logs passed with node-free runtime PATH.
- Scratch copies and raw fixture logs removed after execution. External provider quality/load are outside this evidence.

## standalone-1794276413138

- Started: 2026-11-10T02:06:26.912Z; ended: 2026-11-10T02:06:53.138Z.
- Command: `node tests/standalone.mjs --rust`; copied folders outside repository; synthetic OpenAI/native Ollama model boundary.
- Result: PASS.
- rust source copies exclude repository siblings, dotenv files, caches and prior workspaces; source dependency checks passed.
- rust: copied-folder unit checks and build passed.
- rust/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust: approval/path/FIFO denials, restart continuation, first-turn abort/resume, session isolation, provider auth/empty/truncation errors, timeout/max turns, session busy/capacity, disconnect recovery and secret-free logs passed with node-free runtime PATH.
- Scratch copies and raw fixture logs removed after execution. External provider quality/load are outside this evidence.

## standalone-1794291253046

- Started: 2026-11-10T06:13:33.327Z; ended: 2026-11-10T06:14:13.047Z.
- Command: `node tests/standalone.mjs --rust`; copied folders outside repository; synthetic OpenAI/native Ollama model boundary.
- Result: PASS.
- rust source copies exclude repository siblings, dotenv files, caches and prior workspaces; source dependency checks passed.
- rust: copied-folder unit checks and build passed.
- rust/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust: approval/path/FIFO denials, restart continuation, first-turn abort/resume, session isolation, provider auth/empty/truncation errors, timeout/max turns, session busy/capacity, disconnect recovery and secret-free logs passed with node-free runtime PATH.
- Scratch copies and raw fixture logs removed after execution. External provider quality/load are outside this evidence.

## standalone-1794550911567

- Started: 2026-11-13T06:21:12.262Z; ended: 2026-11-13T06:21:51.567Z.
- Command: `node tests/standalone.mjs --rust`; copied folders outside repository; synthetic OpenAI/native Ollama model boundary.
- Result: PASS.
- rust source copies exclude repository siblings, dotenv files, caches and prior workspaces; source dependency checks passed.
- rust: copied-folder unit checks and build passed.
- rust/openai: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust/ollama: copied native text, tool filesystem effects, API skill selection and /skill instructions passed.
- rust: approval/path/FIFO denials, restart continuation, first-turn abort/resume, session isolation, provider auth/empty/truncation errors, timeout/max turns, session busy/capacity, disconnect recovery and secret-free logs passed with node-free runtime PATH.
- Scratch copies and raw fixture logs removed after execution. External provider quality/load are outside this evidence.
