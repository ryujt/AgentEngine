import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createWorld, gate, REJECT, succeed, until } from "./helpers.ts";

test("DEC-01 확인 기록 두 건을 저장해도 조정과 잔액은 그대로다", async (t) => {
  const w = await createWorld(t);
  const run = await w.run("followup");
  const first = await w.decide(await w.open(run, "I-101"));
  assert.equal(first.status, 201);
  assert.deepEqual(Object.keys(first.body).sort(), ["decisionId", "version"]);
  assert.equal(first.body.version, 2);
  assert.equal((await w.decide(await w.open(run, "I-102"), { payload: { note: "  분기 실적 확인  " } })).status, 201);
  const saved = await w.open(run, "I-102", w.v);
  assert.deepEqual([saved.decision!.payload, saved.decision!.decidedBy, saved.decision!.from, saved.version], [{ note: "분기 실적 확인" }, "A 담당자", null, 2]);
  assert.deepEqual([saved.canDecide, saved.defaults, saved.followup], [false, null, null]);
  const after = (await w.a.get(`/runs/${run.runId}`)).body;
  assert.equal(after.totals.balanceWon, 4_600_000);
  assert.deepEqual(after.cases[0].decision, { outcome: "approve", action: "review" });
  assert.equal(w.count("SELECT count(*) FROM adjustments"), 0);
});

test("DEC-02 빈 본문은 막고 고친 초안만 저장한다", async (t) => {
  const w = await createWorld(t);
  const run = await w.run("followup");
  const detail = await w.open(run, "I-103");
  const subject = "12월 정산 내역 확인 요청";
  for (const payload of [
    { subject, body: " \n " }, { subject: "", body: "본문" }, { subject: "가".repeat(101), body: "본문" }, { subject, body: "가".repeat(2001) }, { subject }, { subject, body: 3 },
  ]) assert.equal((await w.decide(detail, { payload })).status, 422);
  assert.equal(w.count("SELECT count(*) FROM decisions"), 0);
  assert.equal((await w.decide(detail, { payload: { subject, body: "새해 인사드립니다. 내역을 확인해 주세요." } })).status, 201);
  assert.deepEqual((await w.open(run, "I-103")).decision!.payload, { subject, body: "새해 인사드립니다. 내역을 확인해 주세요." });
});

test("DEC-03 약속일 안의 시각은 거절하고 다음 날 09시는 저장한다", async (t) => {
  const w = await createWorld(t);
  const run = await w.run("followup");
  const detail = await w.open(run, "I-104");
  for (const dueAt of ["2026-12-29T00:00:00Z", "2026-12-29T14:59:59Z", "2026-12-30", "2026-02-30T00:00:00Z", "2026-12-30T00:00:00", 1, null]) {
    assert.equal((await w.decide(detail, { payload: { dueAt } })).status, 422, String(dueAt));
  }
  const saved = await w.decide(detail, { payload: { dueAt: "2026-12-30T09:00:00+09:00" } });
  assert.equal(saved.status, 201);
  const { openFollowups } = (await w.a.get("/runs/latest")).body;
  assert.deepEqual(openFollowups, [{
    id: saved.body.followupId, invoiceId: "I-104", customer: "우리산업", dueAt: "2026-12-30T00:00:00Z", due: false,
    version: 1, runId: run.runId, caseId: detail.caseId,
  }]);
});

test("DEC-03 약속일이 지난 뒤에는 현재보다 늦은 시각만 받는다", async (t) => {
  const w = await createWorld(t);
  const detail = await w.open(await w.run("followup"), "I-104");
  w.now("2027-01-05T00:00:00Z");
  assert.equal((await w.decide(detail)).status, 422);
  assert.equal((await w.decide(detail, { payload: { dueAt: "2027-01-06T00:00:00Z" } })).status, 201);
});

test("DEC-04 공백 사유는 거절하고 반려하면 다시 승인할 수 없다", async (t) => {
  const w = await createWorld(t);
  const run = await w.run("followup");
  const detail = await w.open(run, "I-104");
  assert.equal((await w.decide(detail, { outcome: "reject", payload: { reason: "  " } })).status, 422);
  assert.equal((await w.decide(detail, { outcome: "reject", payload: { reason: "이유", dueAt: "2026-12-30T00:00:00Z" } })).status, 422);
  assert.equal(w.count("SELECT count(*) FROM decisions"), 0);
  assert.equal((await w.decide(detail, REJECT)).status, 201);
  const saved = await w.open(run, "I-104");
  assert.deepEqual([saved.decision!.outcome, saved.decision!.payload, saved.canDecide, saved.followup], ["reject", { reason: "계약 확인 필요" }, false, null]);
  assert.equal((await w.decide(detail)).body.error.code, "ALREADY_DECIDED");
  assert.equal(w.count("SELECT count(*) FROM followups"), 0);
  // 반려 뒤에는 새 조사에서 다시 검토한다.
  const again = await w.open(await w.run("followup"), "I-104");
  assert.deepEqual([again.canDecide, again.decision], [true, null]);
  assert.equal((await w.decide(again)).status, 201);
});

test("DEC-05 조회자는 403, 진행 중인 건과 조치 없는 제안은 409다", async (t) => {
  const w = await createWorld(t);
  const hold = gate();
  w.fake.script = async (input) => {
    if (input.snapshot.invoice.id === "I-104") await hold.promise;
    return succeed(input);
  };
  const { body: { runId } } = await w.a.post("/runs", { asOf: "2026-12-24", stage: "evidence" });
  await until(() => w.fake.calls.length === 4);
  const running = (await w.a.get(`/runs/${runId}`)).body;
  const ready = await w.open(running, "I-101");
  assert.deepEqual([ready.status, ready.canDecide], ["ready", false]);
  const note = { action: "review", payload: { note: "확인" } };
  assert.deepEqual([(await w.decide(ready, note)).status, (await w.decide(await w.open(running, "I-104"), note)).status], [409, 409]);
  hold.open();
  const run = await w.finished(runId);
  const none = await w.open(run, "I-103");
  assert.equal(none.action, "none");
  assert.equal((await w.decide(none, note)).body.error.code, "NOT_REVIEWABLE");
  const seen = await w.open(run, "I-101", w.v);
  assert.equal(seen.canDecide, false);
  assert.equal((await w.decide(seen, note, w.v)).status, 403);
  for (const table of ["decisions", "followups", "commands WHERE http_status=201"]) assert.equal(w.count(`SELECT count(*) FROM ${table}`), 0);
});

test("DEC-06 조치 변조와 숨은 필드는 422다", async (t) => {
  const w = await createWorld(t);
  const run = await w.run("followup");
  const detail = await w.open(run, "I-103");
  const draft = { subject: "제목", body: "본문" };
  for (const body of [
    { action: "schedule", payload: { dueAt: "2026-12-30T00:00:00Z" } }, { payload: { ...draft, to: "a@example.com" } },
    { payload: draft, to: "a@example.com" }, { payload: draft, outcome: "send" }, { payload: [] }, { payload: draft, version: "1" },
  ]) assert.equal((await w.decide(detail, body)).status, 422, JSON.stringify(body));
  const after = await w.open(run, "I-103");
  assert.deepEqual([after.decision, after.followup, after.version], [null, null, 1]);
  assert.equal((await w.decide(detail, { version: 9 })).body.error.code, "VERSION_CONFLICT");
});

test("DEC-07 일정 삽입이 실패하면 모두 롤백하고 같은 키로 복구한다", async (t) => {
  const logs: string[] = [];
  const w = await createWorld(t, { logs });
  const run = await w.run("followup");
  const detail = await w.open(run, "I-104");
  w.operator((db) => db.exec("CREATE TRIGGER fault BEFORE INSERT ON followups BEGIN SELECT RAISE(ABORT, '비밀 SQL'); END"));
  const key = randomUUID();
  const failed = await w.decide(detail, {}, w.a, key);
  assert.equal(failed.status, 500);
  assert.deepEqual(Object.keys(failed.body.error).sort(), ["code", "message", "retryable"]);
  assert.ok(!/SQL|TRIGGER|followups/.test(JSON.stringify(failed.body)));
  assert.ok(logs.some((line) => line.includes("request.failed")) && !logs.some((line) => line.includes("비밀 SQL")));
  const counts = () => ["decisions", "followups", "audit_events WHERE entity_type='decision'"].map((table) => w.count(`SELECT count(*) FROM ${table}`));
  assert.deepEqual(counts(), [0, 0, 0]);
  assert.equal((await w.a.get(`/commands/${key}`)).status, 404);
  assert.equal((await w.open(run, "I-104")).version, 1);
  w.operator((db) => db.exec("DROP TRIGGER fault"));
  const saved = await w.decide(detail, {}, w.a, key);
  assert.equal(saved.status, 201);
  assert.deepEqual(counts(), [1, 1, 1]);
  assert.equal(w.count("SELECT count(*) FROM followups WHERE decision_id=?", saved.body.decisionId), 1);
  assert.equal(w.count("SELECT count(*) FROM audit_events WHERE entity_id=?", saved.body.decisionId), 1);
});
