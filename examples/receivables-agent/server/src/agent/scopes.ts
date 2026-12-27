// 시도 하나가 읽을 수 있는 자료의 범위. 메모리에만 두고 시도가 끝나면 바로 지운다.
import { randomBytes } from "node:crypto";
import type { FailureCode, Snapshot, ToolRead } from "../contracts.ts";

export const MAX_TOOL_CALLS = 8;

export interface Scope {
  scopeId: string;
  attemptId: string;
  snapshot: Snapshot;
  /** performance.now() 기준. 업무 시계를 멈추거나 바꿔도 만료가 흔들리지 않는다. */
  expiresAt: number;
  /** 받아들인 호출 수. 한도를 넘은 호출은 세지 않는다. */
  calls: number;
  reads: ToolRead[];
  onToolRead(read: ToolRead): void;
  /** 시도를 계속할 수 없을 때 부른다. gateway가 스트림을 닫는다. */
  onFatal(code: FailureCode): void;
}

export interface ScopeInput {
  attemptId: string;
  snapshot: Snapshot;
  ttlMs: number;
  onToolRead(read: ToolRead): void;
  onFatal(code: FailureCode): void;
}

export class ScopeRegistry {
  #scopes = new Map<string, Scope>();

  issue(input: ScopeInput): Scope {
    const scope: Scope = {
      scopeId: randomBytes(18).toString("base64url"),
      attemptId: input.attemptId,
      // 호출한 쪽이 나중에 객체를 고쳐도 조사 기준은 바뀌지 않는다.
      snapshot: structuredClone(input.snapshot),
      expiresAt: performance.now() + input.ttlMs,
      calls: 0,
      reads: [],
      onToolRead: input.onToolRead,
      onFatal: input.onFatal,
    };
    this.#scopes.set(scope.scopeId, scope);
    return scope;
  }

  /** 없거나 만료된 범위는 구분하지 않고 null이다. */
  find(scopeId: string): Scope | null {
    const scope = this.#scopes.get(scopeId);
    if (!scope) return null;
    if (performance.now() >= scope.expiresAt) {
      this.#scopes.delete(scopeId);
      return null;
    }
    return scope;
  }

  revoke(scopeId: string): void {
    this.#scopes.delete(scopeId);
  }

  clear(): void {
    this.#scopes.clear();
  }

  get size(): number {
    return this.#scopes.size;
  }
}
