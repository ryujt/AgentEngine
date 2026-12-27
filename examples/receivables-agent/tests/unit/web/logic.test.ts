import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dotDate, kstDateTime, kstFriendly, percent, period, won } from "../../../web/src/lib/format.ts";
import { addDays, isoToKstLocal, kstLocalToIso } from "../../../web/src/lib/kst.ts";
import { validateAsOf, validateDecision } from "../../../web/src/lib/validation.ts";
import { casePath, listPath, parseRoute } from "../../../web/src/router.ts";

describe("표시 형식", () => {
  it("원화와 음수", () => {
    assert.equal(won(4600000), "4,600,000");
    assert.equal(won(-100000), "−100,000");
    assert.equal(won(0), "0");
    assert.equal(percent(4600000, 10000000), 46);
    assert.equal(percent(1, 0), 0);
  });
  it("날짜와 한국 시각", () => {
    assert.equal(dotDate("2026-12-05"), "2026. 12. 5");
    assert.equal(period("2026-12-24"), "2026년 12월 1일 – 24일 납기 기준 · 원화");
    assert.equal(kstDateTime("2026-12-30T00:00:00Z"), "2026. 12. 30 09:00 KST");
    assert.equal(kstFriendly("2026-12-30T00:00:00Z"), "12월 30일 오전 9시");
    assert.equal(kstFriendly("2026-12-30T06:30:00Z"), "12월 30일 오후 3시 30분");
  });
});

describe("KST 변환", () => {
  it("한국 시각을 UTC로 바꾼다", () => {
    assert.equal(kstLocalToIso("2026-12-30T09:00"), "2026-12-30T00:00:00Z");
    assert.equal(kstLocalToIso("2027-01-01T00:30"), "2026-12-31T15:30:00Z");
    assert.equal(isoToKstLocal("2026-12-31T15:30:00Z"), "2027-01-01T00:30");
    assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  });
  it("없는 날짜와 빈 값은 거절한다", () => {
    assert.equal(kstLocalToIso("2026-02-30T09:00"), null);
    assert.equal(kstLocalToIso(""), null);
    assert.equal(isoToKstLocal("x"), "");
  });
});

describe("입력 검사", () => {
  const context = { promisedDate: "2026-12-29", nowMs: Date.parse("2026-12-24T01:00:00Z") };
  const bad = (result: ReturnType<typeof validateDecision>) => (result.ok ? null : result.field);

  it("앞뒤 공백을 빼고 길이를 본다", () => {
    assert.deepEqual(validateDecision("review", { note: "  확인  " }, context), { ok: true, payload: { note: "확인" } });
    assert.equal(bad(validateDecision("review", { note: "   " }, context)), "note");
    assert.ok(validateDecision("review", { note: ` ${"가".repeat(500)} ` }, context).ok);
    assert.equal(bad(validateDecision("review", { note: "가".repeat(501) }, context)), "note");
    assert.equal(bad(validateDecision("reject", { reason: "가".repeat(501) }, context)), "reason");
    assert.equal(bad(validateDecision("draft", { subject: "가".repeat(101), body: "b" }, context)), "subject");
    assert.equal(bad(validateDecision("draft", { subject: "s", body: "\n " }, context)), "body");
    assert.equal(bad(validateDecision("draft", { subject: "s", body: "가".repeat(2001) }, context)), "body");
    assert.ok(validateDecision("draft", { subject: "가".repeat(100), body: "가".repeat(2000) }, context).ok);
  });
  it("일정은 약속일 다음 날부터, 미래만", () => {
    assert.equal(bad(validateDecision("schedule", { dueAt: "2026-12-29T23:59" }, context)), "dueAt");
    assert.deepEqual(validateDecision("schedule", { dueAt: "2026-12-30T00:00" }, context), { ok: true, payload: { dueAt: "2026-12-29T15:00:00Z" } });
    assert.equal(bad(validateDecision("schedule", { dueAt: "2026-12-24T09:00" }, { ...context, promisedDate: null })), "dueAt");
    assert.equal(bad(validateDecision("schedule", { dueAt: "" }, context)), "dueAt");
  });
  it("기준일은 오늘까지", () => {
    assert.equal(validateAsOf("2026-12-24", "2026-12-24"), null);
    assert.ok(validateAsOf("2026-12-25", "2026-12-24"));
    assert.ok(validateAsOf("", "2026-12-24"));
    assert.ok(validateAsOf("2026-02-30", "2026-12-24"));
  });
});

describe("경로", () => {
  it("두 화면을 구분한다", () => {
    assert.deepEqual(parseRoute("/", ""), { page: "list", runId: null, fresh: false });
    assert.deepEqual(parseRoute("/investigations", "?runId=run-24"), { page: "list", runId: "run-24", fresh: false });
    assert.deepEqual(parseRoute("/investigations", "?new=1"), { page: "list", runId: null, fresh: true });
    assert.deepEqual(parseRoute(casePath("r 1", "c/2"), ""), { page: "case", runId: "r 1", caseId: "c/2" });
    assert.deepEqual(parseRoute("/investigations/%/cases/a", ""), { page: "none" });
    assert.deepEqual(parseRoute("/nothing", ""), { page: "none" });
    assert.equal(listPath("a&b"), "/investigations?runId=a%26b");
  });
});
