import assert from "node:assert/strict";
import { request } from "node:http";
import { after, before, test } from "node:test";
import { createMcpServer } from "../../../server/src/agent/mcp.ts";
import type { McpServer } from "../../../server/src/agent/mcp.ts";
import { ScopeRegistry } from "../../../server/src/agent/scopes.ts";
import type { FailureCode, Snapshot, ToolRead } from "../../../server/src/contracts.ts";
import { email, snapshotOf } from "./fixtures.ts";

const TOKEN = "mcp-test-token";
const scopes = new ScopeRegistry();
let mcp: McpServer;
before(async () => {
  mcp = createMcpServer({ port: 0, token: TOKEN, scopes });
  await mcp.start();
});
after(() => mcp.stop());

interface Reply { status: number; body: any }
// Host 헤더를 바꿔야 하므로 fetch 대신 node:http를 쓴다.
function send(body: string, options: { headers?: Record<string, string>; method?: string; path?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1", port: mcp.port, method: options.method ?? "POST", path: options.path ?? "/mcp",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, ...options.headers },
    }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (chunk: string) => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode!, body: text ? JSON.parse(text) : null }));
    });
    req.on("error", reject);
    req.end(body);
  });
}
const rpc = (method: string, params?: unknown) => send(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));

function issue(snapshot: Snapshot, extra: { ttlMs?: number; onToolRead?: (read: ToolRead) => void } = {}) {
  const reads: ToolRead[] = [];
  const fatal: FailureCode[] = [];
  const scope = scopes.issue({
    attemptId: "a", snapshot, ttlMs: extra.ttlMs ?? 60_000,
    onToolRead: extra.onToolRead ?? ((read) => { reads.push(read); }), onFatal: (code) => { fatal.push(code); },
  });
  return { scope, reads, fatal };
}
async function call(name: string, args: unknown) {
  const { body } = await rpc("tools/call", { name, arguments: args });
  return { error: body.error, isError: body.result?.isError, value: body.result ? JSON.parse(body.result.content[0].text) : null };
}

test("초기화, 알림, ping, 도구 목록을 처리한다", async () => {
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  assert.equal(init.body.result.protocolVersion, "2025-06-18");
  assert.equal((await rpc("initialize", { protocolVersion: "1999-01-01" })).body.result.protocolVersion, "2025-11-25");
  assert.equal((await send('{"jsonrpc":"2.0","method":"notifications/initialized"}')).status, 202);
  assert.deepEqual((await rpc("ping")).body.result, {});
  const { tools } = (await rpc("tools/list")).body.result;
  assert.deepEqual(tools.map((tool: any) => tool.name), ["get_invoices", "get_payments", "get_returns", "get_contract", "search_emails"]);
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.annotations.openWorldHint, false);
    assert.equal(tool.inputSchema.additionalProperties, false);
  }
  assert.equal((await rpc("resources/list")).body.error.code, -32601);
});

test("토큰, Host, Origin, 경로, 메서드, 본문을 검사한다", async () => {
  const ping = '{"jsonrpc":"2.0","id":1,"method":"ping"}';
  const status = async (headers: Record<string, string>) => (await send(ping, { headers })).status;
  assert.equal(await status({}), 200);
  assert.equal(await status({ host: `localhost:${mcp.port}` }), 200);
  for (const authorization of ["", "Bearer ", "Bearer wrong", TOKEN, `Bearer ${TOKEN}x`, `bearer ${TOKEN}`]) {
    assert.equal(await status({ authorization }), 401, authorization);
  }
  assert.equal(await status({ host: `evil.example:${mcp.port}` }), 403);
  assert.equal(await status({ host: "127.0.0.1" }), 403);
  assert.equal(await status({ origin: "http://127.0.0.1:4310" }), 403);
  assert.equal(await status({ "content-type": "text/plain" }), 415);
  assert.equal((await send(ping, { path: "/other" })).status, 404);
  assert.equal((await send("", { method: "GET" })).status, 405);
  assert.equal((await send("", { method: "DELETE" })).status, 405);
  assert.equal((await send("{")).status, 400);
  assert.equal((await send(`[${ping}]`)).status, 400);
  assert.equal((await send('{"jsonrpc":"2.0","id":null,"method":"ping"}')).status, 400);
  assert.equal((await send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(70_000) } }))).status, 413);
});

test("도구는 자기 스냅샷의 자료와 ID만 돌려주고 기록한다", async () => {
  const { scope, reads } = issue(snapshotOf("I-101", "followup", [email("M-1", "문의: kim@example.com, 010-1234-5678, 2026-12-29", { claims: "discount" })]));
  const args = { scopeId: scope.scopeId };
  const invoice = await call("get_invoices", args);
  assert.equal(invoice.isError, false);
  assert.equal(invoice.value.items[0].balanceWon, 100_000);
  assert.equal((await call("get_payments", args)).value.items[0].id, "P-11");
  assert.deepEqual((await call("get_returns", args)).value.items[0].postedAdjustmentIds, []);
  assert.deepEqual((await call("get_contract", args)).value, { invoiceId: "I-101", items: [], complete: true });
  const mail = (await call("search_emails", args)).value.items[0];
  assert.equal(mail.excerpt, "문의: [메일 주소], [전화번호], 2026-12-29");
  assert.equal("claims" in mail, false);
  assert.deepEqual(reads, [
    { seq: 1, tool: "get_invoices", ids: ["I-101"], status: "ok" },
    { seq: 2, tool: "get_payments", ids: ["P-11"], status: "ok" },
    { seq: 3, tool: "get_returns", ids: ["R-11"], status: "ok" },
    { seq: 4, tool: "get_contract", ids: [], status: "empty" },
    { seq: 5, tool: "search_emails", ids: ["M-1"], status: "ok" },
  ]);
});

test("계약의 할인 예상액과 조건 충족 여부를 서버가 계산한다", async () => {
  const { scope } = issue(snapshotOf("I-102"));
  const item = (await call("get_contract", { scopeId: scope.scopeId })).value.items[0];
  assert.equal(item.discountWonIfMet, 200_000);
  assert.equal(item.conditionMet, null);
});

test("잘못된 범위와 인자에는 자료가 없다", async () => {
  const { scope, reads } = issue(snapshotOf("I-101"));
  const expired = issue(snapshotOf("I-101"), { ttlMs: 0 });
  const revoked = issue(snapshotOf("I-101"));
  scopes.revoke(revoked.scope.scopeId);
  for (const scopeId of ["", "demo-104", expired.scope.scopeId, revoked.scope.scopeId]) {
    const result = await call("get_invoices", { scopeId });
    assert.equal(result.isError, true);
    assert.deepEqual(Object.keys(result.value), ["error"]);
    assert.equal(result.value.error.code, "SCOPE_EXPIRED");
  }
  for (const args of [undefined, null, [], {}, { scopeId: 1 }, { scopeId: scope.scopeId, invoiceId: "I-102" }]) {
    assert.equal((await call("get_invoices", args)).value.error.code, "INVALID_ARGUMENTS", JSON.stringify(args));
  }
  assert.equal((await call("run_sql", { scopeId: scope.scopeId })).error.code, -32602);
  assert.deepEqual(reads, [{ seq: 1, tool: "get_invoices", ids: [], status: "error" }]);
  assert.equal(expired.reads.length + revoked.reads.length, 0);
});

test("evidence 단계에서는 메일 조회를 거절한다", async () => {
  const snapshot = snapshotOf("I-104", "evidence");
  snapshot.evidence.push(email("M-44", "보이면 안 되는 메일"));
  const { scope, reads } = issue(snapshot);
  const result = await call("search_emails", { scopeId: scope.scopeId });
  assert.equal(result.value.error.code, "TOOL_NOT_ALLOWED");
  assert.doesNotMatch(JSON.stringify(result), /보이면/);
  assert.equal(reads[0]!.status, "error");
});

test("아홉 번째 조회는 자료 없이 시도를 멈춘다", async () => {
  const { scope, reads, fatal } = issue(snapshotOf("I-101"));
  const results = await Promise.all(Array.from({ length: 9 }, () => call("get_invoices", { scopeId: scope.scopeId })));
  assert.equal(results.filter((item) => item.isError).length, 1);
  assert.deepEqual(reads.map((read) => read.seq), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(fatal, ["TOOL_BUDGET"]);
});

test("기록에 실패한 조회는 자료를 돌려주지 않는다", async () => {
  const { scope, fatal } = issue(snapshotOf("I-101"), { onToolRead: () => { throw new Error("DB"); } });
  assert.equal((await call("get_invoices", { scopeId: scope.scopeId })).value.error.code, "SOURCE_UNAVAILABLE");
  assert.deepEqual(fatal, ["TOOL_FAILED"]);
});

test("한도를 넘는 자료는 불완전한 조회다", async () => {
  const many = Array.from({ length: 51 }, (_, index) => email(`M-${index}`, "메일"));
  const { scope, reads } = issue(snapshotOf("I-103", "followup", many));
  assert.equal((await call("search_emails", { scopeId: scope.scopeId })).value.error.code, "RESULT_TOO_LARGE");
  assert.deepEqual(reads, [{ seq: 1, tool: "search_emails", ids: [], status: "error" }]);
});

test("기준일 뒤에 받은 메일은 보이지 않는다", async () => {
  const late = { ...email("M-9", "나중 메일"), knownOn: "2026-12-25" };
  const { scope } = issue(snapshotOf("I-103", "followup", [late]));
  assert.deepEqual((await call("search_emails", { scopeId: scope.scopeId })).value.items, []);
});
