import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test, expect } from "@playwright/test";
import { consumeEventStream } from "../src/lib/api.js";

const engines = [
  {
    id: "qwen",
    container: "chatengine-rust",
    port: 3002,
    implementation: "rust",
  },
  {
    id: "codex",
    container: "chatengine-codex",
    port: 3003,
    implementation: "codex",
  },
];
const chatTimeout = 120000;

function docker(args, input) {
  return execFileSync("docker", args, {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

async function connect(page, engine) {
  await page.getByLabel("API 서버 선택").selectOption(engine.id);
  await page.getByRole("button", { name: "엔진 설정", exact: true }).click();
  const address = page.locator(".connection-address code");
  const binding = docker([
    "port",
    engine.container,
    engine.port + "/tcp",
  ]).trim();
  expect(binding).toMatch(/^127\.0\.0\.1:\d+$/);
  const port = binding.split(":")[1];
  await expect(address).toHaveText(
    new RegExp("^http://(localhost|127\\.0\\.0\\.1):" + port + "$"),
  );

  const token = docker([
    "exec",
    engine.container,
    "printenv",
    "CHATENGINE_API_TOKEN",
  ]).trim();
  if (!token)
    throw new Error("Missing API access token in " + engine.container);
  await page.getByLabel("서버 액세스 토큰").fill(token);
  await page.getByRole("button", { name: "연결 적용" }).click();
  await expect(page.locator(".connection-address")).toContainText(
    engine.implementation + " · 엔진 준비됨",
  );
  await expect(page.getByLabel("모델 API 키", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("모델 이름")).toHaveValue(/\S/);
  const baseUrl = await address.textContent();
  await page.getByRole("button", { name: "대화로 돌아가기" }).click();
  await expect(page.getByText("연결됨 · 엔진 준비 완료")).toBeVisible();
  return baseUrl;
}

async function send(page, baseUrl, prompt) {
  await page.getByLabel("메시지", { exact: true }).fill(prompt);
  const response = page.waitForResponse(
    (r) => r.url() === baseUrl + "/api/chat" && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "메시지 전송" }).click();
  const stream = await response;
  expect(stream.status()).toBe(200);
  expect(stream.headers()["content-type"]).toContain("text/event-stream");
  return stream;
}

async function completed(page, text) {
  const turn = page.locator(".assistant-message").last();
  await expect(turn.locator(".process-toggle")).toHaveText(
    /실행 완료|실행 기록 확인/,
    { timeout: chatTimeout },
  );
  await expect(turn.getByRole("alert")).toHaveCount(0);
  await expect(turn.locator(".markdown")).toContainText(text);
  const events = [];
  const streamText = await page.evaluate(() => window.lastChatStream);
  await consumeEventStream(new Response(streamText), (e) =>
    events.push(e),
  );
  const done = events.find((e) => e.type === "done");
  expect(done?.data.status).toBe("completed");
  expect(done.data.result).toContain(text);
  expect(done.data.sessionId).toBeTruthy();
  expect(
    events.some((e) => e.type === "qwen" && e.data?.type === "stream_event"),
  ).toBe(true);
  const streamedText = events
    .filter(
      (event) => event.type === "qwen" && event.data?.event?.delta?.type === "text_delta",
    )
    .map((event) => event.data.event.delta.text)
    .join("");
  expect(streamedText).toContain(text);
  return done.data.sessionId;
}

test("Docker backends authenticate separately, stream multilingual tool output, resume sessions, and recover after cancellation", async ({
  page,
}) => {
  test.skip(
    process.env.CHATENGINE_LIVE_TEST !== "1",
    "Requires both deployed Docker engines with configured models.",
  );
  test.setTimeout(8 * chatTimeout);
  const file = "console-e2e-" + randomUUID() + ".txt";
  const fixtures = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const sessions = [];
  let baseUrl;
  try {
    // Read SSE through the browser's UTF-8 Fetch decoder. Chromium DevTools can
    // transcode text/event-stream bodies when Playwright retrieves response.body().
    await page.addInitScript(() => {
      const browserFetch = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const response = await browserFetch(...args);
        if (new URL(response.url).pathname === "/api/chat") {
          window.lastChatStream = response.clone().text().catch(() => "");
        }
        return response;
      };
    });
    await page.goto("/");
    for (const engine of engines) {
      const marker = "E2E-서울-東京-Привет-" + randomUUID();
      docker(
        [
          "exec",
          "-i",
          engine.container,
          "sh",
          "-ec",
          'cd "$CHATENGINE_WORKSPACE"; umask 077; set -C; cat > "$1"',
          "fixture",
          file,
        ],
        marker + "\n",
      );
      fixtures.push(engine.container);
      baseUrl = await connect(page, engine);
      await expect(page.locator(".assistant-message")).toHaveCount(0);

      // Only the container knows the marker. It is never included in either prompt.
      const first = await send(
        page,
        baseUrl,
        "Use your file reading tool (or shell cat) to read the relative file " +
          file +
          " in your current workspace. Reply only with its exact single line. Do not edit files.",
      );
      expect(first.request().postDataJSON()).not.toHaveProperty("sessionId");
      const session = await completed(page, marker);
      expect(sessions).not.toContain(session);
      sessions.push(session);

      const turn = page.locator(".assistant-message").last();
      await turn.locator(".process-toggle").click();
      const output = turn
        .locator("li.completed .tool-detail")
        .filter({
          has: page.getByText("출력", { exact: true }),
        })
        .locator("pre")
        .filter({ hasText: marker })
        .first();
      await expect(output).toHaveCount(1);
      const details = output.locator("xpath=ancestor::details[1]");
      await details.locator("summary").click();
      await expect(output).toBeVisible();

      const second = await send(
        page,
        baseUrl,
        "Repeat the exact single line from your previous answer from memory. Do not use tools.",
      );
      expect(second.request().postDataJSON().sessionId).toBe(session);
      expect(await completed(page, marker)).toBe(session);
    }

    await send(
      page,
      baseUrl,
      "Write a detailed ten-paragraph account of the four seasons.",
    );
    await page.getByRole("button", { name: "생성 중지" }).click();
    await expect(
      page.getByText(
        "요청을 중지했습니다. 새로운 메시지로 대화를 이어갈 수 있습니다.",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "새 대화" }).click();
    const recovery = "RECOVERED-" + randomUUID();
    const after = await send(page, baseUrl, "Reply with exactly " + recovery);
    expect(after.request().postDataJSON()).not.toHaveProperty("sessionId");
    expect(sessions).not.toContain(await completed(page, recovery));
    expect(errors).toEqual([]);
  } finally {
    for (const container of fixtures)
      docker([
        "exec",
        container,
        "sh",
        "-ec",
        'cd "$CHATENGINE_WORKSPACE"; rm -f -- "$1"',
        "fixture",
        file,
      ]);
  }
});
