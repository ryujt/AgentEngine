import test from "node:test";
import assert from "node:assert/strict";
import { applyEnvelope, createAssistant, currentActivity } from "./chat.js";

const qwen = (data, seq = 1) => ({
  type: "qwen",
  requestId: "request-1",
  seq,
  data,
});
const stream = (event) => qwen({ type: "stream_event", event });
function applyAll(events) {
  return events.reduce(applyEnvelope, createAssistant("assistant-1"));
}

test("partial text and final assistant frames render once; done result is authoritative", () => {
  const state = applyAll([
    stream({ type: "message_start" }),
    stream({ type: "content_block_delta", delta: { text: "안녕" } }),
    stream({ type: "content_block_delta", delta: { text: "하세요" } }),
    qwen({
      type: "assistant",
      message: { content: [{ type: "text", text: "안녕하세요" }] },
    }),
    qwen({ type: "result", result: "안녕하세요", usage: { total_tokens: 12 } }),
    {
      type: "done",
      data: {
        status: "completed",
        result: "안녕하세요",
        sessionId: "session-1",
      },
    },
  ]);
  assert.equal(state.text, "안녕하세요");
  assert.equal(state.result, "안녕하세요");
  assert.equal(state.status, "completed");
  assert.equal(state.sessionId, "session-1");
  assert.equal(state.usage.total_tokens, 12);
});

test("multiple assistant turns retain streamed text and thinking without duplication", () => {
  const state = applyAll([
    stream({ type: "message_start" }),
    stream({ type: "content_block_delta", delta: { thinking: "생각 중" } }),
    stream({ type: "content_block_delta", delta: { text: "첫 답변" } }),
    qwen({
      type: "assistant",
      message: {
        content: [
          { type: "text", text: "첫 답변" },
          { type: "thinking", thinking: "생각 중" },
        ],
      },
    }),
    stream({ type: "message_start" }),
    stream({ type: "content_block_delta", delta: { text: "최종 답변" } }),
    qwen({
      type: "assistant",
      message: { content: [{ type: "text", text: "최종 답변" }] },
    }),
  ]);
  assert.equal(state.text, "첫 답변\n\n최종 답변");
  assert.equal(state.thinking, "생각 중");
});

test("tool partial input is replaced by full input; outputs update same timeline item", () => {
  const initial = createAssistant("assistant");
  const started = applyEnvelope(
    initial,
    stream({
      type: "content_block_start",
      index: 0,
      content_block: {
        type: "tool_use",
        id: "tool-1",
        name: "read_file",
        input: {},
      },
    }),
  );
  const partial = applyEnvelope(
    started,
    stream({
      type: "content_block_delta",
      index: 0,
      delta: { partial_json: '{"path":"README.md"}' },
    }),
  );
  assert.equal(partial.processes[0].input, '{"path":"README.md"}');
  const state = [
    qwen({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "tool-1",
            name: "read_file",
            input: { path: "README.md" },
          },
        ],
      },
    }),
    qwen({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "tool-1",
            content: [{ type: "text", text: "# Project" }],
          },
        ],
      },
    }),
  ].reduce(applyEnvelope, partial);
  assert.equal(state.processes.length, 1);
  assert.match(state.processes[0].input, /README.md/);
  assert.equal(state.processes[0].output, "# Project");
  assert.equal(state.processes[0].status, "completed");
  assert.equal(initial.processes.length, 0);
  assert.equal(started.processes[0].input, "{}");
});

test("system sessions, API errors and failed runs preserve diagnostic information", () => {
  const state = applyAll([
    qwen({
      type: "system",
      subtype: "init",
      session_id: "session-from-engine",
    }),
    qwen({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "tool",
            name: "shell",
            input: { command: "exit 1" },
          },
        ],
      },
    }),
    {
      type: "error",
      data: { code: "ENGINE_FAILED", message: "엔진 실행 실패" },
    },
    { type: "done", data: { status: "failed", sessionId: null, exitCode: 1 } },
  ]);
  assert.equal(state.sessionId, "session-from-engine");
  assert.equal(state.requestId, "request-1");
  assert.equal(state.error, "엔진 실행 실패");
  assert.equal(state.processes.at(-1).status, "failed");
  assert.ok(state.endedAt);
});

test("tool failures and optional qwen progress events remain reviewable", () => {
  const state = applyAll([
    qwen({
      type: "tool_progress",
      tool_use_id: "unknown",
      elapsed_time_seconds: 2,
    }),
    qwen(
      {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "unknown",
              content: "Permission denied",
              is_error: true,
            },
          ],
        },
      },
      2,
    ),
  ]);
  assert.match(state.processes[0].output, /elapsed_time_seconds/);
  assert.equal(state.processes[1].status, "failed");
  assert.equal(state.processes[1].output, "Permission denied");
});

test('subagent streams remain in the timeline and cannot replace the main session or answer', () => {
  const state = applyAll([
    qwen({type:'system',subtype:'init',session_id:'parent'}),
    qwen({type:'assistant',message:{content:[{type:'text',text:'parent answer'}]}}),
    qwen({type:'system',subtype:'init',session_id:'child',parent_tool_use_id:'worker'}),
    qwen({type:'stream_event',parent_tool_use_id:'worker',event:{type:'content_block_delta',delta:{text:'child text'}}}),
    qwen({type:'result',parent_tool_use_id:'worker',result:'child result',usage:{total_tokens:5}}),
    {type:'interaction',data:{id:'approval',question:'Approve?',options:['Approve','Cancel'],parent_tool_use_id:'worker'}}
  ]);
  assert.equal(state.sessionId,'parent');assert.equal(state.text,'parent answer');assert.equal(state.result,'');assert.equal(state.usage,null);
  assert.equal(state.processes.find(item=>item.id==='child-worker').output,'child result');assert.equal(state.interactions[0].id,'approval');
});

test("live tool output and the current activity follow the stream", () => {
  const start = [
    qwen({ type: "stream_event", event: { delta: { thinking: "음" } } }),
  ];
  assert.equal(currentActivity(createAssistant("a")).label, "서버에 연결하는 중");
  assert.equal(currentActivity(applyAll(start)).label, "생각하는 중");
  start.push(
    qwen({ type: "assistant", message: { content: [{ type: "tool_use", id: "c1", name: "shell", input: { command: "make all" } }] } }),
    qwen({ type: "tool_progress", tool_use_id: "c1", output_delta: "one\n" }),
    qwen({ type: "tool_progress", tool_use_id: "c1", output_delta: "two\n" }),
  );
  const running = applyAll(start);
  assert.equal(running.processes.length, 1);
  assert.equal(running.processes[0].output, "one\ntwo\n");
  assert.deepEqual(currentActivity(running), { label: "shell 실행 중", detail: "make all" });
  const result = (content) =>
    applyAll([...start, qwen({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "c1", content }] } })]);
  assert.equal(result("final").processes[0].output, "final");
  assert.equal(result("").processes[0].output, "one\ntwo\n");
  assert.equal(currentActivity(result("final")).label, "모델 응답을 기다리는 중");
});

test("plan updates replace the previous plan", () => {
  const plan = (status) =>
    qwen({ type: "system", subtype: "plan_update", plan: [{ step: "작성", status }] });
  const state = applyAll([plan("inProgress"), plan("completed")]);
  assert.equal(state.processes.length, 1);
  assert.equal(state.processes[0].output, "✓ 작성");
});
