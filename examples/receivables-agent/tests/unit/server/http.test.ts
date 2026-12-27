import assert from "node:assert/strict";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../../../server/src/app.ts";
import { fileUsers } from "../../../server/src/http/users.ts";
import { createWorld, FakeInvestigator, tempDir } from "./helpers.ts";

const RUN = { asOf: "2026-12-24", stage: "balances" };

test("로그인 쿠키 속성과 세션 응답을 확인한다", async (t) => {
  const w = await createWorld(t);
  const { token } = fileUsers(w.usersPath).list()[0];
  const response = await fetch(`${w.url}/login?token=${token}`, { redirect: "manual" });
  assert.deepEqual([response.status, response.headers.get("location")], [303, "/investigations"]);
  const cookie = response.headers.get("set-cookie")!;
  assert.match(cookie, /^ar_session=[\w-]{43}; HttpOnly; SameSite=Strict; Path=\/$/);
  assert.ok(!cookie.includes(token));
  assert.equal((await fetch(`${w.url}/login?token=wrong`, { redirect: "manual" })).status, 401);
  const { body } = await w.v.get("/session");
  assert.deepEqual([body.user, body.now, body.today, body.ai],
    [{ id: "V", name: "V 조회자", role: "viewer" }, "2026-12-24T01:00:00.000Z", "2026-12-24", { ready: true, code: null }]);
  assert.equal((await fetch(`${w.url}/api/ar/v1/session`)).status, 401);
});

test("Origin, CSRF, 명령 키, Host를 검사한다", async (t) => {
  const w = await createWorld(t);
  const code = async (headers: Record<string, string>) => {
    const reply = await w.a.post("/runs", RUN, "key-1", headers);
    return [reply.status, reply.body.error?.code];
  };
  assert.deepEqual(await code({ Origin: "http://evil.example" }), [403, "BAD_ORIGIN"]);
  assert.deepEqual(await code({ Origin: "" }), [403, "BAD_ORIGIN"]);
  assert.deepEqual(await code({ "X-CSRF-Token": w.b.csrf }), [403, "BAD_CSRF"]);
  assert.deepEqual(await code({ "Idempotency-Key": "" }), [400, "KEY_REQUIRED"]);
  assert.deepEqual(await code({ Cookie: "ar_session=none" }), [401, "UNAUTHENTICATED"]);
  assert.deepEqual(await code({ "Content-Type": "text/plain" }), [415, "JSON_REQUIRED"]);
  assert.equal(w.count("SELECT count(*) FROM runs"), 0);
  assert.equal((await w.a.post("/runs", RUN, "key-1", { Origin: w.url.replace("127.0.0.1", "localhost") })).status, 202);

  const status = await new Promise((resolve, reject) => {
    request(`${w.url}/api/ar/v1/session`, { headers: { Host: "evil.example", Cookie: w.a.cookie } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on("error", reject).end();
  });
  assert.equal(status, 403);
});

test("잘못된 본문과 경로는 내부 정보를 드러내지 않는다", async (t) => {
  const w = await createWorld(t);
  const raw = (body: string) => fetch(`${w.url}/api/ar/v1/runs`, {
    method: "POST", body,
    headers: { Cookie: w.a.cookie, Origin: w.url, "X-CSRF-Token": w.a.csrf, "Idempotency-Key": "k", "Content-Type": "application/json" },
  });
  assert.equal((await raw("{")).status, 400);
  assert.equal((await raw("[]")).status, 400);
  assert.equal((await raw(JSON.stringify({ asOf: "가".repeat(40_000) }))).status, 413);
  assert.equal((await w.a.get("/unknown")).status, 404);
  assert.equal((await w.a.get("/runs/%E0%A4%A")).status, 400);
  assert.equal((await w.a.get("/runs/x/cancel")).status, 405);
});

test("정적 파일과 화면 주소를 제공하고 dist 밖은 막는다", async (t) => {
  const dir = tempDir(t);
  const webDist = join(dir, "dist");
  mkdirSync(join(webDist, "assets"), { recursive: true });
  writeFileSync(join(webDist, "index.html"), "<title>화면</title>");
  writeFileSync(join(webDist, "assets/app-1.js"), "1");
  writeFileSync(join(dir, "secret.txt"), "비밀");
  const app = createApp({
    dbPath: join(dir, "a.db"), users: fileUsers(join(dir, "users.json")), clock: { now: () => new Date() },
    investigator: new FakeInvestigator(), webDist, devOrigin: "http://localhost:5174", log: () => {},
  });
  t.after(() => app.stop());
  const { url } = await app.start();
  assert.equal((await fetch(`${url}/`, { redirect: "manual" })).headers.get("location"), "/investigations");
  for (const path of ["/investigations", "/investigations/run-1/cases/case-1"]) {
    const response = await fetch(url + path);
    assert.deepEqual([response.status, await response.text()], [200, "<title>화면</title>"]);
    assert.match(response.headers.get("content-security-policy")!, /default-src 'self'/);
  }
  assert.match((await fetch(`${url}/assets/app-1.js`)).headers.get("content-type")!, /javascript/);
  for (const path of ["/..%2fsecret.txt", "/assets/none.js", "/other"]) assert.equal((await fetch(url + path)).status, 404, path);
  assert.equal(statSync(join(dir, "a.db")).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, "users.json")).mode & 0o777, 0o600);
});

test("AR_DEV_ORIGIN으로 지정한 화면의 쓰기를 받는다", async (t) => {
  const dir = tempDir(t);
  const users = fileUsers(join(dir, "users.json"));
  const app = createApp({
    dbPath: join(dir, "a.db"), users, clock: { now: () => new Date("2026-12-24T01:00:00Z") },
    investigator: new FakeInvestigator(), devOrigin: "http://localhost:5174", log: () => {},
  });
  t.after(() => app.stop());
  const { url, logins } = await app.start();
  const cookie = (await fetch(logins[0].url, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const { csrfToken } = await (await fetch(`${url}/api/ar/v1/session`, { headers: { Cookie: cookie } })).json() as { csrfToken: string };
  const response = await fetch(`${url}/api/ar/v1/runs`, {
    method: "POST", body: JSON.stringify(RUN),
    headers: { Cookie: cookie, Origin: "http://localhost:5174", "X-CSRF-Token": csrfToken, "Idempotency-Key": "k", "Content-Type": "application/json" },
  });
  assert.equal(response.status, 202);
});
