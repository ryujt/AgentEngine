//! Direct bounded streaming HTTP adapters; no external runtime or child process.
use crate::{
    engine::{Events, Failure},
    settings::Settings,
    tools,
};
use futures_util::StreamExt;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    sync::{LazyLock, Mutex},
    time::Instant,
};
use uuid::Uuid;
/// Endpoint and model pairs that answered 400 or 422 to a flagged request and then accepted the
/// same request without the flag. Kept until the process restarts or the set is full, when it
/// is emptied and the pairs are learned again.
static PARALLEL_REJECTED: LazyLock<Mutex<HashSet<String>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));
const MAX_PARALLEL_REJECTED: usize = 256;
/// Whether a request carries `parallel_tool_calls: true`: only tool-bearing requests to
/// OpenAI-compatible endpoints other than `api.openai.com`, which already defaults to it.
/// `enabled` is the operator switch `CHATENGINE_PARALLEL_TOOL_CALLS` (`auto` is on).
fn parallel_flag(settings: &Settings, tools_present: bool, enabled: bool, rejected: bool) -> bool {
    enabled
        && tools_present
        && settings.provider != "ollama"
        && !official_openai(settings)
        && !rejected
}
/// Map key of the tool call a streamed entry belongs to. `position` is the entry's place in
/// its frame and `base` the first key no earlier frame used. An entry without an index that
/// `begins` a call (see `Accumulator::key`) gets a key of its own instead of being appended
/// to an earlier call. Any other entry without an index that is `alone` in its frame is a
/// fragment of the call that started last: a server that omits the index can only be
/// streaming one call at a time, and position 0 would hand a later call's name or arguments
/// to the first call. Every other entry keeps the key of its position.
fn call_key(
    explicit: Option<usize>,
    position: usize,
    base: usize,
    begins: bool,
    alone: bool,
) -> usize {
    match explicit {
        Some(index) => index,
        None if begins => base + position,
        None if alone => base.saturating_sub(1),
        None => position,
    }
}
/// Decoded model output per request: answer text, reasoning and tool-call
/// names, ids and arguments, summed over every model call. Stream framing is
/// not model output and is bounded separately by `MAX_PROVIDER_WIRE_BYTES`.
/// The same size bounds one buffered provider line, SSE event or JSON body.
pub const MAX_PROVIDER_BYTES: usize = 2 * 1024 * 1024;
/// Raw provider bytes per request over every model call, framing included.
/// Public stream formats spend a few hundred envelope bytes per token-sized
/// delta, so this transport ceiling sits well above the decoded budget.
pub const MAX_PROVIDER_WIRE_BYTES: usize = 64 * 1024 * 1024;
/// Provider consumption of one request, carried across its model calls.
#[derive(Default)]
pub struct Budget {
    wire: usize,
    output: usize,
}
#[derive(Default)]
pub struct Reply {
    pub text: String,
    thinking: String,
    pub calls: Vec<ToolCall>,
    pub usage: Value,
}
#[derive(Default)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub arguments: String,
}
impl Reply {
    /// Private model/session history; public output must use `blocks` or `text`.
    pub fn message(&self) -> Value {
        let mut message = json!({"role":"assistant","content":self.text});
        if !self.thinking.is_empty() {
            message["reasoning_content"] = json!(self.thinking);
        }
        if !self.calls.is_empty() {
            message["tool_calls"]=json!(self.calls.iter().map(|call|json!({"id":call.id,"type":"function","function":{"name":call.name,"arguments":call.arguments}})).collect::<Vec<_>>());
        }
        message
    }
    pub fn blocks(&self) -> Vec<Value> {
        let mut blocks = Vec::new();
        if !self.thinking.is_empty() {
            blocks.push(json!({"type":"thinking","thinking":self.thinking}));
        }
        if !self.text.is_empty() {
            blocks.push(json!({"type":"text","text":self.text}));
        }
        for call in &self.calls {
            blocks.push(json!({"type":"tool_use","id":call.id,"name":call.name,"input":serde_json::from_str::<Value>(&call.arguments).unwrap_or(Value::Null)}));
        }
        blocks
    }
}
pub fn endpoint(settings: &Settings) -> String {
    let base = settings.api_url.trim_end_matches('/');
    if settings.provider == "ollama" {
        let base = base.strip_suffix("/v1").unwrap_or(base);
        if base.ends_with("/api/chat") {
            base.into()
        } else if base.ends_with("/api") {
            format!("{base}/chat")
        } else {
            format!("{base}/api/chat")
        }
    } else if base.ends_with("/chat/completions") {
        base.into()
    } else {
        format!("{base}/chat/completions")
    }
}
fn ollama_messages(messages: &[Value]) -> Vec<Value> {
    let mut names = BTreeMap::new();
    let mut out = Vec::new();
    for input in messages {
        let mut m = json!({"role":input["role"],"content":input["content"].as_str().unwrap_or("")});
        if let Some(blocks) = input["content"].as_array() {
            m["content"] = json!(
                blocks
                    .iter()
                    .filter(|block| block["type"] == "text")
                    .filter_map(|block| block["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("\n")
            );
            let images = blocks
                .iter()
                .filter_map(|block| block["image_url"]["url"].as_str())
                .filter_map(|url| url.split_once(";base64,").map(|(_, data)| data))
                .collect::<Vec<_>>();
            if !images.is_empty() {
                m["images"] = json!(images);
            }
        }
        if let Some(thinking) = input.get("reasoning_content").and_then(Value::as_str) {
            m["thinking"] = json!(thinking);
        }
        if let Some(calls) = input["tool_calls"].as_array() {
            let calls=calls.iter().map(|c|{names.insert(c["id"].as_str().unwrap_or_default().to_owned(),c["function"]["name"].clone());json!({"function":{"name":c["function"]["name"],"arguments":serde_json::from_str::<Value>(c["function"]["arguments"].as_str().unwrap_or("{}")).unwrap_or(json!({}))}})}).collect::<Vec<_>>();
            m["tool_calls"] = json!(calls);
        }
        if let Some(id) = input["tool_call_id"].as_str()
            && let Some(name) = names.get(id)
        {
            m["tool_name"] = name.clone();
        }
        out.push(m);
    }
    out
}
struct Accumulator<'a> {
    reply: Reply,
    output: &'a mut usize,
    calls: BTreeMap<usize, ToolCall>,
    terminal: bool,
    seen: bool,
    ollama: bool,
}
/// Decoded bytes one tool-call delta adds to the request output budget.
fn call_bytes(call: &Value) -> usize {
    let bytes = |value: &Value| match value {
        Value::String(text) => text.len(),
        Value::Object(_) => value.to_string().len(),
        _ => 0,
    };
    bytes(&call["id"]) + bytes(&call["function"]["name"]) + bytes(&call["function"]["arguments"])
}
impl<'a> Accumulator<'a> {
    fn new(ollama: bool, output: &'a mut usize) -> Self {
        Self {
            reply: Reply::default(),
            output,
            calls: BTreeMap::new(),
            terminal: false,
            seen: false,
            ollama,
        }
    }
    /// First key that no earlier frame used; read once before a frame's tool calls.
    fn next_key(&self) -> usize {
        self.calls.keys().next_back().map_or(0, |last| last + 1)
    }
    /// `alone` is whether the entry is the only tool call of its frame. A named entry begins a
    /// call of its own when the call it would otherwise continue is already named and either
    /// has another id or already holds complete arguments. A named entry that does neither is
    /// the next part of a function name sent in pieces.
    fn key(
        &self,
        call: &Value,
        explicit: Option<usize>,
        position: usize,
        base: usize,
        alone: bool,
    ) -> usize {
        let named = |name: &str| !name.is_empty();
        let continued = if alone {
            base.checked_sub(1)
        } else {
            Some(position)
        }
        .and_then(|key| self.calls.get(&key));
        let begins = call["function"]["name"].as_str().is_some_and(named)
            && continued.is_some_and(|entry| {
                named(&entry.name)
                    && (call["id"]
                        .as_str()
                        .is_some_and(|id| !id.is_empty() && id != entry.id)
                        || serde_json::from_str::<Value>(&entry.arguments).is_ok())
            });
        call_key(explicit, position, base, begins, alone)
    }
    fn charge(&mut self, bytes: usize) -> Result<(), Failure> {
        *self.output = self.output.saturating_add(bytes);
        if *self.output > MAX_PROVIDER_BYTES {
            return Err(Failure::new(
                "OUTPUT_LIMIT",
                "The model output of this request exceeded 2 MiB.",
            ));
        }
        Ok(())
    }
    async fn text(&mut self, delta: &Value, events: &mut Events) -> Result<(), Failure> {
        if let Some(text) = delta.get("content").and_then(Value::as_str) {
            self.charge(text.len())?;
            self.reply.text.push_str(text);
            stream_delta(text, false, events).await?;
        }
        if let Some(thinking) = delta
            .get("reasoning_content")
            .or_else(|| delta.get("thinking"))
            .and_then(Value::as_str)
        {
            self.charge(thinking.len())?;
            self.reply.thinking.push_str(thinking);
            stream_delta(thinking, true, events).await?;
        }
        Ok(())
    }
    async fn frame(&mut self, frame: Value, events: &mut Events) -> Result<(), Failure> {
        if frame.get("error").is_some() {
            return Err(Failure::new(
                "ENGINE_ERROR",
                "The provider returned an error.",
            ));
        }
        self.seen = true;
        if self.ollama {
            if let Some(message) = frame.get("message") {
                self.text(message, events).await?;
                if let Some(calls) = message["tool_calls"].as_array() {
                    let base = self.next_key();
                    for (i, call) in calls.iter().enumerate() {
                        let explicit = call
                            .get("index")
                            .or_else(|| call["function"].get("index"))
                            .and_then(Value::as_u64)
                            .map(|v| v as usize);
                        let index = self.key(call, explicit, i, base, calls.len() == 1);
                        if index >= 64 {
                            return Err(invalid());
                        }
                        self.charge(call_bytes(call))?;
                        let entry = self.calls.entry(index).or_default();
                        if let Some(id) = call.get("id").and_then(Value::as_str) {
                            entry.id = id.into();
                        }
                        if let Some(name) = call["function"]["name"].as_str() {
                            entry.name.push_str(name);
                        }
                        if let Some(args) = call["function"].get("arguments") {
                            if let Some(fragment) = args.as_str() {
                                entry.arguments.push_str(fragment);
                            } else if args.is_object() {
                                entry.arguments = args.to_string();
                            } else {
                                return Err(invalid());
                            }
                        }
                        if entry.name.len() > 128
                            || entry.id.len() > 256
                            || entry.arguments.len() > tools::MAX_TOOL_BYTES
                        {
                            return Err(invalid());
                        }
                    }
                }
            }
            if frame["done"].as_bool() == Some(true) {
                if frame["done_reason"]
                    .as_str()
                    .is_some_and(|reason| !["stop", "tool_calls"].contains(&reason))
                {
                    return Err(invalid());
                }
                self.terminal = true;
                self.reply.usage = match (
                    frame["prompt_eval_count"].as_u64(),
                    frame["eval_count"].as_u64(),
                ) {
                    (None, None) => Value::Null,
                    (prompt, completion) => json!({
                        "prompt_tokens":prompt, "completion_tokens":completion,
                        "total_tokens":prompt.zip(completion).and_then(|(p,c)| p.checked_add(c))
                    }),
                };
            }
        } else {
            if let Some(usage) = frame.get("usage").filter(|v| !v.is_null()) {
                self.reply.usage = usage.clone();
            }
            if let Some(choice) = frame["choices"].as_array().and_then(|a| a.first()) {
                if let Some(reason) = choice.get("finish_reason").filter(|v| !v.is_null()) {
                    if !reason
                        .as_str()
                        .is_some_and(|r| ["stop", "tool_calls"].contains(&r))
                    {
                        return Err(invalid());
                    }
                    self.terminal = true;
                }
                let delta = choice
                    .get("delta")
                    .or_else(|| choice.get("message"))
                    .ok_or_else(invalid)?;
                self.text(delta, events).await?;
                if let Some(calls) = delta["tool_calls"].as_array() {
                    let base = self.next_key();
                    for (i, call) in calls.iter().enumerate() {
                        let explicit = call["index"].as_u64().map(|v| v as usize);
                        let index = self.key(call, explicit, i, base, calls.len() == 1);
                        if index >= 64 {
                            return Err(invalid());
                        }
                        self.charge(call_bytes(call))?;
                        let entry = self.calls.entry(index).or_default();
                        if let Some(id) = call["id"].as_str() {
                            entry.id.push_str(id);
                        }
                        if let Some(name) = call["function"]["name"].as_str() {
                            entry.name.push_str(name);
                        }
                        if let Some(arguments) = call["function"]["arguments"].as_str() {
                            entry.arguments.push_str(arguments);
                        }
                    }
                }
            }
        }
        Ok(())
    }
    fn finish(mut self) -> Result<Reply, Failure> {
        if !self.seen || !self.terminal {
            return Err(invalid());
        }
        let mut ids = std::collections::HashSet::new();
        for (_, mut call) in self.calls {
            if call.name.is_empty() || call.name.len() > 128 || call.id.len() > 256 {
                return Err(invalid());
            }
            if call.id.is_empty() {
                call.id = format!("call_{}", Uuid::new_v4().simple());
            }
            if !ids.insert(call.id.clone()) {
                return Err(invalid());
            }
            if call.arguments.is_empty() {
                call.arguments = "{}".into();
            }
            self.reply.calls.push(call);
        }
        if self.reply.text.trim().is_empty() && self.reply.calls.is_empty() {
            return Err(invalid());
        }
        Ok(self.reply)
    }
}
fn oversized_frame() -> Failure {
    Failure::new(
        "OUTPUT_LIMIT",
        "A provider stream line, event or JSON body exceeded 2 MiB.",
    )
}
fn invalid() -> Failure {
    Failure::new(
        "ENGINE_ERROR",
        "The provider returned an invalid or incomplete response.",
    )
}
fn model_family(model: &str, family: &str) -> bool {
    model
        .strip_prefix(family)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('-') || rest.starts_with('.'))
}
fn official_openai(settings: &Settings) -> bool {
    settings.provider == "openai"
        && url::Url::parse(&settings.api_url).is_ok_and(|url| {
            url.scheme() == "https"
                && url.host_str() == Some("api.openai.com")
                && url.port_or_known_default() == Some(443)
        })
}
fn generation_options(
    body: &mut Value,
    settings: &Settings,
    tools_present: bool,
    effort: Option<&str>,
    max_output_tokens: Option<u32>,
) -> Result<(), Failure> {
    let ollama = settings.provider == "ollama";
    let official = official_openai(settings);
    if let Some(maximum) = max_output_tokens {
        if ollama {
            body["options"] = json!({"num_predict":maximum});
        } else if official
            && ["o1", "o3", "o4", "gpt-5", "gpt-6"]
                .iter()
                .any(|family| model_family(&settings.model, family))
        {
            body["max_completion_tokens"] = json!(maximum);
        } else {
            body["max_tokens"] = json!(maximum);
        }
    }
    // Only these GPT-6 models document Chat Completions function calling with
    // effort none. Preserve explicit effort and other providers/models.
    let default_effort = (official
        && tools_present
        && ["gpt-6-luna", "gpt-6-sol"]
            .iter()
            .any(|family| model_family(&settings.model, family)))
    .then_some("none");
    if let Some(effort) = effort.or(default_effort) {
        if ollama {
            body["think"] = match effort {
                "none" => json!(false),
                "low" | "medium" | "high" => json!(effort),
                _ => {
                    return Err(Failure::new(
                        "UNSUPPORTED_EFFORT",
                        "The native Ollama protocol does not support the requested reasoning effort.",
                    ));
                }
            };
        } else {
            body["reasoning_effort"] = json!(effort);
        }
    }
    Ok(())
}
fn rejected(status: u16) -> Failure {
    let (code, message) = match status {
        400 => (
            "PROVIDER_BAD_REQUEST",
            "The model provider rejected the request parameters. Check the model and generation settings.",
        ),
        401 => (
            "PROVIDER_AUTH",
            "The model provider rejected authentication. Check the configured API key.",
        ),
        403 => (
            "PROVIDER_FORBIDDEN",
            "The model provider denied this request. Check provider access and permissions.",
        ),
        404 => (
            "PROVIDER_NOT_FOUND",
            "The model provider could not find the requested endpoint or model.",
        ),
        429 => (
            "PROVIDER_RATE_LIMITED",
            "The model provider reported a rate or quota limit. Check usage and retry later.",
        ),
        500..=599 => (
            "PROVIDER_UNAVAILABLE",
            "The model provider is temporarily unavailable. Retry later.",
        ),
        _ => (
            "PROVIDER_REJECTED",
            "The model provider rejected the request. Check provider settings.",
        ),
    };
    Failure::new(code, message)
}

/// Count compact JSON bytes without retaining a second copy of a prompt or image.
fn json_bytes(value: &Value) -> usize {
    #[derive(Default)]
    struct Counter(usize);
    impl std::io::Write for Counter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0 += buf.len();
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut count = Counter::default();
    serde_json::to_writer(&mut count, value).expect("JSON value written to infallible counter");
    count.0
}

pub async fn chat(
    settings: &Settings,
    messages: &[Value],
    descriptors: &[Value],
    effort: Option<&str>,
    max_output_tokens: Option<u32>,
    response_schema: Option<&Value>,
    parallel_tool_calls: bool,
    events: &mut Events,
    budget: &mut Budget,
) -> Result<Reply, Failure> {
    let ollama = settings.provider == "ollama";
    let mut body = json!({"model":settings.model,"messages":if ollama{ollama_messages(messages)}else{messages.to_vec()},"tools":descriptors,"stream":true});
    if descriptors.is_empty() {
        body.as_object_mut().expect("request body").remove("tools");
    }
    if !ollama {
        // OpenAI-compatible streams report token usage only on request; without
        // it every result is `usage: null` and workflow token budgets go unknown.
        body["stream_options"] = json!({"include_usage":true});
    }
    if let Some(schema) = response_schema {
        if ollama {
            body["format"] = schema.clone();
        } else {
            body["response_format"] = json!({"type":"json_schema","json_schema":{"name":"chatengine_response","strict":true,"schema":schema}});
        }
    }
    generation_options(
        &mut body,
        settings,
        !descriptors.is_empty(),
        effort,
        max_output_tokens,
    )?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| Failure::new("ENGINE_ERROR", "Unable to initialize provider HTTP."))?;
    let target = endpoint(settings);
    let parallel_key = format!("{target}\n{}", settings.model);
    let mut flagged = parallel_flag(
        settings,
        !descriptors.is_empty(),
        parallel_tool_calls,
        PARALLEL_REJECTED
            .lock()
            .is_ok_and(|keys| keys.contains(&parallel_key)),
    );
    if flagged {
        body["parallel_tool_calls"] = json!(true);
    }
    // Concurrent children share a request ID; give each model call its own ID so
    // a transport retry can be associated with the same logical round.
    let round_id = Uuid::new_v4();
    let provider = if ollama { "ollama" } else { "openai" };
    events.log("provider.round", json!({
        "roundId": round_id, "provider": provider,
        "messageCount": messages.len(), "messageBytes": json_bytes(&body["messages"]),
        "toolCount": descriptors.len(), "toolSchemaBytes": body.get("tools").map_or(0, json_bytes)
    }));
    // Status of a flagged attempt that was refused and is being repeated without the flag.
    let mut refused = None;
    let response = loop {
        let mut request = client.post(&target).json(&body);
        if !settings.api_key.is_empty() {
            request = request.bearer_auth(&settings.api_key);
        }
        let started = Instant::now();
        let response = request.send().await;
        events.log(
            "provider.request",
            json!({
                "roundId": round_id, "provider": provider, "method": "POST",
                "route": if ollama { "/api/chat" } else { "/chat/completions" },
                "status": response.as_ref().ok().map(|response| response.status().as_u16()),
                "elapsedMs": started.elapsed().as_millis(), "parallelToolCalls": flagged
            }),
        );
        let response = response.map_err(|_| {
            Failure::new(
                "PROVIDER_CONNECTION",
                "Unable to connect to the configured model provider.",
            )
        })?;
        let status = response.status();
        // A provider that does not know the flag answers 400 or 422 without a usable reason,
        // so any such answer is repeated once without it. Nothing has been streamed yet.
        if flagged && matches!(status.as_u16(), 400 | 422) {
            body.as_object_mut()
                .expect("request body")
                .remove("parallel_tool_calls");
            flagged = false;
            refused = Some(status.as_u16());
            continue;
        }
        if !status.is_success() {
            return Err(rejected(status.as_u16()));
        }
        break response;
    };
    if let Some(status) = refused {
        // Requests that left before the first refusal was recorded each retry on their own;
        // only the one that records the pair logs it.
        let learned = match PARALLEL_REJECTED.lock() {
            Ok(mut keys) => {
                if keys.len() >= MAX_PARALLEL_REJECTED && !keys.contains(&parallel_key) {
                    keys.clear();
                }
                keys.insert(parallel_key)
            }
            // Nothing can be remembered, so every refusal stays visible.
            Err(_) => true,
        };
        if learned {
            events.log(
                "provider.parallel_tool_calls_unsupported",
                json!({"provider":"openai","route":"/chat/completions","status":status}),
            );
        }
    }
    let json_response = !ollama
        && response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.contains("application/json") && !v.contains("ndjson"));
    let mut stream = response.bytes_stream();
    let mut pending = Vec::new();
    let Budget { wire, output } = budget;
    let mut acc = Accumulator::new(ollama, output);
    let mut event_data = String::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk
            .map_err(|_| Failure::new("ENGINE_ERROR", "The provider stream could not be read."))?;
        *wire = wire.saturating_add(chunk.len());
        if *wire > MAX_PROVIDER_WIRE_BYTES {
            return Err(Failure::new(
                "OUTPUT_LIMIT",
                "The provider stream of this request exceeded 64 MiB.",
            ));
        }
        let already_scanned = pending.len();
        pending.extend_from_slice(&chunk);
        if json_response {
            if pending.len() > MAX_PROVIDER_BYTES {
                return Err(oversized_frame());
            }
            continue;
        }
        // The retained prefix has no newline: inspect only newly arrived bytes.
        // Drain once per chunk, rather than rescan/move a growing buffer for
        // every tiny fragment or every line in a large provider chunk.
        let mut search = already_scanned;
        let mut consumed = 0;
        while let Some(offset) = pending[search..].iter().position(|byte| *byte == b'\n') {
            let pos = search + offset;
            if pos - consumed > MAX_PROVIDER_BYTES {
                return Err(oversized_frame());
            }
            let line = std::str::from_utf8(&pending[consumed..=pos])
                .map_err(|_| invalid())?
                .to_owned();
            parse_line(&line, &mut event_data, &mut acc, events).await?;
            consumed = pos + 1;
            search = consumed;
        }
        if consumed > 0 {
            pending.drain(..consumed);
        }
        // Only an unterminated line stays buffered; framing must not let it grow
        // with the transport ceiling.
        if pending.len() > MAX_PROVIDER_BYTES {
            return Err(oversized_frame());
        }
    }
    if json_response {
        acc.frame(
            serde_json::from_slice(&pending).map_err(|_| invalid())?,
            events,
        )
        .await?;
    } else {
        if !pending.is_empty() {
            let line = std::str::from_utf8(&pending).map_err(|_| invalid())?;
            parse_line(line, &mut event_data, &mut acc, events).await?;
        }
        if !event_data.is_empty() {
            parse_data(&event_data, &mut acc, events).await?;
        }
    }
    let reply = acc.finish()?;
    events.log(
        "provider.usage",
        json!({
            "roundId": round_id,
            "promptTokens": reply.usage["prompt_tokens"].as_u64(),
            "completionTokens": reply.usage["completion_tokens"].as_u64(),
            "totalTokens": reply.usage["total_tokens"].as_u64()
        }),
    );
    Ok(reply)
}

async fn stream_delta(mut text: &str, thinking: bool, events: &mut Events) -> Result<(), Failure> {
    // JSON escaping can expand each byte; keep each stream frame far below
    // MAX_FRAME_BYTES without changing or duplicating the provider text.
    while !text.is_empty() {
        let mut end = text.len().min(16 * 1024);
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        let delta = if thinking {
            json!({"type":"thinking_delta","thinking":&text[..end]})
        } else {
            json!({"type":"text_delta","text":&text[..end]})
        };
        events.frame(json!({"type":"stream_event","event":{"type":"content_block_delta","index":if thinking {1}else{0},"delta":delta}})).await?;
        text = &text[end..];
    }
    Ok(())
}
async fn parse_line(
    line: &str,
    event_data: &mut String,
    acc: &mut Accumulator<'_>,
    events: &mut Events,
) -> Result<(), Failure> {
    let line = line.trim_end_matches(['\r', '\n']);
    if acc.ollama {
        if !line.trim().is_empty() {
            acc.frame(serde_json::from_str(line).map_err(|_| invalid())?, events)
                .await?;
        }
    } else if line.is_empty() {
        if !event_data.is_empty() {
            parse_data(event_data, acc, events).await?;
            event_data.clear();
        }
    } else if let Some(data) = line.strip_prefix("data:") {
        if !event_data.is_empty() {
            event_data.push('\n');
        }
        event_data.push_str(data.trim_start());
        if event_data.len() > MAX_PROVIDER_BYTES {
            return Err(oversized_frame());
        }
    }
    Ok(())
}
async fn parse_data(
    data: &str,
    acc: &mut Accumulator<'_>,
    events: &mut Events,
) -> Result<(), Failure> {
    if data.trim() == "[DONE]" {
        return Ok(());
    }
    acc.frame(serde_json::from_str(data).map_err(|_| invalid())?, events)
        .await
}
#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Json, Router,
        body::{Body, Bytes},
        http::{Request, StatusCode},
        routing::post,
    };
    use std::sync::{Arc, Mutex};
    use tower::ServiceExt;
    #[test]
    fn endpoints_and_ollama_tool_messages_are_native() {
        let s = Settings {
            api_url: "http://localhost:11434/v1/".into(),
            provider: "ollama".into(),
            ..Settings::default()
        };
        assert_eq!(endpoint(&s), "http://localhost:11434/api/chat");
        let messages = vec![
            json!({"role":"assistant","content":"","reasoning_content":"analysis","tool_calls":[{"id":"a","function":{"name":"read_file","arguments":"{\"file_path\":\"x\"}"}}]}),
            json!({"role":"tool","tool_call_id":"a","content":"contents"}),
        ];
        let native = ollama_messages(&messages);
        assert_eq!(
            native[0]["tool_calls"][0]["function"]["arguments"]["file_path"],
            "x"
        );
        assert_eq!(native[1]["tool_name"], "read_file");
        assert_eq!(native[0]["thinking"], "analysis");
    }

    #[test]
    fn parallel_flag_is_limited_to_compatible_tool_requests() {
        let compatible = Settings {
            provider: "openai".into(),
            api_url: "https://dashscope.aliyuncs.com/compatible-mode/v1".into(),
            ..Settings::default()
        };
        assert!(parallel_flag(&compatible, true, true, false));
        // No tools, the operator switch and a remembered refusal each drop the flag.
        assert!(!parallel_flag(&compatible, false, true, false));
        assert!(!parallel_flag(&compatible, true, false, false));
        assert!(!parallel_flag(&compatible, true, true, true));
        let native = Settings {
            provider: "ollama".into(),
            api_url: "http://localhost:11434".into(),
            ..Settings::default()
        };
        assert!(!parallel_flag(&native, true, true, false));
        let official = Settings {
            provider: "openai".into(),
            api_url: "https://api.openai.com/v1".into(),
            ..Settings::default()
        };
        assert!(!parallel_flag(&official, true, true, false));
    }

    #[test]
    fn call_keys_separate_indexless_parallel_calls() {
        // An explicit index always wins, also over an entry that would begin a call.
        assert_eq!(call_key(Some(3), 0, 1, true, true), 3);
        assert_eq!(call_key(Some(0), 2, 5, false, false), 0);
        // A second call without an index must not be appended to the first one.
        assert_eq!(call_key(None, 0, 1, true, true), 1);
        // The first frame keeps its positions.
        assert_eq!(call_key(None, 0, 0, false, true), 0);
        assert_eq!(call_key(None, 1, 0, false, false), 1);
        // A lone fragment without an index continues the call that started last. With one
        // call so far that is the call at position 0, as it always was.
        assert_eq!(call_key(None, 0, 0, false, true), 0);
        assert_eq!(call_key(None, 0, 1, false, true), 0);
        assert_eq!(call_key(None, 0, 2, false, true), 1);
        assert_eq!(call_key(None, 0, 3, false, true), 2);
        // Fragments that share a frame keep their positions.
        assert_eq!(call_key(None, 0, 2, false, false), 0);
        assert_eq!(call_key(None, 1, 2, false, false), 1);

        // One named call arrived earlier; the next frame carries two more without an index.
        let named = |name: &str| json!({"function":{"name":name,"arguments":"{}"}});
        let mut output = 0;
        let mut acc = Accumulator::new(false, &mut output);
        assert_eq!(acc.next_key(), 0);
        assert_eq!(acc.key(&named("first"), None, 0, 0, true), 0);
        let store = |acc: &mut Accumulator, key: usize, name: &str| {
            let entry = acc.calls.entry(key).or_default();
            entry.name = name.into();
            entry.arguments = "{}".into();
        };
        store(&mut acc, 0, "first");
        let base = acc.next_key();
        assert_eq!(base, 1);
        assert_eq!(acc.key(&named("second"), None, 0, base, false), 1);
        store(&mut acc, 1, "second");
        // Position 1 was free when the frame began and is taken by now.
        assert_eq!(acc.key(&named("third"), None, 1, base, false), 2);
        // Argument fragments and empty names in a shared frame continue the call at their
        // position.
        assert_eq!(
            acc.key(&json!({"function":{"arguments":"{"}}), None, 0, base, false),
            0
        );
        assert_eq!(
            acc.key(
                &json!({"function":{"name":"","arguments":"}"}}),
                None,
                1,
                base,
                false
            ),
            1
        );
        assert_eq!(acc.key(&named("explicit"), Some(0), 1, base, false), 0);
    }

    #[test]
    fn indexless_argument_fragments_follow_the_call_that_started_last() {
        // Name, arguments, name, arguments: four frames of one entry each, none with an index.
        let frames = [
            json!({"id":"a","function":{"name":"read_file","arguments":""}}),
            json!({"function":{"arguments":"{\"file_path\":\"x\"}"}}),
            json!({"id":"b","function":{"name":"list_files","arguments":""}}),
            json!({"function":{"arguments":"{\"path\":"}}),
            json!({"function":{"name":"","arguments":"\"src\"}"}}),
        ];
        let mut output = 0;
        let mut acc = Accumulator::new(false, &mut output);
        for call in &frames {
            let key = acc.key(call, None, 0, acc.next_key(), true);
            let entry = acc.calls.entry(key).or_default();
            entry
                .name
                .push_str(call["function"]["name"].as_str().unwrap_or(""));
            entry
                .arguments
                .push_str(call["function"]["arguments"].as_str().unwrap());
        }
        // Keyed by position, both argument strings went to the first call: it failed to parse
        // and the second call ran with the empty arguments the model never asked for.
        let calls = acc
            .calls
            .values()
            .map(|call| (call.name.as_str(), call.arguments.as_str()))
            .collect::<Vec<_>>();
        assert_eq!(
            calls,
            [
                ("read_file", "{\"file_path\":\"x\"}"),
                ("list_files", "{\"path\":\"src\"}")
            ]
        );
    }

    #[test]
    fn indexless_name_fragments_stay_one_call() {
        // Two calls whose function names each arrive in two chunks, none with an index.
        let frames = [
            json!({"id":"a","function":{"name":"read_","arguments":""}}),
            json!({"function":{"name":"file","arguments":""}}),
            json!({"function":{"arguments":"{\"file_path\":\"a.txt\"}"}}),
            json!({"id":"b","function":{"name":"list_","arguments":""}}),
            json!({"function":{"name":"files","arguments":"{}"}}),
        ];
        let mut output = 0;
        let mut acc = Accumulator::new(false, &mut output);
        for call in &frames {
            let key = acc.key(call, None, 0, acc.next_key(), true);
            let entry = acc.calls.entry(key).or_default();
            entry.id.push_str(call["id"].as_str().unwrap_or(""));
            entry
                .name
                .push_str(call["function"]["name"].as_str().unwrap_or(""));
            entry
                .arguments
                .push_str(call["function"]["arguments"].as_str().unwrap());
        }
        // Taken for a new call, the second half of a name became a tool nobody advertised and
        // took the arguments with it.
        let calls = acc
            .calls
            .values()
            .map(|call| {
                (
                    call.id.as_str(),
                    call.name.as_str(),
                    call.arguments.as_str(),
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(
            calls,
            [
                ("a", "read_file", "{\"file_path\":\"a.txt\"}"),
                ("b", "list_files", "{}")
            ]
        );
    }

    #[test]
    fn official_openai_generation_parameters_follow_documented_model_contracts() {
        let settings = Settings {
            provider: "openai".into(),
            api_url: "https://api.openai.com/v1".into(),
            ..Settings::default()
        };
        for model in [
            "o1",
            "o1-mini",
            "o3-mini",
            "o4-mini",
            "gpt-5",
            "gpt-5.1",
            "gpt-6-luna",
            "gpt-6-luna-2026-11-01",
            "gpt-6-sol",
            "gpt-6-astra",
            "gpt-6.1-sol",
        ] {
            let profile = Settings {
                model: model.into(),
                ..settings.clone()
            };
            let mut body = json!({});
            generation_options(&mut body, &profile, true, None, Some(16384)).unwrap();
            assert_eq!(body["max_completion_tokens"], 16384, "{model}");
            assert!(body.get("max_tokens").is_none());
            let needs_none = ["gpt-6-luna", "gpt-6-sol"]
                .iter()
                .any(|family| model_family(model, family));
            assert_eq!(
                body["reasoning_effort"],
                if needs_none {
                    json!("none")
                } else {
                    Value::Null
                },
                "{model}"
            );
        }
        let luna = Settings {
            model: "gpt-6-luna".into(),
            ..settings.clone()
        };
        let mut explicit = json!({});
        generation_options(&mut explicit, &luna, true, Some("high"), Some(16384)).unwrap();
        assert_eq!(
            explicit["reasoning_effort"], "high",
            "Explicit caller effort must never be silently overridden"
        );
        let mut no_tools = json!({});
        generation_options(&mut no_tools, &luna, false, None, None).unwrap();
        assert_eq!(
            no_tools,
            json!({}),
            "Text-only requests retain omitted provider defaults"
        );
        for model in [
            "gpt-4.1-mini",
            "gpt-4o",
            "gpt-50",
            "gpt-60",
            "o10",
            "custom-model",
        ] {
            let profile = Settings {
                model: model.into(),
                ..settings.clone()
            };
            let mut body = json!({});
            generation_options(&mut body, &profile, true, None, Some(1024)).unwrap();
            assert_eq!(
                body,
                json!({"max_tokens":1024}),
                "Legacy/unrecognized model {model}"
            );
        }
    }

    #[test]
    fn official_openai_generation_policy_preserves_custom_endpoints_and_ollama() {
        for endpoint in [
            "https://proxy.example/v1",
            "http://api.openai.com/v1",
            "https://api.openai.com:444/v1",
            "https://api.openai.com.example/v1",
            "https://example.com/api.openai.com/v1",
        ] {
            let settings = Settings {
                provider: "openai".into(),
                api_url: endpoint.into(),
                model: "gpt-6-luna".into(),
                ..Settings::default()
            };
            let mut body = json!({});
            generation_options(&mut body, &settings, true, None, Some(16384)).unwrap();
            assert_eq!(
                body,
                json!({"max_tokens":16384}),
                "Custom endpoint contract: {endpoint}"
            );
        }
        let settings = Settings {
            provider: "ollama".into(),
            api_url: "https://api.openai.com/v1".into(),
            model: "gpt-6-luna".into(),
            ..Settings::default()
        };
        let mut body = json!({});
        generation_options(&mut body, &settings, true, Some("none"), Some(16384)).unwrap();
        assert_eq!(body, json!({"options":{"num_predict":16384},"think":false}));
        assert_eq!(
            generation_options(&mut json!({}), &settings, true, Some("max"), None)
                .unwrap_err()
                .code,
            "UNSUPPORTED_EFFORT"
        );
    }

    fn deep_wire(ollama: bool, deltas: Vec<Value>) -> String {
        if ollama {
            deltas
                .into_iter()
                .map(|message| json!({"message":message,"done":false}).to_string() + "\n")
                .collect::<String>()
                + &json!({"message":{},"done":true,"done_reason":"stop"}).to_string()
                + "\n"
        } else {
            deltas
                .into_iter()
                .map(|delta| format!("data: {}\n\n", json!({"choices":[{"delta":delta}]})))
                .collect::<String>()
                + &format!(
                    "data: {}\n\ndata: [DONE]\n\n",
                    json!({"choices":[{"delta":{},"finish_reason":"stop"}]})
                )
        }
    }

    async fn deep_http_capture(
        ollama: bool,
        replies: Vec<String>,
        child: bool,
    ) -> (Vec<Value>, usize) {
        deep_http_capture_chunks(ollama, replies, child, 1).await
    }

    async fn deep_http_capture_chunks(
        ollama: bool,
        replies: Vec<String>,
        child: bool,
        chunk_size: usize,
    ) -> (Vec<Value>, usize) {
        deep_http_capture_display(ollama, replies, child, chunk_size, false).await
    }

    async fn deep_http_capture_display(
        ollama: bool,
        replies: Vec<String>,
        child: bool,
        chunk_size: usize,
        markdown_document: bool,
    ) -> (Vec<Value>, usize) {
        let mut overrides =
            json!({"allowedTools":if child {json!(["agent","structured_output"])}else{json!([])}});
        if markdown_document {
            overrides["markdownDocument"] = json!(true);
        }
        deep_http_capture_options(ollama, replies, chunk_size, overrides).await
    }

    /// `overrides` replaces individual request options of the common fixture profile.
    async fn deep_http_capture_options(
        ollama: bool,
        replies: Vec<String>,
        chunk_size: usize,
        overrides: Value,
    ) -> (Vec<Value>, usize) {
        let directory = tempfile::tempdir().unwrap();
        let state = crate::tests::test_state(directory.path());
        let observed = Arc::new(Mutex::new(0usize));
        let count = observed.clone();
        let replies = Arc::new(replies);
        let fixture = Router::new().route(
            if ollama {
                "/api/chat"
            } else {
                "/v1/chat/completions"
            },
            post(move |Json(_body): Json<Value>| {
                let mut count = count.lock().unwrap();
                let wire = replies[(*count).min(replies.len() - 1)].clone();
                *count += 1;
                async move {
                    // Split transport independently of UTF-8 and JSON token boundaries.
                    let pieces = wire
                        .as_bytes()
                        .chunks(chunk_size)
                        .map(|bytes| {
                            Ok::<_, std::convert::Infallible>(Bytes::copy_from_slice(bytes))
                        })
                        .collect::<Vec<_>>();
                    axum::response::Response::builder()
                        .header(
                            "content-type",
                            if ollama {
                                "application/x-ndjson"
                            } else if wire.starts_with('{') {
                                "application/json"
                            } else {
                                "text/event-stream"
                            },
                        )
                        .body(Body::from_stream(tokio_stream::iter(pieces)))
                        .unwrap()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            axum::serve(listener, fixture).await.unwrap();
        });
        let mut body = json!({"prompt":"Synthetic transport-language probe.","options":{
            "provider":if ollama {"ollama"}else{"openai"},"apiUrl":if ollama{base}else{format!("{base}/v1")},
            "apiKey":"synthetic-language-fixture-only","model":"deep-language","reasoningEffort":"none",
            "allowedTools":[],"mcpServers":{},"maxTurns":4,"timeoutMs":10000
        }});
        for (name, value) in overrides.as_object().unwrap() {
            body["options"][name] = value.clone();
        }
        let deadline =
            std::time::Duration::from_millis(body["options"]["timeoutMs"].as_u64().unwrap());
        let response = crate::router(state.clone())
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/chat")
                    .header("authorization", "Bearer host-secret")
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = tokio::time::timeout(
            deadline,
            axum::body::to_bytes(response.into_body(), 64 * 1024 * 1024),
        )
        .await
        .unwrap()
        .unwrap();
        task.abort();
        let text = String::from_utf8(bytes.to_vec()).unwrap();
        let frames = text
            .split("\n\n")
            .filter_map(|block| {
                block
                    .lines()
                    .find_map(|line| line.strip_prefix("data: "))
                    .and_then(|data| serde_json::from_str::<Value>(data).ok())
            })
            .collect::<Vec<_>>();
        assert!(!frames.is_empty());
        let done = &frames.last().unwrap()["data"];
        let id = Uuid::parse_str(done["sessionId"].as_str().unwrap()).unwrap();
        let stored =
            crate::sessions::Session::load(&directory.path().join("sessions"), id).unwrap();
        if done["status"] == "failed" {
            assert!(
                stored.messages.is_empty(),
                "Rejected output entered successful history"
            );
        }
        let calls = *observed.lock().unwrap();
        (frames, calls)
    }

    #[tokio::test]
    async fn fragmented_http_preserves_multilingual_deltas_and_json_literals() {
        for ollama in [false, true] {
            let expected = "정상 prefix ㊙日本語 α🈲 끝";
            let deltas = expected
                .chars()
                .map(|character| json!({"content":character.to_string()}))
                .collect();
            let (frames, calls) =
                deep_http_capture(ollama, vec![deep_wire(ollama, deltas)], false).await;
            assert_eq!(calls, 1);
            assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
            assert_eq!(frames.last().unwrap()["data"]["result"], expected);
            assert_eq!(streamed(&frames, false), expected);
            let value = json!({"summary":"정상값 CPU 80%, 오류율 0.2%","regex":"\\u4e2d","literal":"\\ud840\\udc00","stime":1794236400000u64,"booleans":[true,false]});
            let expected = value.to_string();
            let deltas = expected
                .chars()
                .map(|character| json!({"content":character.to_string()}))
                .collect();
            let wire = deep_wire(ollama, deltas);
            for wire in [
                wire.clone(),
                wire.replace('\n', "\r\n")
                    .trim_end_matches(['\r', '\n'])
                    .to_owned(),
            ] {
                let (frames, calls) = deep_http_capture(ollama, vec![wire], false).await;
                assert_eq!(calls, 1);
                assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
                assert_eq!(frames.last().unwrap()["data"]["result"], expected);
                assert_eq!(
                    serde_json::from_str::<Value>(
                        frames.last().unwrap()["data"]["result"].as_str().unwrap()
                    )
                    .unwrap(),
                    value
                );
            }
        }
    }

    #[tokio::test]
    async fn deep_language_child_decodes_structured_literals_exactly_once() {
        let value = json!({"regex":"\\u4e2d","nested":[{"literal":"\\ud840\\udc00"}],"stime":1794236400000u64});
        let tool = |name: &str, arguments: Value| json!({"tool_calls":[{"index":0,"id":"language-fixture","type":"function","function":{"name":name,"arguments":arguments.to_string()}}]});
        let replies = vec![
            deep_wire(
                false,
                vec![tool(
                    "agent",
                    json!({"prompt":"Return the fixture structured value.","read_only":true,"tools":["structured_output"]}),
                )],
            ),
            deep_wire(
                false,
                vec![tool("structured_output", json!({"value":value}))],
            ),
            deep_wire(false, vec![json!({"content":"처리 완료"})]),
        ];
        let (frames, calls) = deep_http_capture(false, replies, true).await;
        assert_eq!(calls, 3, "Structured validation caused a provider replay");
        let result = frames
            .iter()
            .filter(|frame| frame["type"] == "qwen" && frame["data"]["type"] == "user")
            .flat_map(|frame| frame["data"]["message"]["content"].as_array().unwrap())
            .find(|block| block["type"] == "tool_result")
            .unwrap();
        assert_eq!(
            result["is_error"], false,
            "Already-decoded ASCII source was rejected"
        );
        let child: Value = serde_json::from_str(result["content"].as_str().unwrap()).unwrap();
        assert_eq!(child["value"], value);
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
    }

    #[tokio::test]
    async fn deep_provider_line_fragmentation_probe() {
        let long = format!(
            "CPU=80; error=0.2; stime=1794236400000; {}",
            "a".repeat(48 * 1024)
        );
        let rows = (0..1000)
            .map(|index| format!("row{index} CPU=80 error=0.2; "))
            .collect::<Vec<_>>();
        let mixed_rows = (0..300)
            .map(|index| format!("확인 row{index} CPU=80 error=0.2; "))
            .collect::<Vec<_>>();
        for (name, text, deltas, chunk_size) in [
            (
                "one-byte-long-line",
                long.clone(),
                vec![json!({"content":long})],
                1,
            ),
            (
                "one-chunk-many-lines",
                rows.concat(),
                rows.into_iter()
                    .map(|text| json!({"content":text}))
                    .collect(),
                usize::MAX,
            ),
            (
                "mixed-pending-and-lines",
                mixed_rows.concat(),
                mixed_rows
                    .into_iter()
                    .map(|text| json!({"content":text}))
                    .collect(),
                127,
            ),
        ] {
            let wire = deep_wire(false, deltas);
            let bytes = wire.len();
            let started = Instant::now();
            let (frames, calls) =
                deep_http_capture_chunks(false, vec![wire], false, chunk_size).await;
            eprintln!(
                "provider parser probe {name}: wireBytes={bytes}, resultChars={}, elapsedMs={}",
                text.chars().count(),
                started.elapsed().as_millis()
            );
            assert_eq!(calls, 1);
            assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
            assert_eq!(frames.last().unwrap()["data"]["result"], text);
        }
    }

    /// One delta per chunk inside envelopes shaped like the public provider
    /// stream formats, instead of the minimal envelopes of `deep_wire`.
    fn realistic_wire(ollama: bool, deltas: Vec<Value>) -> String {
        if ollama {
            let frame = |message: Value, done: bool| {
                let mut frame = json!({"model":"gpt-oss:120b-cloud","created_at":"2026-11-11T08:00:00.123456789Z","message":message,"done":done});
                frame["message"]["role"] = json!("assistant");
                if done {
                    frame["done_reason"] = json!("stop");
                    frame["prompt_eval_count"] = json!(32);
                    frame["eval_count"] = json!(64);
                }
                frame.to_string() + "\n"
            };
            deltas
                .into_iter()
                .map(|message| frame(message, false))
                .collect::<String>()
                + &frame(json!({"content":""}), true)
        } else {
            let frame = |delta: Value, reason: Value| {
                format!(
                    "data: {}\n\n",
                    json!({"id":"chatcmpl-B1fixture0000000000000000000","object":"chat.completion.chunk","created":1794236400,"model":"gpt-4o-mini-2024-07-18","service_tier":"default","system_fingerprint":"fp_0123456789","choices":[{"index":0,"delta":delta,"logprobs":null,"finish_reason":reason}]})
                )
            };
            let tool = deltas.iter().any(|delta| delta.get("tool_calls").is_some());
            deltas
                .into_iter()
                .map(|delta| frame(delta, Value::Null))
                .collect::<String>()
                + &frame(json!({}), json!(if tool { "tool_calls" } else { "stop" }))
                + "data: [DONE]\n\n"
        }
    }

    fn output_limit_message(frames: &[Value]) -> Option<&str> {
        frames
            .iter()
            .find(|frame| frame["type"] == "error" && frame["data"]["code"] == "OUTPUT_LIMIT")
            .and_then(|frame| frame["data"]["message"].as_str())
    }

    #[tokio::test]
    async fn stream_framing_does_not_consume_the_model_output_budget() {
        // README example profile: OpenAI wire, maxOutputTokens 8192, one token per chunk.
        let text = " token".repeat(8192);
        let wire = realistic_wire(false, vec![json!({"content":" token"}); 8192]);
        assert!(wire.len() > MAX_PROVIDER_BYTES && text.len() < 64 * 1024);
        let (frames, calls) = deep_http_capture_options(
            false,
            vec![wire],
            8192,
            json!({"maxOutputTokens":8192,"timeoutMs":60000}),
        )
        .await;
        assert_eq!(calls, 1);
        assert_eq!(output_limit_message(&frames), None);
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        assert_eq!(frames.last().unwrap()["data"]["result"], text);

        let text = "확인 ".repeat(16000);
        let wire = realistic_wire(true, vec![json!({"content":"확인 "}); 16000]);
        assert!(wire.len() > MAX_PROVIDER_BYTES && text.len() < 128 * 1024);
        let (frames, calls) = deep_http_capture_options(
            true,
            vec![wire],
            8192,
            json!({"maxOutputTokens":131072,"timeoutMs":60000}),
        )
        .await;
        assert_eq!(calls, 1);
        assert_eq!(output_limit_message(&frames), None);
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        assert_eq!(frames.last().unwrap()["data"]["result"], text);
    }

    #[tokio::test]
    async fn tool_loop_reaches_default_turns_with_reasoning_on_both_wires() {
        // 28 tool turns plus the answer stay inside the default 30 model calls.
        for ollama in [false, true] {
            let field = if ollama {
                "thinking"
            } else {
                "reasoning_content"
            };
            let call = if ollama {
                json!({"content":"","tool_calls":[{"function":{"name":"list_files","arguments":{}}}]})
            } else {
                json!({"tool_calls":[{"index":0,"id":"call_fixture","type":"function","function":{"name":"list_files","arguments":"{}"}}]})
            };
            let mut turn = vec![json!({field:"검토 "}); 600];
            turn.push(call);
            let turn = realistic_wire(ollama, turn);
            let mut replies = vec![turn; 28];
            assert!(replies.iter().map(String::len).sum::<usize>() > MAX_PROVIDER_BYTES);
            replies.push(realistic_wire(ollama, vec![json!({"content":"처리 완료"})]));
            let (frames, calls) = deep_http_capture_options(
                ollama,
                replies,
                8192,
                json!({"allowedTools":["list_files"],"maxTurns":30,"timeoutMs":60000}),
            )
            .await;
            assert_eq!(output_limit_message(&frames), None);
            assert_eq!(calls, 29);
            assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
            assert_eq!(frames.last().unwrap()["data"]["result"], "처리 완료");
            let results = frames
                .iter()
                .filter(|frame| frame["type"] == "qwen" && frame["data"]["type"] == "user")
                .flat_map(|frame| frame["data"]["message"]["content"].as_array().unwrap())
                .filter(|block| block["type"] == "tool_result")
                .collect::<Vec<_>>();
            assert_eq!(results.len(), 28);
            assert!(results.iter().all(|block| block["is_error"] == false));
        }
    }

    #[tokio::test]
    async fn decoded_model_output_budget_spans_model_calls() {
        // Compact framing: the decoded payload itself, not the transport, is over budget.
        let (frames, calls) = deep_http_capture_options(
            false,
            vec![deep_wire(
                false,
                vec![json!({"content":"a".repeat(700 * 1024)}); 3],
            )],
            usize::MAX,
            json!({"timeoutMs":60000}),
        )
        .await;
        assert_eq!(calls, 1);
        assert_eq!(
            output_limit_message(&frames),
            Some("The model output of this request exceeded 2 MiB.")
        );
        // Neither response exceeds the budget alone: the second one is stopped
        // only when the reasoning and tool call of the first were charged before it.
        // (Alone it is refused later, by the separate persisted-context limit.)
        let last = deep_wire(true, vec![json!({"content":"a".repeat(1800 * 1024)})]);
        let (frames, calls) =
            deep_http_capture_options(true, vec![last.clone()], usize::MAX, json!({})).await;
        assert_eq!(calls, 1);
        assert_eq!(output_limit_message(&frames), None);
        let first = deep_wire(
            true,
            vec![
                json!({"thinking":"검토 ".repeat(50 * 1024)}),
                json!({"tool_calls":[{"function":{"name":"list_files","arguments":{}}}]}),
            ],
        );
        assert!(first.len() < MAX_PROVIDER_BYTES && last.len() < MAX_PROVIDER_BYTES);
        let (frames, calls) = deep_http_capture_options(
            true,
            vec![first, last],
            usize::MAX,
            json!({"allowedTools":["list_files"]}),
        )
        .await;
        assert_eq!(calls, 2);
        assert_eq!(frames.last().unwrap()["data"]["status"], "failed");
        assert_eq!(
            output_limit_message(&frames),
            Some("The model output of this request exceeded 2 MiB.")
        );
    }

    #[tokio::test]
    async fn buffered_provider_line_event_and_body_stay_bounded() {
        let oversized = Some("A provider stream line, event or JSON body exceeded 2 MiB.");
        let answer = deep_wire(false, vec![json!({"content":"처리 완료"})]);
        // An unterminated line, and one SSE event assembled from many small data lines.
        for padding in [
            format!(":{}", "x".repeat(MAX_PROVIDER_BYTES + 1)),
            format!("data: {}\n", "x".repeat(1023)).repeat(MAX_PROVIDER_BYTES / 1024 + 1),
        ] {
            let (frames, calls) = deep_http_capture_options(
                false,
                vec![format!("{padding}\n\n{answer}")],
                64 * 1024,
                json!({}),
            )
            .await;
            assert_eq!(calls, 1);
            assert_eq!(frames.last().unwrap()["data"]["status"], "failed");
            assert_eq!(output_limit_message(&frames), oversized);
        }
        // A non-streaming JSON body is buffered whole, so it has the same bound.
        for (padding, limited) in [(MAX_PROVIDER_BYTES, true), (1024, false)] {
            let body = json!({"choices":[{"message":{"role":"assistant","content":"처리 완료"},"finish_reason":"stop"}],"padding":"x".repeat(padding)});
            let (frames, calls) =
                deep_http_capture_options(false, vec![body.to_string()], 64 * 1024, json!({}))
                    .await;
            assert_eq!(calls, 1);
            if limited {
                assert_eq!(output_limit_message(&frames), oversized);
            } else {
                assert_eq!(frames.last().unwrap()["data"]["result"], "처리 완료");
            }
        }
        // The same padding below the bound is ignored framing.
        let (frames, _) = deep_http_capture_options(
            false,
            vec![format!(
                ":{}\n\n{answer}",
                "x".repeat(MAX_PROVIDER_BYTES - 1024)
            )],
            64 * 1024,
            json!({}),
        )
        .await;
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        assert_eq!(frames.last().unwrap()["data"]["result"], "처리 완료");
    }

    fn streamed(frames: &[Value], thinking: bool) -> String {
        frames
            .iter()
            .filter_map(|frame| {
                frame["data"]["event"]["delta"][if thinking { "thinking" } else { "text" }].as_str()
            })
            .collect()
    }

    #[tokio::test]
    async fn markdown_entities_and_fenced_documents_preserve_each_delta() {
        let source = "안내\n\n```text\n# 日本語 &#x4e2d; &alpha;\n```\n끝";
        let chunks: Vec<_> = source.chars().map(|c| c.to_string()).collect();
        for ollama in [false, true] {
            for document_mode in [false, true] {
                let deltas = chunks
                    .iter()
                    .map(|chunk| json!({"content":chunk}))
                    .collect();
                let (frames, calls) = deep_http_capture_display(
                    ollama,
                    vec![deep_wire(ollama, deltas)],
                    false,
                    1,
                    document_mode,
                )
                .await;
                assert_eq!(calls, 1);
                assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
                assert_eq!(frames.last().unwrap()["data"]["result"], source);
                let streamed: Vec<_> = frames
                    .iter()
                    .filter_map(|frame| frame["data"]["event"]["delta"]["text"].as_str())
                    .collect();
                assert_eq!(streamed, chunks);
            }
        }
    }

    #[tokio::test]
    async fn multilingual_thinking_and_final_text_keep_their_own_channels() {
        let thoughts = "검토 &amp; 中 α";
        let answer = "한국어와 日本語 정상 결과";
        for ollama in [false, true] {
            let field = if ollama {
                "thinking"
            } else {
                "reasoning_content"
            };
            let mut deltas: Vec<_> = thoughts
                .chars()
                .map(|c| json!({field:c.to_string()}))
                .collect();
            deltas.push(json!({"content":answer}));
            let (frames, calls) =
                deep_http_capture(ollama, vec![deep_wire(ollama, deltas)], false).await;
            assert_eq!(calls, 1);
            assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
            assert_eq!(frames.last().unwrap()["data"]["result"], answer);
            assert_eq!(streamed(&frames, true), thoughts);
            assert_eq!(streamed(&frames, false), answer);
        }
    }

    #[tokio::test]
    async fn markdown_streams_large_utf8_deltas_in_bounded_frames() {
        let prefix = "먼저 확인합니다.\n\n";
        let suffix = "CPU 80% &amp; 한글 오류율 0.2%; 1794236400000\n".repeat(1500);
        let original = format!("{prefix}{suffix}");
        let (frames, calls) = deep_http_capture_display(
            false,
            vec![deep_wire(
                false,
                vec![json!({"content":prefix}), json!({"content":suffix})],
            )],
            false,
            127,
            false,
        )
        .await;
        assert_eq!(calls, 1);
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        assert_eq!(frames.last().unwrap()["data"]["result"], original);
        assert_eq!(streamed(&frames, false), original);
        let deltas = frames
            .iter()
            .filter_map(|frame| frame["data"]["event"]["delta"]["text"].as_str())
            .collect::<Vec<_>>();
        assert!(deltas.len() > 2);
        assert!(deltas.iter().all(|delta| delta.len() <= 16 * 1024));
    }
}
