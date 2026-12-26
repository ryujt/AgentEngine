// 대역 업무 API. 상태를 메모리에 두고 page.route 로 응답한다.
import { expect, test as base, type Page, type Route } from "@playwright/test";
import type {
  Action, Cause, CaseResponse, CaseRow, LatestRunResponse, OpenFollowup, RunResponse, SessionResponse, SnapshotEvidence, ToolName,
} from "../../server/src/contracts.ts";

export const RUN = "run-24";
export const casePath = (id: string) => `/investigations/${RUN}/cases/${id}`;

export type Key = "return" | "discount" | "unknown" | "promise" | "conflict";

const SPEC: Record<Key, {
  caseId: string; invoiceId: string; customer: string; due: number; price: number; paid: number; payment: string | null;
  cause: Cause; action: Action; finding: string; missing: string; refs: string[]; evidence: SnapshotEvidence[];
}> = {
  return: {
    caseId: "case-101", invoiceId: "I-101", customer: "대한상사", due: 15, price: 1000000, paid: 900000, payment: "P-11",
    cause: "return", action: "review", finding: "반품 100,000원이 승인됐습니다. 장부에 반영된 조정은 0원입니다.", missing: "장부 반영 시점",
    refs: ["I-101", "P-11", "R-11"],
    evidence: [{ id: "R-11", kind: "return", knownOn: "2026-12-12", excerpt: "반품 100,000원 승인", facts: { approvedWon: 100000, status: "approved" } }],
  },
  discount: {
    caseId: "case-102", invoiceId: "I-102", customer: "미래유통", due: 18, price: 2000000, paid: 1800000, payment: "P-22",
    cause: "discount", action: "review", finding: "계약의 10% 할인을 적용하면 차액과 일치합니다.", missing: "분기 구매 실적",
    refs: ["I-102", "C-22"],
    evidence: [{ id: "C-22", kind: "contract", knownOn: "2026-12-02", excerpt: "분기 1,000개 이상 구매 시 10% 할인", facts: { minUnits: 1000, actualUnits: null, rateBps: 1000, validThrough: "2026-12-31" } }],
  },
  unknown: {
    caseId: "case-103", invoiceId: "I-103", customer: "행복식품", due: 20, price: 3000000, paid: 2700000, payment: "P-33",
    cause: "unknown", action: "draft", finding: "차이 300,000원에 대한 설명을 찾지 못했습니다.", missing: "차액의 근거",
    refs: ["I-103", "P-33"], evidence: [],
  },
  promise: {
    caseId: "case-104", invoiceId: "I-104", customer: "우리산업", due: 22, price: 4000000, paid: 0, payment: null,
    cause: "promise", action: "schedule", finding: "12월 29일에 400만 원을 입금하겠다는 메일이 있습니다.", missing: "입금 배정 이력",
    refs: ["I-104", "M-44"],
    evidence: [{ id: "M-44", kind: "email", knownOn: "2026-12-23", excerpt: "12월 29일에 400만 원 입금하겠습니다.", facts: { promisedDate: "2026-12-29", promisedWon: 4000000 } }],
  },
  conflict: {
    caseId: "case-101", invoiceId: "I-101", customer: "대한상사", due: 15, price: 1000000, paid: 900000, payment: "P-11",
    cause: "conflict", action: "review", finding: "승인 내역은 반품, 메일은 할인이라고 설명합니다.", missing: "어느 설명이 맞는지",
    refs: ["I-101", "R-11", "M-15"],
    evidence: [
      { id: "R-11", kind: "return", knownOn: "2026-12-12", excerpt: "반품 100,000원 승인", facts: { approvedWon: 100000, status: "approved" } },
      { id: "M-15", kind: "email", knownOn: "2026-12-23", excerpt: "10만 원은 이번에 할인으로 정산했습니다.", facts: { claims: "discount" } },
    ],
  },
};

const TOOLS: ToolName[] = ["get_invoices", "get_payments", "get_returns", "get_contract", "search_emails"];

export function makeCase(key: Key, patch: Partial<CaseResponse> = {}): CaseResponse {
  const s = SPEC[key];
  const balance = s.price - s.paid;
  const defaults = s.action === "review" ? { note: "반품 승인 R-11의 장부 반영 여부를 확인합니다." }
    : s.action === "draft" ? { subject: "12월 정산 내역 확인 요청", body: "안녕하세요. 차액 300,000원의 정산 내역을 확인해 주실 수 있을까요?" }
    : { dueAt: "2026-12-30T00:00:00Z" };
  const ids: Record<ToolName, string[]> = {
    get_invoices: [s.invoiceId],
    get_payments: s.payment ? [s.payment] : [],
    get_returns: s.evidence.filter((e) => e.kind === "return").map((e) => e.id),
    get_contract: s.evidence.filter((e) => e.kind === "contract").map((e) => e.id),
    search_emails: s.evidence.filter((e) => e.kind === "email").map((e) => e.id),
  };
  return {
    caseId: s.caseId, invoiceId: s.invoiceId, customer: s.customer, dueOn: `2026-12-${s.due}`, overdue: true,
    invoicedWon: s.price, paidWon: s.paid, postedWon: 0, balanceWon: balance,
    status: "ready", cause: s.cause, action: s.action, finding: s.finding, missing: s.missing, evidenceIds: s.refs,
    errorCode: null, sourceChanged: false, version: 1, decision: null,
    runId: RUN, runStatus: "completed", asOf: "2026-12-24", stage: "followup",
    snapshot: {
      asOf: "2026-12-24", stage: "followup", customer: { id: "X", name: s.customer },
      invoice: { id: s.invoiceId, issuedOn: "2026-12-01", dueOn: `2026-12-${s.due}`, amountWon: s.price, revision: 1 },
      payments: s.payment ? [{ id: s.payment, paidOn: "2026-12-14", amountWon: s.paid }] : [],
      adjustments: [], evidence: s.evidence,
      invoicedWon: s.price, paidWon: s.paid, postedWon: 0, balanceWon: balance,
    },
    reads: TOOLS.map((tool, seq) => ({ seq, tool, status: ids[tool].length ? "ok" as const : "empty" as const, ids: ids[tool] })),
    defaults, canDecide: true, followup: null,
    promisedDate: key === "promise" ? "2026-12-29" : null, blockingFollowup: null,
    ...patch,
  };
}

export function row(c: CaseResponse): CaseRow {
  const { caseId, invoiceId, customer, dueOn, overdue, invoicedWon, paidWon, postedWon, balanceWon, status, cause, action, finding, missing, evidenceIds, errorCode, sourceChanged, version } = c;
  return { caseId, invoiceId, customer, dueOn, overdue, invoicedWon, paidWon, postedWon, balanceWon, status, cause, action, finding, missing, evidenceIds, errorCode, sourceChanged, version, decision: c.decision ? { outcome: c.decision.outcome, action: c.decision.action } : null };
}

export const rows = () => (["return", "discount", "unknown", "promise"] as Key[]).map((k) => row(makeCase(k)));

export function makeRun(patch: Partial<RunResponse> = {}): RunResponse {
  const cases = patch.cases ?? rows();
  return {
    runId: RUN, status: "completed", asOf: "2026-12-24", stage: "followup",
    createdAt: "2026-12-24T00:00:00Z", finishedAt: "2026-12-24T00:01:00Z",
    progress: { total: cases.length, finished: cases.length, failed: cases.filter((c) => c.status === "failed").length },
    totals: cases.length ? { invoicedWon: 10000000, paidWon: 5400000, postedWon: 0, balanceWon: 4600000 } : { invoicedWon: 0, paidWon: 0, postedWon: 0, balanceWon: 0 },
    openFollowups: [], ...patch, cases,
  };
}

export const followup: OpenFollowup = {
  id: "f-1", invoiceId: "I-104", customer: "우리산업", dueAt: "2026-12-30T00:00:00Z", due: false, version: 1, runId: "run-old", caseId: "case-104",
};

export const decisionOf = (action: "review" | "draft" | "schedule", outcome: "approve" | "reject", payload: object) => ({
  id: "d-1", outcome, action, payload: payload as never, decidedAt: "2026-12-24T01:00:00Z", decidedBy: "담당자", from: null,
});

export const fail = (status: number, code: string, message: string) => ({ status, body: { error: { code, message, retryable: code === "BUSY" } } });

export interface Logged { method: string; path: string; headers: Record<string, string>; body: string | null }
export type Reply = { status: number; body: unknown } | "abort" | "hang";
type Handler = (req: Logged, match: RegExpExecArray) => Reply | undefined | Promise<Reply | undefined>;

export class Stub {
  session: SessionResponse = {
    user: { id: "u-1", name: "담당자", role: "manager" }, csrfToken: "csrf-test",
    now: "2026-12-24T01:00:00Z", today: "2026-12-24", ai: { ready: true, code: null },
  };
  latest: LatestRunResponse = { run: { runId: RUN, status: "completed" }, openFollowups: [] };
  run: RunResponse = makeRun();
  case: CaseResponse = makeCase("return");
  log: Logged[] = [];
  private handlers: { method: string; pattern: RegExp; handler: Handler }[] = [];

  /** 나중에 등록한 것이 먼저 적용된다. undefined 를 돌려주면 다음으로 넘어간다. */
  on(method: "GET" | "POST", pattern: RegExp, handler: Handler): void {
    this.handlers.unshift({ method, pattern, handler });
  }
  posts(): Logged[] { return this.log.filter((r) => r.method === "POST"); }
  gets(pattern: RegExp): Logged[] { return this.log.filter((r) => r.method === "GET" && pattern.test(r.path)); }

  private fallback(path: string): Reply {
    const ok = (body: unknown) => ({ status: 200, body });
    if (path === "/session") return ok(this.session);
    if (path === "/runs/latest") return ok(this.latest);
    if (/^\/runs\/[^/]+$/.test(path)) return ok(this.run);
    if (/^\/runs\/[^/]+\/cases\/[^/]+$/.test(path)) return ok(this.case);
    return fail(404, "NOT_FOUND", "찾을 수 없습니다.");
  }

  async handle(route: Route): Promise<void> {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/ar/v1", "");
    const logged: Logged = { method: request.method(), path, headers: request.headers(), body: request.postData() };
    this.log.push(logged);
    let reply: Reply | undefined;
    for (const { method, pattern, handler } of this.handlers) {
      if (method !== logged.method) continue;
      const match = pattern.exec(path);
      if (match) reply = await handler(logged, match);
      if (reply) break;
    }
    reply ??= logged.method === "GET" ? this.fallback(path) : fail(404, "NOT_FOUND", "대역에 없는 요청입니다.");
    if (reply === "hang") return;
    if (reply === "abort") return void (await route.abort("connectionreset"));
    await route.fulfill({ status: reply.status, contentType: "application/json", body: JSON.stringify(reply.body) });
  }

  async install(page: Page): Promise<void> {
    await page.route("**/api/ar/v1/**", (route) => this.handle(route));
  }
}

export const test = base.extend<{ stub: Stub; errors: string[] }>({
  stub: async ({ page }, use) => {
    const stub = new Stub();
    await stub.install(page);
    await use(stub);
  },
  // 화면에서 처리하지 않은 예외가 있으면 실패한다.
  errors: [async ({ page }, use) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await use(errors);
    expect(errors).toEqual([]);
  }, { auto: true }],
});

export { expect };
