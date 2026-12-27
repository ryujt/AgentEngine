// HTTP 진입점. 인증, 출처, 권한, 명령 키를 확인한 뒤 서비스에 넘긴다.
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { ApiError, type Clock, type CommandResponse, type ErrorResponse, type SessionResponse } from "../contracts.ts";
import { isBusy } from "../db.ts";
import { kstDate } from "../ledger/dates.ts";
import type { ReviewService } from "../review/service.ts";
import type { RunService } from "../runs/service.ts";
import { fingerprint, type CommandContext, type Commands } from "./commands.ts";
import { errorFields, type Log } from "./log.ts";
import type { Queries } from "./queries.ts";
import { SESSION_COOKIE, type Session, type Sessions } from "./sessions.ts";
import { serveStatic } from "./static.ts";
import { safeEqual } from "./users.ts";

export const API_PREFIX = "/api/ar/v1";
const MAX_BODY_BYTES = 64 * 1024;

export interface RouterOptions {
  sessions: Sessions; runs: RunService; reviews: ReviewService; queries: Queries; commands: Commands;
  clock: Clock; log: Log; webDist?: string;
  /** 서버가 포트를 연 뒤 정해지므로 요청마다 읽는다. */
  allowedOrigins(): string[];
}

type Read = (session: Session, params: string[]) => unknown;
type Write = (context: CommandContext, params: string[], body: Record<string, unknown>) => CommandResponse | Promise<CommandResponse>;
type Route = { pattern: RegExp; name: string } & ({ method: "GET"; read: Read } | { method: "POST"; write: Write });

export function createRouter(options: RouterOptions): RequestListener {
  const { sessions, runs, reviews, queries, commands, clock, log } = options;

  const routes: Route[] = [
    { method: "GET", pattern: /^\/session$/, name: "/session", read: (session) => sessionResponse(session) },
    { method: "GET", pattern: /^\/runs\/latest$/, name: "/runs/latest", read: () => queries.latest() },
    { method: "GET", pattern: /^\/runs\/([^/]+)$/, name: "/runs/:runId", read: (_, [runId]) => queries.run(runId) },
    { method: "GET", pattern: /^\/runs\/([^/]+)\/cases\/([^/]+)$/, name: "/runs/:runId/cases/:caseId", read: (session, [runId, caseId]) => queries.caseOf(runId, caseId, sessions.principal(session)) },
    { method: "GET", pattern: /^\/commands\/([^/]+)$/, name: "/commands/:key", read: (session, [key]) => commands.find(session.userId, key) },
    { method: "POST", pattern: /^\/runs$/, name: "/runs", write: (context, _, body) => runs.start(context, body) },
    { method: "POST", pattern: /^\/runs\/([^/]+)\/cancel$/, name: "/runs/:runId/cancel", write: (context, [runId], body) => runs.cancel(context, runId, body) },
    { method: "POST", pattern: /^\/runs\/([^/]+)\/retry$/, name: "/runs/:runId/retry", write: (context, [runId], body) => runs.retry(context, runId, body) },
    { method: "POST", pattern: /^\/runs\/([^/]+)\/cases\/([^/]+)\/decisions$/, name: "/runs/:runId/cases/:caseId/decisions", write: (context, [runId, caseId], body) => reviews.decide(context, runId, caseId, body) },
    { method: "POST", pattern: /^\/followups\/([^/]+)\/checks$/, name: "/followups/:id/checks", write: (context, [id], body) => reviews.recheck(context, id, body) },
  ];

  async function sessionResponse(session: Session): Promise<SessionResponse> {
    const ai = await runs.readiness();
    const user = sessions.principal(session);
    const now = clock.now();
    return {
      user: { id: user.userId, name: user.name, role: user.role },
      csrfToken: session.csrfToken, now: now.toISOString(), today: kstDate(now), ai,
    };
  }

  async function handleApi(path: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    let routeName = "unknown";
    try {
      const session = sessions.require(request);
      const matches = routes.filter((route) => route.pattern.test(path));
      const route = matches.find((item) => item.method === request.method);
      if (!route) {
        sessions.principal(session);
        throw matches.length > 0
          ? new ApiError(405, "METHOD_NOT_ALLOWED", "지원하지 않는 요청 방식입니다.")
          : new ApiError(404, "NOT_FOUND", "찾을 수 없는 경로입니다.");
      }
      routeName = route.name;
      if (route.method === "GET") {
        sessions.principal(session);
        sendJson(response, 200, await route.read(session, params(route, path)));
        return;
      }
      requireOrigin(request);
      if (!safeEqual(header(request, "x-csrf-token"), session.csrfToken)) {
        throw new ApiError(403, "BAD_CSRF", "화면을 새로 고친 뒤 다시 시도해 주세요.");
      }
      sessions.manager(session);
      const key = header(request, "idempotency-key");
      if (!/^[\x21-\x7e]{1,200}$/.test(key)) throw new ApiError(400, "KEY_REQUIRED", "Idempotency-Key 헤더가 필요합니다.");
      const body = await readBody(request);
      const context: CommandContext = {
        actorId: session.userId, key, fingerprint: fingerprint("POST", path, body),
        authorize: () => sessions.manager(session),
      };
      const result = await route.write(context, params(route, path), body);
      sendJson(response, result.status, result.response);
    } catch (error) {
      sendError(response, routeName, error);
    }
  }

  function requireOrigin(request: IncomingMessage): void {
    if (!options.allowedOrigins().includes(header(request, "origin"))) {
      throw new ApiError(403, "BAD_ORIGIN", "허용하지 않은 화면에서 보낸 요청입니다.");
    }
  }

  function sendError(response: ServerResponse, route: string, error: unknown): void {
    let known: ApiError;
    if (error instanceof ApiError) known = error;
    else if (isBusy(error)) known = new ApiError(503, "BUSY", "다른 작업을 처리하고 있습니다. 같은 요청을 다시 보내 주세요.", true);
    else {
      log("error", "request.failed", { route, ...errorFields(error) });
      known = new ApiError(500, "INTERNAL", "요청을 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.", true);
    }
    // 본문을 다 읽지 않은 연결은 다시 쓰지 않는다.
    if (known.status === 413) response.setHeader("Connection", "close");
    const body: ErrorResponse = { error: { code: known.code, message: known.message, retryable: known.retryable } };
    sendJson(response, known.status, body);
  }

  function login(url: URL, response: ServerResponse): void {
    const id = sessions.login(url.searchParams.get("token") ?? "");
    if (!id) {
      sendText(response, 401, "로그인 주소가 올바르지 않습니다. 서버가 출력한 주소를 다시 여세요.\n");
      return;
    }
    response.writeHead(303, {
      Location: "/investigations", "Cache-Control": "no-store",
      "Set-Cookie": `${SESSION_COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/`,
    });
    response.end();
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Referrer-Policy", "no-referrer");
    // 외부 이름으로 들어온 요청을 막는다(DNS rebinding).
    if (!/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(request.headers.host ?? "")) {
      sendJson(response, 403, { error: { code: "BAD_HOST", message: "허용하지 않은 주소입니다.", retryable: false } } satisfies ErrorResponse);
      return;
    }
    let url: URL;
    try {
      url = new URL(`http://localhost${request.url ?? "/"}`);
    } catch {
      sendText(response, 400, "잘못된 주소입니다.\n");
      return;
    }
    const path = url.pathname;
    if (path === API_PREFIX || path.startsWith(`${API_PREFIX}/`)) {
      await handleApi(path.slice(API_PREFIX.length), request, response);
    } else if (request.method !== "GET" && request.method !== "HEAD") {
      sendText(response, 405, "지원하지 않는 요청 방식입니다.\n");
    } else if (path === "/login" && request.method === "GET") {
      login(url, response);
    } else if (path === "/") {
      response.writeHead(302, { Location: "/investigations" });
      response.end();
    } else {
      serveStatic(options.webDist, path, request, response);
    }
  }

  return (request, response) => {
    handle(request, response).catch((error) => {
      log("error", "request.crashed", errorFields(error));
      if (response.headersSent) response.destroy();
      else sendText(response, 500, "요청을 처리하지 못했습니다.\n");
    });
  };
}

function params(route: Route, path: string): string[] {
  try {
    return (route.pattern.exec(path) ?? []).slice(1).map(decodeURIComponent);
  } catch {
    throw new ApiError(400, "BAD_PATH", "잘못된 주소입니다.");
  }
}

function header(request: IncomingMessage, name: string): string {
  const value = request.headers[name];
  return typeof value === "string" ? value : "";
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new ApiError(413, "BODY_TOO_LARGE", "요청 내용이 너무 깁니다.");
    chunks.push(chunk);
  }
  // 중단처럼 본문이 없는 요청은 빈 객체로 본다.
  if (size === 0) return {};
  if (!/^application\/json\s*(;|$)/i.test(header(request, "content-type"))) {
    throw new ApiError(415, "JSON_REQUIRED", "JSON 요청만 받을 수 있습니다.");
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ApiError(400, "INVALID_JSON", "JSON 형식이 올바르지 않습니다.");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new ApiError(400, "INVALID_JSON", "JSON 객체를 보내야 합니다.");
  return body as Record<string, unknown>;
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  if (response.destroyed || response.headersSent) return;
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

function sendText(response: ServerResponse, status: number, text: string): void {
  if (response.destroyed || response.headersSent) return;
  response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  response.end(text);
}
