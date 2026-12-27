import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorld, gate, propose, readAll, succeed, until } from "./helpers.ts";

test("RUN-01 엔진 없이 잔액만 조회하면 4건 460만 원이고 모델 요청은 0회다", async (t) => {
  const w = await createWorld(t);
  w.fake.state = { ready: false, code: "ENGINE_UNREACHABLE" };
  assert.deepEqual((await w.a.get("/runs/latest")).body, { run: null, openFollowups: [] });
  const run = await w.run("balances");
  assert.equal(run.status, "completed");
  assert.deepEqual(run.totals, { invoicedWon: 10_000_000, paidWon: 5_400_000, postedWon: 0, balanceWon: 4_600_000 });
  assert.deepEqual(run.progress, { total: 4, finished: 4, failed: 0 });
  assert.deepEqual(run.cases.map((row) => [row.invoiceId, row.balanceWon, row.status, row.cause, row.action]), [
    ["I-101", 100_000, "balance", null, null], ["I-102", 200_000, "balance", null, null],
    ["I-103", 300_000, "balance", null, null], ["I-104", 4_000_000, "balance", null, null],
  ]);
  assert.equal(w.fake.calls.length, 0);
  assert.equal(w.count("SELECT count(*) FROM attempts"), 0);
  assert.deepEqual((await w.a.get("/runs/latest")).body.run, { runId: run.runId, status: "completed" });
  const detail = await w.open(run, "I-101");
  assert.deepEqual([detail.snapshot.evidence, detail.canDecide, detail.defaults], [[], false, null]);
});

test("RUN-02 14일은 0건 완료, 15일은 I-101 한 건이고 당일은 연체가 아니다", async (t) => {
  const w = await createWorld(t);
  const empty = await w.run("followup", "2026-12-14");
  assert.deepEqual([empty.status, empty.cases.length, empty.totals.balanceWon], ["completed", 0, 0]);
  const one = await w.run("balances", "2026-12-15");
  assert.deepEqual(one.cases.map((row) => [row.invoiceId, row.balanceWon, row.overdue]), [["I-101", 100_000, false]]);
  assert.equal((await w.run("balances", "2026-12-16")).cases[0].overdue, true);
});

test("RUN-03 도구가 빠지면 AI 조사만 503이고 복구하면 다시 받는다", async (t) => {
  const w = await createWorld(t);
  w.fake.state = { ready: false, code: "TOOLS_MISMATCH" };
  const rejected = await w.a.post("/runs", { asOf: "2026-12-24", stage: "followup" });
  assert.deepEqual([rejected.status, rejected.body.error.code], [503, "AI_NOT_READY"]);
  assert.equal(w.count("SELECT count(*) FROM runs"), 0);
  assert.deepEqual((await w.a.get("/session")).body.ai, { ready: false, code: "TOOLS_MISMATCH" });
  assert.equal((await w.run("balances")).status, "completed");
  w.fake.state = { ready: true, code: null };
  assert.equal((await w.run("followup")).status, "completed");
});

test("RUN-04 준비 검사는 통과해도 실제 호출이 거절되면 실패로 남고 원인을 만들지 않는다", async (t) => {
  const w = await createWorld(t);
  w.fake.script = () => ({ ok: false, code: "ENGINE_ERROR" });
  const run = await w.run("followup");
  assert.equal(run.status, "failed");
  assert.equal(run.totals.balanceWon, 4_600_000);
  assert.ok(run.cases.every((row) => row.status === "failed" && row.errorCode === "ENGINE_ERROR" && row.cause === null && row.action === null));
});

test("RUN-05 두 건 뒤 연결이 끊겨도 같은 실행을 이어 보고 요청은 네 번뿐이다", async (t) => {
  const w = await createWorld(t);
  const hold = gate();
  w.fake.script = async (input) => {
    if (input.snapshot.invoice.id === "I-103") await hold.promise;
    return succeed(input);
  };
  const { body: { runId } } = await w.a.post("/runs", { asOf: "2026-12-24", stage: "followup" });
  await until(() => w.fake.calls.length === 3);
  const middle = (await w.a.get(`/runs/${runId}`)).body;
  assert.deepEqual([middle.status, middle.progress, middle.totals.balanceWon], ["running", { total: 4, finished: 2, failed: 0 }, 4_600_000]);
  assert.deepEqual((await w.b.get("/runs/latest")).body.run, { runId, status: "running" });
  hold.open();
  const done = await w.finished(runId);
  assert.deepEqual([done.runId, done.status, done.progress.finished], [runId, "completed", 4]);
  assert.equal(w.fake.calls.length, 4);
});

test("RUN-06 메일 조회가 실패한 건만 재시도한다", async (t) => {
  const w = await createWorld(t);
  w.fake.script = (input) => {
    if (input.snapshot.invoice.id !== "I-103") return succeed(input);
    readAll(input, "search_emails");
    return { ok: false, code: "TOOL_FAILED" };
  };
  const first = await w.run("followup");
  assert.deepEqual([first.status, first.progress], ["partial", { total: 4, finished: 4, failed: 1 }]);
  const failed = await w.open(first, "I-103");
  assert.equal(failed.errorCode, "TOOL_FAILED");
  assert.deepEqual(failed.reads.at(-1), { seq: 5, tool: "search_emails", status: "error", ids: [] });

  w.fake.script = succeed;
  const ready = first.cases.find((row) => row.invoiceId === "I-101")!;
  // 완료 건이 섞이면 아무 건도 다시 열지 않는다.
  const mixed = await w.a.post(`/runs/${first.runId}/retry`, { caseIds: [failed.caseId, ready.caseId] });
  assert.deepEqual([mixed.status, mixed.body.error.code], [409, "CASE_NOT_FAILED"]);
  assert.equal((await w.a.get(`/runs/${first.runId}`)).body.status, "partial");
  assert.equal((await w.a.post(`/runs/${first.runId}/retry`, { caseIds: ["case-none"] })).status, 404);
  assert.equal((await w.a.post(`/runs/${first.runId}/retry`, { caseIds: [] })).status, 422);

  assert.equal((await w.a.post(`/runs/${first.runId}/retry`, { caseIds: [failed.caseId] })).status, 202);
  const second = await w.finished(first.runId);
  assert.deepEqual([second.runId, second.status, second.totals.balanceWon], [first.runId, "completed", 4_600_000]);
  assert.equal(w.count("SELECT count(*) FROM attempts"), 5);
  assert.equal(w.count("SELECT max(attempt_no) FROM attempts WHERE case_id=?", failed.caseId), 2);
});

test("RUN-07 전체 기한 초과 뒤 재시도하고 진행 중에 중단한다", async (t) => {
  const w = await createWorld(t);
  w.fake.script = () => ({ ok: false, code: "TIMEOUT" });
  const failed = await w.run("followup");
  assert.equal(failed.status, "failed");
  w.fake.script = async (input) => {
    if (input.snapshot.invoice.id === "I-101") return succeed(input);
    await new Promise<void>((resolve) => input.signal.addEventListener("abort", () => resolve()));
    return { ok: false, code: "CANCELLED" };
  };
  await w.a.post(`/runs/${failed.runId}/retry`, { caseIds: failed.cases.map((row) => row.caseId) });
  await until(() => w.fake.callsFor("I-102").length === 2);
  const running = await w.open(failed, "I-101");
  assert.deepEqual([running.runStatus, running.status, running.canDecide], ["running", "ready", false]);
  const cancelled = await w.a.post(`/runs/${failed.runId}/cancel`);
  assert.deepEqual(cancelled, { status: 200, body: { runId: failed.runId, status: "cancelled", progress: { total: 4, finished: 1, failed: 0 } } });
  assert.equal(w.fake.callsFor("I-102")[1].signal.aborted, true);
  const run = await w.finished(failed.runId);
  assert.deepEqual(run.cases.map((row) => row.status), ["ready", "cancelled", "cancelled", "cancelled"]);
  const done = await w.open(run, "I-101");
  assert.deepEqual([done.cause, done.canDecide], ["return", false]);
  const decision = await w.decide(done, { payload: { note: "확인" } });
  assert.deepEqual([decision.status, decision.body.error.code], [409, "RUN_NOT_REVIEWABLE"]);
  assert.equal((await w.a.post(`/runs/${failed.runId}/retry`, { caseIds: [run.cases[1].caseId] })).status, 409);
});

test("RUN-07 엔진을 기다리는 AI 실행이 잔액 조회를 막지 않는다", async (t) => {
  const w = await createWorld(t);
  const hold = gate();
  w.fake.script = async (input) => { await hold.promise; return succeed(input); };
  const { body } = await w.a.post("/runs", { asOf: "2026-12-24", stage: "evidence" });
  await until(() => w.fake.calls.length === 1);
  assert.equal((await w.run("balances")).status, "completed");
  assert.equal((await w.a.get(`/runs/${body.runId}`)).body.status, "running");
  // 대기 중인 두 번째 AI 실행은 시작 전에 중단할 수 있다.
  const queued = (await w.a.post("/runs", { asOf: "2026-12-24", stage: "followup" })).body.runId;
  assert.equal((await w.a.get(`/runs/${queued}`)).body.status, "queued");
  assert.equal((await w.a.post(`/runs/${queued}/cancel`)).status, 200);
  hold.open();
  assert.equal((await w.finished(body.runId)).status, "completed");
  assert.equal(w.fake.calls.length, 4);
});

test("RUN-08 잘못된 입력은 422, 조회자는 403이고 실행은 생기지 않는다", async (t) => {
  const w = await createWorld(t);
  for (const body of [
    { asOf: "2026-02-30", stage: "balances" }, { asOf: "2026-13-01", stage: "balances" }, { asOf: "2026-12-25", stage: "balances" },
    { asOf: "2026-12-24", stage: "all" }, { asOf: "2026-12-24" }, {}, { asOf: "2026-12-24", stage: "balances", customer: "A" },
  ]) assert.equal((await w.a.post("/runs", body)).status, 422, JSON.stringify(body));
  assert.equal((await w.v.post("/runs", { asOf: "2026-12-24", stage: "balances" })).status, 403);
  assert.equal(w.count("SELECT count(*) FROM runs"), 0);
  assert.equal(w.fake.calls.length, 0);
  // 한국 시각으로 다음 날이 되면 받는다.
  w.now("2026-12-24T15:00:00Z");
  assert.equal((await w.a.post("/runs", { asOf: "2026-12-25", stage: "balances" })).status, 202);
});

test("RUN-04 끝나지 않거나 예외를 던지는 조사기도 해당 건만 실패시킨다", async (t) => {
  const w = await createWorld(t);
  w.fake.script = (input) => {
    if (input.snapshot.invoice.id === "I-102") throw new Error("고장");
    return { ok: true, proposal: propose(input.snapshot) }; // 조회 기록 없음
  };
  const run = await w.run("evidence");
  assert.deepEqual(run.cases.map((row) => row.errorCode), ["MISSING_READS", "ENGINE_ERROR", "MISSING_READS", "MISSING_READS"]);
});
