import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CaseResponse, CaseRow } from "../../../server/src/contracts.ts";
import { caption, caseScene, causeLabel, evidenceRows, filterCases, nextStep, promisedDate, todo } from "../../../web/src/lib/presentation.ts";

const row: CaseRow = {
  caseId: "c1", invoiceId: "I-103", customer: "행복식품", dueOn: "2026-12-20", overdue: true,
  invoicedWon: 3000000, paidWon: 2700000, postedWon: 0, balanceWon: 300000,
  status: "ready", cause: "unknown", action: "draft", finding: "f", missing: "m", evidenceIds: ["I-103"],
  errorCode: null, sourceChanged: false, version: 1, decision: null,
};
const detail: CaseResponse = {
  ...row, runId: "r1", runStatus: "completed", asOf: "2026-12-24", stage: "followup",
  snapshot: {
    asOf: "2026-12-24", stage: "followup", customer: { id: "C", name: "행복식품" },
    invoice: { id: "I-103", issuedOn: "2026-12-03", dueOn: "2026-12-20", amountWon: 3000000, revision: 1 },
    payments: [{ id: "P-33", paidOn: "2026-12-19", amountWon: 2700000 }], adjustments: [], evidence: [],
    invoicedWon: 3000000, paidWon: 2700000, postedWon: 0, balanceWon: 300000,
  },
  reads: [], defaults: null, canDecide: true, decision: null, followup: null, promisedDate: null, blockingFollowup: null,
};
const states = (data: CaseResponse) => evidenceRows(data).map((r) => `${r.tool}:${r.state}`);

describe("목록 표시", () => {
  it("조회 실패, 조사 전, 단서 없음, 원인 미확인, 상충을 구분한다", () => {
    assert.equal(causeLabel({ ...row, status: "failed", cause: null }, "followup").text, "조회 실패");
    assert.equal(causeLabel({ ...row, status: "balance", cause: null }, "balances").text, "조사 전");
    assert.equal(causeLabel({ ...row, action: "none" }, "evidence").text, "단서 없음");
    assert.equal(causeLabel(row, "followup").text, "원인 미확인");
    assert.equal(causeLabel({ ...row, cause: "conflict" }, "followup").text, "증빙 충돌");
  });
  it("다음 행동과 검색", () => {
    assert.equal(nextStep(row, "completed", false), "확인 요청 초안");
    assert.equal(nextStep(row, "running", false), "검토 대기");
    assert.equal(nextStep({ ...row, status: "failed" }, "partial", false), "재시도 필요");
    assert.equal(nextStep(row, "completed", true), "일정 등록");
    assert.equal(nextStep({ ...row, decision: { outcome: "reject", action: "draft" } }, "completed", false), "반려");
    assert.equal(filterCases([row], " i-103 ").length, 1);
    assert.equal(filterCases([row], "가상무역").length, 0);
  });
});

describe("상세 장면", () => {
  it("결정과 일정 상태로 정한다", () => {
    assert.equal(caseScene(detail), "review-wait");
    assert.equal(caseScene({ ...detail, sourceChanged: true }), "stale");
    assert.equal(caseScene(detail, true), "stale");
    const followup = { id: "f", dueAt: "2026-12-30T00:00:00Z", status: "open" as const, due: false, version: 1, checks: [] };
    assert.equal(caseScene({ ...detail, followup }), "scheduled");
    assert.equal(caseScene({ ...detail, followup: { ...followup, due: true } }), "due");
    const checks = [{ id: "k", checkedAt: followup.dueAt, balanceWon: 1, status: "open" as const }];
    assert.equal(caseScene({ ...detail, followup: { ...followup, checks } }), "outstanding");
    assert.equal(caseScene({ ...detail, followup: { ...followup, status: "settled", checks } }), "paid");
    assert.equal(caseScene({ ...detail, followup: { ...followup, status: "exception", checks } }), "overpaid");
  });
  it("조회 실패와 자료 0건, 조사 전을 구분한다", () => {
    const reads = [
      { seq: 1, tool: "get_returns" as const, status: "empty" as const, ids: [] },
      { seq: 2, tool: "search_emails" as const, status: "error" as const, ids: [] },
    ];
    assert.deepEqual(states({ ...detail, status: "failed", reads }), [
      "get_invoices:done", "get_payments:done", "get_returns:empty", "get_contract:failed", "search_emails:failed",
    ]);
    assert.deepEqual(states({ ...detail, status: "balance", stage: "balances" }), [
      "get_invoices:done", "get_payments:done", "get_returns:waiting", "get_contract:waiting",
    ]);
    assert.equal(evidenceRows({ ...detail, stage: "evidence" }).some((r) => r.tool === "search_emails"), false);
  });
  it("약속일은 응답의 promisedDate 만 쓴다", () => {
    const email = { id: "M-44", kind: "email" as const, knownOn: "2026-12-23", excerpt: "e", facts: { promisedDate: "2026-12-29" } };
    const data = { ...detail, cause: "promise" as const, evidenceIds: ["M-44"], snapshot: { ...detail.snapshot, evidence: [email] } };
    assert.equal(promisedDate({ ...data, promisedDate: "2026-12-31" }), "2026-12-31");
    assert.equal(promisedDate(data), null);
    assert.equal(promisedDate({ ...data, defaults: { dueAt: "2026-12-30T00:00:00Z" } }), null);
  });
  it("서버가 낮춘 행동은 사실에 맞게 쓴다", () => {
    const today = "2026-12-24";
    const review = { ...detail, action: "review" as const };
    assert.equal(caption(review, today), "관련 자료를 먼저 확인해야 해요");
    assert.doesNotMatch(todo(review, today), /일부|설명할 증빙이 없/);
    const promise = { ...review, cause: "promise" as const };
    assert.equal(caption({ ...promise, promisedDate: "2026-12-20" }, today), "약속일이 지났어요");
    assert.match(todo({ ...promise, promisedDate: "2026-12-20" }, today), /12월 20일/);
    assert.equal(caption(promise, today), "약속 날짜를 확인해야 해요");
    assert.match(todo(promise, today), /날짜/);
    assert.equal(caption({ ...promise, action: "schedule", promisedDate: "2026-12-29" }, today), "12월 29일에 입금할 예정이에요");
  });
});
