// 실행 진입점. 환경 변수를 읽고 업무 서버와 Codex 연동을 함께 띄운다.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createAgent } from "./agent/index.ts";
import { createApp } from "./app.ts";
import type { Clock } from "./contracts.ts";
import { ServerRunningError } from "./http/lock.ts";
import { errorFields, stderrLog } from "./http/log.ts";
import { ensureDataDir, fileUsers, resolveDataDir } from "./http/users.ts";
import { clockFrom, parseInstant, systemClock } from "./ledger/dates.ts";

class ConfigError extends Error {}

function port(name: string, fallback: number): number {
  const value = process.env[name];
  if (!value) return fallback;
  const number = Number(value);
  if (!/^\d+$/.test(value) || number < 1 || number > 65535) throw new ConfigError(`${name}은(는) 1~65535 사이의 정수여야 합니다.`);
  return number;
}

/** 엔진의 채팅 제한(초). 업무 서버와 조사 실행기는 조금 더 기다려 엔진이 먼저 끝내게 한다. */
function engineTimeoutMs(): number {
  const value = process.env.AR_ENGINE_TIMEOUT_SEC || "90";
  const seconds = Number(value);
  if (!/^\d+$/.test(value) || seconds < 10 || seconds > 1800) throw new ConfigError("AR_ENGINE_TIMEOUT_SEC은(는) 10~1800 사이의 정수여야 합니다.");
  return seconds * 1000;
}

function httpOrigin(name: string, value: string): string {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || !/^https?:$/.test(url.protocol)) throw new ConfigError(`${name}은(는) http 주소여야 합니다.`);
  return url.origin;
}

function readClock(): Clock {
  const value = process.env.AR_NOW;
  if (!value) return systemClock;
  const start = parseInstant(value);
  if (!start) throw new ConfigError("AR_NOW는 시간대가 있는 ISO 시각이어야 합니다. 예: 2026-12-24T09:00:00+09:00");
  return clockFrom(start);
}

async function main(): Promise<void> {
  process.umask(0o077);
  const clock = readClock();
  const appPort = port("AR_PORT", 4310);
  const mcpPort = port("AR_MCP_PORT", 4311);
  const timeoutMs = engineTimeoutMs();
  const engineUrl = httpOrigin("AR_ENGINE_URL", process.env.AR_ENGINE_URL || "http://127.0.0.1:3013");
  const devOrigin = process.env.AR_DEV_ORIGIN ? httpOrigin("AR_DEV_ORIGIN", process.env.AR_DEV_ORIGIN) : undefined;
  const dataDir = resolveDataDir(process.env);
  if (!ensureDataDir(dataDir)) stderrLog("warn", "data_dir.permissions_too_open");
  // 토큰이 없으면 임의 값으로 막는다. 이때도 잔액 조회는 쓸 수 있다.
  if (!process.env.AR_MCP_TOKEN) stderrLog("warn", "config.mcp_token_missing");
  const mcpToken = process.env.AR_MCP_TOKEN || randomBytes(32).toString("base64url");
  const webDist = join(import.meta.dirname, "../../web/dist");

  const agent = createAgent({ engineUrl, engineToken: process.env.AR_ENGINE_TOKEN ?? "", mcpPort, mcpToken, clock }, { timeoutMs: timeoutMs + 5_000 });
  const app = createApp({
    dbPath: join(dataDir, "receivables.db"), users: fileUsers(join(dataDir, "users.json")),
    clock, investigator: agent, port: appPort, webDist, devOrigin, worker: { attemptTimeoutMs: timeoutMs + 30_000 },
  });

  let stopping = false;
  const stop = (code: number) => {
    if (stopping) return;
    stopping = true;
    app.stop().then(() => agent.stop()).then(() => process.exit(code), (error) => {
      stderrLog("error", "server.stop_failed", errorFields(error));
      process.exit(1);
    });
  };
  process.on("SIGINT", () => stop(0));
  process.on("SIGTERM", () => stop(0));
  // 실행기가 강제로 죽어도 파이프가 닫히므로 서버만 남지 않는다.
  if (process.env.AR_EXIT_ON_STDIN_CLOSE === "1") process.stdin.on("close", () => stop(0)).on("error", () => stop(0)).resume();

  try {
    await agent.start();
    const { url, logins } = await app.start();
    console.log(`미수금 조사 서버를 시작했습니다. ${url}`);
    for (const login of logins) console.log(`  ${login.name}: ${login.url}`);
    if (!existsSync(join(webDist, "index.html"))) console.log("  웹 화면이 없습니다. npm run build를 실행하세요.");
    console.log(`AR_READY ${JSON.stringify({ url, logins })}`);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    console.error(code === "EADDRINUSE" ? "포트를 이미 사용하고 있습니다. AR_PORT와 AR_MCP_PORT를 확인하세요." : "서버를 시작하지 못했습니다.");
    stderrLog("error", "server.start_failed", errorFields(error));
    stop(1);
  }
}

main().catch((error) => {
  if (error instanceof ConfigError || error instanceof ServerRunningError) console.error(error.message);
  else {
    console.error("서버를 시작하지 못했습니다.");
    stderrLog("error", "server.start_failed", errorFields(error));
  }
  process.exit(1);
});
