import assert from "node:assert/strict";
import { test } from "node:test";
import { SseParser } from "../../../server/src/agent/sse.ts";

const SOURCE = ': 주석\r\nevent: qwen\r\nid: 1\r\ndata: {"가":\r\ndata:"나🙂"}\r\n\r\ndata: 둘째\n\nevent: x\rdata: 셋째\r\r: keepalive\n\n';
const EXPECTED = [
  { event: "qwen", data: '{"가":\n"나🙂"}' },
  { event: "message", data: "둘째" },
  { event: "x", data: "셋째" },
];

test("모든 바이트 위치에서 잘라도 같은 이벤트가 나온다", () => {
  const bytes = new TextEncoder().encode(SOURCE);
  for (let cut = 0; cut <= bytes.length; cut += 1) {
    const parser = new SseParser();
    const events = [...parser.push(bytes.slice(0, cut)), ...parser.push(bytes.slice(cut))];
    assert.deepEqual(events, EXPECTED, `cut=${cut}`);
  }
});

test("한 바이트씩 받아도 같은 이벤트가 나온다", () => {
  const parser = new SseParser();
  const events = [...new TextEncoder().encode(SOURCE)].flatMap((byte) => parser.push(Uint8Array.of(byte)));
  assert.deepEqual(events, EXPECTED);
});

test("빈 줄로 끝나지 않은 이벤트는 내보내지 않는다", () => {
  assert.deepEqual(new SseParser().push(new TextEncoder().encode("data: 미완성\n")), []);
});

test("깨진 UTF-8은 예외다", () => {
  assert.throws(() => new SseParser().push(Uint8Array.of(0x64, 0xff, 0x0a)));
});
