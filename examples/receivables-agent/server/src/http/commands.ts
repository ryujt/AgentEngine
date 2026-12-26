// 쓰기 명령의 재전송 처리. 도메인 변경과 최초 응답을 한 트랜잭션에 저장한다.
import { createHash } from "node:crypto";
import { ApiError, type Clock, type CommandResponse, type Db, type Principal } from "../contracts.ts";
import { transaction } from "../db.ts";

export interface CommandContext {
  actorId: string;
  key: string;
  fingerprint: string;
  /** 현재 역할을 다시 읽는다. 담당자가 아니면 ApiError를 던진다. */
  authorize(): Principal;
}
export interface CommandOutcome {
  status: number;
  body: unknown;
  /** 커밋한 뒤 한 번 실행한다. 재전송에는 실행하지 않는다. */
  afterCommit?: () => void;
}
export interface Commands {
  /** 이미 반영한 같은 요청이면 최초 응답을 돌려준다. */
  replay(context: CommandContext): CommandResponse | null;
  execute(context: CommandContext, work: (actor: Principal) => CommandOutcome): CommandResponse;
  find(actorId: string, key: string): CommandResponse;
}

export function createCommands(db: Db, clock: Clock): Commands {
  function replay(context: CommandContext): CommandResponse | null {
    const row = db.prepare(
      "SELECT request_fingerprint, http_status, response_json FROM commands WHERE actor_id=? AND command_key=?",
    ).get(context.actorId, context.key) as { request_fingerprint: string; http_status: number; response_json: string } | undefined;
    if (!row) return null;
    if (row.request_fingerprint !== context.fingerprint) {
      throw new ApiError(409, "KEY_REUSED", "이미 다른 요청에 사용한 키입니다.");
    }
    return { status: row.http_status, response: JSON.parse(row.response_json) };
  }

  return {
    replay,
    execute(context, work) {
      let afterCommit: (() => void) | undefined;
      const result = transaction(db, () => {
        const actor = context.authorize();
        const previous = replay(context);
        if (previous) return previous;
        const outcome = work(actor);
        db.prepare(
          "INSERT INTO commands (actor_id, command_key, request_fingerprint, http_status, response_json, created_at) VALUES (?,?,?,?,?,?)",
        ).run(context.actorId, context.key, context.fingerprint, outcome.status, JSON.stringify(outcome.body), clock.now().toISOString());
        afterCommit = outcome.afterCommit;
        return { status: outcome.status, response: outcome.body };
      });
      afterCommit?.();
      return result;
    },
    find(actorId, key) {
      const row = db.prepare("SELECT http_status, response_json FROM commands WHERE actor_id=? AND command_key=?")
        .get(actorId, key) as { http_status: number; response_json: string } | undefined;
      if (!row) throw new ApiError(404, "COMMAND_NOT_FOUND", "아직 반영된 기록이 없습니다.", true);
      return { status: row.http_status, response: JSON.parse(row.response_json) };
    },
  };
}

export function fingerprint(method: string, path: string, body: unknown): string {
  return createHash("sha256").update(`${method} ${path}\n${canonical(body)}`).digest("hex");
}

// 필드 순서만 다른 본문은 같은 요청으로 본다.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
