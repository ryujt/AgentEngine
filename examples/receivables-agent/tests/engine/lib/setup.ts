// 임시 폴더와 빈 포트에서 실제 엔진과 agent 모듈을 연결한다. 테스트와 실모델 점검이 함께 쓴다.
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ENGINE_BINARY, configureEngine, freePort, startEngine } from "../../../scripts/lib/engine.ts";
import type { Engine } from "../../../scripts/lib/engine.ts";
import { createAgent } from "../../../server/src/agent/index.ts";
import type { Agent } from "../../../server/src/agent/index.ts";
import type { InvestigateResult, Snapshot, ToolRead } from "../../../server/src/contracts.ts";

export const SKIP_REASON = existsSync(ENGINE_BINARY)
  ? false
  : `엔진 바이너리가 없습니다: ${ENGINE_BINARY} (codex/README.md의 로컬 실행 참고)`;
if (SKIP_REASON) {
  // 건너뛴 결과가 통과로 보이지 않게 한다.
  if (process.env.AR_REQUIRE_ENGINE === "1") throw new Error(SKIP_REASON);
  console.error(`\n[주의] 실제 엔진 시험을 건너뜁니다. ${SKIP_REASON}\n       반드시 실행해야 하면 AR_REQUIRE_ENGINE=1을 지정하세요.\n`);
}

export interface Rig {
  agent: Agent;
  engine: Engine;
  engineToken: string;
  mcpToken: string;
  configure(): Promise<void>;
  close(): Promise<void>;
}

export async function startRig(provider: Record<string, string>, options: { skillsDir?: string; timeoutMs?: number; engineTimeoutMs?: number } = {}): Promise<Rig> {
  const root = await mkdtemp(join(tmpdir(), "receivables-engine-"));
  const engineToken = "test-engine-token";
  const mcpToken = "test-mcp-token";
  let engine: Engine | null = null;
  let agent: Agent | null = null;
  const close = async () => {
    await agent?.stop();
    await engine?.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  try {
    engine = await startEngine({ root, port: await freePort(), token: engineToken, provider, skillsDir: options.skillsDir });
    agent = createAgent({
      engineUrl: engine.url, engineToken, mcpPort: 0, mcpToken, clock: { now: () => new Date("2026-12-24T01:00:00Z") },
    }, options.timeoutMs ? { timeoutMs: options.timeoutMs } : {});
    await agent.start();
    const mcpUrl = `http://127.0.0.1:${agent.mcpPort}/mcp`;
    const configure = () => configureEngine(engine!.url, engineToken, { url: mcpUrl, token: mcpToken }, options.engineTimeoutMs);
    await configure();
    return { agent, engine, engineToken, mcpToken, configure, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export interface Investigation { result: InvestigateResult; reads: ToolRead[]; requestIds: string[] }

export async function investigate(agent: Agent, snapshot: Snapshot, signal = new AbortController().signal): Promise<Investigation> {
  const reads: ToolRead[] = [];
  const requestIds: string[] = [];
  const result = await agent.investigate({
    attemptId: `attempt-${snapshot.invoice.id}`, snapshot, signal,
    onRequestId: (id) => { requestIds.push(id); }, onToolRead: (read) => { reads.push(read); },
  });
  return { result, reads, requestIds };
}
