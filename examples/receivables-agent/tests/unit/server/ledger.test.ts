import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { openDatabase } from "../../../server/src/db.ts";
import { clockFrom, isCalendarDate, kstDate, kstInstant, parseInstant } from "../../../server/src/ledger/dates.ts";
import { runFixtureCommand } from "../../../server/src/ledger/cli.ts";
import { createLedger } from "../../../server/src/ledger/ledger.ts";
import { addEmail, addPayment, FixtureError, postAdjustment } from "../../../server/src/ledger/postings.ts";
import { fileUsers } from "../../../server/src/http/users.ts";
import { tempDir } from "./helpers.ts";

const ROOT = join(import.meta.dirname, "../../..");
const run = promisify(execFile);

function open(t: TestContext) {
  const db = openDatabase(join(tempDir(t), "receivables.db"));
  t.after(() => db.close());
  return { db, ledger: createLedger(db) };
}
const rejects = (code: string, work: () => unknown) => assert.throws(work, (error) => error instanceof FixtureError && error.code === code);

test("설계서의 SQL을 그대로 쓰고 마이그레이션은 한 번만 적용한다", (t) => {
  const design = readFileSync(join(ROOT, "docs/design/20261224-151903/to-be/system-design-to-be.md"), "utf8");
  const [schema, fixture] = [...design.matchAll(/```sql\n([\s\S]*?)```/g)].map((match) => match[1]);
  assert.equal(readFileSync(join(ROOT, "db/migrations/001-init.sql"), "utf8"), schema);
  assert.equal(readFileSync(join(ROOT, "db/fixtures/base.sql"), "utf8"), fixture);
  const path = join(tempDir(t), "a.db");
  openDatabase(path).close();
  const db = openDatabase(path);
  t.after(() => db.close());
  assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, 2);
  assert.equal(db.prepare("SELECT count(*) AS n FROM invoices").get()!.n, 4);
  assert.deepEqual([db.prepare("PRAGMA journal_mode").get()!.journal_mode, db.prepare("PRAGMA foreign_keys").get()!.foreign_keys], ["wal", 1]);
  assert.equal(db.prepare("PRAGMA integrity_check").get()!.integrity_check, "ok");
});

test("EVD-09 입금 두 건과 조정 두 건을 중복 없이 합산하고 다음 날 입금은 뺀다", (t) => {
  const { db, ledger } = open(t);
  db.exec(`INSERT INTO invoices (id, customer_id, issued_on, due_on, amount_won) VALUES ('I-200','A','2026-12-01','2026-12-20',1000000);
    INSERT INTO evidence VALUES ('R-1','I-200','return','2026-12-10','반품','{"approvedWon":15000,"status":"approved"}'),
      ('R-2','I-200','return','2026-12-10','반품','{"approvedWon":25000,"status":"approved"}');`);
  addPayment(db, { invoiceId: "I-200", amountWon: 900_000, paidOn: "2026-11-30" });
  addPayment(db, { invoiceId: "I-200", amountWon: 10_000, paidOn: "2026-12-24" });
  addPayment(db, { invoiceId: "I-200", amountWon: 50_000, paidOn: "2026-12-25" });
  postAdjustment(db, { invoiceId: "I-200", evidenceId: "R-1", amountWon: 15_000, postedOn: "2026-12-20" });
  postAdjustment(db, { invoiceId: "I-200", evidenceId: "R-2", amountWon: 25_000, postedOn: "2026-12-24" });
  const row = ledger.snapshot("2026-12-24", "followup").find((item) => item.invoice.id === "I-200")!;
  assert.deepEqual([row.paidWon, row.postedWon, row.balanceWon, row.payments.length, row.adjustments.length], [910_000, 40_000, 50_000, 2, 2]);
  assert.equal(row.invoice.revision, 6);
  assert.equal(ledger.currentBalance("I-200", "2026-12-25"), 0);
});

test("이전 달 연체와 미도래분은 대상에서 빼고 초과 입금으로 상계하지 않는다", (t) => {
  const { db, ledger } = open(t);
  db.exec(`INSERT INTO invoices (id, customer_id, issued_on, due_on, amount_won) VALUES
    ('I-OLD','A','2026-11-01','2026-11-30',1000), ('I-NEXT','A','2026-12-01','2026-12-25',1000), ('I-OVER','D','2026-12-01','2026-12-10',1000)`);
  addPayment(db, { invoiceId: "I-OVER", amountWon: 5_000, paidOn: "2026-12-10" });
  assert.deepEqual(ledger.snapshot("2026-12-24", "balances").map((item) => item.invoice.id), ["I-101", "I-102", "I-103", "I-104"]);
  assert.equal(ledger.currentBalance("I-OVER", "2026-12-24"), -4_000);
});

test("적재는 중복과 초과 배정을 거절하고 실패하면 버전을 올리지 않는다", (t) => {
  const { db, ledger } = open(t);
  const payment = { invoiceId: "I-103", amountWon: 100_000, paidOn: "2026-12-24", bankRef: "B-90", receivedWon: 150_000 };
  assert.equal(addPayment(db, { ...payment, id: "P-90" }).revision, 2);
  rejects("DUPLICATE", () => addPayment(db, { ...payment, id: "P-91" }));
  rejects("DUPLICATE", () => addPayment(db, { ...payment, id: "P-90", bankRef: "B-91" }));
  rejects("OVER_ALLOCATED", () => addPayment(db, { invoiceId: "I-104", amountWon: 50_001, paidOn: "2026-12-24", bankRef: "B-90" }));
  rejects("RECEIPT_MISMATCH", () => addPayment(db, { ...payment, invoiceId: "I-104", receivedWon: 900_000 }));
  addPayment(db, { invoiceId: "I-104", amountWon: 50_000, paidOn: "2026-12-24", bankRef: "B-90" });
  // 기본 자료의 거래는 이미 전액 배정된 것으로 본다.
  rejects("OVER_ALLOCATED", () => addPayment(db, { invoiceId: "I-104", amountWon: 1, paidOn: "2026-12-24", bankRef: "B-11" }));
  rejects("NOT_FOUND", () => addPayment(db, { ...payment, invoiceId: "I-999" }));
  rejects("INVALID_AMOUNT", () => addPayment(db, { ...payment, amountWon: 0.5 }));
  rejects("INVALID_DATE", () => addPayment(db, { ...payment, paidOn: "2026-02-30" }));

  const posting = { invoiceId: "I-101", evidenceId: "R-11", amountWon: 100_000, postedOn: "2026-12-25" };
  rejects("EVIDENCE_MISMATCH", () => postAdjustment(db, { ...posting, invoiceId: "I-102" }));
  rejects("NOT_APPROVED", () => postAdjustment(db, { ...posting, amountWon: 100_001 }));
  rejects("INVALID_DATE", () => postAdjustment(db, { ...posting, postedOn: "2026-12-11" }));
  rejects("EVIDENCE_KIND", () => postAdjustment(db, { ...posting, invoiceId: "I-104", evidenceId: "M-44" }));

  const email = { invoiceId: "I-101", id: "M-15", knownOn: "2026-12-24", excerpt: "할인입니다." };
  rejects("DUPLICATE", () => addEmail(db, { ...email, id: "R-11" }));
  rejects("EVIDENCE_MISMATCH", () => addEmail(db, { ...email, id: "M-44", replace: true }));
  rejects("INVALID_DATE", () => addEmail(db, { ...email, promisedDate: "다음 주" }));
  rejects("INVALID_TEXT", () => addEmail(db, { ...email, excerpt: " " }));
  assert.deepEqual(["I-101", "I-102", "I-103", "I-104"].map(ledger.revision), [1, 1, 2, 2]);
});

test("한국 업무일과 시각을 바꾸고 잘못된 값을 거절한다", () => {
  assert.equal(kstDate(new Date("2026-12-23T15:00:00Z")), "2026-12-24");
  assert.equal(kstDate(new Date("2026-12-23T14:59:59Z")), "2026-12-23");
  assert.equal(kstInstant("2026-12-30", "09:00"), "2026-12-30T00:00:00Z");
  assert.deepEqual(["2028-02-29", "2026-02-29", "2026-1-1", 1].map(isCalendarDate), [true, false, false, false]);
  assert.deepEqual(["2026-12-24", "2026-02-30T00:00:00Z", "2026-12-24T24:00:00Z", "어제"].map(parseInstant), [null, null, null, null]);
  const clock = clockFrom(new Date("2026-12-24T00:00:00Z"));
  assert.ok(clock.now().getTime() - Date.parse("2026-12-24T00:00:00Z") < 1000);
});

test("시연 도구는 자료와 역할을 바꾸고 서버가 켜져 있으면 초기화를 거절한다", async (t) => {
  const dir = join(tempDir(t), "data");
  const env = { AR_DATA_DIR: dir };
  const cli = (...args: string[]) => runFixtureCommand(args, env);
  assert.match(cli("add-payment", "--invoice", "I-104", "--amount", "3000000", "--date", "2026-12-30"), /자료 버전 2/);
  assert.match(cli("post-adjustment", "--invoice", "I-101", "--evidence", "R-11", "--amount", "100000", "--date", "2026-12-25"), /자료 버전 2/);
  assert.match(cli("add-email", "--invoice", "I-101", "--id", "M-15", "--date", "2026-12-24", "--excerpt", "할인", "--claims", "discount"), /자료 버전 3/);
  cli("set-role", "--user", "A", "--role", "none");
  assert.equal(fileUsers(join(dir, "users.json")).list()[0].role, "none");
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  for (const args of [[], ["drop"], ["add-payment"], ["add-payment", "--invoice", "I-104", "--amount", "1,000", "--date", "2026-12-30"], ["set-role", "--user", "A", "--role", "root"]]) {
    assert.throws(() => cli(...args));
  }
  const server = openDatabase(join(dir, "receivables.db"));
  rejects("SERVER_RUNNING", () => cli("reset"));
  assert.equal(server.prepare("SELECT count(*) AS n FROM payments").get()!.n, 4);
  server.close();
  // 실제 명령으로도 실행한다.
  const { stdout } = await run(process.execPath, [join(ROOT, "scripts/fixture.mjs"), "reset"], { env: { ...process.env, ...env } });
  assert.match(stdout, /처음 자료/);
  await assert.rejects(run(process.execPath, [join(ROOT, "scripts/fixture.mjs"), "none"], { env: { ...process.env, ...env } }), /사용법/);
  const db = openDatabase(join(dir, "receivables.db"));
  t.after(() => db.close());
  assert.equal(db.prepare("SELECT count(*) AS n FROM payments").get()!.n, 3);
  assert.ok(existsSync(join(dir, "users.json")));
});
