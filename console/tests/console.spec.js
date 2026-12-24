import { test, expect } from "@playwright/test";

const SESSION = "de305d54-75b4-431b-adb2-eb6b9e546014";
const initialSettings = {
  provider: "openai",
  apiKey: "",
  apiKeySet: false,
  apiUrl: "https://example.com/v1",
  model: "qwen3-coder-plus",
  approvalMode: "default",
  maxTurns: 30,
  timeoutMs: 300000,
  mcpServers: {},
};
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Allow-Methods": "GET, PATCH, POST, OPTIONS",
};

function sse(events) {
  return events
    .map(
      (event, index) =>
        `event: ${event.type}\ndata: ${JSON.stringify({ requestId: "request-test", seq: index + 1, timestamp: new Date().toISOString(), ...event })}\n\n`,
    )
    .join("");
}
function completeChat(text = "프로젝트를 확인했습니다.") {
  return sse([
    { type: "start", data: {} },
    {
      type: "qwen",
      data: { type: "system", subtype: "init", session_id: SESSION },
    },
    {
      type: "qwen",
      data: { type: "stream_event", event: { type: "message_start" } },
    },
    {
      type: "qwen",
      data: {
        type: "stream_event",
        event: { type: "content_block_delta", delta: { text } },
      },
    },
    {
      type: "qwen",
      data: {
        type: "assistant",
        message: {
          content: [
            { type: "text", text },
            {
              type: "tool_use",
              id: "read-1",
              name: "read_file",
              input: { path: "README.md" },
            },
          ],
        },
      },
    },
    {
      type: "qwen",
      data: {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "read-1",
              content: "ChatEngine fixture project",
            },
          ],
        },
      },
    },
    {
      type: "qwen",
      data: { type: "result", result: text, usage: { total_tokens: 42 } },
    },
    {
      type: "done",
      data: {
        status: "completed",
        result: text,
        sessionId: SESSION,
        exitCode: 0,
      },
    },
  ]);
}

async function mockApi(page, chatHandler) {
  const states = new Map();
  const patches = [];
  const chats = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const state = states.get(url.origin) || { ...initialSettings };
    states.set(url.origin, state);
    const fulfill = (json, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json",
        headers: cors,
        body: JSON.stringify(json),
      });
    if (request.method() === "OPTIONS") return fulfill({});
    if (url.pathname === "/api/health")
      return fulfill({
        implementation: url.port === "3003" ? "codex" : "qwen-code",
        engineReady: true,
        status: "ok",
      });
    if (url.pathname === "/api/settings") {
      if (request.method() === "PATCH") {
        const payload = request.postDataJSON();
        patches.push(payload);
        if ("apiKeySet" in payload)
          return fulfill({ error: { message: "읽기 전용 필드입니다." } }, 400);
        for (const key of Object.keys(initialSettings))
          if (key !== "apiKey" && key in payload) state[key] = payload[key];
        if ("apiKey" in payload) state.apiKeySet = Boolean(payload.apiKey);
      }
      return fulfill(state);
    }
    if (url.pathname === '/api/mcp') return fulfill({servers:[{name:'sample',type:'http',enabled:true,status:'connected',toolCount:2}]});
    if (url.pathname.startsWith('/api/interactions/')) return fulfill({accepted:true});
    if (url.pathname === "/api/chat") {
      chats.push({ ...request.postDataJSON(), origin: url.origin });
      if (chatHandler) return chatHandler(route, chats.length);
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        headers: cors,
        body: completeChat(),
      });
    }
    return fulfill({ error: { message: "Not found" } }, 404);
  });
  return { patches, chats, states };
}

test("settings save replacement, blank preservation and explicit clearing without browser secret storage", async ({
  page,
}) => {
  const api = await mockApi(page);
  await page.goto("/");
  await page.getByRole("button", { name: "엔진 설정", exact: true }).click();
  await page
    .getByLabel("모델 API 키", { exact: true })
    .fill("test-provider-secret");
  await page.getByRole("button", { name: "변경사항 저장" }).click();
  await expect(
    page.getByText("설정을 저장했습니다. 다음 메시지부터 적용됩니다."),
  ).toBeVisible();
  await expect(page.getByText("서버에 저장됨", { exact: true })).toBeVisible();
  expect(api.patches[0].apiKey).toBe("test-provider-secret");
  expect(api.patches[0].provider).toBe("openai");
  await page.getByLabel("모델 이름").fill("updated-model");
  await page.getByLabel("모델 제공자").selectOption("ollama");
  await page.getByRole("button", { name: "변경사항 저장" }).click();
  await expect.poll(() => api.patches.length).toBe(2);
  expect(api.patches[1]).not.toHaveProperty("apiKey");
  expect(api.patches[1]).not.toHaveProperty("apiKeySet");
  expect(api.patches[1].provider).toBe("ollama");
  await expect(page.getByLabel("모델 제공자")).toHaveValue("ollama");
  await expect(page.getByText("서버에 저장됨", { exact: true })).toBeVisible();
  await page.getByLabel("저장된 모델 API 키 삭제").check();
  await page.getByRole("button", { name: "변경사항 저장" }).click();
  await expect.poll(() => api.patches.length).toBe(3);
  expect(api.patches[2].apiKey).toBe("");
  await expect(page.getByText("등록되지 않음", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() =>
      JSON.stringify({
        local: { ...localStorage },
        session: { ...sessionStorage },
      }),
    ),
  ).not.toContain("test-provider-secret");
});

test("server authentication precedes editing and saving model settings", async ({ page }) => {
  const api = await mockApi(page);
  await page.route("**/api/settings", async (route) => {
    if (route.request().headers().authorization === "Bearer local-test-token") {
      return route.fallback();
    }
    return route.fulfill({ status: 401, headers: cors, json: { error: { message: "Unauthorized" } } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "설정 열기", exact: true }).click();
  const token = page.getByLabel("서버 액세스 토큰");
  await expect(page.getByRole("alert")).toContainText("서버 인증이 필요합니다");
  await expect(page.getByLabel("모델 API 키", { exact: true })).toHaveCount(0);
  await token.fill("incorrect-token");
  await page.getByRole("button", { name: "연결 적용" }).click();
  await expect(page.getByText("서버 인증 필요", { exact: true })).toBeVisible();
  await token.fill("local-test-token");
  await page.getByRole("button", { name: "연결 적용" }).click();
  await page.getByLabel("모델 이름").fill("saved-after-auth");
  await page.getByRole("button", { name: "변경사항 저장" }).click();
  await expect(page.getByText("설정을 저장했습니다. 다음 메시지부터 적용됩니다.")).toBeVisible();
  expect(api.patches[0].model).toBe("saved-after-auth");
  await page.reload();
  await page.getByRole("button", { name: "엔진 설정", exact: true }).click();
  await expect(page.getByLabel("모델 이름")).toHaveValue("saved-after-auth");
});

test("chat UI shows one final answer, inspectable tool details and backend-scoped continuation", async ({
  page,
}) => {
  const api = await mockApi(page);
  await page.goto("/");
  await expect(page.getByText("연결됨 · 엔진 준비 완료")).toBeVisible();
  await page.screenshot({
    path: "test-results/console-desktop.png",
    fullPage: true,
  });
  await page.getByLabel("메시지", { exact: true }).fill("프로젝트를 살펴봐 줘");
  await page.getByRole("button", { name: "메시지 전송" }).click();
  await expect(
    page.getByText("프로젝트를 확인했습니다.", { exact: true }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: /실행 완료/ }).click();
  await page.locator("summary").filter({ hasText: "read_file" }).click();
  await expect(
    page.getByText("ChatEngine fixture project", { exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".tool-detail pre").filter({ hasText: "README.md" }),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/console-chat.png",
    fullPage: true,
  });
  await page.getByLabel("메시지", { exact: true }).fill("계속해 줘");
  await page.getByLabel("메시지", { exact: true }).press("Enter");
  await expect.poll(() => api.chats.length).toBe(2);
  expect(api.chats[1].sessionId).toBe(SESSION);
  expect(api.chats[0].origin).toBe("http://localhost:3002");
  await page.getByLabel("API 서버 선택").selectOption("codex");
  await expect(
    page.getByRole("heading", { name: /아이디어에서 실행까지/ }),
  ).toBeVisible();
  await expect(page.getByText("연결됨 · 엔진 준비 완료")).toBeVisible();
  await page.getByLabel("메시지", { exact: true }).fill("Codex에서 시작");
  await page.getByRole("button", { name: "메시지 전송" }).click();
  await expect.poll(() => api.chats.length).toBe(3);
  expect(api.chats[2].origin).toBe("http://localhost:3003");
  expect(api.chats[2]).not.toHaveProperty("sessionId");
});

test("cancellation, IME handling, Shift+Enter and HTTP errors keep the composer usable", async ({
  page,
}) => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const api = await mockApi(page, async (route, count) => {
    if (count === 1) {
      await gate;
      try {
        await route.fulfill({
          headers: cors,
          contentType: "text/event-stream",
          body: completeChat(),
        });
      } catch {
        /* Request was intentionally cancelled. */
      }
    } else
      await route.fulfill({
        status: 422,
        headers: cors,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "TEST", message: "테스트 서버 오류" },
        }),
      });
  });
  await page.goto("/");
  const composer = page.getByLabel("메시지", { exact: true });
  await composer.fill("한글");
  await expect(page.getByRole("button", { name: "메시지 전송" })).toBeEnabled();
  await composer.evaluate((element) =>
    element.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        bubbles: true,
        isComposing: true,
      }),
    ),
  );
  expect(api.chats).toHaveLength(0);
  await composer.press("Shift+Enter");
  await expect(composer).toHaveValue("한글\n");
  await expect(page.getByRole("button", { name: "메시지 전송" })).toBeEnabled();
  await page.getByRole("button", { name: "메시지 전송" }).click();
  await expect(page.getByRole("button", { name: "생성 중지" })).toBeVisible();
  await page.getByRole("button", { name: "생성 중지" }).click();
  await expect(
    page.getByText(
      "요청을 중지했습니다. 새로운 메시지로 대화를 이어갈 수 있습니다.",
    ),
  ).toBeVisible();
  release();
  await composer.fill("재시도");
  await page.getByRole("button", { name: "메시지 전송" }).click();
  await expect(
    page.getByText("테스트 서버 오류", { exact: true }),
  ).toBeVisible();
  await expect(composer).toBeEnabled();
});

test("mobile menu, settings and composer fit a narrow viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "메뉴 열기" })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "test-results/console-mobile.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "메뉴 열기" }).click();
  await expect(page.locator(".brand")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByLabel("API 서버 선택")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator(".brand")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "메뉴 열기" })).toBeFocused();
  await page.getByRole("button", { name: "메뉴 열기" }).click();
  await page.getByRole("button", { name: "엔진 설정", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "엔진 설정", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "test-results/console-settings-mobile.png",
    fullPage: true,
  });
});

test("custom URL persists while the optional server bearer token remains session-only", async ({
  page,
}) => {
  await mockApi(page);
  const authorization = [];
  const otherTokens = [];
  page.on("request", (request) => {
    if (request.url().startsWith("http://localhost:4001/api/"))
      authorization.push(request.headers().authorization);
    else if (new URL(request.url()).pathname.startsWith("/api/"))
      otherTokens.push(request.headers().authorization);
  });
  await page.addInitScript(() => sessionStorage.setItem("chatengine.serverToken", "legacy-unscoped"));
  await page.goto("/");
  await page.getByRole("button", { name: "엔진 설정", exact: true }).click();
  await page.getByLabel("API 서버", { exact: true }).selectOption("custom");
  await page
    .getByLabel("서버 주소", { exact: true })
    .fill("http://localhost:4001/");
  await page
    .getByLabel("서버 액세스 토큰", { exact: false })
    .fill("synthetic-server-token");
  await page.getByRole("button", { name: "연결 적용" }).click();
  await expect(page.locator(".connection-address code")).toHaveText(
    "http://localhost:4001",
  );
  await expect(page.getByText("연결됨 · 엔진 준비 완료")).toBeVisible();
  expect(authorization).toContain("Bearer synthetic-server-token");
  const storage = await page.evaluate(() => ({
    local: { ...localStorage },
    session: { ...sessionStorage },
  }));
  expect(storage.local["chatengine.customUrl"]).toBe("http://localhost:4001");
  expect(JSON.stringify(storage.local)).not.toContain("synthetic-server-token");
  expect(storage.session["chatengine.serverToken:http://localhost:4001"]).toBe(
    "synthetic-server-token",
  );
  expect(storage.session).not.toHaveProperty("chatengine.serverToken");
  await page.reload();
  await expect(page.getByText("연결됨 · 엔진 준비 완료")).toBeVisible();
  await page.getByRole("button", { name: "엔진 설정", exact: true }).click();
  await expect(
    page.getByLabel("서버 액세스 토큰", { exact: false }),
  ).toHaveValue("synthetic-server-token");
  await page.getByLabel("서버 주소", { exact: true }).fill("http://localhost:4002");
  await expect(page.getByLabel("서버 액세스 토큰")).toHaveValue("");
  await page.getByRole("button", { name: "연결 적용" }).click();
  await expect(page.locator(".connection-address code")).toHaveText("http://localhost:4002");
  await page.getByLabel("API 서버 선택").selectOption("codex");
  await expect(page.getByText("연결됨 · 엔진 준비 완료")).toBeVisible();
  expect(otherTokens.every((value) => value === undefined)).toBe(true);
});

test("an aborted settings response cannot overwrite the newly selected backend", async ({
  page,
}) => {
  await mockApi(page);
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/api/settings", async (route) => {
    if (new URL(route.request().url()).port === "3002") {
      await held;
      try {
        await route.fulfill({
          contentType: "application/json",
          headers: cors,
          body: JSON.stringify({
            ...initialSettings,
            model: "stale-qwen-model",
          }),
        });
      } catch {
        /* The backend switch intentionally aborts this request. */
      }
    } else
      await route.fulfill({
        contentType: "application/json",
        headers: cors,
        body: JSON.stringify({
          ...initialSettings,
          provider: "ollama",
          model: "current-codex-model",
        }),
      });
  });
  await page.goto("/");
  await page.getByLabel("API 서버 선택").selectOption("codex");
  await expect(
    page.getByRole("button", { name: "current-codex-model" }),
  ).toBeVisible();
  release();
  await page.getByRole("button", { name: "엔진 설정", exact: true }).click();
  await expect(page.getByLabel("모델 이름")).toHaveValue("current-codex-model");
  await expect(page.getByLabel("모델 제공자")).toHaveValue("ollama");
});


test('MCP settings save only their own fields and connection inspection displays discovered tools', async ({page}) => {
  const api=await mockApi(page);await page.goto('/');await page.getByRole('button',{name:'엔진 설정',exact:true}).click();
  const mcp={sample:{type:'http',url:'http://127.0.0.1:4000/mcp',readOnly:true,headers:{Authorization:'[REDACTED]'}}};
  await page.getByLabel('MCP 서버 설정 JSON').fill(JSON.stringify(mcp));await page.getByRole('button',{name:'MCP 설정 저장',exact:true}).click();
  await expect(page.getByText('MCP 설정을 저장했습니다. 다음 요청부터 적용됩니다.')).toBeVisible();
  expect(api.patches).toEqual([{mcpServers:mcp}]);
  await page.getByRole('button',{name:'MCP 연결 검사',exact:true}).click();await expect(page.getByText(/connected · 도구 2개/)).toBeVisible();
  await page.getByLabel('MCP 서버 설정 JSON').fill('{');await page.getByRole('button',{name:'MCP 설정 저장',exact:true}).click();
  expect(api.patches).toHaveLength(1);
});

test('streamed operator question is rendered and its answer uses the interaction API', async ({page}) => {
  const answers=[];
  await mockApi(page,route=>route.fulfill({status:200,contentType:'text/event-stream',headers:cors,body:sse([{type:'interaction',data:{id:'native-approval',question:'검토 결과를 게시할까요?',preview:'검토 결과 초안',options:['Approve','Cancel']}}])}));
  await page.route('**/api/interactions/**',async route=>{answers.push({url:route.request().url(),body:route.request().postDataJSON()});await route.fulfill({status:200,contentType:'application/json',headers:cors,body:'{"accepted":true}'});});
  await page.goto('/');await page.getByLabel('메시지',{exact:true}).fill('검토 실행');await page.getByRole('button',{name:'메시지 전송'}).click();
  await expect(page.getByText('검토 결과를 게시할까요?')).toBeVisible();await page.getByText('실행 내용 확인',{exact:true}).click();await expect(page.getByText('검토 결과 초안',{exact:true})).toBeVisible();await page.getByRole('button',{name:'승인',exact:true}).click();
  await expect(page.getByText('응답을 전달했습니다.')).toBeVisible();expect(answers).toHaveLength(1);expect(answers[0].url).toContain('/api/interactions/native-approval');expect(answers[0].body).toEqual({answer:'Approve'});
});

test("server selector offers Qwen Code and Codex and migrates legacy stored backends", async ({
  page,
}) => {
  const api = await mockApi(page);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("legacy-seeded")) {
      localStorage.setItem("chatengine.backend", "node");
      sessionStorage.setItem("legacy-seeded", "1");
    }
  });
  await page.goto("/");
  const selector = page.getByLabel("API 서버 선택");
  await expect(selector).toHaveValue("qwen");
  await expect(selector.locator("option")).toHaveText([
    "Qwen Code",
    "Codex",
    "Custom API",
  ]);
  await expect(page.getByText("연결됨 · 엔진 준비 완료")).toBeVisible();
  await page.getByLabel("메시지", { exact: true }).fill("Qwen 요청");
  await page.getByRole("button", { name: "메시지 전송" }).click();
  await expect.poll(() => api.chats.length).toBe(1);
  expect(api.chats[0].origin).toBe("http://localhost:3002");
  await selector.selectOption("codex");
  await page.reload();
  await expect(selector).toHaveValue("codex");
  await page.getByRole("button", { name: "엔진 설정", exact: true }).click();
  await expect(page.getByLabel("API 서버", { exact: true }).locator("option")).toHaveText([
    "Qwen Code · localhost:3002",
    "Codex · localhost:3003",
    "직접 입력",
  ]);
  await page.evaluate(() => localStorage.setItem("chatengine.backend", "rust"));
  await page.reload();
  await expect(page.getByLabel("API 서버 선택")).toHaveValue("qwen");
});

test("chat renders Markdown tables, inline breaks and SmartMD diagrams", async ({ page }) => {
  const answer = [
    "### 시스템 리소스 추정",
    "",
    "| 구성 요소 | 메모리 | CPU | 디스크 |",
    "|-----------|--------|-----|--------|",
    "| **인덱스** | 300 MB<br>캐시 | 1 core | 50 MB |",
    "| 재랭커 | `k=1.2` | 2 core | - |",
    "",
    "::: tip title=\"추가 팁\"",
    "결과를 **검토**하세요.",
    ":::",
    "",
    "```json", "{", '  "example": "{{unexpanded}}"', "}", "```",
    "",
    "```mermaid", "flowchart LR", "  A[입력] --> B[출력]", "```",
  ].join("\n");
  await mockApi(page, route => route.fulfill({
    headers: cors, contentType: "text/event-stream", body: completeChat(answer),
  }));
  await page.goto("/");
  await page.getByLabel("메시지", { exact: true }).fill("시스템 리소스 표와 흐름도");
  await page.getByRole("button", { name: "메시지 전송" }).click();
  const message = page.locator(".assistant-message .markdown");
  await expect(message.getByRole("columnheader")).toHaveCount(4);
  await expect(message.getByRole("row")).toHaveCount(3);
  await expect(message.locator("td strong")).toHaveText("인덱스");
  await expect(message.locator("td br")).toHaveCount(1);
  await expect(message.locator("td code")).toHaveText("k=1.2");
  await expect(message.locator(".smart-callout strong")).toHaveText("검토");
  await expect(message.locator("pre code")).toHaveText('{\n  "example": "{{unexpanded}}"\n}');
  await expect(message.locator(".mermaid svg")).toBeVisible({ timeout: 20000 });
  await expect(message.locator(".mermaid svg")).toContainText("출력");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("progress is shown live while the engine runs and folds when it finishes", async ({ page }) => {
  await mockApi(page);
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = (input, init) => {
      if (!String(input).endsWith("/api/chat")) return original(input, init);
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        start(controller) {
          window.emit = (type, data) =>
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type, data })}\n\n`));
          window.finish = () => controller.close();
        },
      });
      return Promise.resolve(new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
    };
  });
  const emit = (type, data) => page.evaluate(([t, d]) => window.emit(t, d), [type, data]);
  await page.goto("/");
  await page.locator(".composer textarea").fill("피보나치");
  await page.getByRole("button", { name: "메시지 전송" }).click();
  await page.waitForFunction(() => window.emit);
  const toggle = page.locator(".process-toggle");
  const thinking = page.locator(".thinking pre");

  await emit("start", {});
  await emit("qwen", { type: "stream_event", event: { type: "content_block_delta", delta: { thinking: "줄\n".repeat(60) + "마지막 생각" } } });
  await expect(toggle).toContainText("생각하는 중");
  await expect(thinking).toBeVisible();
  await expect.poll(() => thinking.evaluate((e) => e.scrollTop > 0 && e.scrollHeight - e.scrollTop - e.clientHeight < 2)).toBe(true);
  await expect(page.locator(".process-elapsed")).toHaveText(/[1-9]초/);

  await emit("qwen", { type: "assistant", message: { content: [{ type: "tool_use", id: "c1", name: "shell", input: { command: "gcc fib.c" } }] } });
  await emit("qwen", { type: "tool_progress", tool_use_id: "c1", output_delta: "compiling" });
  await expect(toggle).toContainText("shell 실행 중");
  await expect(toggle).toContainText("gcc fib.c");
  await expect(page.locator(".tool-detail pre").filter({ hasText: "compiling" })).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });

  await emit("qwen", { type: "result", result: "완료했습니다." });
  await emit("done", { status: "completed", result: "완료했습니다." });
  await page.evaluate(() => window.finish());
  await expect(toggle).toContainText("실행 완료");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(thinking).toBeHidden();
  await expect(page.locator(".markdown")).toContainText("완료했습니다.");
});
