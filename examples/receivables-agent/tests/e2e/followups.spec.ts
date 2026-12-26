// CHK-01~07. 승인된 I-104 일정이 있는 자료 폴더를 늦은 시각으로 다시 열어 확인한다.
import type { App } from "./lib/app.ts";
import { badge, button, dialog, expect, investigate, newRun, row, test, total } from "./lib/test.ts";

const DUE = "2026-12-30T09:00:00+09:00";
const pay = (app: App, amount: number, date: string) => app.operator("add-payment", "--invoice", "I-104", "--amount", String(amount), "--date", date);
const checks = (app: App) => app.rows("SELECT balance_won, status FROM checks ORDER BY version").map((item) => [item.balance_won, item.status]);

test("CHK-01 08:59에는 직접 요청해도 409, 09:00에는 확인할 수 있다", async ({ launch, login, scheduled }) => {
  const early = await launch({ seed: scheduled.dataDir, now: "2026-12-30T08:59:00+09:00", engine: false });
  const a = await login(early, "A");
  const path = `/investigations/${scheduled.runId}/cases/${scheduled.caseId}`;
  await a.page.goto(path);
  await expect(a.page.locator("#result")).toContainText("재확인 일정을 등록했습니다");
  await expect(button(a.page, "입금 재확인")).toHaveCount(0);
  const refused = await a.post(`/followups/${scheduled.followupId}/checks`, { version: 1 });
  expect([refused.status, refused.body.error.code]).toEqual([409, "NOT_DUE"]);
  await early.stop();
  const app = await launch({ from: early, now: DUE, engine: false });
  const b = await login(app, "A");
  await expect(b.page.getByRole("region", { name: "미결 일정 1건" })).toContainText("지금 확인 가능");
  await b.page.goto(path);
  await expect(b.page.locator("#result")).toContainText("지금 입금을 확인할 수 있습니다");
  await expect(button(b.page, "입금 재확인")).toBeEnabled();
  expect(checks(app)).toEqual([]);
});

test("CHK-02 미입금과 일부 입금은 차례로 기록되고 미결로 남는다", async ({ launch, login, scheduled }) => {
  const app = await launch({ seed: scheduled.dataDir, now: DUE, engine: false });
  const a = await login(app, "A");
  await a.page.getByRole("link", { name: "우리산업 I-104 일정 열기" }).click();
  await button(a.page, "입금 재확인").click();
  await expect(a.page.locator("#result")).toContainText("아직 4,000,000원이 남았습니다");
  await pay(app, 3_000_000, "2026-12-30");
  await button(a.page, "입금 재확인").click();
  await expect(a.page.locator("#result")).toContainText("입금 후 1,000,000원이 남았습니다");
  await expect(a.page.locator(".case-title .tag")).toHaveText("일부 입금");
  await expect(button(a.page, "입금 재확인")).toBeEnabled();
  expect(checks(app)).toEqual([[4_000_000, "open"], [1_000_000, "open"]]);
  expect(app.count("followups", "status='open'")).toBe(1);
});

test("CHK-03 다음 달에 재확인해도 0원이면 종료하고 당시 잔액은 남는다", async ({ launch, login, scheduled }) => {
  const app = await launch({ seed: scheduled.dataDir, now: "2027-01-01T10:00:00+09:00", engine: false });
  await pay(app, 4_000_000, "2026-12-29");
  const a = await login(app, "A");
  await a.page.getByRole("link", { name: "우리산업 I-104 일정 열기" }).click();
  await button(a.page, "입금 재확인").click();
  await expect(a.page.locator("#result")).toContainText("정산 확인 · 현재 잔액 0원");
  await expect(a.page.locator("#result")).toContainText("2027. 1. 1 10:00 KST 확인");
  await expect(a.page.locator(".balance dd").last()).toHaveText("4,000,000원");
  await expect(button(a.page, "입금 재확인")).toHaveCount(0);
  expect(checks(app)).toEqual([[0, "settled"]]);
  expect(app.rows("SELECT status FROM followups")).toEqual([{ status: "settled" }]);
});

test("CHK-04 초과 입금은 별도 대조로 보내고 다른 청구서에서 빼지 않는다", async ({ launch, login, scheduled }) => {
  const app = await launch({ seed: scheduled.dataDir, now: DUE, engine: false });
  await pay(app, 4_100_000, "2026-12-30");
  const a = await login(app, "A");
  await a.page.getByRole("link", { name: "우리산업 I-104 일정 열기" }).click();
  await button(a.page, "입금 재확인").click();
  await expect(a.page.locator("#result")).toContainText("100,000원 초과 입금");
  await expect(a.page.locator("#result")).toContainText("현재 잔액은 −100,000원입니다. 배정 내역을 별도로 대조하세요.");
  expect(checks(app)).toEqual([[-100_000, "exception"]]);
  await newRun(a.page);
  await investigate(a.page, "balances", "2026-12-30");
  await expect(total(a.page)).toHaveText("600,000원");
  await expect(row(a.page, "I-104")).toHaveCount(0);
});

test("CHK-05 장부를 읽지 못하면 이력을 남기지 않고, 복구 뒤 한 번만 기록한다", async ({ launch, login, scheduled }) => {
  const app = await launch({ seed: scheduled.dataDir, now: DUE, engine: false });
  await pay(app, 4_000_000, "2026-12-29");
  const a = await login(app, "A");
  await a.page.getByRole("link", { name: "우리산업 I-104 일정 열기" }).click();
  await expect(button(a.page, "입금 재확인")).toBeVisible();
  app.sabotage("ALTER TABLE payments RENAME TO payments_off");
  a.allow(503);
  await button(a.page, "입금 재확인").click();
  await expect(a.page.locator("#result")).toContainText("입금 재확인 실패");
  await expect(a.page.locator(".case-title .tag")).toHaveText("재확인 실패");
  app.sabotage("ALTER TABLE payments_off RENAME TO payments");
  expect(checks(app)).toEqual([]);
  await button(a.page, "다시 확인").click();
  await expect(a.page.locator("#result")).toContainText("정산 확인 · 현재 잔액 0원");
  expect(checks(app)).toEqual([[0, "settled"]]);
});

test("CHK-06 조회자, 끝난 일정, 없는 일정의 재확인을 구분해 거절한다", async ({ launch, login, scheduled }) => {
  const app = await launch({ seed: scheduled.dataDir, now: DUE, engine: false });
  await pay(app, 4_000_000, "2026-12-29");
  const v = await login(app, "V");
  await v.page.getByRole("link", { name: "우리산업 I-104 일정 열기" }).click();
  await expect(v.page.locator("#result")).toContainText("담당자가 입금을 확인할 수 있습니다.");
  await expect(button(v.page, "입금 재확인")).toHaveCount(0);
  const path = `/followups/${scheduled.followupId}/checks`;
  expect((await v.post(path, { version: 1 })).status).toBe(403);
  expect(checks(app)).toEqual([]);
  const a = await login(app, "A");
  expect((await a.post(path, { version: 1 })).status).toBe(201);
  expect((await a.post(path, { version: 2 })).body.error.code).toBe("FOLLOWUP_CLOSED");
  expect((await a.post(path, { version: 2 })).status).toBe(409);
  expect((await a.post("/followups/followup-none/checks", { version: 1 })).status).toBe(404);
  expect(checks(app)).toEqual([[0, "settled"]]);
});

test("CHK-07 다른 기준일의 0건 조사에서도 미결 일정이 보이고, 정산하면 사라진다", async ({ launch, login, scheduled }) => {
  const before = await launch({ seed: scheduled.dataDir, engine: false });
  const a = await login(before, "A");
  await newRun(a.page);
  await investigate(a.page, "balances", "2026-12-14");
  await expect(a.page.getByText("기한이 도래한 미수금이 없습니다")).toBeVisible();
  await expect(a.page.getByRole("region", { name: "이전 조사의 미결 일정 1건" })).toBeVisible();
  await a.page.getByRole("link", { name: "우리산업 I-104 일정 열기" }).click();
  await expect(a.page).toHaveURL(new RegExp(`${scheduled.runId}/cases/${scheduled.caseId}`));
  await before.stop();
  const app = await launch({ from: before, now: DUE, engine: false });
  await pay(app, 4_000_000, "2026-12-29");
  const b = await login(app, "A");
  await expect(badge(b.page)).toHaveText("조사 완료");
  await b.page.getByRole("link", { name: "우리산업 I-104 일정 열기" }).click();
  await button(b.page, "입금 재확인").click();
  await expect(b.page.locator("#result")).toContainText("정산 확인");
  await expect(dialog(b.page)).toHaveCount(0);
  await b.page.goto("/investigations");
  await expect(badge(b.page)).toHaveText("조사 완료");
  await expect(b.page.getByText("미결 일정")).toHaveCount(0);
});
