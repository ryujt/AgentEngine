// 운영 로그. ID와 코드만 남긴다. 본문, 토큰, 모델 응답은 넣지 않는다.
export type LogFields = Record<string, string | number | boolean | null | undefined>;
export type Log = (level: "info" | "warn" | "error", event: string, fields?: LogFields) => void;

export const stderrLog: Log = (level, event, fields = {}) => {
  process.stderr.write(`${JSON.stringify({ time: new Date().toISOString(), level, event, ...fields })}\n`);
};

/** 오류 문구에는 자료가 섞일 수 있어 코드와 소스 위치만 뽑는다. */
export function errorFields(error: unknown): LogFields {
  if (!(error instanceof Error)) return { errorName: typeof error };
  const { code, errcode } = error as { code?: unknown; errcode?: unknown };
  const frame = error.stack?.split("\n").find((line) => /^\s+at /.test(line) && !line.includes("node:"));
  return {
    errorName: error.name,
    errorCode: typeof code === "string" ? code : undefined,
    sqliteCode: typeof errcode === "number" ? errcode : undefined,
    at: frame?.trim().replace(/^at /, ""),
  };
}
