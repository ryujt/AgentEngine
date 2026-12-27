import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { atServerTime } from "../../../web/src/lib/due.ts";

describe("기한 타이머", () => {
  it("24.8일보다 먼 기한도 기한에 한 번만 부른다", () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
    try {
      const day = 86_400_000;
      let calls = 0;
      const stop = atServerTime(40 * day, () => Date.now(), () => void (calls += 1));
      mock.timers.tick(1000);
      assert.equal(calls, 0);
      mock.timers.tick(25 * day);
      assert.equal(calls, 0);
      mock.timers.tick(15 * day);
      assert.equal(calls, 1);
      stop();
      mock.timers.tick(60_000);
      assert.equal(calls, 1);
    } finally {
      mock.timers.reset();
    }
  });
});
