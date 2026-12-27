// screen-layout.md 의 case-review 27장면과 저장·재확인 복구.
import type { CaseResponse, FollowupView } from "../../server/src/contracts.ts";
import { casePath, decisionOf, expect, fail, makeCase, test, type Key, type Stub } from "./stub.ts";
import type { Page } from "@playwright/test";

const h = (name: string | RegExp) => ({ name });
const open = async (page: Page, stub: Stub, data: CaseResponse) => {
  stub.case = data;
  await page.goto(casePath(data.caseId));
};
const dialog = (page: Page) => page.getByRole("dialog");
const badge = (page: Page) => page.locator(".case-title .tag");

const VARIANTS: [Key, string, string, string[]][] = [
  ["return", "반품 승인", "반품 승인 내역을 확인해야 해요", ["I-101", "P-11", "R-11"]],
  ["discount", "조건부 할인", "할인 조건을 확인해야 해요", ["I-102", "C-22"]],
  ["unknown", "원인 미확인", "차액을 설명할 증빙이 없어요", ["I-103", "P-33"]],
  ["promise", "입금 약속", "12월 29일에 입금할 예정이에요", ["I-104", "M-44"]],
  ["conflict", "증빙 충돌", "증빙의 설명이 서로 달라요", ["I-101", "R-11", "M-15"]],
];

for (const [key, cause, title, refs] of VARIANTS) {
  test(`장면 ${key}: ${cause}`, async ({ page, stub }) => {
    await open(page, stub, makeCase(key));
    await expect(page.locator(".opinion .tag")).toHaveText(cause);
    await expect(page.locator(".opinion h3")).toHaveText(title);
    await expect(page.locator(".citations button")).toHaveText(refs);
    await expect(badge(page)).toHaveText("검토 대기");
    await expect(page.locator(".panelhead small")).toHaveText("조회 완료 5 / 5");
    // 닫힌 자료 행은 한 줄 높이다.
    for (const summary of await page.locator("summary").all()) expect((await summary.boundingBox())!.height).toBeLessThan(60);
    await expect(page.locator(".balance dd").last()).toHaveText(`${makeCase(key).balanceWon.toLocaleString("ko-KR")}원`);
    expect(stub.posts()).toHaveLength(0);
  });
}

test("인용을 누르면 해당 자료를 펼치고 초점을 옮긴다", async ({ page, stub }) => {
  await open(page, stub, makeCase("return"));
  const block = page.locator('details[data-tool="get_invoices"]');
  await expect(block).not.toHaveAttribute("open", "");
  await page.locator(".citations").getByRole("button", h("I-101")).focus();
  await page.keyboard.press("Enter");
  await expect(block).toHaveAttribute("open", "");
  await expect(block.locator("summary")).toBeFocused();
  await page.locator(".citations").getByRole("button", h("R-11")).click();
  await expect(page.locator('details[data-tool="get_returns"] summary')).toBeFocused();
});

test("증빙과 모델 글은 HTML로 해석하지 않는다", async ({ page, stub }) => {
  const data = makeCase("promise", { finding: '<img src=x onerror="window.hacked=1">' });
  data.snapshot.evidence = [{ id: "M-44", kind: "email", knownOn: "2026-12-23", excerpt: "<script>window.hacked=2</script>", facts: {} }];
  await open(page, stub, data);
  await expect(page.locator(".opinion")).toContainText("<img src=x");
  await expect(page.locator('details[data-tool="search_emails"]')).toContainText("<script>");
  await expect(page.locator("main img, main script")).toHaveCount(0);
});

test("조회 실패, 조사 전, 0건을 구분한다", async ({ page, stub }) => {
  await open(page, stub, makeCase("unknown", {
    status: "failed", cause: null, action: null, finding: null, missing: null, evidenceIds: [], errorCode: "TOOL_FAILED", canDecide: false, defaults: null,
    reads: [{ seq: 0, tool: "get_returns", status: "empty", ids: [] }, { seq: 1, tool: "search_emails", status: "error", ids: [] }],
  }));
  await expect(page.locator('details[data-tool="search_emails"] summary')).toContainText("조회 실패");
  await expect(page.locator('details[data-tool="get_returns"] summary')).toContainText("0건");
  await expect(page.locator(".opinion")).toContainText("근거가 없다는 뜻은 아닙니다");
  await expect(page.locator(".actions")).toHaveCount(0);

  const balance = makeCase("unknown", { status: "balance", stage: "balances", cause: null, action: null, finding: null, evidenceIds: [], reads: [], canDecide: false });
  balance.snapshot.stage = "balances";
  stub.case = balance;
  await page.reload();
  await expect(page.locator('details[data-tool="get_contract"] summary')).toContainText("조사 전");
  await expect(page.locator(".opinion .tag")).toHaveText("조사 전");
  await expect(page.locator('details[data-tool="search_emails"]')).toHaveCount(0);
});

test("장면 readonly: 조회자에게 검토 버튼이 없다", async ({ page, stub }) => {
  stub.session.user.role = "viewer";
  await open(page, stub, makeCase("return", { canDecide: false }));
  await expect(page.getByText("조회 권한으로 열었습니다. 담당자만 저장할 수 있습니다.")).toBeVisible();
  await expect(page.locator(".opinion .btn")).toHaveCount(0);
});

test("장면 loading: 상세 불러오기", async ({ page, stub }) => {
  stub.on("GET", /\/cases\//, () => "hang");
  await page.goto(casePath("case-101"));
  await expect(page.getByRole("heading", h("조사 내역을 불러오고 있습니다"))).toBeVisible();
  await expect(page.locator(".balance")).toHaveCount(0);
});

test("장면 error: 같은 건을 다시 조회한다", async ({ page, stub }) => {
  let down = true;
  stub.on("GET", /\/cases\//, () => (down ? "abort" : undefined));
  await page.goto(casePath("case-101"));
  await expect(page.getByRole("heading", h("조사 내역을 열 수 없습니다"))).toBeVisible();
  down = false;
  await page.getByRole("button", h("다시 조회")).click();
  await expect(page.getByRole("heading", h("대한상사"))).toBeVisible();
});

test("장면 denied: 자료와 입력을 지우고 목록 복귀를 허용한다", async ({ page, stub }) => {
  stub.on("GET", /\/cases\//, () => fail(403, "FORBIDDEN", "권한이 없습니다."));
  await page.goto(casePath("case-101"));
  await expect(page.getByRole("heading", h("이 자료를 열 수 없습니다"))).toBeVisible();
  await expect(page.locator(".balance, .opinion, dialog")).toHaveCount(0);
  await page.getByRole("link", h(/조사 목록/)).click();
  await expect(page.locator("tbody tr")).toHaveCount(4);
});

test("저장 중 권한이 회수되면 금액, 증빙, 편집값을 모두 지운다", async ({ page, stub }) => {
  stub.on("POST", /\/decisions$/, () => fail(403, "FORBIDDEN", "권한이 없습니다."));
  await open(page, stub, makeCase("return"));
  await page.getByRole("button", h("확인 기록 검토")).click();
  await dialog(page).getByRole("textbox").fill("지워져야 하는 문구");
  await dialog(page).getByRole("button", h("기록 승인 및 저장")).click();
  await expect(page.getByRole("heading", h("이 자료를 열 수 없습니다"))).toBeVisible();
  await expect(page.locator("body")).not.toContainText("지워져야 하는 문구");
  await expect(page.locator("body")).not.toContainText("100,000");
  await expect(page.locator("dialog, textarea")).toHaveCount(0);
});

test("장면 missing: 없는 조사 건", async ({ page, stub }) => {
  stub.on("GET", /\/cases\//, () => fail(404, "NOT_FOUND", "찾을 수 없습니다."));
  await page.goto(casePath("case-x"));
  await expect(page.getByRole("heading", h("조사 건을 찾지 못했습니다"))).toBeVisible();
  await expect(page.getByRole("link", h(/조사 목록/))).toHaveAttribute("href", "/investigations?runId=run-24");
});

test("장면 review: 내부 확인 검토, Esc와 닫기와 취소는 저장하지 않는다", async ({ page, stub }) => {
  await open(page, stub, makeCase("return"));
  const button = page.getByRole("button", h("확인 기록 검토"));
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page).getByRole("heading", h("내부 확인 기록"))).toBeVisible();
  await expect(dialog(page).getByRole("textbox")).toBeFocused();
  await expect(dialog(page).getByRole("textbox")).toHaveValue("반품 승인 R-11의 장부 반영 여부를 확인합니다.");
  // 초점은 창 밖의 화면 요소로 나가지 않는다.
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement?.closest("dialog"))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(button).toBeFocused();
  await button.click();
  await page.keyboard.press("Escape");
  await button.click();
  await dialog(page).getByRole("button", h("닫기")).click();
  await button.click();
  await dialog(page).getByRole("button", h("취소")).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(stub.posts()).toHaveLength(0);
});

test("장면 draft: 초안 검토", async ({ page, stub }) => {
  await open(page, stub, makeCase("unknown"));
  await page.getByRole("button", h("확인 요청 초안 검토")).click();
  await expect(dialog(page).getByLabel("제목")).toHaveValue("12월 정산 내역 확인 요청");
  await expect(dialog(page)).toContainText("메일은 발송되지 않습니다");
});

test("장면 schedule: 약속일 다음 날 09시를 제안한다", async ({ page, stub }) => {
  await open(page, stub, makeCase("promise"));
  await page.getByRole("button", h("재확인 일정 검토")).click();
  await expect(dialog(page).getByLabel("확인 일시 (한국 시각)")).toHaveValue("2026-12-30T09:00");
});

test("장면 invalid: 빈 본문과 약속일 이전 일시는 같은 창에서 고친다", async ({ page, stub }) => {
  await open(page, stub, makeCase("unknown"));
  await page.getByRole("button", h("확인 요청 초안 검토")).click();
  await dialog(page).getByLabel("본문").fill("   ");
  await dialog(page).getByRole("button", h("초안 승인 및 저장")).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("본문을 입력해 주세요.");
  await expect(dialog(page).getByLabel("본문")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog(page).getByLabel("본문")).toBeFocused();

  stub.case = makeCase("promise");
  await page.goto(casePath("case-104"));
  await page.getByRole("button", h("재확인 일정 검토")).click();
  await dialog(page).getByLabel("확인 일시 (한국 시각)").fill("2026-12-29T09:00");
  await dialog(page).getByRole("button", h("일정 승인 및 등록")).click();
  await expect(dialog(page).getByRole("alert")).toContainText("12월 30일 이후");
  expect(stub.posts()).toHaveLength(0);
});

test("서버의 422는 창 안에 보이고, 고친 본문은 새 키로 보낸다", async ({ page, stub }) => {
  stub.on("POST", /\/decisions$/, () => fail(422, "INVALID_INPUT", "본문을 확인해 주세요."));
  await open(page, stub, makeCase("unknown"));
  await page.getByRole("button", h("확인 요청 초안 검토")).click();
  await dialog(page).getByRole("button", h("초안 승인 및 저장")).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("본문을 확인해 주세요.");
  await dialog(page).getByLabel("본문").fill("다시 쓴 본문");
  await dialog(page).getByRole("button", h("초안 승인 및 저장")).click();
  await expect.poll(() => stub.posts().length).toBe(2);
  const [a, b] = stub.posts();
  expect(b!.headers["idempotency-key"]).not.toBe(a!.headers["idempotency-key"]);
});

test("장면 saving, saved: 저장 중에는 잠그고 Esc를 막는다", async ({ page, stub }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  stub.on("POST", /\/decisions$/, async (req) => {
    await gate;
    stub.case = makeCase("unknown", { canDecide: false, decision: decisionOf("draft", "approve", JSON.parse(req.body!).payload) });
    return { status: 201, body: { decisionId: "d-1", version: 2 } };
  });
  await open(page, stub, makeCase("unknown"));
  await page.getByRole("button", h("확인 요청 초안 검토")).click();
  await dialog(page).getByLabel("본문").fill("  <b>수정한 본문</b>  ");
  await dialog(page).getByRole("button", h("초안 승인 및 저장")).click();
  await expect(dialog(page).getByRole("heading", h("저장 중"))).toBeVisible();
  for (const name of ["취소", "닫기", "초안 승인 및 저장"]) await expect(dialog(page).getByRole("button", h(name))).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeVisible();
  await expect(badge(page)).toHaveText("저장 중");
  release();
  await expect(dialog(page)).toHaveCount(0);
  await expect(badge(page)).toHaveText("초안 저장");
  await expect(page.locator(".result")).toContainText("초안을 저장했습니다 · 미발송");
  await expect(page.locator(".result")).toContainText("<b>수정한 본문</b>");
  await expect(page.locator(".result")).toBeFocused();
  const [post] = stub.posts();
  expect(JSON.parse(post!.body!)).toEqual({ version: 1, outcome: "approve", action: "draft", payload: { subject: "12월 정산 내역 확인 요청", body: "<b>수정한 본문</b>" } });
  expect(post!.headers["x-csrf-token"]).toBe("csrf-test");
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
});

test("장면 uncertain: 창을 유지하고 조회한 뒤 같은 키와 본문으로 다시 보낸다", async ({ page, stub }) => {
  let lookup: "abort" | "missing" = "abort";
  let lost = true;
  stub.on("POST", /\/decisions$/, () => {
    if (lost) return "abort";
    stub.case = makeCase("return", { canDecide: false, decision: decisionOf("review", "approve", { note: "확인" }) });
    return { status: 201, body: { decisionId: "d-1", version: 2 } };
  });
  stub.on("GET", /^\/commands\//, () => (lookup === "abort" ? "abort" : undefined));
  await open(page, stub, makeCase("return"));
  await page.getByRole("button", h("확인 기록 검토")).click();
  await dialog(page).getByRole("button", h("기록 승인 및 저장")).click();
  await expect(dialog(page).getByRole("heading", h("저장 결과 확인 중"))).toBeVisible();
  await expect(dialog(page).getByRole("textbox")).toBeDisabled();
  await expect(dialog(page).getByRole("button", h("기록 승인 및 저장"))).toBeDisabled();
  lookup = "missing";
  await dialog(page).getByRole("button", h("저장 결과 확인")).click();
  await expect(dialog(page).getByRole("heading", h("아직 저장되지 않았습니다"))).toBeVisible();
  lost = false;
  await dialog(page).getByRole("button", h("기록 승인 및 저장")).click();
  await expect(badge(page)).toHaveText("검토 기록");
  const [a, b] = stub.posts();
  expect(b!.headers["idempotency-key"]).toBe(a!.headers["idempotency-key"]);
  expect(b!.body).toBe(a!.body);
});

test("미반영 확인 뒤 본문을 바꾸면 새 키를 쓴다", async ({ page, stub }) => {
  stub.on("POST", /\/decisions$/, () => "abort");
  await open(page, stub, makeCase("return"));
  await page.getByRole("button", h("확인 기록 검토")).click();
  await dialog(page).getByRole("button", h("기록 승인 및 저장")).click();
  await expect(dialog(page).getByRole("heading", h("아직 저장되지 않았습니다"))).toBeVisible();
  await dialog(page).getByRole("textbox").fill("바꾼 내용");
  await dialog(page).getByRole("button", h("기록 승인 및 저장")).click();
  await expect.poll(() => stub.posts().length).toBe(2);
  const [a, b] = stub.posts();
  expect(b!.headers["idempotency-key"]).not.toBe(a!.headers["idempotency-key"]);
});

test("결과를 모른 채 창을 닫으면 확인 동작이 화면에 남는다", async ({ page, stub }) => {
  let found = false;
  stub.on("POST", /\/decisions$/, () => "abort");
  stub.on("GET", /^\/commands\//, () => {
    if (!found) return "abort";
    stub.case = makeCase("return", { canDecide: false, decision: decisionOf("review", "approve", { note: "확인" }) });
    return { status: 200, body: { status: 201, response: { decisionId: "d-1", version: 2 } } };
  });
  await open(page, stub, makeCase("return"));
  await page.getByRole("button", h("확인 기록 검토")).click();
  await dialog(page).getByRole("button", h("기록 승인 및 저장")).click();
  await expect(dialog(page).getByRole("button", h("저장 결과 확인"))).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(badge(page)).toHaveText("결과 확인 중");
  await expect(page.getByRole("button", h("확인 기록 검토"))).toHaveCount(0);
  found = true;
  await page.getByRole("button", h("저장 결과 확인")).click();
  await expect(badge(page)).toHaveText("검토 기록");
  expect(stub.posts()).toHaveLength(1);
});

test("새로고침 뒤에는 키만으로 결과를 확인하고, 미반영이면 다시 입력한다", async ({ page, stub }) => {
  stub.on("POST", /\/decisions$/, () => "hang");
  await open(page, stub, makeCase("unknown"));
  await page.getByRole("button", h("확인 요청 초안 검토")).click();
  await dialog(page).getByLabel("본문").fill("저장하면 안 되는 문구");
  await dialog(page).getByRole("button", h("초안 승인 및 저장")).click();
  await expect.poll(() => stub.posts().length).toBe(1);
  const key = stub.posts()[0]!.headers["idempotency-key"]!;
  const stored = await page.evaluate(() => sessionStorage.getItem("ar.pending"));
  expect(JSON.parse(stored!)).toEqual([{ kind: "decision", runId: "run-24", caseId: "case-103", key }]);
  await page.reload();
  await expect(page.getByText("이전 요청은 저장되지 않았습니다. 내용을 다시 입력해 주세요.")).toBeVisible();
  await expect(page.getByRole("button", h("확인 요청 초안 검토"))).toBeVisible();
  expect(stub.posts()).toHaveLength(1);
  expect(stub.gets(/^\/commands\//).every((r) => r.path === `/commands/${key}`)).toBe(true);
});

test("BUSY 는 창에서 같은 키로 다시 저장한다", async ({ page, stub }) => {
  stub.on("POST", /\/decisions$/, () => fail(503, "BUSY", "저장이 몰려 있습니다."));
  await open(page, stub, makeCase("return"));
  await page.getByRole("button", h("확인 기록 검토")).click();
  await dialog(page).getByRole("button", h("기록 승인 및 저장")).click();
  await expect(dialog(page).getByRole("heading", h("지금은 저장하지 못했습니다"))).toBeVisible();
  await dialog(page).getByRole("button", h("기록 승인 및 저장")).click();
  await expect.poll(() => stub.posts().length).toBe(2);
  const [a, b] = stub.posts();
  expect(b!.headers["idempotency-key"]).toBe(a!.headers["idempotency-key"]);
});

test("다른 창에서 먼저 결정했으면 그 기록을 다시 읽는다", async ({ page, stub }) => {
  stub.on("POST", /\/decisions$/, () => {
    stub.case = makeCase("return", { canDecide: false, decision: { ...decisionOf("review", "approve", { note: "먼저 저장" }), from: { runId: "run-old", caseId: "case-1" } } });
    return fail(409, "ALREADY_DECIDED", "이미 결정한 건입니다.");
  });
  await open(page, stub, makeCase("return"));
  await page.getByRole("button", h("확인 기록 검토")).click();
  await dialog(page).getByRole("button", h("기록 승인 및 저장")).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByText("이미 결정한 건입니다. 저장된 기록을 다시 불러왔습니다.")).toBeVisible();
  await expect(page.locator(".result")).toContainText("먼저 저장");
  await expect(page.getByRole("link", h("승인한 조사 건 열기"))).toHaveAttribute("href", "/investigations/run-old/cases/case-1");
});

test("장면 stale: sourceChanged 는 결정을 잠그고 새 조사로 보낸다", async ({ page, stub }) => {
  await open(page, stub, makeCase("return", { sourceChanged: true }));
  await expect(badge(page)).toHaveText("자료 변경");
  await expect(page.locator(".opinion .actions")).toHaveCount(0);
  stub.latest = { run: { runId: "run-24", status: "completed" }, openFollowups: [] };
  await page.getByRole("link", h("새 조사로 이동")).click();
  await expect(page).toHaveURL(/\/investigations\?new=1$/);
  await expect(page.getByRole("heading", h("새 조사를 시작하세요"))).toBeVisible();
});

test("장면 stale: 저장 중 STALE_SOURCE", async ({ page, stub }) => {
  stub.on("POST", /\/decisions$/, () => fail(409, "STALE_SOURCE", "입금 내역이 바뀌었습니다."));
  await open(page, stub, makeCase("return"));
  await page.getByRole("button", h("확인 기록 검토")).click();
  await dialog(page).getByRole("button", h("기록 승인 및 저장")).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(badge(page)).toHaveText("자료 변경");
  await expect(page.locator(".opinion .actions")).toHaveCount(0);
});

test("장면 confirmed: 확인 기록과 원래 잔액", async ({ page, stub }) => {
  await open(page, stub, makeCase("return", { canDecide: false, decision: decisionOf("review", "approve", { note: "정산 확인 요청" }) }));
  await expect(badge(page)).toHaveText("검토 기록");
  await expect(page.locator(".result")).toContainText("정산 확인 요청");
  await expect(page.locator(".result")).toContainText("장부 금액은 그대로 유지됩니다.");
  await expect(page.locator(".balance dd").last()).toHaveText("100,000원");
});

test("장면 reject, rejected: 사유를 적어 반려한다", async ({ page, stub }) => {
  stub.on("POST", /\/decisions$/, (req) => {
    stub.case = makeCase("unknown", { canDecide: false, decision: decisionOf("draft", "reject", JSON.parse(req.body!).payload) });
    return { status: 201, body: { decisionId: "d-1", version: 2 } };
  });
  await open(page, stub, makeCase("unknown"));
  await page.getByRole("button", h("반려")).click();
  await dialog(page).getByRole("button", h("반려 확정")).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("반려 사유를 입력해 주세요.");
  await dialog(page).getByLabel("반려 사유").fill("계약 확인 필요");
  await dialog(page).getByRole("button", h("반려 확정")).click();
  await expect(badge(page)).toHaveText("반려");
  await expect(page.locator(".result")).toContainText("계약 확인 필요");
  await expect(page.getByRole("link", h("새 조사로 이동"))).toBeVisible();
  expect(JSON.parse(stub.posts()[0]!.body!)).toEqual({ version: 1, outcome: "reject", action: "draft", payload: { reason: "계약 확인 필요" } });
});

const schedule = (patch: Partial<FollowupView> = {}): CaseResponse => makeCase("promise", {
  canDecide: false,
  decision: decisionOf("schedule", "approve", { dueAt: "2026-12-30T00:00:00Z" }),
  followup: { id: "f-1", dueAt: "2026-12-30T00:00:00Z", status: "open", due: false, version: 1, checks: [], ...patch },
});
const checked = (balanceWon: number, status: "open" | "settled" | "exception") =>
  schedule({ status, due: true, version: 2, checks: [{ id: "k", checkedAt: "2026-12-30T00:05:00Z", balanceWon, status }] });

test("장면 scheduled: 일정 승인은 UTC로 보내고, 기한 전에는 확인 버튼이 없다", async ({ page, stub }) => {
  stub.on("POST", /\/decisions$/, () => { stub.case = schedule(); return { status: 201, body: { decisionId: "d-1", followupId: "f-1", version: 2 } }; });
  await open(page, stub, makeCase("promise"));
  await page.getByRole("button", h("재확인 일정 검토")).click();
  await dialog(page).getByRole("button", h("일정 승인 및 등록")).click();
  await expect(badge(page)).toHaveText("일정 등록");
  await expect(page.locator(".result")).toContainText("2026. 12. 30 09:00 KST");
  await expect(page.getByRole("button", h("입금 재확인"))).toHaveCount(0);
  expect(JSON.parse(stub.posts()[0]!.body!).payload).toEqual({ dueAt: "2026-12-30T00:00:00Z" });
});

test("장면 due: 담당자가 직접 누를 때만 확인한다", async ({ page, stub }) => {
  await open(page, stub, schedule({ due: true }));
  await expect(badge(page)).toHaveText("기한 도래");
  await expect(page.getByRole("button", h("입금 재확인"))).toBeVisible();
  expect(stub.posts()).toHaveLength(0);
});

test("장면 outstanding: 일부 입금은 당시 금액과 현재 잔액을 함께 보인다", async ({ page, stub }) => {
  stub.on("POST", /\/checks$/, () => {
    stub.case = checked(1000000, "open");
    return { status: 201, body: { checkId: "k", checkedAt: "2026-12-30T00:05:00Z", balanceWon: 1000000, status: "open", version: 2 } };
  });
  await open(page, stub, schedule({ due: true }));
  await page.getByRole("button", h("입금 재확인")).click();
  await expect(badge(page)).toHaveText("일부 입금");
  await expect(page.locator(".compare dd")).toHaveText(["4,000,000원", "1,000,000원"]);
  await expect(page.locator(".balance dd").last()).toHaveText("4,000,000원");
  await expect(page.getByRole("button", h("입금 재확인"))).toBeVisible();
  expect(stub.posts()[0]!.path).toBe("/followups/f-1/checks");
  expect(stub.posts()[0]!.body).toBe('{"version":1}');
});

test("장면 paid: 정산 확인", async ({ page, stub }) => {
  await open(page, stub, checked(0, "settled"));
  await expect(badge(page)).toHaveText("정산 확인");
  await expect(page.locator(".result")).toContainText("현재 잔액 0원");
  await expect(page.getByRole("button", h("입금 재확인"))).toHaveCount(0);
});

test("장면 overpaid: 초과분과 별도 대조 안내", async ({ page, stub }) => {
  await open(page, stub, checked(-100000, "exception"));
  await expect(badge(page)).toHaveText("초과 입금");
  await expect(page.locator(".result")).toContainText("100,000원 초과 입금");
  await expect(page.locator(".result")).toContainText("별도로 대조");
  await expect(page.locator(".compare dd").last()).toHaveText("−100,000원");
});

test("장면 checkerror: 직전 값을 유지하고 같은 키로 다시 확인한다", async ({ page, stub }) => {
  let broken = true;
  stub.on("POST", /\/checks$/, () => {
    if (broken) return fail(503, "BUSY", "원장 조회가 지연되고 있습니다.");
    stub.case = checked(0, "settled");
    return { status: 201, body: {} };
  });
  await open(page, stub, checked(1000000, "open"));
  await page.getByRole("button", h("입금 재확인")).click();
  await expect(badge(page)).toHaveText("재확인 실패");
  await expect(page.locator(".compare dd").last()).toHaveText("1,000,000원");
  broken = false;
  await page.getByRole("button", h("다시 확인")).click();
  await expect(badge(page)).toHaveText("정산 확인");
  const [a, b] = stub.posts();
  expect(b!.headers["idempotency-key"]).toBe(a!.headers["idempotency-key"]);
});

test("재확인 응답을 잃으면 명령을 조회해 최신 기록을 읽는다", async ({ page, stub }) => {
  stub.on("POST", /\/checks$/, () => { stub.case = checked(0, "settled"); return "abort"; });
  stub.on("GET", /^\/commands\//, () => ({ status: 200, body: { status: 201, response: {} } }));
  await open(page, stub, schedule({ due: true }));
  await page.getByRole("button", h("입금 재확인")).click();
  await expect(badge(page)).toHaveText("정산 확인");
  expect(stub.posts()).toHaveLength(1);
});

test("조사 중인 건은 다시 읽어 결과를 보인다", async ({ page, stub }) => {
  let count = 0;
  stub.on("GET", /\/cases\//, () => ({ status: 200, body: ++count < 2 ? makeCase("return", { runStatus: "running", canDecide: false }) : makeCase("return") }));
  await page.goto(casePath("case-101"));
  await expect(page.getByText("조사가 끝난 뒤 검토할 수 있습니다.")).toBeVisible();
  await expect(page.getByRole("button", h("확인 기록 검토"))).toBeVisible({ timeout: 8000 });
});
