// 로컬 사용자 파일. 역할은 요청마다 다시 읽어 권한 회수를 바로 반영한다.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Role } from "../contracts.ts";

export type StoredRole = Role | "none";
export interface StoredUser { id: string; name: string; role: StoredRole; token: string }
export interface UserSource {
  list(): StoredUser[];
}

const ROLES: readonly string[] = ["viewer", "manager", "none"];

export function resolveDataDir(env: NodeJS.ProcessEnv): string {
  return resolve(env.AR_DATA_DIR?.trim() || join(homedir(), ".receivables-agent"));
}

/** 데이터 폴더를 0700으로 만든다. 이미 있는 폴더의 권한이 넓으면 false를 돌려준다. */
export function ensureDataDir(dir: string): boolean {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
  return (statSync(dir).mode & 0o077) === 0;
}

export function fileUsers(path: string): UserSource {
  if (!existsSync(path)) {
    const user = (id: string, name: string, role: Role): StoredUser => ({ id, name, role, token: randomBytes(24).toString("base64url") });
    writeUsers(path, [user("A", "A 담당자", "manager"), user("B", "B 담당자", "manager"), user("V", "V 조회자", "viewer")]);
  }
  chmodSync(path, 0o600);
  const source = { list: () => readUsers(path) };
  source.list();
  return source;
}

export function setRole(path: string, userId: string, role: string): void {
  if (!ROLES.includes(role)) throw new Error("역할은 manager, viewer, none 중 하나여야 합니다.");
  const users = readUsers(path);
  const user = users.find((item) => item.id === userId);
  if (!user) throw new Error("사용자를 찾을 수 없습니다.");
  user.role = role as StoredRole;
  writeUsers(path, users);
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function readUsers(path: string): StoredUser[] {
  const data = JSON.parse(readFileSync(path, "utf8")) as { users?: unknown };
  const valid = Array.isArray(data.users) && data.users.every((user: Partial<StoredUser> | null) =>
    typeof user?.id === "string" && user.id !== "" && typeof user.name === "string" &&
    typeof user.token === "string" && user.token.length >= 16 && ROLES.includes(user.role as string));
  if (!valid) throw new Error("users.json 형식이 올바르지 않습니다.");
  return data.users as StoredUser[];
}

// 읽는 쪽이 쓰다 만 파일을 보지 않도록 이름을 바꿔 교체한다.
function writeUsers(path: string, users: StoredUser[]): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ users }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}
