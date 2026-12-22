# Native Node execution platform

Scope: independent review and repairs of root's initial NativeRuntime, plus tests through the standalone HTTP agent/provider path. Relevant prior evidence: [node-independent.md](node-independent.md), [node-mcp.md](node-mcp.md), [node-workflow.md](node-workflow.md). Environment: Node v26.12.1, 2026-11-10, real localhost HTTP provider fixtures, real temporary Git repositories/files/processes and persistent RuntimeStore records. No hosted paid models, remote PR publication or external GitHub mutation is exercised.

Root clarified permission policy: default/plan may modify leader-private goal/memory/task/schedule metadata, while workspace/external writes require writer mode; a read-only child may send peer messages but cannot mutate other persistent metadata. Job execution cannot exceed either creator or current approval mode. PR review worktrees require writer mode explicitly.

## node-platform-review-1

- Independent review of root's initial implementation found and repaired: child/team admission races before the first awaited persistence; synchronous runner exceptions leaking children/running records; operator interaction timer/listener leaks and invalid answers consuming a pending interaction; aliases disguising denied native tool outcomes as success; missing tool argument type/unknown-field validation; silent default→auto-edit escalation for remote PR review worktrees; and a write-only mailbox with no consumable read API.
- Additional lifecycle fixes: mark running workers interrupted on restart, cancel nondurable scheduled jobs on restart, abort running cron callbacks on deletion, restrict execution to creator/current permission minimum, and await cancelled worker cleanup on shutdown. Root's concurrent Batch/extension edits were preserved.
- `node --check node/src/platform.mjs` PASS. Schema helper smoke PASS after adding locked Ajv; helper compiles strict JSON Schema without a network loader and validates nested constraints. Root owns integrating it into model child outputs.

## node-platform-tests-1

- `node --test node/tests/platform.test.mjs` FAIL 6/7, duration 436 ms.
- Real HTTP workflow test exposed incorrect default writer option in workflow's delegate bridge; fixed in the workflow owner module, as recorded in `node-workflow-http-fix-1`.

## node-platform-tests-2

- `node --test node/tests/platform.test.mjs node/tests/workflow.test.mjs` PASS 15/15, duration 2360 ms.
- Public chat path: real child model tool attempt denied, no forbidden file created; real two-child structured workflow returns values and 14 reported provider tokens.
- Scheduler: durable job survives actual server restart and executes the real model callback; lowering current settings to plan denies its original yolo write; transient job persists cancelled.
- Teams: create/update task, start actual background model worker, send/read peer message, cancel another live worker, verify completed/cancelled agent records and task/mailbox persistence after restart.
- Runtime rules: 12 concurrent admissions launch only four workers; synchronous runner failure persists failed state and frees the slot; denied alias outcomes propagate; actual operator response is required and listener cleanup is observed; local Git diff passes through distinct read-only finder/verifier callbacks and review persistence; nested JSON Schema constraints and external-reference refusal pass.

## node-platform-full-1

- `git diff --check -- node` PASS; `npm test --prefix node` PASS 29/29, duration 2635 ms.
- This is the complete Node state after MCP peer fixes, QuickJS workflows and the initial platform repair/integration tests. Root's later Batch/extension/schema-runner changes require their own subsequent final verification.
- Limits: local review uses actual Git capture and explicit fake finder/verifier callbacks; external `gh` PR capture/publication/push was not exercised. Operator interaction is verified at runtime here; public HTTP response and extension-MCP integration tests follow separately.

## node-platform-http-extension-1

- `node --test node/tests/platform.test.mjs` PASS 9/9, duration 562 ms.
- Added public HTTP SSE interaction parsing and `/api/interactions/:id` response: a live chat waits for the actual operator answer, resumes successfully, and rejects replay of the consumed interaction.
- Added extension approval through the same HTTP answer endpoint, real skill discovery, actual packaged stdio MCP chat execution, disable/removal from both catalogs, and persisted disabled state after server restart.
- Schema helper now rejects regex/format/all-reference keywords explicitly, with depth 32/node 4096 bounds and no retained per-call compile cache. Nested integer/enum/required/additional-property validation remains supported. A data property named `pattern` remains legal. Root integrated preflight and result validation in real child execution.

## node-platform-full-2

- `npm test --prefix node` FAIL 45/46, duration 2598 ms. Root's concurrently added `platform-safety.test.mjs` had a temporal-dead-zone test defect: a local `fixture` variable shadowed its factory before initialization. All other cases passed. Root fixed that fixture and independently ran its seven safety cases successfully.
- The chained diff check did not execute after the failing command; it is not claimed as passed for this run.

## node-platform-full-3

- `npm test --prefix node` PASS 47/47, duration 2816 ms; `git diff --check -- node` PASS.
- Includes root-owned PR origin-mismatch rejection, actual autofix Git-hook preservation/validation, scheduled Batch approval downgrades, extension secret masking/manifest boundary, non-Git glob, direct/generic read-only MCP checks, descriptor-cap fallback, and all eighteen skill-package asset tests, in addition to this owner's HTTP runtime/workflow/Batch cases.

## node-platform-full-4

- `npm test --prefix node` PASS 48/48, duration 2779 ms; `git diff --check -- node` PASS after the final workflow abort-race and persisted-budget regressions.
- Current passing state spans standalone engine, MCP, skill assets, QuickJS workflows, real child models, scheduler/team/mailbox/operator/extension flows, Batch multipart/delivery/retry and independent safety cases. Hosted provider/model quality and external remote publication remain outside these local fixtures.

## node-live-tool-diagnostic-1

- 2026-11-10; independent follow-up to root's `live-1794274836522` in [live.md](live.md), which completed a real-provider text request but failed `NODE_TOOL_SUCCESSFUL_WRITE_TOOL_MISSING` after the platform expanded the tool catalog.
- Scope fixed before execution: at most two real configured-provider requests, one using the original absolute output-path prompt and one using a workspace-relative output path. Each starts a fresh session with isolated temporary settings, workspace and logs, yolo mode, maximum six model turns and 120-second request timeout. Provider credentials/endpoint and raw model responses are never printed or recorded; all generated data/logs are removed after shutdown.
- Absolute path PASS: one known `write_file` call; its matching tool result has `is_error:false`; output file exists with exact required bytes; final marker present; request completed.
- Relative path PASS: one known `write_file` call; its matching tool result has `is_error:false`; output file exists with exact required bytes; final marker present; request completed.
- Static catalog count: nine workspace descriptors plus 41 native platform descriptors, 50 total. The compatibility SSE initial frame reports the nine immediate workspace names before asynchronous runtime discovery; it is not the model's full registry count.
- Diagnosis: the reported failure was not reproduced in either bounded live probe. These observations reject a deterministic absolute-path restriction or universally broken 50-tool dispatch in the current Node state. They do not establish the original failure's cause; stochastic model tool omission remains an inference because the original failure retained no safe per-tool metadata. No agent/provider source change was justified by the available evidence. Root was asked to retain only known tool names, counts and error flags on future failures while preserving the strict successful-write assertion.
