// 독립 검토에서 찾은 문제의 회귀 시험.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../../../server/src/app.ts";
import { fileUsers } from "../../../server/src/http/users.ts";
import { runFixtureCommand } from "../../../server/src/ledger/cli.ts";
import { addEmail, addPayment } from "../../../server/src/ledger/postings.ts";
import { createWorld, FakeInvestigator, REJECT, succeed, until } from "./helpers.ts";

test("C1 기준일에 가려진 메일이 있으면 승인하지 않고 최신 조사의 일정을 막지 않는다", { timeout: 10_000 }, async (t) => {
  const w = await createWorld(t);
  const run = await w.run("followup", "2026-12-22");
  const old = await w.open(run, "I-104");
  assert.deepEqual([old.cause, old.sourceChanged, old.canDecide, old.defaults], ["unknown", true, false, null]);
  const reply = await w.decide(old, { payload: { subject: "문의", body: "본문" } });
  assert.deepEqual([reply.status, reply.body.error?.code], [409, "STALE_SOURCE"]);
  // 기준일이 과거여도 그 뒤에 도착한 자료가 없으면 검토할 수 있다.
  assert.equal((await w.open(run, "I-101")).canDecide, true);
  const latest = await w.open(await w.run("followup"), "I-104");
  assert.deepEqual([latest.action, latest.canDecide], ["schedule", true]);
  assert.equal((await w.decide(latest)).status, 201);
});

test("C1 승인한 뒤 미리 적재한 메일의 수신일이 되면 새 조사에서 다시 결정할 수 있다", { timeout: 10_000 }, async (t) => {
  const w = await createWorld(t);
  w.operator((db) => addEmail(db, {
    invoiceId: "I-103", id: "M-9", knownOn: "2026-12-26", excerpt: "12월 29일에 30만 원 입금합니다.", promisedDate: "2026-12-29", promisedWon: 300_000,
  }));
  const first = await w.run("followup");
  assert.equal((await w.decide(await w.open(first, "I-103"))).status, 201);
  // 새로 보이는 자료가 없으면 기존 결정으로 잇는다.
  assert.equal((await w.open(await w.run("followup"), "I-103")).canDecide, false);
  w.now("2026-12-26T01:00:00Z");
  assert.equal((await w.open(first, "I-103")).sourceChanged, true);
  const next = await w.open(await w.run("followup", "2026-12-26"), "I-103");
  assert.deepEqual([next.action, next.decision, next.canDecide], ["schedule", null, true]);
  assert.equal((await w.decide(next)).status, 201);
  assert.equal((await w.open(first, "I-103")).decision!.action, "draft");
});

test("C2 같은 데이터 폴더의 두 번째 서버는 뜨지 않고 진행 중인 조사를 건드리지 않는다", { timeout: 10_000 }, async (t) => {
  const w = await createWorld(t);
  let release = () => {};
  const hold = new Promise<void>((resolve) => { release = resolve; });
  w.fake.script = async (input) => { await hold; return succeed(input); };
  const { body: { runId } } = await w.a.post("/runs", { asOf: "2026-12-24", stage: "followup" });
  await until(() => w.fake.calls.length === 1);
  const second = () => createApp({
    dbPath: w.dbPath, users: fileUsers(w.usersPath), clock: { now: () => new Date() }, investigator: new FakeInvestigator(), log: () => {},
  });
  // 두 번 시도해도 첫 서버의 잠금은 풀리지 않는다.
  for (let i = 0; i < 2; i += 1) assert.throws(() => { const app = second(); t.after(() => app.stop()); }, { code: "SERVER_RUNNING" });
  const env = { AR_DATA_DIR: w.dir };
  assert.throws(() => runFixtureCommand(["reset"], env), { code: "SERVER_RUNNING" });
  // 입금 적재는 서버가 떠 있어도 된다.
  assert.match(runFixtureCommand(["add-payment", "--invoice", "I-104", "--amount", "1000", "--date", "2026-12-30"], env), /자료 버전 2/);
  release();
  const run = await w.finished(runId);
  assert.deepEqual(run.cases.map((row) => row.status), ["ready", "ready", "ready", "stale"]);
  await w.app.stop();
  await second().stop();
});

test("C5 시계가 되돌아가도 최근 실행과 대기 순서는 접수 순서를 따른다", { timeout: 10_000 }, async (t) => {
  const w = await createWorld(t, { at: "2026-12-24T02:00:00Z" });
  await w.run("balances");
  await w.restart(() => w.now("2026-12-24T01:00:00Z"));
  const newer = await w.run("balances");
  assert.equal((await w.a.get("/runs/latest")).body.run.runId, newer.runId);

  w.fake.script = async (input) => {
    if (w.fake.calls.length === 1) await new Promise<void>((resolve) => input.signal.addEventListener("abort", () => resolve()));
    return succeed(input);
  };
  const post = async (iso: string, asOf: string) => {
    w.now(iso);
    return (await w.a.post("/runs", { asOf, stage: "evidence" })).body.runId as string;
  };
  const blocker = await post("2026-12-24T01:00:00Z", "2026-12-24");
  await until(() => w.fake.calls.length === 1);
  const first = await post("2026-12-24T03:00:00Z", "2026-12-15");
  const second = await post("2026-12-24T02:00:00Z", "2026-12-18");
  await w.a.post(`/runs/${blocker}/cancel`);
  await Promise.all([w.finished(first), w.finished(second)]);
  assert.deepEqual(w.fake.calls.slice(1).map((call) => call.snapshot.asOf), ["2026-12-15", "2026-12-18", "2026-12-18"]);
});

test("C9 상세 응답은 연락처를 가리고 저장한 사본은 그대로 둔다", { timeout: 10_000 }, async (t) => {
  const w = await createWorld(t);
  w.operator((db) => addEmail(db, { invoiceId: "I-103", id: "M-9", knownOn: "2026-12-24", excerpt: "문의 kim@corp.example 010-1234-5678" }));
  const run = await w.run("followup");
  for (const client of [w.a, w.v]) {
    const detail = await w.open(run, "I-103", client);
    assert.equal(detail.snapshot.evidence[0].excerpt, "문의 [메일 주소] [전화번호]");
    assert.ok(!/kim@|1234/.test(JSON.stringify(detail)));
  }
  assert.equal(w.count("SELECT count(*) FROM cases WHERE snapshot_json LIKE '%kim@corp.example%'"), 1);
});

test("C10·C12 약속일과 앞선 미결 일정을 알려 주고 반려는 받는다", { timeout: 10_000 }, async (t) => {
  const w = await createWorld(t);
  const run = await w.run("followup");
  const first = await w.open(run, "I-104");
  assert.deepEqual([first.promisedDate, first.blockingFollowup], ["2026-12-29", null]);
  assert.equal((await w.open(run, "I-103")).promisedDate, null);
  const saved = await w.decide(first);
  assert.equal((await w.open(run, "I-104")).blockingFollowup, null);
  w.operator((db) => addEmail(db, { invoiceId: "I-104", id: "M-45", knownOn: "2026-12-24", excerpt: "약속대로 하겠습니다." }));
  const next = await w.run("followup");
  const blocked = await w.open(next, "I-104");
  const expected = { id: saved.body.followupId, runId: run.runId, caseId: first.caseId, dueAt: "2026-12-30T00:00:00Z" };
  for (const [key, value] of Object.entries(expected)) assert.equal((blocked.blockingFollowup as unknown as Record<string, unknown>)[key], value, key);
  assert.equal((await w.open(next, "I-103")).blockingFollowup, null);
  assert.equal((await w.decide(blocked)).body.error.code, "FOLLOWUP_OPEN");
  assert.equal((await w.decide(blocked, REJECT)).status, 201);
});

test("C16 조사기가 끝나지 않으면 제한 시간 뒤 중단 신호를 보내고 TIMEOUT으로 닫는다", { timeout: 10_000 }, async (t) => {
  const w = await createWorld(t, { attemptTimeoutMs: 40 });
  w.fake.script = (input) => (input.snapshot.invoice.id === "I-101" ? new Promise(() => {}) : succeed(input));
  const run = await w.run("evidence");
  assert.deepEqual(run.cases.map((row) => row.errorCode), ["TIMEOUT", null, null, null]);
  assert.equal(w.fake.callsFor("I-101")[0].signal.aborted, true);
});
