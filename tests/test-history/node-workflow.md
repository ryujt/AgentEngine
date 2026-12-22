# Isolated native Node workflows

Scope: replace the initial `node:vm` host-function sandbox with QuickJS compiled to WebAssembly, preserving workflow orchestration, real delegate calls, durable checkpoints and actual provider usage. Read [node-independent.md](node-independent.md) and [node-mcp.md](node-mcp.md) for the underlying engine/protocol evidence. Node v26.12.1, 2026-11-10; all data and delegates in these logic tests are synthetic and temporary. Real HTTP model delegation is separately covered by [node-native-platform.md](node-native-platform.md).

The primary QuickJS [repository documentation](https://github.com/justjake/quickjs-emscripten) and installed 0.32.0 package documentation/types were read before implementation. Dependency installation added `quickjs-emscripten` plus a lockfile; `npm install --save quickjs-emscripten` completed with zero reported vulnerabilities. Package copying now requires `npm ci` before startup.

## node-workflow-smoke-1

- `node --check node/src/workflow.mjs` PASS; direct product `executeWorkflow` smoke with a real QuickJS runtime and fake delegate PASS.
- Returned the delegate's `ok` result and five actual reported tokens from two input plus three output tokens. No text-length token estimates remain.

## node-workflow-tests-1

- `node --test node/tests/workflow.test.mjs` FAIL 7/8, duration 2299 ms.
- Test oracle defect: `agent.constructor` is an isolated AsyncFunction constructor. The test set `escaped=true` immediately after constructing its rejected Promise, without awaiting execution. The guest had no host `process`; awaiting the returned Promise demonstrated the rejection. Fix: await the constructor's async execution before deciding whether host data was accessible.
- Product review also prevented a rejected mismatched-source/args resume from mutating the existing journal's state.

## node-workflow-tests-2

- `node --test node/tests/workflow.test.mjs` PASS 8/8, duration 2292 ms.
- Verified metadata/top-level await/return, args, phases/logging, seven real guest thunks across a four-delegate window, position-aligned outputs, independent item pipelines/null slots, duplicate in-flight step IDs, restart resume without repeated delegate calls, source/args refusal, actual/unknown token usage, budget exhaustion, cached failed agent results, constructor/dynamic-property host escape attempts, unavailable imports/Date/random, infinite loops, heap stress, source/result bounds, stalled Promise refusal, async cancellation/listener cleanup, uncertain paid-call replay refusal, named/path workflows, shared nested budgets, recursion and symlink/path boundaries.
- CPU loop and allocation stress each terminate within the one-second guest execution budget; 32 MiB guest heap and 512 KiB stack are bounded. A host delegate must honor its passed AbortSignal to cancel its external work; the executor disposes all guest handles immediately on cancellation and never resumes a disposed isolate.

## node-workflow-http-fix-1

- Real public chat integration in `node/tests/platform.test.mjs` found a product integration defect: default `agent()` options explicitly set `read_only:false` when no `agentType` existed, so default-mode workflow children were denied as writers and returned null.
- Fix: default workflow agents to read-only; the review-agent type is always read-only. Explicit writer requests remain controlled by parent mode/read-only context in NativeRuntime.
- `node --test node/tests/platform.test.mjs node/tests/workflow.test.mjs` PASS 15/15, duration 2360 ms. Real HTTP workflow delegates returned structured values and 14 actual provider tokens. Full 29-test pass is recorded in the native platform history.

Remaining evidence limits: workflow orchestration tests use an explicit fake delegate for timing/cancellation; provider quality and hosted integrations are not inferred. Root owns ongoing integration and independent review after handoff.

## node-workflow-contract-review-1

- Root independently reviewed original workflow contract parity and required `pipeline` stages to receive `(value, originalItem, index)`, pure literal metadata validation/removal, static forbidden API refusal before paid dispatch, edited-source replay by unchanged call prefix, and known failed-agent retries on explicit resume. These later requirements replace the initial exact-source/cached-failure policy above; uncertain pending calls still refuse automatic replay.
- Added locked Acorn parser rather than using regex for JavaScript validation. All static/dynamic imports, direct Date references and Math.random accesses are refused before any delegate starts. Leading metadata is checked as pure literal data, stripped from guest code and retained as bounded journal metadata; unknown fields are dropped.
- Resume cache v2 hashes canonical args and each request in deterministic call order. Only completed calls in the longest unchanged prefix are reused; the first changed/failed call starts live execution. Same-run repeated explicit step IDs still deduplicate. Legacy nonempty journals without safe cache metadata refuse resume.
- `node --test node/tests/workflow.test.mjs` PASS 10/10, duration 2363 ms. Added actual original-item pipeline and edited-source prefix examples, static-before-dispatch tests and pure-metadata visibility checks.

## node-workflow-nested-review-1

- Root required original one-level nested workflow cap and replay of edited child postprocessing. Matching parent workflow checkpoints now resume their child journal instead of caching the whole child return value; completed child agent prefixes remain cached while edited child transforms execute.
- `node --test node/tests/workflow.test.mjs` PASS 11/11, duration 2333 ms. The nested regression edits a child multiplier from two to three: parent resume returns nine instead of six with exactly one paid delegate call and five reported tokens across both attempts.

## node-workflow-cancel-review-1

- Final review found a source-loading cancellation race: an abort between the initial signal check and listener attachment could be missed. Recheck after attaching the listener; an immediately cancelled inline workflow now dispatches zero agents.
- Persist the run's original token cap and inherit it on resume unless the caller explicitly supplies a new cap. A five-token exhausted run stays exhausted on ordinary resume; explicitly raising it to ten admits the next call. No token estimates are used.
- Complete `npm test --prefix node` PASS 48/48, duration 2779 ms; `git diff --check -- node` PASS. This follows the 47-case complete pass and one root-owned fixture correction documented in the platform history. No further product changes were made after this run.
- Independent Rust MCP/runtime owner subsequently reviewed the final QuickJS workflow: guest constructor chains stay in the isolated heap; bridge serialization/disposal guards prevent late callbacks from using a disposed context; pending paid-call checkpoints refuse replay; nested journals share the actual usage budget and resume by childRunId. No further blocker was found. Missing provider usage intentionally makes spent/remaining unknown; the hard call limit remains enforced.

## node-workflow-uncapped-budget-1

- Root identified an original-contract mismatch: absent token targets incorrectly defaulted to a 100000-token cap. Align with the original workflow authoring contract and Rust: no target exposes `budget.total === null`; with known usage, `budget.remaining() === Infinity`; missing provider usage keeps spent and remaining null. Explicit numeric caps and inherited resume caps retain their previous enforcement; call, CPU and wall-clock bounds remain unchanged.
- Added a focused guest regression comparing no target, a ten-token cap and unknown usage. `node --test node/tests/workflow.test.mjs` PASS 13/13, duration 2330 ms, including existing numeric/resume budget, cancellation and isolation regressions. No other product module changed for this correction.
