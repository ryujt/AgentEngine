import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiFailure, failureFrom } from "../../../web/src/api/client.ts";
import { classify, findPending, forget, keyFor, lookupCommand, remember, sendCommand, type KeyStore, type Send } from "../../../web/src/api/commands.ts";

function memory(): KeyStore & { dump(): string } {
  const map = new Map<string, string>();
  return {
    getItem: (name) => map.get(name) ?? null,
    setItem: (name, value) => void map.set(name, value),
    removeItem: (name) => void map.delete(name),
    dump: () => [...map.values()].join(""),
  };
}
const failing = (status: number, code: string): Send => async () => {
  throw new ApiFailure(status, code, "메시지");
};
const target = { kind: "decision" as const, runId: "r1", caseId: "c1" };
const command = { path: "/x", body: JSON.stringify({ payload: { note: "비밀 문구" } }), key: "k1", target };

describe("명령 복구", () => {
  it("보내기 전에 키와 대상 ID만 남긴다", async () => {
    const store = memory();
    const send: Send = async () => {
      assert.deepEqual(findPending(target, store), { ...target, key: "k1" });
      assert.ok(!store.dump().includes("비밀 문구"));
      return { ok: 1 } as never;
    };
    assert.deepEqual(await sendCommand(command, send, store), { type: "stored", data: { ok: 1 } });
    assert.equal(findPending(target, store), null);
  });

  it("응답을 모르면 키를 남기고, 거절이 확정되면 지운다", async () => {
    for (const [status, code, type, kept] of [
      [0, "NETWORK", "unknown", true],
      [500, "INTERNAL", "unknown", true],
      [502, "UNREADABLE", "unknown", true],
      [503, "BUSY", "busy", true],
      [503, "AI_NOT_READY", "rejected", false],
      [409, "STALE_SOURCE", "rejected", false],
      [422, "VALIDATION", "rejected", false],
    ] as const) {
      const store = memory();
      const outcome = await sendCommand(command, failing(status, code), store);
      assert.equal(outcome.type, type, `${status} ${code}`);
      assert.equal(findPending(target, store) !== null, kept, `${status} ${code}`);
    }
    assert.equal(classify(new ApiFailure(403, "FORBIDDEN", "")).type, "rejected");
    assert.equal(classify(new ApiFailure(503, "OTHER", "", true)).type, "busy");
    assert.equal(classify(new ApiFailure(503, "AI_NOT_READY", "", true)).type, "rejected");
  });

  it("명령 조회의 세 가지 결과", async () => {
    const store = memory();
    remember({ ...target, key: "k1" }, store);
    assert.deepEqual(await lookupCommand("k1", failing(0, "NETWORK"), store), { type: "unknown" });
    assert.ok(findPending(target, store));
    assert.deepEqual(await lookupCommand("k1", failing(404, "NOT_FOUND"), store), { type: "absent" });
    assert.equal(findPending(target, store), null);

    const found: Send = async (path) => {
      assert.equal(path, "/commands/k1");
      return { status: 201, response: { decisionId: "d1" } } as never;
    };
    assert.deepEqual(await lookupCommand("k1", found, store), { type: "stored", data: { decisionId: "d1" } });

    const refused: Send = async () => ({ status: 409, response: { error: { code: "ALREADY_DECIDED", message: "이미 결정", retryable: false } } }) as never;
    const outcome = await lookupCommand("k1", refused, store);
    assert.equal(outcome.type === "rejected" && outcome.failure.code, "ALREADY_DECIDED");
  });

  it("본문이 같으면 같은 키, 바뀌면 새 키", () => {
    let n = 0;
    const make = () => `new-${++n}`;
    assert.equal(keyFor(null, "a", make), "new-1");
    assert.equal(keyFor({ key: "k", body: "a" }, "a", make), "k");
    assert.equal(keyFor({ key: "k", body: "a" }, "b", make), "new-2");
  });

  it("대상별로 따로 보관하고 깨진 저장값은 무시한다", () => {
    const store = memory();
    remember({ ...target, key: "k1" }, store);
    remember({ kind: "check", runId: "r1", caseId: "c1", followupId: "f1", key: "k2" }, store);
    remember({ ...target, key: "k3" }, store);
    assert.equal(findPending(target, store)!.key, "k3");
    forget("k3", store);
    assert.equal(findPending(target, store), null);
    store.setItem("ar.pending", "{깨짐");
    assert.equal(findPending(target, store), null);
  });

  it("오류 본문이 없으면 UNREADABLE", () => {
    assert.equal(failureFrom(500, null).code, "UNREADABLE");
    const failure = failureFrom(503, { error: { code: "BUSY", message: "바쁨", retryable: true } });
    assert.deepEqual([failure.code, failure.message, failure.retryable], ["BUSY", "바쁨", true]);
  });
});
