export function normalizeBaseUrl(value) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("http 또는 https 주소를 입력해 주세요.");
  if (url.username || url.password || url.search || url.hash)
    throw new Error(
      "사용자 정보, 쿼리와 해시가 없는 서버 주소를 입력해 주세요.",
    );
  return url.href.replace(/\/+$/, "");
}

export async function apiFetch(baseUrl, path, { token, ...options } = {}) {
  const headers = new Headers(options.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (options.body) headers.set("Content-Type", "application/json");
  const response = await fetch(`${baseUrl}${path}`, { ...options, headers });
  if (!response.ok) {
    let message = `서버 요청에 실패했습니다. (HTTP ${response.status})`;
    try {
      const data = await response.json();
      message = data.error?.message || message;
    } catch {
      /* An upstream proxy may return a non-JSON error. */
    }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return response;
}

function decodeBlock(block) {
  const lines = block.split(/\r?\n/);
  const data = lines
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).replace(/^ /, ""))
    .join("\n");
  if (!data || data === "[DONE]") return null;
  try {
    return JSON.parse(data);
  } catch {
    throw new Error("서버에서 올바르지 않은 이벤트를 받았습니다.");
  }
}

export async function consumeEventStream(response, onEnvelope) {
  if (!response.body)
    throw new Error("이 브라우저에서는 스트리밍 응답을 읽을 수 없습니다.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done
        ? decoder.decode()
        : decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const block = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const envelope = decodeBlock(block);
        if (envelope) onEnvelope(envelope);
      }
      if (done) {
        const envelope = decodeBlock(buffer);
        if (envelope) onEnvelope(envelope);
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
}
