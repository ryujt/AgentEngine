// 조사 실행의 접수, 단일 실행기, 중단, 재시도, 재시작 복구.
import { randomUUID } from "node:crypto";
import {
  ApiError, type Clock, type Db, type FailureCode, type InvestigateResult, type Investigator, type Readiness,
  type RunStatus, type Snapshot, type Stage, type ToolName, type ToolRead, type CommandResponse,
} from "../contracts.ts";
import { audit, isBusy, SYSTEM_ACTOR, transaction } from "../db.ts";
import type { CommandContext, Commands } from "../http/commands.ts";
import { errorFields, type Log } from "../http/log.ts";
import { isCalendarDate, kstDate } from "../ledger/dates.ts";
import type { Ledger } from "../ledger/ledger.ts";
import { verifyReads } from "./verify.ts";

export interface RunServiceOptions {
  db: Db; clock: Clock; ledger: Ledger; commands: Commands; investigator: Investigator; log: Log;
  /** 조사기가 끝나지 않을 때의 마지막 한도. 조사기의 자체 한도보다 길게 둔다. */
  attemptTimeoutMs?: number;
  /** 중단 신호 뒤 조사기의 정리를 기다리는 한도. */
  abortGraceMs?: number;
  /** 재시작 직후 엔진이 준비될 때까지 기다리는 한도. */
  resumeWaitMs?: number;
}
export interface RunService {
  start(context: CommandContext, body: Record<string, unknown>): Promise<CommandResponse>;
  cancel(context: CommandContext, runId: string, body: Record<string, unknown>): CommandResponse;
  retry(context: CommandContext, runId: string, body: Record<string, unknown>): Promise<CommandResponse>;
  readiness(): Promise<Readiness>;
  /** 활성 시도만 결과를 확정한다. 늦은 결과면 false다. */
  settle(attemptId: string, result: InvestigateResult): boolean;
  startWorker(): void;
  stopWorker(): Promise<void>;
}

interface Claim { runId: string; attemptId: string; snapshot: Snapshot }
type Step = { kind: "idle" } | { kind: "progress" } | { kind: "claim"; claim: Claim };
interface AttemptRow { case_id: string; run_id: string; invoice_id: string; source_revision: number; snapshot_json: string }

const STAGES: readonly unknown[] = ["balances", "evidence", "followup"];
const OPEN_RUN: readonly RunStatus[] = ["queued", "running"];
const MAX_STEP_FAILURES = 3;

export function createRunService(options: RunServiceOptions): RunService {
  const { db, clock, ledger, commands, investigator, log } = options;
  const attemptTimeoutMs = options.attemptTimeoutMs ?? 120_000;
  const abortGraceMs = options.abortGraceMs ?? 5_000;
  const resumeWaitMs = options.resumeWaitMs ?? 60_000;

  let stopping = false;
  let worker: Promise<void> | null = null;
  let wake: () => void = () => {};
  let current: { runId: string; controller: AbortController } | null = null;
  // 조회 기록을 저장하지 못한 시도. 성공 응답이 와도 실패로 처리한다.
  const brokenAttempts = new Map<string, FailureCode>();
  const stepFailures = new Map<string, number>();

  // ── 접수 ──

  async function readiness(): Promise<Readiness> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        investigator.readiness(),
        new Promise<Readiness>((resolve) => {
          timer = setTimeout(() => resolve({ ready: false, code: "ENGINE_UNREACHABLE" }), 5_000);
        }),
      ]);
    } catch (error) {
      log("error", "readiness.failed", errorFields(error));
      return { ready: false, code: "ENGINE_UNREACHABLE" };
    } finally {
      clearTimeout(timer);
    }
  }

  async function requireReady(): Promise<void> {
    const state = await readiness();
    if (!state.ready) {
      throw new ApiError(503, "AI_NOT_READY", "AI 조사를 시작할 수 없습니다. 잔액만 조회할 수 있습니다.", true);
    }
  }

  async function start(context: CommandContext, body: Record<string, unknown>): Promise<CommandResponse> {
    const previous = commands.replay(context);
    if (previous) return previous;
    onlyFields(body, ["asOf", "stage"]);
    const { asOf, stage } = body;
    if (!isCalendarDate(asOf)) throw new ApiError(422, "INVALID_AS_OF", "기준일은 실제 날짜여야 합니다.");
    if (asOf > kstDate(clock.now())) throw new ApiError(422, "FUTURE_AS_OF", "오늘보다 늦은 기준일은 선택할 수 없습니다.");
    if (!STAGES.includes(stage)) throw new ApiError(422, "INVALID_STAGE", "지원하지 않는 조사 단계입니다.");
    if (stage !== "balances") await requireReady();
    return commands.execute(context, (actor) => {
      const runId = `run-${randomUUID()}`;
      db.prepare("INSERT INTO runs (id, owner_id, as_of, stage, status, created_at) VALUES (?,?,?,?,'queued',?)")
        .run(runId, actor.userId, asOf, stage as Stage, clock.now().toISOString());
      audit(db, { actorId: actor.userId, entityType: "run", entityId: runId, eventType: "run.accepted", at: clock.now() });
      return {
        status: 202,
        body: { runId, status: "queued" },
        afterCommit: () => (stage === "balances" ? setImmediate(drainBalances) : wake()),
      };
    });
  }

  function cancel(context: CommandContext, runId: string, body: Record<string, unknown>): CommandResponse {
    return commands.execute(context, (actor) => {
      onlyFields(body, []);
      const run = findRun(runId);
      if (!OPEN_RUN.includes(run.status)) throw new ApiError(409, "RUN_FINISHED", "이미 끝난 조사입니다. 현재 결과를 확인해 주세요.");
      const now = clock.now().toISOString();
      db.prepare(
        "UPDATE attempts SET status='cancelled', ended_at=?, error_code='CANCELLED' WHERE status='active' AND case_id IN (SELECT id FROM cases WHERE run_id=?)",
      ).run(now, runId);
      db.prepare("UPDATE cases SET status='cancelled' WHERE run_id=? AND status IN ('pending','running')").run(runId);
      db.prepare("UPDATE runs SET status='cancelled', finished_at=? WHERE id=?").run(now, runId);
      audit(db, { actorId: actor.userId, entityType: "run", entityId: runId, eventType: "run.cancelled", at: clock.now() });
      return {
        status: 200,
        body: { runId, status: "cancelled", progress: progressOf(db, runId) },
        afterCommit: () => {
          if (current?.runId === runId) current.controller.abort();
          wake();
        },
      };
    });
  }

  async function retry(context: CommandContext, runId: string, body: Record<string, unknown>): Promise<CommandResponse> {
    const previous = commands.replay(context);
    if (previous) return previous;
    onlyFields(body, ["caseIds"]);
    const caseIds = body.caseIds;
    if (!Array.isArray(caseIds) || caseIds.length === 0 || caseIds.some((id) => typeof id !== "string") || new Set(caseIds).size !== caseIds.length) {
      throw new ApiError(422, "INVALID_CASES", "다시 조사할 건을 하나 이상 선택하세요.");
    }
    checkRetry(runId, caseIds);
    await requireReady();
    return commands.execute(context, (actor) => {
      checkRetry(runId, caseIds);
      for (const id of caseIds) db.prepare("UPDATE cases SET status='pending' WHERE id=?").run(id);
      db.prepare("UPDATE runs SET status='queued', finished_at=NULL WHERE id=?").run(runId);
      audit(db, { actorId: actor.userId, entityType: "run", entityId: runId, eventType: "run.retried", at: clock.now() });
      return { status: 202, body: { runId, status: "queued" }, afterCommit: () => wake() };
    });
  }

  /** 선택한 건을 모두 검사한다. 하나라도 맞지 않으면 아무 건도 바꾸지 않는다. */
  function checkRetry(runId: string, caseIds: string[]): void {
    const run = findRun(runId);
    const rows = caseIds.map((id) => {
      const row = db.prepare(
        "SELECT c.status, c.source_revision, i.revision FROM cases c JOIN invoices i ON i.id=c.invoice_id WHERE c.id=? AND c.run_id=?",
      ).get(id, runId) as { status: string; source_revision: number; revision: number } | undefined;
      if (!row) throw new ApiError(404, "CASE_NOT_FOUND", "조사 건을 찾을 수 없습니다.");
      return row;
    });
    if (run.status !== "partial" && run.status !== "failed") {
      throw new ApiError(409, "RUN_NOT_RETRYABLE", "실패한 건이 있는 끝난 조사만 다시 시도할 수 있습니다.");
    }
    if (rows.some((row) => row.status === "stale" || (row.status === "failed" && row.source_revision !== row.revision))) {
      throw new ApiError(409, "STALE_SOURCE", "자료가 바뀌었습니다. 새 조사를 시작해 주세요.");
    }
    if (rows.some((row) => row.status !== "failed")) throw new ApiError(409, "CASE_NOT_FAILED", "실패한 건만 다시 시도할 수 있습니다.");
  }

  function findRun(runId: string): { status: RunStatus } {
    const run = db.prepare("SELECT status FROM runs WHERE id=?").get(runId) as { status: RunStatus } | undefined;
    if (!run) throw new ApiError(404, "RUN_NOT_FOUND", "조사를 찾을 수 없습니다.");
    return run;
  }

  // ── 단일 실행기 ──

  // 시연 시계는 되돌아갈 수 있어 시각이 아니라 접수 순서(rowid)로 고른다.
  function nextRun(balancesOnly = false): { id: string; as_of: string; stage: Stage; status: RunStatus } | undefined {
    return db.prepare(
      `SELECT id, as_of, stage, status FROM runs WHERE status IN ('queued','running') ${balancesOnly ? "AND stage='balances'" : ""} ORDER BY status='running' DESC, rowid LIMIT 1`,
    ).get() as ReturnType<typeof nextRun>;
  }

  /** 한 트랜잭션에서 대상 확정, 건 선점, 종료 집계 중 필요한 일을 한다. */
  function takeStep(balancesOnly = false): Step {
    return transaction(db, () => {
      const run = nextRun(balancesOnly);
      if (!run) return { kind: "idle" };
      if (run.status === "queued") {
        db.prepare("UPDATE runs SET status='running' WHERE id=?").run(run.id);
        const { count } = db.prepare("SELECT count(*) AS count FROM cases WHERE run_id=?").get(run.id) as { count: number };
        // 재시도한 실행은 처음 고정한 사본을 그대로 쓴다.
        if (count === 0) saveCases(run.id, run.as_of, run.stage);
      }
      const pending = db.prepare("SELECT id, snapshot_json FROM cases WHERE run_id=? AND status='pending' ORDER BY rowid LIMIT 1")
        .get(run.id) as { id: string; snapshot_json: string } | undefined;
      if (!pending) {
        // 끝낼 수 없다면 할 일이 없는 것이다. 같은 단계를 헛돌지 않는다.
        return { kind: finishIfDone(run.id) ? "progress" : "idle" };
      }
      const attemptId = `attempt-${randomUUID()}`;
      db.prepare(
        "INSERT INTO attempts (id, case_id, attempt_no, status, started_at) SELECT ?, ?, coalesce(max(attempt_no),0)+1, 'active', ? FROM attempts WHERE case_id=?",
      ).run(attemptId, pending.id, clock.now().toISOString(), pending.id);
      db.prepare("UPDATE cases SET status='running' WHERE id=?").run(pending.id);
      return { kind: "claim", claim: { runId: run.id, attemptId, snapshot: JSON.parse(pending.snapshot_json) as Snapshot } };
    });
  }

  /** 잔액만 보는 실행은 SQL만 쓴다. 진행 중인 AI 조사를 기다리지 않는다. */
  function drainBalances(): void {
    if (stopping) return;
    try {
      while (takeStep(true).kind !== "idle");
    } catch (error) {
      log("error", "balances.step_failed", errorFields(error));
      wake(); // 남은 일은 실행기가 다시 시도한다.
    }
  }

  function saveCases(runId: string, asOf: string, stage: Stage): void {
    const insert = db.prepare(
      "INSERT INTO cases (id, run_id, invoice_id, source_revision, snapshot_json, balance_won, status) VALUES (?,?,?,?,?,?,?)",
    );
    if (stage !== "balances") reopenOutdatedApprovals(asOf, stage);
    for (const snapshot of ledger.snapshot(asOf, stage)) {
      insert.run(`case-${randomUUID()}`, runId, snapshot.invoice.id, snapshot.invoice.revision, JSON.stringify(snapshot),
        snapshot.balanceWon, stage === "balances" ? "balance" : "pending");
    }
  }

  /**
   * 미리 적재한 자료는 버전이 그대로인 채 날짜가 되면 보인다. 그 전에 승인한 건이 있으면
   * 버전을 올려 새 조사에서 다시 결정할 수 있게 한다. 기존 결정은 그대로 둔다.
   */
  function reopenOutdatedApprovals(asOf: string, stage: Stage): void {
    const today = kstDate(clock.now());
    for (const { invoice, balanceWon } of ledger.snapshot(asOf, stage)) {
      const source = { invoiceId: invoice.id, revision: invoice.revision, balanceWon, asOf };
      if (ledger.changedSince(source, today)) continue; // 새 조사도 최신이 아니다.
      const approved = db.prepare(
        "SELECT c.balance_won, r.as_of FROM decisions d JOIN cases c ON c.id=d.case_id JOIN runs r ON r.id=c.run_id WHERE d.invoice_id=? AND d.source_revision=? AND d.outcome='approve'",
      ).get(invoice.id, invoice.revision) as { balance_won: number; as_of: string } | undefined;
      if (approved && ledger.changedSince({ ...source, balanceWon: approved.balance_won, asOf: approved.as_of }, today)) {
        ledger.bumpRevision(invoice.id);
      }
    }
  }

  /** 남은 건이 없으면 실행 상태를 확정한다. 호출하는 쪽의 트랜잭션 안에서 실행한다. */
  function finishIfDone(runId: string): boolean {
    const rows = db.prepare("SELECT status, count(*) AS count FROM cases WHERE run_id=? GROUP BY status")
      .all(runId) as { status: string; count: number }[];
    const count = (...names: string[]) => rows.filter((row) => names.includes(row.status)).reduce((sum, row) => sum + row.count, 0);
    if (count("pending", "running") > 0) return false;
    const succeeded = count("ready", "balance");
    const failed = count("failed", "stale");
    finishRun(runId, failed === 0 ? "completed" : succeeded > 0 ? "partial" : "failed");
    return true;
  }

  function finishRun(runId: string, status: RunStatus, reasonCode: string | null = null): void {
    const { changes } = db.prepare("UPDATE runs SET status=?, finished_at=? WHERE id=? AND status IN ('queued','running')")
      .run(status, clock.now().toISOString(), runId);
    if (changes) audit(db, { actorId: SYSTEM_ACTOR, entityType: "run", entityId: runId, eventType: `run.${status}`, at: clock.now(), reasonCode });
  }

  async function investigate(claim: Claim): Promise<void> {
    const { attemptId, runId, snapshot } = claim;
    const controller = new AbortController();
    current = { runId, controller };
    if (stopping) controller.abort();
    const timers: NodeJS.Timeout[] = [];
    let timedOut = false;
    timers.push(setTimeout(() => { timedOut = true; controller.abort(); }, attemptTimeoutMs));
    // 중단 뒤에도 끝나지 않는 조사기를 무한정 기다리지 않는다.
    const abandoned = new Promise<InvestigateResult>((resolve) => {
      const giveUp = () => timers.push(setTimeout(() => resolve({ ok: false, code: "CANCELLED" }), abortGraceMs));
      if (controller.signal.aborted) giveUp();
      else controller.signal.addEventListener("abort", giveUp, { once: true });
    });
    let result: InvestigateResult;
    try {
      result = await Promise.race([
        investigator.investigate({
          attemptId, snapshot, signal: controller.signal,
          onRequestId: (requestId) => recordRequestId(attemptId, requestId),
          onToolRead: (read) => recordRead(attemptId, read),
        }),
        abandoned,
      ]);
    } catch (error) {
      log("error", "investigator.threw", { attemptId, ...errorFields(error) });
      result = { ok: false, code: "ENGINE_ERROR" };
    } finally {
      for (const timer of timers) clearTimeout(timer);
      current = null;
    }
    // 종료 중이면 저장하지 않는다. 다음 시작 때 WORKER_INTERRUPTED로 닫는다.
    if (stopping) return;
    if (timedOut) result = { ok: false, code: "TIMEOUT" };
    await persist(attemptId, result);
  }

  async function persist(attemptId: string, result: InvestigateResult): Promise<void> {
    let failures = 0;
    while (!stopping) {
      try {
        // 저장이 거듭 실패하면 결과를 버리고 실패로 닫는다.
        settle(attemptId, failures < MAX_STEP_FAILURES ? result : { ok: false, code: "WORKER_INTERRUPTED" });
        return;
      } catch (error) {
        if (!isBusy(error)) failures += 1;
        log("error", "attempt.save_failed", { attemptId, ...errorFields(error) });
        await pause(500);
      }
    }
  }

  function settle(attemptId: string, result: InvestigateResult): boolean {
    const saved = transaction(db, () => {
      const row = db.prepare(
        "SELECT a.case_id, c.run_id, c.invoice_id, c.source_revision, c.snapshot_json FROM attempts a JOIN cases c ON c.id=a.case_id WHERE a.id=? AND a.status='active'",
      ).get(attemptId) as AttemptRow | undefined;
      if (!row) return false;
      const outcome = judge(attemptId, row, result);
      db.prepare("UPDATE attempts SET status=?, ended_at=?, error_code=?, result_json=? WHERE id=? AND status='active'")
        .run(outcome.attempt, clock.now().toISOString(), outcome.code, outcome.json, attemptId);
      db.prepare("UPDATE cases SET status=? WHERE id=? AND status='running'").run(outcome.case, row.case_id);
      if (outcome.code) {
        audit(db, { actorId: SYSTEM_ACTOR, entityType: "attempt", entityId: attemptId, eventType: `attempt.${outcome.attempt}`, at: clock.now(), reasonCode: outcome.code });
      }
      finishIfDone(row.run_id);
      return true;
    });
    brokenAttempts.delete(attemptId);
    if (!saved) log("info", "attempt.late_result_ignored", { attemptId });
    return saved;
  }

  function judge(attemptId: string, row: AttemptRow, result: InvestigateResult) {
    const failed = (code: string) => ({ attempt: "failed", case: "failed", code, json: null });
    if (!result.ok) return failed(result.code);
    const broken = brokenAttempts.get(attemptId);
    if (broken) return failed(broken);
    const problem = verifyReads(JSON.parse(row.snapshot_json) as Snapshot, result.proposal, readsOf(db, attemptId));
    if (problem) return failed(problem);
    if (ledger.revision(row.invoice_id) !== row.source_revision) {
      return { attempt: "stale", case: "stale", code: "STALE_SOURCE", json: null };
    }
    return { attempt: "completed", case: "ready", code: null, json: JSON.stringify(result.proposal) };
  }

  function recordRequestId(attemptId: string, requestId: string): void {
    guardRecord(attemptId, "STREAM_BROKEN", () =>
      db.prepare("UPDATE attempts SET request_id=? WHERE id=? AND status='active'").run(requestId, attemptId));
  }

  function recordRead(attemptId: string, read: ToolRead): void {
    guardRecord(attemptId, "TOOL_FAILED", () =>
      db.prepare(
        "INSERT INTO tool_reads (attempt_id, seq, tool, status, ids_json) SELECT id, ?, ?, ?, ? FROM attempts WHERE id=? AND status='active'",
      ).run(read.seq, read.tool, read.status, JSON.stringify(read.ids), attemptId));
  }

  function guardRecord(attemptId: string, code: FailureCode, write: () => unknown): void {
    if (stopping) return;
    try {
      write();
    } catch (error) {
      brokenAttempts.set(attemptId, code);
      log("error", "attempt.record_failed", { attemptId, ...errorFields(error) });
    }
  }

  // ── 재시작과 종료 ──

  /** 이전 프로세스가 남긴 활성 시도를 닫는다. 대기 건은 실행기가 이어받는다. */
  function recover(): void {
    transaction(db, () => {
      const rows = db.prepare(
        "SELECT a.id, a.case_id, c.run_id FROM attempts a JOIN cases c ON c.id=a.case_id WHERE a.status='active'",
      ).all() as { id: string; case_id: string; run_id: string }[];
      for (const row of rows) {
        db.prepare("UPDATE attempts SET status='failed', ended_at=?, error_code='WORKER_INTERRUPTED' WHERE id=?").run(clock.now().toISOString(), row.id);
        db.prepare("UPDATE cases SET status='failed' WHERE id=? AND status='running'").run(row.case_id);
        audit(db, { actorId: SYSTEM_ACTOR, entityType: "attempt", entityId: row.id, eventType: "attempt.failed", at: clock.now(), reasonCode: "WORKER_INTERRUPTED" });
        finishIfDone(row.run_id);
      }
    });
  }

  async function runLoop(): Promise<void> {
    await waitForEngine().catch((error) => log("error", "worker.resume_wait_failed", errorFields(error)));
    while (!stopping) {
      const waiting = new Promise<void>((resolve) => { wake = resolve; });
      let step: Step;
      try {
        step = takeStep();
        stepFailures.clear();
      } catch (error) {
        log("error", "worker.step_failed", errorFields(error));
        if (!isBusy(error)) giveUpAfterRepeatedFailure();
        await pause(200);
        continue;
      }
      if (step.kind === "claim") await investigate(step.claim);
      else if (step.kind === "idle") await waiting;
    }
  }

  /** 앞 실행의 고장이 뒤 실행을 영원히 막지 않게 한다. */
  function giveUpAfterRepeatedFailure(): void {
    try {
      const run = nextRun();
      if (!run) return;
      const count = (stepFailures.get(run.id) ?? 0) + 1;
      stepFailures.set(run.id, count);
      if (count < MAX_STEP_FAILURES) return;
      transaction(db, () => {
        db.prepare("UPDATE cases SET status='failed' WHERE run_id=? AND status='pending'").run(run.id);
        finishRun(run.id, "failed", "WORKER_INTERRUPTED");
      });
      stepFailures.delete(run.id);
    } catch (error) {
      log("error", "worker.give_up_failed", errorFields(error));
    }
  }

  /** 서버와 엔진을 함께 다시 켠 경우다. 엔진보다 먼저 떠서 대기 건을 실패시키지 않는다. */
  async function waitForEngine(): Promise<void> {
    const deadline = performance.now() + resumeWaitMs;
    while (!stopping && performance.now() < deadline) {
      const resumed = db.prepare("SELECT 1 FROM runs WHERE status IN ('queued','running') AND stage<>'balances' LIMIT 1").get();
      if (!resumed || (await readiness()).ready) return;
      await pause(500);
    }
  }

  function pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      const previous = wake;
      wake = () => { previous(); if (stopping) { clearTimeout(timer); resolve(); } };
    });
  }

  return {
    start, cancel, retry, readiness, settle,
    startWorker() {
      recover();
      drainBalances();
      worker = runLoop().catch((error) => log("error", "worker.stopped", errorFields(error)));
    },
    async stopWorker() {
      stopping = true;
      current?.controller.abort();
      wake();
      // 조사기가 멈춰 있어도 종료는 끝낸다.
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([worker, new Promise((resolve) => { timer = setTimeout(resolve, abortGraceMs + 500); })]);
      clearTimeout(timer);
    },
  };
}

export function readsOf(db: Db, attemptId: string): ToolRead[] {
  const rows = db.prepare("SELECT seq, tool, status, ids_json FROM tool_reads WHERE attempt_id=? ORDER BY seq")
    .all(attemptId) as { seq: number; tool: ToolName; status: ToolRead["status"]; ids_json: string }[];
  return rows.map((row) => ({ seq: row.seq, tool: row.tool, status: row.status, ids: JSON.parse(row.ids_json) as string[] }));
}

/** finished에는 실패와 자료 변경을 포함한다. 중단한 건은 끝낸 건으로 세지 않는다. */
export function progressOf(db: Db, runId: string): { total: number; finished: number; failed: number } {
  return { ...db.prepare(
    "SELECT count(*) AS total, count(*) FILTER (WHERE status IN ('ready','balance','failed','stale')) AS finished, count(*) FILTER (WHERE status IN ('failed','stale')) AS failed FROM cases WHERE run_id=?",
  ).get(runId) } as { total: number; finished: number; failed: number };
}

export function onlyFields(body: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(body).some((key) => !allowed.includes(key))) throw new ApiError(422, "UNKNOWN_FIELD", "지원하지 않는 항목이 있습니다.");
}
