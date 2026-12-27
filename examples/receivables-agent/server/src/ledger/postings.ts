// 운영자의 가상 자료 적재. 자료 추가와 청구서 버전 증가를 한 트랜잭션에 묶는다.
import type { Cause, Db } from "../contracts.ts";
import { transaction } from "../db.ts";
import { isCalendarDate } from "./dates.ts";
import { bumpRevision } from "./ledger.ts";

export class FixtureError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface PaymentInput {
  invoiceId: string; amountWon: number; paidOn: string;
  id?: string; bankRef?: string;
  /** 은행 거래의 전체 수령액. 새 거래에서 생략하면 배정액과 같다. */
  receivedWon?: number;
}
export interface AdjustmentInput { invoiceId: string; evidenceId: string; amountWon: number; postedOn: string; id?: string }
export interface EmailInput {
  invoiceId: string; id: string; knownOn: string; excerpt: string;
  promisedDate?: string | null; promisedWon?: number | null; claims?: Cause | null;
  /** 같은 ID의 메일 내용을 정정한다. */
  replace?: boolean;
}
export interface PostingResult { id: string; invoiceId: string; revision: number }

const CAUSES: readonly string[] = ["return", "discount", "promise", "unknown", "conflict"];

export function addPayment(db: Db, input: PaymentInput): PostingResult {
  requireWon(input.amountWon, "입금액");
  requireDate(input.paidOn, "입금일");
  if (input.receivedWon !== undefined) requireWon(input.receivedWon, "수령액");
  return transaction(db, () => {
    requireInvoice(db, input.invoiceId);
    const id = input.id ?? nextId(db, "payments", "P-NEW-");
    const bankRef = input.bankRef ?? `B-${id}`;
    requireText(id, "입금 ID", 100);
    requireText(bankRef, "은행 거래 번호", 100);
    if (db.prepare("SELECT 1 FROM payments WHERE id=? OR (bank_ref=? AND invoice_id=?)").get(id, bankRef, input.invoiceId)) {
      throw new FixtureError("DUPLICATE", "이미 반영한 입금입니다.");
    }
    const { allocated } = db.prepare("SELECT coalesce(sum(amount_won),0) AS allocated FROM payments WHERE bank_ref=?")
      .get(bankRef) as { allocated: number };
    const receipt = db.prepare("SELECT received_won FROM bank_receipts WHERE bank_ref=?").get(bankRef) as { received_won: number } | undefined;
    const known = receipt?.received_won ?? (allocated > 0 ? allocated : undefined);
    if (known !== undefined && input.receivedWon !== undefined && known !== input.receivedWon) {
      throw new FixtureError("RECEIPT_MISMATCH", "이미 등록된 수령액과 다릅니다.");
    }
    const received = known ?? input.receivedWon ?? input.amountWon;
    if (allocated + input.amountWon > received) {
      throw new FixtureError("OVER_ALLOCATED", "배정 합계가 은행 수령액보다 큽니다.");
    }
    if (!receipt) db.prepare("INSERT INTO bank_receipts (bank_ref, received_won) VALUES (?,?)").run(bankRef, received);
    db.prepare("INSERT INTO payments (id, bank_ref, invoice_id, paid_on, amount_won) VALUES (?,?,?,?,?)")
      .run(id, bankRef, input.invoiceId, input.paidOn, input.amountWon);
    return bump(db, input.invoiceId, id);
  });
}

export function postAdjustment(db: Db, input: AdjustmentInput): PostingResult {
  requireWon(input.amountWon, "조정액");
  requireDate(input.postedOn, "반영일");
  return transaction(db, () => {
    requireInvoice(db, input.invoiceId);
    const evidence = db.prepare("SELECT invoice_id, kind, known_on, facts_json FROM evidence WHERE id=?").get(input.evidenceId) as
      { invoice_id: string; kind: string; known_on: string; facts_json: string } | undefined;
    if (!evidence || evidence.invoice_id !== input.invoiceId) {
      throw new FixtureError("EVIDENCE_MISMATCH", "이 청구서에 연결된 증빙이 아닙니다.");
    }
    if (evidence.kind === "email") throw new FixtureError("EVIDENCE_KIND", "메일만으로 장부를 조정할 수 없습니다.");
    const id = input.id ?? `ADJ-${input.evidenceId}`;
    requireText(id, "조정 ID", 100);
    if (db.prepare("SELECT 1 FROM adjustments WHERE id=? OR evidence_id=?").get(id, input.evidenceId)) {
      throw new FixtureError("DUPLICATE", "이미 반영한 조정입니다.");
    }
    if (input.postedOn < evidence.known_on) throw new FixtureError("INVALID_DATE", "반영일이 증빙 확인일보다 빠릅니다.");
    const facts = JSON.parse(evidence.facts_json) as { approvedWon?: number; status?: string };
    if (evidence.kind === "return" && (facts.status !== "approved" || input.amountWon > (facts.approvedWon ?? 0))) {
      throw new FixtureError("NOT_APPROVED", "승인된 반품 금액을 넘는 조정입니다.");
    }
    db.prepare("INSERT INTO adjustments (id, invoice_id, evidence_id, posted_on, amount_won) VALUES (?,?,?,?,?)")
      .run(id, input.invoiceId, input.evidenceId, input.postedOn, input.amountWon);
    return bump(db, input.invoiceId, id);
  });
}

export function addEmail(db: Db, input: EmailInput): PostingResult {
  requireText(input.id, "메일 ID", 100);
  requireText(input.excerpt, "메일 발췌", 2000);
  requireDate(input.knownOn, "수신일");
  if (input.promisedDate != null) requireDate(input.promisedDate, "입금 예정일");
  if (input.promisedWon != null) requireWon(input.promisedWon, "입금 예정액");
  if (input.claims != null && !CAUSES.includes(input.claims)) throw new FixtureError("INVALID_CLAIM", "지원하지 않는 원인입니다.");
  const facts = JSON.stringify({
    promisedDate: input.promisedDate ?? null, promisedWon: input.promisedWon ?? null, claims: input.claims ?? null,
  });
  return transaction(db, () => {
    requireInvoice(db, input.invoiceId);
    const existing = db.prepare("SELECT invoice_id, kind FROM evidence WHERE id=?").get(input.id) as
      { invoice_id: string; kind: string } | undefined;
    if (input.replace) {
      if (!existing || existing.kind !== "email" || existing.invoice_id !== input.invoiceId) {
        throw new FixtureError("EVIDENCE_MISMATCH", "이 청구서에서 바꿀 메일을 찾을 수 없습니다.");
      }
      db.prepare("UPDATE evidence SET known_on=?, excerpt=?, facts_json=? WHERE id=?")
        .run(input.knownOn, input.excerpt.trim(), facts, input.id);
    } else {
      if (existing) throw new FixtureError("DUPLICATE", "이미 등록한 자료 ID입니다.");
      db.prepare("INSERT INTO evidence (id, invoice_id, kind, known_on, excerpt, facts_json) VALUES (?,?,'email',?,?,?)")
        .run(input.id, input.invoiceId, input.knownOn, input.excerpt.trim(), facts);
    }
    return bump(db, input.invoiceId, input.id);
  });
}

function bump(db: Db, invoiceId: string, id: string): PostingResult {
  return { id, invoiceId, revision: bumpRevision(db, invoiceId) };
}

function nextId(db: Db, table: "payments", prefix: string): string {
  for (let number = 1; ; number += 1) {
    const id = `${prefix}${number}`;
    if (!db.prepare(`SELECT 1 FROM ${table} WHERE id=?`).get(id)) return id;
  }
}

function requireInvoice(db: Db, invoiceId: string): void {
  if (!db.prepare("SELECT 1 FROM invoices WHERE id=?").get(invoiceId)) {
    throw new FixtureError("NOT_FOUND", "청구서를 찾을 수 없습니다.");
  }
}
function requireWon(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) throw new FixtureError("INVALID_AMOUNT", `${label}은 1원 이상의 정수여야 합니다.`);
}
function requireDate(value: string, label: string): void {
  if (!isCalendarDate(value)) throw new FixtureError("INVALID_DATE", `${label}은 YYYY-MM-DD 형식의 실제 날짜여야 합니다.`);
}
function requireText(value: string, label: string, max: number): void {
  if (value.trim() === "" || value.length > max) throw new FixtureError("INVALID_TEXT", `${label}은 1~${max}자로 입력하세요.`);
}
