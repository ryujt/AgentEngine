// 시연용 가상 자료 도구. 실행 중인 서버와 같은 DB 파일을 쓴다.
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import type { Cause, Db } from "../contracts.ts";
import { isBusy, openDatabase } from "../db.ts";
import { lockDataDir } from "../http/lock.ts";
import { ensureDataDir, fileUsers, resolveDataDir, setRole } from "../http/users.ts";
import { addEmail, addPayment, FixtureError, postAdjustment } from "./postings.ts";

export const USAGE = `사용법: node scripts/fixture.mjs <명령>
  add-payment     --invoice I-104 --amount 3000000 --date 2026-12-30 [--id ID --bank-ref REF --received 수령액]
  post-adjustment --invoice I-101 --evidence R-11 --amount 100000 --date 2026-12-25 [--id ID]
  add-email       --invoice I-101 --id M-15 --date 2026-12-24 --excerpt "본문"
                  [--promised-date 날짜 --promised-won 금액 --claims discount --replace]
  set-role        --user A --role manager|viewer|none
  reset           서버를 멈춘 뒤 처음 자료로 되돌린다.`;

const COMMAND_OPTIONS: Record<string, { required: string[]; optional: string[] }> = {
  "add-payment": { required: ["invoice", "amount", "date"], optional: ["id", "bank-ref", "received"] },
  "post-adjustment": { required: ["invoice", "evidence", "amount", "date"], optional: ["id"] },
  "add-email": { required: ["invoice", "id", "date", "excerpt"], optional: ["promised-date", "promised-won", "claims", "replace"] },
  "set-role": { required: ["user", "role"], optional: [] },
  reset: { required: [], optional: [] },
};

/** 결과 문장을 돌려준다. 실패하면 이유를 담은 예외를 던진다. */
export function runFixtureCommand(argv: string[], env: NodeJS.ProcessEnv): string {
  const [command = "", ...rest] = argv;
  const spec = COMMAND_OPTIONS[command];
  if (!spec) throw new FixtureError("USAGE", USAGE);
  const names = [...spec.required, ...spec.optional];
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ values } = parseArgs({
      args: rest, strict: true, allowPositionals: false,
      options: Object.fromEntries(names.map((name) => [name, { type: name === "replace" ? "boolean" as const : "string" as const }])),
    }) as { values: Record<string, string | boolean | undefined> });
  } catch {
    throw new FixtureError("USAGE", USAGE);
  }
  if (spec.required.some((name) => values[name] === undefined)) throw new FixtureError("USAGE", USAGE);
  const text = (name: string) => values[name] as string;
  const optional = (name: string) => values[name] as string | undefined;

  const dir = resolveDataDir(env);
  ensureDataDir(dir);
  const dbPath = join(dir, "receivables.db");

  if (command === "reset") {
    resetDatabase(dbPath);
    return "처음 자료로 되돌렸습니다.";
  }
  if (command === "set-role") {
    const path = join(dir, "users.json");
    fileUsers(path);
    setRole(path, text("user"), text("role"));
    return `${text("user")}의 역할을 ${text("role")}(으)로 바꿨습니다.`;
  }
  return withDatabase(dbPath, (db) => {
    const result = command === "add-payment"
      ? addPayment(db, {
        invoiceId: text("invoice"), amountWon: won(text("amount")), paidOn: text("date"), id: optional("id"),
        bankRef: optional("bank-ref"), receivedWon: values.received === undefined ? undefined : won(text("received")),
      })
      : command === "post-adjustment"
        ? postAdjustment(db, {
          invoiceId: text("invoice"), evidenceId: text("evidence"), amountWon: won(text("amount")), postedOn: text("date"), id: optional("id"),
        })
        : addEmail(db, {
          invoiceId: text("invoice"), id: text("id"), knownOn: text("date"), excerpt: text("excerpt"),
          promisedDate: optional("promised-date"), promisedWon: values["promised-won"] === undefined ? undefined : won(text("promised-won")),
          claims: optional("claims") as Cause | undefined, replace: values.replace === true,
        });
    return `${result.invoiceId}에 ${result.id}을(를) 반영했습니다. 자료 버전 ${result.revision}`;
  });
}

export function resetDatabase(path: string): void {
  const unlock = lockDataDir(path);
  try {
    replaceDatabase(path);
  } finally {
    unlock();
  }
}

function replaceDatabase(path: string): void {
  if (existsSync(path)) {
    // 다른 연결이 있으면 WAL을 끌 수 없다. 잠금을 쓰지 않는 도구가 열어 둔 경우도 찾는다.
    const db = new DatabaseSync(path);
    try {
      db.exec("PRAGMA busy_timeout = 200");
      const row = db.prepare("PRAGMA journal_mode = DELETE").get() as { journal_mode: string };
      if (row.journal_mode === "wal") throw new FixtureError("SERVER_RUNNING", "서버를 먼저 멈춰 주세요.");
    } catch (error) {
      if (isBusy(error)) throw new FixtureError("SERVER_RUNNING", "서버를 먼저 멈춰 주세요.");
      // 26은 DB 형식이 아닌 파일이다. 이때는 새 파일로 바꾼다.
      if ((error as { errcode?: number }).errcode !== 26) throw error;
    } finally {
      db.close();
    }
  }
  for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(`${path}${suffix}`, { force: true });
  openDatabase(path).close();
}

function withDatabase<T>(path: string, work: (db: Db) => T): T {
  const db = openDatabase(path);
  try {
    return work(db);
  } finally {
    db.close();
  }
}

function won(value: string): number {
  if (!/^\d{1,15}$/.test(value)) throw new FixtureError("INVALID_AMOUNT", "금액은 쉼표 없는 정수로 입력하세요.");
  return Number(value);
}
