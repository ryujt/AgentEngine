# Native Rust MCP verification

Date: 2026-11-10 (Asia/Seoul)

Implemented native MCP stdio and Streamable HTTP clients, settings validation and secret masking, bounded per-request discovery, merged provider tool schemas, tool dispatch, status frames, approval rules, and cleanup. No Node, Python, Qwen subprocess, or MCP SDK is required by Rust runtime or fixtures. The `rquickjs` Cargo dependency belongs to the separately implemented native skill platform.

Reference specification: [transports](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports), [lifecycle](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle), [tools](https://modelcontextprotocol.io/specification/2025-06-18/server/tools).

Checks:

- `cargo check --manifest-path rust/Cargo.toml`: passed after replacing a borrowed async iterator with an owned settings snapshot to satisfy spawned-future lifetime requirements.
- `cargo test --manifest-path rust/Cargo.toml`: 31/31 passed after initial MCP implementation and model-loop integration.
- Expanded suite: 33/33 passed, including all four accepted protocol versions, unknown-version rejection, HTTP redirect rejection, oversized stdout, cancellation, and descendant termination.
- Cross review with the Node MCP agent identified stricter response XOR/error-shape/isError validation and description bounds; those checks were added. Rust review identified a failed-server discovery-budget poisoning problem in Node; the Node owner is correcting it.

Meaningful coverage includes real local HTTP JSON and SSE fixtures; session and protocol headers; initialized notifications and HTTP 202; paginated tools; ignored unmatched response IDs; unknown server request replies; trusted read-only configuration and rejected untrusted annotation permissions; allowed-tool filtering; RPC errors without remote error disclosure; 128 KiB UTF-8 output bounds; server failure isolation; discovery timeout and cancellation; explicit stdio environment values with inherited provider keys absent; stdio child process group kill on drop; settings redaction and matching-placeholder replay; URL and configuration rejection; existing private settings persistence; and actual OpenAI-compatible/Ollama model → MCP tool → model loops with log content leakage assertions.

Failures found during development:

- A hand-entered expected FNV test vector was incorrect; independently inspected output is `mcp__fixture__echo_tool_1cbb6d75`, and the test vector was corrected.
- After expanding JSON-RPC validation, the 34-test run found a fixture race: the PID file existed before the shell had written its numeric contents. The fixture now waits for a parseable PID instead of file existence. This was a test setup race, not a runtime process cleanup failure.

Final pre-platform integration validation: `cargo test --manifest-path rust/Cargo.toml` passed **34/34** tests (0 failed), including the corrected PID fixture. Elapsed test execution: 1.23 seconds. Additional broad reruns are left to the root agent after its separately owned skill/platform integration.

## Full native platform integration

The user-confirmed full skill runtime was subsequently connected to the native Rust server and real provider loop:

- `AppState` owns the native platform and transient operator interaction receivers. `/api/runtime`, `/api/jobs`, and authenticated one-shot `POST /api/interactions/{id}` are wired. Approval IDs bind the exact original tool, arguments, and session. The model cannot set `operator_approved`; questions return the actual human answer, and dropped requests remove pending interactions.
- Native platform schemas are supplied to both OpenAI-compatible and Ollama providers. Child callbacks run the real bounded provider/tool loop and persist private native child sessions. Child model/effort and structured schema results work, with actual usage envelopes. Read-only enforcement uses an explicit allowlist and rechecks forced tool calls, including generic MCP invocation. Coordination metadata is permitted while workspace writes, shell/scripts, agent orchestration, cron and memory mutation remain denied to read-only workers.
- Child tool restrictions intersect inherited restrictions. Modes never exceed either the original parent mode or the current settings snapshot. Scheduled jobs reuse the same real runner and established session history, persist results, and cannot escalate an original auto-edit job after current settings change to yolo. Named worker messages are injected each model turn.
- The native scheduler invokes due jobs; native memory and team context are injected every turn. Batch settings are configured only for OpenAI-compatible settings and cleared for Ollama.
- Skill resources support numeric character pages and bounded directory listings. Added native `glob`, `grep_search`, `read_many_files`, `edit`, `list_directory`, and `skill` aliases. `run_skill_script` requires yolo and maps the shipped palette validator to embedded native QuickJS execution, without Node.
- The original 18 skills, source commit metadata, license hash, every copied asset hash, complete tree hash, byte counts, native adapters and resource loading are tested. Explicit-only model invocation, explicit selection, Unicode paging, symlink escape rejection, and approved extension skill roots are covered. Approved extension MCP servers hydrate into discovery; runtime responses mask all nested environment/header values.
- Merged schemas are capped at 128 tools and 2 MiB with native core/platform tools first. `mcp_tool_search` exposes bounded matching descriptors from the full discovered registry, and `mcp_invoke` reaches discovered tools omitted from individual advertisement while retaining the exact server permission checks. MCP results exceeding 128 KiB now fail with `MCP_CONTENT_LIMIT` rather than returning truncated structured content.

Integration checkpoints: 43/43, 46/46, 49/49, 51/51, 53/53, and 54/54 tests passed as the feature sets were connected. The 54-test run completed in 1.52 seconds. Tests include real OpenAI-compatible and Ollama child calls, actual embedded workflows, child read-only denial, native child JSON schema/model/effort/usage, peer delivery, operator wait/Approve/question/self-approval rejection/disconnect cleanup, scheduler manual ticks and mode ceilings, native packaged script permission, extension approval/hydration, and generic MCP access beyond the 128-schema advertisement limit.

`cargo build --manifest-path rust/Cargo.toml --release` passed (19.73 seconds including dependency compilation). A final format/test/build pass follows the platform owner's final cancellation and capacity guards.

Model-facing integration checks use local HTTP provider fixtures exercising the actual native adapters, sessions and tool loops. They establish implementation behavior without claiming remote model reasoning quality or paid-provider availability. A final configuration review also rejected explicit null for optional MCP string/array/map fields, matching the documented optional field types and Node validation.

Final contract and security fixes before handoff:

- Added common runtime aliases `memory_read`, `memory_search`, `delete_memory`, `task_get`, and `extensions`, with both platform and engine read-only guards. Workflow `budget`/`resumeId` normalize to native bounded budget/resume inputs. `MEMORY.md` topic/index access is supported.
- Extended approved extensions to enable/disable/uninstall, with disabled packages excluded from MCP discovery and skill catalogs across restart. Uninstall preserves package files. Management results mask MCP environment/header secrets before returning to the provider.
- Bound extension approval to a server-generated SHA-256 fingerprint. The engine captures it before waiting for a human, rejects model-supplied authority fields, and injects the fingerprint only after the authenticated `Approve` response. A changed manifest/registration is rejected before updating the registry. A real interaction-wait regression changes the manifest during the wait and proves the tampered MCP declaration is not linked.
- Scoped named-worker mailboxes and task context to their team. The actual child-model peer-delivery test creates another team with the same worker name and proves its messages are absent from the child context. Worker cross-team sends are rejected; ambiguous parent recipient names require an explicit team.
- Provider usage is exact when reported and explicitly unknown when missing; unknown usage is not converted into fabricated zero-cost workflow accounting.

The post-contract suite passed **57/57** tests (1.70 seconds) before the final accounting regression and independent review-publication patch. Temporary development compile errors while integrating optional guard references/trait qualification were corrected before that passing suite; no failing check was accepted as completion. Final global formatting, full suite and builds are recorded below after the remaining parallel code writer freezes its publication changes.

## Final acceptance result

After the final source freeze, the complete Cargo suite passed **59/59** tests. Formatting, `cargo check`, debug build and release build were checked. Later required acceptance corrections were applied and reverified:

- Batch plans containing `maxCostUsd` fail clearly before file upload or batch submission because native per-model unit prices are not configured; the existing HTTP batch fixture asserts zero uploads/submissions for this unsupported hard cap.
- Omitted workflow args default to `{}`. The existing workflow alias/resume test now exercises `args.foo ?? 'default'` without supplying args.
- Interaction frames forward the exact native publication approval preview. Scheduled `loop.md` files are bounded, regular, canonical workspace reads; the actual scheduler/model fixture proves an outside-workspace symlink's content never reaches the provider.
- The independent public runtime parity harness initially found Rust workflow spend 28 vs Node 14. Rust had made a second provider call after successful child `structured_output`. That result now terminates the child loop with its validated value and current usage. Remaining calls in that batch are skipped, paired results are retained, and the private transcript closes deterministically with the structured JSON rather than another paid model call. The first terminal implementation exposed the native session invariant requiring a final assistant record; that was corrected before acceptance.

Final commands on the corrected source:

- `cargo test --manifest-path rust/Cargo.toml`: **59 passed, 0 failed**, 3.29 seconds.
- `cargo build --manifest-path rust/Cargo.toml`: passed; latest native debug binary is `rust/target/debug/chatengine-rust`.
- `npm run test:runtime-parity`: **PASS for Node and Rust**, using the unchanged acceptance harness. Both executed real HTTP MCP discovery/invocation and embedded QuickJS workflows, made exactly two actual provider child requests, returned identical structured values, accounted for 14 total tokens, retained that spend on cached resume without repeated child calls, exposed an uncapped budget consistently, and emitted sequential SSE envelopes.
- The runtime parity harness appended its run evidence to `tests/test-history/mcp-skills-integration.md` automatically; no manual changes to its assertions were made.

Final corrected-source artifact checks: `cargo fmt --manifest-path rust/Cargo.toml -- --check` passed; `cargo check --manifest-path rust/Cargo.toml` passed (0.59 seconds); `cargo build --manifest-path rust/Cargo.toml --release` passed (5.62 seconds); `git diff --check -- rust tests/test-history/rust-mcp.md` passed. Both native debug and optimized binaries contain the corrected structured terminal, workflow default args, cost-cap rejection, source-path and approval guards.

Root-agent acceptance, reported after these changes: isolated copied Rust folder 59-test suite/build passed with Node removed from PATH; protocol checks, unchanged runtime parity, configured live provider checks for both implementations, OpenAI/Ollama parity, and 9 browser checks all passed. These broader runs are owned and documented by the root agent. Source files are frozen for the authorized staging/commit/push step; this agent did not stage or commit changes.
