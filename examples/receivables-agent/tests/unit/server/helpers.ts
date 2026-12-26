// 임시 DB, 실제 HTTP, 고정 시계, 가짜 조사기를 묶은 시험 환경.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { createApp, type App } from "../../../server/src/app.ts";
import {
  REQUIRED_TOOLS, type CaseResponse, type InvestigateInput, type InvestigateResult, type Investigator, type Proposal,
  type Readiness, type RunResponse, type SessionResponse, type Snapshot, type Stage, type ToolName, type ToolRead,
} from "../../../server/src/contracts.ts";
import { fileUsers, setRole } from "../../../server/src/http/users.ts";

export const T0 = "2026-12-24T01:00:00Z"; // 한국 시각 10:00

export function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "ar-server-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function idsFor(tool: ToolName, snapshot: Snapshot): string[] {
  const kind = { get_returns: "return", get_contract: "contract", search_emails: "email" } as Record<string, string>;
  if (tool === "get_invoices") return [snapshot.invoice.id, ...snapshot.adjustments.map((item) => item.id)];
  if (tool === "get_payments") return snapshot.payments.map((item) => item.id);
  return snapshot.evidence.filter((item) => item.kind === kind[tool]).map((item) => item.id);
}

/** 단계의 필수 조회를 모두 기록한다. */
export function readAll(input: InvestigateInput, failing?: ToolName): void {
  if (input.snapshot.stage === "balances") throw new Error("잔액 단계는 조사기를 부르지 않는다");
  REQUIRED_TOOLS[input.snapshot.stage].forEach((tool, index) => {
    const ids = tool === failing ? [] : idsFor(tool, input.snapshot);
    const status: ToolRead["status"] = tool === failing ? "error" : ids.length ? "ok" : "empty";
    input.onToolRead({ seq: index + 1, tool, status, ids });
  });
}

/** 설계서 예시와 같은 제안. */
export function propose(snapshot: Snapshot): Proposal {
  const id = snapshot.invoice.id;
  const base = { invoiceId: id, missing: "남은 확인이 있습니다.", promisedDate: null };
  const find = (kind: string) => snapshot.evidence.find((item) => item.kind === kind);
  const returned = find("return");
  const contract = find("contract");
  const email = find("email");
  if (returned && email) {
    return { ...base, cause: "conflict", evidenceIds: [id, returned.id, email.id], finding: "증빙이 서로 다릅니다.", action: "review" };
  }
  if (returned) return { ...base, cause: "return", evidenceIds: [id, returned.id], finding: "반품이 승인됐습니다.", action: "review" };
  if (contract) return { ...base, cause: "discount", evidenceIds: [id, contract.id], finding: "10% 할인 조항이 있습니다.", action: "review" };
  if (email?.kind === "email") {
    const date = email.facts.promisedDate ?? null;
    return { ...base, cause: "promise", evidenceIds: [id, email.id], finding: "입금 약속이 있습니다.", action: date ? "schedule" : "review", promisedDate: date };
  }
  return { ...base, cause: "unknown", evidenceIds: [id], finding: "설명할 자료가 없습니다.", action: snapshot.stage === "evidence" ? "none" : "draft" };
}

export type Script = (input: InvestigateInput) => InvestigateResult | Promise<InvestigateResult>;
export const succeed: Script = (input) => {
  readAll(input);
  return { ok: true, proposal: propose(input.snapshot) };
};

export class FakeInvestigator implements Investigator {
  state: Readiness = { ready: true, code: null };
  script: Script = succeed;
  calls: InvestigateInput[] = [];
  async readiness(): Promise<Readiness> { return this.state; }
  async investigate(input: InvestigateInput): Promise<InvestigateResult> {
    this.calls.push(input);
    input.onRequestId(`request-${input.attemptId}`);
    return this.script(input);
  }
  callsFor(invoiceId: string): InvestigateInput[] {
    return this.calls.filter((call) => call.snapshot.invoice.id === invoiceId);
  }
}

export interface Reply<T = any> { status: number; body: T }
export class Client {
  url: string;
  cookie: string;
  csrf: string;
  constructor(url: string, cookie: string, csrf: string) {
    this.url = url;
    this.cookie = cookie;
    this.csrf = csrf;
  }
  async get<T = any>(path: string): Promise<Reply<T>> {
    const response = await fetch(`${this.url}/api/ar/v1${path}`, { headers: { Cookie: this.cookie } });
    return { status: response.status, body: await response.json() as T };
  }
  async post<T = any>(path: string, body: unknown = {}, key: string = randomUUID(), headers: Record<string, string> = {}): Promise<Reply<T>> {
    const response = await fetch(`${this.url}/api/ar/v1${path}`, {
      method: "POST", body: JSON.stringify(body),
      headers: { Cookie: this.cookie, Origin: this.url, "X-CSRF-Token": this.csrf, "Idempotency-Key": key, "Content-Type": "application/json", ...headers },
    });
    return { status: response.status, body: await response.json() as T };
  }
}

export interface World {
  dir: string; dbPath: string; usersPath: string; app: App; url: string; fake: FakeInvestigator;
  a: Client; b: Client; v: Client;
  now(iso: string): void;
  role(userId: string, role: string): void;
  /** 서버를 멈추고 같은 DB로 다시 연다. */
  restart(before?: () => void): Promise<void>;
  /** 별도 연결. 운영자의 갱신과 오류 주입에 쓴다. */
  operator<T>(work: (db: DatabaseSync) => T): T;
  count(sql: string, ...params: string[]): number;
  run(stage: Stage, asOf?: string, client?: Client): Promise<RunResponse>;
  finished(runId: string): Promise<RunResponse>;
  open(run: RunResponse, invoiceId: string, client?: Client): Promise<CaseResponse>;
  decide(target: CaseResponse, body?: Record<string, unknown>, client?: Client, key?: string): Promise<Reply>;
}

export async function createWorld(t: TestContext, options: { at?: string; before?: (db: DatabaseSync) => void; logs?: string[]; attemptTimeoutMs?: number } = {}): Promise<World> {
  const dir = tempDir(t);
  const dbPath = join(dir, "receivables.db");
  const usersPath = join(dir, "users.json");
  const fake = new FakeInvestigator();
  let time = new Date(options.at ?? T0);

  const build = () => createApp({
    dbPath, users: fileUsers(usersPath), clock: { now: () => new Date(time) }, investigator: fake,
    log: (level, event, fields) => { options.logs?.push(JSON.stringify({ level, event, ...fields })); },
    worker: { abortGraceMs: 200, resumeWaitMs: 1000, attemptTimeoutMs: options.attemptTimeoutMs },
  });
  async function boot(app: App) {
    const { url, logins } = await app.start();
    const clients = await Promise.all(logins.map(async (login) => {
      const response = await fetch(login.url, { redirect: "manual" });
      const cookie = response.headers.get("set-cookie")!.split(";")[0];
      const session = await (await fetch(`${url}/api/ar/v1/session`, { headers: { Cookie: cookie } })).json() as SessionResponse;
      return new Client(url, cookie, session.csrfToken);
    }));
    return { app, url, a: clients[0], b: clients[1], v: clients[2] };
  }

  const first = build();
  const world = { dir, dbPath, usersPath, fake } as World;
  Object.assign(world, {
    now: (iso: string) => { time = new Date(iso); },
    role: (userId: string, role: string) => setRole(usersPath, userId, role),
    async restart(before?: () => void) {
      await world.app.stop();
      before?.();
      Object.assign(world, await boot(build()));
    },
    operator<T>(work: (db: DatabaseSync) => T): T {
      const db = new DatabaseSync(dbPath);
      try { return work(db); } finally { db.close(); }
    },
    count: (sql: string, ...params: string[]) => Number(Object.values(world.app.db.prepare(sql).get(...params)!)[0]),
    async run(stage: Stage, asOf = "2026-12-24", client = world.a) {
      const accepted = await client.post("/runs", { asOf, stage });
      if (accepted.status !== 202) throw new Error(`접수 실패 ${accepted.status} ${JSON.stringify(accepted.body)}`);
      return world.finished(accepted.body.runId);
    },
    finished: (runId: string) => until(async () => {
      const { body } = await world.a.get<RunResponse>(`/runs/${runId}`);
      return ["queued", "running"].includes(body.status) ? null : body;
    }),
    async open(run: RunResponse, invoiceId: string, client = world.a) {
      const row = run.cases.find((item) => item.invoiceId === invoiceId)!;
      return (await client.get<CaseResponse>(`/runs/${run.runId}/cases/${row.caseId}`)).body;
    },
    decide: (target: CaseResponse, body: Record<string, unknown> = {}, client = world.a, key: string = randomUUID()) =>
      client.post(`/runs/${target.runId}/cases/${target.caseId}/decisions`,
        { version: target.version, outcome: "approve", action: target.action, payload: target.defaults, ...body }, key),
  } satisfies Partial<World>);
  t.after(() => world.app.stop());
  options.before?.(first.db);
  Object.assign(world, await boot(first));
  return world;
}

export async function until<T>(probe: () => T | null | undefined | false | Promise<T | null | undefined | false>, timeoutMs = 4000): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (performance.now() > deadline) throw new Error("기다리던 상태가 되지 않았습니다");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export interface Gate { promise: Promise<void>; open(): void }
export function gate(): Gate {
  let open = () => {};
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open };
}

export const REJECT = { outcome: "reject", payload: { reason: "계약 확인 필요" } };
