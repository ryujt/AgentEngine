// 모델의 최종 텍스트를 업무 제안으로 바꾼다. 입력만 보고 판단하는 순수 함수다.
//
// 거절과 보정의 기준
// - 형식, 인용, 사실이 틀리면 거절한다. 근거 ID, 날짜, 문장을 서버가 채워 넣지 않는다.
// - 행동은 더 조심스러운 쪽(review, none)으로만 바꾼다. draft나 schedule로 올리지 않는다.
// - 원인을 바꾸는 경우는 하나다. 상충하는 근거를 모두 인용하고도 한쪽으로 결론 내면 conflict로 바꾼다.
import { REQUIRED_TOOLS } from "../contracts.ts";
import type { Action, Cause, FailureCode, Proposal, Snapshot, ToolRead } from "../contracts.ts";
import {
  conditionMet, contractsOf, discountWon, emailsOf, isOpenContract, isOpenReturn, returnsOf, visibleEvidence,
  postedAdjustmentIds,
} from "./facts.ts";
import type { EmailEvidence } from "./facts.ts";

export type ValidationResult = { ok: true; proposal: Proposal } | { ok: false; code: FailureCode };

export interface ValidationInput {
  text: string;
  snapshot: Snapshot;
  reads: ToolRead[];
  /** 약속일이 지났는지 볼 때 쓰는 한국 업무일. 기준일보다 앞서면 기준일을 쓴다. */
  today: string;
}

const CAUSES: Cause[] = ["return", "discount", "promise", "unknown", "conflict"];
const ACTIONS: Action[] = ["review", "draft", "schedule", "none"];
const FIELDS = ["invoiceId", "cause", "evidenceIds", "finding", "missing", "action", "promisedDate"];
const MAX_TEXT = 300;

class Rejection extends Error {
  code: FailureCode;
  constructor(code: FailureCode) {
    super(code);
    this.code = code;
  }
}

export function validate(input: ValidationInput): ValidationResult {
  try {
    checkReads(input.snapshot, input.reads);
    const parsed = parseProposal(input.text);
    checkCitations(parsed, input.snapshot, input.reads);
    const proposal = settleCause(parsed, input.snapshot);
    checkCause(proposal, input.snapshot);
    const today = input.today > input.snapshot.asOf ? input.today : input.snapshot.asOf;
    return { ok: true, proposal: { ...proposal, action: settleAction(proposal, input.snapshot, today) } };
  } catch (error) {
    if (error instanceof Rejection) return { ok: false, code: error.code };
    return { ok: false, code: "INVALID_OUTPUT" };
  }
}

/** 단계별 필수 조회가 모두 성공했는가. 0건은 성공이고 오류는 성공이 아니다. */
function checkReads(snapshot: Snapshot, reads: ToolRead[]): void {
  if (snapshot.stage === "balances") throw new Rejection("MISSING_READS");
  for (const tool of REQUIRED_TOOLS[snapshot.stage]) {
    const own = reads.filter((read) => read.tool === tool);
    if (own.some((read) => read.status !== "error")) continue;
    throw new Rejection(own.length > 0 ? "TOOL_FAILED" : "MISSING_READS");
  }
}

export function parseProposal(text: string): Proposal {
  // 객체 하나를 감싼 코드 블록만 허용한다. 앞뒤에 다른 글이 있으면 JSON.parse가 실패한다.
  const fenced = /^\s*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```\s*$/i.exec(text);
  let value: unknown;
  try {
    value = JSON.parse(fenced ? fenced[1]! : text);
  } catch {
    throw new Rejection("INVALID_OUTPUT");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Rejection("INVALID_OUTPUT");
  const raw = value as Record<string, unknown>;
  const keys = Object.keys(raw);
  if (keys.length !== FIELDS.length || !FIELDS.every((field) => keys.includes(field))) throw new Rejection("INVALID_OUTPUT");

  const { invoiceId, cause, evidenceIds, action, promisedDate } = raw;
  if (typeof invoiceId !== "string" || !CAUSES.includes(cause as Cause) || !ACTIONS.includes(action as Action)
    || !Array.isArray(evidenceIds) || !evidenceIds.every((id) => typeof id === "string" && id !== "")
    || new Set(evidenceIds).size !== evidenceIds.length
    || (promisedDate !== null && !isCalendarDate(promisedDate))) {
    throw new Rejection("INVALID_OUTPUT");
  }
  return {
    invoiceId,
    cause: cause as Cause,
    evidenceIds: evidenceIds as string[],
    finding: sentence(raw.finding),
    missing: sentence(raw.missing),
    action: action as Action,
    promisedDate: promisedDate as string | null,
  };
}

function sentence(value: unknown): string {
  if (typeof value !== "string") throw new Rejection("INVALID_OUTPUT");
  const text = value.trim();
  if (text === "" || [...text].length > MAX_TEXT) throw new Rejection("INVALID_OUTPUT");
  return text;
}

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function checkCitations(proposal: Proposal, snapshot: Snapshot, reads: ToolRead[]): void {
  if (proposal.invoiceId !== snapshot.invoice.id) throw new Rejection("INVALID_CITATION");
  const returned = new Set(reads.filter((read) => read.status !== "error").flatMap((read) => read.ids));
  if (!proposal.evidenceIds.includes(snapshot.invoice.id) || !proposal.evidenceIds.every((id) => returned.has(id))) {
    throw new Rejection("INVALID_CITATION");
  }
  // 날짜는 인용한 메일에 명시된 값과 같아야 한다.
  if (proposal.promisedDate !== null) {
    const stated = citedEmails(proposal, snapshot).map((item) => item.facts.promisedDate);
    if (!stated.includes(proposal.promisedDate)) throw new Rejection("INVALID_CITATION");
  }
}

function citedEmails(proposal: Proposal, snapshot: Snapshot) {
  return emailsOf(snapshot).filter((item) => proposal.evidenceIds.includes(item.id));
}

interface Explanation {
  cause: Cause;
  ids: string[];
  /** 금액이 차액과 정확히 맞는가. 메일의 주장만 있으면 false다. */
  exact: boolean;
}

/** 차액을 설명하는 원인. 서로 다른 원인이 둘 이상이면 근거가 충돌한다. */
function explanations(snapshot: Snapshot): Explanation[] {
  const found: Explanation[] = [];
  const returns = returnsOf(snapshot).filter((item) => isOpenReturn(snapshot, item));
  const single = returns.find((item) => item.facts.approvedWon === snapshot.balanceWon);
  const total = returns.reduce((sum, item) => sum + item.facts.approvedWon, 0);
  if (single) found.push({ cause: "return", ids: [single.id], exact: true });
  else if (returns.length > 0 && total === snapshot.balanceWon) found.push({ cause: "return", ids: returns.map((item) => item.id), exact: true });
  for (const item of contractsOf(snapshot)) {
    // 조건 미달이 확인된 할인은 차액을 설명하지 못한다. 실적 미확인은 후보로 남긴다.
    if (isOpenContract(snapshot, item) && conditionMet(item) !== false && discountWon(snapshot, item) === snapshot.balanceWon) {
      found.push({ cause: "discount", ids: [item.id], exact: true });
    }
  }
  for (const item of emailsOf(snapshot)) {
    const { claims, promisedDate, promisedWon } = item.facts;
    if (claims && claims !== "unknown" && claims !== "conflict") found.push({ cause: claims, ids: [item.id], exact: false });
    else if (promisedDate && promisedWon === snapshot.balanceWon) found.push({ cause: "promise", ids: [item.id], exact: true });
  }
  return found;
}

function settleCause(proposal: Proposal, snapshot: Snapshot): Proposal {
  const found = explanations(snapshot);
  const causes = new Set(found.map((item) => item.cause));
  if (proposal.cause === "conflict") return proposal;
  if (causes.size < 2) {
    // 금액까지 맞는 원인이 하나뿐인데 다른 결론을 냈다면 자료를 놓쳤거나 잘못 읽었다.
    if (found.some((item) => item.exact && item.cause !== proposal.cause)) throw new Rejection("INVALID_CITATION");
    return proposal;
  }
  const cited = new Set(
    found.filter((item) => item.ids.every((id) => proposal.evidenceIds.includes(id))).map((item) => item.cause),
  );
  // 충돌하는 자료 중 하나를 빼고 결론 냈다면 받아들이지 않는다. 빠진 ID를 서버가 채우지도 않는다.
  if (cited.size < causes.size) throw new Rejection("INVALID_CITATION");
  return { ...proposal, cause: "conflict", action: "review" };
}

/** 원인마다 필요한 최소 근거를 인용했는가 */
function checkCause(proposal: Proposal, snapshot: Snapshot): void {
  const cited = (id: string) => proposal.evidenceIds.includes(id);
  switch (proposal.cause) {
    case "return": {
      const items = returnsOf(snapshot).filter((item) => cited(item.id) && isOpenReturn(snapshot, item));
      const total = items.reduce((sum, item) => sum + item.facts.approvedWon, 0);
      if (items.length === 0 || (total !== snapshot.balanceWon
        && !items.some((item) => item.facts.approvedWon === snapshot.balanceWon))) {
        throw new Rejection("INVALID_CITATION");
      }
      return;
    }
    case "discount":
      // 조건 충족 여부는 담당자가 확인한다. 여기서는 유효 기간과 금액만 본다.
      if (!contractsOf(snapshot).some((item) => cited(item.id) && isOpenContract(snapshot, item)
        && discountWon(snapshot, item) === snapshot.balanceWon)) {
        throw new Rejection("INVALID_CITATION");
      }
      return;
    case "promise":
      checkPromise(proposal, snapshot);
      return;
    case "conflict":
      if (!citesDifferentCauses(proposal, snapshot)) throw new Rejection("INVALID_CITATION");
      return;
    case "unknown":
      return;
  }
}

/**
 * 입금 약속으로 볼 수 있는 메일인가. 분류값이 없는 메일은 낱말로 추측하지 않고 약속일 수 있다고 본다.
 * 날짜 없는 약속은 담당자 검토로만 이어지고, 날짜 있는 약속 뒤에 온 이런 메일은 일정을 검토로 낮춘다.
 */
function isPromise(item: EmailEvidence): boolean {
  const { claims } = item.facts;
  return !claims || claims === "promise";
}

/** 가장 늦게 받은 날짜 있는 약속들. 같은 날 받은 메일은 순서를 알 수 없어 함께 돌려준다. */
function latestDated(snapshot: Snapshot): EmailEvidence[] {
  const dated = emailsOf(snapshot).filter((item) => isPromise(item) && item.facts.promisedDate);
  const last = dated.reduce((day, item) => (item.knownOn > day ? item.knownOn : day), "");
  return dated.filter((item) => item.knownOn === last);
}

function checkPromise(proposal: Proposal, snapshot: Snapshot): void {
  const cited = citedEmails(proposal, snapshot).filter(isPromise);
  if (cited.length === 0) throw new Rejection("INVALID_CITATION");
  if (proposal.promisedDate === null) return;
  // 뒤에 온 메일이 날짜를 바꿨다면 앞의 날짜는 더 이상 약속이 아니다. 같은 날짜를 다시 알렸다면 어느 메일을 인용해도 된다.
  const states = (item: EmailEvidence) => item.facts.promisedDate === proposal.promisedDate;
  if (!cited.some(states) || !latestDated(snapshot).some(states)) {
    throw new Rejection("INVALID_CITATION");
  }
}

/** 최근 약속의 날짜가 하나로 정해지는가 */
function isSettledPromise(snapshot: Snapshot): boolean {
  const latest = latestDated(snapshot);
  return new Set(latest.map((item) => item.facts.promisedDate)).size === 1
    && !emailsOf(snapshot).some((item) => isPromise(item) && !item.facts.promisedDate && item.knownOn > latest[0]!.knownOn);
}

/**
 * 인용한 문서들이 서로 다른 원인을 가리키는가. 청구서와 입금은 세지 않는다.
 * 분류값이 없는 메일은 본문에 다른 설명이 있을 수 있어 다른 원인으로 본다. 결과는 담당자 검토뿐이다.
 */
function citesDifferentCauses(proposal: Proposal, snapshot: Snapshot): boolean {
  const pointed = visibleEvidence(snapshot).filter((item) => proposal.evidenceIds.includes(item.id)
    && postedAdjustmentIds(snapshot, item.id).length === 0).map((item): Cause => {
    if (item.kind === "return") return "return";
    if (item.kind === "contract") return "discount";
    const { claims, promisedDate, promisedWon } = item.facts;
    return claims || (promisedDate || promisedWon ? "promise" : "unknown");
  });
  return new Set(pointed).size >= 2;
}

function settleAction(proposal: Proposal, snapshot: Snapshot, today: string): Action {
  const { cause, action, promisedDate } = proposal;
  switch (cause) {
    case "return":
    case "discount":
    case "conflict":
      if (action !== "review") throw new Rejection("INVALID_ACTION");
      return "review";
    case "promise":
      if (action !== "schedule" && action !== "review") throw new Rejection("INVALID_ACTION");
      // 이미 지났거나 날짜가 없거나 엇갈리는 약속은 일정으로 만들지 않는다.
      return action === "schedule" && promisedDate !== null && promisedDate >= today && isSettledPromise(snapshot) ? "schedule" : "review";
    case "unknown": {
      if (action === "schedule") throw new Rejection("INVALID_ACTION");
      if (snapshot.stage === "evidence") return "none"; // 아직 메일을 보지 않았다.
      if (action === "none") throw new Rejection("INVALID_ACTION");
      // 설명이 될 수 있는 자료가 남아 있으면 외부 문의보다 내부 검토가 먼저다.
      const leftover = visibleEvidence(snapshot).some((item) => postedAdjustmentIds(snapshot, item.id).length === 0);
      return leftover ? "review" : action;
    }
  }
}
