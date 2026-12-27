// 쓰기 요청과 응답 유실 복구. 같은 요청은 같은 키로 다시 보낸다.
// sessionStorage 에는 키와 대상 ID만 남긴다. 입력한 글은 남기지 않는다.
import type { CommandResponse } from "../../../server/src/contracts.ts";
import { ApiFailure, failureFrom, reportAuth, request } from "./client.ts";

export type CommandKind = "run" | "retry" | "cancel" | "decision" | "check";
export interface Target {
  kind: CommandKind;
  runId?: string;
  caseId?: string;
  followupId?: string;
}
export interface Pending extends Target { key: string }

export interface KeyStore {
  getItem(name: string): string | null;
  setItem(name: string, value: string): void;
  removeItem(name: string): void;
}

export type Outcome<T> =
  | { type: "stored"; data: T }
  | { type: "rejected"; failure: ApiFailure }
  | { type: "busy"; failure: ApiFailure }
  | { type: "unknown" };
export type Lookup<T> = Outcome<T> | { type: "absent" };

export type Send = typeof request;

const STORE_KEY = "ar.pending";

function defaultStore(): KeyStore {
  return globalThis.sessionStorage;
}

function readAll(store: KeyStore): Pending[] {
  try {
    const list: unknown = JSON.parse(store.getItem(STORE_KEY) ?? "[]");
    return Array.isArray(list) ? (list as Pending[]).filter((p) => typeof p?.key === "string") : [];
  } catch {
    return [];
  }
}

function writeAll(store: KeyStore, list: Pending[]): void {
  if (list.length) store.setItem(STORE_KEY, JSON.stringify(list));
  else store.removeItem(STORE_KEY);
}

const sameTarget = (a: Target, b: Target) =>
  a.kind === b.kind && a.runId === b.runId && a.caseId === b.caseId && a.followupId === b.followupId;

export function findPending(target: Target, store: KeyStore = defaultStore()): Pending | null {
  return readAll(store).find((p) => sameTarget(p, target)) ?? null;
}

export function remember(pending: Pending, store: KeyStore = defaultStore()): void {
  writeAll(store, [...readAll(store).filter((p) => !sameTarget(p, pending)), pending]);
}

export function forget(key: string, store: KeyStore = defaultStore()): void {
  writeAll(store, readAll(store).filter((p) => p.key !== key));
}

/** 사용자가 바뀌면 이전 사용자의 요청 기록을 지운다. */
export function clearPending(store: KeyStore = defaultStore()): void {
  store.removeItem(STORE_KEY);
}

/** 직전 요청과 본문이 같으면 같은 키를, 다르면 새 키를 쓴다. */
export function keyFor(previous: { key: string; body: string } | null, body: string, make: () => string = () => crypto.randomUUID()): string {
  return previous && previous.body === body ? previous.key : make();
}

export function classify(failure: ApiFailure): Outcome<never> {
  // 서버가 다시 보내라고 한 503 은 반영하지 않은 것이다. 같은 키로 다시 보낸다.
  const notApplied = failure.status === 503 && failure.retryable && failure.code !== "AI_NOT_READY";
  if (failure.code === "BUSY" || notApplied) return { type: "busy", failure };
  if (failure.status === 0) return { type: "unknown" };
  // 서버 오류는 반영 여부를 알 수 없다. AI 미준비는 접수하지 않은 것이다.
  if (failure.status >= 500 && failure.code !== "AI_NOT_READY") return { type: "unknown" };
  return { type: "rejected", failure };
}

export async function sendCommand<T>(
  command: { path: string; body: string; key: string; target: Target },
  send: Send = request,
  store: KeyStore = defaultStore(),
): Promise<Outcome<T>> {
  remember({ ...command.target, key: command.key }, store);
  try {
    const data = await send<T>(command.path, { method: "POST", body: command.body, key: command.key });
    forget(command.key, store);
    return { type: "stored", data };
  } catch (error) {
    if (!(error instanceof ApiFailure)) throw error;
    const outcome = classify(error);
    if (outcome.type === "rejected") forget(command.key, store);
    return outcome;
  }
}

export async function lookupCommand<T>(
  key: string,
  send: Send = request,
  store: KeyStore = defaultStore(),
): Promise<Lookup<T>> {
  try {
    const found = await send<CommandResponse>(`/commands/${encodeURIComponent(key)}`);
    forget(key, store);
    if (found.status >= 400) {
      const failure = failureFrom(found.status, found.response);
      reportAuth(failure, "POST");
      return { type: "rejected", failure };
    }
    return { type: "stored", data: found.response as T };
  } catch (error) {
    if (!(error instanceof ApiFailure)) throw error;
    if (error.status === 404) {
      forget(key, store);
      return { type: "absent" };
    }
    return { type: "unknown" };
  }
}
