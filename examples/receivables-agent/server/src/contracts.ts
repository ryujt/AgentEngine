// 모듈 사이의 공개 계약. 구현은 이 파일의 타입에만 의존한다.
// Node.js의 타입 제거 실행을 쓰므로 enum, namespace, 생성자 매개변수 속성은 사용하지 않는다.
import type { DatabaseSync } from "node:sqlite";

export type Stage = "balances" | "evidence" | "followup";
export type RunStatus = "queued" | "running" | "completed" | "partial" | "failed" | "cancelled";
export type CaseStatus = "pending" | "running" | "balance" | "ready" | "failed" | "stale" | "cancelled";
export type Cause = "return" | "discount" | "promise" | "unknown" | "conflict";
export type Action = "review" | "draft" | "schedule" | "none";
export type ToolName = "get_invoices" | "get_payments" | "get_returns" | "get_contract" | "search_emails";
export type FollowupStatus = "open" | "settled" | "exception";
export type Role = "viewer" | "manager";

export const REQUIRED_TOOLS: Record<Exclude<Stage, "balances">, ToolName[]> = {
  evidence: ["get_invoices", "get_payments", "get_returns", "get_contract"],
  followup: ["get_invoices", "get_payments", "get_returns", "get_contract", "search_emails"],
};

// ── 스냅샷: cases.snapshot_json 의 모양. 조사 기준일에 보이는 자료 사본이다. ──
export interface Snapshot {
  asOf: string;
  stage: Stage;
  customer: { id: string; name: string };
  invoice: { id: string; issuedOn: string; dueOn: string; amountWon: number; revision: number };
  payments: { id: string; paidOn: string; amountWon: number }[];
  adjustments: { id: string; evidenceId: string; postedOn: string; amountWon: number }[];
  /** 단계에 허용된 증빙만 담는다. evidence 단계에는 email이 없고 balances 단계에는 비어 있다. */
  evidence: SnapshotEvidence[];
  invoicedWon: number;
  paidWon: number;
  postedWon: number;
  balanceWon: number;
}
export type SnapshotEvidence =
  | { id: string; kind: "return"; knownOn: string; excerpt: string; facts: { approvedWon: number; status: string } }
  | { id: string; kind: "contract"; knownOn: string; excerpt: string;
      facts: { minUnits: number; actualUnits: number | null; rateBps: number; validThrough: string } }
  | { id: string; kind: "email"; knownOn: string; excerpt: string;
      facts: { promisedDate?: string | null; promisedWon?: number | null; claims?: Cause | null } };

/** 모델이 돌려준 뒤 검증을 통과한 제안. attempts.result_json 에 저장한다. */
export interface Proposal {
  invoiceId: string;
  cause: Cause;
  evidenceIds: string[];
  finding: string;
  missing: string;
  action: Action;
  promisedDate: string | null;
}

export interface ToolRead {
  seq: number;
  tool: ToolName;
  status: "ok" | "empty" | "error";
  ids: string[];
}

// ── agent 모듈이 제공하고 RunService가 호출하는 계약 ──
export interface InvestigateInput {
  attemptId: string;
  snapshot: Snapshot;
  /** 중단·재시작 시 abort. gateway는 스트림을 닫고 조회 범위를 회수한 뒤 CANCELLED로 끝낸다. */
  signal: AbortSignal;
  /** 엔진의 start 프레임에서 requestId를 받은 즉시 한 번 호출한다. */
  onRequestId(requestId: string): void;
  /** MCP 도구가 실제로 자료를 읽은 직후 호출한다. RunService가 tool_reads에 기록한다. */
  onToolRead(read: ToolRead): void;
}
export type InvestigateResult =
  | { ok: true; proposal: Proposal }
  | { ok: false; code: FailureCode };
export type FailureCode =
  | "CANCELLED" | "TIMEOUT" | "ENGINE_ERROR" | "ENGINE_UNREACHABLE" | "ENGINE_BUSY" | "STREAM_BROKEN"
  | "INTERACTION_REQUESTED" | "FORBIDDEN_TOOL" | "TOOL_BUDGET" | "TOOL_FAILED"
  | "MISSING_READS" | "INVALID_OUTPUT" | "INVALID_CITATION" | "INVALID_ACTION" | "WORKER_INTERRUPTED";

export interface Readiness {
  ready: boolean;
  /** 예: ENGINE_UNREACHABLE, ENGINE_NOT_READY, SKILL_MISSING, TOOLS_MISMATCH, UNEXPECTED_SERVER */
  code: string | null;
}
export interface Investigator {
  readiness(): Promise<Readiness>;
  /** 예외를 던지지 않는다. 모든 실패는 ok:false 로 돌려준다. */
  investigate(input: InvestigateInput): Promise<InvestigateResult>;
}

// ── 공통 ──
export interface Clock { now(): Date }
export interface Principal { userId: string; name: string; role: Role }
export type Db = DatabaseSync;

/** 라우터가 {"error":{code,message,retryable}} 로 바꾸는 유일한 업무 오류. */
export class ApiError extends Error {
  status: number;
  code: string;
  retryable: boolean;
  constructor(status: number, code: string, message: string, retryable = false) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

// ── HTTP 응답 (web/src/api 에서 type import 한다) ──
export interface SessionResponse {
  user: { id: string; name: string; role: Role };
  /** 변경 요청의 X-CSRF-Token 헤더 값 */
  csrfToken: string;
  /** 서버의 현재 시각(UTC ISO)과 한국 업무일. 날짜 입력의 상한으로 쓴다. */
  now: string;
  today: string;
  ai: Readiness;
}
export interface OpenFollowup {
  id: string; invoiceId: string; customer: string; dueAt: string; due: boolean;
  version: number; runId: string; caseId: string;
}
export interface LatestRunResponse {
  run: { runId: string; status: RunStatus } | null;
  openFollowups: OpenFollowup[];
}
export interface CaseRow {
  caseId: string; invoiceId: string; customer: string; dueOn: string; overdue: boolean;
  invoicedWon: number; paidWon: number; postedWon: number; balanceWon: number;
  status: CaseStatus; cause: Cause | null; action: Action | null;
  finding: string | null; missing: string | null; evidenceIds: string[];
  errorCode: string | null; sourceChanged: boolean; version: number;
  decision: { outcome: "approve" | "reject"; action: Action } | null;
}
export interface RunResponse {
  runId: string; status: RunStatus; asOf: string; stage: Stage; createdAt: string; finishedAt: string | null;
  progress: { total: number; finished: number; failed: number };
  totals: { invoicedWon: number; paidWon: number; postedWon: number; balanceWon: number };
  cases: CaseRow[];
  openFollowups: OpenFollowup[];
}
export interface FollowupView {
  id: string; dueAt: string; status: FollowupStatus; due: boolean; version: number;
  checks: { id: string; checkedAt: string; balanceWon: number; status: FollowupStatus }[];
}
export interface DecisionView {
  id: string; outcome: "approve" | "reject"; action: Exclude<Action, "none">;
  payload: DecisionPayload; decidedAt: string; decidedBy: string;
  /** 같은 청구서·자료 버전을 다른 조사에서 승인한 경우 그 조사 건의 위치 */
  from: { runId: string; caseId: string } | null;
}
export interface CaseResponse extends CaseRow {
  runId: string; runStatus: RunStatus; asOf: string; stage: Stage;
  snapshot: Snapshot;
  reads: ToolRead[];
  /** 서버가 원자료에서 만든 편집 초깃값. 승인할 수 없는 상태면 null */
  defaults: ReviewPayload | DraftPayload | SchedulePayload | null;
  /** 검증을 통과한 제안의 입금 약속일. 화면은 메일을 다시 해석하지 말고 이 값을 쓴다. */
  promisedDate: string | null;
  /** 같은 청구서에 다른 조사 건의 미결 일정이 있어 새 일정을 승인할 수 없으면 그 일정. 반려는 가능하다. */
  blockingFollowup: OpenFollowup | null;
  /** 지금 이 사용자가 decisions를 호출할 수 있는가 */
  canDecide: boolean;
  decision: DecisionView | null;
  followup: FollowupView | null;
}
export interface ReviewPayload { note: string }
export interface DraftPayload { subject: string; body: string }
export interface SchedulePayload { dueAt: string }
export interface RejectPayload { reason: string }
export type DecisionPayload = ReviewPayload | DraftPayload | SchedulePayload | RejectPayload;
export interface DecisionRequest {
  version: number; outcome: "approve" | "reject"; action: Exclude<Action, "none">; payload: DecisionPayload;
}
export interface DecisionResponse { decisionId: string; followupId?: string; version: number }
export interface CheckResponse {
  checkId: string; checkedAt: string; balanceWon: number; status: FollowupStatus; version: number;
}
export interface CommandResponse { status: number; response: unknown }
export interface ErrorResponse { error: { code: string; message: string; retryable: boolean } }
