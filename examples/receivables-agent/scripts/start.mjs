// 업무 서버와 전용 Codex 서버를 함께 띄운다. 사용법: npm start -- [--now ISO | --real-clock] [--no-engine]
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createReadiness } from "../server/src/agent/readiness.ts";
import {
  ENGINE_BINARY, ENGINE_ENV_FILE, PROVIDER_KEYS, configureEngine, pickEnv, startEngine, stopChild, systemEnv,
} from "./lib/engine.ts";
import { buildWeb } from "./lib/web.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEMO_NOW = "2026-12-24T10:00:00+09:00";
const USAGE = `사용법: npm start -- [옵션]
  --now <ISO>    시연 시계의 시작 시각 (기본 ${DEMO_NOW})
  --real-clock   실제 시각을 쓴다
  --no-engine    Codex 서버 없이 잔액만 조회한다`;

const say = (text) => console.log(text);
let building = null;
let server = null;
let engine = null;
let engineStart = null;
let stopping = null;

function stop(code) {
  // 업무 서버를 먼저 내려 진행 중인 조사를 끊고 엔진을 내린다.
  stopping ??= (async () => {
    if (building) await stopChild(building);
    if (server) await stopChild(server);
    // 엔진을 띄우는 도중에 끝내도 프로세스를 남기지 않는다.
    const running = engine ?? await engineStart?.catch(() => null);
    await running?.stop();
    process.exit(code);
  })();
  return stopping;
}

function readOptions() {
  let values;
  try {
    ({ values } = parseArgs({ options: {
      now: { type: "string" }, "real-clock": { type: "boolean" }, "no-engine": { type: "boolean" }, help: { type: "boolean" },
    } }));
  } catch {
    console.error(USAGE);
    process.exit(2);
  }
  if (values.help) { say(USAGE); process.exit(0); }
  const now = values["real-clock"] ? null : values.now ?? process.env.AR_NOW ?? DEMO_NOW;
  const valid = now === null || (/T.*(Z|[+-]\d{2}:\d{2})$/.test(now) && !Number.isNaN(Date.parse(now)));
  if (!valid || (values.now && values["real-clock"])) {
    console.error(valid ? "--now와 --real-clock은 함께 쓸 수 없습니다." : "--now는 시간대가 있는 ISO 시각이어야 합니다.");
    process.exit(2);
  }
  return { now, useEngine: !values["no-engine"] };
}

/** 공급자 키는 업무 서버에 넘기지 않는다. 필요한 변수만 골라 전달한다. */
function startServer(env) {
  server = spawn(process.execPath, [join(ROOT, "server/src/main.ts")], {
    cwd: ROOT, stdio: ["pipe", "pipe", "inherit"], env: { ...systemEnv(process.env), HOME: homedir(), ...env },
  });
  // 실행기가 SIGKILL로 죽으면 이 파이프가 닫히고 업무 서버도 끝난다.
  server.stdin.on("error", () => {});
  return new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error("업무 서버가 제때 준비되지 않았습니다.")), 30_000);
    // 준비 줄을 받은 뒤에도 계속 읽어야 서버의 출력이 막히지 않는다.
    createInterface({ input: server.stdout }).on("line", (line) => {
      if (!line.startsWith("AR_READY ")) return;
      clearTimeout(timer);
      done(JSON.parse(line.slice("AR_READY ".length)));
    });
    server.once("error", fail);
    server.once("exit", () => {
      clearTimeout(timer);
      fail(new Error("업무 서버가 시작하지 못하고 끝났습니다."));
    });
  });
}

async function startAi({ dataDir, port, token, mcp }) {
  if (!existsSync(ENGINE_BINARY)) {
    say(`Codex 서버 실행 파일이 없습니다. AI 조사 없이 잔액만 조회합니다.
빌드하려면 저장소 루트에서 다음을 실행하세요. 처음에는 오래 걸립니다.
  cd codex/codex-rs && cargo build -p chatengine-server --release`);
    return;
  }
  const provider = pickEnv(process.env, PROVIDER_KEYS);
  say("Codex 서버를 시작합니다.");
  try {
    engineStart = startEngine({
      root: join(dataDir, "engine"), port, token, provider,
      envFile: existsSync(ENGINE_ENV_FILE) ? ENGINE_ENV_FILE : undefined,
    });
    engine = await engineStart;
    // 값의 형식은 먼저 시작한 업무 서버가 검사했다.
    await configureEngine(engine.url, token, mcp, Number(process.env.AR_ENGINE_TIMEOUT_SEC || "90") * 1000);
  } catch (error) {
    say(`${error.message} AI 조사 없이 잔액만 조회합니다.`);
    const failed = engine;
    engine = null;
    engineStart = null;
    await failed?.stop();
    return;
  }
  const state = await createReadiness({ engineUrl: engine.url, engineToken: token })();
  if (state.ready) say("AI 조사 준비: 완료 (모델 응답은 첫 조사에서 확인됩니다)");
  else {
    say(`AI 조사 준비: 안 됨 (${state.code}). 잔액은 조회할 수 있습니다.`);
    if (state.code === "ENGINE_NOT_READY") {
      say("OPENAI_API_KEY를 넣거나 LLM_PROVIDER=ollama, OLLAMA_ENDPOINT, OLLAMA_MODEL을 지정했는지 확인하세요.");
    }
  }
}

async function main() {
  const options = readOptions();
  const dataDir = resolve(process.env.AR_DATA_DIR || join(homedir(), ".receivables-agent"));
  const ports = {
    app: process.env.AR_PORT || "4310", mcp: process.env.AR_MCP_PORT || "4311", engine: process.env.AR_ENGINE_PORT || "3013",
  };
  const engineToken = randomBytes(32).toString("base64url");
  const mcpToken = randomBytes(32).toString("base64url");
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => { void stop(0); });

  await buildWeb(ROOT, { ...systemEnv(process.env), HOME: homedir() }, (child) => { building = child; });
  if (stopping) return;
  const ready = await startServer({
    AR_PORT: ports.app, AR_MCP_PORT: ports.mcp, AR_DATA_DIR: dataDir,
    AR_ENGINE_URL: `http://127.0.0.1:${ports.engine}`, AR_ENGINE_TOKEN: engineToken, AR_MCP_TOKEN: mcpToken,
    AR_EXIT_ON_STDIN_CLOSE: "1",
    ...(process.env.AR_ENGINE_TIMEOUT_SEC ? { AR_ENGINE_TIMEOUT_SEC: process.env.AR_ENGINE_TIMEOUT_SEC } : {}),
    ...(process.env.AR_DEV_ORIGIN ? { AR_DEV_ORIGIN: process.env.AR_DEV_ORIGIN } : {}),
    ...(options.now ? { AR_NOW: options.now } : {}),
  });
  server.once("exit", () => {
    if (stopping) return;
    console.error("업무 서버가 끝나 모두 종료합니다.");
    void stop(1);
  });
  if (options.now) say(`시연 시계를 씁니다. 시작 시각 ${options.now} (실제 시각을 쓰려면 --real-clock)`);
  if (options.useEngine) {
    await startAi({
      dataDir, port: Number(ports.engine), token: engineToken,
      mcp: { url: `http://127.0.0.1:${ports.mcp}/mcp`, token: mcpToken },
    });
  } else say("Codex 서버 없이 잔액만 조회합니다.");
  if (stopping) return;
  engine?.child.once("exit", () => {
    if (stopping) return;
    console.error("Codex 서버가 끝나 모두 종료합니다.");
    void stop(1);
  });

  say(`\n미수금 조사: ${ready.url}`);
  for (const login of ready.logins) say(`  ${login.name}(${login.role === "manager" ? "담당자" : "조회자"}) ${login.url}`);
  say("끝내려면 Ctrl+C를 누르세요.");
}

main().catch((error) => {
  if (stopping) return;
  console.error(error.message);
  void stop(1);
});
