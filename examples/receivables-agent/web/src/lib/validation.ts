// 서버의 입력 규칙을 화면에서도 확인한다. 최종 판단은 서버가 한다.
import type { DecisionPayload } from "../../../server/src/contracts.ts";
import { addDays, isoToKstLocal, kstLocalToIso } from "./kst.ts";
import { monthDay } from "./format.ts";

export type Form = "review" | "draft" | "schedule" | "reject";
export type Fields = { note?: string; subject?: string; body?: string; reason?: string; dueAt?: string };
export type FieldName = keyof Fields;
export type Validated =
  | { ok: true; payload: DecisionPayload }
  | { ok: false; field: FieldName; message: string };

const RULES: Record<"note" | "subject" | "body" | "reason", [number, string, string]> = {
  note: [500, "확인 내용을 입력해 주세요.", "확인 내용은 500자까지 입력할 수 있습니다."],
  subject: [100, "제목을 입력해 주세요.", "제목은 100자까지 입력할 수 있습니다."],
  body: [2000, "본문을 입력해 주세요.", "본문은 2,000자까지 입력할 수 있습니다."],
  reason: [500, "반려 사유를 입력해 주세요.", "반려 사유는 500자까지 입력할 수 있습니다."],
};

export function validateDecision(form: Form, fields: Fields, context: { promisedDate: string | null; nowMs: number }): Validated {
  if (form === "schedule") {
    const iso = kstLocalToIso(fields.dueAt ?? "");
    const fail = (message: string): Validated => ({ ok: false, field: "dueAt", message });
    if (!iso) return fail("확인 일시를 선택해 주세요.");
    const day = isoToKstLocal(iso).slice(0, 10);
    if (context.promisedDate && day <= context.promisedDate) {
      return fail(`약속일인 ${monthDay(context.promisedDate)}이 지난 ${monthDay(addDays(context.promisedDate, 1))} 이후를 선택해 주세요.`);
    }
    if (Date.parse(iso) <= context.nowMs) return fail("지금보다 뒤의 일시를 선택해 주세요.");
    return { ok: true, payload: { dueAt: iso } };
  }
  const names = form === "draft" ? (["subject", "body"] as const) : form === "review" ? (["note"] as const) : (["reason"] as const);
  const values: Record<string, string> = {};
  for (const name of names) {
    const value = (fields[name] ?? "").trim();
    const [max, empty, long] = RULES[name];
    if (!value) return { ok: false, field: name, message: empty };
    if (value.length > max) return { ok: false, field: name, message: long };
    values[name] = value;
  }
  return { ok: true, payload: values as unknown as DecisionPayload };
}

export function validateAsOf(asOf: string, today: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || !kstLocalToIso(`${asOf}T00:00`)) return "기준일을 선택해 주세요.";
  if (asOf > today) return "기준일은 오늘 이후일 수 없습니다.";
  return null;
}
