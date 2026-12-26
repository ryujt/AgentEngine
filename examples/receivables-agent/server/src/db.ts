// SQLite 연결, 마이그레이션, 트랜잭션, 감사 기록.
import { chmodSync, closeSync, existsSync, openSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Db } from "./contracts.ts";

const DB_DIR = join(import.meta.dirname, "../../db");

export interface OpenOptions {
  /** 빈 DB에 가상 자료를 넣는다. 기본값은 true다. */
  fixture?: boolean;
}

export function openDatabase(path: string, options: OpenOptions = {}): Db {
  // 파일을 먼저 0600으로 만든다. WAL 파일은 이 권한을 물려받는다.
  if (!existsSync(path)) closeSync(openSync(path, "a", 0o600));
  chmodSync(path, 0o600);
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
    migrate(db);
    if (options.fixture !== false) loadBaseFixture(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function migrate(db: Db): void {
  const files = readdirSync(join(DB_DIR, "migrations")).filter((name) => /^\d{3}-.*\.sql$/.test(name)).sort();
  transaction(db, () => {
    const { user_version: applied } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (applied > files.length) throw new Error("이 프로그램보다 새 버전의 DB입니다.");
    for (const file of files) {
      const version = Number(file.slice(0, 3));
      if (version <= applied) continue;
      db.exec(readFileSync(join(DB_DIR, "migrations", file), "utf8"));
      db.exec(`PRAGMA user_version = ${version}`);
    }
  });
}

function loadBaseFixture(db: Db): void {
  if (db.prepare("SELECT 1 FROM customers LIMIT 1").get()) return;
  try {
    db.exec(readFileSync(join(DB_DIR, "fixtures/base.sql"), "utf8"));
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

/** 짧은 쓰기 트랜잭션. 안에서 비동기 작업을 기다리지 않는다. */
export function transaction<T>(db: Db, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

/** 여러 SELECT를 한 시점의 자료로 읽는다. */
export function readTransaction<T>(db: Db, work: () => T): T {
  db.exec("BEGIN");
  try {
    return work();
  } finally {
    if (db.isTransaction) db.exec("COMMIT");
  }
}

/** SQLITE_BUSY(5)와 SQLITE_LOCKED(6). 확장 코드는 하위 바이트로 구별한다. */
export function isBusy(error: unknown): boolean {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === "number" && ((code & 0xff) === 5 || (code & 0xff) === 6);
}

export interface AuditEvent {
  actorId: string;
  entityType: "run" | "attempt" | "decision" | "followup";
  entityId: string;
  eventType: string;
  at: Date;
  reasonCode?: string | null;
}

export const SYSTEM_ACTOR = "system";

/** 본문은 남기지 않는다. 주체, 객체, 사건, 시각, 사유 코드만 저장한다. */
export function audit(db: Db, event: AuditEvent): void {
  db.prepare(
    "INSERT INTO audit_events (actor_id, entity_type, entity_id, event_type, occurred_at, reason_code) VALUES (?,?,?,?,?,?)",
  ).run(event.actorId, event.entityType, event.entityId, event.eventType, event.at.toISOString(), event.reasonCode ?? null);
}
