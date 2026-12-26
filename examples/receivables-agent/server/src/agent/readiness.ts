// AI 조사를 받을 수 있는지 검사한다. 모델이 실제로 답하는지는 여기서 알 수 없다.
import type { Readiness } from "../contracts.ts";
import { SKILL_NAME } from "./gateway.ts";
import { MCP_SERVER_NAME, TOOL_NAMES } from "./tools.ts";

const TIMEOUT_MS = 4000;
const READY_CACHE_MS = 10_000;
const FAILED_CACHE_MS = 2000;

type Json = Record<string, any>;

export function createReadiness(config: { engineUrl: string; engineToken: string }): () => Promise<Readiness> {
  let cached: { value: Readiness; until: number } | null = null;
  let pending: Promise<Readiness> | null = null;
  return () => {
    if (cached && performance.now() < cached.until) return Promise.resolve({ ...cached.value });
    pending ??= check(config).then((value) => {
      cached = { value, until: performance.now() + (value.ready ? READY_CACHE_MS : FAILED_CACHE_MS) };
      pending = null;
      return value;
    });
    return pending.then((value) => ({ ...value }));
  };
}

async function check(config: { engineUrl: string; engineToken: string }): Promise<Readiness> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const get = async (path: string, authorized = true): Promise<Json> => {
    const response = await fetch(new URL(path, config.engineUrl), {
      signal, redirect: "error",
      headers: authorized ? { authorization: `Bearer ${config.engineToken}` } : {},
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json() as Json;
  };
  const no = (code: string): Readiness => ({ ready: false, code });

  let health: Json;
  try {
    // 상대가 Codex 서버인지 확인하기 전에는 토큰을 보내지 않는다.
    health = await get("/api/health", false);
  } catch {
    return no("ENGINE_UNREACHABLE");
  }
  if (health?.implementation !== "codex" || health.engineReady !== true) return no("ENGINE_NOT_READY");

  try {
    const [settings, skills, mcp, tools] = await Promise.all([
      get("/api/settings"), get("/api/skills"), get("/api/mcp"), get("/api/tools"),
    ]);
    // 키가 없으면 채팅이 API_KEY_REQUIRED로 거절되므로 미리 막는다.
    if (settings.provider === "openai" && settings.apiKeySet !== true) return no("ENGINE_NOT_READY");

    const found = (skills.skills as Json[]).flatMap((group) => group.skills as Json[])
      .filter((skill) => skill.name === SKILL_NAME);
    if (found.length !== 1 || found[0]!.enabled !== true
      || !String(found[0]!.path).endsWith(`/${SKILL_NAME}/SKILL.md`)) return no("SKILL_MISSING");

    const servers = mcp.servers as Json[];
    if (servers.some((server) => server.name !== MCP_SERVER_NAME)) return no("UNEXPECTED_SERVER");
    const expected = TOOL_NAMES.map((name) => `${MCP_SERVER_NAME}/${name}`).sort();
    const actual = [...(tools.mcp as string[])].sort();
    if (servers.length !== 1 || servers[0]!.errorCode !== null || servers[0]!.toolCount !== TOOL_NAMES.length
      || JSON.stringify(actual) !== JSON.stringify(expected)) return no("TOOLS_MISMATCH");
    return { ready: true, code: null };
  } catch {
    return no(signal.aborted ? "ENGINE_UNREACHABLE" : "ENGINE_NOT_READY");
  }
}
