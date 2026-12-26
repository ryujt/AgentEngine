// MCP Streamable HTTP의 최소 구현. 세션 없이 요청마다 JSON 하나로 답한다.
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { ToolName } from "../contracts.ts";
import type { ScopeRegistry } from "./scopes.ts";
import { MCP_SERVER_NAME, TOOL_DEFINITIONS, TOOL_NAMES, callTool } from "./tools.ts";

const BODY_LIMIT = 64 * 1024;
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26"];

export interface McpServer {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** 실제로 열린 포트. 시작 전에는 0이다. */
  readonly port: number;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

export function createMcpServer(config: { port: number; token: string; scopes: ScopeRegistry }): McpServer {
  if (config.token.length === 0) throw new Error("MCP 토큰이 비어 있습니다.");
  const expected = digest(`Bearer ${config.token}`);
  let server: Server | null = null;
  let port = 0;

  function reply(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(status, {
      "cache-control": "no-store",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  }
  const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

  async function readBody(req: IncomingMessage): Promise<string | null> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > BODY_LIMIT) return null;
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // 다른 이름으로 들어온 요청과 브라우저가 보낸 요청을 막는다(DNS 리바인딩).
    const host = req.headers.host;
    if ((host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) || req.headers.origin !== undefined) {
      return reply(res, 403);
    }
    // 길이가 달라도 비교 시간이 같도록 해시끼리 비교한다.
    if (!timingSafeEqual(digest(req.headers.authorization ?? ""), expected)) {
      return reply(res, 401, undefined, { "www-authenticate": "Bearer" });
    }
    if (req.url !== "/mcp") return reply(res, 404);
    // 서버가 먼저 보내는 알림과 세션이 없으므로 GET과 DELETE를 받지 않는다.
    if (req.method !== "POST") return reply(res, 405, undefined, { allow: "POST" });
    if (!(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return reply(res, 415);

    const text = await readBody(req);
    if (text === null) return reply(res, 413, undefined, { connection: "close" });
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return reply(res, 400, rpcError(null, -32700, "JSON을 읽을 수 없습니다."));
    }
    if (typeof message !== "object" || message === null || Array.isArray(message)
      || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      return reply(res, 400, rpcError(null, -32600, "JSON-RPC 요청 하나만 받습니다."));
    }
    if (!("id" in message)) return reply(res, 202); // 알림은 접수만 한다.
    const { id } = message;
    if (typeof id !== "string" && typeof id !== "number") {
      return reply(res, 400, rpcError(null, -32600, "id가 올바르지 않습니다."));
    }
    const params = (typeof message.params === "object" && message.params !== null ? message.params : {}) as Record<string, unknown>;
    const result = (value: unknown) => reply(res, 200, { jsonrpc: "2.0", id, result: value });

    switch (message.method) {
      case "initialize": {
        const wanted = params.protocolVersion;
        return result({
          protocolVersion: typeof wanted === "string" && PROTOCOLS.includes(wanted) ? wanted : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: MCP_SERVER_NAME, version: "1.0.0" },
        });
      }
      case "ping":
        return result({});
      case "tools/list":
        return result({ tools: TOOL_DEFINITIONS });
      case "tools/call": {
        if (!TOOL_NAMES.includes(params.name as ToolName)) return reply(res, 200, rpcError(id, -32602, "없는 도구입니다."));
        return result(callTool(config.scopes, params.name as ToolName, params.arguments));
      }
      default:
        return reply(res, 200, rpcError(id, -32601, "지원하지 않는 메서드입니다."));
    }
  }

  return {
    get port() { return port; },
    async start() {
      if (server) return;
      const created = createServer((req, res) => {
        handle(req, res).catch(() => {
          if (res.headersSent) res.destroy();
          else reply(res, 500);
        });
      });
      created.requestTimeout = 10_000;
      await new Promise<void>((resolve, reject) => {
        created.once("error", reject);
        created.listen(config.port, "127.0.0.1", () => {
          created.off("error", reject);
          resolve();
        });
      });
      server = created;
      port = (created.address() as AddressInfo).port;
    },
    async stop() {
      const current = server;
      if (!current) return;
      server = null;
      await new Promise<void>((resolve) => {
        current.close(() => resolve());
        current.closeAllConnections();
      });
      port = 0;
    },
  };
}
