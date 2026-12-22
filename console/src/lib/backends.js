import { normalizeBaseUrl } from "./api.js";

export const BACKENDS = {
  qwen: {
    label: "Qwen Code",
    url: normalizeBaseUrl(
      import.meta.env?.VITE_QWEN_API_URL || "http://localhost:3002",
    ),
  },
  codex: {
    label: "Codex",
    url: normalizeBaseUrl(
      import.meta.env?.VITE_CODEX_API_URL || "http://localhost:3003",
    ),
  },
};
export const DEFAULT_BACKEND = "qwen";

// Older consoles stored "node" (3001, removed) or "rust" (3002, now Qwen Code).
export function migrateBackend(saved) {
  if (saved === "custom" || Object.hasOwn(BACKENDS, saved)) return saved;
  return DEFAULT_BACKEND;
}

export function backendLabel(backend) {
  return BACKENDS[backend]?.label ?? "Custom API";
}
