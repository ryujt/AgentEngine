// scripts/start.mjs와 엔진 시작 코드를 검사한다. 앱 사본에서 실행해 작업 폴더의 web/dist를 건드리지 않는다.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ENGINE_BINARY, freePort, startEngine } from "../../scripts/lib/engine.ts";
import { SKIP_REASON } from "./lib/setup.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const PROVIDER = { LLM_PROVIDER: "openai", OPENAI_API_KEY: "fake-key", OPENAI_BASE_URL: "http://127.0.0.1:1/v1", OPENAI_MODEL: "m" };
const sleep = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check: () => boolean, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (check()) return true;
  return check();
}
function childrenOf(pid: number): { pid: number; command: string }[] {
  return execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" }).split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter((match) => match && Number(match[2]) === pid)
    .map((match) => ({ pid: Number(match![1]), command: match![3]! }));
}

let temp = "";
let app = "";
const spawned: ChildProcess[] = [];
before(() => {
  temp = mkdtempSync(join(tmpdir(), "receivables-launcher-"));
  app = join(temp, "examples/app");
  for (const name of ["scripts", "server", "skills", "db", "package.json", "web"]) {
    cpSync(join(ROOT, name), join(app, name), { recursive: true, filter: (path) => !path.includes("/web/dist") });
  }
  symlinkSync(join(ROOT, "node_modules"), join(app, "node_modules"));
});
after(() => {
  for (const child of spawned) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function environment(dataDir = mkdtempSync(join(temp, "data-"))): Promise<Record<string, string>> {
  return {
    PATH: process.env.PATH!, HOME: temp, ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    AR_DATA_DIR: dataDir, AR_PORT: String(await freePort()), AR_MCP_PORT: String(await freePort()), AR_ENGINE_PORT: String(await freePort()),
    AR_ENGINE_BINARY: ENGINE_BINARY,
  };
}
function launch(env: Record<string, string>, args: string[] = ["--no-engine"], root = app) {
  const child = spawn(process.execPath, [join(root, "scripts/start.mjs"), ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
  spawned.push(child);
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => { output += text; });
  child.stderr.setEncoding("utf8").on("data", (text: string) => { output += text; });
  const exited = new Promise<number | null>((resolve) => { child.once("exit", resolve); });
  return {
    child, exited, output: () => output,
    async ready() {
      await until(() => output.includes("끝내려면") || child.exitCode !== null, 40_000);
      assert.match(output, /끝내려면/);
    },
  };
}

test("오래된 web/dist를 새로 빌드한 화면으로 바꾼다", { timeout: 45_000 }, async () => {
  const dist = join(app, "web/dist");
  mkdirSync(join(dist, "assets"), { recursive: true });
  writeFileSync(join(dist, "index.html"), "OLD-BUILD");
  writeFileSync(join(dist, "assets/old.js"), "old");
  const run = launch(await environment());
  await run.ready();
  assert.match(readFileSync(join(dist, "index.html"), "utf8"), /<div id="root">/);
  assert.equal(existsSync(join(dist, "assets/old.js")), false);
  run.child.kill("SIGTERM");
  assert.equal(await run.exited, 0);
});

test("node_modules가 없으면 npm install을 안내한다", { timeout: 45_000 }, async () => {
  const bare = join(temp, "bare/app");
  cpSync(app, bare, { recursive: true, filter: (path) => !path.endsWith("node_modules") });
  mkdirSync(join(bare, "web/dist"), { recursive: true });
  writeFileSync(join(bare, "web/dist/index.html"), "OLD-BUILD");
  const run = launch(await environment(), ["--no-engine"], bare);
  assert.equal(await run.exited, 1);
  assert.match(run.output(), /npm install/);
});

test("빌드 중에 끝내면 빌드 프로세스도 끝난다", { timeout: 45_000 }, async () => {
  const run = launch(await environment());
  let build: { pid: number } | undefined;
  assert.ok(await until(() => Boolean(build = childrenOf(run.child.pid!).find((item) => /vite|npm/.test(item.command))), 10_000));
  run.child.kill("SIGTERM");
  assert.equal(await run.exited, 0);
  assert.equal(alive(build!.pid), false);
});

test("AR_DEV_ORIGIN을 업무 서버에 전달한다", { timeout: 45_000 }, async () => {
  const env: Record<string, string> = { ...await environment(), AR_DEV_ORIGIN: "http://localhost:5174" };
  const run = launch(env);
  await run.ready();
  const login = await fetch(/담당자\) (\S+)/.exec(run.output())![1]!, { redirect: "manual" });
  const cookie = login.headers.getSetCookie()[0]!.split(";")[0]!;
  const api = `http://127.0.0.1:${env.AR_PORT}/api/ar/v1`;
  const { csrfToken } = await (await fetch(`${api}/session`, { headers: { cookie } })).json() as { csrfToken: string };
  const post = async (origin: string) => (await fetch(`${api}/runs`, {
    method: "POST", body: '{"asOf":"2026-12-24","stage":"balances"}',
    headers: { cookie, origin, "x-csrf-token": csrfToken, "idempotency-key": "k1", "content-type": "application/json" },
  })).status;
  assert.equal(await post("http://localhost:5999"), 403);
  assert.equal(await post("http://localhost:5174"), 202);
  run.child.kill("SIGTERM");
  await run.exited;
});

test("업무 서버가 시작하지 못하면 엔진 폴더를 건드리지 않는다", { timeout: 45_000 }, async () => {
  const env = await environment();
  const settings = join(env.AR_DATA_DIR!, "engine/data/settings.json");
  mkdirSync(join(env.AR_DATA_DIR!, "engine/data"), { recursive: true });
  writeFileSync(settings, "다른 실행기의 설정");
  const blocker = createServer().listen(Number(env.AR_PORT), "127.0.0.1");
  try {
    const run = launch(env, []);
    assert.equal(await run.exited, 1);
    assert.equal(readFileSync(settings, "utf8"), "다른 실행기의 설정");
  } finally {
    blocker.close();
  }
});

test("바이너리가 없으면 건너뛴 것을 알리고 AR_REQUIRE_ENGINE=1이면 실패한다", { timeout: 45_000 }, async () => {
  const run = async (extra: Record<string, string>) => {
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const child = spawn(process.execPath, ["--test", join(ROOT, "tests/engine/agent.test.ts")], {
      env: { ...env, AR_REQUIRE_ENGINE: "", AR_ENGINE_BINARY: join(temp, "none"), ...extra },
    });
    let output = "";
    child.stdout.on("data", (text) => { output += text; });
    child.stderr.on("data", (text) => { output += text; });
    const code = await new Promise((resolve) => { child.once("exit", resolve); });
    return { code, output };
  };
  const skipped = await run({});
  assert.equal(skipped.code, 0);
  assert.match(skipped.output, /실제 엔진 시험을 건너뜁니다/);
  const required = await run({ AR_REQUIRE_ENGINE: "1" });
  assert.notEqual(required.code, 0);
});

describe("실제 엔진을 띄우는 실행기", { skip: SKIP_REASON }, () => {
  test("같은 포트로 두 번 띄워도 먼저 뜬 엔진의 설정이 남는다", { timeout: 45_000 }, async () => {
    const root = mkdtempSync(join(temp, "engine-"));
    const port = await freePort();
    const engine = await startEngine({ root, port, token: "one", provider: PROVIDER });
    try {
      const files = ["data/settings.json", "data/codex-home/config.toml"].map((name) => join(root, name));
      const saved = files.map((file) => readFileSync(file, "utf8"));
      await assert.rejects(startEngine({ root, port, token: "two", provider: PROVIDER }), /AR_ENGINE_PORT/);
      assert.deepEqual(files.map((file) => readFileSync(file, "utf8")), saved);
    } finally {
      await engine.stop();
    }
  });

  test("같은 데이터 폴더의 두 번째 실행은 먼저 뜬 엔진을 건드리지 않고 끝난다", { timeout: 45_000 }, async () => {
    const env: Record<string, string> = { ...await environment(), ...PROVIDER };
    const first = launch(env, []);
    await first.ready();
    const settings = join(env.AR_DATA_DIR!, "engine/data/settings.json");
    const saved = readFileSync(settings, "utf8");
    const second = launch({ ...await environment(env.AR_DATA_DIR), ...PROVIDER }, []);
    assert.equal(await Promise.race([second.exited, sleep(15_000).then(() => "계속 실행 중")]), 1);
    assert.equal(readFileSync(settings, "utf8"), saved);
    first.child.kill("SIGTERM");
    assert.equal(await first.exited, 0);
  });

  test("엔진을 띄우는 도중 Ctrl+C를 눌러도 프로세스가 남지 않는다", { timeout: 45_000 }, async () => {
    for (const wait of [0, 100, 250]) {
      const run = launch({ ...await environment(), ...PROVIDER }, []);
      assert.ok(await until(() => run.output().includes("Codex 서버를 시작합니다"), 20_000));
      await sleep(wait);
      const children = childrenOf(run.child.pid!);
      run.child.kill("SIGINT");
      assert.equal(await run.exited, 0);
      assert.ok(await until(() => children.every((item) => !alive(item.pid)), 3000), `${wait}ms`);
    }
  });

  test("실행기가 SIGKILL로 죽으면 업무 서버와 엔진도 끝난다", { timeout: 45_000 }, async () => {
    const run = launch({ ...await environment(), ...PROVIDER }, []);
    await run.ready();
    const children = childrenOf(run.child.pid!);
    const engine = children.find((item) => item.command.includes("chatengine-codex"))!;
    const server = children.find((item) => item.command.includes("server/src/main.ts"))!;
    assert.ok(engine && server);
    run.child.kill("SIGKILL");
    await run.exited;
    try {
      assert.ok(await until(() => !alive(engine.pid), 10_000), "엔진이 남았다");
      assert.ok(await until(() => !alive(server.pid), 10_000), "업무 서버가 남았다");
      assert.ok(await until(() => children.every((item) => !alive(item.pid)), 3000), "감시 프로세스가 남았다");
    } finally {
      for (const item of children) if (alive(item.pid)) process.kill(item.pid, "SIGKILL");
    }
  });

  test("시작할 때 플러그인 저장소에 접속하지 않는다", { timeout: 45_000 }, async () => {
    // 엔진은 PATH가 아니라 정해진 시스템 폴더에서 git을 찾는다. 가짜 git 대신 실제 프로세스를 본다.
    const root = mkdtempSync(join(temp, "engine-"));
    const gits = () => execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).split("\n")
      .filter((line) => line.includes(basename(root)) && /\bgit\b/.test(line));
    const engine = await startEngine({ root, port: await freePort(), token: "t", provider: PROVIDER });
    try {
      assert.equal(await until(() => gits().length > 0, 3000), false, "git을 실행했다");
    } finally {
      await engine.stop();
      for (const line of gits()) try { process.kill(Number.parseInt(line, 10), "SIGKILL"); } catch { /* 이미 끝났다. */ }
    }
  });
});
