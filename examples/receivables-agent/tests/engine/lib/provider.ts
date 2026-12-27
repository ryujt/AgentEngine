// 정해진 순서로 답하는 가짜 Responses API. 모델의 판단력을 대신하지 않는다.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type Step =
  | { tool: string; args?: Record<string, unknown>; namespace?: string | null }
  | { text: string }
  | { status: number }
  | { hang: true };

export interface FakeProvider {
  url: string;
  /** 요청을 보고 이번 조사에서 모델이 할 일을 정한다. */
  plan: (scopeId: string, prompt: string) => Step[];
  requests: any[];
  close(): Promise<void>;
}

export async function startProvider(): Promise<FakeProvider> {
  const provider: FakeProvider = {
    url: "", requests: [], plan: () => [],
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.method !== "POST" || !req.url!.endsWith("/responses")) { res.writeHead(404).end(); return; }
    const body = JSON.parse(raw);
    provider.requests.push(body);
    // 이미 끝난 도구 호출 수가 다음 단계의 번호다.
    const index = body.input.filter((item: any) => item.type === "function_call_output").length;
    const prompt = body.input.filter((item: any) => item.role === "user").map((item: any) => JSON.stringify(item.content))
      .find((text: string) => /scopeId=[\w-]{10,}/.test(text)) ?? "";
    const step = provider.plan(/scopeId=([\w-]+)/.exec(prompt)?.[1] ?? "", prompt)[index];
    if (!step || "status" in step) {
      res.writeHead(step && "status" in step ? step.status : 400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "fake provider", type: "invalid_request_error" } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (event: Record<string, unknown>) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    const id = `resp-${provider.requests.length}`;
    send({ type: "response.created", response: { id } });
    if ("hang" in step) return;
    const item = "tool" in step
      ? {
        type: "function_call", call_id: `call-${id}`, name: step.tool, arguments: JSON.stringify(step.args ?? {}),
        ...(step.namespace === null ? {} : { namespace: step.namespace ?? "mcp__receivables" }),
      }
      : { type: "message", role: "assistant", id: `msg-${id}`, content: [{ type: "output_text", text: step.text }] };
    send({ type: "response.output_item.done", item });
    send({
      type: "response.completed",
      response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: null, output_tokens_details: null } },
    });
    res.end();
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  provider.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  return provider;
}
