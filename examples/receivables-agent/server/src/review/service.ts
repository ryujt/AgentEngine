// 담당자의 결정과 입금 재확인. 결정, 일정, 감사 기록, 응답을 함께 커밋한다.
import { randomUUID } from "node:crypto";
import {
  ApiError, type CaseStatus, type CheckResponse, type Clock, type CommandResponse, type Db, type DecisionResponse,
  type FollowupStatus, type Proposal, type RunStatus, type Snapshot,
} from "../contracts.ts";
import { audit, isBusy } from "../db.ts";
import type { CommandContext, Commands } from "../http/commands.ts";
import { errorFields, type Log } from "../http/log.ts";
import { kstDate } from "../ledger/dates.ts";
import type { Ledger } from "../ledger/ledger.ts";
import { exactFields, isDecidable, parseDecision, requireVersion, validateDecision } from "./rules.ts";

export interface ReviewService {
  decide(context: CommandContext, runId: string, caseId: string, body: Record<string, unknown>): CommandResponse;
  recheck(context: CommandContext, followupId: string, body: Record<string, unknown>): CommandResponse;
}

export function createReviewService(options: { db: Db; clock: Clock; ledger: Ledger; commands: Commands; log: Log }): ReviewService {
  const { db, clock, ledger, commands, log } = options;

  function decide(context: CommandContext, runId: string, caseId: string, body: Record<string, unknown>): CommandResponse {
    return commands.execute(context, (actor) => {
      const target = db.prepare(
        `SELECT c.invoice_id, c.source_revision, c.snapshot_json, c.balance_won, c.status, c.version, r.status AS run_status,
           (SELECT result_json FROM attempts a WHERE a.case_id=c.id ORDER BY attempt_no DESC LIMIT 1) AS result_json
         FROM cases c JOIN runs r ON r.id=c.run_id WHERE c.id=? AND c.run_id=?`,
      ).get(caseId, runId) as {
        invoice_id: string; source_revision: number; snapshot_json: string; balance_won: number; status: CaseStatus;
        version: number; run_status: RunStatus; result_json: string | null;
      } | undefined;
      if (!target) throw new ApiError(404, "CASE_NOT_FOUND", "조사 건을 찾을 수 없습니다.");
      const request = parseDecision(body);

      const decided = db.prepare("SELECT 1 FROM decisions WHERE case_id=? OR (invoice_id=? AND source_revision=? AND outcome='approve')")
        .get(caseId, target.invoice_id, target.source_revision);
      if (decided) throw new ApiError(409, "ALREADY_DECIDED", "이미 결정한 건입니다. 저장된 결과를 확인해 주세요.");
      if (target.run_status !== "completed" && target.run_status !== "partial") {
        throw new ApiError(409, "RUN_NOT_REVIEWABLE", "조사가 끝난 건만 검토할 수 있습니다.");
      }
      const now = clock.now();
      const snapshot = JSON.parse(target.snapshot_json) as Snapshot;
      const source = { invoiceId: target.invoice_id, revision: target.source_revision, balanceWon: target.balance_won, asOf: snapshot.asOf };
      if (target.status === "stale" || ledger.changedSince(source, kstDate(now))) {
        throw new ApiError(409, "STALE_SOURCE", "장부나 증빙이 바뀌었습니다. 다시 조사해 주세요.");
      }
      if (target.status !== "ready" || !target.result_json) throw new ApiError(409, "NOT_REVIEWABLE", "검토할 제안이 없습니다.");
      const proposal = JSON.parse(target.result_json) as Proposal;
      if (!isDecidable(snapshot, proposal)) throw new ApiError(409, "NOT_REVIEWABLE", "승인하거나 반려할 조치가 없습니다.");
      if (target.version !== request.version) throw new ApiError(409, "VERSION_CONFLICT", "다른 창에서 먼저 바꿨습니다. 다시 열어 주세요.");

      const payload = validateDecision(request, snapshot, proposal, now);
      const schedules = request.outcome === "approve" && request.action === "schedule";
      if (schedules && db.prepare("SELECT 1 FROM followups WHERE invoice_id=? AND status='open'").get(target.invoice_id)) {
        throw new ApiError(409, "FOLLOWUP_OPEN", "이 청구서에 아직 끝나지 않은 재확인 일정이 있습니다.");
      }

      const decisionId = `decision-${randomUUID()}`;
      db.prepare(
        "INSERT INTO decisions (id, case_id, invoice_id, source_revision, actor_id, outcome, action, payload_json, decided_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ).run(decisionId, caseId, target.invoice_id, target.source_revision, actor.userId, request.outcome, request.action,
        JSON.stringify(payload), now.toISOString());
      const response: DecisionResponse = { decisionId, version: target.version + 1 };
      if (schedules && "dueAt" in payload) {
        response.followupId = `followup-${randomUUID()}`;
        db.prepare("INSERT INTO followups (id, decision_id, invoice_id, due_at, status) VALUES (?,?,?,?,'open')")
          .run(response.followupId, decisionId, target.invoice_id, payload.dueAt);
      }
      db.prepare("UPDATE cases SET version=? WHERE id=?").run(response.version, caseId);
      audit(db, {
        actorId: actor.userId, entityType: "decision", entityId: decisionId,
        eventType: request.outcome === "approve" ? "decision.approved" : "decision.rejected", at: now,
      });
      return { status: 201, body: response };
    });
  }

  function recheck(context: CommandContext, followupId: string, body: Record<string, unknown>): CommandResponse {
    return commands.execute(context, (actor) => {
      const followup = db.prepare("SELECT invoice_id, due_at, status, version FROM followups WHERE id=?").get(followupId) as
        { invoice_id: string; due_at: string; status: FollowupStatus; version: number } | undefined;
      if (!followup) throw new ApiError(404, "FOLLOWUP_NOT_FOUND", "재확인 일정을 찾을 수 없습니다.");
      exactFields(body, ["version"]);
      requireVersion(body.version);
      if (followup.status !== "open") throw new ApiError(409, "FOLLOWUP_CLOSED", "이미 끝난 재확인 일정입니다.");
      if (followup.version !== body.version) throw new ApiError(409, "VERSION_CONFLICT", "다른 창에서 먼저 확인했습니다. 최신 결과를 열어 주세요.");
      const now = clock.now();
      if (Date.parse(followup.due_at) > now.getTime()) throw new ApiError(409, "NOT_DUE", "아직 확인할 시각이 아닙니다.");

      const balanceWon = latestBalance(followup.invoice_id, kstDate(now));
      const status: FollowupStatus = balanceWon === 0 ? "settled" : balanceWon > 0 ? "open" : "exception";
      const response: CheckResponse = {
        checkId: `check-${randomUUID()}`, checkedAt: now.toISOString(), balanceWon, status, version: followup.version + 1,
      };
      db.prepare("INSERT INTO checks (id, followup_id, version, actor_id, checked_at, balance_won, status) VALUES (?,?,?,?,?,?,?)")
        .run(response.checkId, followupId, response.version, actor.userId, response.checkedAt, balanceWon, status);
      db.prepare("UPDATE followups SET status=?, version=? WHERE id=?").run(status, response.version, followupId);
      audit(db, { actorId: actor.userId, entityType: "followup", entityId: followupId, eventType: "followup.checked", at: now, reasonCode: status.toUpperCase() });
      return { status: 201, body: response };
    });
  }

  /** 조회 실패를 0원으로 바꾸지 않는다. 직전 상태와 이력은 그대로 남는다. */
  function latestBalance(invoiceId: string, today: string): number {
    try {
      return ledger.currentBalance(invoiceId, today);
    } catch (error) {
      if (isBusy(error)) throw error;
      log("error", "ledger.read_failed", errorFields(error));
      throw new ApiError(503, "SOURCE_UNAVAILABLE", "장부를 읽지 못했습니다. 잠시 뒤 다시 확인해 주세요.", true);
    }
  }

  return { decide, recheck };
}
