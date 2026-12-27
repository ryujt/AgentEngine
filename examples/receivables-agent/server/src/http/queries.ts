// 화면이 읽는 응답을 만든다. 상태를 바꾸지 않는다.
import {
  ApiError, type Action, type CaseResponse, type CaseRow, type CaseStatus, type Clock, type Db, type DecisionPayload,
  type DecisionView, type FollowupStatus, type FollowupView, type LatestRunResponse, type OpenFollowup, type Principal,
  type Proposal, type RunResponse, type RunStatus, type Snapshot, type Stage,
} from "../contracts.ts";
import { maskContacts } from "../agent/tools.ts";
import { readTransaction } from "../db.ts";
import { kstDate } from "../ledger/dates.ts";
import { sumWon, type Ledger } from "../ledger/ledger.ts";
import { defaultsFor, isDecidable } from "../review/rules.ts";
import { progressOf, readsOf } from "../runs/service.ts";

interface RunRow { id: string; as_of: string; stage: Stage; status: RunStatus; created_at: string; finished_at: string | null }
interface CaseRecord {
  id: string; run_id: string; invoice_id: string; source_revision: number; snapshot_json: string; balance_won: number;
  status: CaseStatus; version: number;
}
interface DecisionRecord {
  id: string; case_id: string; run_id: string; outcome: "approve" | "reject"; action: Exclude<Action, "none">;
  payload_json: string; decided_at: string; actor_id: string;
}
interface CaseDetails {
  row: CaseRow; snapshot: Snapshot; proposal: Proposal | null; attemptId: string | null; decision: DecisionRecord | null;
}

/** 화면에는 연락처를 가려 보낸다. 저장한 사본은 바꾸지 않는다. */
function maskSnapshot(snapshot: Snapshot): Snapshot {
  return { ...snapshot, evidence: snapshot.evidence.map((item) => ({ ...item, excerpt: maskContacts(item.excerpt) })) };
}

export interface Queries {
  latest(): LatestRunResponse;
  run(runId: string): RunResponse;
  caseOf(runId: string, caseId: string, viewer: Principal): CaseResponse;
}

export function createQueries(options: { db: Db; clock: Clock; ledger: Ledger; userName(id: string): string }): Queries {
  const { db, clock, ledger, userName } = options;

  function openFollowups(): OpenFollowup[] {
    const now = clock.now().getTime();
    const rows = db.prepare(
      `SELECT f.id, f.invoice_id AS invoiceId, u.name AS customer, f.due_at AS dueAt, f.version, c.run_id AS runId, c.id AS caseId
       FROM followups f JOIN decisions d ON d.id=f.decision_id JOIN cases c ON c.id=d.case_id
       JOIN invoices i ON i.id=f.invoice_id JOIN customers u ON u.id=i.customer_id
       WHERE f.status='open' ORDER BY f.due_at, f.id`,
    ).all() as unknown as Omit<OpenFollowup, "due">[];
    return rows.map((row) => ({ ...row, due: Date.parse(row.dueAt) <= now }));
  }

  function findRun(runId: string): RunRow {
    const run = db.prepare("SELECT id, as_of, stage, status, created_at, finished_at FROM runs WHERE id=?").get(runId) as RunRow | undefined;
    if (!run) throw new ApiError(404, "RUN_NOT_FOUND", "조사를 찾을 수 없습니다.");
    return run;
  }

  /** 자기 결정을 먼저 찾고, 없으면 같은 자료 버전을 승인한 다른 조사를 찾는다. */
  function decisionOf(record: CaseRecord): DecisionRecord | null {
    return (db.prepare(
      `SELECT d.id, d.case_id, c.run_id, d.outcome, d.action, d.payload_json, d.decided_at, d.actor_id
       FROM decisions d JOIN cases c ON c.id=d.case_id
       WHERE d.case_id=? OR (d.invoice_id=? AND d.source_revision=? AND d.outcome='approve')
       ORDER BY d.case_id=? DESC LIMIT 1`,
    ).get(record.id, record.invoice_id, record.source_revision, record.id) as DecisionRecord | undefined) ?? null;
  }

  function details(record: CaseRecord, today: string): CaseDetails {
    const snapshot = JSON.parse(record.snapshot_json) as Snapshot;
    const attempt = db.prepare("SELECT id, error_code, result_json FROM attempts WHERE case_id=? ORDER BY attempt_no DESC LIMIT 1")
      .get(record.id) as { id: string; error_code: string | null; result_json: string | null } | undefined;
    const proposal = record.status === "ready" && attempt?.result_json ? JSON.parse(attempt.result_json) as Proposal : null;
    const decision = decisionOf(record);
    const sourceChanged = ledger.changedSince({
      invoiceId: record.invoice_id, revision: record.source_revision, balanceWon: record.balance_won, asOf: snapshot.asOf,
    }, today);
    return {
      snapshot, proposal, decision, attemptId: attempt?.id ?? null,
      row: {
        caseId: record.id, invoiceId: record.invoice_id, customer: snapshot.customer.name,
        // 납기 당일은 연체가 아니다.
        dueOn: snapshot.invoice.dueOn, overdue: snapshot.invoice.dueOn < snapshot.asOf,
        invoicedWon: snapshot.invoicedWon, paidWon: snapshot.paidWon, postedWon: snapshot.postedWon, balanceWon: snapshot.balanceWon,
        status: record.status, cause: proposal?.cause ?? null, action: proposal?.action ?? null,
        finding: proposal?.finding ?? null, missing: proposal?.missing ?? null, evidenceIds: proposal?.evidenceIds ?? [],
        errorCode: record.status === "failed" || record.status === "stale" ? attempt?.error_code ?? "WORKER_INTERRUPTED" : null,
        sourceChanged, version: record.version,
        decision: decision && { outcome: decision.outcome, action: decision.action },
      },
    };
  }

  const CASE_COLUMNS = "id, run_id, invoice_id, source_revision, snapshot_json, balance_won, status, version";

  function run(runId: string): RunResponse {
    const found = findRun(runId);
    const today = kstDate(clock.now());
    const rows = (db.prepare(`SELECT ${CASE_COLUMNS} FROM cases WHERE run_id=? ORDER BY rowid`).all(runId) as unknown as CaseRecord[])
      .map((record) => details(record, today).row);
    const total = (key: "invoicedWon" | "paidWon" | "postedWon" | "balanceWon") => sumWon(rows.map((row) => row[key]));
    return {
      runId: found.id, status: found.status, asOf: found.as_of, stage: found.stage,
      createdAt: found.created_at, finishedAt: found.finished_at,
      progress: progressOf(db, runId),
      totals: { invoicedWon: total("invoicedWon"), paidWon: total("paidWon"), postedWon: total("postedWon"), balanceWon: total("balanceWon") },
      cases: rows,
      openFollowups: openFollowups(),
    };
  }

  function caseOf(runId: string, caseId: string, viewer: Principal): CaseResponse {
    const found = findRun(runId);
    const record = db.prepare(`SELECT ${CASE_COLUMNS} FROM cases WHERE id=? AND run_id=?`).get(caseId, runId) as CaseRecord | undefined;
    if (!record) throw new ApiError(404, "CASE_NOT_FOUND", "조사 건을 찾을 수 없습니다.");
    const { row, snapshot, proposal, attemptId, decision } = details(record, kstDate(clock.now()));
    const canDecide = viewer.role === "manager" && (found.status === "completed" || found.status === "partial") &&
      !row.sourceChanged && !decision && proposal !== null && isDecidable(snapshot, proposal);
    return {
      ...row, runId, runStatus: found.status, asOf: found.as_of, stage: found.stage, snapshot: maskSnapshot(snapshot),
      reads: attemptId ? readsOf(db, attemptId) : [],
      defaults: canDecide ? defaultsFor(snapshot, proposal) : null,
      promisedDate: proposal?.promisedDate ?? null,
      // 자기 일정은 followup에 있다. 다른 건의 일정만 새 승인을 막는다.
      blockingFollowup: proposal?.action === "schedule"
        ? openFollowups().find((item) => item.invoiceId === row.invoiceId && item.caseId !== caseId) ?? null : null,
      canDecide,
      decision: decision && decisionView(decision, caseId),
      followup: decision && followupOf(decision.id),
    };
  }

  function decisionView(decision: DecisionRecord, caseId: string): DecisionView {
    return {
      id: decision.id, outcome: decision.outcome, action: decision.action,
      payload: JSON.parse(decision.payload_json) as DecisionPayload, decidedAt: decision.decided_at, decidedBy: userName(decision.actor_id),
      from: decision.case_id === caseId ? null : { runId: decision.run_id, caseId: decision.case_id },
    };
  }

  function followupOf(decisionId: string): FollowupView | null {
    const row = db.prepare("SELECT id, due_at, status, version FROM followups WHERE decision_id=?").get(decisionId) as
      { id: string; due_at: string; status: FollowupStatus; version: number } | undefined;
    if (!row) return null;
    return {
      id: row.id, dueAt: row.due_at, status: row.status, version: row.version,
      due: row.status === "open" && Date.parse(row.due_at) <= clock.now().getTime(),
      checks: db.prepare("SELECT id, checked_at AS checkedAt, balance_won AS balanceWon, status FROM checks WHERE followup_id=? ORDER BY version")
        .all(row.id).map((check) => ({ ...check })) as FollowupView["checks"],
    };
  }

  return {
    latest: () => readTransaction(db, () => {
      const run = db.prepare("SELECT id, status FROM runs ORDER BY rowid DESC LIMIT 1").get() as
        { id: string; status: RunStatus } | undefined;
      return { run: run ? { runId: run.id, status: run.status } : null, openFollowups: openFollowups() };
    }),
    run: (runId) => readTransaction(db, () => run(runId)),
    caseOf: (runId, caseId, viewer) => readTransaction(db, () => caseOf(runId, caseId, viewer)),
  };
}
