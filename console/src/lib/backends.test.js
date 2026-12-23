import test from "node:test";
import assert from "node:assert/strict";
import {
  BACKENDS,
  backendLabel,
  initialBackend,
  migrateBackend,
} from "./backends.js";

test("offers Qwen Code on 3002 and Codex on 3003", () => {
  assert.equal(BACKENDS.qwen.url, "http://localhost:3002");
  assert.equal(BACKENDS.codex.url, "http://localhost:3003");
  assert.equal(backendLabel("qwen"), "Qwen Code");
  assert.equal(backendLabel("codex"), "Codex");
  assert.equal(backendLabel("custom"), "Custom API");
});

test("migrates removed or unknown stored backends to the default", () => {
  for (const saved of ["node", "rust", "", null, "bogus", "__proto__", "toString"])
    assert.equal(migrateBackend(saved), "qwen");
  for (const saved of ["qwen", "codex", "custom"])
    assert.equal(migrateBackend(saved), saved);
});

test("the engine started by an install script wins over the stored backend", () => {
  assert.equal(initialBackend("qwen", "codex"), "codex");
  assert.equal(initialBackend("custom", "qwen"), "qwen");
  for (const launched of [undefined, "", "bogus", "toString"])
    assert.equal(initialBackend("codex", launched), "codex");
});
