// screen-layout.md 의 investigations 16장면과 조회·복구 동작.
import { expect, fail, followup, makeCase, makeRun, row, rows, RUN, test } from "./stub.ts";

const list = `/investigations?runId=${RUN}`;
const h = (name: string) => ({ name });

test("장면 complete: 금액, 네 행, 조치 후보", async ({ page, stub }) => {
  await page.goto("/");
  await expect(page).toHaveURL(new RegExp(`/investigations\\?runId=${RUN}$`));
  await expect(page.locator(".total strong")).toHaveText("4,600,000원");
  await expect(page.locator("tbody tr")).toHaveCount(4);
  await expect(page.locator("tbody")).toContainText("원인 미확인");
  await expect(page.locator("tbody")).toContainText("확인 요청 초안");
  await expect(page.getByText("2026년 12월 1일 – 24일 납기 기준")).toBeVisible();
  await expect(page).toHaveTitle("미수금 조사 · 정산노트");
  await expect(page.getByLabel("기준일")).toHaveAttribute("type", "date");
  await expect(page.getByLabel("기준일")).toHaveAttribute("max", "2026-12-24");
  expect(stub.posts()).toHaveLength(0);
});

test("장면 followups: 대상 0건이어도 이전 미결 일정을 보이고 원래 건을 연다", async ({ page, stub }) => {
  stub.run = makeRun({ cases: [], asOf: "2026-12-14", openFollowups: [followup] });
  await page.goto(list);
  await expect(page.getByRole("heading", h("이전 조사의 미결 일정 1건"))).toBeVisible();
  await expect(page.getByText("우리산업 · I-104 · 12월 30일 오전 9시 입금 확인")).toBeVisible();
  await page.getByRole("link", h("우리산업 I-104 일정 열기")).click();
  await expect(page).toHaveURL(/\/investigations\/run-old\/cases\/case-104$/);
});

test("장면 balances: 조사 전으로 표시한다", async ({ page, stub }) => {
  stub.run = makeRun({ stage: "balances", cases: rows().map((r) => ({ ...r, status: "balance", cause: null, action: null })) });
  await page.goto(list);
  await expect(page.getByText("장부에서 청구와 입금을 대조했습니다")).toBeVisible();
  await expect(page.locator("tbody .tag", { hasText: "조사 전" })).toHaveCount(4);
});

test("장면 evidence: 두 건은 근거, 두 건은 추가 조사 안내", async ({ page, stub }) => {
  stub.run = makeRun({ stage: "evidence", cases: rows().map((r, i) => (i > 1 ? { ...r, cause: "unknown", action: "none" } : r)) });
  await page.goto(list);
  await expect(page.getByText("반품과 계약에서 2건의 단서를 찾았습니다")).toBeVisible();
  await expect(page.locator("tbody .tag", { hasText: "단서 없음" })).toHaveCount(2);
  await expect(page.locator("tbody", { hasText: "메일 확인 필요" })).toBeVisible();
});

test("장면 start: 이력이 없으면 시작 화면, 조사 시작은 누를 때만 보낸다", async ({ page, stub }) => {
  stub.latest = { run: null, openFollowups: [] };
  stub.on("POST", /^\/runs$/, () => ({ status: 202, body: { runId: RUN, status: "queued" } }));
  await page.goto("/investigations");
  await expect(page.getByRole("heading", h("첫 조사를 시작하세요"))).toBeVisible();
  expect(stub.posts()).toHaveLength(0);
  await page.getByLabel("기준일").fill("2026-12-20");
  await page.getByLabel("조사 단계").selectOption("evidence");
  await page.getByRole("button", h("조사 시작")).click();
  await expect(page).toHaveURL(new RegExp(`runId=${RUN}$`));
  const [post] = stub.posts();
  expect(post!.body).toBe(JSON.stringify({ asOf: "2026-12-20", stage: "evidence" }));
  expect(post!.headers["x-csrf-token"]).toBe("csrf-test");
  expect(post!.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  expect(stub.posts()).toHaveLength(1);
});

test("기준일이 비었거나 미래면 보내지 않는다", async ({ page, stub }) => {
  stub.latest = { run: null, openFollowups: [] };
  await page.goto("/investigations");
  await page.getByLabel("기준일").fill("2026-12-25");
  await page.getByRole("button", h("조사 시작")).click();
  await expect(page.getByRole("alert")).toHaveText("기준일은 오늘 이후일 수 없습니다.");
  await page.getByLabel("기준일").fill("");
  await page.getByRole("button", h("조사 시작")).click();
  await expect(page.getByRole("alert")).toHaveText("기준일을 선택해 주세요.");
  expect(stub.posts()).toHaveLength(0);
});

test("장면 loading: 불러오는 동안 자료를 감춘다", async ({ page, stub }) => {
  stub.on("GET", /^\/runs\/[^/]+$/, () => "hang");
  await page.goto(list);
  await expect(page.getByRole("heading", h("조사 내역을 불러오고 있습니다"))).toBeVisible();
  await expect(page.locator("table, .summary")).toHaveCount(0);
});

test("장면 running: 앞 응답 2초 뒤에 다시 묻고, 끝나면 멈춘다", async ({ page, stub }) => {
  const times: number[] = [];
  stub.on("GET", /^\/runs\/[^/]+$/, () => {
    times.push(Date.now());
    return { status: 200, body: times.length < 3
      ? makeRun({ status: "running", progress: { total: 4, finished: 2, failed: 0 }, cases: rows().map((r, i) => (i > 1 ? { ...r, status: "running", cause: null, action: null } : r)) })
      : makeRun() };
  });
  await page.goto(list);
  await expect(page.getByText("2 / 4건 완료")).toBeVisible();
  await expect(page.getByRole("button", h("조사 중단"))).toBeVisible();
  await expect(page.getByLabel("기준일")).toBeDisabled();
  await expect(page.getByLabel("조사 단계")).toBeDisabled();
  await expect(page.locator("tbody a")).toHaveCount(2);
  await expect(page.getByRole("button", h("조사 시작"))).toBeVisible({ timeout: 10_000 });
  const count = times.length;
  await page.waitForTimeout(2600);
  expect(times.length).toBe(count);
  expect(times[count - 1]! - times[count - 2]!).toBeGreaterThanOrEqual(1900);
  expect(stub.posts()).toHaveLength(0);
});

test("화면을 벗어나면 조회만 멈추고 중단은 보내지 않는다", async ({ page, stub }) => {
  stub.run = makeRun({ status: "running" });
  stub.case = makeCase("return", { canDecide: false });
  await page.goto(list);
  await page.getByRole("link", h("대한상사 I-101 조사 내역")).click();
  await expect(page.getByRole("heading", h("대한상사"))).toBeVisible();
  const before = stub.gets(/^\/runs\/run-24$/).length;
  await page.waitForTimeout(2600);
  expect(stub.gets(/^\/runs\/run-24$/).length).toBe(before);
  expect(stub.posts()).toHaveLength(0);
});

test("다른 실행을 여는 동안 이전 자료를 보이지 않고 늦은 응답을 버린다", async ({ page, stub }) => {
  stub.on("GET", /^\/runs\/run-slow$/, () => "hang");
  await page.goto(list);
  await expect(page.locator("tbody tr")).toHaveCount(4);
  await page.evaluate(() => { history.pushState(null, "", "/investigations?runId=run-slow"); dispatchEvent(new PopStateEvent("popstate")); });
  await expect(page.getByRole("heading", h("조사 내역을 불러오고 있습니다"))).toBeVisible();
  await expect(page.locator("table, .summary")).toHaveCount(0);
  await page.goBack();
  await expect(page.locator("tbody tr")).toHaveCount(4);
  await page.goForward();
  await expect(page.locator("table")).toHaveCount(0);
});

test("장면 empty: 대상 0건", async ({ page, stub }) => {
  stub.run = makeRun({ cases: [], asOf: "2026-12-14" });
  await page.goto(list);
  await expect(page.getByRole("heading", h("기한이 도래한 미수금이 없습니다"))).toBeVisible();
  await expect(page.locator(".summary, table")).toHaveCount(0);
});

test("장면 filtered: 검색은 행만 거르고 합계는 그대로다", async ({ page, stub }) => {
  await page.goto(list);
  const search = page.getByRole("searchbox");
  await search.fill("i-103");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await search.fill("가상무역");
  await expect(page.getByRole("heading", h("일치하는 거래처가 없습니다"))).toBeVisible();
  await expect(page.locator(".total strong")).toHaveText("4,600,000원");
  await page.getByRole("button", h("검색 초기화")).click();
  await expect(page.locator("tbody tr")).toHaveCount(4);
  await expect(search).toBeFocused();
  expect(stub.posts()).toHaveLength(0);
});

const partialRun = () => makeRun({
  status: "partial",
  cases: rows().map((r) => (r.invoiceId === "I-103" ? { ...r, status: "failed", cause: null, action: null, errorCode: "TOOL_FAILED" } : r)),
});

test("장면 partial: 실패한 건만 다시 조사한다", async ({ page, stub }) => {
  stub.run = partialRun();
  stub.on("POST", /\/retry$/, () => { stub.run = makeRun(); return { status: 202, body: { runId: RUN, status: "queued" } }; });
  await page.goto(list);
  await expect(page.getByText("행복식품의 자료를 조회하지 못했습니다")).toBeVisible();
  await expect(page.locator("tbody")).toContainText("조회 실패");
  await expect(page.locator("tbody")).toContainText("재시도 필요");
  await page.getByRole("button", h("1건 재시도")).click();
  await expect(page.getByRole("button", h("1건 재시도"))).toHaveCount(0);
  expect(stub.posts()[0]!.body).toBe(JSON.stringify({ caseIds: ["case-103"] }));
});

test("자료가 변경된 건은 재시도하지 않고 새 조사를 안내한다", async ({ page, stub }) => {
  stub.run = makeRun({ status: "partial", progress: { total: 4, finished: 4, failed: 1 }, cases: rows().map((r, i) => (i ? r : { ...r, status: "stale" })) });
  await page.goto(list);
  await expect(page.getByText("자료가 변경된 1건은 새 조사를 시작하세요.")).toBeVisible();
  await expect(page.getByRole("button", { name: /재시도/ })).toHaveCount(0);
});

test("장면 failed: 장부 금액을 유지하고 전체를 다시 조사한다", async ({ page, stub }) => {
  stub.run = makeRun({ status: "failed", cases: rows().map((r) => ({ ...r, status: "failed", cause: null, action: null })) });
  await page.goto(list);
  await expect(page.getByText("4건의 조사를 마치지 못했습니다")).toBeVisible();
  await expect(page.locator(".total strong")).toHaveText("4,600,000원");
  await expect(page.getByRole("button", h("4건 재시도"))).toBeVisible();
});

test("장면 offline: AI 준비 실패 뒤 잔액만 조회한다", async ({ page, stub }) => {
  stub.latest = { run: null, openFollowups: [] };
  stub.on("POST", /^\/runs$/, (req) => req.body!.includes("balances")
    ? { status: 202, body: { runId: RUN, status: "queued" } }
    : fail(503, "AI_NOT_READY", "AI 조사를 시작할 수 없습니다."));
  await page.goto("/investigations");
  await page.getByRole("button", h("조사 시작")).click();
  await expect(page.getByRole("heading", h("Codex 연결을 확인해 주세요"))).toBeVisible();
  await expect(page.getByText("AI 조사를 시작할 수 없습니다.")).toBeVisible();
  await expect(page.getByText("연결 확인 필요")).toBeVisible();
  await page.getByRole("button", h("잔액만 보기")).click();
  await expect(page.locator("tbody tr")).toHaveCount(4);
  expect(stub.posts()).toHaveLength(2);
  expect(stub.posts()[1]!.body).toContain('"stage":"balances"');
  expect(stub.posts()[1]!.headers["idempotency-key"]).not.toBe(stub.posts()[0]!.headers["idempotency-key"]);
});

test("장면 offline: 세션의 AI 준비 검사 실패", async ({ page, stub }) => {
  stub.session.ai = { ready: false, code: "ENGINE_UNREACHABLE" };
  await page.goto(list);
  await expect(page.getByRole("heading", h("Codex 연결을 확인해 주세요"))).toBeVisible();
  await expect(page.getByRole("button", h("잔액만 보기"))).toBeVisible();
});

test("장면 disconnected: 새 실행 없이 같은 조사를 다시 연다", async ({ page, stub }) => {
  let down = false;
  stub.on("GET", /^\/runs\/[^/]+$/, () => (down ? "abort" : undefined));
  stub.run = makeRun({ status: "running" });
  await page.goto(list);
  await expect(page.locator("tbody tr")).toHaveCount(4);
  down = true;
  await expect(page.getByRole("heading", h("조사 결과를 불러오지 못했습니다"))).toBeVisible({ timeout: 8000 });
  await expect(page.locator("table, .summary")).toHaveCount(0);
  down = false;
  stub.run = makeRun();
  await page.getByRole("button", h("결과 다시 조회")).click();
  await expect(page.locator("tbody tr")).toHaveCount(4);
  expect(stub.posts()).toHaveLength(0);
});

test("장면 cancelled: 중단 요청 뒤 완료한 자료를 유지한다", async ({ page, stub }) => {
  stub.run = makeRun({ status: "running" });
  stub.on("POST", /\/cancel$/, () => {
    stub.run = makeRun({ status: "cancelled", cases: rows().map((r, i) => (i > 1 ? { ...r, status: "cancelled", cause: null, action: null } : r)) });
    return { status: 200, body: { runId: RUN, status: "cancelled" } };
  });
  await page.goto(list);
  await page.getByRole("button", h("조사 중단")).click();
  await expect(page.getByText("완료한 2건을 보존했습니다.")).toBeVisible();
  await expect(page.locator("tbody .tag", { hasText: "중단" })).toHaveCount(2);
  await expect(page.getByRole("button", h("조사 시작"))).toBeEnabled();
});

test("중단이 완료와 겹치면 서버 상태를 다시 읽는다", async ({ page, stub }) => {
  stub.run = makeRun({ status: "running" });
  stub.on("POST", /\/cancel$/, () => { stub.run = makeRun(); return fail(409, "RUN_FINISHED", "이미 완료된 조사입니다."); });
  await page.goto(list);
  await page.getByRole("button", h("조사 중단")).click();
  await expect(page.getByText("이미 완료된 조사입니다.")).toBeVisible();
  await expect(page.locator(".heading .tag")).toHaveText("조사 완료");
});

test("장면 denied: 금액을 지우고, 권한을 회복하면 다시 확인한다", async ({ page, stub }) => {
  let denied = true;
  stub.on("GET", /^\/runs\/[^/]+$/, () => (denied ? fail(403, "FORBIDDEN", "권한이 없습니다.") : undefined));
  await page.goto(list);
  await expect(page.getByRole("heading", h("조회 권한이 없습니다"))).toBeVisible();
  await expect(page.getByText("접근 거부")).toBeVisible();
  await expect(page.locator("table, .summary, .controls")).toHaveCount(0);
  await page.getByRole("button", h("권한 다시 확인")).click();
  await expect(page.getByText("여전히 조회 권한이 없습니다.")).toBeVisible();
  expect(stub.gets(/^\/runs\//).length).toBeGreaterThan(1);
  denied = false;
  await page.getByRole("button", h("권한 다시 확인")).click();
  await expect(page.locator("tbody tr")).toHaveCount(4);
});

test("쓰기가 403이면 금액을 모두 지운다", async ({ page, stub }) => {
  stub.on("POST", /^\/runs$/, () => fail(403, "FORBIDDEN", "권한이 없습니다."));
  await page.goto(list);
  await page.getByRole("button", h("조사 시작")).click();
  await expect(page.getByRole("heading", h("조회 권한이 없습니다"))).toBeVisible();
  await expect(page.locator("body")).not.toContainText("4,600,000");
});

test("401이면 로그인 링크를 안내한다", async ({ page, stub }) => {
  stub.on("GET", /^\/session$/, () => fail(401, "UNAUTHENTICATED", "로그인이 필요합니다."));
  await page.goto("/investigations");
  await expect(page.getByRole("heading", h("로그인이 필요합니다"))).toBeVisible();
  await expect(page.getByText("npm start")).toBeVisible();
  await expect(page.locator("table, .summary")).toHaveCount(0);
});

test("장면 readonly: 조회자는 접수 버튼 없이 읽는다", async ({ page, stub }) => {
  stub.session.user.role = "viewer";
  stub.run = partialRun();
  await page.goto(list);
  await expect(page.getByRole("heading", h("조회 전용으로 열었습니다"))).toBeVisible();
  await expect(page.locator(".controls")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /재시도|조사 시작|잔액만/ })).toHaveCount(0);
  await expect(page.locator(".profile")).toHaveText("조회자");
});

test("접수 응답을 잃으면 결과를 확인하고, 없으면 같은 키와 본문으로 다시 보낸다", async ({ page, stub }) => {
  stub.latest = { run: null, openFollowups: [] };
  let lost = true;
  stub.on("POST", /^\/runs$/, () => (lost ? "abort" : { status: 202, body: { runId: RUN, status: "queued" } }));
  await page.goto("/investigations");
  await page.getByRole("button", h("조사 시작")).click();
  await expect(page.getByRole("heading", h("조사 시작 요청이 반영되지 않았습니다"))).toBeVisible();
  lost = false;
  await page.getByRole("button", h("다시 보내기")).click();
  await expect(page.locator("tbody tr")).toHaveCount(4);
  const [first, second] = stub.posts();
  expect(second!.headers["idempotency-key"]).toBe(first!.headers["idempotency-key"]);
  expect(second!.body).toBe(first!.body);
  expect(stub.gets(/^\/commands\//)[0]!.path).toBe(`/commands/${first!.headers["idempotency-key"]}`);
});

test("BUSY 는 같은 키로 다시 보낸다", async ({ page, stub }) => {
  stub.run = partialRun();
  let busy = true;
  stub.on("POST", /\/retry$/, () => {
    if (busy) return fail(503, "BUSY", "저장이 몰려 있습니다.");
    stub.run = makeRun();
    return { status: 202, body: {} };
  });
  await page.goto(list);
  await page.getByRole("button", h("1건 재시도")).click();
  await expect(page.getByText("저장이 몰려 있습니다.")).toBeVisible();
  busy = false;
  await page.getByRole("button", h("다시 보내기")).click();
  await expect(page.getByRole("button", h("다시 보내기"))).toHaveCount(0);
  await expect(page.getByRole("button", h("1건 재시도"))).toHaveCount(0);
  const [a, b] = stub.posts();
  expect(b!.headers["idempotency-key"]).toBe(a!.headers["idempotency-key"]);
});

test("접수 중 새로고침하면 POST 없이 명령 결과를 확인해 잇는다", async ({ page, stub }) => {
  stub.latest = { run: null, openFollowups: [] };
  stub.on("POST", /^\/runs$/, () => "hang");
  await page.goto("/investigations");
  await page.getByRole("button", h("조사 시작")).click();
  await expect.poll(() => stub.posts().length).toBe(1);
  const stored = await page.evaluate(() => sessionStorage.getItem("ar.pending"));
  const key = stub.posts()[0]!.headers["idempotency-key"]!;
  expect(JSON.parse(stored!)).toEqual([{ kind: "run", key }]);
  stub.on("GET", /^\/commands\//, () => ({ status: 200, body: { status: 202, response: { runId: RUN, status: "queued" } } }));
  await page.reload();
  await expect(page.locator("tbody tr")).toHaveCount(4);
  expect(stub.posts()).toHaveLength(1);
  expect(await page.evaluate(() => sessionStorage.getItem("ar.pending"))).toBeNull();
});

test("키보드로 건을 열고 뒤로 돌아온다", async ({ page, stub }) => {
  await page.goto(list);
  await page.getByRole("link", h("대한상사 I-101 조사 내역")).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/cases\/case-101$/);
  await expect(page.locator("main")).toBeFocused();
  await page.goBack();
  await expect(page.locator("tbody tr")).toHaveCount(4);
  expect(stub.posts()).toHaveLength(0);
  expect(row(makeCase("return")).caseId).toBe("case-101");
});
