// 독립 검토에서 나온 C6, C8, C10~C12.
import type { Page } from "@playwright/test";
import type { CaseResponse } from "../../server/src/contracts.ts";
import { casePath, decisionOf, expect, fail, followup, makeCase, makeRun, test, type Stub } from "./stub.ts";

const h = (name: string | RegExp) => ({ name });
const dialog = (page: Page) => page.getByRole("dialog");
const open = async (page: Page, stub: Stub, data: CaseResponse) => {
  stub.case = data;
  await page.goto(casePath(data.caseId));
};
const writeNote = async (page: Page) => {
  await page.getByRole("button", h("확인 기록 검토")).click();
  await dialog(page).getByRole("textbox").fill("남아야 하는 문안");
  await dialog(page).getByRole("button", h("기록 승인 및 저장")).click();
};
const badCsrf = () => fail(403, "BAD_CSRF", "화면을 새로 고친 뒤 다시 시도해 주세요.");

test("C6 BAD_CSRF: 사용자가 같으면 같은 키와 본문으로 한 번 다시 보낸다", async ({ page, stub }) => {
  stub.on("POST", /\/decisions$/, (req) => {
    if (req.headers["x-csrf-token"] !== "csrf-new") return badCsrf();
    stub.case = makeCase("return", { canDecide: false, decision: decisionOf("review", "approve", JSON.parse(req.body!).payload) });
    return { status: 201, body: { decisionId: "d-1", version: 2 } };
  });
  await open(page, stub, makeCase("return"));
  await expect(page.getByRole("button", h("확인 기록 검토"))).toBeVisible();
  stub.session.csrfToken = "csrf-new";
  await writeNote(page);
  await expect(page.locator(".result")).toContainText("남아야 하는 문안");
  const [a, b] = stub.posts();
  expect(stub.posts()).toHaveLength(2);
  expect(b!.headers["idempotency-key"]).toBe(a!.headers["idempotency-key"]);
  expect(b!.body).toBe(a!.body);
});

test("C6 BAD_CSRF 가 반복되면 한 번만 다시 보내고 문안을 남긴다", async ({ page, stub }) => {
  stub.on("POST", /\/decisions$/, badCsrf);
  await open(page, stub, makeCase("return"));
  await writeNote(page);
  await expect(dialog(page).getByRole("alert")).toContainText("화면을 새로 고친 뒤");
  await expect(dialog(page).getByRole("textbox")).toHaveValue("남아야 하는 문안");
  expect(stub.posts()).toHaveLength(2);
});

test("C6 BAD_CSRF: 사용자가 바뀌었으면 재전송하지 않고 자료를 새로 읽는다", async ({ page, stub }) => {
  stub.on("POST", /\/decisions$/, badCsrf);
  await open(page, stub, makeCase("return"));
  await expect(page.getByRole("button", h("확인 기록 검토"))).toBeVisible();
  stub.session = { ...stub.session, user: { id: "u-2", name: "조회자", role: "viewer" }, csrfToken: "csrf-new" };
  stub.case = makeCase("return", { canDecide: false });
  await writeNote(page);
  await expect(page.locator(".profile")).toHaveText("조회자");
  await expect(page.locator("dialog, textarea")).toHaveCount(0);
  await expect(page.getByText("조회 권한으로 열었습니다.")).toBeVisible();
  expect(stub.posts()).toHaveLength(1);
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
});

test("C6 BAD_ORIGIN: 접속 주소를 안내하고 문안을 남긴다", async ({ page, stub }) => {
  stub.on("POST", /\/decisions$/, () => fail(403, "BAD_ORIGIN", "허용하지 않은 화면에서 보낸 요청입니다."));
  await open(page, stub, makeCase("return"));
  await writeNote(page);
  await expect(dialog(page).getByRole("alert")).toContainText("접속 주소");
  await expect(dialog(page).getByRole("textbox")).toHaveValue("남아야 하는 문안");
});

test("C6 상세의 접근 거부에서도 다시 확인한다", async ({ page, stub }) => {
  let denied = true;
  stub.on("GET", /\/cases\//, () => (denied ? fail(403, "FORBIDDEN", "권한이 없습니다.") : undefined));
  await page.goto(casePath("case-101"));
  await expect(page.getByRole("heading", h("이 자료를 열 수 없습니다"))).toBeVisible();
  denied = false;
  await page.getByRole("button", h("권한 다시 확인")).click();
  await expect(page.getByRole("heading", h("대한상사"))).toBeVisible();
});

const scheduled = (due: boolean) => makeCase("promise", {
  canDecide: false, decision: decisionOf("schedule", "approve", { dueAt: "2026-12-30T00:00:00Z" }),
  followup: { id: "f-1", dueAt: "2026-12-30T00:00:00Z", status: "open", due, version: 1, checks: [] },
});

test("C8 상세를 열어 둔 채 서버 시각이 기한에 닿으면 재확인 버튼이 생긴다", async ({ page, stub }) => {
  stub.session.now = "2026-12-29T23:59:58Z";
  stub.on("GET", /\/cases\//, () => ({ status: 200, body: scheduled(stub.gets(/\/cases\//).length > 1) }));
  await page.goto(casePath("case-104"));
  await expect(page.locator(".case-title .tag")).toHaveText("일정 등록");
  await expect(page.getByRole("button", h("입금 재확인"))).toBeVisible({ timeout: 8000 });
});

test("C8 창으로 돌아오면 다시 읽고, 검토 창의 입력은 남긴다", async ({ page, stub }) => {
  let down = false;
  stub.on("GET", /\/cases\//, () => (down ? "abort" : undefined));
  await open(page, stub, makeCase("return"));
  await page.getByRole("button", h("확인 기록 검토")).click();
  await dialog(page).getByRole("textbox").fill("편집 중인 문안");
  for (const [type, broken] of [["focus", false], ["visibilitychange", true]] as const) {
    down = broken;
    const before = stub.gets(/\/cases\//).length;
    await page.evaluate((name) => (name === "focus" ? window : document).dispatchEvent(new Event(name)), type);
    await expect.poll(() => stub.gets(/\/cases\//).length).toBeGreaterThan(before);
    await page.waitForTimeout(200);
    await expect(dialog(page).getByRole("textbox")).toHaveValue("편집 중인 문안");
  }
});

test("C8 목록의 미결 일정도 기한에 갱신한다", async ({ page, stub }) => {
  stub.session.now = "2026-12-29T23:59:58Z";
  stub.on("GET", /^\/runs\/[^/]+$/, () => ({ status: 200, body: makeRun({ openFollowups: [{ ...followup, due: stub.gets(/^\/runs\/run-24$/).length > 1 }] }) }));
  await page.goto("/investigations?runId=run-24");
  await expect(page.getByRole("heading", h("이전 조사의 미결 일정 1건"))).toBeVisible();
  await expect(page.getByText("지금 확인 가능")).toBeVisible({ timeout: 8000 });
});

test("C10 약속일은 응답의 promisedDate 로 검사한다", async ({ page, stub }) => {
  await open(page, stub, makeCase("promise", { promisedDate: "2026-12-31", defaults: { dueAt: "2027-01-01T00:00:00Z" } }));
  await expect(page.locator(".opinion h3")).toHaveText("12월 31일에 입금할 예정이에요");
  await page.getByRole("button", h("재확인 일정 검토")).click();
  await dialog(page).getByLabel("확인 일시 (한국 시각)").fill("2026-12-30T09:00");
  await dialog(page).getByRole("button", h("일정 승인 및 등록")).click();
  await expect(dialog(page).getByRole("alert")).toContainText("1월 1일 이후");
});

test("C11 낮춘 행동의 문구", async ({ page, stub }) => {
  await open(page, stub, makeCase("unknown", { action: "review" }));
  await expect(page.locator(".opinion h3")).toHaveText("관련 자료를 먼저 확인해야 해요");
  stub.case = makeCase("promise", { action: "review", promisedDate: "2026-12-20" });
  await page.reload();
  await expect(page.locator(".opinion h3")).toHaveText("약속일이 지났어요");
  stub.case = makeCase("promise", { action: "review", promisedDate: null });
  await page.reload();
  await expect(page.locator(".opinion h3")).toHaveText("약속 날짜를 확인해야 해요");
});

test("C12 다른 건의 미결 일정이 있으면 승인 대신 그 건으로 보내고 반려는 남긴다", async ({ page, stub }) => {
  await open(page, stub, makeCase("promise", { blockingFollowup: followup }));
  await expect(page.getByRole("link", h("기존 일정의 조사 건 열기"))).toHaveAttribute("href", "/investigations/run-old/cases/case-104");
  await expect(page.getByRole("button", h("재확인 일정 검토"))).toHaveCount(0);
  await expect(page.getByRole("button", h("반려"))).toBeVisible();
});
