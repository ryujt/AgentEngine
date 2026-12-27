// RACE-01~10. RACE-05의 늦은 성공과 RACE-06의 저장 직전 경합은 단위 시험에 맡긴다.
import { answer, reads } from "./lib/model.ts";
import { NONE, button, dialog, expect, finished, investigate, newRun, openCase, row, submitRun, test, total, writes } from "./lib/test.ts";

const PAY_103 = ["add-payment", "--invoice", "I-103", "--amount", "300000", "--date", "2026-12-24"];

test("RACE-01 승인 직전에 입금이 반영되면 초안을 저장하지 않는다", async ({ launch, login }) => {
  const app = await launch();
  const a = await login(app, "A");
  await investigate(a.page);
  await openCase(a.page, "I-103");
  await button(a.page, "확인 요청 초안 검토").click();
  await app.operator(...PAY_103);
  a.allow(409);
  const answered = a.page.waitForResponse((response) => response.request().method() === "POST");
  await button(a.page, "초안 승인 및 저장").click();
  expect((await answered).status()).toBe(409);
  await expect(a.page.locator("#result")).toContainText("자료가 변경됐습니다");
  await expect(dialog(a.page)).toHaveCount(0);
  await expect(button(a.page, "확인 요청 초안 검토")).toHaveCount(0);
  expect(writes(app)).toEqual(NONE);
  await a.page.getByRole("link", { name: "새 조사로 이동" }).click();
  await investigate(a.page);
  await expect(row(a.page, "I-103")).toHaveCount(0);
  await expect(total(a.page)).toHaveText("4,300,000원");
});

test("RACE-02 승인한 뒤 입금이 반영되면 원문을 두고 변경만 알린다", async ({ launch, login }) => {
  const app = await launch();
  const a = await login(app, "A");
  await investigate(a.page);
  await openCase(a.page, "I-103");
  await button(a.page, "확인 요청 초안 검토").click();
  await dialog(a.page).getByLabel("본문").fill("차액 300,000원의 내역을 알려 주세요.");
  await button(a.page, "초안 승인 및 저장").click();
  await expect(a.page.locator("#result")).toContainText("미발송");
  const saved = app.rows("SELECT * FROM decisions");
  await app.operator(...PAY_103);
  await a.page.reload();
  await expect(a.page.locator("#result")).toContainText("차액 300,000원의 내역을 알려 주세요.");
  await expect(a.page.locator("#result")).toContainText("이후 자료가 변경됐습니다. 위 기록은 조사 당시 기준입니다.");
  expect(app.rows("SELECT * FROM decisions")).toEqual(saved);
  expect(writes(app)).toEqual({ decisions: 1, followups: 0, checks: 0, audits: 1 });
});

for (const [first, title] of [["approve", "승인이 먼저면 일정 1건"], ["reject", "반려가 먼저면 일정 0건"]] as const) {
  test(`RACE-03 두 담당자의 결정은 먼저 저장한 것만 유효하다: ${title}`, async ({ launch, login }) => {
    const app = await launch();
    const a = await login(app, "A");
    await investigate(a.page);
    await openCase(a.page, "I-104");
    const b = await login(app, "B");
    await b.page.goto(a.page.url());
    await button(a.page, "재확인 일정 검토").click();
    await button(b.page, "반려").click();
    await dialog(b.page).getByLabel("반려 사유").fill("전화로 확인하겠습니다.");
    const approve = { client: a, submit: button(a.page, "일정 승인 및 등록"), text: "재확인 일정을 등록했습니다" };
    const reject = { client: b, submit: button(b.page, "반려 확정"), text: "전화로 확인하겠습니다." };
    const [winner, loser] = first === "approve" ? [approve, reject] : [reject, approve];
    await winner.submit.click();
    await expect(winner.client.page.locator("#result")).toContainText(winner.text);
    loser.client.allow(409);
    await loser.submit.click();
    await expect(loser.client.page.getByText("저장된 기록을 다시 불러왔습니다.")).toBeVisible();
    await expect(loser.client.page.locator("#result")).toContainText(winner.text);
    expect(app.rows("SELECT outcome FROM decisions")).toEqual([{ outcome: first }]);
    expect(app.count("followups")).toBe(first === "approve" ? 1 : 0);
  });
}

test("RACE-04 저장 응답을 잃어도 같은 키로 결과를 되찾고 중복 저장하지 않는다", async ({ launch, login }) => {
  const app = await launch();
  const a = await login(app, "A");
  await investigate(a.page);
  a.allow("net::ERR_CONNECTION_RESET");
  let sent: { key: string; body: any; answer: any } | null = null;
  // 요청은 서버까지 보내 커밋시키고 응답만 버린다. 첫 결과 조회도 끊는다.
  const lose = async () => {
    await a.page.route("**/decisions", async (route) => {
      const response = await route.fetch();
      sent = { key: route.request().headers()["idempotency-key"]!, body: route.request().postDataJSON(), answer: { status: response.status(), body: await response.json() } };
      await route.abort("connectionreset");
    });
    await a.page.route("**/commands/*", (route) => route.abort("connectionreset"), { times: 1 });
  };
  await lose();
  const { path } = await openCase(a.page, "I-103");
  await button(a.page, "확인 요청 초안 검토").click();
  await button(a.page, "초안 승인 및 저장").click();
  await expect(dialog(a.page)).toContainText("응답이 끊겼습니다. 같은 요청의 저장 결과를 확인하세요.");
  await expect(dialog(a.page).getByLabel("본문")).toBeDisabled();
  await button(a.page, "저장 결과 확인").click();
  await expect(a.page.locator("#result")).toContainText("초안을 저장했습니다 · 미발송");
  const { key, body, answer: original } = sent!;
  expect(original.status).toBe(201);
  expect(await a.get(`/commands/${key}`)).toEqual({ status: 200, body: { status: 201, response: original.body } });
  expect(await a.post(`${path}/decisions`, body, key)).toEqual(original);
  const reused = await a.post(`${path}/decisions`, { ...body, payload: { subject: "다른 제목", body: "다른 본문" } }, key);
  expect([reused.status, reused.body.error.code]).toEqual([409, "KEY_REUSED"]);
  expect(writes(app)).toEqual({ decisions: 1, followups: 0, checks: 0, audits: 1 });

  await test.step("응답을 잃은 채 새로 고쳐도 결과를 되찾는다", async () => {
    await a.page.unrouteAll();
    await a.page.getByRole("link", { name: "조사 목록" }).click();
    await openCase(a.page, "I-104");
    await lose();
    await button(a.page, "재확인 일정 검토").click();
    await button(a.page, "일정 승인 및 등록").click();
    await expect(dialog(a.page)).toContainText("응답이 끊겼습니다.");
    await a.page.reload();
    await expect(a.page.locator("#result")).toContainText("재확인 일정을 등록했습니다");
    expect(writes(app)).toEqual({ decisions: 2, followups: 1, checks: 0, audits: 2 });
  });
});

test("RACE-04 조사 접수의 응답을 잃어도 조사는 하나만 생긴다", async ({ launch, login }) => {
  const app = await launch({ engine: false });
  const a = await login(app, "A");
  a.allow("net::ERR_CONNECTION_RESET");
  await a.page.route("**/api/ar/v1/runs", async (route) => { await route.fetch(); await route.abort("connectionreset"); });
  await investigate(a.page, "balances");
  await expect(a.page.locator("tbody tr")).toHaveCount(4);
  expect(app.count("runs")).toBe(1);
});

test("RACE-05 실패한 시도의 조회 범위로는 다음 시도에서 자료를 받지 못한다", async ({ model, launch, login }) => {
  let old = "";
  model.on("I-102", (turn) => {
    if (turn.attempt === 1) { old = turn.scopeId; return [...reads(turn), { status: 400 }]; }
    return [{ tool: "get_contract", args: { scopeId: old } }, ...reads(turn), answer(turn)];
  });
  const app = await launch();
  const a = await login(app, "A");
  await submitRun(a.page, "followup");
  await finished(a.page, "일부 실패");
  await button(a.page, "1건 재시도").click();
  await finished(a.page);
  await expect(row(a.page, "I-102")).toContainText("조건부 할인");
  const outputs = model.requests.filter((item) => item.turn.invoiceId === "I-102" && item.turn.attempt === 2).at(-1)!
    .body.input.filter((item: any) => item.type === "function_call_output");
  expect(JSON.stringify(outputs[0])).toContain("SCOPE_EXPIRED");
  expect(JSON.stringify(outputs[0])).not.toContain("C-22");
});

test("RACE-07 업무 서버를 강제로 죽였다 켜면 진행 중이던 건만 실패하고 대기 건은 이어진다", async ({ model, launch, login }) => {
  const app = await launch();
  const gate = model.hold("I-102");
  const a = await login(app, "A");
  const runId = await submitRun(a.page, "followup");
  await gate.arrived;
  await expect(a.page.getByText("1 / 4건 완료")).toBeVisible();
  const kept = app.rows("SELECT id, result_json FROM attempts WHERE status='completed'");
  await a.page.context().close();
  expect(await app.crashServer()).toBe(1);
  expect(app.output()).toContain("업무 서버가 끝나 모두 종료합니다.");
  expect((await app.stop()).leftovers).toEqual([]);
  gate.release();

  const again = await launch({ from: app });
  const b = await login(again, "A");
  await expect(b.page).toHaveURL(new RegExp(runId));
  await finished(b.page, "일부 실패");
  expect(again.rows("SELECT id, result_json FROM attempts WHERE status='completed'")).toEqual(expect.arrayContaining(kept));
  expect(again.rows("SELECT c.invoice_id AS id, c.status, count(*) AS n FROM cases c JOIN attempts a ON a.case_id=c.id GROUP BY c.id ORDER BY 1"))
    .toEqual([{ id: "I-101", status: "ready", n: 1 }, { id: "I-102", status: "failed", n: 1 }, { id: "I-103", status: "ready", n: 1 }, { id: "I-104", status: "ready", n: 1 }]);
  await openCase(b.page, "I-102");
  await expect(b.page.locator(".opinion")).toContainText("서버가 다시 시작돼 조사가 중단됐습니다.");
  await b.page.getByRole("link", { name: "조사 목록" }).click();
  await button(b.page, "1건 재시도").click();
  await finished(b.page);
  expect(again.count("attempts")).toBe(5);
});

test("RACE-08 편집 중 권한을 잃으면 글을 지우고, 조회 권한도 잃으면 모두 숨긴다", async ({ launch, login }) => {
  const app = await launch();
  const a = await login(app, "A");
  await investigate(a.page);
  await openCase(a.page, "I-103");
  await button(a.page, "확인 요청 초안 검토").click();
  await dialog(a.page).getByLabel("본문").fill("비밀 편집값");
  await app.operator("set-role", "--user", "A", "--role", "viewer");
  a.allow(403);
  await button(a.page, "초안 승인 및 저장").click();
  await expect(dialog(a.page)).toHaveCount(0);
  await expect(a.page.locator("body")).not.toContainText("비밀 편집값");
  expect(await a.page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }))).not.toContain("비밀 편집값");
  expect(writes(app)).toEqual(NONE);
  await a.page.reload();
  await expect(a.page.getByText("담당자만 저장할 수 있습니다.")).toBeVisible();
  await expect(button(a.page, "확인 요청 초안 검토")).toHaveCount(0);

  await app.operator("set-role", "--user", "A", "--role", "none");
  await a.page.getByRole("link", { name: "조사 목록" }).click();
  await expect(a.page.getByRole("heading", { name: "조회 권한이 없습니다" })).toBeVisible();
  await expect(a.page.locator("body")).not.toContainText(/행복식품|I-103|300,000|4,600,000/);
  await a.page.goBack();
  await expect(a.page.getByRole("heading", { name: "이 자료를 열 수 없습니다" })).toBeVisible();
  await expect(a.page.locator("body")).not.toContainText(/행복식품|I-103|300,000/);
});

test("RACE-09 같은 자료의 다른 조사는 기존 승인으로 잇고, 미결 일정이 있으면 새 일정을 막는다", async ({ model, launch, login }) => {
  const app = await launch();
  const a = await login(app, "A");
  await investigate(a.page);
  await newRun(a.page);
  const second = await investigate(a.page);
  await openCase(a.page, "I-104");
  await button(a.page, "재확인 일정 검토").click();
  await button(a.page, "일정 승인 및 등록").click();
  await expect(a.page.locator("#result")).toContainText("재확인 일정을 등록했습니다");
  const [other] = app.rows("SELECT id, run_id FROM cases WHERE invoice_id='I-104' AND run_id<>?", second);
  await a.page.goto(`/investigations/${other!.run_id}/cases/${other!.id}`);
  await expect(a.page.locator("#result")).toContainText("다른 조사에서 승인한 기록입니다.");
  await expect(button(a.page, "재확인 일정 검토")).toHaveCount(0);
  await a.page.getByRole("link", { name: "승인한 조사 건 열기" }).click();
  await expect(a.page).toHaveURL(new RegExp(second));

  await app.operator("add-email", "--invoice", "I-104", "--id", "M-45", "--date", "2026-12-24", "--excerpt", "입금일은 그대로 12월 29일입니다.", "--promised-date", "2026-12-29", "--promised-won", "4000000");
  model.on("I-104", (turn) => [...reads(turn), answer(turn, { evidenceIds: ["I-104", "M-44", "M-45"] })]);
  await newRun(a.page);
  await investigate(a.page);
  const { path } = await openCase(a.page, "I-104");
  await expect(a.page.locator(".opinion .tag")).toHaveText("입금 약속");
  await expect(button(a.page, "재확인 일정 검토")).toHaveCount(0);
  const blocked = await a.post(`${path}/decisions`, { version: 1, outcome: "approve", action: "schedule", payload: { dueAt: "2026-12-30T00:00:00Z" } });
  expect([blocked.status, blocked.body.error.code]).toEqual([409, "FOLLOWUP_OPEN"]);
  expect(app.count("followups")).toBe(1);
  expect(app.count("decisions")).toBe(1);
});

test("RACE-10 두 담당자가 같은 버전으로 재확인하면 한 건만 기록된다", async ({ launch, login, scheduled }) => {
  const app = await launch({ seed: scheduled.dataDir, now: "2026-12-30T09:00:00+09:00", engine: false });
  const a = await login(app, "A");
  const b = await login(app, "B");
  for (const client of [a, b]) {
    client.allow(409);
    await client.page.getByRole("link", { name: "우리산업 I-104 일정 열기" }).click();
    await expect(button(client.page, "입금 재확인")).toBeVisible();
  }
  const answered = [a, b].map((client) => client.page.waitForResponse((response) => response.request().method() === "POST"));
  await Promise.all([a, b].map((client) => button(client.page, "입금 재확인").click()));
  const statuses = (await Promise.all(answered)).map((response) => response.status());
  expect([...statuses].sort()).toEqual([201, 409]);
  for (const client of [a, b]) await expect(client.page.locator("#result")).toContainText("아직 4,000,000원이 남았습니다");
  await expect((statuses[0] === 409 ? a : b).page.getByText("다른 창에서 먼저 확인했습니다.")).toBeVisible();
  expect(app.rows("SELECT version, balance_won FROM checks")).toEqual([{ version: 2, balance_won: 4_000_000 }]);
});
