// 가짜 HTTP 엔진으로 investigate()와 readiness()를 검사한다.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, test } from "node:test";
import { createAgent } from "../../../server/src/agent/index.ts";
import type { Agent } from "../../../server/src/agent/index.ts";
import type { InvestigateResult, Snapshot, ToolRead } from "../../../server/src/contracts.ts";
import { PROPOSALS, snapshotOf } from "./fixtures.ts";

type Handler = (req: IncomingMessage, res: ServerResponse, body: any) => void | Promise<void>;
let chat: Handler = (_req, res) => { res.destroy(); };
let api: Record<string, unknown> = {};
let apiCalls = 0;
let closed = 0;
let agent: Agent;
let engineUrl = "";
const engine = createServer(async (req, res) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  if (req.url === "/api/chat") {
    res.on("close", () => { closed += 1; });
    await chat(req, res, JSON.parse(text));
    return;
  }
  apiCalls += 1;
  const body = api[req.url!];
  if (req.url !== "/api/health" && req.headers.authorization !== "Bearer engine-token") { res.writeHead(401).end(); return; }
  if (body === undefined) { res.writeHead(500).end(); return; }
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
});

function makeAgent(timeoutMs = 5000, url = engineUrl): Agent {
  return createAgent({
    engineUrl: url, engineToken: "engine-token", mcpPort: 0, mcpToken: "mcp-token",
    clock: { now: () => new Date("2026-12-24T01:00:00Z") },
  }, { timeoutMs });
}
before(async () => {
  await new Promise<void>((resolve) => { engine.listen(0, "127.0.0.1", resolve); });
  engineUrl = `http://127.0.0.1:${(engine.address() as AddressInfo).port}`;
  agent = makeAgent();
  await agent.start();
});
after(async () => {
  await agent.stop();
  engine.close();
  engine.closeAllConnections();
});
afterEach(() => { closed = 0; });

/** 프레임 순번을 붙여 보내는 도우미 */
function stream(res: ServerResponse, requestId = "r-1") {
  res.writeHead(200, { "content-type": "text/event-stream" });
  let seq = 0;
  const raw = (frame: Record<string, unknown>) => res.write(`event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`);
  const send = (type: string, data: unknown, change: Record<string, unknown> = {}) => {
    seq += 1;
    raw({ requestId, seq, timestamp: "t", type, data, ...change });
  };
  const use = (name: string) => send("qwen", { type: "assistant", message: { content: [{ type: "tool_use", id: "c", name, input: {} }] } });
  const done = (text: string, status = "completed") => {
    send("done", { status, sessionId: "s", result: text, exitCode: 0 });
    res.end();
  };
  return { send, use, done };
}
async function tool(name: string, scopeId: string): Promise<any> {
  const response = await fetch(`http://127.0.0.1:${agent.mcpPort}/mcp`, {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer mcp-token" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { scopeId } } }),
  });
  return (await response.json() as any).result;
}
const scopeOf = (body: any): string => /scopeId=([\w-]+)/.exec(body.prompt)![1]!;
const ALL = ["get_invoices", "get_payments", "get_returns", "get_contract", "search_emails"];
const GOOD = JSON.stringify(PROPOSALS["I-101"]);

async function investigate(options: { snapshot?: Snapshot; signal?: AbortSignal; agent?: Agent; onRequestId?: () => void } = {}) {
  const reads: ToolRead[] = [];
  const ids: string[] = [];
  const result = await (options.agent ?? agent).investigate({
    attemptId: "attempt-1", snapshot: options.snapshot ?? snapshotOf("I-101"),
    signal: options.signal ?? new AbortController().signal,
    onRequestId: options.onRequestId ?? ((id) => { ids.push(id); }), onToolRead: (read) => { reads.push(read); },
  });
  return { result, reads, ids };
}
const code = (result: InvestigateResult) => (result.ok ? "OK" : result.code);

test("정상 조사는 제안을 돌려주고 범위를 폐기한다", async () => {
  let seen: any;
  let scopeId = "";
  chat = async (req, res, body) => {
    seen = { body, authorization: req.headers.authorization };
    scopeId = scopeOf(body);
    const out = stream(res);
    out.send("start", { implementation: "codex" });
    for (const name of ALL) {
      out.use(`receivables/${name}`);
      assert.equal((await tool(name, scopeId)).isError, false);
    }
    out.done(GOOD);
  };
  const { result, reads, ids } = await investigate();
  assert.deepEqual(result, { ok: true, proposal: PROPOSALS["I-101"] });
  assert.deepEqual(ids, ["r-1"]);
  assert.deepEqual(reads.map((read) => read.tool), ALL);
  assert.equal(seen.authorization, "Bearer engine-token");
  assert.deepEqual(Object.keys(seen.body).sort(), ["options", "prompt", "skills"]);
  assert.deepEqual(seen.body.options, { approvalPolicy: "never", sandbox: "read-only" });
  assert.match(seen.body.prompt, /^I-101의 .*기준일 2026-12-24, 단계 followup/);
  assert.equal(JSON.parse((await tool("get_invoices", scopeId)).content[0].text).error.code, "SCOPE_EXPIRED");
});

test("받아들일 수 없는 스트림마다 정해진 사유로 끝난다", async () => {
  const start = (res: ServerResponse) => {
    const out = stream(res);
    out.send("start", {});
    return out;
  };
  const cases: [string, string, Handler][] = [
    ["조회 생략", "MISSING_READS", (_q, res) => start(res).done(GOOD)],
    ["오류 뒤 완료", "ENGINE_ERROR", (_q, res) => { const out = start(res); out.send("error", { code: "ENGINE_ERROR" }); out.done(GOOD); }],
    ["엔진 시간 초과", "TIMEOUT", (_q, res) => { const out = start(res); out.send("error", { code: "TIMEOUT" }); out.done("", "failed"); }],
    ["실패한 완료", "ENGINE_ERROR", (_q, res) => start(res).done("", "failed")],
    ["취소된 완료", "ENGINE_ERROR", (_q, res) => start(res).done(GOOD, "cancelled")],
    ["done 없는 종료", "STREAM_BROKEN", (_q, res) => { start(res); res.end(); }],
    ["연결 끊김", "STREAM_BROKEN", (_q, res) => { start(res); setTimeout(() => res.destroy(), 20); }],
    ["빈 응답", "STREAM_BROKEN", (_q, res) => { stream(res); res.end(); }],
    ["start 없음", "STREAM_BROKEN", (_q, res) => stream(res).done(GOOD)],
    ["start 중복", "STREAM_BROKEN", (_q, res) => { const out = start(res); out.send("start", {}); out.done(GOOD); }],
    ["순번 누락", "STREAM_BROKEN", (_q, res) => { const out = start(res); out.send("qwen", {}, { seq: 3 }); out.done(GOOD); }],
    ["순번 중복", "STREAM_BROKEN", (_q, res) => { const out = start(res); out.send("qwen", {}, { seq: 1 }); out.done(GOOD); }],
    ["다른 요청 혼입", "STREAM_BROKEN", (_q, res) => { const out = start(res); out.send("qwen", {}, { requestId: "r-2" }); out.done(GOOD); }],
    ["모르는 프레임", "STREAM_BROKEN", (_q, res) => { const out = start(res); out.send("future", {}); out.done(GOOD); }],
    ["JSON 아님", "STREAM_BROKEN", (_q, res) => { start(res); res.end("data: {\n\n"); }],
    ["문자열 아닌 결과", "STREAM_BROKEN", (_q, res) => { const out = start(res); out.send("done", { status: "completed", result: {} }); res.end(); }],
    ["승인 요청", "INTERACTION_REQUESTED", (_q, res) => { const out = start(res); out.send("interaction", { id: "x" }); out.done(GOOD); }],
    ["서버 요청", "INTERACTION_REQUESTED", (_q, res) => { const out = start(res); out.send("qwen", { type: "system", subtype: "server_request" }); out.done(GOOD); }],
    ["SSE 아님", "STREAM_BROKEN", (_q, res) => { res.writeHead(200, { "content-type": "application/json" }).end("{}"); }],
    ["400", "ENGINE_ERROR", (_q, res) => { res.writeHead(400).end("{}"); }],
    ["401", "ENGINE_ERROR", (_q, res) => { res.writeHead(401).end("{}"); }],
    ["409", "ENGINE_BUSY", (_q, res) => { res.writeHead(409).end("{}"); }],
    ["429", "ENGINE_BUSY", (_q, res) => { res.writeHead(429).end("{}"); }],
    ["응답 전 끊김", "ENGINE_UNREACHABLE", (_q, res) => { res.destroy(); }],
    ...["shell", "apply_patch", "codex/list_mcp_resources", "receivables/run_sql", "other/get_invoices", "get_invoices"].map(
      (name): [string, string, Handler] => [name, "FORBIDDEN_TOOL", (_q, res) => { const out = start(res); out.use(name); out.done(GOOD); }],
    ),
  ];
  for (const [name, expected, handler] of cases) {
    chat = handler;
    assert.equal(code((await investigate()).result), expected, name);
  }
});

test("시간 초과와 중단은 연결을 닫고 범위를 회수한다", async () => {
  let scopeId = "";
  let started = () => {};
  chat = (_req, res, body) => {
    scopeId = scopeOf(body);
    stream(res).send("start", {});
    started();
  };
  const slow = makeAgent(150);
  assert.equal(code((await investigate({ agent: slow })).result), "TIMEOUT");

  const controller = new AbortController();
  const ready = new Promise<void>((resolve) => { started = resolve; });
  const pending = investigate({ signal: controller.signal });
  await ready;
  controller.abort();
  assert.equal(code((await pending).result), "CANCELLED");
  assert.equal((await tool("get_invoices", scopeId)).isError, true);
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.equal(closed, 2);

  chat = () => assert.fail("이미 중단된 시도는 보내지 않는다");
  assert.equal(code((await investigate({ signal: AbortSignal.abort() })).result), "CANCELLED");
});

test("stop()은 진행 중인 조사를 끝낸다", async () => {
  let started = () => {};
  const ready = new Promise<void>((resolve) => { started = resolve; });
  chat = (_req, res) => { stream(res).send("start", {}); started(); };
  const other = makeAgent();
  await other.start();
  const pending = investigate({ agent: other });
  await ready;
  await other.stop();
  assert.equal(code((await pending).result), "CANCELLED");
});

test("조회 한도를 넘으면 완료 프레임이 와도 TOOL_BUDGET이다", async () => {
  chat = async (_req, res, body) => {
    const out = stream(res);
    out.send("start", {});
    for (let index = 0; index < 9; index += 1) await tool(ALL[index % 5]!, scopeOf(body));
    out.done(GOOD);
  };
  const { result, reads } = await investigate();
  assert.equal(code(result), "TOOL_BUDGET");
  assert.equal(reads.length, 8);
});

test("콜백이 예외를 던져도 investigate는 던지지 않는다", async () => {
  chat = (_req, res) => { stream(res).send("start", {}); };
  assert.equal(code((await investigate({ onRequestId: () => { throw new Error("DB"); } })).result), "ENGINE_ERROR");
});

test("엔진이 없으면 ENGINE_UNREACHABLE이다", async () => {
  const none = makeAgent(1000, "http://127.0.0.1:1");
  assert.equal(code((await investigate({ agent: none })).result), "ENGINE_UNREACHABLE");
  assert.deepEqual(await none.readiness(), { ready: false, code: "ENGINE_UNREACHABLE" });
});

test("준비 검사는 상태, 스킬, 서버, 도구를 모두 본다", async () => {
  const good = (): Record<string, any> => ({
    "/api/health": { implementation: "codex", engineReady: true },
    "/api/settings": { provider: "openai", apiKeySet: true },
    "/api/skills": { skills: [{ skills: [{ name: "receivable-investigation", enabled: true, path: "/x/receivable-investigation/SKILL.md" }, { name: "imagegen", enabled: true, path: "/y" }] }] },
    "/api/mcp": { servers: [{ name: "receivables", toolCount: 5, errorCode: null }] },
    "/api/tools": { mcp: ALL.map((name) => `receivables/${name}`) },
  });
  const cases: [string | null, (value: Record<string, any>) => void][] = [
    [null, () => {}],
    [null, (v) => { v["/api/settings"] = { provider: "ollama", apiKeySet: false }; }],
    ["ENGINE_NOT_READY", (v) => { v["/api/health"].engineReady = false; }],
    ["ENGINE_NOT_READY", (v) => { v["/api/health"].implementation = "qwen"; }],
    ["ENGINE_NOT_READY", (v) => { v["/api/settings"].apiKeySet = false; }],
    ["ENGINE_NOT_READY", (v) => { delete v["/api/mcp"]; }],
    ["SKILL_MISSING", (v) => { v["/api/skills"].skills[0].skills.shift(); }],
    ["SKILL_MISSING", (v) => { v["/api/skills"].skills[0].skills[0].enabled = false; }],
    ["SKILL_MISSING", (v) => { v["/api/skills"].skills[0].skills.push({ name: "receivable-investigation", enabled: true, path: "/z/receivable-investigation/SKILL.md" }); }],
    ["UNEXPECTED_SERVER", (v) => { v["/api/mcp"].servers.push({ name: "other", toolCount: 1, errorCode: null }); }],
    ["TOOLS_MISMATCH", (v) => { v["/api/mcp"].servers = []; }],
    ["TOOLS_MISMATCH", (v) => { v["/api/mcp"].servers[0].errorCode = "x"; }],
    ["TOOLS_MISMATCH", (v) => { v["/api/tools"].mcp.pop(); }],
    ["TOOLS_MISMATCH", (v) => { v["/api/tools"].mcp[0] = "receivables/run_sql"; }],
  ];
  for (const [expected, change] of cases) {
    api = good();
    change(api);
    assert.deepEqual(await makeAgent().readiness(), { ready: expected === null, code: expected }, String(change));
  }
  // 잠깐 저장하고, 동시에 물어도 한 번만 검사한다.
  api = good();
  apiCalls = 0;
  const cached = makeAgent();
  await Promise.all([cached.readiness(), cached.readiness()]);
  await cached.readiness();
  assert.equal(apiCalls, 5);
});
