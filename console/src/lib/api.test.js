import test from "node:test";
import assert from "node:assert/strict";
import { apiFetch, consumeEventStream, normalizeBaseUrl } from "./api.js";

test("base URL preserves deployment prefixes, rejects unsafe protocols and embedded credentials", () => {
  assert.equal(
    normalizeBaseUrl("http://localhost:3001/engine/"),
    "http://localhost:3001/engine",
  );
  for (const value of [
    "file:///tmp",
    "javascript:alert(1)",
    "http://key:secret@localhost",
    "http://localhost?token=secret",
  ])
    assert.throws(() => normalizeBaseUrl(value));
});

function streamingResponse(chunks) {
  const bytes = new TextEncoder().encode(chunks);
  let index = 0;
  return new Response(
    new ReadableStream({
      pull(controller) {
        if (index === bytes.length) controller.close();
        else controller.enqueue(bytes.slice(index, ++index));
      },
    }),
  );
}

test("SSE handles UTF-8 bytes, CRLF, comment heartbeats and a final unterminated event", async () => {
  const events = [];
  await consumeEventStream(
    streamingResponse(
      ': ping\r\n\r\nevent: start\r\ndata: {"type":"start","data":{"message":"안녕"}}\r\n\r\ndata: {"type":"done","data":{}}',
    ),
    (event) => events.push(event),
  );
  assert.deepEqual(
    events.map((event) => event.type),
    ["start", "done"],
  );
  assert.equal(events[0].data.message, "안녕");
});

test("SSE joins multiline data and ignores conventional DONE markers", async () => {
  const events = [];
  await consumeEventStream(
    streamingResponse(
      'data: {"type":"qwen",\ndata: "data":{}}\n\ndata: [DONE]\n\n',
    ),
    (event) => events.push(event),
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "qwen");
});

test("invalid SSE JSON fails clearly rather than pretending the run completed", async () => {
  await assert.rejects(
    consumeEventStream(streamingResponse("data: not-json\n\n"), () => {}),
    /올바르지 않은 이벤트/,
  );
});

test("API errors expose server message, bearer header is server token only", async () => {
  const original = globalThis.fetch;
  let seen;
  globalThis.fetch = async (url, options) => {
    seen = { url, options };
    return Response.json(
      { error: { code: "AUTH_REQUIRED", message: "인증이 필요합니다." } },
      { status: 401 },
    );
  };
  try {
    await assert.rejects(
      apiFetch("http://localhost:3001", "/api/settings", {
        token: "server-token",
        method: "PATCH",
        body: "{}",
      }),
      /인증이 필요합니다/,
    );
    assert.equal(seen.url, "http://localhost:3001/api/settings");
    assert.equal(
      seen.options.headers.get("Authorization"),
      "Bearer server-token",
    );
    assert.equal(seen.options.headers.get("Content-Type"), "application/json");
  } finally {
    globalThis.fetch = original;
  }
});
