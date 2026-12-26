// 업무 API 호출. 모든 실패는 ApiFailure 로 바꾼다.
import type { ErrorResponse } from "../../../server/src/contracts.ts";

export const API_BASE = "/api/ar/v1";
const TIMEOUT_MS = 15_000;

export class ApiFailure extends Error {
  /** 0 이면 응답을 받지 못했다. */
  status: number;
  code: string;
  retryable: boolean;
  constructor(status: number, code: string, message: string, retryable = false) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

let authHandler: (status: 401 | 403) => void = () => {};
let csrfToken = "";
let sessionRefresher: () => Promise<boolean> = async () => false;

export function setAuthHandler(handler: (status: 401 | 403) => void): void {
  authHandler = handler;
}
/** 세션을 다시 읽는다. 같은 사용자면 true 를 돌려준다. */
export function setSessionRefresher(refresher: () => Promise<boolean>): void {
  sessionRefresher = refresher;
}
export function setCsrfToken(token: string): void {
  csrfToken = token;
}

const BAD_ORIGIN = "접속 주소가 서버 설정과 달라 저장할 수 없습니다. 서버가 출력한 로그인 링크의 주소로 다시 접속하세요.";

export function failureFrom(status: number, body: unknown): ApiFailure {
  const error = (body as ErrorResponse | null)?.error;
  if (error && typeof error.code === "string") {
    return new ApiFailure(status, error.code, error.code === "BAD_ORIGIN" ? BAD_ORIGIN : error.message, error.retryable === true);
  }
  return new ApiFailure(status, "UNREADABLE", "서버 응답을 확인하지 못했습니다.");
}

/** 화면의 자료를 지우는 것은 로그인 만료, 읽기 거절, 권한 없음일 때만이다. */
export function reportAuth(failure: { status: number; code: string }, method: "GET" | "POST"): void {
  const { status, code } = failure;
  if (status === 401) authHandler(401);
  else if (status === 403 && (method === "GET" || code === "FORBIDDEN")) authHandler(403);
}

export interface RequestOptions {
  method?: "GET" | "POST";
  body?: string;
  key?: string;
  signal?: AbortSignal;
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  try {
    return await once<T>(path, options);
  } catch (error) {
    // 다른 탭에서 다시 로그인하면 CSRF 값이 바뀐다. 같은 사용자면 같은 키와 본문으로 한 번만 다시 보낸다.
    const expired = options.method === "POST" && error instanceof ApiFailure && error.code === "BAD_CSRF";
    if (expired && await sessionRefresher()) return once<T>(path, options);
    throw error;
  }
}

async function once<T>(path: string, options: RequestOptions): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.method === "POST") {
    headers["content-type"] = "application/json";
    headers["X-CSRF-Token"] = csrfToken;
    if (options.key) headers["Idempotency-Key"] = options.key;
  }
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  let response: Response;
  let data: unknown;
  try {
    response = await fetch(API_BASE + path, {
      method: options.method ?? "GET",
      headers,
      body: options.body ?? null,
      credentials: "same-origin",
      cache: "no-store",
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
    data = await response.json().catch(() => null);
  } catch {
    throw new ApiFailure(0, "NETWORK", "서버에 연결하지 못했습니다.", true);
  }
  if (options.signal?.aborted) throw new ApiFailure(0, "ABORTED", "요청을 취소했습니다.");
  if (!response.ok) {
    const failure = failureFrom(response.status, data);
    reportAuth(failure, options.method ?? "GET");
    throw failure;
  }
  if (data === null) throw new ApiFailure(0, "UNREADABLE", "서버 응답을 확인하지 못했습니다.", true);
  return data as T;
}
