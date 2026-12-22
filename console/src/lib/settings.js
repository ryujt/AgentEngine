export const DEFAULT_SETTINGS = {
  provider: "openai",
  apiUrl: "",
  model: "qwen3-coder-plus",
  approvalMode: "default",
  maxTurns: 30,
  timeoutMs: 300000,
};

export function editableSettings(settings) {
  return Object.fromEntries(
    Object.entries(DEFAULT_SETTINGS).map(([key, fallback]) => [
      key,
      settings?.[key] ?? fallback,
    ]),
  );
}

export function settingsPayload(form, { key = "", clearKey = false } = {}) {
  const body = {
    provider: form.provider,
    apiUrl: form.apiUrl.trim(),
    model: form.model.trim(),
    approvalMode: form.approvalMode,
    maxTurns: Number(form.maxTurns),
    timeoutMs: Number(form.timeoutMs),
  };
  if (clearKey) body.apiKey = "";
  else if (key.trim()) body.apiKey = key.trim();
  return body;
}
