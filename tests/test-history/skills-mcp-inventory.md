# Original skill inventory and asset synchronization

Date: 2026-11-10 (Asia/Seoul). Source: Qwen Code commit `79a60bc1e2a2114e953de7e0f5d8f559d82144bf`; selected source paths were clean.

Scope: the 18 original bundled skills under `packages/core/src/skills/bundled`, their runtime assets, reference routing modules, original loader/frontmatter semantics, and materialized `docs/users` reference content. This record does not claim runtime feature parity or MCP execution coverage.

Inventory: `agent-delegation`, `auto-memory`, `autofix-pr`, `batch`, `batch-api`, `coordinate`, `dataviz`, `extension-creator`, `goal-draft`, `loop`, `new-app`, `qc-helper`, `review`, `simplify`, `stuck`, `workflow-authoring`, `workflow-creator`, `zvec-grep-install`.

Synchronization produces 124 files per server: 121 original skill/reference/documentation files plus manifest, license and attribution. `qc-helper` includes 96 Markdown documentation files; documentation-site TypeScript metadata is excluded. `dataviz` includes its executable palette validator and three references; `review` includes its three references. All 18 `SKILL.md` files preserve original bytes. The pre-existing `workspace-inspection` and `implement-change` assets are left alone.

Checks:

- `node --check scripts/sync-skills.mjs`: passed.
- `node scripts/sync-skills.mjs --dry-run`: enumerated all 18 names and deterministic source/count metadata.
- `node scripts/sync-skills.mjs`: materialized identical independent copies under `node/skills` and `rust/skills`.
- `node scripts/sync-skills.mjs --check`: verifies every copied file, manifest and license byte against the source snapshot, without writing.
- Isolated temporary target verification, modified-file negative check and restoration: passed: all 18 skills, 44 review helper names, original documentation assets, modified-file rejection, restored integrity, separately named adapter preservation, and native builtin preservation.

Identified an execution blocker before integration: original `review/SKILL.md` is 415,819 bytes, above both previous native loaders' 128 KiB limit. The inventory also identifies native adapters required for workflows/subagents/teams, scheduling, memory, goals, deterministic CLI helpers, user continuations and native diagnostics. The initial manifest recorded pending native verification; it now records `native-adapter` requirements, with actual execution evidence kept separately in the runtime histories.

No model-provider, GitHub/Aone, Batch API, installation or other external request was executed. No user credentials or private configuration were read. Skill references were inspected; the large review reference was additionally analyzed by a separate read-only agent for runtime/evidence/public-write dependencies. The initial monolithic review output was truncated, so the record relies on bounded reference reads and structural enumeration rather than claiming a complete line-by-line semantic audit of its 415 KiB prompt.
