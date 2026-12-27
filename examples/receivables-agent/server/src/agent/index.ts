// agent 모듈의 공개 진입점. 조회 범위 발급, 엔진 호출, 결과 검증을 한 시도로 묶는다.
import type {
  Clock, FailureCode, InvestigateInput, InvestigateResult, Investigator, Snapshot,
} from "../contracts.ts";
import { TOTAL_TIMEOUT_MS, runChat } from "./gateway.ts";
import { createMcpServer } from "./mcp.ts";
import { createReadiness } from "./readiness.ts";
import { ScopeRegistry } from "./scopes.ts";
import { validate } from "./validator.ts";

export interface AgentConfig {
  engineUrl: string;
  engineToken: string;
  /** 0이면 빈 포트를 고른다. 실제 값은 start() 뒤 Agent.mcpPort에서 읽는다. */
  mcpPort: number;
  mcpToken: string;
  clock: Clock;
}

export interface Agent extends Investigator {
  start(): Promise<void>;
  stop(): Promise<void>;
  readonly mcpPort: number;
}

/** 테스트에서만 바꾸는 값 */
export interface AgentOptions { timeoutMs?: number }

export function createAgent(config: AgentConfig, options: AgentOptions = {}): Agent {
  const timeoutMs = options.timeoutMs ?? TOTAL_TIMEOUT_MS;
  const scopes = new ScopeRegistry();
  const mcp = createMcpServer({ port: config.mcpPort, token: config.mcpToken, scopes });
  const running = new Set<AbortController>();

  async function investigate(input: InvestigateInput): Promise<InvestigateResult> {
    if (input.signal.aborted) return { ok: false, code: "CANCELLED" };
    if (input.snapshot.stage === "balances") return { ok: false, code: "ENGINE_ERROR" };
    const own = new AbortController();
    running.add(own);
    let scopeId = "";
    try {
      let fail: (code: FailureCode) => void = () => {};
      const scope = scopes.issue({
        attemptId: input.attemptId,
        snapshot: input.snapshot,
        ttlMs: timeoutMs,
        onToolRead: input.onToolRead,
        // 이어지는 조회도 막도록 범위부터 지운다.
        onFatal: (code) => {
          scopes.revoke(scopeId);
          fail(code);
        },
      });
      scopeId = scope.scopeId;
      const chat = await runChat({
        engineUrl: config.engineUrl,
        engineToken: config.engineToken,
        prompt: buildPrompt(scope.snapshot, scopeId),
        signal: AbortSignal.any([input.signal, own.signal]),
        timeoutMs,
        onRequestId: input.onRequestId,
        onStart: (stop) => { fail = stop; },
      });
      scopes.revoke(scopeId);
      if (!chat.ok) return chat;
      return validate({ text: chat.text, snapshot: scope.snapshot, reads: scope.reads, today: koreanDate(config.clock.now()) });
    } catch {
      return { ok: false, code: "ENGINE_ERROR" };
    } finally {
      scopes.revoke(scopeId);
      running.delete(own);
    }
  }

  return {
    get mcpPort() { return mcp.port; },
    readiness: createReadiness(config),
    investigate,
    start: () => mcp.start(),
    async stop() {
      for (const controller of running) controller.abort();
      scopes.clear();
      await mcp.stop();
    },
  };
}

export function buildPrompt(snapshot: Snapshot, scopeId: string): string {
  return `${snapshot.invoice.id}의 미수금 원인을 조사하세요. 기준일 ${snapshot.asOf}, 단계 ${snapshot.stage}, scopeId=${scopeId}. `
    + "스킬의 출력 계약에 맞는 JSON 객체 하나만 반환하세요.";
}

export function koreanDate(now: Date): string {
  return new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}
