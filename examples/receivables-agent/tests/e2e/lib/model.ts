// 모델만 대신하는 Responses API. 엔진, MCP, 업무 서버는 모두 실물이다.
// tests/engine/lib/provider.ts와 응답 형식은 같고, 청구서별 대본·대기·연결 끊기를 더했다.
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { REQUIRED_TOOLS } from "../../../server/src/contracts.ts";
import type { ToolName } from "../../../server/src/contracts.ts";
import { PROPOSALS } from "../../unit/agent/fixtures.ts";

export type InvoiceId = "I-101" | "I-102" | "I-103" | "I-104";
export type Step =
  | { tool: string; args?: Record<string, unknown>; namespace?: string | null }
  | { text: string }
  | { status: number }
  | { cut: true };
export interface Turn { invoiceId: InvoiceId; stage: "evidence" | "followup"; asOf: string; scopeId: string; attempt: number }
export type Script = (turn: Turn) => Step[];

export const reads = (turn: Turn, except: ToolName[] = []): Step[] =>
  REQUIRED_TOOLS[turn.stage].filter((tool) => !except.includes(tool)).map((tool) => ({ tool, args: { scopeId: turn.scopeId } }));

/** 설계서의 기대 판단. evidence 단계의 I-103, I-104는 아직 원인을 모른다. */
export function answer(turn: Turn, change: Record<string, unknown> = {}): Step {
  const unknown = turn.stage === "evidence" && (turn.invoiceId === "I-103" || turn.invoiceId === "I-104")
    ? { cause: "unknown", evidenceIds: [turn.invoiceId], action: "none", promisedDate: null } : {};
  return { text: JSON.stringify({ ...PROPOSALS[turn.invoiceId], ...unknown, ...change }) };
}
export const honest: Script = (turn) => [...reads(turn), answer(turn)];

export interface Gate {
  arrived: Promise<void>;
  /** 붙잡힌 동안 엔진이 연결을 끊었는가 */
  closed: boolean;
  release(): void;
}

export class Model {
  url = "";
  requests: { turn: Turn; body: any }[] = [];
  #scripts = new Map<string, Script>();
  #gates = new Map<string, { gate: Gate; arrive: () => void; open: Promise<void> }>();
  #scopes = new Map<string, string[]>();
  #server: Server;

  constructor() {
    this.#server = createServer((req, res) => {
      let raw = "";
      req.setEncoding("utf8").on("data", (chunk: string) => { raw += chunk; });
      req.on("end", () => { void this.#respond(req.url ?? "", raw, res); });
    });
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) => { this.#server.listen(0, "127.0.0.1", resolve); });
    this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}/v1`;
    return this;
  }
  async stop(): Promise<void> {
    const closed = new Promise((resolve) => { this.#server.close(resolve); });
    this.#server.closeAllConnections();
    await closed;
  }

  /** 이 청구서를 조사할 때 모델이 할 일을 정한다. */
  on(invoiceId: InvoiceId, script: Script): void { this.#scripts.set(invoiceId, script); }

  /** release 전까지 이 청구서의 첫 응답을 붙잡는다. */
  hold(invoiceId: InvoiceId): Gate {
    let arrive = () => {};
    let release = () => {};
    const open = new Promise<void>((resolve) => { release = resolve; });
    const gate: Gate = { arrived: new Promise<void>((resolve) => { arrive = resolve; }), closed: false, release: () => { this.#gates.delete(invoiceId); release(); } };
    this.#gates.set(invoiceId, { gate, arrive, open });
    return gate;
  }

  /** 청구서별 시도 수. 새 시도마다 조회 범위가 새로 생긴다. */
  attempts(invoiceId: InvoiceId): number { return this.#scopes.get(invoiceId)?.length ?? 0; }

  async #respond(url: string, raw: string, res: ServerResponse): Promise<void> {
    if (!url.endsWith("/responses")) { res.writeHead(404).end(); return; }
    const body = JSON.parse(raw);
    const prompt: string = body.input.filter((item: any) => item.role === "user").map((item: any) => JSON.stringify(item.content))
      .find((text: string) => /scopeId=[\w-]{10,}/.test(text)) ?? "";
    const match = /(I-\d+)의 미수금 원인을 조사하세요\. 기준일 ([\d-]+), 단계 (\w+), scopeId=([\w-]+)/.exec(prompt);
    if (!match) { res.writeHead(400, { "content-type": "application/json" }).end('{"error":{"message":"unknown prompt"}}'); return; }
    const invoiceId = match[1] as InvoiceId;
    const scopeId = match[4]!;
    const scopes = this.#scopes.get(invoiceId) ?? [];
    if (!scopes.includes(scopeId)) scopes.push(scopeId);
    this.#scopes.set(invoiceId, scopes);
    const turn: Turn = { invoiceId, asOf: match[2]!, stage: match[3] as Turn["stage"], scopeId, attempt: scopes.indexOf(scopeId) + 1 };
    this.requests.push({ turn, body });
    const held = this.#gates.get(invoiceId);
    if (held) {
      res.once("close", () => { held.gate.closed = true; });
      held.arrive();
      await held.open;
    }
    if (res.destroyed) return;

    // 끝난 도구 호출 수가 다음 단계의 번호다.
    const index = body.input.filter((item: any) => item.type === "function_call_output").length;
    const step = (this.#scripts.get(invoiceId) ?? honest)(turn)[index] ?? { status: 400 };
    if ("status" in step) {
      res.writeHead(step.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "fake provider", type: "invalid_request_error" } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (event: Record<string, unknown>) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    const id = `resp-${this.requests.length}`;
    send({ type: "response.created", response: { id } });
    if ("cut" in step) { res.end(); return; }
    const item = "tool" in step
      ? {
        type: "function_call", call_id: `call-${id}`, name: step.tool, arguments: JSON.stringify(step.args ?? {}),
        ...(step.namespace === null ? {} : { namespace: step.namespace ?? "mcp__receivables" }),
      }
      : { type: "message", role: "assistant", id: `msg-${id}`, content: [{ type: "output_text", text: step.text }] };
    send({ type: "response.output_item.done", item });
    send({ type: "response.completed", response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: null, output_tokens_details: null } } });
    res.end();
  }
}
