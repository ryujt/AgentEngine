# Native Node MCP

Previous evidence: [node-independent.md](node-independent.md) covers the standalone provider/tool/session engine. This work preserves that uncommitted implementation and adds MCP within `node/`, with no package dependency or sibling runtime requirement.

Scope: stdio and Streamable HTTP MCP tools, settings validation/redaction/persistence, dynamic tool registry, approval-mode enforcement, visible failures, cancellation and bounded resource cleanup. Local executable Node servers and localhost HTTP JSON/SSE fixtures exercise the public product paths. Hosted third-party MCP interoperability and model quality are outside this evidence.

Protocol references: [MCP 2025-06-18 transports](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports) and [lifecycle](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle), consulted 2026-11-10. Product supports tools only and accepts negotiated 2024-11-05, 2025-03-26, 2025-06-18 and 2025-11-25 versions. Implementation requests 2025-06-18. Root owns specialized execution and skill resources separately.

## node-mcp-baseline-1

- 2026-11-10, Node v26.12.1; `node --check node/src/mcp.mjs` PASS; `npm test --prefix node` FAIL 6/7, duration 5265 ms.
- Integration defect: initial `system/init` moved after asynchronous MCP discovery/session creation. The existing disconnect consumer parsed the first SSE chunk for its session ID and received only `start`.
- Fix: retain synchronous `start` and native initialization, then emit merged `tools_updated` and per-server `mcp_status` after discovery. Model requests still receive the complete merged registry before execution.

## node-mcp-baseline-2

- 2026-11-10; `npm test --prefix node` PASS 7/7, duration 1348 ms after preserving initial SSE timing and adding progressive skill-file/script descriptors.
- Existing catalog assertion now checks required names instead of an exact seven-tool count, because the requested skill resource tools extend the registry.

## node-mcp-integration-1

- 2026-11-10; `npm test --prefix node` PASS 11/11, duration 1883 ms, but one `logging.io_failed` diagnostic exposed a test cleanup defect.
- Cause: temporary-directory removal hook ran before app logger shutdown. Fix: perform registered application cleanup before removing the temporary fixture directory.
- Checked real stdio initialization, pagination, Unicode tool alias/schema forwarding, chat tool execution, read-only allowlist versus untrusted annotations, explicit yolo execution, secret exclusion, JSON/SSE HTTP session/version headers, server request refusal, call error results, DELETE cleanup, unsupported protocol, malformed JSON, output limits, timeout and process-group cancellation.

## node-mcp-integration-2

- 2026-11-10; `npm test --prefix node` PASS 11/11, duration 2126 ms, with no logging failure after cleanup correction.
- Added explicit broken-server status to `/api/tools` and compatibility `mcp`/`mcpServers` aliases. Bounded child stdin writes and stricter JSON-RPC errors; names are checked for hash-alias collisions before registry insertion.

## node-mcp-integration-3

- 2026-11-10; `npm test --prefix node` PASS 13/13, duration 2663 ms.
- Added actual `/api/chat` disconnect during a live MCP call, descendant termination and successful session reuse; HTTP redirect refusal and malformed/correlation failures; real stdio messages over 2 MiB, tool count over 128 and aggregate schemas over 2 MiB.
- Fixtures create only synthetic secrets and temporary files, launch real local processes, and clean up known descendants even if a test fails.

## node-mcp-integration-4

- 2026-11-10; `npm test --prefix node` PASS 13/13, duration 2527 ms; `git diff --check -- node` PASS.
- Last changes: explicitly invoked selected skills receive `{explicit:true,model,arguments}`; probes retain explicit server status when their global deadline aborts; MCP alias collisions reject discovery before registry mutation.
- Registry handoff: `descriptors()` returns OpenAI function descriptors; `execute(name,args,{mode,signal,deadline})` returns `{content,is_error}`; optional `classify(name)` supplies safe logging metadata. `runAgent` accepts `registry`, defaulting to `workspaceTools`; `CompositeToolRegistry` combines native/MCP registries and supports root's subsequent specialized-runtime wrapper.
- Independent Critic review was requested from root; slot availability is currently pending. This is implementation-owned verification, not a claim of independent review.

## node-mcp-peer-review-1

- 2026-11-10; Rust MCP owner independently reviewed the Node transport/settings implementation. Accepted finding: a failed server's partially consumed global discovery budget could reject a later healthy server. Fix: roll back discovery count/bytes on failure; real `128 tools, final invalid schema` stdio regression followed by a healthy server passes.
- Also made UTF-8 decoding strict, ignored unrelated SSE response IDs consistently with stdio, and restricted fallback tool logging to advertised tool names. Distinct `McpClient.close` and `McpTools.close` methods were confirmed intentional. Oversized MCP result behavior remains an explicit `MCP_CONTENT_LIMIT` tool error.
- `node --test node/tests/mcp.test.mjs` PASS 7/7, duration 2710 ms. This independently reviewed implementation then passed in the complete 29-case Node run recorded in [node-native-platform.md](node-native-platform.md).
