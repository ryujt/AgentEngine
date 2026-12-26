// text/event-stream 증분 파서. 청크가 글자, 줄, 이벤트 중간에서 끊겨도 된다.

const MAX_EVENT_CHARS = 4 * 1024 * 1024;

export interface SseEvent { event: string; data: string }

export class SseParser {
  #decoder = new TextDecoder("utf-8", { fatal: true });
  #line = "";
  #afterCr = false;
  #event = "";
  #data: string[] = [];
  #size = 0;

  /** 완성된 이벤트만 돌려준다. 깨진 UTF-8이나 지나치게 큰 이벤트는 예외다. */
  push(chunk: Uint8Array): SseEvent[] {
    let text = this.#decoder.decode(chunk, { stream: true });
    if (text === "") return [];
    // CRLF가 두 청크로 나뉘면 뒤의 LF는 이미 끝난 줄의 일부다.
    if (this.#afterCr && text.startsWith("\n")) text = text.slice(1);
    this.#afterCr = text === "" ? false : text.endsWith("\r");
    const lines = text.split(/\r\n|\r|\n/);
    lines[0] = this.#line + lines[0];
    this.#line = lines.pop()!;
    const events: SseEvent[] = [];
    for (const line of lines) this.#feed(line, events);
    if (this.#line.length + this.#size > MAX_EVENT_CHARS) throw new Error("SSE event too large");
    return events;
  }

  #feed(line: string, events: SseEvent[]): void {
    if (line === "") {
      if (this.#data.length > 0) events.push({ event: this.#event || "message", data: this.#data.join("\n") });
      this.#event = "";
      this.#data = [];
      this.#size = 0;
      return;
    }
    const colon = line.indexOf(":");
    if (colon === 0) return; // 주석(keepalive)
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") {
      this.#data.push(value);
      this.#size += value.length;
      if (this.#size > MAX_EVENT_CHARS) throw new Error("SSE event too large");
    } else if (field === "event") {
      this.#event = value;
    }
  }
}
