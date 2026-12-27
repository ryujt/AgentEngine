// 확정된 거래로 잔액을 계산하고 조사용 스냅샷을 만든다. 거래를 바꾸지 않는다.
import type { Db, Snapshot, SnapshotEvidence, Stage } from "../contracts.ts";

interface BalanceRow {
  invoice_id: string; customer_id: string; name: string; issued_on: string; due_on: string; revision: number;
  invoiced_won: number; paid_won: number; posted_won: number; balance_won: number;
}

// 입금과 조정을 청구서별로 먼저 합산한 뒤 결합한다. 바로 조인하면 금액이 중복된다.
const balanceSql = (condition: string) => `
WITH params(month_start, as_of) AS (
  VALUES (?, ?)
), paid AS (
  SELECT invoice_id, sum(amount_won) AS paid_won
  FROM payments, params WHERE paid_on <= as_of GROUP BY invoice_id
), posted AS (
  SELECT invoice_id, sum(amount_won) AS posted_won
  FROM adjustments, params WHERE posted_on <= as_of GROUP BY invoice_id
), ledger AS (
  SELECT i.id AS invoice_id, c.id AS customer_id, c.name, i.issued_on, i.due_on, i.revision,
         i.amount_won AS invoiced_won,
         coalesce(p.paid_won,0) AS paid_won,
         coalesce(a.posted_won,0) AS posted_won,
         i.amount_won - coalesce(p.paid_won,0) - coalesce(a.posted_won,0) AS balance_won
  FROM invoices i
  JOIN customers c ON c.id=i.customer_id
  CROSS JOIN params
  LEFT JOIN paid p ON p.invoice_id=i.id
  LEFT JOIN posted a ON a.invoice_id=i.id
  WHERE ${condition}
)
SELECT * FROM ledger`;

const PERIOD_SQL = `${balanceSql("i.due_on BETWEEN month_start AND as_of")} WHERE balance_won > 0 ORDER BY due_on, invoice_id`;
// 재확인에는 납기 월 조건과 양수 조건이 없다. 다음 달에도 완납과 초과 입금을 구분한다.
const INVOICE_SQL = balanceSql("i.id = ?");

const STAGE_KINDS: Record<Stage, SnapshotEvidence["kind"][]> = {
  balances: [],
  evidence: ["return", "contract"],
  followup: ["return", "contract", "email"],
};

export interface Ledger {
  /** 납기가 해당 월 1일부터 기준일까지인 청구서 중 순잔액이 양수인 건의 사본. */
  snapshot(asOf: string, stage: Stage): Snapshot[];
  /** 해당 날짜까지의 청구서 순잔액. 음수는 초과 입금이다. */
  currentBalance(invoiceId: string, asOf: string): number;
  revision(invoiceId: string): number;
  /** 자료가 바뀌었음을 표시하고 새 버전을 돌려준다. 호출하는 쪽의 트랜잭션 안에서 쓴다. */
  bumpRevision(invoiceId: string): number;
  /** 조사 뒤에 자료가 바뀌었거나, 기준일에 가려진 자료가 오늘은 보이는가. */
  changedSince(source: InvestigatedSource, today: string): boolean;
}
export interface InvestigatedSource { invoiceId: string; revision: number; balanceWon: number; asOf: string }

export function createLedger(db: Db): Ledger {
  function snapshot(asOf: string, stage: Stage): Snapshot[] {
    const rows = db.prepare(PERIOD_SQL).all(`${asOf.slice(0, 8)}01`, asOf) as unknown as BalanceRow[];
    return rows.map((row) => ({
      asOf,
      stage,
      customer: { id: row.customer_id, name: row.name },
      invoice: {
        id: row.invoice_id, issuedOn: row.issued_on, dueOn: row.due_on,
        amountWon: row.invoiced_won, revision: row.revision,
      },
      payments: db.prepare(
        "SELECT id, paid_on AS paidOn, amount_won AS amountWon FROM payments WHERE invoice_id=? AND paid_on<=? ORDER BY paid_on, id",
      ).all(row.invoice_id, asOf).map((item) => ({ ...item })) as Snapshot["payments"],
      adjustments: db.prepare(
        "SELECT id, evidence_id AS evidenceId, posted_on AS postedOn, amount_won AS amountWon FROM adjustments WHERE invoice_id=? AND posted_on<=? ORDER BY posted_on, id",
      ).all(row.invoice_id, asOf).map((item) => ({ ...item })) as Snapshot["adjustments"],
      evidence: evidenceOf(row.invoice_id, asOf, stage),
      invoicedWon: row.invoiced_won,
      paidWon: row.paid_won,
      postedWon: row.posted_won,
      balanceWon: row.balance_won,
    }));
  }

  function evidenceOf(invoiceId: string, asOf: string, stage: Stage): SnapshotEvidence[] {
    const kinds = STAGE_KINDS[stage];
    const rows = db.prepare(
      "SELECT id, kind, known_on, excerpt, facts_json FROM evidence WHERE invoice_id=? AND known_on<=? ORDER BY known_on, id",
    ).all(invoiceId, asOf) as { id: string; kind: SnapshotEvidence["kind"]; known_on: string; excerpt: string; facts_json: string }[];
    return rows.filter((row) => kinds.includes(row.kind)).map((row) => ({
      id: row.id, kind: row.kind, knownOn: row.known_on, excerpt: row.excerpt, facts: JSON.parse(row.facts_json),
    }) as SnapshotEvidence);
  }

  function currentBalance(invoiceId: string, asOf: string): number {
    const row = db.prepare(INVOICE_SQL).get(asOf, asOf, invoiceId) as BalanceRow | undefined;
    if (!row) throw new Error("청구서를 찾을 수 없습니다.");
    return row.balance_won;
  }

  function revision(invoiceId: string): number {
    const row = db.prepare("SELECT revision FROM invoices WHERE id=?").get(invoiceId) as { revision: number } | undefined;
    if (!row) throw new Error("청구서를 찾을 수 없습니다.");
    return row.revision;
  }

  function changedSince(source: InvestigatedSource, today: string): boolean {
    return revision(source.invoiceId) !== source.revision ||
      currentBalance(source.invoiceId, today) !== source.balanceWon ||
      db.prepare("SELECT 1 FROM evidence WHERE invoice_id=? AND known_on>? AND known_on<=? LIMIT 1")
        .get(source.invoiceId, source.asOf, today) !== undefined;
  }

  return { snapshot, currentBalance, revision, bumpRevision: (invoiceId) => bumpRevision(db, invoiceId), changedSince };
}

export function bumpRevision(db: Db, invoiceId: string): number {
  const row = db.prepare("UPDATE invoices SET revision=revision+1 WHERE id=? RETURNING revision").get(invoiceId) as { revision: number };
  return row.revision;
}

/** JavaScript 안전 정수를 넘으면 틀린 합계를 보내지 않고 멈춘다. */
export function sumWon(values: number[]): number {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (!Number.isSafeInteger(total)) throw new Error("합계가 안전한 정수 범위를 넘었습니다.");
  return total;
}
