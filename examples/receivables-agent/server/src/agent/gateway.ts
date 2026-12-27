// POST /api/chat 한 번을 보내고 SSE를 끝까지 읽어 최종 텍스트 하나 또는 실패 사유 하나로 바꾼다.
import type { FailureCode } from "../contracts.ts";
import { SseParser } from "./sse.ts";
import { MCP_SERVER_NAME, TOOL_NAMES } from "./tools.ts";

/** 엔진 제한 90초보다 조금 길다. 엔진이 먼저 끊으면 TIMEOUT 프레임을 받을 수 있다. */
export const TOTAL_TIMEOUT_MS = 95_000;
export const SKILL_NAME = "receivable-investigation";

const ALLOWED_TOOL_USES = new Set(TOOL_NAMES.map((name) => `${MCP_SERVER_NAME}/${name}`));

export type ChatResult = { ok: true; text: string } | { ok: false; code: FailureCode };

export interface ChatInput {
  engineUrl: string;
  engineToken: string;
  prompt: string;
  signal: AbortSignal;
  timeoutMs?: number;
  onRequestId(requestId: string): void;
  /** 스트림 밖에서 생긴 실패(조회 한도 초과 등)를 넣을 함수를 받는다. */
  onStart?(fail: (code: FailureCode) => void): void;
}

class ChatFailure extends Error {
  code: FailureCode;
  constructor(code: FailureCode) {
    super(code);
    this.code = code;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function runChat(input: ChatInput): Promise<ChatResult> {
  const controller = new AbortController();
  let reason: FailureCode | null = null;
  // 가장 먼저 생긴 사유만 남긴다. 연결을 닫으면 엔진이 turn을 중단한다.
  const stop = (code: FailureCode) => {
    reason ??= code;
    controller.abort();
  };
  const cancel = () => stop("CANCELLED");
  if (input.signal.aborted) return { ok: false, code: "CANCELLED" };
  input.signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => stop("TIMEOUT"), input.timeoutMs ?? TOTAL_TIMEOUT_MS);
  input.onStart?.(stop);

  let received = false;
  try {
    const response = await fetch(new URL("/api/chat", input.engineUrl), {
      method: "POST",
      redirect: "error",
      signal: controller.signal,
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
        authorization: `Bearer ${input.engineToken}`,
      },
      // 엔진은 이 밖의 필드를 400으로 거절한다. sessionId가 없으면 새 스레드다.
      body: JSON.stringify({
        prompt: input.prompt,
        skills: [SKILL_NAME],
        options: { approvalPolicy: "never", sandbox: "read-only" },
      }),
    });
    received = true;
    if (response.status === 429 || response.status === 409) throw new ChatFailure("ENGINE_BUSY");
    if (!response.ok) throw new ChatFailure("ENGINE_ERROR");
    if (!(response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/event-stream") || !response.body) {
      throw new ChatFailure("STREAM_BROKEN");
    }
    const text = await consume(response.body, input.onRequestId);
    // 완료 프레임과 중단이 겹치면 중단이 이긴다.
    return reason ? { ok: false, code: reason } : { ok: true, text };
  } catch (error) {
    if (reason) return { ok: false, code: reason };
    if (error instanceof ChatFailure) return { ok: false, code: error.code };
    return { ok: false, code: received ? "STREAM_BROKEN" : "ENGINE_UNREACHABLE" };
  } finally {
    clearTimeout(timer);
    input.signal.removeEventListener("abort", cancel);
    controller.abort();
  }
}

async function consume(body: ReadableStream<Uint8Array>, onRequestId: (id: string) => void): Promise<string> {
  const parser = new SseParser();
  const state = { requestId: "", seq: 0 };
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    for (const event of parser.push(chunk)) {
      const text = readFrame(event.data, state, onRequestId);
      if (text !== null) return text;
    }
  }
  throw new ChatFailure("STREAM_BROKEN"); // done 없이 끝났다.
}

/** done이면 최종 텍스트, 계속 읽어야 하면 null. 받아들일 수 없으면 예외다. */
function readFrame(
  raw: string, state: { requestId: string; seq: number }, onRequestId: (id: string) => void,
): string | null {
  let frame: unknown;
  try {
    frame = JSON.parse(raw);
  } catch {
    throw new ChatFailure("STREAM_BROKEN");
  }
  if (!isObject(frame) || !isObject(frame.data) || typeof frame.requestId !== "string" || frame.requestId === "") {
    throw new ChatFailure("STREAM_BROKEN");
  }
  const first = state.seq === 0;
  if (frame.seq !== state.seq + 1 || (!first && frame.requestId !== state.requestId) || (frame.type === "start") !== first) {
    throw new ChatFailure("STREAM_BROKEN");
  }
  state.seq += 1;
  const { data } = frame;
  switch (frame.type) {
    case "start":
      state.requestId = frame.requestId;
      try {
        onRequestId(frame.requestId);
      } catch {
        throw new ChatFailure("ENGINE_ERROR");
      }
      return null;
    case "qwen":
      inspect(data);
      return null;
    case "interaction":
      throw new ChatFailure("INTERACTION_REQUESTED");
    case "error":
      // 뒤따르는 done은 읽지 않는다.
      throw new ChatFailure(data.code === "TIMEOUT" ? "TIMEOUT" : "ENGINE_ERROR");
    case "done":
      if (data.status !== "completed") throw new ChatFailure("ENGINE_ERROR");
      if (typeof data.result !== "string") throw new ChatFailure("STREAM_BROKEN");
      return data.result;
    default:
      throw new ChatFailure("STREAM_BROKEN");
  }
}

/**
 * 조회 도구 다섯 개 밖의 도구를 쓰면 멈춘다.
 * 엔진은 `$receivable-investigation`을 보면 스킬 본문을 모델 입력에 직접 넣는다(AR-IMPL-AGENT A1).
 * 모델이 셸로 SKILL.md를 읽을 이유가 없으므로 셸에는 예외를 두지 않는다.
 */
function inspect(data: Record<string, unknown>): void {
  if (data.type === "system" && data.subtype === "server_request") throw new ChatFailure("INTERACTION_REQUESTED");
  if (data.type !== "assistant" || !isObject(data.message) || !Array.isArray(data.message.content)) return;
  for (const block of data.message.content as unknown[]) {
    if (isObject(block) && block.type === "tool_use"
      && (typeof block.name !== "string" || !ALLOWED_TOOL_USES.has(block.name))) {
      throw new ChatFailure("FORBIDDEN_TOOL");
    }
  }
}
