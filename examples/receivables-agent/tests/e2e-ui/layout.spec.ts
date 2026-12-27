// 폭 320, 390, 768, 1024, 1440px 에서 가로 넘침이 없는지 본다.
import { casePath, decisionOf, expect, followup, makeCase, makeRun, rows, test } from "./stub.ts";
import type { Page } from "@playwright/test";

const WIDTHS = [320, 390, 768, 1024, 1440];
const overflow = (page: Page) => page.evaluate(() => {
  const doc = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  const box = document.querySelector("dialog");
  return Math.max(doc, box ? box.scrollWidth - box.clientWidth : 0);
});

for (const width of WIDTHS) {
  test(`${width}px: 목록, 상세, 검토 창`, async ({ page, stub }) => {
    await page.setViewportSize({ width, height: 900 });
    stub.run = makeRun({
      status: "partial", openFollowups: [followup],
      cases: rows().map((r, i) => (i === 2 ? { ...r, status: "failed", cause: null, action: null } : r)),
    });
    await page.goto("/investigations?runId=run-24");
    await expect(page.locator("tbody tr")).toHaveCount(4);
    expect(await overflow(page)).toBe(0);

    stub.run = makeRun({ status: "running" });
    await page.reload();
    await expect(page.getByRole("button", { name: "조사 중단" })).toBeVisible();
    expect(await overflow(page)).toBe(0);

    stub.case = makeCase("conflict");
    await page.goto(casePath("case-101"));
    await expect(page.locator(".opinion h3")).toBeVisible();
    const closed = page.locator("details:not([open]) summary");
    while (await closed.count()) await closed.first().click();
    expect(await overflow(page)).toBe(0);
    await page.getByRole("button", { name: "확인 기록 검토" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    expect(await overflow(page)).toBe(0);

    stub.case = makeCase("promise", {
      canDecide: false, decision: decisionOf("schedule", "approve", { dueAt: "2026-12-30T00:00:00Z" }),
      followup: { id: "f", dueAt: "2026-12-30T00:00:00Z", status: "open", due: true, version: 2, checks: [{ id: "k", checkedAt: "2026-12-30T00:05:00Z", balanceWon: 1000000, status: "open" }] },
    });
    await page.goto(casePath("case-104"));
    await expect(page.locator(".compare")).toBeVisible();
    expect(await overflow(page)).toBe(0);
  });
}
