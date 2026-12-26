// 조회 도구 다섯 개. 시도의 스냅샷만 읽으며 DB, 파일, 네트워크에 접근하지 않는다.
import { REQUIRED_TOOLS } from "../contracts.ts";
import type { Snapshot, ToolName, ToolRead } from "../contracts.ts";
import {
  conditionMet, contractsOf, discountWon, emailsOf, postedAdjustmentIds, returnsOf,
} from "./facts.ts";
import { MAX_TOOL_CALLS } from "./scopes.ts";
import type { Scope, ScopeRegistry } from "./scopes.ts";

export const MCP_SERVER_NAME = "receivables";
export const TOOL_NAMES: ToolName[] = REQUIRED_TOOLS.followup;

const MAX_ITEMS = 50;
const MAX_RESULT_BYTES = 32 * 1024;

const DESCRIPTIONS: Record<ToolName, string> = {
  get_invoices: "현재 조사 건의 청구 내역과 장부 잔액을 조회한다.",
  get_payments: "현재 조사 건에 배정된 입금을 조회한다.",
  get_returns: "현재 조사 건의 반품 승인 내역과 장부 반영 여부를 조회한다.",
  get_contract: "현재 조사 건에 적용되는 계약의 할인 조건과 충족 확인 여부를 조회한다.",
  search_emails: "현재 조사 건에 연결된 메일을 조회한다. followup 단계에서만 쓸 수 있다.",
};

/** 조회 주석이 없으면 엔진이 승인 대상으로 보고 호출하지 않는다(AR-DESIGN-01 C3). */
export const TOOL_DEFINITIONS = TOOL_NAMES.map((name) => ({
  name,
  description: DESCRIPTIONS[name],
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    type: "object",
    properties: { scopeId: { type: "string", description: "요청에 적힌 scopeId 값 그대로" } },
    required: ["scopeId"],
    additionalProperties: false,
  },
}));

export type ToolErrorCode =
  | "INVALID_ARGUMENTS" | "SCOPE_EXPIRED" | "TOOL_NOT_ALLOWED" | "TOOL_BUDGET_EXCEEDED"
  | "RESULT_TOO_LARGE" | "SOURCE_UNAVAILABLE";

const ERROR_MESSAGES: Record<ToolErrorCode, string> = {
  INVALID_ARGUMENTS: "scopeId 하나만 문자열로 보내야 합니다.",
  SCOPE_EXPIRED: "조회 범위가 없거나 끝났습니다.",
  TOOL_NOT_ALLOWED: "이 조사 단계에서는 쓸 수 없는 도구입니다.",
  TOOL_BUDGET_EXCEEDED: "조회 횟수 한도를 넘었습니다.",
  RESULT_TOO_LARGE: "자료가 많아 모두 조회하지 못했습니다.",
  SOURCE_UNAVAILABLE: "자료를 읽지 못했습니다.",
};

export interface ToolOutput {
  content: { type: "text"; text: string }[];
  isError: boolean;
}

function failure(code: ToolErrorCode): ToolOutput {
  const text = JSON.stringify({ error: { code, message: ERROR_MESSAGES[code] } });
  return { content: [{ type: "text", text }], isError: true };
}

/** 메일 주소와 전화번호를 가린다. 날짜와 금액은 그대로 둔다. */
export function maskContacts(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[메일 주소]")
    .replace(/(?<!\d)(?:\+82[-. ]?|0)\d{1,2}[-. ]?\d{3,4}[-. ]?\d{4}(?!\d)/g, "[전화번호]");
}

interface Row { ids: string[]; item: Record<string, unknown> }

function read(tool: ToolName, snapshot: Snapshot): Row[] {
  switch (tool) {
    case "get_invoices":
      return [{
        ids: [snapshot.invoice.id, ...snapshot.adjustments.map((item) => item.id)],
        item: {
          id: snapshot.invoice.id,
          customer: snapshot.customer.name,
          issuedOn: snapshot.invoice.issuedOn,
          dueOn: snapshot.invoice.dueOn,
          invoicedWon: snapshot.invoicedWon,
          paidWon: snapshot.paidWon,
          postedWon: snapshot.postedWon,
          balanceWon: snapshot.balanceWon,
          adjustments: snapshot.adjustments,
        },
      }];
    case "get_payments":
      return snapshot.payments.map((item) => ({ ids: [item.id], item: { ...item } }));
    case "get_returns":
      return returnsOf(snapshot).map((item) => ({
        ids: [item.id],
        item: {
          id: item.id,
          approvedOn: item.knownOn,
          status: item.facts.status,
          approvedWon: item.facts.approvedWon,
          postedAdjustmentIds: postedAdjustmentIds(snapshot, item.id),
          excerpt: maskContacts(item.excerpt),
        },
      }));
    case "get_contract":
      return contractsOf(snapshot).map((item) => ({
        ids: [item.id],
        item: {
          id: item.id,
          knownOn: item.knownOn,
          validThrough: item.facts.validThrough,
          minUnits: item.facts.minUnits,
          actualUnits: item.facts.actualUnits,
          conditionMet: conditionMet(item),
          rateBps: item.facts.rateBps,
          discountWonIfMet: discountWon(snapshot, item),
          postedAdjustmentIds: postedAdjustmentIds(snapshot, item.id),
          excerpt: maskContacts(item.excerpt),
        },
      }));
    case "search_emails":
      // facts.claims는 서버의 분류라서 모델에게 알려 주지 않는다.
      return emailsOf(snapshot).map((item) => ({
        ids: [item.id],
        item: {
          id: item.id,
          receivedOn: item.knownOn,
          excerpt: maskContacts(item.excerpt),
          statedDate: item.facts.promisedDate ?? null,
          statedWon: item.facts.promisedWon ?? null,
        },
      }));
  }
}

export function callTool(scopes: ScopeRegistry, tool: ToolName, args: unknown): ToolOutput {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return failure("INVALID_ARGUMENTS");
  const scopeId = (args as Record<string, unknown>).scopeId;
  const scope = typeof scopeId === "string" ? scopes.find(scopeId) : null;
  if (Object.keys(args).length !== 1 || typeof scopeId !== "string") {
    // 범위를 알 수 있으면 잘못된 호출도 횟수에 넣는다.
    return scope ? record(scope, tool, [], "INVALID_ARGUMENTS") : failure("INVALID_ARGUMENTS");
  }
  if (!scope) return failure("SCOPE_EXPIRED");

  const { snapshot } = scope;
  if (snapshot.stage === "balances" || !REQUIRED_TOOLS[snapshot.stage].includes(tool)) {
    return record(scope, tool, [], "TOOL_NOT_ALLOWED");
  }
  const rows = read(tool, snapshot);
  const body = JSON.stringify({ invoiceId: snapshot.invoice.id, items: rows.map((row) => row.item), complete: true });
  if (rows.length > MAX_ITEMS || Buffer.byteLength(body) > MAX_RESULT_BYTES) {
    return record(scope, tool, [], "RESULT_TOO_LARGE");
  }
  return record(scope, tool, rows.flatMap((row) => row.ids), null, body);
}

/** 횟수를 확인하고 기록을 남긴 뒤에만 자료를 돌려준다. 기록하지 못한 자료는 근거가 될 수 없다. */
function record(scope: Scope, tool: ToolName, ids: string[], error: ToolErrorCode | null, body = ""): ToolOutput {
  if (scope.calls >= MAX_TOOL_CALLS) {
    scope.onFatal("TOOL_BUDGET");
    return failure("TOOL_BUDGET_EXCEEDED");
  }
  scope.calls += 1;
  const entry: ToolRead = {
    seq: scope.calls, tool, ids, status: error ? "error" : ids.length === 0 ? "empty" : "ok",
  };
  try {
    scope.onToolRead({ ...entry, ids: [...ids] });
  } catch {
    scope.onFatal("TOOL_FAILED");
    return failure("SOURCE_UNAVAILABLE");
  }
  scope.reads.push(entry);
  return error ? failure(error) : { content: [{ type: "text", text: body }], isError: false };
}
