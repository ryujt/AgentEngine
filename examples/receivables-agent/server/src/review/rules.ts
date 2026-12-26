// 결정 시점의 규칙 검사. 모델 결과를 믿지 않고 스냅샷과 다시 대조한다.
import {
  ApiError, type Action, type Cause, type DecisionPayload, type DecisionRequest, type DraftPayload, type Proposal,
  type ReviewPayload, type SchedulePayload, type Snapshot,
} from "../contracts.ts";
import { addDays, isCalendarDate, kstInstant, parseInstant, toInstant } from "../ledger/dates.ts";

const ACTIONS_BY_CAUSE: Record<Cause, Action[]> = {
  return: ["review"],
  discount: ["review"],
  promise: ["schedule", "review"],
  unknown: ["draft", "review"],
  conflict: ["review"],
};

/** 저장된 제안을 승인 대상으로 열 수 있는가. */
export function isDecidable(snapshot: Snapshot, proposal: Proposal): boolean {
  if (proposal.action === "none" || snapshot.stage === "balances") return false;
  if (!ACTIONS_BY_CAUSE[proposal.cause].includes(proposal.action)) return false;
  if (snapshot.stage === "evidence" && proposal.action !== "review") return false;
  return proposal.action !== "schedule" || promisedDate(snapshot, proposal) !== null;
}

/** 인용한 메일에 명시된 날짜와 일치할 때만 약속일로 인정한다. */
function promisedDate(snapshot: Snapshot, proposal: Proposal): string | null {
  const date = proposal.promisedDate;
  if (!isCalendarDate(date)) return null;
  const found = snapshot.evidence.some((item) =>
    item.kind === "email" && proposal.evidenceIds.includes(item.id) && item.facts.promisedDate === date);
  return found ? date : null;
}

export function defaultsFor(snapshot: Snapshot, proposal: Proposal): ReviewPayload | DraftPayload | SchedulePayload | null {
  if (!isDecidable(snapshot, proposal)) return null;
  if (proposal.action === "schedule") {
    return { dueAt: kstInstant(addDays(promisedDate(snapshot, proposal)!, 1), "09:00") };
  }
  if (proposal.action === "draft") {
    const posted = snapshot.postedWon > 0 ? `, 장부에 반영한 조정액은 ${won(snapshot.postedWon)}` : "";
    return {
      subject: `${Number(snapshot.asOf.slice(5, 7))}월 정산 내역 확인 요청`,
      body: `안녕하세요. ${snapshot.invoice.id} 청구액 ${won(snapshot.invoicedWon)} 중 입금 확인액은 ${won(snapshot.paidWon)}${posted}입니다. ` +
        `차액 ${won(snapshot.balanceWon)}에 해당하는 정산 내역을 확인해 주실 수 있을까요?`,
    };
  }
  return { note: reviewNote(snapshot, proposal) };
}

function reviewNote(snapshot: Snapshot, proposal: Proposal): string {
  const cited = snapshot.evidence.filter((item) => proposal.evidenceIds.includes(item.id));
  const ids = (kind: string) => cited.filter((item) => item.kind === kind).map((item) => item.id).join(", ");
  if (proposal.cause === "return" && ids("return")) return `반품 승인 ${ids("return")}의 장부 반영 여부를 확인합니다.`;
  if (proposal.cause === "discount" && ids("contract")) return `분기 구매 수량과 계약 ${ids("contract")}의 할인 조건 충족 여부를 확인합니다.`;
  if (proposal.cause === "conflict") {
    return `${proposal.evidenceIds.filter((id) => id !== snapshot.invoice.id).join(", ")}의 설명이 다른 이유를 확인합니다.`;
  }
  if (proposal.cause === "promise" && ids("email")) return `메일 ${ids("email")}의 입금 예정일을 확인합니다.`;
  return `차액 ${won(snapshot.balanceWon)}의 정산 근거를 확인합니다.`;
}

function won(value: number): string {
  return `${value.toLocaleString("en-US")}원`;
}

/** 저장할 본문을 새로 만든다. 허용하지 않은 필드가 하나라도 있으면 거절한다. */
export function validateDecision(
  request: DecisionRequest, snapshot: Snapshot, proposal: Proposal, now: Date,
): DecisionPayload {
  if (request.action !== proposal.action) throw invalid("ACTION_MISMATCH", "제안된 조치와 다릅니다.");
  const payload = request.payload as unknown as Record<string, unknown>;
  if (request.outcome === "reject") {
    exactFields(payload, ["reason"]);
    return { reason: text(payload.reason, "반려 사유", 500) };
  }
  if (request.action === "review") {
    exactFields(payload, ["note"]);
    return { note: text(payload.note, "확인 내용", 500) };
  }
  if (request.action === "draft") {
    exactFields(payload, ["subject", "body"]);
    return { subject: text(payload.subject, "제목", 100), body: text(payload.body, "본문", 2000) };
  }
  exactFields(payload, ["dueAt"]);
  const dueAt = parseInstant(payload.dueAt);
  if (!dueAt) throw invalid("INVALID_DUE_AT", "재확인 일시를 올바르게 입력하세요.");
  const promised = promisedDate(snapshot, proposal);
  // 약속한 날이 끝난 뒤, 곧 다음 날 0시(한국 시각)부터 확인할 수 있다.
  if (!promised || dueAt.getTime() < Date.parse(kstInstant(addDays(promised, 1), "00:00"))) {
    throw invalid("INVALID_DUE_AT", "입금 약속일 다음 날부터 선택할 수 있습니다.");
  }
  if (dueAt.getTime() <= now.getTime()) throw invalid("INVALID_DUE_AT", "현재보다 늦은 일시를 선택하세요.");
  return { dueAt: toInstant(dueAt) };
}

/** 본문 전체의 모양을 검사한다. 내용 검사는 validateDecision이 맡는다. */
export function parseDecision(body: Record<string, unknown>): DecisionRequest {
  exactFields(body, ["version", "outcome", "action", "payload"]);
  requireVersion(body.version);
  if (body.outcome !== "approve" && body.outcome !== "reject") throw invalid("INVALID_OUTCOME", "승인 또는 반려를 선택하세요.");
  if (body.action !== "review" && body.action !== "draft" && body.action !== "schedule") throw invalid("INVALID_ACTION", "지원하지 않는 조치입니다.");
  if (typeof body.payload !== "object" || body.payload === null || Array.isArray(body.payload)) throw invalid("INVALID_PAYLOAD", "검토 내용을 입력하세요.");
  return body as unknown as DecisionRequest;
}

export function requireVersion(value: unknown): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw invalid("INVALID_VERSION", "버전은 1 이상의 정수여야 합니다.");
}

export function exactFields(value: Record<string, unknown>, fields: string[]): void {
  const keys = Object.keys(value);
  if (keys.some((key) => !fields.includes(key))) throw invalid("UNKNOWN_FIELD", "지원하지 않는 항목이 있습니다.");
  if (keys.length !== fields.length) throw invalid("MISSING_FIELD", "필요한 항목이 빠졌습니다.");
}

function text(value: unknown, label: string, max: number): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed === "") throw invalid("EMPTY_TEXT", `${label}을(를) 입력하세요.`);
  if (trimmed.length > max) throw invalid("TEXT_TOO_LONG", `${label}은(는) ${max}자까지 입력할 수 있습니다.`);
  return trimmed;
}

function invalid(code: string, message: string): ApiError {
  return new ApiError(422, code, message);
}
