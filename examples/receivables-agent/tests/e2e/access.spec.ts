// 키보드만으로 한 건 승인하기, 390px 폭의 주요 흐름, 터미널에 나온 로그인 주소.
import type { Locator, Page } from "@playwright/test";
import { badge, button, dialog, expect, finished, investigate, openCase, test, total, writes } from "./lib/test.ts";

/** Tab만으로 목표까지 간다. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let step = 0; step < 40; step += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab 40번으로 목표에 닿지 못했습니다.");
}

test("키보드만으로 조사를 시작해 한 건을 승인한다", async ({ launch, login }) => {
  const app = await launch();
  const { page } = await login(app, "A");
  await expect(button(page, "조사 시작")).toBeVisible();
  await tabTo(page, button(page, "조사 시작"));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/runId=/);
  await finished(page);
  await tabTo(page, page.getByRole("link", { name: /I-101 조사 내역/ }));
  await page.keyboard.press("Enter");
  const open = button(page, "확인 기록 검토");
  await expect(open).toBeVisible();
  await tabTo(page, open);
  await page.keyboard.press("Enter");
  await expect(dialog(page).getByRole("textbox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog(page).getByRole("textbox")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("키보드로 확인했습니다.");
  await tabTo(page, button(page, "기록 승인 및 저장"));
  await page.keyboard.press("Enter");
  await expect(page.locator("#result")).toContainText("키보드로 확인했습니다.");
  await expect(page.locator("#result")).toBeFocused();
  expect(writes(app)).toEqual({ decisions: 1, followups: 0, checks: 0, audits: 1 });
});

for (const width of [390, 1440]) {
  test(`${width}px에서 조사, 근거 확인, 일정 승인을 마친다`, async ({ launch, login }, info) => {
    const app = await launch();
    const { page } = await login(app, "A", { viewport: { width, height: 844 }, hasTouch: width === 390 });
    const settled = async (name: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${name} 가로 넘침`).toBeLessThanOrEqual(0);
      await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
    };
    await expect(page.getByText("첫 조사를 시작하세요")).toBeVisible();
    await settled("1-first");
    await investigate(page);
    await expect(total(page)).toHaveText("4,600,000원");
    await settled("2-list");
    await openCase(page, "I-104");
    await expect(button(page, "재확인 일정 검토")).toBeVisible();
    await settled("3-case");
    await button(page, "재확인 일정 검토").click();
    await expect(button(page, "일정 승인 및 등록")).toBeInViewport();
    await settled("4-dialog");
    await button(page, "일정 승인 및 등록").click();
    await expect(page.locator("#result")).toContainText("2026. 12. 30 09:00 KST");
    await settled("5-scheduled");
    await page.getByRole("link", { name: "조사 목록" }).click();
    await expect(page.getByRole("region", { name: "미결 일정 1건" })).toBeVisible();
    await settled("6-followup");
  });
}

test("로그인 주소는 역할대로 열리고, 쿠키나 토큰이 없으면 자료가 보이지 않는다", async ({ launch, login, browser }) => {
  const app = await launch({ engine: false });
  expect(Object.keys(app.logins)).toEqual(["A", "B", "V"]);
  const v = await login(app, "V");
  await expect(v.page.locator(".profile")).toHaveText("조회자");
  await expect(button(v.page, "조사 시작")).toHaveCount(0);
  expect(v.page.url()).not.toContain("token");
  const context = await browser.newContext({ baseURL: app.url });
  const page = await context.newPage();
  await page.goto("/investigations");
  await expect(page.getByRole("heading", { name: "로그인이 필요합니다" })).toBeVisible();
  await expect(badge(page)).toHaveCount(0);
  expect((await page.goto("/login?token=wrong"))!.status()).toBe(401);
  await context.close();
});
