import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveProvider } from "../../../scripts/lib/engine.ts";

test("공급자는 엔진과 같은 규칙으로 정하고 환경 변수가 파일보다 우선한다", async () => {
  const dir = await mkdtemp(join(tmpdir(), "receivables-env-"));
  try {
    const file = join(dir, ".env");
    await writeFile(file, '# 주석\nLLM_PROVIDER=openai\nOPENAI_API_KEY="file-key"\nOPENAI_MODEL=file-model\nOPENAI_BASE_URL=\n');
    assert.deepEqual(await resolveProvider({}, file), { provider: "openai", apiKey: "file-key", apiUrl: "https://api.openai.com/v1", model: "file-model" });
    assert.deepEqual(await resolveProvider({ OPENAI_API_KEY: "env-key", OPENAI_BASE_URL: "http://x/v1" }, file), { provider: "openai", apiKey: "env-key", apiUrl: "http://x/v1", model: "file-model" });
    assert.deepEqual(await resolveProvider({ LLM_PROVIDER: "Ollama", OLLAMA_ENDPOINT: "http://y", OLLAMA_MODEL: "m" }, file), { provider: "ollama", apiKey: "", apiUrl: "http://y", model: "m" });
    await assert.rejects(resolveProvider({ LLM_PROVIDER: "ollama" }), /OLLAMA_ENDPOINT/);
    assert.equal((await resolveProvider({})).apiKey, "");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
