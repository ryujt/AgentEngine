import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { tempDir } from "./helpers.ts";

const MAIN = join(import.meta.dirname, "../../../server/src/main.ts");

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function ready(server: ReturnType<typeof launch>): Promise<string> {
  return new Promise((resolve, reject) => {
    server.child.stdout.on("data", () => {
      const line = server.output.stdout.split("\n").find((item) => item.startsWith("AR_READY ") && item.endsWith("}"));
      if (line) resolve(line);
    });
    server.exit.then(() => reject(new Error(server.output.stderr)));
  });
}

function launch(t: TestContext, env: Record<string, string>) {
  const child = spawn(process.execPath, [MAIN], { env: { PATH: process.env.PATH, HOME: "/nonexistent", ...env } });
  t.after(() => { child.kill("SIGKILL"); });
  const output = { stdout: "", stderr: "" };
  child.stdout.on("data", (chunk) => { output.stdout += chunk; });
  child.stderr.on("data", (chunk) => { output.stderr += chunk; });
  const exit = new Promise<number | null>((resolve) => child.on("close", resolve));
  return { child, output, exit };
}

test("RUN-01 엔진이 없어도 main이 뜨고 AR_NOW로 잔액을 조회한 뒤 정상 종료한다", { timeout: 15_000 }, async (t) => {
  const [port, mcpPort, enginePort] = [await freePort(), await freePort(), await freePort()];
  const server = launch(t, {
    AR_DATA_DIR: join(tempDir(t), "data"), AR_PORT: String(port), AR_MCP_PORT: String(mcpPort),
    AR_ENGINE_URL: `http://127.0.0.1:${enginePort}`, AR_ENGINE_TOKEN: "engine-secret", AR_MCP_TOKEN: "mcp-secret",
    AR_NOW: "2026-12-24T09:00:00+09:00",
  });
  const line = await ready(server);
  const { url, logins } = JSON.parse(line.slice("AR_READY ".length));
  assert.equal(url, `http://127.0.0.1:${port}`);
  assert.deepEqual(logins.map((item: { userId: string; role: string }) => [item.userId, item.role]), [["A", "manager"], ["B", "manager"], ["V", "viewer"]]);
  const cookie = (await fetch(logins[0].url, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const session = await (await fetch(`${url}/api/ar/v1/session`, { headers: { Cookie: cookie } })).json();
  assert.deepEqual([session.today, session.ai.ready], ["2026-12-24", false]);
  const accepted = await fetch(`${url}/api/ar/v1/runs`, {
    method: "POST", body: JSON.stringify({ asOf: "2026-12-24", stage: "balances" }),
    headers: { Cookie: cookie, Origin: url, "X-CSRF-Token": session.csrfToken, "Idempotency-Key": "k", "Content-Type": "application/json" },
  });
  assert.equal(accepted.status, 202);
  server.child.kill("SIGTERM");
  assert.equal(await server.exit, 0);
  assert.ok(!/engine-secret|mcp-secret/.test(server.output.stdout + server.output.stderr));
});

test("잘못된 AR_NOW, 포트, 엔진 제한 시간은 시작 오류다", { timeout: 15_000 }, async (t) => {
  const cases: Record<string, string>[] = [{ AR_NOW: "2026-02-30T00:00:00Z" }, { AR_NOW: "내일" }, { AR_PORT: "0" }, { AR_ENGINE_TIMEOUT_SEC: "5" }];
  for (const env of cases) {
    const server = launch(t, { AR_DATA_DIR: join(tempDir(t), "data"), ...env });
    assert.equal(await server.exit, 1);
    assert.ok(!server.output.stdout.includes("AR_READY"));
    assert.match(server.output.stderr, /AR_NOW|AR_PORT|AR_ENGINE_TIMEOUT_SEC/);
  }
});

test("C2 두 번째 프로세스는 안내와 함께 끝나고 강제 종료 뒤에는 잠금이 남지 않는다", { timeout: 15_000 }, async (t) => {
  const AR_DATA_DIR = join(tempDir(t), "data");
  const env = async () => ({ AR_DATA_DIR, AR_PORT: String(await freePort()), AR_MCP_PORT: String(await freePort()), AR_ENGINE_URL: "http://127.0.0.1:1" });
  const first = launch(t, await env());
  await ready(first);
  const second = launch(t, await env());
  assert.equal(await second.exit, 1);
  assert.match(second.output.stderr, /이미 실행 중/);
  assert.ok(!second.output.stdout.includes("AR_READY"));
  first.child.kill("SIGKILL");
  await first.exit;
  const third = launch(t, await env());
  await ready(third);
});

test("C13 AR_EXIT_ON_STDIN_CLOSE=1이면 stdin이 닫힐 때만 정상 종료한다", { timeout: 15_000 }, async (t) => {
  const env = async (extra: Record<string, string>) => ({
    AR_DATA_DIR: join(tempDir(t), "data"), AR_PORT: String(await freePort()), AR_MCP_PORT: String(await freePort()), AR_ENGINE_URL: "http://127.0.0.1:1", ...extra,
  });
  const [linked, plain] = [launch(t, await env({ AR_EXIT_ON_STDIN_CLOSE: "1" })), launch(t, await env({}))];
  await Promise.all([ready(linked), ready(plain)]);
  linked.child.stdin.end();
  plain.child.stdin.end();
  const timeout = new Promise((resolve) => setTimeout(resolve, 3000, "계속 실행 중").unref());
  assert.equal(await Promise.race([linked.exit, timeout]), 0);
  assert.equal(plain.child.exitCode, null);
});
