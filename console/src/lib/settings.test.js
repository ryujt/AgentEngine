import test from "node:test";
import assert from "node:assert/strict";
import { editableSettings, settingsPayload } from "./settings.js";

test("masked read response cannot leak readonly fields or clear a saved key on save", () => {
  const form = editableSettings({
    provider: "ollama",
    apiKey: "",
    apiKeySet: true,
    apiUrl: "https://example.com/v1",
    model: "model-1",
    approvalMode: "plan",
    maxTurns: 15,
    timeoutMs: 60000,
  });
  assert.equal(Object.hasOwn(form, "apiKey"), false);
  assert.equal(Object.hasOwn(form, "apiKeySet"), false);
  const payload = settingsPayload({ ...form, apiKey: "", apiKeySet: true });
  assert.deepEqual(payload, {
    provider: "ollama",
    apiUrl: "https://example.com/v1",
    model: "model-1",
    approvalMode: "plan",
    maxTurns: 15,
    timeoutMs: 60000,
  });
  assert.equal(Object.hasOwn(payload, "apiKey"), false);
});

test("only an explicit replacement or clear sends apiKey", () => {
  const form = editableSettings(null);
  assert.equal(
    settingsPayload(form, { key: " new-secret " }).apiKey,
    "new-secret",
  );
  assert.equal(settingsPayload(form, { clearKey: true }).apiKey, "");
  assert.equal(
    Object.hasOwn(settingsPayload(form, { key: "  " }), "apiKey"),
    false,
  );
});
