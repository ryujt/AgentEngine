# Native Node asynchronous Batch

Scope: independent review and repairs of root's initial `node/src/batch.mjs`, plus local real HTTP multipart/JSONL provider fixtures through the actual BatchService/NativeRuntime/WorkspaceTools path. Node v26.12.1, 2026-11-10. No paid provider jobs or remote files were created. Prior integration evidence is in [node-native-platform.md](node-native-platform.md).

## node-batch-review-1

- Review found delivery could write early output files before a later duplicate/malformed result caused failure, and delivery manifests were saved only at the very end. Fixed by validating the entire output/error row set first, then persisting each successful delivered-file checkpoint. Recollection skips previously delivered item IDs and never overwrites existing targets.
- Terminal failed/expired/cancelled jobs now mark undelivered items failed and preserve any partial successful results, enabling failed-only retry. Truncated retries require a valid positive larger output limit when a prior explicit limit exists. Sources are hashed against submission input, targets are exclusive-created with mode 0600, changed sources/existing targets are held, and only failed/changed-source items enter retry plans.
- Additional bounded behavior: cancel non-2xx bodies; limit row payload size incrementally; validate shared instruction/output-limit inputs; reject unknown provider status; prevent concurrent collection of the same batch; mark asynchronous collector jobs durable.
- `node --check node/src/batch.mjs` PASS.

## node-batch-tests-1

- `node --test node/tests/batch.test.mjs` PASS 4/4, duration 168 ms.
- Actual localhost multipart upload contains `purpose=batch`, a JSONL file, original per-item source text/model/max-token values and stable custom IDs. Submission goes only through `/files` and `/batches`, after a genuine runtime operator interaction. A changed dry-run source invalidates the digest; declining approval makes no billed submit; Ollama refuses with no realtime fallback.
- Delivery verifies ID mapping, 0600 actual target bytes, checkpoint persistence, repeat collection, source/target holds, duplicate/malformed response refusal before any file write, and preservation of successful rows across failed-only retries. Terminal batch failure and expired partial results both remain retryable without resubmitting completed items. Truncation tests reject missing, negative or unchanged token limits.
- All fixtures and generated files are removed. Complete later 48-case Node verification also passes, as recorded in `node-platform-full-4`.
