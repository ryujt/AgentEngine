// 실제 제품 경로를 쓰는 시험의 공통 준비와 동작.
import { existsSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as base, expect } from "@playwright/test";
import type { BrowserContextOptions, Page } from "@playwright/test";
import type { CaseResponse, RunResponse, Stage } from "../../../server/src/contracts.ts";
import { ENGINE_BINARY } from "../../../scripts/lib/engine.ts";
import { App } from "./app.ts";
import type { UserId } from "./app.ts";
import { Model } from "./model.ts";
import type { InvoiceId } from "./model.ts";

export { expect };
export const DAY = "2026-12-24T10:00:00+09:00";
const API = "/api/ar/v1";

export interface LaunchOptions {
  /** 실행기에 더 넘길 환경 변수 */
  env?: Record<string, string>; now?: string; engine?: boolean; from?: App; provider?: Record<string, string>; seed?: string }
export interface Client {
  page: Page;
  /** 이 시험에서 일부러 만드는 실패 응답. 적지 않은 콘솔 오류는 모두 실패다. */
  allow(...signs: (number | string)[]): void;
  get<T = any>(path: string): Promise<{ status: number; body: T }>;
  /** 화면의 버튼을 거치지 않고 같은 세션으로 보낸다. */
  post(path: string, body: unknown, key?: string): Promise<{ status: number; body: any }>;
}
export interface Scheduled { dataDir: string; runId: string; caseId: string; followupId: string }
interface Fixtures {
  model: Model;
  /** 앱을 띄운다. from을 주면 같은 자료 폴더로 다시 띄운다. */
  launch(options?: LaunchOptions): Promise<App>;
  login(app: App, user: UserId, options?: BrowserContextOptions): Promise<Client>;
}

let launches = 0;
const temp = (name: string) => mkdtemp(join(tmpdir(), `receivables-e2e-${name}-`));
const remove = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

/** 배경 확인과 정리를 함께 맡는 실행 묶음. 시험과 worker 준비가 같이 쓴다. */
export function rig(model: Model, workerIndex: number) {
  const apps: App[] = [];
  const dirs: string[] = [];
  return {
    async launch(options: LaunchOptions = {}): Promise<App> {
      const home = await temp("home");
      dirs.push(home);
      let dataDir = options.from?.dataDir;
      if (!dataDir) {
        dataDir = await temp("data");
        dirs.push(dataDir);
        if (options.seed) await cp(options.seed, dataDir, { recursive: true });
      }
      launches += 1;
      const app = await App.start({
        home, dataDir, now: options.now ?? DAY, engine: options.engine ?? true,
        portBase: 20_000 + (workerIndex % 200) * 100 + (launches * 5) % 90,
        provider: { ...(options.provider ?? { LLM_PROVIDER: "openai", OPENAI_API_KEY: "fake-key", OPENAI_BASE_URL: model.url, OPENAI_MODEL: "fake-model" }), ...options.env },
      });
      apps.push(app);
      return app;
    },
    async close() {
      const problems: string[] = [];
      for (const app of apps) problems.push(...(await app.stop()).leftovers);
      for (const dir of dirs) await remove(dir);
      return problems;
    },
  };
}

export const test = base.extend<Fixtures, { scheduled: Scheduled }>({
  // I-104에 12월 30일 09시 일정을 승인해 둔 자료 폴더. worker마다 한 번 만들고 시험마다 복사해 쓴다.
  scheduled: [async ({ playwright }, use, info) => {
    test.skip(!existsSync(ENGINE_BINARY), `엔진 실행 파일이 없습니다: ${ENGINE_BINARY}`);
    const model = await new Model().start();
    const own = rig(model, info.workerIndex);
    const app = await own.launch();
    const http = await playwright.request.newContext({ baseURL: app.url });
    await http.get(app.logins.A);
    const { csrfToken } = await (await http.get(`${API}/session`)).json();
    const post = async (path: string, data: object) => (await http.post(API + path, {
      data, headers: { origin: app.url, "x-csrf-token": csrfToken, "idempotency-key": crypto.randomUUID() },
    })).json();
    const { runId } = await post("/runs", { asOf: "2026-12-24", stage: "followup" });
    await expect.poll(async () => (await (await http.get(`${API}/runs/${runId}`)).json()).status, { timeout: 40_000 }).toBe("completed");
    const run: RunResponse = await (await http.get(`${API}/runs/${runId}`)).json();
    const { caseId } = run.cases.find((item) => item.invoiceId === "I-104")!;
    const { followupId } = await post(`/runs/${runId}/cases/${caseId}/decisions`, { version: 1, outcome: "approve", action: "schedule", payload: { dueAt: "2026-12-30T00:00:00Z" } });
    expect(followupId).toBeTruthy();
    await http.dispose();
    await app.stop();
    await use({ dataDir: app.dataDir, runId, caseId, followupId });
    expect(await own.close()).toEqual([]);
    await model.stop();
  }, { scope: "worker" }],
  model: async ({}, use) => {
    const model = await new Model().start();
    await use(model);
    await model.stop();
  },
  launch: async ({ model }, use, info) => {
    const own = rig(model, info.workerIndex);
    await use(async (options = {}) => {
      info.skip((options.engine ?? true) && !existsSync(ENGINE_BINARY), `엔진 실행 파일이 없습니다: ${ENGINE_BINARY}`);
      return await own.launch(options);
    });
    expect(await own.close(), "종료 뒤 남은 것과 장부 변경").toEqual([]);
  },
  login: async ({ browser }, use) => {
    const problems: string[] = [];
    await use(async (app, user, options = {}) => {
      const context = await browser.newContext({ baseURL: app.url, ...options });
      const allowed = new Set<string>();
      context.on("request", (request) => {
        if (!request.url().startsWith(`${app.url}/`) && !/^(data|blob):/.test(request.url())) problems.push(`외부 요청 ${request.url()}`);
      });
      context.on("weberror", (error) => problems.push(`화면 예외 ${error.error().message}`));
      context.on("console", (message) => {
        if (!["error", "warning"].includes(message.type())) return;
        const sign = /status of (\d+)|(net::\w+)/.exec(message.text());
        if (!allowed.has(sign?.[1] ?? sign?.[2] ?? "")) problems.push(`콘솔 ${message.type()} ${message.text()}`);
      });
      const page = await context.newPage();
      await page.goto(app.logins[user]);
      await expect(page).toHaveURL(/\/investigations/);
      const read = async (response: { status(): number; json(): Promise<any> }) => ({ status: response.status(), body: await response.json() });
      return {
        page,
        allow: (...signs) => { for (const sign of signs) allowed.add(String(sign)); },
        get: async (path) => await read(await context.request.get(app.url + API + path)),
        post: async (path, data, key = crypto.randomUUID()) => {
          const session = await (await context.request.get(`${app.url + API}/session`)).json();
          return await read(await context.request.post(app.url + API + path, {
            data: data as object, headers: { origin: app.url, "x-csrf-token": session.csrfToken, "idempotency-key": key },
          }));
        },
      };
    });
    expect(problems, "예상하지 않은 콘솔 오류와 외부 요청").toEqual([]);
  },
});

// ── 화면 동작 ──
const STAGE_LABEL: Record<Stage, string> = { balances: "1. 잔액만", evidence: "2. 반품·계약 대조", followup: "3. 메일·후속 조치" };

export const badge = (page: Page) => page.locator(".heading .tag").first();
export const row = (page: Page, invoice: string) => page.locator("tbody tr").filter({ hasText: invoice });
export const dialog = (page: Page) => page.getByRole("dialog");
export const total = (page: Page) => page.getByRole("region", { name: "조사 시점의 미수금" }).locator(".total strong");
export const evidence = (page: Page, tool: string) => page.locator(`details[data-tool="${tool}"]`);
export const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });

export async function submitRun(page: Page, stage: Stage, asOf?: string): Promise<string> {
  const before = new URL(page.url()).searchParams.get("runId");
  if (asOf) await page.getByLabel("기준일").fill(asOf);
  await page.getByLabel("조사 단계").selectOption({ label: STAGE_LABEL[stage] });
  await button(page, "조사 시작").click();
  await expect.poll(() => { const id = new URL(page.url()).searchParams.get("runId"); return id !== null && id !== before; }).toBe(true);
  return new URL(page.url()).searchParams.get("runId")!;
}
export async function finished(page: Page, label = "조사 완료"): Promise<void> {
  await expect(badge(page)).toHaveText(label, { timeout: 40_000 });
}
/** 목록에서 조사를 시작하고 끝날 때까지 기다린다. */
export async function investigate(page: Page, stage: Stage = "followup", asOf?: string): Promise<string> {
  const id = await submitRun(page, stage, asOf);
  await finished(page);
  return id;
}
export async function openCase(page: Page, invoice: InvoiceId): Promise<{ runId: string; caseId: string; path: string }> {
  await page.getByRole("link", { name: new RegExp(`${invoice} 조사 내역`) }).click();
  await expect(page.locator(".case-title")).toContainText(invoice);
  const [, runId, caseId] = /investigations\/([^/]+)\/cases\/([^/?]+)/.exec(page.url())!;
  return { runId: runId!, caseId: caseId!, path: `/runs/${runId}/cases/${caseId}` };
}
export async function newRun(page: Page): Promise<void> {
  await page.goto("/investigations?new=1");
}
export const caseOf = async (client: Client, path: string) => (await client.get<CaseResponse>(path)).body;
export const runOf = async (client: Client, runId: string) => (await client.get<RunResponse>(`/runs/${runId}`)).body;
/** 승인·일정·확인·결정 감사 기록의 수 */
export const writes = (app: App) => ({
  decisions: app.count("decisions"), followups: app.count("followups"), checks: app.count("checks"),
  audits: app.count("audit_events", "event_type LIKE 'decision.%' OR event_type LIKE 'followup.%'"),
});
export const NONE = { decisions: 0, followups: 0, checks: 0, audits: 0 };
