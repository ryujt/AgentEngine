// RUN-01~08. 실제 서버, SQLite, MCP, 엔진을 쓰고 모델만 대역이다.
import { existsSync } from "node:fs";
import { ENGINE_ENV_FILE } from "../../scripts/lib/engine.ts";
import { answer, reads } from "./lib/model.ts";
import { NONE, badge, button, caseOf, evidence, expect, finished, investigate, openCase, row, runOf, submitRun, test, total, writes } from "./lib/test.ts";

test("RUN-01 Codex를 끈 채 잔액만 조회하면 4건 460만 원이고 모델 요청은 없다", async ({ model, launch, login }) => {
  const app = await launch({ engine: false });
  expect(app.output()).toContain("Codex 서버 없이 잔액만 조회합니다.");
  const a = await login(app, "A");
  await expect(a.page.getByText("첫 조사를 시작하세요")).toBeVisible();
  await expect(a.page.getByLabel("기준일")).toHaveValue("2026-12-24");
  await investigate(a.page, "balances");
  await expect(total(a.page)).toHaveText("4,600,000원");
  await expect(a.page.locator("tbody tr")).toHaveCount(4);
  await expect(a.page.locator("tbody .cause")).toHaveText(["조사 전", "조사 전", "조사 전", "조사 전"]);
  expect(model.requests).toHaveLength(0);
  expect(app.count("attempts")).toBe(0);

  await test.step("다른 단계로 바꿀 수 있고, 꺼진 Codex는 접수 단계에서 거절한다", async () => {
    a.allow(503);
    await a.page.getByLabel("조사 단계").selectOption("followup");
    await button(a.page, "조사 시작").click();
    await expect(badge(a.page)).toHaveText("연결 확인 필요");
    await expect(button(a.page, "잔액만 보기")).toBeVisible();
    expect(app.count("runs")).toBe(1);
  });
});

test("RUN-02 납기 전날은 0건 정상 완료, 다음 날은 I-101 한 건이다", async ({ launch, login }) => {
  const app = await launch({ engine: false });
  const a = await login(app, "A");
  await investigate(a.page, "balances", "2026-12-14");
  await expect(a.page.getByRole("heading", { name: "기한이 도래한 미수금이 없습니다" })).toBeVisible();
  await expect(a.page.locator("tbody tr")).toHaveCount(0);
  await investigate(a.page, "balances", "2026-12-15");
  await expect(a.page.locator("tbody tr")).toHaveCount(1);
  await expect(row(a.page, "I-101")).toContainText("대한상사");
  await expect(total(a.page)).toHaveText("100,000원");
});

test("RUN-04 공급자 키가 없으면 접수하지 않고, 호출이 거절되면 시도가 실패한다", async ({ model, launch, login }) => {
  test.skip(existsSync(ENGINE_ENV_FILE), "codex/.env가 키를 채우므로 키 없는 상태를 만들 수 없습니다.");
  const keyless = await launch({ provider: { LLM_PROVIDER: "openai", OPENAI_BASE_URL: model.url, OPENAI_MODEL: "fake-model" } });
  expect(keyless.output()).toContain("AI 조사 준비: 안 됨 (ENGINE_NOT_READY)");
  const a = await login(keyless, "A");
  a.allow(503);
  await button(a.page, "조사 시작").click();
  await expect(badge(a.page)).toHaveText("연결 확인 필요");
  expect(keyless.count("runs")).toBe(0);

  const app = await launch();
  for (const id of ["I-101", "I-102", "I-103", "I-104"] as const) model.on(id, () => [{ status: id === "I-101" ? 401 : 400 }]); // 401은 엔진이 몇 초 재시도한다
  const b = await login(app, "A");
  await submitRun(b.page, "followup");
  await finished(b.page, "조사 실패");
  await expect(b.page.locator("tbody .cause")).toHaveText(["조회 실패", "조회 실패", "조회 실패", "조회 실패"]);
  await expect(b.page.locator("main")).not.toContainText("원인 미확인");
});

test("RUN-05 두 건 처리 뒤 창을 닫고 다시 열어도 같은 조사가 이어진다", async ({ model, launch, login }) => {
  const app = await launch();
  const gate = model.hold("I-103");
  const a = await login(app, "A");
  const runId = await submitRun(a.page, "followup");
  await gate.arrived;
  await expect(a.page.getByText("2 / 4건 완료")).toBeVisible();
  const context = a.page.context();
  await a.page.close();

  const page = await context.newPage();
  await page.goto(app.url);
  await expect(page).toHaveURL(new RegExp(`runId=${runId}`));
  await expect(page.getByText("2 / 4건 완료")).toBeVisible();

  await test.step("결과 조회 연결만 끊었다 복구한다", async () => {
    a.allow("net::ERR_INTERNET_DISCONNECTED");
    await context.setOffline(true);
    await expect(page.getByRole("heading", { name: "조사 결과를 불러오지 못했습니다" })).toBeVisible();
    gate.release();
    await context.setOffline(false);
    await button(page, "결과 다시 조회").click();
  });
  await finished(page);
  await expect(page).toHaveURL(new RegExp(`runId=${runId}`));
  await expect(total(page)).toHaveText("4,600,000원");
  expect(app.count("runs")).toBe(1);
  expect(app.count("attempts")).toBe(4);
  expect(model.requests).toHaveLength(4 * 6);
});

test("RUN-06 I-103의 메일 조회만 실패하면 그 건만 다시 조사한다", async ({ model, launch, login }) => {
  const app = await launch();
  // 모델이 메일 도구의 인자를 틀려 실제 MCP 서버가 그 조회를 거절한다. 두 번째 시도는 정상이다.
  model.on("I-103", (turn) => turn.attempt > 1 ? [...reads(turn), answer(turn)]
    : [...reads(turn, ["search_emails"]), { tool: "search_emails", args: { scopeId: turn.scopeId, customer: "행복식품" } }, answer(turn)]);
  const a = await login(app, "A");
  const runId = await submitRun(a.page, "followup");
  await finished(a.page, "일부 실패");
  await expect(a.page.getByRole("heading", { name: "행복식품의 자료를 조회하지 못했습니다" })).toBeVisible();
  await expect(a.page.getByText("3건의 결과를 보존했습니다.")).toBeVisible();
  await expect(row(a.page, "I-103")).toContainText("조회 실패");
  await expect(total(a.page)).toHaveText("4,600,000원");
  const before = app.rows("SELECT id, case_id, result_json FROM attempts WHERE status='completed' ORDER BY id");
  expect(before).toHaveLength(3);

  await openCase(a.page, "I-103");
  await expect(a.page.locator(".opinion")).toContainText("자료 조회에 실패했습니다. 근거가 없다는 뜻은 아닙니다.");
  await expect(evidence(a.page, "search_emails").locator("summary")).toContainText("조회 실패");
  await expect(evidence(a.page, "search_emails")).toContainText("자료가 없다는 뜻은 아닙니다.");
  await expect(evidence(a.page, "get_payments").locator("summary")).toContainText("P-33");
  await a.page.getByRole("link", { name: "조사 목록" }).click();

  await button(a.page, "1건 재시도").click();
  await finished(a.page);
  await expect(a.page).toHaveURL(new RegExp(`runId=${runId}`));
  await expect(row(a.page, "I-103")).toContainText("원인 미확인");
  await expect(total(a.page)).toHaveText("4,600,000원");
  expect(app.rows("SELECT c.invoice_id AS id, count(*) AS n FROM attempts a JOIN cases c ON c.id=a.case_id GROUP BY 1 ORDER BY 1"))
    .toEqual([{ id: "I-101", n: 1 }, { id: "I-102", n: 1 }, { id: "I-103", n: 2 }, { id: "I-104", n: 1 }]);
  const after = app.rows("SELECT id, case_id, result_json FROM attempts WHERE status='completed' ORDER BY id");
  expect(after).toEqual(expect.arrayContaining(before));
  expect(app.count("runs")).toBe(1);
});

test("RUN-07 전체 실패를 다시 조사하다 중단하면 모델 연결이 닫히고 읽기 전용이 된다", async ({ model, launch, login }) => {
  const app = await launch();
  let recovered = false;
  for (const id of ["I-101", "I-102", "I-103", "I-104"] as const) model.on(id, (turn) => recovered ? [...reads(turn), answer(turn)] : [{ status: 400 }]);
  const a = await login(app, "A");
  const runId = await submitRun(a.page, "followup");
  await finished(a.page, "조사 실패");
  recovered = true;
  const gate = model.hold("I-102");
  await button(a.page, "4건 재시도").click();
  await gate.arrived;
  await expect(badge(a.page)).toHaveText("조사 중");
  await button(a.page, "조사 중단").click();
  await expect(badge(a.page)).toHaveText("중단됨");
  await expect(a.page.getByText("완료한 1건을 보존했습니다.")).toBeVisible();
  await expect.poll(() => gate.closed).toBe(true);
  gate.release();

  const { path } = await openCase(a.page, "I-101");
  await expect(a.page.locator(".opinion")).toContainText("반품 승인");
  await expect(a.page.getByText("지금은 이 제안을 저장할 수 없습니다.")).toBeVisible();
  await expect(button(a.page, "확인 기록 검토")).toHaveCount(0);
  const denied = await a.post(`${path}/decisions`, { version: 1, outcome: "approve", action: "review", payload: { note: "확인" } });
  expect([denied.status, denied.body.error.code]).toEqual([409, "RUN_NOT_REVIEWABLE"]);
  const again = await a.post(`/runs/${runId}/cancel`, {});
  expect([again.status, again.body.error.code]).toEqual([409, "RUN_FINISHED"]);
  const run = await runOf(a, runId);
  expect(run.cases.map((item) => item.status)).toEqual(["ready", "cancelled", "cancelled", "cancelled"]);
  expect(app.count("attempts", "status='active'")).toBe(0);
  expect(writes(app)).toEqual(NONE);
});

for (const seconds of [10, 90]) test(`RUN-07 엔진의 ${seconds}초 제한으로 네 건이 모두 시간 초과된다`, async ({ model, launch, login }) => {
  // 기본값 90초는 6분이 걸린다. 10초는 AR_ENGINE_TIMEOUT_SEC가 엔진까지 전달되는지도 확인한다.
  test.skip(seconds === 90 && !process.env.AR_E2E_SLOW, "6분이 걸립니다. AR_E2E_SLOW=1로 실행하세요.");
  test.setTimeout(480_000);
  const app = await launch(seconds === 90 ? {} : { env: { AR_ENGINE_TIMEOUT_SEC: String(seconds) } });
  const gates = (["I-101", "I-102", "I-103", "I-104"] as const).map((id) => model.hold(id));
  const a = await login(app, "A");
  await submitRun(a.page, "followup");
  await expect(badge(a.page)).toHaveText("조사 실패", { timeout: seconds * 4_600 });
  expect(app.rows("SELECT error_code FROM attempts")).toEqual(Array(4).fill({ error_code: "TIMEOUT" }));
  await openCase(a.page, "I-101");
  await expect(a.page.locator(".opinion")).toContainText("조사 시간이 초과됐습니다.");
  gates.forEach((gate) => gate.release());
});

test("RUN-08 잘못된 접수와 조회자의 접수는 실행과 모델 요청을 만들지 않는다", async ({ model, launch, login }) => {
  const app = await launch();
  const a = await login(app, "A");
  await a.page.getByLabel("기준일").fill("2026-12-25");
  await button(a.page, "조사 시작").click();
  await expect(a.page.getByRole("alert")).toHaveText("기준일은 오늘 이후일 수 없습니다.");
  const status = async (body: unknown) => (await a.post("/runs", body)).status;
  expect(await status({ asOf: "2026-02-30", stage: "followup" })).toBe(422);
  expect(await status({ asOf: "2026-12-25", stage: "followup" })).toBe(422);
  expect(await status({ asOf: "2026-12-24", stage: "payout" })).toBe(422);
  const v = await login(app, "V");
  expect((await v.post("/runs", { asOf: "2026-12-24", stage: "followup" })).status).toBe(403);
  expect(app.count("runs")).toBe(0);
  expect(model.requests).toHaveLength(0);
});

test("진행 중인 건과 조치 없음 제안은 승인할 수 없다 (DEC-05), 조회자의 결정은 403이다", async ({ model, launch, login }) => {
  const app = await launch();
  const gate = model.hold("I-104");
  const a = await login(app, "A");
  const runId = await submitRun(a.page, "followup");
  await gate.arrived;
  const decide = { version: 1, outcome: "approve", action: "review", payload: { note: "확인" } };
  const { path } = await openCase(a.page, "I-101");
  await expect(a.page.getByText("조사가 끝난 뒤 검토할 수 있습니다.")).toBeVisible();
  expect((await a.post(`${path}/decisions`, decide)).status).toBe(409);
  const running = (await runOf(a, runId)).cases.find((item) => item.invoiceId === "I-104")!;
  expect((await a.post(`/runs/${runId}/cases/${running.caseId}/decisions`, { ...decide, action: "schedule", payload: { dueAt: "2026-12-30T00:00:00Z" } })).status).toBe(409);
  gate.release();
  await expect(button(a.page, "확인 기록 검토")).toBeVisible({ timeout: 20_000 });

  const v = await login(app, "V");
  expect((await v.post(`${path}/decisions`, decide)).status).toBe(403);

  await a.page.goto("/investigations?new=1");
  await investigate(a.page, "evidence");
  const none = await openCase(a.page, "I-103");
  expect((await caseOf(a, none.path)).action).toBe("none");
  expect((await a.post(`${none.path}/decisions`, { ...decide, action: "draft", payload: { subject: "제목", body: "본문" } })).status).toBe(409);
  expect(writes(app)).toEqual(NONE);
});
