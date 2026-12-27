// 서버 응답을 화면의 글자와 장면으로 바꾸는 순수 함수.
import type {
  Action, Cause, CaseResponse, CaseRow, FailureCode, RunStatus, Snapshot, Stage, ToolName,
} from "../../../server/src/contracts.ts";
import { addDays } from "./kst.ts";
import { monthDay, won } from "./format.ts";

export type Tone = "" | "blue" | "amber" | "purple" | "slate" | "red";
export interface Label { text: string; tone: Tone }

export const STAGES: [Stage, string][] = [
  ["balances", "1. 잔액만"],
  ["evidence", "2. 반품·계약 대조"],
  ["followup", "3. 메일·후속 조치"],
];
export const stageName = (stage: Stage) => STAGES.find(([s]) => s === stage)![1].slice(3);

export const RUN_FLAGS: Record<RunStatus, Label> = {
  queued: { text: "조사 중", tone: "blue" },
  running: { text: "조사 중", tone: "blue" },
  completed: { text: "조사 완료", tone: "" },
  partial: { text: "일부 실패", tone: "amber" },
  failed: { text: "조사 실패", tone: "red" },
  cancelled: { text: "중단됨", tone: "slate" },
};
export const isActive = (status: RunStatus) => status === "queued" || status === "running";

export const CAUSES: Record<Cause, Label> = {
  return: { text: "반품 승인", tone: "" },
  discount: { text: "조건부 할인", tone: "blue" },
  promise: { text: "입금 약속", tone: "purple" },
  unknown: { text: "원인 미확인", tone: "amber" },
  conflict: { text: "증빙 충돌", tone: "amber" },
};

const DECIDED: Record<Exclude<Action, "none">, string> = {
  review: "확인 기록 저장",
  draft: "초안 저장",
  schedule: "일정 등록",
};

/** 목록 한 행의 원인 표시 */
export function causeLabel(row: CaseRow, stage: Stage): Label {
  switch (row.status) {
    case "pending":
    case "running": return { text: "조사 중", tone: "slate" };
    case "balance": return { text: "조사 전", tone: "slate" };
    case "failed": return { text: "조회 실패", tone: "red" };
    case "cancelled": return { text: "중단", tone: "slate" };
    case "stale": return row.cause ? CAUSES[row.cause] : { text: "자료 변경", tone: "amber" };
    case "ready": break;
  }
  if (stage === "evidence" && row.cause === "unknown" && row.action === "none") return { text: "단서 없음", tone: "slate" };
  return row.cause ? CAUSES[row.cause] : { text: "원인 미확인", tone: "amber" };
}

/** 목록 한 행의 다음 행동 */
export function nextStep(row: CaseRow, runStatus: RunStatus, hasSchedule: boolean): string {
  if (hasSchedule) return DECIDED.schedule;
  if (row.decision) return row.decision.outcome === "reject" ? "반려" : row.decision.action === "none" ? "—" : DECIDED[row.decision.action];
  if (row.status === "stale" || row.sourceChanged) return "새 조사 필요";
  if (row.status === "failed") return "재시도 필요";
  if (row.status === "balance") return "반품·계약 대조 필요";
  if (row.status !== "ready") return "—";
  if (isActive(runStatus)) return "검토 대기";
  if (runStatus === "cancelled") return "조회만 가능";
  if (row.action === "none" || row.action === null) return "메일 확인 필요";
  if (row.action === "draft") return "확인 요청 초안";
  if (row.action === "schedule") return "재확인 일정 검토";
  if (row.cause === "return") return "정산 반영 확인";
  if (row.cause === "discount") return "할인 조건 검토";
  if (row.cause === "conflict") return "증빙 충돌 확인";
  return "내부 확인";
}

const FAILURES: Record<FailureCode, string> = {
  CANCELLED: "조사를 중단했습니다.",
  TIMEOUT: "조사 시간이 초과됐습니다.",
  ENGINE_ERROR: "조사 서버에서 오류가 발생했습니다.",
  ENGINE_UNREACHABLE: "조사 서버에 연결하지 못했습니다.",
  ENGINE_BUSY: "조사 서버가 다른 작업 중이었습니다.",
  STREAM_BROKEN: "조사 결과를 받는 중 연결이 끊겼습니다.",
  INTERACTION_REQUESTED: "조사 중 허용하지 않는 입력 요청이 있어 중단했습니다.",
  FORBIDDEN_TOOL: "허용하지 않는 도구를 사용하려 해 중단했습니다.",
  TOOL_BUDGET: "자료 조회 횟수가 한도를 넘었습니다.",
  TOOL_FAILED: "자료 조회에 실패했습니다.",
  MISSING_READS: "필요한 자료를 모두 조회하지 않았습니다.",
  INVALID_OUTPUT: "조사 결과의 형식이 올바르지 않습니다.",
  INVALID_CITATION: "조사 결과의 인용 자료를 확인하지 못했습니다.",
  INVALID_ACTION: "조사 결과의 권장 행동이 근거와 맞지 않습니다.",
  WORKER_INTERRUPTED: "서버가 다시 시작돼 조사가 중단됐습니다.",
};
export const failureText = (code: string | null) =>
  (code && FAILURES[code as FailureCode]) || "조사를 마치지 못했습니다.";

export type CaseScene =
  | "failed" | "balance" | "running" | "cancelled" | "stale" | "review-wait"
  | "confirmed" | "saved" | "rejected" | "scheduled" | "due" | "outstanding" | "paid" | "overpaid" | "schedule-done";

/** 저장된 상태로 정해지는 장면. 저장 중·확인 중·재확인 실패는 화면 상태다. */
export function caseScene(data: CaseResponse, staleSeen = false): CaseScene {
  const followup = data.followup;
  if (followup) {
    if (followup.status === "settled") return "paid";
    if (followup.status === "exception") return "overpaid";
    if (followup.checks.length) return "outstanding";
    return followup.due ? "due" : "scheduled";
  }
  const decision = data.decision;
  if (decision) {
    if (decision.outcome === "reject") return "rejected";
    if (decision.action === "review") return "confirmed";
    return decision.action === "draft" ? "saved" : "schedule-done";
  }
  if (data.sourceChanged || data.status === "stale" || staleSeen) return "stale";
  if (data.status === "failed") return "failed";
  if (data.status === "balance") return "balance";
  if (data.status === "cancelled") return "cancelled";
  if (data.status === "pending" || data.status === "running") return "running";
  return "review-wait";
}

export function caseTag(scene: CaseScene, data: CaseResponse): Label {
  const amber = (text: string): Label => ({ text, tone: "amber" });
  const plain = (text: string): Label => ({ text, tone: "" });
  switch (scene) {
    case "failed": return { text: "조회 실패", tone: "red" };
    case "balance": return { text: "조사 전", tone: "slate" };
    case "running": return plain("조사 중");
    case "cancelled": return { text: "중단", tone: "slate" };
    case "stale": return amber("자료 변경");
    case "confirmed": return plain("검토 기록");
    case "saved": return plain("초안 저장");
    case "rejected": return amber("반려");
    case "scheduled":
    case "schedule-done": return plain("일정 등록");
    case "due": return plain("기한 도래");
    case "outstanding": {
      const last = data.followup!.checks.at(-1)!;
      return plain(last.balanceWon >= data.snapshot.balanceWon ? "미입금" : "일부 입금");
    }
    case "paid": return plain("정산 확인");
    case "overpaid": return amber("초과 입금");
    case "review-wait": return plain(data.action === "none" ? "조치 없음" : "검토 대기");
  }
}

/** 서버가 검증한 약속일. 화면에서 메일을 다시 해석하지 않는다. */
export const promisedDate = (data: CaseResponse): string | null => data.promisedDate ?? null;

export function caption(data: CaseResponse, today: string): string {
  switch (data.cause) {
    case "return": return "반품 승인 내역을 확인해야 해요";
    case "discount": return "할인 조건을 확인해야 해요";
    case "promise": {
      const date = promisedDate(data);
      if (!date) return "약속 날짜를 확인해야 해요";
      return date < today ? "약속일이 지났어요" : `${monthDay(date)}에 입금할 예정이에요`;
    }
    case "conflict": return "증빙의 설명이 서로 달라요";
    default:
      if (data.action === "none") return "아직 설명할 단서가 없어요";
      return data.action === "review" ? "관련 자료를 먼저 확인해야 해요" : "차액을 설명할 증빙이 없어요";
  }
}

export function todo(data: CaseResponse, today: string): string {
  if (data.action === "none") return "이 단계에서는 조치를 제안하지 않습니다. 메일·후속 조치 단계로 다시 조사하세요.";
  if (data.action === "draft") return `거래처가 정산 근거를 알려 줄 수 있도록 차액 ${won(data.balanceWon)}원을 명시해 문의하세요.`;
  if (data.cause === "promise") {
    const date = promisedDate(data);
    if (!date) return "입금 날짜가 분명하지 않습니다. 입금 예정 날짜를 확인하세요.";
    if (date < today) return `약속한 ${monthDay(date)}이 지났습니다. 입금 여부를 확인하세요.`;
    return data.action === "schedule"
      ? `약속 다음 날인 ${monthDay(addDays(date, 1))} 오전 9시에 입금 여부를 다시 확인하세요.`
      : "입금 약속 내용을 확인하세요.";
  }
  if (data.cause === "return") return "정산 담당자에게 반품 승인 건이 장부에 반영됐는지 확인하세요.";
  if (data.cause === "discount") return "할인 조건의 충족 여부를 담당자에게 확인하세요.";
  if (data.cause === "conflict") return "서로 다른 두 자료의 효력과 근거를 함께 확인하세요.";
  return "관련 자료를 먼저 확인한 뒤 거래처 문의 여부를 판단하세요.";
}

// ── 대조한 자료 ──
export type RowState = "done" | "empty" | "failed" | "waiting";
export interface EvidenceItem { text: string; note: string }
export interface EvidenceRow {
  tool: ToolName;
  icon: "bill" | "wallet" | "undo" | "mail";
  label: string;
  state: RowState;
  /** 인용 ID가 이 안에 있으면 이 행을 연다. */
  ids: string[];
  shownIds: string;
  items: EvidenceItem[];
}

const dot = (date: string) => date.replaceAll("-", ". ");

export function evidenceRows(data: CaseResponse): EvidenceRow[] {
  const snap: Snapshot = data.snapshot;
  const ledgerStage = data.status === "balance" || data.stage === "balances";
  const readState = (tool: ToolName): RowState | null => {
    const reads = data.reads.filter((r) => r.tool === tool);
    const last = reads.at(-1);
    if (!last) return null;
    return last.status === "error" ? "failed" : last.status === "empty" ? "empty" : "done";
  };
  const build = (
    tool: ToolName, icon: EvidenceRow["icon"], label: string, items: EvidenceItem[], itemIds: string[], ledger: boolean,
  ): EvidenceRow => {
    const read = readState(tool);
    let state: RowState;
    if (read === "failed") state = "failed";
    else if (read || ledger) state = items.length ? "done" : "empty";
    else if (data.status === "failed") state = "failed";
    else if (data.status === "ready" && !ledgerStage) state = items.length ? "done" : "empty";
    else state = "waiting";
    const visible = state === "done";
    const shown = visible ? itemIds : [];
    const readIds = data.reads.filter((r) => r.tool === tool).flatMap((r) => r.ids);
    return {
      tool, icon, label, state,
      ids: visible ? [...new Set([...itemIds, ...readIds])] : [],
      shownIds: shown.length > 2 ? `${shown[0]} 외 ${shown.length - 1}건` : shown.join(", "),
      items: visible ? items : [],
    };
  };

  const invoice = snap.invoice;
  const rows: EvidenceRow[] = [
    build("get_invoices", "bill", "청구서", [{
      text: `청구액 ${won(invoice.amountWon)}원 · 반영 조정액 ${won(snap.postedWon)}원`,
      note: `${monthDay(invoice.issuedOn)} 청구 · ${monthDay(invoice.dueOn)} 납기`,
    }, ...snap.adjustments.map((a) => ({
      text: `조정 ${a.id} · ${won(a.amountWon)}원 반영`,
      note: `${dot(a.postedOn)} · 근거 ${a.evidenceId}`,
    }))], [invoice.id, ...snap.adjustments.map((a) => a.id)], true),
    build("get_payments", "wallet", "입금 배정",
      snap.payments.length
        ? snap.payments.map((p) => ({ text: `${monthDay(p.paidOn)}에 ${won(p.amountWon)}원이 배정됐습니다.`, note: `${p.id} · ${dot(snap.asOf)} 기준` }))
        : [{ text: "기준일까지 배정된 입금이 없습니다.", note: `${dot(snap.asOf)} 기준` }],
      snap.payments.map((p) => p.id), true),
  ];

  const returns = snap.evidence.filter((e) => e.kind === "return");
  rows.push(build("get_returns", "undo", "반품 내역", returns.map((e) => ({
    text: e.excerpt,
    note: `${dot(e.knownOn)} · 승인액 ${won(e.facts.approvedWon)}원 · ${snap.adjustments.some((a) => a.evidenceId === e.id) ? "장부 반영됨" : "장부 반영 이력 없음"}`,
  })), returns.map((e) => e.id), false));

  const contracts = snap.evidence.filter((e) => e.kind === "contract");
  rows.push(build("get_contract", "bill", "계약 조항", contracts.map((e) => ({
    text: e.excerpt,
    note: `유효 기간 ${dot(e.facts.validThrough)}까지 · 실적 ${e.facts.actualUnits === null ? "미확인" : `${e.facts.actualUnits.toLocaleString("ko-KR")}개`}`,
  })), contracts.map((e) => e.id), false));

  if (data.stage === "followup") {
    const emails = snap.evidence.filter((e) => e.kind === "email");
    rows.push(build("search_emails", "mail", "관련 메일", emails.map((e) => ({
      text: `“${e.excerpt}”`,
      note: `${dot(e.knownOn)} 수신 · 발췌`,
    })), emails.map((e) => e.id), false));
  }
  return rows;
}

/** 검색은 표시할 행만 고른다. 합계는 서버 값을 그대로 쓴다. */
export function filterCases<T extends { invoiceId: string; customer: string }>(cases: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  return q ? cases.filter((c) => `${c.invoiceId} ${c.customer}`.toLowerCase().includes(q)) : cases;
}
