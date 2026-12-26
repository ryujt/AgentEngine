import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { addPayment } from "../../../server/src/ledger/postings.ts";
import { createWorld, type Client, type Reply, type World } from "./helpers.ts";

const DUE = "2026-12-30T00:00:00Z";
interface Scheduled extends World { id: string; runId: string; check(version: number, client?: Client): Promise<Reply>; view(): Promise<any> }

/** I-104의 재확인 일정을 승인한 상태에서 시작한다. */
async function scheduled(t: TestContext): Promise<Scheduled> {
  const w = await createWorld(t);
  const run = await w.run("followup");
  const saved = await w.decide(await w.open(run, "I-104"));
  assert.equal(saved.status, 201);
  const id: string = saved.body.followupId;
  return Object.assign(w, {
    id, runId: run.runId,
    check: (version: number, client: Client = w.a) => client.post(`/followups/${id}/checks`, { version }),
    view: async () => (await w.open(run, "I-104")).followup,
  });
}
const pay = (w: World, amountWon: number, paidOn: string) => w.operator((db) => addPayment(db, { invoiceId: "I-104", amountWon, paidOn }));

test("CHK-01 08:59에는 409, 09:00에는 확인할 수 있다", async (t) => {
  const w = await scheduled(t);
  w.now("2026-12-29T23:59:00Z");
  assert.equal((await w.view()).due, false);
  assert.equal((await w.check(1)).body.error.code, "NOT_DUE");
  w.now(DUE);
  const view = await w.view();
  assert.deepEqual([view.due, view.status, view.checks], [true, "open", []]);
  assert.equal((await w.a.get("/runs/latest")).body.openFollowups[0].due, true);
  assert.equal((await w.check(1)).status, 201);
});

test("CHK-02 미입금과 일부 입금은 미결로 이어진다", async (t) => {
  const w = await scheduled(t);
  w.now(DUE);
  const first = await w.check(1);
  assert.deepEqual([first.body.balanceWon, first.body.status, first.body.version], [4_000_000, "open", 2]);
  pay(w, 3_000_000, "2026-12-30");
  const second = await w.check(2);
  assert.deepEqual([second.body.balanceWon, second.body.status, second.body.version], [1_000_000, "open", 3]);
  assert.deepEqual((await w.view()).checks.map((check: { balanceWon: number }) => check.balanceWon), [4_000_000, 1_000_000]);
});

test("CHK-03 다음 달에 확인해도 0원으로 끝나고 조사 당시 잔액은 남는다", async (t) => {
  const w = await scheduled(t);
  pay(w, 4_000_000, "2026-12-29");
  w.now("2027-01-01T01:00:00Z");
  const done = await w.check(1);
  assert.deepEqual([done.body.balanceWon, done.body.status], [0, "settled"]);
  const run = (await w.a.get(`/runs/${w.runId}`)).body;
  assert.deepEqual([run.cases[3].balanceWon, run.totals.balanceWon, run.openFollowups], [4_000_000, 4_600_000, []]);
});

test("CHK-04 초과 입금은 별도 대조로 끝나고 다른 청구서는 그대로다", async (t) => {
  const w = await scheduled(t);
  pay(w, 4_100_000, "2026-12-29");
  w.now(DUE);
  const done = await w.check(1);
  assert.deepEqual([done.body.balanceWon, done.body.status], [-100_000, "exception"]);
  assert.equal((await w.run("balances", "2026-12-30")).totals.balanceWon, 600_000);
});

test("CHK-05 원장 조회가 실패하면 이력을 남기지 않고 복구 뒤 한 건만 남긴다", async (t) => {
  const w = await scheduled(t);
  pay(w, 4_000_000, "2026-12-30");
  w.now(DUE);
  w.operator((db) => db.exec("ALTER TABLE payments RENAME TO payments_lost"));
  const failed = await w.check(1);
  assert.deepEqual([failed.status, failed.body.error.code, failed.body.error.retryable], [503, "SOURCE_UNAVAILABLE", true]);
  assert.equal(w.count("SELECT count(*) FROM checks"), 0);
  w.operator((db) => db.exec("ALTER TABLE payments_lost RENAME TO payments"));
  assert.deepEqual([(await w.view()).status, (await w.view()).version], ["open", 1]);
  assert.equal((await w.check(1)).body.status, "settled");
  assert.deepEqual((await w.view()).checks.map((check: { checkedAt: string }) => check.checkedAt), ["2026-12-30T00:00:00.000Z"]);
});

test("CHK-06 조회자 403, 종료된 일정 409, 없는 일정 404를 구분한다", async (t) => {
  const w = await scheduled(t);
  w.now(DUE);
  assert.equal((await w.check(1, w.v)).status, 403);
  assert.equal((await w.a.post("/followups/none/checks", { version: 1 })).status, 404);
  assert.equal((await w.check(0)).status, 422);
  pay(w, 4_000_000, "2026-12-30");
  assert.equal((await w.check(1)).status, 201);
  assert.equal((await w.check(2)).body.error.code, "FOLLOWUP_CLOSED");
  assert.equal((await w.view()).checks.length, 1);
});

test("CHK-07 새 조사가 0건이어도 이전 미결 일정이 보이고 정산하면 빠진다", async (t) => {
  const w = await scheduled(t);
  const empty = await w.run("balances", "2026-12-14");
  assert.deepEqual([empty.cases.length, empty.totals.balanceWon], [0, 0]);
  assert.deepEqual(empty.openFollowups.map((item) => [item.id, item.runId]), [[w.id, w.runId]]);
  const [item] = empty.openFollowups;
  assert.equal((await w.a.get(`/runs/${item.runId}/cases/${item.caseId}`)).body.invoiceId, "I-104");
  pay(w, 4_000_000, "2026-12-30");
  w.now(DUE);
  await w.check(1);
  assert.deepEqual((await w.a.get(`/runs/${empty.runId}`)).body.openFollowups, []);
});

test("RACE-10 두 담당자가 동시에 재확인하면 한 건만 기록된다", async (t) => {
  const w = await scheduled(t);
  w.now(DUE);
  const replies = await Promise.all([w.check(1, w.a), w.check(1, w.b)]);
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 409]);
  assert.equal(replies.find((reply) => reply.status === 409)!.body.error.code, "VERSION_CONFLICT");
  assert.deepEqual([(await w.view()).version, (await w.view()).checks.length], [2, 1]);
  assert.equal(w.count("SELECT count(*) FROM audit_events WHERE entity_type='followup'"), 1);
});
