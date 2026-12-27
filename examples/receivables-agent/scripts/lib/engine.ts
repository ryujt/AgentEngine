// 전용 Codex 서버를 띄우고 설정하고 내린다. 실행기(start.mjs)와 테스트가 함께 쓴다.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const EXAMPLE_ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const CODEX_ROOT = fileURLToPath(new URL("../../../../codex/", import.meta.url));
/** AR_ENGINE_BINARY는 바이너리를 다른 곳에 둘 때와 없는 상황을 시험할 때 쓴다. */
export const ENGINE_BINARY = process.env.AR_ENGINE_BINARY || join(CODEX_ROOT, "codex-rs/target/release/chatengine-codex");
export const ENGINE_ENV_FILE = join(CODEX_ROOT, ".env");
export const SKILLS_DIR = join(EXAMPLE_ROOT, "skills");

/** 엔진이 직접 읽는 공급자 변수. 업무 서버에는 넘기지 않는다. */
export const PROVIDER_KEYS = [
  "LLM_PROVIDER", "OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_MODEL",
  "OLLAMA_ENDPOINT", "OLLAMA_MODEL", "OLLAMA_API_KEY",
];
const SYSTEM_KEYS = ["PATH", "LANG", "LC_ALL", "TZ", "TMPDIR", "SSL_CERT_FILE", "SSL_CERT_DIR", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"];

export function pickEnv(source: NodeJS.ProcessEnv, keys: string[]): Record<string, string> {
  return Object.fromEntries(keys.flatMap((key) => (source[key] ? [[key, source[key]]] : [])));
}
export function systemEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  return pickEnv(source, SYSTEM_KEYS);
}

export interface EngineOptions {
  /** 이 서버만 쓰는 폴더. 아래에 data, workspace, home을 만든다. */
  root: string;
  port: number;
  token: string;
  provider: Record<string, string>;
  /** 공급자 변수가 비었을 때 읽을 파일 */
  envFile?: string;
  skillsDir?: string;
  binary?: string;
}

export interface Engine {
  url: string;
  child: ChildProcess;
  /** 엔진이 남긴 stderr의 끝부분. 시작 실패를 진단할 때만 쓴다. */
  log(): string;
  stop(): Promise<void>;
}

export async function startEngine(options: EngineOptions): Promise<Engine> {
  // 포트가 쓰이는 중이면 같은 폴더를 쓰는 엔진이 살아 있을 수 있다. 폴더를 건드리기 전에 확인한다.
  await assertPortFree(options.port);
  const provider = await resolveProvider(options.provider, options.envFile);
  const dataDir = join(options.root, "data");
  const workspace = join(options.root, "workspace");
  const home = join(options.root, "home");
  for (const dir of [options.root, dataDir, workspace, home]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
  }
  // 지난 토큰과 공급자가 남지 않게 매번 새로 만든다.
  await clearSecrets(options.root);
  // 엔진은 저장된 설정을 환경 변수보다 먼저 쓴다. 기능을 끈 설정으로 처음부터 시작해야
  // 플러그인 목록을 받으려고 github.com에 접속하지 않는다. 시작한 뒤의 PATCH로는 늦다.
  await writeFile(join(dataDir, "settings.json"), JSON.stringify({
    ...provider, ...ENGINE_SETTINGS, maxTurns: 30, timeoutMs: 90_000, mcpServers: {},
  }), { mode: 0o600 });

  const child = spawn(options.binary ?? ENGINE_BINARY, [], {
    cwd: workspace,
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...systemEnv(process.env),
      // 개인 HOME의 스킬과 설정이 섞이지 않게 한다.
      HOME: home,
      HOST: "127.0.0.1",
      PORT: String(options.port),
      CHATENGINE_ROOT: options.root,
      CHATENGINE_DATA_DIR: dataDir,
      CHATENGINE_WORKSPACE: workspace,
      CHATENGINE_SKILLS_DIR: options.skillsDir ?? SKILLS_DIR,
      CHATENGINE_ENV_FILE: join(options.root, "no.env"),
      CHATENGINE_API_TOKEN: options.token,
    },
  });
  watch(child);
  let tail = "";
  child.stderr!.setEncoding("utf8").on("data", (text: string) => { tail = (tail + text).slice(-8000); });
  let failed: Error | null = null;
  child.on("error", (error) => { failed = error; });

  const url = `http://127.0.0.1:${options.port}`;
  const engine: Engine = {
    url,
    child,
    log: () => tail,
    async stop() {
      await stopChild(child);
      await clearSecrets(options.root);
    },
  };
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (failed || child.exitCode !== null || child.signalCode !== null) break;
    try {
      const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) });
      const body = await response.json() as { implementation?: string; engineReady?: boolean };
      if (body.implementation === "codex" && body.engineReady === true) return engine;
    } catch { /* 아직 준비되지 않았다. */ }
    await delay(150);
  }
  await engine.stop();
  throw new Error("Codex 서버가 시작되지 않았습니다.");
}

/** 실행기가 SIGKILL로 죽으면 엔진을 끝낼 프로세스를 붙인다. Ctrl+C에 함께 죽지 않게 다른 그룹에 둔다. */
function watch(engine: ChildProcess): void {
  if (engine.pid === undefined) return;
  const watcher = spawn(process.execPath, [fileURLToPath(new URL("./watch-engine.mjs", import.meta.url)), String(engine.pid)], {
    detached: true, stdio: ["pipe", "ignore", "ignore"], env: systemEnv(process.env),
  });
  watcher.on("error", () => { /* 감시 없이도 엔진은 쓸 수 있다. */ });
  watcher.stdin!.on("error", () => {});
  watcher.unref();
  engine.once("exit", () => watcher.kill("SIGKILL"));
}

export interface ProviderSettings { provider: "openai" | "ollama"; apiKey: string; apiUrl: string; model: string }

/** 엔진의 from_environment(settings.rs)와 같은 규칙이다. 환경 변수가 .env 파일보다 우선한다. */
export async function resolveProvider(env: Record<string, string>, envFile?: string): Promise<ProviderSettings> {
  const file: Record<string, string | undefined> = envFile ? parseEnv(await readFile(envFile, "utf8")) : {};
  const get = (key: string) => env[key] || file[key] || undefined;
  if (get("LLM_PROVIDER")?.trim().toLowerCase() === "ollama") {
    const apiUrl = get("OLLAMA_ENDPOINT");
    if (!apiUrl) throw new Error("OLLAMA_ENDPOINT를 지정하세요.");
    return { provider: "ollama", apiKey: get("OLLAMA_API_KEY") ?? "", apiUrl, model: get("OLLAMA_MODEL") ?? "gpt-5" };
  }
  return {
    provider: "openai", apiKey: get("OPENAI_API_KEY") ?? "",
    apiUrl: get("OPENAI_BASE_URL") ?? "https://api.openai.com/v1", model: get("OPENAI_MODEL") ?? "gpt-5",
  };
}

/** 모델 공급자 키와 MCP 토큰이 든 설정 파일을 지운다. 대화 기록은 남긴다. */
async function clearSecrets(root: string): Promise<void> {
  await rm(join(root, "data/settings.json"), { force: true });
  await rm(join(root, "data/codex-home/config.toml"), { force: true });
}

/** 설계서의 시작 순서 3번. 끄지 못하는 엔진 기능이 있으므로 gateway의 도구 이름 검사도 유지한다. */
export async function configureEngine(
  url: string, token: string, mcp: { url: string; token: string }, timeoutMs = 90_000,
): Promise<void> {
  const response = await fetch(`${url}/api/settings`, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      ...ENGINE_SETTINGS,
      timeoutMs,
      mcpServers: { receivables: { url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } } },
    }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { code?: string } } | null;
    throw new Error(`Codex 설정을 적용하지 못했습니다(${response.status} ${body?.error?.code ?? ""}).`);
  }
}

/**
 * 조사에 필요 없는 엔진 기능을 끈다. 모델에게 셸, 이미지 보기, 하위 에이전트, 목표 관리 도구가 보이지 않는다.
 * MCP 리소스 조회 세 개와 request_user_input은 끄는 설정이 없어 남는다. 쓰면 gateway가 시도를 멈춘다.
 */
export const ENGINE_FEATURES: Record<string, boolean> = {
  shell_tool: false,
  unified_exec: false,
  view_image: false,
  multi_agent: false,
  goals: false,
  default_mode_request_user_input: false,
  apps: false,
  plugins: false,
  image_generation: false,
  tool_suggest: false,
  hooks: false,
  sleep_tool: false,
};

const ENGINE_SETTINGS = { approvalMode: "plan", webSearch: "disabled", features: ENGINE_FEATURES };

export async function stopChild(child: ChildProcess, graceMs = 8000): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => { child.once("exit", () => resolve()); });
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), graceMs);
  await exited;
  clearTimeout(timer);
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

async function assertPortFree(port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", () => reject(new Error(`포트 ${port}을(를) 이미 다른 프로그램이 쓰고 있습니다. AR_ENGINE_PORT로 바꿀 수 있습니다.`)));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve()));
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}
