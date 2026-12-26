// DEC-01~07. 결정은 내부 기록만 만든다. 장부가 그대로인지는 공통 정리 단계에서 매번 대조한다.
import { NONE, button, caseOf, dialog, expect, investigate, openCase, row, test, total, writes } from "./lib/test.ts";

test("DEC-01 정산 확인과 조건 확인을 각각 고쳐 승인해도 잔액은 그대로다", async ({ launch, login }) => {
  const app = await launch();
  const a = await login(app, "A");
  await investigate(a.page);
  for (const [invoice, note, balance] of [["I-101", "정산팀에 R-11 반영 여부를 물었습니다.", "100,000원"], ["I-102", "분기 구매 수량을 영업팀에 확인합니다.", "200,000원"]] as const) {
    await openCase(a.page, invoice);
    await button(a.page, "확인 기록 검토").click();
    await dialog(a.page).getByLabel("담당자가 확인할 내용").fill(note);
    await button(a.page, "기록 승인 및 저장").click();
    await expect(a.page.locator("#result")).toContainText("내부 확인 기록을 저장했습니다");
    await expect(a.page.locator("#result")).toContainText(note);
    await expect(a.page.locator(".balance dd").last()).toHaveText(balance);
    await expect(button(a.page, "확인 기록 검토")).toHaveCount(0);
    await a.page.getByRole("link", { name: "조사 목록" }).click();
    await expect(row(a.page, invoice)).toContainText("확인 기록 저장");
  }
  await expect(total(a.page)).toHaveText("4,600,000원");
  expect(app.rows("SELECT invoice_id, outcome, action FROM decisions ORDER BY invoice_id"))
    .toEqual([{ invoice_id: "I-101", outcome: "approve", action: "review" }, { invoice_id: "I-102", outcome: "approve", action: "review" }]);
  expect(app.count("adjustments")).toBe(0);
  expect(writes(app)).toEqual({ decisions: 2, followups: 0, checks: 0, audits: 2 });
});

test("DEC-02·06 초안은 빈 본문과 변조를 막고 미발송 글로만 남는다", async ({ launch, login }) => {
  const app = await launch();
  const a = await login(app, "A");
  await investigate(a.page);
  const { path } = await openCase(a.page, "I-103");
  const send = (action: string, payload: unknown) => a.post(`${path}/decisions`, { version: 1, outcome: "approve", action, payload });
  await test.step("DEC-06 일정으로 바꾸거나 수신 주소를 더하면 422다", async () => {
    expect((await send("schedule", { dueAt: "2026-12-30T00:00:00Z" })).status).toBe(422);
    expect((await send("draft", { subject: "제목", body: "본문", to: "buyer@example.com" })).status).toBe(422);
    expect((await a.post(`${path}/decisions`, { version: 1, outcome: "approve", action: "draft", payload: { subject: "제목", body: "본문" }, to: "buyer@example.com" })).status).toBe(422);
    expect(writes(app)).toEqual(NONE);
  });
  await button(a.page, "확인 요청 초안 검토").click();
  const body = dialog(a.page).getByLabel("본문");
  await expect(body).toHaveValue(/I-103 청구액 3,000,000원.*2,700,000원.*차액 300,000원/s);
  await expect(dialog(a.page).locator("input, textarea")).toHaveCount(2); // 제목과 본문뿐이다.
  await body.fill("  \n ");
  await button(a.page, "초안 승인 및 저장").click();
  await expect(dialog(a.page).getByRole("alert")).toHaveText("본문을 입력해 주세요.");
  expect(writes(app)).toEqual(NONE);
  await body.fill("안녕하세요, 한 해 동안 감사했습니다. 차액 300,000원의 내역을 알려 주세요.");
  await button(a.page, "초안 승인 및 저장").click();
  await expect(a.page.locator("#result")).toContainText("초안을 저장했습니다 · 미발송");
  await a.page.reload();
  await expect(a.page.locator("#result")).toContainText("한 해 동안 감사했습니다.");
  await expect(a.page.locator("main")).not.toContainText("buyer@example.com");
  expect(Object.keys((await caseOf(a, path)).decision!.payload)).toEqual(["subject", "body"]);
  expect(writes(app)).toEqual({ decisions: 1, followups: 0, checks: 0, audits: 1 });
});

test("DEC-03 약속일 당일은 거절하고 다음 날 09시 일정 한 건을 만든다", async ({ launch, login }) => {
  const app = await launch();
  const a = await login(app, "A");
  await investigate(a.page);
  const { path } = await openCase(a.page, "I-104");
  await button(a.page, "재확인 일정 검토").click();
  const due = dialog(a.page).getByLabel("확인 일시");
  await due.fill("2026-12-29T10:00");
  await button(a.page, "일정 승인 및 등록").click();
  await expect(dialog(a.page).getByRole("alert")).toContainText("12월 30일 이후를 선택해 주세요.");
  expect((await a.post(`${path}/decisions`, { version: 1, outcome: "approve", action: "schedule", payload: { dueAt: "2026-12-29T01:00:00Z" } })).status).toBe(422);
  expect(writes(app)).toEqual(NONE);
  await due.fill("2026-12-30T09:00");
  await button(a.page, "일정 승인 및 등록").click();
  await expect(a.page.locator("#result")).toContainText("2026. 12. 30 09:00 KST");
  await expect(button(a.page, "입금 재확인")).toHaveCount(0);
  await a.page.getByRole("link", { name: "조사 목록" }).click();
  await expect(a.page.getByRole("region", { name: "미결 일정 1건" })).toContainText("우리산업 · I-104 · 12월 30일 오전 9시 입금 확인");
  await expect(row(a.page, "I-104")).toContainText("일정 등록");
  expect(app.rows("SELECT invoice_id, due_at, status, version FROM followups")).toEqual([{ invoice_id: "I-104", due_at: "2026-12-30T00:00:00Z", status: "open", version: 1 }]);
});

test("DEC-04 닫기, 취소, Esc와 빈 사유는 저장하지 않고 반려는 사유를 남긴다", async ({ launch, login }) => {
  const app = await launch();
  const a = await login(app, "A");
  await investigate(a.page);
  await openCase(a.page, "I-102");
  const open = button(a.page, "확인 기록 검토");
  for (const leave of [() => button(a.page, "닫기").click(), () => button(a.page, "취소").click(), () => a.page.keyboard.press("Escape")]) {
    await open.click();
    await dialog(a.page).getByRole("textbox").fill("버릴 글");
    await leave();
    await expect(dialog(a.page)).toHaveCount(0);
    await expect(open).toBeFocused();
  }
  await open.click();
  await expect(dialog(a.page).getByRole("textbox")).not.toHaveValue(/버릴 글/);
  await button(a.page, "취소").click();
  await button(a.page, "반려").click();
  await dialog(a.page).getByLabel("반려 사유").fill("   ");
  await button(a.page, "반려 확정").click();
  await expect(dialog(a.page).getByRole("alert")).toHaveText("반려 사유를 입력해 주세요.");
  expect(writes(app)).toEqual(NONE);
  await dialog(a.page).getByLabel("반려 사유").fill("계약 확인 필요");
  await button(a.page, "반려 확정").click();
  await expect(a.page.locator("#result")).toContainText("계약 확인 필요");
  await expect(open).toHaveCount(0);
  await expect(button(a.page, "반려")).toHaveCount(0);
  await a.page.getByRole("link", { name: "조사 목록" }).click();
  await expect(row(a.page, "I-102")).toContainText("반려");
  expect(app.rows("SELECT outcome, payload_json FROM decisions")).toEqual([{ outcome: "reject", payload_json: '{"reason":"계약 확인 필요"}' }]);
  expect(writes(app)).toEqual({ decisions: 1, followups: 0, checks: 0, audits: 1 });
});

test("DEC-07 일정 저장이 실패하면 결정도 남지 않고, 같은 키로 다시 저장된다", async ({ launch, login }) => {
  const app = await launch();
  const a = await login(app, "A");
  await investigate(a.page);
  await openCase(a.page, "I-104");
  const keys: string[] = [];
  a.page.on("request", (request) => { if (request.method() === "POST") keys.push(request.headers()["idempotency-key"]!); });
  app.sabotage("CREATE TRIGGER e2e_fail BEFORE INSERT ON followups BEGIN SELECT RAISE(ABORT, 'e2e'); END");
  a.allow(500, 404);
  await button(a.page, "재확인 일정 검토").click();
  await button(a.page, "일정 승인 및 등록").click();
  await expect(dialog(a.page)).toContainText("아직 저장되지 않았습니다");
  expect(writes(app)).toEqual(NONE);
  app.sabotage("DROP TRIGGER e2e_fail");
  await button(a.page, "일정 승인 및 등록").click();
  await expect(a.page.locator("#result")).toContainText("재확인 일정을 등록했습니다");
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  expect(writes(app)).toEqual({ decisions: 1, followups: 1, checks: 0, audits: 1 });
  expect(app.count("followups f JOIN decisions d ON d.id=f.decision_id JOIN audit_events e ON e.entity_id=d.id")).toBe(1);
});
