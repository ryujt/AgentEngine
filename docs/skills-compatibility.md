# Original skills and native execution requirements

ChatEngine imports all **18** skill instruction sets from Qwen Code commit `79a60bc1e2a2114e953de7e0f5d8f559d82144bf`. Each server contains its own assets under `skills/<original-name>/`; its two native skills remain separate. Neither server needs the reference checkout to read these assets.

The source inventory is in each server's `skills/upstream-manifest.json`. It records the source commit, original frontmatter, per-file SHA-256 and byte count, per-skill tree digest, exact declared tool names, required runtime behavior, and helper commands. Rust translates Han text into Korean and replaces conflicting review-language rules with Korean/English output rules. Its current hashes describe packaged localized bytes; `upstreamSha256`/`upstreamBytes` and upstream skill/tree totals preserve original provenance for changed assets. Node retains the original bytes. `native-adapter` identifies the independent execution integration. The matrix below links behavioral evidence; asset hashes alone do not prove execution, hosted-service access or model quality.

Run from the repository root:

```sh
node scripts/sync-skills.mjs --dry-run
node scripts/sync-skills.mjs --target .chatengine/skills-upstream-review
node scripts/sync-skills.mjs --target node/skills --check
cargo test --manifest-path rust/Cargo.toml
```

`--source <checkout>` selects a different local reference checkout. Repeat `--target <server/skills>` to select destinations. A newly introduced skill stops synchronization until its execution requirements have been reviewed. All targets are checked before any write; a localized manifest stops synchronization and directs the operator to a separate staging directory. `--check` compares pristine upstream bytes, so it reports localized targets explicitly rather than claiming they match. Native Rust tests verify the localized manifest. Synchronization writes only original skill asset paths and generated upstream metadata; it leaves the two native skills and any separately named adapter files alone.

The script copies original bytes, including the review references, dataviz references and palette validator. It materializes `docs/users` Markdown as `qc-helper/docs`, matching upstream packaging rather than retaining a checkout-dependent symlink. It excludes TypeScript runtime sources, tests, documentation-site `_meta.ts` files, and the review maintainer's `DESIGN.md` (also excluded by upstream packaging). Existing copyright headers remain intact; `UPSTREAM-LICENSE` carries the original Apache-2.0 license and `UPSTREAM-NOTICE.md` identifies the source. User documentation has no local image assets at this commit; its remote images and links to upstream developer/design documents remain original references.

| Original skill | Execution contract beyond loading Markdown |
| --- | --- |
| `agent-delegation` | Agent dispatch, fork history, custom agent definitions and execution policy. This reference does not itself launch a worker. |
| `auto-memory` | Resident policy supplies private/user/project/team directories, frontmatter template and indexes; persistence, retrieval and generated team index are runtime behavior. |
| `autofix-pr` | Native helper state machine, author trust, owned worktrees, watch ownership, bounded pushes/retries, guarded writes, background agent notifications and durable cron. |
| `batch` | Foreground concurrent agents, bounded chunks, cancellation, per-file success/failure aggregation. |
| `batch-api` | Asynchronous DashScope executor: readiness check, immutable preview digest, explicit spending gate, waiter, safe delivery and explicit retries. |
| `coordinate` | Shared team tasks, peer messages, runtime-enforced read-only workers, one worktree-pinned writer and shutdown. |
| `dataviz` | Readable references and palette validation. The original validator is JavaScript; Rust needs its own equivalent to keep execution independent of Node. |
| `extension-creator` | Scaffold templates, extension registry/loaders, link consent, manifest hydration, build/trust checks and re-link behavior. |
| `goal-draft` | Active goal query and either proposal dialog or explicitly unapplied objective handoff. Drafting must not start the work. |
| `loop` | Cron create/list/delete, self-paced wakeups, scheduled turn delivery, durable/session ownership, autonomous/task-file sentinels and cancellation. |
| `new-app` | File/edit/shell tools, user questions and plan approval continuation; actual project toolchain supplies build verification. |
| `qc-helper` | Skill-relative documentation reads. The content documents Qwen Code; those settings are not ChatEngine's configuration schema. |
| `review` | Deterministic helper pipeline, isolated worktrees, review-agent, workflow orchestration, evidence/coverage/certification, artifact schemas and authorized public writes. |
| `simplify` | Three concurrent read-only foreground reviewers returning inline findings, followed by edits and verification. |
| `stuck` | Process/shell inspection. Original matching and sidecar/log paths identify Qwen processes; native diagnostics require an explicit mapping. |
| `workflow-authoring` | Deterministic sandbox API, schema-bound agents, limits/budgets, worktree policy, journals, cancellation and resume. |
| `workflow-creator` | Saved workflow discovery, JavaScript metadata, slash dispatch and the workflow-authoring runtime. Saving does not authorize execution. |
| `zvec-grep-install` | Explicit consent, npm/zg installation, managed configuration/guidance and daemon disclosure. Original `--target qwen` is an integration destination that requires adaptation. |

`agent-delegation-skill.ts`, `auto-memory-skill.ts`, and `workflow-authoring-skill.ts` are reference-routing/inlining implementations for the identically named bundled skills. They do not introduce three additional skill names. `auto-memory` is conditionally advertised by the original runtime. The original manager can additionally load `generated-ui` from an integration-specific configured directory, user/project/provider skills, and extension skills; these are outside the requested `packages/core/src/skills/bundled` inventory.

The original loader also interprets `allowedTools` as session permission rules, `disable-model-invocation`, `user-invocable`, `when_to_use`, model overrides, conditional paths, priority and managed hooks. Preserving YAML as text does not implement these semantics. Declared tool rules, including parameter/path constraints in `autofix-pr`, must not become blanket authorization in a native adapter. The original review is **415,819 bytes**. Both loaders now admit the original asset and expose bounded progressive `read_skill_file` reads, while native adapter instructions avoid injecting the entire prompt into every request.

Workflow scripts use `phase`, `log`, `agent`, `parallel`, `pipeline`, nested `workflow`, `args`, and `budget.{total,spent,remaining}`. Their source is an async function body with top-level `await` and `return`, optionally preceded by literal metadata. They cannot import modules or access filesystem, environment, shell or network directly; agents perform I/O. `Date` and `Math.random` are forbidden for deterministic replay. Per-agent failure returns `null`; malformed calls reject. Schema results use `structured_output`. Journals cache only the unchanged ordered prefix of prompts/options with the same `args`. The manifest contains the full option list.

Review and autofix assets contain instructions to invoke the active Qwen executable through `QWEN_CODE_CLI`. Independent native execution must route these operations to native implementations rather than start Qwen. Review has 44 registered helper operations, listed in the manifest; many helpers generate further worker briefs. Coverage/cost accounting reads session transcripts and usage records, so a native implementation needs a real evidence adapter. It must not manufacture compatible-looking records to satisfy a gate.

The original review's public submission and artifact publication bind authorization to a session-private verbatim invocation record or explicitly permitted operator settings, keep host/repository/PR identity pinned, and refuse low/medium/minimal posting. Autofix similarly routes pushes, replies and CI reruns through helpers with watch ownership and budgets. Native execution must preserve these boundaries. These external write paths require separate evidence; local asset integrity checks do not validate them.

See [the inventory verification record](../tests/test-history/skills-mcp-inventory.md) for the exact checks and their limits. Native runtime verification is recorded in the linked Node and Rust histories. External publication/installation/provider preconditions remain separate from the local fixture evidence.

## Implemented native execution matrix

Both servers retain the original skill inventory and route implementation details through native adapter instructions; Rust's Korean localization and response-language policy are explicit local changes. The runtimes execute real callbacks, processes and HTTP requests; the local test providers/MCP/Batch services are fixtures, not hosted production services.

| Skills | Node execution | Rust execution | Local evidence |
| --- | --- | --- | --- |
| `agent-delegation`, `batch`, `simplify`, `new-app` | Actual model children, schema/model/tool policy and bounded concurrency | Actual native provider children, schema/model/effort/tool policy, shared capacity and depth | [Node platform](../tests/test-history/node-native-platform.md), [Rust platform](../tests/test-history/skills-platform-rust.md), [Rust integration](../tests/test-history/rust-mcp.md) |
| `coordinate` | Teams, shared tasks, named peer messages, runtime read-only policy, one worktree writer and cancellation | Teams/tasks/messages, worker identity, read-only policy, one registered worktree writer, cancellation and drop cleanup | Same platform/integration histories |
| `workflow-authoring`, `workflow-creator` | QuickJS WASM plus Acorn preflight and Ajv schemas | Embedded QuickJS with native Rust callbacks and structural schemas | [Node workflows](../tests/test-history/node-workflow.md), [Rust platform](../tests/test-history/skills-platform-rust.md) |
| `loop` | Actual scheduled callbacks, durable/ephemeral state, original approval ceiling | Actual due-job callbacks, durable/ephemeral state, sentinels and original approval ceiling | Same platform/integration histories |
| `auto-memory`, `goal-draft` | Server/workspace memory, goal query/proposal/update, real user interaction | Scoped memory/indexes, goal proposal/evidence and real user interaction | Same platform/integration histories |
| `review`, `autofix-pr` | Real Git/PR capture, finder/verifier, owned worktree fixes/tests and operator-bound publication | Real Git/PR capture, finder/verifier, owned worktree fixes/tests, persisted approval snapshots and native Git/gh helpers | Local Git/callback and safety tests; external authenticated GitHub behavior has separate prerequisites and is not certified by these fixture runs |
| `batch-api` | Native files/batches HTTP, preview digest, actual spending interaction, collection and failed-item retry | Native files/batches HTTP, SHA-256 preview, actual spending interaction, conflict-safe collection and failed-item retry | [Node Batch](../tests/test-history/node-batch.md), [Rust platform](../tests/test-history/skills-platform-rust.md) |
| `extension-creator` | Native manifest scaffold/list/link/enable/disable/unregister; approved skills/MCP hydrate discovery | Equivalent native manifest lifecycle; canonical paths, operator fingerprint, approved skills/MCP discovery | Platform/integration histories |
| `qc-helper`, `dataviz` | Local docs/references, progressive resource reads, original validator through the packaged script tool | Local docs/references and exact original palette algorithm in embedded QuickJS | Original-asset integrity tests; Rust palette PASS/WARN/FAIL fixtures |
| `stuck`, `zvec-grep-install` | Native runtime diagnostics and permissioned external shell commands | Native runtime diagnostics and permissioned external shell commands | Shell/process bounds/cancellation are tested; a live global zvec installation is not performed |

Native review reports use actual Git snapshots and independent agent evidence. They do not manufacture Qwen JSONL usage ledgers, coverage certification or the original 44 helper formats. Qwen TUI/Agent View, extension hooks/channels, OS sandboxing, original session migration and product-specific settings are outside this native integration. `qc-helper` continues to document Qwen Code and identifies that distinction.

Git and authenticated `gh` are required for hosted PR operations. Batch needs the configured provider's asynchronous files/batches routes; Ollama realtime support does not imply Batch support. zvec installation requires the external npm/zg toolchain and an explicit user decision. Projects and MCP servers may require their own executables. Missing prerequisites return errors; they do not become simulated success or a realtime fallback.

For independent setup use `npm ci` in `node/`; Node depends on QuickJS WASM, Acorn and Ajv. Rust links QuickJS through Cargo/rquickjs and needs a C compiler for the initial build, then runs without Node or Qwen. The workflow API supports one nested workflow level, original-item pipeline stages, edited-source prefix resume, known-failure retry on explicit resume and refusal of uncertain in-flight calls. Token usage comes from actual provider usage; missing usage stays unknown.

The native workflow budget uses actual provider total tokens, or actual input plus output, and retains cumulative usage/caps across resume. Cached calls add no usage; nested child ledgers add only newly observed usage. This is an explicit native contract change from the upstream output-only turn-target wording. No target means `budget.total === null` and infinite guest remaining budget; unknown usage stays null rather than becoming an estimate.

Both native review publishers require explicit high effort and a real operator response. Rust persists the exact report/body/head fingerprint before asking, then reuses that report and rechecks origin/local/remote head on approval; it does not rerun paid reviewers. Its isolated real-Git/fake-gh publication evidence is in [the Rust review history](../tests/test-history/rust-review-publication.md). Hosted GitHub posting was not performed by that fixture. Common autofix publication requires actual successful validation, retained hooks, named changed files and a sealed operator-approved worktree snapshot.
