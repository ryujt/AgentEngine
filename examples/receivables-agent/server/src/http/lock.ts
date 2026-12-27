// 데이터 폴더의 단일 실행 잠금. 운영체제의 파일 잠금이라 프로세스가 죽으면 저절로 풀린다.
import { closeSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isBusy } from "../db.ts";

export class ServerRunningError extends Error {
  code = "SERVER_RUNNING";
}

/** dbPath와 같은 폴더를 잠근다. 자료 DB와 다른 파일이라 자료 적재는 막지 않는다. */
export function lockDataDir(dbPath: string): () => void {
  const path = join(dirname(dbPath), "server-lock.db");
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    // 이미 있는 파일은 열었다 닫지 않는다. 같은 프로세스가 쥔 POSIX 잠금이 풀린다.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;");
  } catch (error) {
    db.close();
    if (isBusy(error)) throw new ServerRunningError("이 데이터 폴더를 쓰는 서버가 이미 실행 중입니다. 먼저 멈춰 주세요.");
    throw error;
  }
  return () => { if (db.isOpen) db.close(); };
}
