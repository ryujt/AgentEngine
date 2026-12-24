export function createAssistant(id) {
  return {
    id,
    role: "assistant",
    status: "streaming",
    text: "",
    result: "",
    thinking: "",
    processes: [],
    requestId: "",
    sessionId: null,
    usage: null,
    error: "",
    eventCount: 0,
    phase: "connecting",
    startedAt: Date.now(),
    endedAt: null,
    _textParts: [],
    _thinkingParts: [],
    _textIndex: null,
    _thinkingIndex: null,
    _toolBlockIds: {},
    _partialToolInputs: {},
  };
}

function readable(value) {
  if (typeof value === "string") return value;
  if (value == null) return "";
  if (Array.isArray(value))
    return value.map((item) => item.text ?? readable(item)).join("\n");
  return JSON.stringify(value, null, 2);
}

function appendDelta(state, key, value) {
  const partsKey = key === "text" ? "_textParts" : "_thinkingParts";
  const indexKey = key === "text" ? "_textIndex" : "_thinkingIndex";
  const parts = [...state[partsKey]];
  let index = state[indexKey];
  if (index == null) {
    index = parts.length;
    parts.push("");
  }
  parts[index] += value;
  state[partsKey] = parts;
  state[indexKey] = index;
  state[key] = parts.filter(Boolean).join("\n\n");
}

function finishText(state, key, value) {
  if (!value) return;
  const partsKey = key === "text" ? "_textParts" : "_thinkingParts";
  const indexKey = key === "text" ? "_textIndex" : "_thinkingIndex";
  const parts = [...state[partsKey]];
  if (state[indexKey] != null) parts[state[indexKey]] = value;
  else if (parts.at(-1) !== value) parts.push(value);
  state[partsKey] = parts;
  state[indexKey] = null;
  state[key] = parts.filter(Boolean).join("\n\n");
}

function addTool(state, block) {
  const index = state.processes.findIndex((item) => item.id === block.id);
  const item = {
    id: block.id,
    kind: "tool",
    title: block.name || "도구 실행",
    input: readable(block.input),
    output: "",
    status: "running",
  };
  if (index < 0) state.processes.push(item);
  else
    state.processes[index] = {
      ...state.processes[index],
      ...item,
      status: state.processes[index].status,
      output: state.processes[index].output,
    };
}

const LIVE_OUTPUT_LIMIT = 20000;
const PLAN_MARKS = { completed: "✓", inProgress: "▶", pending: "○" };

function planText(data) {
  const steps = (data.plan || []).map(
    (item) => `${PLAN_MARKS[item.status] || "○"} ${item.step}`,
  );
  return [data.explanation, ...steps].filter(Boolean).join("\n");
}

function nextPhase(phase, envelope) {
  const data = envelope.data || {};
  if (envelope.type === "interaction") return "question";
  if (envelope.type === "start") return "waiting";
  if (envelope.type !== "qwen") return phase;
  if (data.type === "stream_event") {
    const delta = data.event?.delta || {};
    if (delta.thinking) return "thinking";
    if (delta.text) return "writing";
    if (delta.partial_json) return "preparing";
    return phase === "question" ? "waiting" : phase;
  }
  if (data.type === "system" && data.subtype === "retry") return "retrying";
  return "waiting";
}

/** Short description of a tool call: its command, path or query. */
export function toolSummary(item) {
  try {
    const input = JSON.parse(item.input);
    const value =
      input.command ??
      input.file_path ??
      input.path ??
      input.query ??
      input.changes?.map((change) => change.path).join(", ");
    const text = Array.isArray(value) ? value.join(" ") : value;
    return typeof text === "string"
      ? text.replace(/\s+/g, " ").trim().slice(0, 200)
      : "";
  } catch {
    return ""; // Input is still streaming or is not JSON.
  }
}

/** What the engine is doing right now, for the live status line. */
export function currentActivity(message) {
  if (message.phase === "question")
    return { label: "답변을 기다리는 중", detail: "" };
  const tool = message.processes.findLast(
    (item) => item.kind === "tool" && item.status === "running",
  );
  if (tool)
    return { label: `${tool.title} 실행 중`, detail: toolSummary(tool) };
  const labels = {
    connecting: "서버에 연결하는 중",
    thinking: "생각하는 중",
    writing: "답변을 작성하는 중",
    preparing: "도구 실행을 준비하는 중",
    retrying: "모델에 다시 연결하는 중",
  };
  return {
    label: labels[message.phase] || "모델 응답을 기다리는 중",
    detail: "",
  };
}

export function applyEnvelope(previous, envelope) {
  const state = {
    ...previous,
    processes: [...previous.processes],
    eventCount: previous.eventCount + 1,
    phase: nextPhase(previous.phase, envelope),
  };
  if (envelope.requestId) state.requestId = envelope.requestId;
  const data = envelope.data || {};
  if (data.parent_tool_use_id && envelope.type !== "interaction") {
    const id = `child-${data.parent_tool_use_id}`;
    const index = state.processes.findIndex(item => item.id === id);
    const item = index >= 0 ? { ...state.processes[index] } : { id, kind: 'event', title: '하위 에이전트 실행', status: 'running', output: '' };
    if (data.type === 'result') { item.status = data.is_error ? 'failed' : 'completed'; item.output = readable(data.result); }
    else if (data.type === 'assistant') item.output = readable(data.message?.content);
    else if (data.type === 'user') item.output = readable(data.message?.content);
    if(index < 0) state.processes.push(item); else state.processes[index] = item;
    return state;
  }
  if (envelope.type === "start") {
    state.processes.push({
      id: `start-${envelope.seq}`,
      kind: "event",
      title: "요청 접수",
      status: "completed",
    });
  } else if (envelope.type === "interaction") {
    state.interactions = [...(state.interactions || []).filter(item => item.id !== data.id), { ...data, status: "pending" }];
  } else if (envelope.type === "error") {
    state.error =
      data.message ||
      data.error?.message ||
      readable(data) ||
      "요청을 처리하지 못했습니다.";
  } else if (envelope.type === "done") {
    state.status = data.status || "failed";
    if (data.result) state.result = readable(data.result);
    if (data.sessionId) state.sessionId = data.sessionId;
    state.endedAt = Date.now();
    state.processes = state.processes.map((item) =>
      item.status === "running"
        ? {
            ...item,
            status: state.status === "completed" ? "completed" : state.status,
          }
        : item,
    );
    if (state.status === "failed" && !state.error)
      state.error =
        "실행이 완료되지 않았습니다. 실행 기록과 서버 설정을 확인해 주세요.";
  } else if (envelope.type === "qwen") {
    if (data.session_id) state.sessionId = data.session_id;
    if (data.type === "system" && data.subtype === "plan_update") {
      const item = {
        id: "plan",
        kind: "plan",
        title: "작업 계획",
        status: "completed",
        output: planText(data),
      };
      const index = state.processes.findIndex(({ id }) => id === item.id);
      if (index < 0) state.processes.push(item);
      else state.processes[index] = item;
    } else if (
      data.type === "tool_progress" &&
      typeof data.output_delta === "string"
    ) {
      state.processes = state.processes.map((item) =>
        item.id === data.tool_use_id && item.status === "running"
          ? {
              ...item,
              output: (item.output + data.output_delta).slice(
                -LIVE_OUTPUT_LIMIT,
              ),
            }
          : item,
      );
    } else if (data.type === "system") {
      const title =
        data.subtype === "init"
          ? "작업 엔진 준비 완료"
          : `시스템 · ${data.subtype || "이벤트"}`;
      state.processes.push({
        id: `system-${envelope.seq}`,
        kind: "event",
        title,
        status: "completed",
        output: data.subtype === "init" ? "" : readable(data),
      });
    } else if (data.type === "stream_event") {
      const event = data.event || {};
      if (event.type === "message_start") {
        state._textIndex = null;
        state._thinkingIndex = null;
        state._toolBlockIds = {};
        state._partialToolInputs = {};
      }
      if (event.type === "content_block_start") {
        const block = event.content_block || {};
        if (block.type === "tool_use") {
          addTool(state, block);
          state._toolBlockIds = {
            ...state._toolBlockIds,
            [event.index]: block.id,
          };
        }
        if (block.type === "text" && block.text)
          appendDelta(state, "text", block.text);
        if (block.type === "thinking" && block.thinking)
          appendDelta(state, "thinking", block.thinking);
      }
      if (event.type === "content_block_delta") {
        if (event.delta?.text) appendDelta(state, "text", event.delta.text);
        if (event.delta?.thinking)
          appendDelta(state, "thinking", event.delta.thinking);
        if (event.delta?.partial_json) {
          const id = state._toolBlockIds[event.index];
          const input =
            (state._partialToolInputs[id] || "") + event.delta.partial_json;
          state._partialToolInputs = {
            ...state._partialToolInputs,
            [id]: input,
          };
          state.processes = state.processes.map((item) =>
            item.id === id ? { ...item, input } : item,
          );
        }
      }
    } else if (data.type === "assistant") {
      const blocks = Array.isArray(data.message?.content)
        ? data.message.content
        : [{ type: "text", text: data.message?.content || "" }];
      finishText(
        state,
        "text",
        blocks
          .filter((block) => block.type === "text")
          .map((block) => block.text || "")
          .join("\n"),
      );
      finishText(
        state,
        "thinking",
        blocks
          .filter((block) => block.type === "thinking")
          .map((block) => block.thinking || block.text || "")
          .join("\n"),
      );
      for (const block of blocks)
        if (block.type === "tool_use") addTool(state, block);
    } else if (data.type === "user") {
      const blocks = Array.isArray(data.message?.content)
        ? data.message.content
        : [];
      for (const block of blocks.filter(
        (block) => block.type === "tool_result",
      )) {
        const index = state.processes.findIndex(
          (item) => item.id === block.tool_use_id,
        );
        const result = {
          output: readable(block.content),
          status: block.is_error ? "failed" : "completed",
        };
        if (index >= 0)
          state.processes[index] = {
            ...state.processes[index],
            ...result,
            output: result.output || state.processes[index].output,
          };
        else
          state.processes.push({
            id: block.tool_use_id,
            kind: "tool",
            title: "도구 실행 결과",
            ...result,
          });
      }
    } else if (data.type === "result") {
      if (data.result) state.result = readable(data.result);
      if (data.usage) state.usage = data.usage;
      if (data.is_error)
        state.error =
          readable(data.errors?.length ? data.errors : data.result) ||
          "엔진 실행에 실패했습니다.";
      state.processes.push({
        id: `result-${envelope.seq}`,
        kind: "event",
        title: data.is_error ? "엔진 오류" : "응답 생성 완료",
        status: data.is_error ? "failed" : "completed",
      });
    } else {
      state.processes.push({
        id: `event-${envelope.seq}`,
        kind: "event",
        title:
          data.type === "tool_use_summary"
            ? "도구 실행 요약"
            : data.type === "tool_progress"
              ? "도구 실행 중"
              : `엔진 · ${data.type || "이벤트"}`,
        output: readable(data),
        status: "completed",
      });
    }
  }
  return state;
}
