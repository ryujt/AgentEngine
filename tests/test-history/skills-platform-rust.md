# Native Rust skill execution

Date: 2026-11-10, Asia/Seoul. Files: `rust/src/platform.rs`, `workflow.rs`, and `platformtests.rs`; engine/MCP/interaction integration is recorded separately in [rust-mcp.md](rust-mcp.md).

The platform uses native Rust processes/HTTP and embedded QuickJS. It never starts Qwen or Node. The original 18 skill assets remain byte-identical; native adapters replace implementation-specific CLI plumbing.

Verified behavior includes real asynchronous callback concurrency, original-item pipeline stages, native saved workflow paths, edited-source successful-prefix resume, failed-call retry on explicit resume, nested child journal reuse, uncertain-call refusal, import/clock/random guards and synchronous-loop interruption. Provider usage is counted from actual total tokens or actual input plus output; missing usage is unknown, and no target leaves `budget.total` null with infinite guest remaining budget.

Platform tests cover persistent memory/goals and actual proposal boundaries, child depth/worktree/schema checks, teams and actual callback cancellation, cancellation cleanup on future drop, actual due-job callbacks, original palette PASS/WARN/FAIL behavior in QuickJS, real temporary Git diff capture with independent finder/verifier callbacks, and localhost asynchronous Batch upload/collection/failed-only retry. Process tests verify the environment allowlist and descendant termination; nested child capacity refuses a full window instead of waiting on its own parent slots.

Inventory/assets were verified by `node scripts/sync-skills.mjs --check` after materialization into both independent server folders. An isolated temporary copy also passed tamper rejection, restoration, adapter-file preservation and native-builtin preservation checks.

Native PR operations use owned worktrees, bind host/repository/head, preserve Git hooks, stage explicitly enumerated changed files and require an actual successful command before common autofix publication. Publication snapshots bind an operator fingerprint to the validated tree/result. Approval continuation reuses the saved result rather than rerunning paid model work. Stop cancels an active round and retains its worktree. Native review evidence is distinct from Qwen's original certification/44-helper formats.

The initial nine isolated platform tests passed after correcting an existing-file path join and a fixture's expected palette status. Subsequent full binary integration runs are recorded in the MCP history; the final local run is appended below after execution. No actual hosted PR write, paid provider Batch submission, global zvec installation or credential inspection was performed by these platform tests. Localhost HTTP fixtures exercise protocol behavior, not external service availability or model quality.

Final own full-binary checkpoint: `cargo test --manifest-path rust/Cargo.toml` passed 57/57 tests in 1.71 seconds before the final review-publication and cumulative-budget corrections. After those corrections, `cargo test --manifest-path rust/Cargo.toml platform::tests -- --nocapture` passed 13/13 in 2.77 seconds, including the isolated native publication fixture. The final integration-wide format/build/test and copied-server checks are owned by the root/Rust integration histories.

Cumulative budget regressions assert three real callback usage envelopes of three input plus four output tokens produce 21 tokens, and cached resume retains 21 with no additional callbacks. A saved nested workflow edited only in postprocessing retains five cumulative tokens and one paid callback across resume. Missing usage is represented as null; no output-length estimates are used. The native contract counts provider total tokens rather than the upstream output-only turn-target prose.
