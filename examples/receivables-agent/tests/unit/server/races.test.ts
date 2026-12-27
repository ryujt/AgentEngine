import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { InvestigateInput } from "../../../server/src/contracts.ts";
import { addEmail, addPayment } from "../../../server/src/ledger/postings.ts";
import { createWorld, gate, propose, readAll, REJECT, succeed, until } from "./helpers.ts";

const PAY_103 = { invoiceId: "I-103", amountWon: 300_000, paidOn: "2026-12-24" };

test("RACE-01 입금이 먼저 반영되면 이전 초안은 409이고 새 조사에서 빠진다", async (t) => {
  const w = await createWorld(t);
  const run = await w.run("followup");
  const detail = await w.open(run, "I-103");
  w.operator((db) => addPayment(db, PAY_103));
  const reply = await w.decide(detail);
  assert.deepEqual([reply.status, reply.body.error.code, reply.body.error.retryable], [409, "STALE_SOURCE", false]);
  assert.equal(w.count("SELECT count(*) FROM decisions"), 0);
  const changed = await w.open(run, "I-103");
  assert.deepEqual([changed.sourceChanged, changed.canDecide, changed.defaults, changed.balanceWon], [true, false, null, 300_000]);
  assert.ok(!(await w.run("followup")).cases.some((row) => row.invoiceId === "I-103"));
});

test("RACE-01 버전이 같아도 오늘 잔액이 달라졌으면 승인하지 않는다", async (t) => {
  const w = await createWorld(t);
  w.operator((db) => addPayment(db, { ...PAY_103, paidOn: "2026-12-26" }));
  const run = await w.run("followup");
  const detail = await w.open(run, "I-103");
  assert.equal(detail.canDecide, true);
  w.now("2026-12-26T01:00:00Z");
  assert.equal((await w.decide(detail)).body.error.code, "STALE_SOURCE");
  assert.equal((await w.open(run, "I-103")).sourceChanged, true);
});

test("RACE-02 승인이 먼저면 원문을 유지하고 자료 변경만 알린다", async (t) => {
  const w = await createWorld(t);
  const run = await w.run("followup");
  const detail = await w.open(run, "I-103");
  await w.decide(detail);
  w.now("2026-12-24T02:00:00Z");
  w.operator((db) => addPayment(db, PAY_103));
  const after = await w.open(run, "I-103");
  assert.deepEqual([after.decision!.payload, after.decision!.decidedAt, after.sourceChanged], [detail.defaults, "2026-12-24T01:00:00.000Z", true]);
});

for (const [name, firstBody, secondBody, followups] of [
  ["승인 뒤 반려", {}, REJECT, 1], ["반려 뒤 승인", REJECT, {}, 0],
] as const) {
  test(`RACE-03 ${name}는 먼저 저장한 결정만 남긴다`, async (t) => {
    const w = await createWorld(t);
    const run = await w.run("followup");
    const [mine, theirs] = await Promise.all([w.open(run, "I-104", w.a), w.open(run, "I-104", w.b)]);
    assert.equal((await w.decide(mine, firstBody, w.a)).status, 201);
    const late = await w.decide(theirs, secondBody, w.b);
    assert.deepEqual([late.status, late.body.error.code], [409, "ALREADY_DECIDED"]);
    assert.equal(w.count("SELECT count(*) FROM decisions"), 1);
    assert.equal(w.count("SELECT count(*) FROM followups"), followups);
  });
}

test("RACE-03 동시에 보내도 한 건만 저장한다", async (t) => {
  const w = await createWorld(t);
  const detail = await w.open(await w.run("followup"), "I-104");
  const replies = await Promise.all([w.a, w.b, w.a, w.b].map((client) => w.decide(detail, {}, client)));
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 409, 409, 409]);
  assert.equal(w.count("SELECT count(*) FROM followups"), 1);
});

test("RACE-04 응답을 잃어도 같은 키로 복구하고 다른 본문은 거절한다", async (t) => {
  const w = await createWorld(t);
  const run = await w.run("followup");
  const detail = await w.open(run, "I-104");
  const key = randomUUID();
  const first = await w.decide(detail, {}, w.a, key);
  assert.deepEqual((await w.a.get(`/commands/${key}`)).body, { status: 201, response: first.body });
  // 결정이 끝나 버전이 바뀐 뒤에도 최초 응답을 돌려준다.
  w.operator((db) => addPayment(db, { invoiceId: "I-104", amountWon: 1, paidOn: "2026-12-24" }));
  assert.deepEqual(await w.decide(detail, {}, w.a, key), first);
  const reused = await w.decide(detail, REJECT, w.a, key);
  assert.deepEqual([reused.status, reused.body.error.code], [409, "KEY_REUSED"]);
  assert.equal((await w.a.post(`/followups/${first.body.followupId}/checks`, { version: 1 }, key)).body.error.code, "KEY_REUSED");
  assert.equal((await w.b.get(`/commands/${key}`)).status, 404);
  assert.equal(w.count("SELECT count(*) FROM decisions"), 1);
  assert.equal(w.count("SELECT count(*) FROM audit_events WHERE entity_type='decision'"), 1);
});

test("RACE-04 접수와 재시도와 중단도 같은 키에는 한 번만 반영한다", async (t) => {
  const w = await createWorld(t);
  w.fake.script = () => ({ ok: false, code: "TIMEOUT" });
  const key = randomUUID();
  const body = { asOf: "2026-12-24", stage: "followup" };
  const replies = await Promise.all([1, 2, 3].map(() => w.a.post("/runs", body, key)));
  assert.equal(new Set(replies.map((reply) => reply.body.runId)).size, 1);
  const run = await w.finished(replies[0].body.runId);
  // AI가 내려가도 이미 반영한 요청은 최초 응답을 준다.
  w.fake.state = { ready: false, code: "ENGINE_UNREACHABLE" };
  assert.deepEqual(await w.a.post("/runs", { stage: "followup", asOf: "2026-12-24" }, key), replies[0]);
  w.fake.state = { ready: true, code: null };
  const retryKey = randomUUID();
  const caseIds = [run.cases[0].caseId];
  assert.equal((await w.a.post(`/runs/${run.runId}/retry`, { caseIds }, retryKey)).status, 202);
  await w.finished(run.runId);
  assert.equal((await w.a.post(`/runs/${run.runId}/retry`, { caseIds }, retryKey)).status, 202);
  assert.equal(w.count("SELECT count(*) FROM runs"), 1);
  assert.equal(w.count("SELECT count(*) FROM attempts"), 5);
});

test("RACE-05 시도 1의 늦은 결과와 조회 기록은 버린다", async (t) => {
  const w = await createWorld(t);
  w.fake.script = (input) => (input.snapshot.invoice.id === "I-103" ? { ok: false, code: "STREAM_BROKEN" } : succeed(input));
  const run = await w.run("followup");
  const old: InvestigateInput = w.fake.callsFor("I-103")[0];
  w.fake.script = succeed;
  await w.a.post(`/runs/${run.runId}/retry`, { caseIds: [run.cases[2].caseId] });
  await w.finished(run.runId);
  const before = await w.open(run, "I-103");
  readAll(old);
  old.onRequestId("request-late");
  assert.equal(w.app.runs.settle(old.attemptId, { ok: true, proposal: { ...propose(old.snapshot), finding: "늦은 결과" } }), false);
  assert.deepEqual(await w.open(run, "I-103"), before);
  assert.equal(w.count("SELECT count(*) FROM tool_reads WHERE attempt_id=?", old.attemptId), 0);
  assert.equal(w.count("SELECT count(*) FROM attempts WHERE request_id='request-late'"), 0);
});

test("RACE-06 중단이 먼저면 결과를 버리고, 완료가 먼저면 중단이 409다", async (t) => {
  const w = await createWorld(t);
  const hold = gate();
  w.fake.script = async (input) => {
    if (input.snapshot.invoice.id === "I-104") await hold.promise;
    return succeed(input);
  };
  const { body: { runId } } = await w.a.post("/runs", { asOf: "2026-12-24", stage: "followup" });
  await until(() => w.fake.calls.length === 4);
  assert.equal((await w.a.post(`/runs/${runId}/cancel`)).status, 200);
  hold.open();
  // 다음 실행이 끝났다면 앞 건의 늦은 결과도 처리된 뒤다.
  const next = await w.run("followup");
  const cancelled = await w.finished(runId);
  assert.deepEqual([cancelled.status, cancelled.cases[3].status, cancelled.cases[3].cause], ["cancelled", "cancelled", null]);
  assert.equal(w.count("SELECT count(*) FROM tool_reads WHERE attempt_id=?", w.fake.callsFor("I-104")[0].attemptId), 0);
  const late = await w.a.post(`/runs/${next.runId}/cancel`);
  assert.deepEqual([late.status, late.body.error.code], [409, "RUN_FINISHED"]);
  assert.deepEqual(await w.finished(next.runId), next);
});

test("RACE-06 중단 신호를 무시하는 조사기가 다음 실행을 막지 않는다", async (t) => {
  const w = await createWorld(t);
  w.fake.script = () => new Promise(() => {});
  const { body: { runId } } = await w.a.post("/runs", { asOf: "2026-12-24", stage: "followup" });
  await until(() => w.fake.calls.length === 1);
  await w.a.post(`/runs/${runId}/cancel`);
  w.fake.script = succeed;
  assert.equal((await w.run("followup")).status, "completed");
});

test("RACE-07 재시작하면 완료는 유지, 진행 건은 실패, 대기 건은 재개된다", async (t) => {
  const w = await createWorld(t);
  w.fake.script = async (input) => {
    if (input.snapshot.invoice.id === "I-102") await new Promise<void>((resolve) => input.signal.addEventListener("abort", () => resolve()));
    return succeed(input);
  };
  const { body: { runId } } = await w.a.post("/runs", { asOf: "2026-12-24", stage: "followup" });
  await until(() => w.fake.calls.length === 2);
  await w.restart(() => {
    w.operator((db) => assert.equal(db.prepare("SELECT count(*) AS n FROM attempts WHERE status='active'").get()!.n, 1));
    w.fake.script = succeed;
    // 엔진이 늦게 떠도 대기 건을 실패시키지 않는다.
    w.fake.state = { ready: false, code: "ENGINE_UNREACHABLE" };
    setTimeout(() => { w.fake.state = { ready: true, code: null }; }, 100);
  });
  const run = await w.finished(runId);
  assert.equal(run.status, "partial");
  assert.deepEqual(run.cases.map((row) => [row.status, row.errorCode]), [["ready", null], ["failed", "WORKER_INTERRUPTED"], ["ready", null], ["ready", null]]);
  assert.equal(w.fake.callsFor("I-101").length, 1);
  assert.equal((await w.a.post(`/runs/${runId}/retry`, { caseIds: [run.cases[0].caseId] })).status, 409);
  assert.equal((await w.a.post(`/runs/${runId}/retry`, { caseIds: [run.cases[1].caseId] })).status, 202);
  assert.equal((await w.finished(runId)).status, "completed");
});

test("RACE-08 쓰기 권한과 조회 권한을 회수하면 바로 막는다", async (t) => {
  const w = await createWorld(t);
  const run = await w.run("followup");
  const detail = await w.open(run, "I-103");
  const key = randomUUID();
  assert.equal((await w.decide(await w.open(run, "I-101"), {}, w.a, key)).status, 201);
  w.role("A", "viewer");
  assert.equal((await w.decide(detail)).body.error.code, "FORBIDDEN");
  // 권한 검사가 재전송보다 먼저다.
  assert.equal((await w.decide(await w.open(run, "I-101"), {}, w.a, key)).status, 403);
  assert.equal((await w.open(run, "I-103")).canDecide, false);
  assert.equal((await w.a.get("/session")).body.user.role, "viewer");
  w.role("A", "none");
  for (const path of ["/session", "/runs/latest", `/runs/${run.runId}`, `/runs/${run.runId}/cases/${detail.caseId}`, `/commands/${key}`]) {
    const reply = await w.a.get(path);
    assert.deepEqual([reply.status, Object.keys(reply.body)], [403, ["error"]], path);
  }
  assert.equal(w.count("SELECT count(*) FROM decisions"), 1);
  w.role("A", "manager");
  assert.equal((await w.decide(detail)).status, 201);
});

test("RACE-09 같은 버전은 기존 결정으로 잇고 미결 일정이 있으면 새 일정을 거절한다", async (t) => {
  const w = await createWorld(t);
  const one = await w.run("followup");
  const two = await w.run("followup");
  const first = await w.open(one, "I-104");
  const second = await w.open(two, "I-104", w.b);
  const saved = await w.decide(first);
  assert.equal((await w.decide(second, {}, w.b)).body.error.code, "ALREADY_DECIDED");
  assert.equal((await w.decide(second, REJECT, w.b)).body.error.code, "ALREADY_DECIDED");
  const linked = await w.open(two, "I-104");
  assert.deepEqual([linked.decision!.id, linked.decision!.from, linked.followup!.id, linked.canDecide],
    [saved.body.decisionId, { runId: one.runId, caseId: first.caseId }, saved.body.followupId, false]);

  w.operator((db) => addEmail(db, { invoiceId: "I-104", id: "M-45", knownOn: "2026-12-24", excerpt: "약속대로 하겠습니다." }));
  const three = await w.open(await w.run("followup"), "I-104");
  assert.deepEqual([three.decision, three.snapshot.invoice.revision, three.action], [null, 2, "schedule"]);
  const blocked = await w.decide(three);
  assert.deepEqual([blocked.status, blocked.body.error.code], [409, "FOLLOWUP_OPEN"]);
  assert.equal(w.count("SELECT count(*) FROM followups"), 1);
});

test("RACE-05 조사 중 자료가 바뀌면 stale이고 같은 사본으로 재시도할 수 없다", async (t) => {
  const w = await createWorld(t);
  w.fake.script = (input) => {
    if (input.snapshot.invoice.id === "I-103") w.operator((db) => addPayment(db, { ...PAY_103, amountWon: 100_000 }));
    if (input.snapshot.invoice.id === "I-104") return { ok: false, code: "TIMEOUT" };
    return succeed(input);
  };
  const run = await w.run("followup");
  assert.equal(run.status, "partial");
  assert.deepEqual(run.cases.map((row) => row.status), ["ready", "ready", "stale", "failed"]);
  assert.deepEqual([run.cases[2].errorCode, run.cases[2].cause, run.progress.failed, run.totals.balanceWon], ["STALE_SOURCE", null, 2, 4_600_000]);
  const retry = (caseId: string) => w.a.post(`/runs/${run.runId}/retry`, { caseIds: [caseId] });
  assert.equal((await retry(run.cases[2].caseId)).body.error.code, "STALE_SOURCE");
  w.operator((db) => addPayment(db, { invoiceId: "I-104", amountWon: 1, paidOn: "2026-12-24" }));
  assert.equal((await retry(run.cases[3].caseId)).body.error.code, "STALE_SOURCE");
});

test("RACE-04 다른 프로세스가 쓰기를 오래 잡으면 503 BUSY이고 같은 키로 다시 저장된다", async (t) => {
  const w = await createWorld(t);
  const detail = await w.open(await w.run("followup"), "I-101");
  w.app.db.exec("PRAGMA busy_timeout = 20");
  const other = new DatabaseSync(w.dbPath);
  const key = randomUUID();
  try {
    other.exec("BEGIN IMMEDIATE");
    const busy = await w.decide(detail, {}, w.a, key);
    assert.deepEqual([busy.status, busy.body.error.code, busy.body.error.retryable], [503, "BUSY", true]);
    other.exec("ROLLBACK");
  } finally {
    other.close();
  }
  assert.equal((await w.decide(detail, {}, w.a, key)).status, 201);
});

test("RACE-08 준비 검사를 기다리는 사이 권한을 잃으면 접수하지 않는다", async (t) => {
  const w = await createWorld(t);
  w.fake.readiness = async () => {
    w.role("A", "viewer");
    return { ready: true, code: null };
  };
  assert.equal((await w.a.post("/runs", { asOf: "2026-12-24", stage: "followup" })).status, 403);
  assert.deepEqual([w.count("SELECT count(*) FROM runs"), w.count("SELECT count(*) FROM commands")], [0, 0]);
});
