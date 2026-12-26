// 설계서 SQL의 가상 자료를 손으로 옮긴 스냅샷. ledger 모듈에 기대지 않는다.
import { REQUIRED_TOOLS } from "../../../server/src/contracts.ts";
import type { Snapshot, SnapshotEvidence, ToolRead } from "../../../server/src/contracts.ts";

export type InvoiceId = "I-101" | "I-102" | "I-103" | "I-104";
type AiStage = "evidence" | "followup";

const BASE: Record<InvoiceId, {
  customer: [string, string]; issuedOn: string; dueOn: string; amountWon: number;
  payments: Snapshot["payments"]; evidence: SnapshotEvidence[];
}> = {
  "I-101": {
    customer: ["A", "대한상사"], issuedOn: "2026-12-01", dueOn: "2026-12-15", amountWon: 1_000_000,
    payments: [{ id: "P-11", paidOn: "2026-12-14", amountWon: 900_000 }],
    evidence: [{ id: "R-11", kind: "return", knownOn: "2026-12-12", excerpt: "반품 100,000원 승인", facts: { approvedWon: 100_000, status: "approved" } }],
  },
  "I-102": {
    customer: ["B", "미래유통"], issuedOn: "2026-12-02", dueOn: "2026-12-18", amountWon: 2_000_000,
    payments: [{ id: "P-22", paidOn: "2026-12-17", amountWon: 1_800_000 }],
    evidence: [{ id: "C-22", kind: "contract", knownOn: "2026-12-02", excerpt: "분기 1,000개 이상 구매 시 10% 할인", facts: { minUnits: 1000, actualUnits: null, rateBps: 1000, validThrough: "2026-12-31" } }],
  },
  "I-103": {
    customer: ["C", "행복식품"], issuedOn: "2026-12-03", dueOn: "2026-12-20", amountWon: 3_000_000,
    payments: [{ id: "P-33", paidOn: "2026-12-19", amountWon: 2_700_000 }],
    evidence: [],
  },
  "I-104": {
    customer: ["D", "우리산업"], issuedOn: "2026-12-04", dueOn: "2026-12-22", amountWon: 4_000_000,
    payments: [],
    evidence: [{ id: "M-44", kind: "email", knownOn: "2026-12-23", excerpt: "12월 29일에 400만 원 입금하겠습니다.", facts: { promisedDate: "2026-12-29", promisedWon: 4_000_000 } }],
  },
};

/** extra는 기본 자료에 더할 증빙이다. evidence 단계에서는 메일을 뺀다. */
export function snapshotOf(id: InvoiceId, stage: AiStage = "followup", extra: SnapshotEvidence[] = []): Snapshot {
  const base = BASE[id];
  const paidWon = base.payments.reduce((sum, item) => sum + item.amountWon, 0);
  return structuredClone({
    asOf: "2026-12-24",
    stage,
    customer: { id: base.customer[0], name: base.customer[1] },
    invoice: { id, issuedOn: base.issuedOn, dueOn: base.dueOn, amountWon: base.amountWon, revision: 1 },
    payments: base.payments,
    adjustments: [],
    evidence: [...base.evidence, ...extra].filter((item) => stage === "followup" || item.kind !== "email"),
    invoicedWon: base.amountWon,
    paidWon,
    postedWon: 0,
    balanceWon: base.amountWon - paidWon,
  });
}

/** 필수 조회를 모두 마친 기록 */
export function fullReads(snapshot: Snapshot): ToolRead[] {
  if (snapshot.stage === "balances") return [];
  const ids: Record<string, string[]> = {
    get_invoices: [snapshot.invoice.id, ...snapshot.adjustments.map((item) => item.id)],
    get_payments: snapshot.payments.map((item) => item.id),
    get_returns: snapshot.evidence.filter((item) => item.kind === "return").map((item) => item.id),
    get_contract: snapshot.evidence.filter((item) => item.kind === "contract").map((item) => item.id),
    search_emails: snapshot.evidence.filter((item) => item.kind === "email").map((item) => item.id),
  };
  return REQUIRED_TOOLS[snapshot.stage].map((tool, index) => ({
    seq: index + 1, tool, ids: ids[tool]!, status: ids[tool]!.length > 0 ? "ok" : "empty",
  }));
}

export function email(id: string, excerpt: string, facts: Extract<SnapshotEvidence, { kind: "email" }>["facts"] = {}): SnapshotEvidence {
  return { id, kind: "email", knownOn: "2026-12-23", excerpt, facts };
}

export const PROPOSALS: Record<InvoiceId, Record<string, unknown>> = {
  "I-101": { invoiceId: "I-101", cause: "return", evidenceIds: ["I-101", "R-11"], finding: "10만 원 반품이 승인됐습니다.", missing: "장부에 반영됐는지 확인해야 합니다.", action: "review", promisedDate: null },
  "I-102": { invoiceId: "I-102", cause: "discount", evidenceIds: ["I-102", "C-22"], finding: "10% 할인 조항이 있습니다.", missing: "분기 구매 수량을 확인해야 합니다.", action: "review", promisedDate: null },
  "I-103": { invoiceId: "I-103", cause: "unknown", evidenceIds: ["I-103", "P-33"], finding: "차액을 설명할 자료가 없습니다.", missing: "정산 근거를 문의해야 합니다.", action: "draft", promisedDate: null },
  "I-104": { invoiceId: "I-104", cause: "promise", evidenceIds: ["I-104", "M-44"], finding: "12월 29일에 입금하겠다는 메일이 있습니다.", missing: "입금 배정 이력은 아직 없습니다.", action: "schedule", promisedDate: "2026-12-29" },
};
