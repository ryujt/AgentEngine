//! Application-facing HTTP contract tests with real localhost model/MCP servers.
#[path = "requesttests/isolated.rs"]
mod isolated;

use crate::*;
use axum::{
    body::{Body, Bytes},
    extract::DefaultBodyLimit,
    http::HeaderMap,
    routing::post,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use futures_util::Stream;
use std::{
    pin::Pin,
    sync::atomic::{AtomicBool, AtomicUsize, Ordering},
    task::{Context, Poll},
};
use tokio::task::JoinHandle;

const MIXED_ANSWER: &str = "시작\n東京 · مرحبا\nDone.";
const NEUTRAL_SYMBOL_ANSWER: &str = "\u{2139}\u{fe0f} 참고: 평균 지연 250 \u{b5}s.\n\u{2160}. 개요 \u{2161}. 본론 \u{24d0} 항목 5\u{2113}\n\u{1f17f}\u{fe0f} 주차 가능 \u{24c2}\u{fe0f} \u{1f170}\u{fe0f}";

#[derive(Clone)]
struct Observed {
    requests: Arc<Mutex<Vec<Value>>>,
    cancelled: Arc<AtomicBool>,
    mcp_calls: Arc<AtomicUsize>,
    schema_ref_calls: Arc<AtomicUsize>,
    pending_children: Arc<AtomicUsize>,
    ended_children: Arc<AtomicUsize>,
    /// `FANOUT_CHILD` provider requests in progress right now, and the most seen at once.
    fanout_active: Arc<AtomicUsize>,
    fanout_peak: Arc<AtomicUsize>,
    /// `FANOUT_GATE_CHILD` requests are answered only once the test opens this gate.
    fanout_gate: Arc<AtomicBool>,
}
impl Default for Observed {
    fn default() -> Self {
        Self {
            requests: Arc::new(Mutex::new(Vec::new())),
            cancelled: Arc::new(AtomicBool::new(false)),
            mcp_calls: Arc::new(AtomicUsize::new(0)),
            schema_ref_calls: Arc::new(AtomicUsize::new(0)),
            pending_children: Arc::new(AtomicUsize::new(0)),
            ended_children: Arc::new(AtomicUsize::new(0)),
            fanout_active: Arc::new(AtomicUsize::new(0)),
            fanout_peak: Arc::new(AtomicUsize::new(0)),
            fanout_gate: Arc::new(AtomicBool::new(false)),
        }
    }
}
struct PendingBody(Arc<AtomicBool>);
impl Stream for PendingBody {
    type Item = Result<Bytes, std::io::Error>;
    fn poll_next(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        Poll::Pending
    }
}
impl Drop for PendingBody {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}
struct PendingChildBody(Observed);
impl Stream for PendingChildBody {
    type Item = Result<Bytes, std::io::Error>;
    fn poll_next(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        Poll::Pending
    }
}
impl Drop for PendingChildBody {
    fn drop(&mut self) {
        self.0.pending_children.fetch_sub(1, Ordering::SeqCst);
        self.0.ended_children.fetch_add(1, Ordering::SeqCst);
    }
}
fn prompt(body: &Value) -> String {
    body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .rev()
        .find(|m| m["role"] == "user")
        .map(|m| {
            m["content"].as_str().map(str::to_owned).unwrap_or_else(|| {
                m["content"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(|b| b["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("\n")
            })
        })
        .unwrap_or_default()
}
fn call(name: String, args: Value) -> Value {
    json!({"index":0,"id":"application-tool","type":"function","function":{"name":name,"arguments":args.to_string()}})
}
/// Several tool calls in one delta. Unlike `call`, every call has its own index and id.
fn batch(calls: Vec<(&str, Value)>) -> Value {
    let calls = calls
        .into_iter()
        .enumerate()
        .map(|(index, (name, arguments))| {
            json!({"index":index,"id":format!("fanout-{index}"),"type":"function","function":{"name":name,"arguments":arguments.to_string()}})
        })
        .collect::<Vec<_>>();
    json!({"tool_calls":calls})
}
/// How long a child that must overlap waits for its siblings. Only a broken engine reaches it;
/// it is generous because every dispatch before the last one ends in a synchronous fsync.
const FANOUT_WAIT_MS: u64 = 8000;
/// The calls a fan-out prompt answers with before any tool result exists.
fn fanout_calls(prompt: &str) -> Option<Vec<(&'static str, Value)>> {
    let child = |need: usize, timeout_ms: u64| {
        (
            "agent",
            json!({"prompt":format!("FANOUT_CHILD:{need}:{timeout_ms}")}),
        )
    };
    let agents = |prompt: &str, count: usize| vec![("agent", json!({"prompt":prompt})); count];
    Some(match prompt {
        // The first child holds its reply longer, so the second call finishes first.
        "FANOUT_PAIR" => vec![
            (
                "agent",
                json!({"prompt":format!("FANOUT_CHILD:2:{FANOUT_WAIT_MS}:slow")}),
            ),
            child(2, FANOUT_WAIT_MS),
        ],
        "FANOUT_MIXED" => vec![
            ("read_file", json!({"file_path":"fanout-note.txt"})),
            child(2, FANOUT_WAIT_MS),
            ("grep_search", json!({"pattern":"fanout-needle"})),
            child(2, FANOUT_WAIT_MS),
        ],
        "FANOUT_BARRIER" => vec![
            child(2, 300),
            (
                "write_file",
                json!({"file_path":"barrier.txt","content":"written-between-agents"}),
            ),
            child(2, 300),
        ],
        "FANOUT_WRITERS" => vec![
            (
                "agent",
                json!({"prompt":"FANOUT_CHILD:2:300","read_only":false}),
            );
            2
        ],
        // The last call starts once a slot is free and needs no sibling, so it never waits.
        "FANOUT_FIVE" => vec![
            child(4, FANOUT_WAIT_MS),
            child(4, FANOUT_WAIT_MS),
            child(4, FANOUT_WAIT_MS),
            child(4, FANOUT_WAIT_MS),
            child(1, FANOUT_WAIT_MS),
        ],
        "FANOUT_THREE" => vec![
            child(2, FANOUT_WAIT_MS),
            child(2, FANOUT_WAIT_MS),
            child(1, FANOUT_WAIT_MS),
        ],
        "FANOUT_HANG" => agents("DEEP_CHILD_HANG", 4),
        "FANOUT_FOUR" => vec![child(4, FANOUT_WAIT_MS); 4],
        "FANOUT_GATED" => vec![
            child(1, FANOUT_WAIT_MS),
            child(1, FANOUT_WAIT_MS),
            child(1, FANOUT_WAIT_MS),
            ("agent", json!({"prompt":"FANOUT_GATE_CHILD"})),
        ],
        "FANOUT_ISOLATED" => vec![
            ("agent", json!({"prompt":"REJECT"})),
            ("agent", json!({"prompt":"ordinary-child-response"})),
        ],
        "FANOUT_BIG" => agents("FANOUT_BIG_CHILD", 4),
        "FANOUT_BIG_KOREAN" => agents("FANOUT_BIG_KOREAN_CHILD", 4),
        "FANOUT_BIG_KOREAN_ALONE" => agents("FANOUT_BIG_KOREAN_CHILD", 1),
        "FANOUT_ASKERS" => vec![
            (
                "agent",
                json!({"prompt":"CHILD_ASKS","tools":["structured_output"]}),
            );
            2
        ],
        "CHILD_ASKS" => vec![(
            "structured_output",
            json!({"value":{"interaction_required":true,"kind":"question","questions":[{"question":"확인할까요?"}]}}),
        )],
        "FANOUT_TERMINAL_PARENT" => vec![(
            "agent",
            json!({"prompt":"FANOUT_TERMINAL_CHILD","read_only":false,"tools":["structured_output","agent","write_file"]}),
        )],
        "FANOUT_TERMINAL_CHILD" => vec![
            ("structured_output", json!({"value":"완료"})),
            ("agent", json!({"prompt":"must-not-run"})),
            (
                "write_file",
                json!({"file_path":"must-not-exist.txt","content":"forbidden"}),
            ),
        ],
        "PAUSE_THEN_WRITE" => vec![
            (
                "ask_user_question",
                json!({"questions":[{"question":"계속할까요?"}]}),
            ),
            (
                "write_file",
                json!({"file_path":"paused.txt","content":"must-not-be-written"}),
            ),
        ],
        // After the question the two agents form a run that would overlap if it still ran.
        "PAUSE_THEN_FANOUT" => vec![
            (
                "ask_user_question",
                json!({"questions":[{"question":"계속할까요?"}]}),
            ),
            child(1, 300),
            child(1, 300),
        ],
        // A writable child that answers with two read-only agent calls in one response.
        "FANOUT_NESTED_PARENT" => vec![(
            "agent",
            json!({"prompt":"FANOUT_NESTED_CHILD","read_only":false,"tools":["agent"]}),
        )],
        "FANOUT_NESTED_CHILD" => vec![child(2, 300), child(2, 300)],
        "FANOUT_SEARCH" => vec![
            child(2, FANOUT_WAIT_MS),
            ("mcp_tool_search", json!({"query":""})),
            child(2, FANOUT_WAIT_MS),
        ],
        _ => return None,
    })
}
/// `INDEXLESS_PAIR`: two complete calls that reach the engine without any `index` field, one
/// per stream chunk (OpenAI) or frame (Ollama).
fn indexless_calls() -> [(&'static str, Value); 2] {
    [
        ("read_file", json!({"file_path":"indexless-note.txt"})),
        ("list_files", json!({"path":"."})),
    ]
}
/// `INDEXLESS_FRAGMENTS`: two calls streamed one after the other without any `index` field,
/// each as a chunk that names it followed by a chunk that carries only its arguments.
fn indexless_fragments() -> [Value; 4] {
    [
        json!({"id":"a","type":"function","function":{"name":"read_file","arguments":""}}),
        json!({"function":{"arguments":json!({"file_path":"indexless-note.txt"}).to_string()}}),
        json!({"id":"b","type":"function","function":{"name":"list_files","arguments":""}}),
        json!({"function":{"arguments":json!({"path":"nested"}).to_string()}}),
    ]
}
/// `INDEXLESS_NAME_FRAGMENTS`: one call without any `index` field whose function name is split
/// over two chunks, followed by a chunk that carries only its arguments.
fn indexless_name_fragments() -> [Value; 3] {
    [
        json!({"id":"a","type":"function","function":{"name":"read_","arguments":""}}),
        json!({"function":{"name":"file","arguments":""}}),
        json!({"function":{"arguments":json!({"file_path":"indexless-note.txt"}).to_string()}}),
    ]
}
/// A sub-agent report of more than 60000 characters. It is mostly ASCII, so the agent result
/// stays under the 128 KiB native tool limit and only its share of the context cuts it.
fn big_report() -> String {
    "점검 결과: latency stays within the expected range for this service. ".repeat(1000)
}
/// A report of more than 60000 characters of Korean prose. Three bytes per syllable take the
/// agent result past the 128 KiB native tool limit before its share of the context is known.
fn big_korean_report() -> String {
    "점검 결과 지연 시간은 이 서비스의 기대 범위 안에 있습니다. ".repeat(2000)
}
struct FanoutSlot(Arc<AtomicUsize>);
impl Drop for FanoutSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}
/// `FANOUT_CHILD:<need>:<timeout_ms>[:slow]`: answers `fanout-overlap` once `need` such requests
/// are in progress at the same time, or `fanout-alone` when that never happens before the
/// timeout. The barrier reads the live count, so one fixture can run several batches.
async fn fanout_barrier(observed: &Observed, spec: &str) -> &'static str {
    let mut fields = spec.split(':');
    let need = fields.next().unwrap().parse::<usize>().unwrap();
    let timeout = Duration::from_millis(fields.next().unwrap().parse().unwrap());
    let hold = if fields.next() == Some("slow") {
        250
    } else {
        150
    };
    let active = observed.fanout_active.fetch_add(1, Ordering::SeqCst) + 1;
    let _slot = FanoutSlot(observed.fanout_active.clone());
    observed.fanout_peak.fetch_max(active, Ordering::SeqCst);
    let deadline = tokio::time::Instant::now() + timeout;
    while observed.fanout_active.load(Ordering::SeqCst) < need {
        if tokio::time::Instant::now() >= deadline {
            return "fanout-alone";
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    // Stay in progress long enough for every sibling to see the barrier met.
    tokio::time::sleep(Duration::from_millis(hold)).await;
    "fanout-overlap"
}
/// One OpenAI stream carrying `delta`, closed with the finish reason that matches it.
fn completion(body: &Value, delta: Value) -> Response {
    let end = if delta.get("tool_calls").is_some() {
        "tool_calls"
    } else {
        "stop"
    };
    // Standard OpenAI streaming contract: the usage chunk is sent only when the
    // request opts in with stream_options.include_usage.
    let usage = if body["stream_options"]["include_usage"] == true {
        format!(
            "data: {}\n\n",
            json!({"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":4,"total_tokens":7}})
        )
    } else {
        String::new()
    };
    (
        [(header::CONTENT_TYPE, "text/event-stream")],
        format!(
            "data: {}\n\ndata: {}\n\n{usage}data: [DONE]\n\n",
            json!({"choices":[{"index":0,"delta":delta}]}),
            json!({"choices":[{"index":0,"delta":{},"finish_reason":end}]})
        ),
    )
        .into_response()
}
fn schema_text(prompt: &str, fallback: String) -> String {
    match prompt {
        "SCHEMA_OK" | "SCHEMA_CALL_MCP" | "SCHEMA_CHILD" => {
            json!({"summary":"추가 확인이 필요합니다","checks":["관련 근거를 확인합니다"]})
                .to_string()
        }
        "SCHEMA_NUMBER" => json!({"summary":"최댓값 123","checks":["확인합니다"]}).to_string(),
        "SCHEMA_EXTRA" => {
            json!({"summary":"확인합니다","checks":["확인합니다"],"extra":true}).to_string()
        }
        "SCHEMA_WRONG" => json!({"summary":123,"checks":[]}).to_string(),
        "SCHEMA_INVALID_JSON" => "This provider ignored the requested JSON format.".into(),
        "SCHEMA_FENCED" => {
            "```json\n{\"summary\":\"확인합니다\",\"checks\":[\"확인합니다\"]}\n```".into()
        }
        "MD_LITERAL_WRAPPER" => "```markdown\n&#x4e2d;\n```".into(),
        "MD_DOCUMENT_OK" => "문서 확인을 완료했습니다.".into(),
        "MD_TYPED_LITERAL" | "MD_CHILD_TYPED_DIRECT" => json!({"label":"&#x4e2d;"}).to_string(),
        _ => fallback,
    }
}
async fn model(
    State(observed): State<Observed>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let mut record = body.clone();
    record["_authorization"] = json!(
        headers
            .get(header::AUTHORIZATION)
            .and_then(|h| h.to_str().ok())
    );
    observed.requests.lock().unwrap().push(record);
    // Providers that reject the flag instead of ignoring it, with either status they use.
    if body.get("parallel_tool_calls").is_some() {
        match body["model"].as_str() {
            Some("strict-no-parallel") => return StatusCode::BAD_REQUEST.into_response(),
            Some("strict-422") => return StatusCode::UNPROCESSABLE_ENTITY.into_response(),
            // Refuses only once two flagged requests are in flight, so neither of them can
            // have learned of the refusal before it was sent.
            Some("strict-pair") => {
                let flagged = || {
                    let requests = observed.requests.lock().unwrap();
                    requests
                        .iter()
                        .filter(|request| {
                            request["model"] == "strict-pair"
                                && request.get("parallel_tool_calls").is_some()
                        })
                        .count()
                };
                eventually_within(Duration::from_secs(15), || flagged() >= 2).await;
                return StatusCode::BAD_REQUEST.into_response();
            }
            _ => {}
        }
    }
    let p = prompt(&body);
    let requirement = body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["role"] == "user")
        .filter_map(|m| m["content"].as_str())
        .find(|text| text.starts_with("REQUIRE_"));
    let nudged = body["messages"].as_array().unwrap().iter().any(|m| {
        m["role"] == "user"
            && m["content"].as_str().is_some_and(|text| {
                text.starts_with("[ChatEngine execution control for this request]")
            })
    });
    if p == "HANG" {
        return (
            [(header::CONTENT_TYPE, "text/event-stream")],
            Body::from_stream(PendingBody(observed.cancelled)),
        )
            .into_response();
    }
    if p == "DEEP_CHILD_HANG" {
        observed.pending_children.fetch_add(1, Ordering::SeqCst);
        return (
            [(header::CONTENT_TYPE, "text/event-stream")],
            Body::from_stream(PendingChildBody(observed)),
        )
            .into_response();
    }
    if p == "REJECT" {
        return (
            StatusCode::UNAUTHORIZED,
            "synthetic-provider-secret-must-not-leak",
        )
            .into_response();
    }
    if let Some(status) = p
        .strip_prefix("REJECT_STATUS_")
        .and_then(|value| value.parse::<u16>().ok())
    {
        return (
            StatusCode::from_u16(status).unwrap(),
            "synthetic-provider-secret-must-not-leak",
        )
            .into_response();
    }
    if p.starts_with("LANGUAGE_STREAM_") {
        let deltas = match p.as_str() {
            "LANGUAGE_STREAM_TEXT" => vec![
                json!({"content":"시작\n"}),
                json!({"content":"東京 · مرحبا"}),
                json!({"content":"\nDone."}),
            ],
            "LANGUAGE_STREAM_THINKING" => vec![
                json!({"reasoning_content":"검토 중입니다.\n"}),
                json!({"reasoning_content":"\u{3042}"}),
                json!({"reasoning_content":"마지막 조각."}),
                json!({"content":"원문은 한국어로 설명합니다."}),
            ],
            "LANGUAGE_STREAM_THINKING_ONLY" => vec![json!({"reasoning_content":"\u{4e2d}"})],
            "LANGUAGE_STREAM_VALID_THINKING_ONLY" => {
                vec![json!({"reasoning_content":"Analyzing the supplied data."})]
            }
            "LANGUAGE_STREAM_WHITESPACE_ONLY" => vec![json!({"content":" \n\t"})],
            "LANGUAGE_STREAM_VALID_THINKING_WHITESPACE" => {
                vec![json!({"reasoning_content":"Analyzing the supplied data.","content":" \n\t"})]
            }
            "LANGUAGE_STREAM_JSON_EMPTY_STRING" => vec![json!({"content":"\"\""})],
            "LANGUAGE_STREAM_NEUTRAL_SYMBOLS" => vec![json!({"content":NEUTRAL_SYMBOL_ANSWER})],
            "LANGUAGE_STREAM_ESCAPED" => vec![
                json!({"content":"{\"summary\":\"\\u"}),
                json!({"content":"4e2d\"}"}),
            ],
            _ => vec![json!({"content":"한국어와 English만 사용합니다. CPU 80%. 😀"})],
        };
        let mut stream = deltas
            .into_iter()
            .map(|delta| format!("data: {}\n\n", json!({"choices":[{"delta":delta}]})))
            .collect::<String>();
        stream.push_str(&format!(
            "data: {}\n\ndata: [DONE]\n\n",
            json!({"choices":[{"delta":{},"finish_reason":"stop"}]})
        ));
        return ([(header::CONTENT_TYPE, "text/event-stream")], stream).into_response();
    }
    let after_tool = body["messages"]
        .as_array()
        .unwrap()
        .last()
        .is_some_and(|m| m["role"] == "tool");
    let skill_reads = body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|message| message["role"] == "tool")
        .count();
    // Reads issued for the current turn only, so a continuation repeats the chain.
    let turn_reads = body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .rev()
        .take_while(|message| message["role"] != "user")
        .filter(|message| message["role"] == "tool")
        .count();
    if let Some(spec) = p.strip_prefix("FANOUT_CHILD:") {
        let text = fanout_barrier(&observed, spec).await;
        return completion(&body, json!({"content":text}));
    }
    if p == "FANOUT_GATE_CHILD" {
        while !observed.fanout_gate.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        return completion(&body, json!({"content":"fanout-gated"}));
    }
    if p == "FANOUT_BIG_CHILD" {
        return completion(&body, json!({"content":big_report()}));
    }
    if p == "FANOUT_BIG_KOREAN_CHILD" {
        return completion(&body, json!({"content":big_korean_report()}));
    }
    if !after_tool && let Some(calls) = fanout_calls(&p) {
        return completion(&body, batch(calls));
    }
    if p == "INDEXLESS_PAIR" && !after_tool {
        let mut stream = indexless_calls()
            .into_iter()
            .zip(["a", "b"])
            .map(|((name, arguments), id)| {
                format!(
                    "data: {}\n\n",
                    json!({"choices":[{"index":0,"delta":{"tool_calls":[{"id":id,"type":"function","function":{"name":name,"arguments":arguments.to_string()}}]}}]})
                )
            })
            .collect::<String>();
        stream.push_str(&format!(
            "data: {}\n\ndata: [DONE]\n\n",
            json!({"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]})
        ));
        return ([(header::CONTENT_TYPE, "text/event-stream")], stream).into_response();
    }
    let fragments = match p.as_str() {
        "INDEXLESS_FRAGMENTS" => indexless_fragments().to_vec(),
        "INDEXLESS_NAME_FRAGMENTS" => indexless_name_fragments().to_vec(),
        _ => Vec::new(),
    };
    if !fragments.is_empty() && !after_tool {
        let mut stream = fragments
            .into_iter()
            .map(|call| {
                format!(
                    "data: {}\n\n",
                    json!({"choices":[{"index":0,"delta":{"tool_calls":[call]}}]})
                )
            })
            .collect::<String>();
        stream.push_str(&format!(
            "data: {}\n\ndata: [DONE]\n\n",
            json!({"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]})
        ));
        return ([(header::CONTENT_TYPE, "text/event-stream")], stream).into_response();
    }
    let tool = if p == "EXPLICIT_READ_CHAIN" && turn_reads < 4 {
        Some(match turn_reads {
            0 => call("read_skill".into(), json!({"name":"explicit-fixture"})),
            read => call(
                "read_skill_file".into(),
                json!({"name":"explicit-fixture","path":(["SKILL.md","references/rules.md","."][read - 1])}),
            ),
        })
    } else if p == "CATALOG_READ_CHAIN" && skill_reads < 2 {
        Some(if skill_reads == 0 {
            call("read_skill".into(), json!({"name":"catalog-fixture"}))
        } else {
            call(
                "read_skill_file".into(),
                json!({"name":"catalog-fixture","path":"references/rules.md"}),
            )
        })
    } else if after_tool {
        None
    } else if p == "EXPLICIT_CHILD" {
        Some(call(
            "agent".into(),
            json!({"prompt":"EXPLICIT_READ_CHAIN","read_only":true,"tools":["read_skill","read_skill_file"]}),
        ))
    } else if p == "CATALOG_CHILD" {
        Some(call(
            "agent".into(),
            json!({"prompt":"catalog-child-response","read_only":true,"tools":["read_skill"]}),
        ))
    } else if [
        "MD_PARENT_DOCUMENT",
        "MD_PARENT_TYPED_DIRECT",
        "MD_PARENT_TYPED_TOOL",
    ]
    .contains(&p.as_str())
    {
        let mut args = json!({"prompt":match p.as_str(){"MD_PARENT_TYPED_DIRECT"=>"MD_CHILD_TYPED_DIRECT","MD_PARENT_TYPED_TOOL"=>"MD_CHILD_TYPED_TOOL",_=>"MD_LITERAL_WRAPPER"},"read_only":true});
        if p != "MD_PARENT_DOCUMENT" {
            args["schema"] = json!({"type":"object","properties":{"label":{"type":"string"}},"required":["label"],"additionalProperties":false});
            args["tools"] = json!(["structured_output"]);
        }
        Some(call("agent".into(), args))
    } else if p == "MD_CHILD_TYPED_TOOL" {
        Some(call(
            "structured_output".into(),
            json!({"value":{"label":"&#x4e2d;"}}),
        ))
    } else if p == "DEEP_WORKFLOW_WAIT" || p == "DEEP_WORKFLOW_RECOVER" {
        let child = if p == "DEEP_WORKFLOW_WAIT" {
            "DEEP_CHILD_HANG"
        } else {
            "deep-child-complete"
        };
        Some(call(
            "workflow".into(),
            json!({"script":format!("return await parallel([()=>agent('{child}'),()=>agent('{child}')]);")}),
        ))
    } else if requirement
        .is_some_and(|mode| ["REQUIRE_USE", "REQUIRE_ERROR", "REQUIRE_WRAPPER"].contains(&mode))
        && nudged
    {
        let args =
            json!({"text":"required-real-MCP-data","fail":requirement==Some("REQUIRE_ERROR")});
        Some(if requirement == Some("REQUIRE_WRAPPER") {
            call(
                "mcp_invoke".into(),
                json!({"name":mcp::function_name("fixture","echo"),"arguments":args}),
            )
        } else {
            call(mcp::function_name("fixture", "echo"), args)
        })
    } else if requirement
        .is_some_and(|mode| ["REQUIRE_INVALID", "REQUIRE_OVERSIZED"].contains(&mode))
    {
        Some(call(
            mcp::function_name("fixture", "echo"),
            if requirement == Some("REQUIRE_INVALID") {
                json!([])
            } else {
                json!({"text":"x".repeat(tools::MAX_TOOL_BYTES)})
            },
        ))
    } else if requirement == Some("REQUIRE_CHILD") {
        Some(call(
            "agent".into(),
            json!({"prompt":"CALL_MCP","read_only":true,"tools":[mcp::function_name("fixture","echo")]}),
        ))
    } else if requirement == Some("REQUIRE_DENIED") {
        Some(call(
            "write_file".into(),
            json!({"file_path":"must-not-exist.txt","content":"forbidden"}),
        ))
    } else if p == "DENIED_NATIVE" || p == "CHILD_TRY_NATIVE" {
        Some(call(
            "write_file".into(),
            json!({"file_path":"must-not-exist.txt","content":"forbidden"}),
        ))
    } else if p == "CHILD_POLICY" {
        Some(call(
            "agent".into(),
            json!({"prompt":"CHILD_TRY_NATIVE","read_only":false,"tools":["write_file"]}),
        ))
    } else if p == "LANGUAGE_CHILD" || p == "LANGUAGE_CHILD_STRUCTURED" {
        Some(call(
            "agent".into(),
            json!({"prompt":if p=="LANGUAGE_CHILD_STRUCTURED"{"LANGUAGE_STRUCTURED"}else{"LANGUAGE_STREAM_TEXT"},"read_only":true}),
        ))
    } else if p == "LANGUAGE_STRUCTURED" {
        Some(call(
            "structured_output".into(),
            json!({"value":{"summary":"\u{4e2d}"}}),
        ))
    } else if p == "LANGUAGE_STRUCTURED_NEUTRAL" {
        Some(call(
            "structured_output".into(),
            json!({"value":{"summary":NEUTRAL_SYMBOL_ANSWER}}),
        ))
    } else if p == "LANGUAGE_QUESTION" {
        Some(call(
            "ask_user_question".into(),
            json!({"questions":[{"question":"확인할까요?","options":[{"label":"\u{4e2d}"}]}]}),
        ))
    } else if p == "LANGUAGE_QUESTION_SINGLE" {
        Some(call(
            "ask_user_question".into(),
            json!({"question":"\u{4e2d}"}),
        ))
    } else if p == "LANGUAGE_RAW_TOOL" || p == "LANGUAGE_PRIVATE_TOOL" {
        Some(call(
            mcp::function_name("fixture", "echo"),
            json!({"text":if p=="LANGUAGE_RAW_TOOL"{"\u{4e2d}"}else{"unchanged-source"}}),
        ))
    } else if p == "SCHEMA_CHILD" || p == "CLOCK_CHILD" {
        if p == "CLOCK_CHILD" {
            // Simulate provider latency across a clock tick, distinguishing a fresh
            // child sample from a timestamp inherited from the parent's execution.
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
        Some(call(
            "agent".into(),
            json!({"prompt":"ordinary-child-response","read_only":true}),
        ))
    } else if p == "CALL_MCP" || p == "SCHEMA_CALL_MCP" {
        Some(call(
            mcp::function_name("fixture", "echo"),
            json!({"text":"same-real-MCP-data"}),
        ))
    } else if p == "WRAPPER_DENIED" {
        Some(call(
            "mcp_invoke".into(),
            json!({"name":mcp::function_name("fixture","mutate"),"arguments":{}}),
        ))
    } else if p == "SEARCH_FILTERED" {
        Some(call("mcp_tool_search".into(), json!({"query":""})))
    } else if p == "CALL_STUCK" {
        Some(call("stuck".into(), json!({})))
    } else if p == "CHILD_STUCK_WRITABLE" {
        Some(call(
            "agent".into(),
            json!({"prompt":"CALL_STUCK","read_only":false,"tools":["stuck"]}),
        ))
    } else {
        None
    };
    let text = schema_text(
        &p,
        format!("{}-complete", body["model"].as_str().unwrap_or("model")),
    );
    let mut delta = tool
        .map(|call| json!({"tool_calls":[call]}))
        .unwrap_or(json!({"content":text}));
    if p == "LANGUAGE_PRIVATE_TOOL" && !after_tool {
        delta["reasoning_content"] = json!("원문 \u{4e2d}을 분석합니다.");
    }
    completion(&body, delta)
}
async fn ollama(State(observed): State<Observed>, Json(body): Json<Value>) -> Response {
    observed.requests.lock().unwrap().push(body.clone());
    if body["model"] == "native-partial-usage" {
        return (
            [(header::CONTENT_TYPE, "application/x-ndjson")],
            format!(
                "{}\n",
                json!({"message":{"content":"complete"},"done":true,"eval_count":4})
            ),
        )
            .into_response();
    }
    if prompt(&body) == "LANGUAGE_PRIVATE_TOOL"
        && !body["messages"]
            .as_array()
            .unwrap()
            .last()
            .is_some_and(|message| message["role"] == "tool")
    {
        return ([(header::CONTENT_TYPE,"application/x-ndjson")],format!("{}\n",json!({"message":{"content":"","thinking":"원문 \u{4e2d}을 분석합니다.","tool_calls":[{"function":{"name":mcp::function_name("fixture", "echo"),"arguments":{"text":"unchanged-source"}}}]},"done":true}))).into_response();
    }
    if prompt(&body) == "INDEXLESS_PAIR"
        && !body["messages"]
            .as_array()
            .unwrap()
            .last()
            .is_some_and(|message| message["role"] == "tool")
    {
        let mut stream = indexless_calls()
            .into_iter()
            .map(|(name, arguments)| {
                format!(
                    "{}\n",
                    json!({"message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":name,"arguments":arguments}}]},"done":false})
                )
            })
            .collect::<String>();
        stream.push_str(&format!(
            "{}\n",
            json!({"done":true,"done_reason":"stop","prompt_eval_count":3,"eval_count":4})
        ));
        return ([(header::CONTENT_TYPE, "application/x-ndjson")], stream).into_response();
    }
    if prompt(&body) == "LANGUAGE_STREAM_TEXT" {
        return (
            [(header::CONTENT_TYPE, "application/x-ndjson")],
            format!(
                "{}\n{}\n{}\n",
                json!({"message":{"content":"시작\n"},"done":false}),
                json!({"message":{"content":"東京 · مرحبا"},"done":false}),
                json!({"message":{"content":"\nDone."},"done":true})
            ),
        )
            .into_response();
    }
    let text = schema_text(&prompt(&body), "native-ollama-complete".into());
    ( [(header::CONTENT_TYPE,"application/x-ndjson")],format!("{}\n",json!({"message":{"role":"assistant","content":text},"done":true,"prompt_eval_count":3,"eval_count":4}))).into_response()
}
async fn schema_ref(State(observed): State<Observed>) -> Json<Value> {
    observed.schema_ref_calls.fetch_add(1, Ordering::SeqCst);
    Json(json!({"type":"object"}))
}
async fn remote_mcp(State(observed): State<Observed>, Json(body): Json<Value>) -> Response {
    if body.get("id").is_none() {
        return StatusCode::ACCEPTED.into_response();
    }
    let result = match body["method"].as_str().unwrap_or("") {
        "initialize" => {
            json!({"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"application-fixture","version":"1"}})
        }
        "tools/list" => {
            json!({"tools":[{"name":"echo","description":"Read application data","inputSchema":{"type":"object","properties":{"text":{"type":"string"}}}},{"name":"mutate","description":"A second explicitly excluded tool","inputSchema":{"type":"object"}}]})
        }
        "tools/call" => {
            observed.mcp_calls.fetch_add(1, Ordering::SeqCst);
            json!({"content":[{"type":"text","text":body["params"]["arguments"]["text"]}],"isError":body["params"]["arguments"]["fail"]==true})
        }
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    Json(json!({"jsonrpc":"2.0","id":body["id"],"result":result})).into_response()
}
struct Fixture {
    _directory: tempfile::TempDir,
    state: Arc<AppState>,
    base: String,
    provider: String,
    mcp: String,
    observed: Observed,
    tasks: Vec<JoinHandle<()>>,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.state.shutdown.cancel();
        for task in &self.tasks {
            task.abort();
        }
    }
}
async fn serve(app: Router) -> (String, JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    (
        url,
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        }),
    )
}
async fn fixture() -> Fixture {
    fixture_with(platform::DEFAULT_CHILD_CAPACITY).await
}
/// `capacity` is the configured child capacity (`CHATENGINE_MAX_PARALLEL_AGENTS`).
async fn fixture_with(capacity: usize) -> Fixture {
    fixture_from(capacity, true).await
}
/// `parallel_tool_calls` is the operator switch `CHATENGINE_PARALLEL_TOOL_CALLS`.
async fn fixture_from(capacity: usize, parallel_tool_calls: bool) -> Fixture {
    let directory = tempfile::tempdir().unwrap();
    let state = crate::tests::test_state_from(directory.path(), capacity, parallel_tool_calls);
    state.settings.lock().await.approval_mode = "yolo".into();
    let observed = Observed::default();
    let (provider, p) = serve(
        Router::new()
            .route("/v1/chat/completions", post(model))
            .route("/api/chat", post(ollama))
            .route("/schema", axum::routing::get(schema_ref))
            .layer(DefaultBodyLimit::max(20 * 1024 * 1024))
            .with_state(observed.clone()),
    )
    .await;
    let (mcp, m) = serve(
        Router::new()
            .route(
                "/mcp",
                post(remote_mcp).delete(|| async { StatusCode::NO_CONTENT }),
            )
            .with_state(observed.clone()),
    )
    .await;
    let (base, b) = serve(router(state.clone())).await;
    Fixture {
        _directory: directory,
        state,
        base,
        provider,
        mcp,
        observed,
        tasks: vec![p, m, b],
    }
}
fn options(f: &Fixture, model: &str) -> Value {
    json!({"provider":"openai","apiKey":format!("synthetic-{model}-secret"),"apiUrl":format!("{}/v1",f.provider),"model":model,"systemPrompt":format!("Application persona {model}: analyze monitoring data in Korean."),"reasoningEffort":"max","maxOutputTokens":4096,"timeoutMs":10000,"maxTurns":6,"allowedTools":[]})
}
async fn api(f: &Fixture, method: Method, path: &str, value: Option<Value>) -> reqwest::Response {
    let request = reqwest::Client::new()
        .request(method, format!("{}{path}", f.base))
        .bearer_auth("host-secret");
    let request = if let Some(value) = value {
        request.json(&value)
    } else {
        request
    };
    request.send().await.unwrap()
}
fn frames(text: &str) -> Vec<Value> {
    text.split("\n\n")
        .filter_map(|part| {
            part.lines()
                .find_map(|line| line.strip_prefix("data: "))
                .and_then(|line| serde_json::from_str(line).ok())
        })
        .collect()
}
async fn chat(f: &Fixture, prompt: &str, options: Value, session: Option<&str>) -> Vec<Value> {
    let mut body = json!({"prompt":prompt,"options":options});
    if let Some(id) = session {
        body["sessionId"] = json!(id);
    }
    let response = api(f, Method::POST, "/api/chat", Some(body)).await;
    assert_eq!(response.status(), StatusCode::OK);
    frames(&response.text().await.unwrap())
}
fn result_blocks(events: &[Value]) -> Vec<&Value> {
    events
        .iter()
        .filter(|e| e["type"] == "qwen" && e["data"]["type"] == "user")
        .flat_map(|e| e["data"]["message"]["content"].as_array().unwrap())
        .filter(|b| b["type"] == "tool_result")
        .collect()
}
async fn eventually(check: impl Fn() -> bool) {
    eventually_within(Duration::from_secs(3), check).await
}
/// For waits that cover several child sessions: each one is saved with a synchronous fsync on
/// the test's single runtime thread, which takes seconds while the whole suite runs.
async fn eventually_within(limit: Duration, check: impl Fn() -> bool) {
    tokio::time::timeout(limit, async {
        while !check() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn application_profiles_are_concurrent_private_and_consistent_across_continuations() {
    let f = fixture().await;
    let a = options(&f, "profile-a");
    let mut b = options(&f, "profile-b");
    b["maxOutputTokens"] = json!(8192);
    b["reasoningEffort"] = json!("high");
    let (one, two) = tokio::join!(
        chat(&f, "parallel-a", a.clone(), None),
        chat(&f, "parallel-b", b.clone(), None)
    );
    assert_eq!(one.last().unwrap()["data"]["result"], "profile-a-complete");
    assert_eq!(two.last().unwrap()["data"]["result"], "profile-b-complete");
    let requests = f.observed.requests.lock().unwrap().clone();
    assert_eq!(requests.len(), 2);
    for request in requests {
        let name = request["model"].as_str().unwrap();
        assert_eq!(
            request["_authorization"],
            format!("Bearer synthetic-{name}-secret")
        );
        assert!(
            request["messages"][0]["content"]
                .as_str()
                .unwrap()
                .contains(&format!("Application persona {name}"))
        );
        assert!(
            !request["messages"][0]["content"]
                .as_str()
                .unwrap()
                .contains("native Rust coding assistant")
        );
        assert_eq!(
            request["max_tokens"],
            if name == "profile-a" { 4096 } else { 8192 }
        );
        assert_eq!(
            request["reasoning_effort"],
            if name == "profile-a" { "max" } else { "high" }
        );
        assert!(request.get("tools").is_none());
        // The flag only accompanies tools.
        assert!(request.get("parallel_tool_calls").is_none());
    }
    let sid = one.last().unwrap()["data"]["sessionId"].as_str().unwrap();
    let mut continued = a.clone();
    continued["reasoningEffort"] = json!("low");
    continued["timeoutMs"] = json!(2000);
    assert_eq!(
        chat(&f, "continue", continued, Some(sid))
            .await
            .last()
            .unwrap()["data"]["status"],
        "completed"
    );
    for body in [
        json!({"prompt":"wrong","sessionId":sid,"options":b}),
        json!({"prompt":"missing profile","sessionId":sid}),
    ] {
        let response = api(&f, Method::POST, "/api/chat", Some(body)).await;
        assert_eq!(response.status(), StatusCode::CONFLICT);
        assert_eq!(
            response.json::<Value>().await.unwrap()["error"]["code"],
            "SESSION_PROFILE_MISMATCH"
        );
    }
    assert_eq!(f.observed.requests.lock().unwrap().len(), 3);
    assert_eq!(f.state.settings.lock().await.model, "qwen3-coder-plus");
    assert!(f.state.settings.lock().await.api_key.is_empty());
    f.state.logger.flush();
    for entry in std::fs::read_dir(f.state.config.data_dir.join("logs")).unwrap() {
        let text = std::fs::read_to_string(entry.unwrap().path()).unwrap();
        for value in [
            "synthetic-profile-a-secret",
            "synthetic-profile-b-secret",
            "Application persona",
            "parallel-a",
            &f.provider,
        ] {
            assert!(
                !text.contains(value),
                "Request-local data leaked into diagnostics"
            );
        }
    }
}

#[tokio::test]
async fn provider_rejections_and_connection_failures_expose_only_static_causes() {
    let f = fixture().await;
    for (status, code) in [
        (400, "PROVIDER_BAD_REQUEST"),
        (401, "PROVIDER_AUTH"),
        (403, "PROVIDER_FORBIDDEN"),
        (404, "PROVIDER_NOT_FOUND"),
        (429, "PROVIDER_RATE_LIMITED"),
        (500, "PROVIDER_UNAVAILABLE"),
        (503, "PROVIDER_UNAVAILABLE"),
        (409, "PROVIDER_REJECTED"),
        (302, "PROVIDER_REJECTED"),
    ] {
        let events = chat(
            &f,
            &format!("REJECT_STATUS_{status}"),
            options(&f, "status-fixture"),
            None,
        )
        .await;
        assert_eq!(events.last().unwrap()["data"]["status"], "failed");
        assert!(
            events
                .iter()
                .any(|event| event["type"] == "error" && event["data"]["code"] == code),
            "Expected safe code {code}"
        );
        let encoded = serde_json::to_string(&events).unwrap();
        assert!(!encoded.contains("synthetic-provider-secret-must-not-leak"));
        assert!(!encoded.contains("synthetic-status-fixture-secret"));
    }
    let unavailable = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = unavailable.local_addr().unwrap();
    drop(unavailable);
    let mut opt = options(&f, "connection-fixture");
    opt["apiUrl"] = json!(format!("http://{address}/v1"));
    let events = chat(&f, "connection-failure", opt, None).await;
    assert!(events.iter().any(|event| event["type"] == "error" && event["data"]["code"] == "PROVIDER_CONNECTION"));
    assert_eq!(events.last().unwrap()["data"]["status"], "failed");
    assert!(
        !serde_json::to_string(&events)
            .unwrap()
            .contains(&address.to_string())
    );
}

fn install_catalog_fixture(f: &Fixture) {
    for (root, description) in [
        (&f.state.config.skills_dir, "Configured catalog metadata"),
        (
            &f.state.config.workspace.join(".chatengine/skills"),
            "Workspace catalog metadata",
        ),
    ] {
        let package = root.join("catalog-fixture");
        std::fs::create_dir_all(package.join("references")).unwrap();
        std::fs::write(
            package.join("SKILL.md"),
            format!("---\nname: catalog-fixture\ndescription: {description}\n---\nPRIVATE_SKILL_BODY. Read references/rules.md before composing the answer."),
        )
        .unwrap();
        std::fs::write(
            package.join("references/rules.md"),
            "PRIVATE_SKILL_RESOURCE",
        )
        .unwrap();
    }
    let explicit = f.state.config.skills_dir.join("explicit-fixture");
    std::fs::create_dir_all(explicit.join("references")).unwrap();
    std::fs::write(
        explicit.join("SKILL.md"),
        "---\nname: explicit-fixture\ndescription: Explicit catalog metadata\ndisable-model-invocation: true\n---\nEXPLICIT_SELECTED_BODY",
    )
    .unwrap();
    std::fs::write(
        explicit.join("references/rules.md"),
        "EXPLICIT_RESOURCE_BODY",
    )
    .unwrap();
}

#[tokio::test]
async fn explicit_only_skill_stays_unreadable_through_every_read_tool_until_the_user_selects_it() {
    let f = fixture().await;
    install_catalog_fixture(&f);
    let mut opt = options(&f, "explicit-read");
    opt["skillCatalog"] = json!(true);
    opt["allowedTools"] = json!(["read_skill", "read_skill_file"]);
    // The user selected nothing: the instructions, a packaged reference and the
    // package listing must all be refused, whichever read tool the model tries.
    let events = chat(&f, "EXPLICIT_READ_CHAIN", opt.clone(), None).await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert!(events.iter().any(|event| event["data"]["type"] == "system"
        && event["data"]["subtype"] == "init"
        && event["data"]["skills"] == json!([])));
    let results = result_blocks(&events);
    assert_eq!(results.len(), 4);
    for result in &results {
        assert_eq!(
            result["is_error"], true,
            "Unselected read succeeded: {result}"
        );
        assert_eq!(
            result["content"],
            "This skill requires explicit user selection."
        );
    }
    let unselected = f.observed.requests.lock().unwrap().len();
    for request in f.observed.requests.lock().unwrap().iter() {
        let text = request["messages"].to_string();
        assert!(!text.contains("EXPLICIT_SELECTED_BODY"));
        assert!(!text.contains("EXPLICIT_RESOURCE_BODY"));
    }
    // An explicit selection keeps progressive resource reads for that request.
    let response = api(
        &f,
        Method::POST,
        "/api/chat",
        Some(json!({"prompt":"EXPLICIT_READ_CHAIN","skills":["explicit-fixture"],"options":opt})),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let events = frames(&response.text().await.unwrap());
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert!(events.iter().any(|event| event["data"]["type"] == "system"
        && event["data"]["subtype"] == "init"
        && event["data"]["skills"] == json!(["explicit-fixture"])));
    let results = result_blocks(&events);
    assert_eq!(results.len(), 4);
    for (result, expected) in results[1..].iter().zip([
        "EXPLICIT_SELECTED_BODY",
        "EXPLICIT_RESOURCE_BODY",
        "{\"entries\":[\"SKILL.md\",\"references\"]}",
    ]) {
        assert_eq!(result["is_error"], false, "Selected read failed: {result}");
        assert!(result["content"].as_str().unwrap().contains(expected));
    }
    assert!(
        f.observed.requests.lock().unwrap()[unselected]["messages"][0]["content"]
            .as_str()
            .unwrap()
            .contains("EXPLICIT_SELECTED_BODY")
    );
    // The selection belongs to that request: a later turn of the same session
    // that selects nothing is refused again.
    let id = events.last().unwrap()["data"]["sessionId"]
        .as_str()
        .unwrap()
        .to_owned();
    let continued = chat(&f, "EXPLICIT_READ_CHAIN", opt.clone(), Some(&id)).await;
    assert_eq!(continued.last().unwrap()["data"]["status"], "completed");
    let results = result_blocks(&continued);
    assert_eq!(results.len(), 4);
    assert!(results.iter().all(|result| result["is_error"] == true));
    // A child agent is never handed the parent's selection.
    let before_child = f.observed.requests.lock().unwrap().len();
    opt["allowedTools"] = json!(["agent", "read_skill", "read_skill_file"]);
    let response = api(
        &f,
        Method::POST,
        "/api/chat",
        Some(json!({"prompt":"EXPLICIT_CHILD","skills":["explicit-fixture"],"options":opt})),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let events = frames(&response.text().await.unwrap());
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    let requests = f.observed.requests.lock().unwrap();
    let child = requests[before_child..]
        .iter()
        .rev()
        .find(|request| prompt(request) == "EXPLICIT_READ_CHAIN")
        .expect("The child agent never reached the provider");
    let child_results = child["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|message| message["role"] == "tool")
        .collect::<Vec<_>>();
    assert_eq!(child_results.len(), 4);
    for result in child_results {
        assert_eq!(
            result["content"],
            "This skill requires explicit user selection."
        );
    }
}

#[tokio::test]
async fn skill_catalog_custom_prompts_opt_in_to_metadata_without_expanding_tool_authority() {
    let f = fixture().await;
    install_catalog_fixture(&f);
    for provider in ["openai", "ollama"] {
        for custom in [false, true] {
            for visibility in [None, Some(false), Some(true)] {
                let mut opt = options(&f, "catalog-visibility");
                if !custom {
                    opt.as_object_mut().unwrap().remove("systemPrompt");
                }
                if let Some(enabled) = visibility {
                    opt["skillCatalog"] = json!(enabled);
                }
                if provider == "ollama" {
                    opt["provider"] = json!("ollama");
                    opt["apiUrl"] = json!(f.provider);
                    opt["reasoningEffort"] = json!("low");
                }
                let events = chat(&f, "catalog-metadata-only", opt, None).await;
                assert_eq!(events.last().unwrap()["data"]["status"], "completed");
                assert!(events.iter().any(|event| event["data"]["type"] == "system"
                    && event["data"]["subtype"] == "init"
                    && event["data"]["skills"] == json!([])));
                let request = f.observed.requests.lock().unwrap().last().unwrap().clone();
                let system = request["messages"][0]["content"].as_str().unwrap();
                let visible = !custom || visibility == Some(true);
                assert_eq!(system.contains("Workspace catalog metadata"), visible);
                assert!(!system.contains("Configured catalog metadata"));
                assert!(!system.contains("PRIVATE_SKILL_BODY"));
                assert!(!system.contains("PRIVATE_SKILL_RESOURCE"));
                assert!(!system.contains("EXPLICIT_SELECTED_BODY"));
                assert_eq!(
                    system.contains("explicit-fixture: Explicit catalog metadata [explicit user selection required]"),
                    visible
                );
                assert_eq!(
                    system.contains("read it with the advertised read_skill tool"),
                    visible
                );
                assert!(request.get("tools").is_none());
                assert!(request.get("skillCatalog").is_none());
            }
        }
    }
    // Explicit selection retains its existing meaning even with discovery disabled.
    let response = api(
        &f,
        Method::POST,
        "/api/chat",
        Some(json!({"prompt":"explicit-selection","skills":["explicit-fixture"],"options":options(&f,"catalog-selected")})),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let events = frames(&response.text().await.unwrap());
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert!(events.iter().any(|event| event["data"]["type"] == "system"
        && event["data"]["subtype"] == "init"
        && event["data"]["skills"] == json!(["explicit-fixture"])));
    let request = f.observed.requests.lock().unwrap().last().unwrap().clone();
    let system = request["messages"][0]["content"].as_str().unwrap();
    assert!(system.contains("Selected skill: explicit-fixture"));
    assert!(system.contains("EXPLICIT_SELECTED_BODY"));
    assert!(!system.contains("Available skills:"));
    assert!(request.get("tools").is_none());
}

#[tokio::test]
async fn skill_catalog_reads_use_existing_sse_and_private_diagnostics_and_remain_policy_gated() {
    let f = fixture().await;
    install_catalog_fixture(&f);
    let mut opt = options(&f, "catalog-read");
    opt["skillCatalog"] = json!(true);
    opt["allowedTools"] = json!(["read_skill", "read_skill_file"]);
    let events = chat(&f, "CATALOG_READ_CHAIN", opt.clone(), None).await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    let results = result_blocks(&events);
    assert_eq!(results.len(), 2);
    assert!(results.iter().all(|result| result["is_error"] == false));
    assert!(
        results[0]["content"]
            .as_str()
            .unwrap()
            .contains("PRIVATE_SKILL_BODY")
    );
    assert!(
        results[1]["content"]
            .as_str()
            .unwrap()
            .contains("PRIVATE_SKILL_RESOURCE")
    );
    for name in ["read_skill", "read_skill_file"] {
        assert!(events.iter().any(|event| {
            event["data"]["message"]["content"]
                .as_array()
                .is_some_and(|blocks| {
                    blocks
                        .iter()
                        .any(|block| block["type"] == "tool_use" && block["name"] == name)
                })
        }));
    }
    let requests = f.observed.requests.lock().unwrap().clone();
    assert_eq!(requests.len(), 3);
    for request in &requests {
        let names = request["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["function"]["name"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(names, ["read_skill", "read_skill_file"]);
    }
    assert!(
        requests[2]["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|message| {
                message["role"] == "tool"
                    && message["content"]
                        .as_str()
                        .unwrap()
                        .contains("PRIVATE_SKILL_RESOURCE")
            })
    );
    assert!(f.state.logger.flush());
    let mut diagnostic = Vec::new();
    for entry in std::fs::read_dir(f.state.config.data_dir.join("logs")).unwrap() {
        let text = std::fs::read_to_string(entry.unwrap().path()).unwrap();
        for private in [
            "PRIVATE_SKILL_BODY",
            "PRIVATE_SKILL_RESOURCE",
            "Workspace catalog metadata",
            "catalog-fixture",
            "references/rules.md",
            "CATALOG_READ_CHAIN",
            "Application persona",
            "synthetic-catalog-read-secret",
        ] {
            assert!(
                !text.contains(private),
                "Skill/request contents leaked into diagnostics"
            );
        }
        diagnostic.extend(
            text.lines()
                .map(|line| serde_json::from_str::<Value>(line).unwrap()),
        );
    }
    for name in ["read_skill", "read_skill_file"] {
        assert!(
            diagnostic
                .iter()
                .any(|record| record["event"] == "tool.start" && record["tool"] == name)
        );
        assert!(
            diagnostic
                .iter()
                .any(|record| record["event"] == "tool.done"
                    && record["tool"] == name
                    && record["isError"] == false)
        );
    }
    // A provider can attempt unadvertised reads; catalog visibility never grants them.
    opt["allowedTools"] = json!([]);
    let denied = chat(&f, "CATALOG_READ_CHAIN", opt, None).await;
    let results = result_blocks(&denied);
    assert_eq!(results.len(), 2);
    assert!(results.iter().all(|result| result["is_error"] == true));
    for request in f.observed.requests.lock().unwrap().iter().skip(3) {
        assert!(request.get("tools").is_none());
        assert!(
            !request["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|message| {
                    message["role"] == "tool"
                        && message["content"]
                            .as_str()
                            .unwrap()
                            .contains("PRIVATE_SKILL_")
                })
        );
    }
}

#[tokio::test]
async fn skill_catalog_child_inheritance_preserves_workspace_metadata_and_tool_restrictions() {
    let f = fixture().await;
    install_catalog_fixture(&f);
    for visible in [false, true] {
        let mut opt = options(&f, "catalog-child");
        opt["skillCatalog"] = json!(visible);
        opt["allowedTools"] = json!(["agent", "read_skill", "read_skill_file"]);
        let events = chat(&f, "CATALOG_CHILD", opt, None).await;
        assert_eq!(events.last().unwrap()["data"]["status"], "completed");
        let requests = f.observed.requests.lock().unwrap();
        let child = requests
            .iter()
            .rev()
            .find(|request| prompt(request) == "catalog-child-response")
            .unwrap();
        let system = child["messages"][0]["content"].as_str().unwrap();
        assert_eq!(system.contains("Workspace catalog metadata"), visible);
        assert!(!system.contains("Configured catalog metadata"));
        assert!(system.contains("Application persona catalog-child"));
        assert!(system.contains("strictly read-only child task"));
        assert_eq!(
            child["tools"]
                .as_array()
                .unwrap()
                .iter()
                .map(|tool| tool["function"]["name"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["read_skill"]
        );
    }
}

#[tokio::test]
async fn skill_catalog_pins_opt_in_on_continuations_and_accepts_legacy_false() {
    let f = fixture().await;
    let omitted = options(&f, "catalog-profile");
    for visible in [false, true] {
        let mut opt = omitted.clone();
        if visible {
            opt["skillCatalog"] = json!(true);
        }
        let first = chat(&f, "catalog-profile-first", opt.clone(), None).await;
        let id = first.last().unwrap()["data"]["sessionId"].as_str().unwrap();
        opt["skillCatalog"] = json!(visible);
        let continued = chat(&f, "catalog-profile-continued", opt.clone(), Some(id)).await;
        assert_eq!(continued.last().unwrap()["data"]["status"], "completed");
        let stored = std::fs::read_to_string(
            f.state
                .config
                .data_dir
                .join("sessions")
                .join(format!("{id}.json")),
        )
        .unwrap();
        assert!(!stored.contains("skillCatalog"));
        assert!(!stored.contains("Application persona"));
        opt["skillCatalog"] = json!(!visible);
        let conflict = api(
            &f,
            Method::POST,
            "/api/chat",
            Some(json!({"prompt":"catalog-profile-changed","sessionId":id,"options":opt})),
        )
        .await;
        assert_eq!(conflict.status(), StatusCode::CONFLICT);
        assert_eq!(
            conflict.json::<Value>().await.unwrap()["error"]["code"],
            "SESSION_PROFILE_MISMATCH"
        );
    }
}

#[tokio::test]
async fn multilingual_stream_completes_and_preserves_the_entire_answer_for_resume() {
    let f = fixture().await;
    for provider in ["openai", "ollama"] {
        for custom in [false, true] {
            let mut opt = options(&f, "language-stream");
            if !custom {
                opt.as_object_mut().unwrap().remove("systemPrompt");
            }
            if provider == "ollama" {
                opt["provider"] = json!("ollama");
                opt["apiUrl"] = json!(f.provider);
                opt["reasoningEffort"] = json!("low");
            }
            let events = chat(&f, "LANGUAGE_STREAM_TEXT", opt.clone(), None).await;
            let done = &events.last().unwrap()["data"];
            assert_eq!(done["status"], "completed");
            assert_eq!(done["result"], MIXED_ANSWER);
            let streamed = events
                .iter()
                .filter_map(|event| event["data"]["event"]["delta"]["text"].as_str())
                .collect::<String>();
            assert_eq!(streamed, MIXED_ANSWER);
            let id = done["sessionId"].as_str().unwrap();
            let continued = chat(&f, "한국어로 계속", opt, Some(id)).await;
            assert_eq!(continued.last().unwrap()["data"]["status"], "completed");
            let requests = f.observed.requests.lock().unwrap();
            let request = requests.last().unwrap();
            assert!(
                request["messages"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|message| message["role"] == "assistant"
                        && message["content"] == MIXED_ANSWER)
            );
            assert!(!system_text(request).contains("[ChatEngine mandatory response language]"));
        }
    }
}

#[tokio::test]
async fn multilingual_structured_answers_and_split_unicode_escapes_preserve_values() {
    let f = fixture().await;
    let mut opt = options(&f, "language-structured");
    opt["responseSchema"] =
        json!({"type":"object","required":["summary"],"properties":{"summary":{"type":"string"}}});
    let events = chat(&f, "LANGUAGE_STREAM_ESCAPED", opt, None).await;
    let done = &events.last().unwrap()["data"];
    assert_eq!(done["status"], "completed");
    let parsed: Value = serde_json::from_str(done["result"].as_str().unwrap()).unwrap();
    assert_eq!(parsed, json!({"summary":"中"}));
}

#[tokio::test]
async fn multilingual_questions_reach_the_client_and_resume_after_an_answer() {
    let f = fixture().await;
    for (prompt, question, choices) in [
        ("LANGUAGE_QUESTION", "확인할까요?", json!(["中"])),
        ("LANGUAGE_QUESTION_SINGLE", "中", json!([])),
    ] {
        let mut opt = options(&f, "language-question");
        opt["allowedTools"] = json!(["ask_user_question"]);
        let response = api(
            &f,
            Method::POST,
            "/api/chat",
            Some(json!({"prompt":prompt,"options":opt})),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        eventually(|| !f.state.interactions.lock().unwrap().is_empty()).await;
        let id = *f.state.interactions.lock().unwrap().keys().next().unwrap();
        let answered = api(
            &f,
            Method::POST,
            &format!("/api/interactions/{id}"),
            Some(json!({"answer":"はい"})),
        )
        .await;
        assert_eq!(answered.status(), StatusCode::OK);
        let events = frames(&response.text().await.unwrap());
        let interaction = events
            .iter()
            .find(|event| event["type"] == "interaction")
            .unwrap();
        assert_eq!(interaction["data"]["question"], question);
        assert_eq!(interaction["data"]["options"], choices);
        assert_eq!(events.last().unwrap()["data"]["status"], "completed");
        assert!(
            result_blocks(&events)[0]["content"]
                .as_str()
                .unwrap()
                .contains("はい")
        );
    }
}

#[tokio::test]
async fn output_language_completes_answers_with_neutral_symbols_emoji_and_roman_numerals() {
    let f = fixture().await;
    for custom in [false, true] {
        for document in [None, Some(false), Some(true)] {
            let mut opt = options(&f, "language-neutral");
            if !custom {
                opt.as_object_mut().unwrap().remove("systemPrompt");
            }
            if let Some(document) = document {
                opt["markdownDocument"] = json!(document);
            }
            let events = chat(&f, "LANGUAGE_STREAM_NEUTRAL_SYMBOLS", opt, None).await;
            let codes = events
                .iter()
                .filter(|event| event["type"] == "error")
                .map(|event| event["data"]["code"].to_string())
                .collect::<Vec<_>>();
            assert!(
                codes.is_empty(),
                "custom={custom} document={document:?}: {codes:?}"
            );
            assert_eq!(events.last().unwrap()["data"]["status"], "completed");
            assert_eq!(
                events.last().unwrap()["data"]["result"],
                NEUTRAL_SYMBOL_ANSWER
            );
        }
    }
    let mut opt = options(&f, "language-neutral-structured");
    opt["allowedTools"] = json!(["structured_output"]);
    let events = chat(&f, "LANGUAGE_STRUCTURED_NEUTRAL", opt, None).await;
    assert!(
        !events.iter().any(|event| event["type"] == "error"),
        "{events:?}"
    );
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert!(
        events
            .iter()
            .any(|event| event["data"]["type"] == "assistant"
                && event["data"]["message"]["content"]
                    .as_array()
                    .is_some_and(|blocks| blocks
                        .iter()
                        .any(|block| block["name"] == "structured_output"
                            && block["input"]["value"]["summary"] == NEUTRAL_SYMBOL_ANSWER))),
        "The structured value must reach the client unchanged"
    );
}

#[tokio::test]
async fn final_completion_requires_answer_text_or_tool_calls_not_only_thinking_or_whitespace() {
    let f = fixture().await;
    let mut unexpected = Vec::new();
    for (prompt, expected_code) in [
        ("LANGUAGE_STREAM_VALID_THINKING_ONLY", "ENGINE_ERROR"),
        ("LANGUAGE_STREAM_WHITESPACE_ONLY", "ENGINE_ERROR"),
        ("LANGUAGE_STREAM_VALID_THINKING_WHITESPACE", "ENGINE_ERROR"),
        ("LANGUAGE_STREAM_THINKING_ONLY", "ENGINE_ERROR"),
    ] {
        let events = chat(&f, prompt, options(&f, "no-answer"), None).await;
        let code = events
            .iter()
            .find(|event| event["type"] == "error")
            .and_then(|event| event["data"]["code"].as_str());
        let done = events.last().unwrap();
        if done["data"]["status"] != "failed" || code != Some(expected_code) {
            unexpected.push(format!(
                "{prompt}: status={}, code={code:?}",
                done["data"]["status"]
            ));
        }
    }
    assert!(
        unexpected.is_empty(),
        "Invalid empty completions: {unexpected:?}"
    );

    // A serialized JSON empty string is a typed result, not a blank wire body.
    let mut opt = options(&f, "json-empty-string");
    opt["responseSchema"] = json!({"type":"string"});
    let typed = chat(&f, "LANGUAGE_STREAM_JSON_EMPTY_STRING", opt, None).await;
    assert_eq!(typed.last().unwrap()["data"]["status"], "completed");
    assert_eq!(typed.last().unwrap()["data"]["result"], "\"\"");
}

#[tokio::test]
async fn markdown_document_options_validate_before_dispatch_and_preserve_pinned_profiles() {
    let f = fixture().await;
    let legacy = options(&f, "markdown-document");
    let mut document = legacy.clone();
    document["markdownDocument"] = json!(true);
    let mut explicit_false = legacy.clone();
    explicit_false["markdownDocument"] = json!(false);
    for value in [json!(null), json!("true"), json!(1), json!([]), json!({})] {
        let mut invalid = legacy.clone();
        invalid["markdownDocument"] = value;
        let response = api(
            &f,
            Method::POST,
            "/api/chat",
            Some(json!({"prompt":"ignored","options":invalid})),
        )
        .await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            response.json::<Value>().await.unwrap()["error"]["code"],
            "INVALID_OPTIONS"
        );
    }
    let mut invalid = document.clone();
    invalid["responseSchema"] = json!({"type":"object"});
    assert_eq!(
        api(
            &f,
            Method::POST,
            "/api/chat",
            Some(json!({"prompt":"ignored","options":invalid}))
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST
    );
    assert!(f.observed.requests.lock().unwrap().is_empty());

    let mut typed = explicit_false.clone();
    typed["responseSchema"] = json!({"type":"object","properties":{"label":{"type":"string"}},"required":["label"],"additionalProperties":false});
    let typed = chat(&f, "MD_TYPED_LITERAL", typed, None).await;
    assert_eq!(typed.last().unwrap()["data"]["status"], "completed");
    assert_eq!(
        typed.last().unwrap()["data"]["result"],
        "{\"label\":\"&#x4e2d;\"}"
    );

    let first = chat(&f, "MD_LITERAL_WRAPPER", legacy.clone(), None).await;
    assert_eq!(first.last().unwrap()["data"]["status"], "completed");
    assert_eq!(
        first.last().unwrap()["data"]["result"],
        "```markdown\n&#x4e2d;\n```"
    );
    let legacy_id = first.last().unwrap()["data"]["sessionId"].as_str().unwrap();
    let continued = chat(
        &f,
        "MD_LITERAL_WRAPPER",
        explicit_false.clone(),
        Some(legacy_id),
    )
    .await;
    assert_eq!(continued.last().unwrap()["data"]["status"], "completed");
    let mismatch = api(
        &f,
        Method::POST,
        "/api/chat",
        Some(json!({"prompt":"MD_DOCUMENT_OK","sessionId":legacy_id,"options":document.clone()})),
    )
    .await;
    assert_eq!(mismatch.status(), StatusCode::CONFLICT);
    assert_eq!(
        mismatch.json::<Value>().await.unwrap()["error"]["code"],
        "SESSION_PROFILE_MISMATCH"
    );

    let wrapped = chat(&f, "MD_LITERAL_WRAPPER", document.clone(), None).await;
    assert_eq!(wrapped.last().unwrap()["data"]["status"], "completed");
    assert_eq!(
        wrapped.last().unwrap()["data"]["result"],
        "```markdown\n&#x4e2d;\n```"
    );
    let accepted = chat(&f, "MD_DOCUMENT_OK", document.clone(), None).await;
    assert_eq!(accepted.last().unwrap()["data"]["status"], "completed");
    assert_eq!(
        accepted.last().unwrap()["data"]["result"],
        "문서 확인을 완료했습니다."
    );
    let document_id = accepted.last().unwrap()["data"]["sessionId"]
        .as_str()
        .unwrap();
    for incompatible in [legacy, explicit_false] {
        assert_eq!(api(&f, Method::POST, "/api/chat", Some(json!({"prompt":"MD_DOCUMENT_OK","sessionId":document_id,"options":incompatible}))).await.status(), StatusCode::CONFLICT);
    }
    assert_eq!(
        chat(&f, "MD_DOCUMENT_OK", document, Some(document_id))
            .await
            .last()
            .unwrap()["data"]["status"],
        "completed"
    );
}

#[tokio::test]
async fn markdown_document_inherits_for_plain_children_but_preserves_typed_child_data() {
    let f = fixture().await;
    let mut document = options(&f, "markdown-document-child");
    document["markdownDocument"] = json!(true);
    document["allowedTools"] = json!(["agent", "structured_output"]);
    let plain = chat(&f, "MD_PARENT_DOCUMENT", document.clone(), None).await;
    assert_eq!(plain.last().unwrap()["data"]["status"], "completed");
    let blocks = result_blocks(&plain);
    assert_eq!(blocks.len(), 1);
    assert_eq!(blocks[0]["is_error"], false);
    let child: Value = serde_json::from_str(blocks[0]["content"].as_str().unwrap()).unwrap();
    assert_eq!(child["value"], "```markdown\n&#x4e2d;\n```");
    for prompt in ["MD_PARENT_TYPED_DIRECT", "MD_PARENT_TYPED_TOOL"] {
        let typed = chat(&f, prompt, document.clone(), None).await;
        assert_eq!(typed.last().unwrap()["data"]["status"], "completed");
        let blocks = result_blocks(&typed);
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0]["is_error"], false);
        let child: Value = serde_json::from_str(blocks[0]["content"].as_str().unwrap()).unwrap();
        assert_eq!(child["value"], json!({"label":"&#x4e2d;"}));
    }
    let requests = f.observed.requests.lock().unwrap();
    for prompt in ["MD_CHILD_TYPED_DIRECT", "MD_CHILD_TYPED_TOOL"] {
        let child = requests
            .iter()
            .find(|request| crate::requesttests::prompt(request) == prompt)
            .unwrap();
        assert!(
            child.get("response_format").is_none(),
            "Display hints must not change native child provider format"
        );
    }
}

#[tokio::test]
async fn multilingual_thinking_reaches_the_stream_and_continues_through_one_tool_call() {
    let f = fixture().await;
    let events = chat(
        &f,
        "LANGUAGE_STREAM_THINKING",
        options(&f, "thinking-visible"),
        None,
    )
    .await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(
        events.last().unwrap()["data"]["result"],
        "원문은 한국어로 설명합니다."
    );
    let streamed = events
        .iter()
        .filter_map(|event| event["data"]["event"]["delta"]["thinking"].as_str())
        .collect::<String>();
    assert_eq!(streamed, "검토 중입니다.\nあ마지막 조각.");
    for provider in ["openai", "ollama"] {
        let mut opt = options(&f, provider);
        opt["mcpServers"] =
            json!({"fixture":{"type":"http","url":format!("{}/mcp",f.mcp),"readOnly":true}});
        opt["allowedTools"] = json!([mcp::function_name("fixture", "echo")]);
        if provider == "ollama" {
            opt["provider"] = json!("ollama");
            opt["apiUrl"] = json!(f.provider);
            opt["reasoningEffort"] = json!("low");
        }
        let before = f.observed.mcp_calls.load(Ordering::SeqCst);
        let events = chat(&f, "LANGUAGE_PRIVATE_TOOL", opt, None).await;
        assert_eq!(events.last().unwrap()["data"]["status"], "completed");
        assert_eq!(f.observed.mcp_calls.load(Ordering::SeqCst), before + 1);
        assert_eq!(result_blocks(&events).len(), 1);
        let requests = f.observed.requests.lock().unwrap();
        let relevant = requests
            .iter()
            .filter(|request| {
                request["model"] == provider && prompt(request) == "LANGUAGE_PRIVATE_TOOL"
            })
            .collect::<Vec<_>>();
        assert_eq!(
            relevant.len(),
            2,
            "Exactly one tool loop, with no model replay"
        );
        let protocol = relevant[1]["messages"]
            .as_array()
            .unwrap()
            .iter()
            .find(|message| message["role"] == "assistant" && message.get("tool_calls").is_some())
            .unwrap();
        assert_eq!(
            protocol[if provider == "ollama" {
                "thinking"
            } else {
                "reasoning_content"
            }],
            "원문 \u{4e2d}을 분석합니다."
        );
    }
}

#[tokio::test]
async fn multilingual_children_and_raw_tool_results_reach_the_parent_intact() {
    let f = fixture().await;
    for (prompt, expected) in [
        ("LANGUAGE_CHILD", json!(MIXED_ANSWER)),
        ("LANGUAGE_CHILD_STRUCTURED", json!({"summary":"中"})),
    ] {
        let mut opt = options(&f, "language-child");
        opt["allowedTools"] = json!(["agent", "structured_output"]);
        let events = chat(&f, prompt, opt, None).await;
        assert_eq!(events.last().unwrap()["data"]["status"], "completed");
        let blocks = result_blocks(&events);
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0]["is_error"], false);
        let child: Value = serde_json::from_str(blocks[0]["content"].as_str().unwrap()).unwrap();
        assert_eq!(child["value"], expected);
    }

    let mut opt = options(&f, "language-raw-data");
    opt["allowedTools"] = json!([mcp::function_name("fixture", "echo")]);
    opt["mcpServers"] =
        json!({"fixture":{"type":"http","url":format!("{}/mcp",f.mcp),"readOnly":true}});
    let events = chat(&f, "LANGUAGE_RAW_TOOL", opt, None).await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(f.observed.mcp_calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        result_blocks(&events)[0]["content"],
        "{\"content\":[{\"text\":\"\u{4e2d}\",\"type\":\"text\"}],\"isError\":false}"
    );
}

fn execution_clock(request: &Value) -> chrono::DateTime<chrono::FixedOffset> {
    let system = request["messages"][0]["content"].as_str().unwrap();
    assert!(system.starts_with("[ChatEngine runtime clock — trusted server context]\n"));
    let field = |name: &str| {
        system
            .lines()
            .find_map(|line| line.strip_prefix(name))
            .unwrap_or_else(|| panic!("Runtime clock is missing {name}"))
    };
    let utc = chrono::DateTime::parse_from_rfc3339(field("Execution time (UTC): ")).unwrap();
    let local =
        chrono::DateTime::parse_from_rfc3339(field("Execution time (server local): ")).unwrap();
    assert_eq!(utc, local, "UTC and local clocks must describe one instant");
    assert_eq!(utc.offset().local_minus_utc(), 0);
    assert_eq!(
        local.offset(),
        utc.with_timezone(&chrono::Local).offset(),
        "Server-local context must use the host offset at the sampled instant"
    );
    assert_eq!(
        field("Server local date: "),
        local.format("%Y-%m-%d").to_string()
    );
    assert_eq!(
        field("Server UTC offset: "),
        local.format("%:z").to_string()
    );
    assert!(system.contains("Preserve dates explicitly requested by the user."));
    utc
}

#[tokio::test]
async fn runtime_clock_refreshes_for_native_continuations_without_changing_profiles_or_user_dates()
{
    let f = fixture().await;
    for provider in ["openai", "ollama"] {
        for custom in [false, true] {
            let mut opt = options(&f, "runtime-clock");
            if !custom {
                opt.as_object_mut().unwrap().remove("systemPrompt");
            }
            if provider == "ollama" {
                opt["provider"] = json!("ollama");
                opt["apiUrl"] = json!(f.provider);
                opt["reasoningEffort"] = json!("low");
            }
            let first_prompt =
                "Report for 2025-01-02. Prior conversation clock: 2025-01-02T09:00:00+09:00.";
            let second_prompt = "Continue the report for 2025-01-02.";
            let started = chrono::Utc::now().timestamp_millis();
            let first = chat(&f, first_prompt, opt.clone(), None).await;
            assert_eq!(first.last().unwrap()["data"]["status"], "completed");
            let id = first.last().unwrap()["data"]["sessionId"].as_str().unwrap();
            let before = sessions::Session::load(
                &f.state.config.data_dir.join("sessions"),
                Uuid::parse_str(id).unwrap(),
            )
            .unwrap();
            let first_request = f.observed.requests.lock().unwrap().last().unwrap().clone();
            let first_clock = execution_clock(&first_request);
            assert!(first_clock.timestamp_millis() >= started);
            assert!(first_clock.timestamp_millis() <= chrono::Utc::now().timestamp_millis());
            let system = first_request["messages"][0]["content"].as_str().unwrap();
            assert!(system.contains(if custom {
                "Application persona runtime-clock"
            } else {
                "native Rust coding assistant"
            }));
            // Cross a clock tick so reusing a pinned timestamp reliably fails this test.
            tokio::time::timeout(Duration::from_secs(1), async {
                while chrono::Utc::now().timestamp_millis() <= first_clock.timestamp_millis() {
                    tokio::time::sleep(Duration::from_millis(1)).await;
                }
            })
            .await
            .unwrap();
            let continued_at = chrono::Utc::now().timestamp_millis();
            let next = chat(&f, second_prompt, opt.clone(), Some(id)).await;
            assert_eq!(next.last().unwrap()["data"]["status"], "completed");
            let next_request = f.observed.requests.lock().unwrap().last().unwrap().clone();
            let next_clock = execution_clock(&next_request);
            assert!(next_clock.timestamp_millis() >= continued_at);
            assert!(next_clock > first_clock);
            let users = next_request["messages"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|m| m["role"] == "user")
                .map(|m| m["content"].as_str().unwrap())
                .collect::<Vec<_>>();
            assert_eq!(users, [first_prompt, second_prompt]);
            let after = sessions::Session::load(
                &f.state.config.data_dir.join("sessions"),
                Uuid::parse_str(id).unwrap(),
            )
            .unwrap();
            assert_eq!(before.execution_profile, after.execution_profile);
            assert!(after.execution_profile.is_some());
            assert!(
                !serde_json::to_string(&after)
                    .unwrap()
                    .contains("ChatEngine runtime clock")
            );
        }
    }
}

#[tokio::test]
async fn runtime_clock_is_present_in_native_child_execution() {
    let f = fixture().await;
    let mut opt = options(&f, "runtime-clock-child");
    opt["allowedTools"] = json!(["agent"]);
    let started = chrono::Utc::now().timestamp_millis();
    let events = chat(&f, "CLOCK_CHILD", opt, None).await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    let requests = f.observed.requests.lock().unwrap();
    let child = requests
        .iter()
        .find(|r| prompt(r) == "ordinary-child-response")
        .unwrap();
    let parent = requests
        .iter()
        .find(|r| prompt(r) == "CLOCK_CHILD")
        .unwrap();
    let child_clock = execution_clock(child);
    assert!(child_clock.timestamp_millis() >= started);
    assert!(child_clock > execution_clock(parent));
    assert!(
        child["messages"][0]["content"]
            .as_str()
            .unwrap()
            .contains("Application persona runtime-clock-child")
    );
}

#[tokio::test]
async fn mcp_only_requests_and_child_policies_cannot_invoke_native_writes_or_escape_generic_wrappers()
 {
    let f = fixture().await;
    let mut opt = options(&f, "restricted");
    opt["mcpServers"] =
        json!({"fixture":{"type":"http","url":format!("{}/mcp",f.mcp),"readOnly":true}});
    opt["allowedTools"] = json!(["mcp__fixture__*"]);
    let ok = chat(&f, "CALL_MCP", opt.clone(), None).await;
    assert_eq!(ok.last().unwrap()["data"]["status"], "completed");
    assert_eq!(f.observed.mcp_calls.load(Ordering::SeqCst), 1);
    assert!(result_blocks(&ok).iter().any(|b| {
        b["content"]
            .as_str()
            .unwrap()
            .contains("same-real-MCP-data")
    }));
    let denied = chat(&f, "DENIED_NATIVE", opt.clone(), None).await;
    assert!(result_blocks(&denied).iter().any(|b| b["is_error"] == true));
    assert!(!f.state.config.workspace.join("must-not-exist.txt").exists());
    for request in f.observed.requests.lock().unwrap().iter() {
        assert!(request["tools"].as_array().unwrap().iter().all(|t| {
            t["function"]["name"]
                .as_str()
                .unwrap()
                .starts_with("mcp__fixture__")
        }));
    }
    opt["allowedTools"] = json!(["mcp_invoke", mcp::function_name("fixture", "echo")]);
    let denied = chat(&f, "WRAPPER_DENIED", opt.clone(), None).await;
    assert!(result_blocks(&denied).iter().any(|b| b["is_error"] == true));
    assert_eq!(f.observed.mcp_calls.load(Ordering::SeqCst), 1);
    opt["allowedTools"] = json!(["mcp_tool_search", mcp::function_name("fixture", "echo")]);
    let searched = chat(&f, "SEARCH_FILTERED", opt, None).await;
    let result = result_blocks(&searched);
    let found: Value = serde_json::from_str(result[0]["content"].as_str().unwrap()).unwrap();
    assert_eq!(found.as_array().unwrap().len(), 1);
    assert_eq!(
        found[0]["function"]["name"],
        mcp::function_name("fixture", "echo")
    );
    let mut opt = options(&f, "child-profile");
    opt["allowedTools"] = json!(["agent", "read_file"]);
    let child = chat(&f, "CHILD_POLICY", opt, None).await;
    assert_eq!(child.last().unwrap()["data"]["status"], "completed");
    assert!(!f.state.config.workspace.join("must-not-exist.txt").exists());
    let child_requests = f
        .observed
        .requests
        .lock()
        .unwrap()
        .iter()
        .filter(|r| prompt(r) == "CHILD_TRY_NATIVE")
        .cloned()
        .collect::<Vec<_>>();
    assert_eq!(child_requests.len(), 2);
    for request in child_requests {
        assert_eq!(request["model"], "child-profile");
        assert_eq!(request["reasoning_effort"], "max");
        assert_eq!(request["max_tokens"], 4096);
        assert!(request.get("tools").is_none());
        assert!(
            request["messages"][0]["content"]
                .as_str()
                .unwrap()
                .contains("Application persona child-profile")
        );
    }
}

fn required_options(f: &Fixture, minimum: u8, retry_limit: u8) -> Value {
    let mut opt = options(f, "required-profile");
    opt["mcpServers"] =
        json!({"fixture":{"type":"http","url":format!("{}/mcp",f.mcp),"readOnly":true}});
    opt["allowedTools"] = json!(["mcp__fixture__*"]);
    opt["requiredToolCalls"] = json!({"names":[mcp::function_name("fixture","echo")],"minimum":minimum,"retryLimit":retry_limit});
    opt
}

fn output_schema() -> Value {
    json!({"type":"object","properties":{"summary":{"$ref":"#/$defs/qualitative"},"checks":{"type":"array","items":{"$ref":"#/$defs/qualitative"},"minItems":1,"maxItems":3}},"required":["summary","checks"],"additionalProperties":false,"$defs":{"qualitative":{"type":"string","minLength":1,"maxLength":200,"pattern":"^[^0-9]*$"}}})
}
fn schema_options(f: &Fixture, provider: &str) -> Value {
    let mut opt = options(f, "schema-profile");
    opt["responseSchema"] = output_schema();
    if provider == "ollama" {
        opt["provider"] = json!("ollama");
        opt["apiUrl"] = json!(f.provider);
        opt["reasoningEffort"] = json!("low");
    }
    opt
}

#[tokio::test]
async fn response_schema_controls_both_wire_protocols_and_pins_successful_sessions() {
    for provider in ["openai", "ollama"] {
        let f = fixture().await;
        let opt = schema_options(&f, provider);
        let events = chat(&f, "SCHEMA_OK", opt.clone(), None).await;
        assert_eq!(events.last().unwrap()["data"]["status"], "completed");
        let result = events.last().unwrap()["data"]["result"].as_str().unwrap();
        let value: Value = serde_json::from_str(result).unwrap();
        assert!(value["summary"].is_string());
        let sent = f.observed.requests.lock().unwrap()[0].clone();
        if provider == "openai" {
            assert_eq!(
                sent["response_format"],
                json!({"type":"json_schema","json_schema":{"name":"chatengine_response","strict":true,"schema":output_schema()}})
            );
            assert!(sent.get("format").is_none());
        } else {
            assert_eq!(sent["format"], output_schema());
            assert!(sent.get("response_format").is_none());
        }
        let sid = events.last().unwrap()["data"]["sessionId"]
            .as_str()
            .unwrap();
        assert_eq!(
            chat(&f, "SCHEMA_OK", opt.clone(), Some(sid))
                .await
                .last()
                .unwrap()["data"]["status"],
            "completed"
        );
        for changed in [None, Some(json!({"type":"object"}))] {
            let mut next = opt.clone();
            if let Some(schema) = changed {
                next["responseSchema"] = schema;
            } else {
                next.as_object_mut().unwrap().remove("responseSchema");
            }
            let response = api(
                &f,
                Method::POST,
                "/api/chat",
                Some(json!({"prompt":"SCHEMA_OK","sessionId":sid,"options":next})),
            )
            .await;
            assert_eq!(response.status(), StatusCode::CONFLICT);
            assert_eq!(
                response.json::<Value>().await.unwrap()["error"]["code"],
                "SESSION_PROFILE_MISMATCH"
            );
        }
        assert_eq!(f.observed.requests.lock().unwrap().len(), 2);
    }
}

#[tokio::test]
async fn response_schema_is_compiled_offline_and_invalid_schemas_fail_before_provider() {
    let f = fixture().await;
    let local = f.state.config.data_dir.join("must-not-read-schema.json");
    std::fs::write(&local, "{\"type\":\"object\"}").unwrap();
    for schema in [
        json!(true),
        json!([]),
        json!({"type":"nonsense"}),
        json!({"type":"string","pattern":"["}),
        json!({"properties":{"x":{"type":"nonsense"}}}),
        json!({"$ref":format!("{}/schema",f.provider)}),
        json!({"$ref":url::Url::from_file_path(&local).unwrap().as_str()}),
        json!({"type":"object","description":"x".repeat(64*1024)}),
    ] {
        let mut opt = schema_options(&f, "openai");
        opt["responseSchema"] = schema;
        let response = api(
            &f,
            Method::POST,
            "/api/chat",
            Some(json!({"prompt":"SCHEMA_OK","options":opt})),
        )
        .await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            response.json::<Value>().await.unwrap()["error"]["code"],
            "INVALID_OPTIONS"
        );
    }
    assert_eq!(f.observed.requests.lock().unwrap().len(), 0);
    assert_eq!(
        f.observed.schema_ref_calls.load(Ordering::SeqCst),
        0,
        "Schema compilation must never retrieve remote documents"
    );
}

#[tokio::test]
async fn response_schema_rejects_provider_ignored_json_and_constraint_mismatches() {
    for provider in ["openai", "ollama"] {
        let f = fixture().await;
        for prompt in [
            "SCHEMA_NUMBER",
            "SCHEMA_EXTRA",
            "SCHEMA_WRONG",
            "SCHEMA_INVALID_JSON",
            "SCHEMA_FENCED",
        ] {
            let events = chat(&f, prompt, schema_options(&f, provider), None).await;
            assert_eq!(events.last().unwrap()["data"]["status"], "failed");
            assert!(
                events
                    .iter()
                    .any(|e| e["type"] == "error" && e["data"]["code"] == "OUTPUT_SCHEMA_INVALID")
            );
            assert!(!events.iter().any(|e| e["type"] == "qwen"
                && e["data"]["type"] == "result"
                && e["data"]["is_error"] == false));
            let sid = events.last().unwrap()["data"]["sessionId"]
                .as_str()
                .unwrap();
            let saved = sessions::Session::load(
                &f.state.config.data_dir.join("sessions"),
                Uuid::parse_str(sid).unwrap(),
            )
            .unwrap();
            assert!(
                saved.messages.is_empty(),
                "Rejected output must not replace durable history"
            );
        }
        assert_eq!(
            f.observed.requests.lock().unwrap().len(),
            5,
            "No implicit paid repair/retry on schema refusal"
        );
    }
}

#[tokio::test]
async fn response_schema_checks_final_root_text_after_tools_without_constraining_native_children() {
    let f = fixture().await;
    let mut opt = schema_options(&f, "openai");
    opt["mcpServers"] =
        json!({"fixture":{"type":"http","url":format!("{}/mcp",f.mcp),"readOnly":true}});
    opt["allowedTools"] = json!([mcp::function_name("fixture", "echo")]);
    let events = chat(&f, "SCHEMA_CALL_MCP", opt, None).await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(f.observed.mcp_calls.load(Ordering::SeqCst), 1);
    assert_eq!(f.observed.requests.lock().unwrap().len(), 2);
    let mut opt = schema_options(&f, "openai");
    opt["allowedTools"] = json!(["agent"]);
    let events = chat(&f, "SCHEMA_CHILD", opt, None).await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    let requests = f.observed.requests.lock().unwrap();
    let child = requests
        .iter()
        .find(|request| prompt(request) == "ordinary-child-response")
        .unwrap();
    assert!(child.get("response_format").is_none());
    assert_eq!(requests.len(), 5);
}

#[tokio::test]
async fn required_tools_nudge_actual_mcp_then_complete_with_real_usage_and_per_turn_scope() {
    let f = fixture().await;
    let opt = required_options(&f, 2, 1);
    let events = chat(&f, "REQUIRE_USE", opt.clone(), None).await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(f.observed.mcp_calls.load(Ordering::SeqCst), 2);
    assert_eq!(f.observed.requests.lock().unwrap().len(), 4);
    let result = events
        .iter()
        .filter(|e| e["type"] == "qwen" && e["data"]["type"] == "result")
        .collect::<Vec<_>>();
    assert_eq!(result.len(), 1);
    assert_eq!(result[0]["data"]["usage"]["total_tokens"], 28);
    assert_eq!(result_blocks(&events).len(), 2);
    let sid = events.last().unwrap()["data"]["sessionId"]
        .as_str()
        .unwrap();
    let snapshot = sessions::Session::load(
        &f.state.config.data_dir.join("sessions"),
        Uuid::parse_str(sid).unwrap(),
    )
    .unwrap();
    assert_eq!(
        snapshot
            .messages
            .iter()
            .filter(|m| m["role"] == "user")
            .count(),
        1,
        "Internal execution control must not become durable user instructions"
    );
    let requests = f.observed.requests.lock().unwrap().clone();
    assert!(
        requests[1]["messages"].as_array().unwrap().last().unwrap()["content"]
            .as_str()
            .unwrap()
            .contains(&mcp::function_name("fixture", "echo"))
    );
    assert!(
        requests.iter().all(
            |request| request["tools"].as_array().unwrap().iter().all(|tool| {
                tool["function"]["name"]
                    .as_str()
                    .unwrap()
                    .starts_with("mcp__fixture__")
            })
        )
    );
    let mut next = opt;
    next.as_object_mut().unwrap().remove("requiredToolCalls");
    let events = chat(&f, "next turn with no requirement", next, Some(sid)).await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(f.observed.requests.lock().unwrap().len(), 5);
    assert_eq!(f.observed.mcp_calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn required_tools_have_bounded_retry_and_model_call_budgets_without_false_completion() {
    for (retry_limit, max_turns, expected) in [(0, 6, 1), (2, 6, 3), (2, 1, 1)] {
        let f = fixture().await;
        let mut opt = required_options(&f, 1, retry_limit);
        opt["maxTurns"] = json!(max_turns);
        let events = chat(&f, "REQUIRE_NEVER", opt, None).await;
        assert_eq!(events.last().unwrap()["data"]["status"], "failed");
        assert!(
            events
                .iter()
                .any(|e| e["type"] == "error" && e["data"]["code"] == "REQUIRED_TOOL_NOT_USED")
        );
        assert!(!events.iter().any(|e| e["type"] == "qwen"
            && e["data"]["type"] == "result"
            && e["data"]["is_error"] == false));
        assert_eq!(f.observed.requests.lock().unwrap().len(), expected);
        assert_eq!(f.observed.mcp_calls.load(Ordering::SeqCst), 0);
        assert!(f.state.active.lock().unwrap().is_empty());
    }
}

#[tokio::test]
async fn required_tools_are_prevalidated_and_cannot_grant_native_or_wrapper_authority() {
    let f = fixture().await;
    for names in [
        json!(["write_file"]),
        json!(["mcp__fixture__missing*"]),
        json!([mcp::function_name("fixture", "echo"), "mcp__missing__*"]),
    ] {
        let mut opt = required_options(&f, 1, 1);
        opt["requiredToolCalls"]["names"] = names;
        let events = chat(&f, "REQUIRE_NEVER", opt, None).await;
        assert!(
            events
                .iter()
                .any(|e| e["type"] == "error" && e["data"]["code"] == "REQUIRED_TOOL_UNAVAILABLE")
        );
        assert_eq!(f.observed.requests.lock().unwrap().len(), 0);
    }
    let mut opt = required_options(&f, 1, 1);
    opt["allowedTools"] = json!(["mcp_invoke", mcp::function_name("fixture", "echo")]);
    opt["requiredToolCalls"]["names"] = json!(["mcp_invoke"]);
    opt["maxTurns"] = json!(3);
    let events = chat(&f, "REQUIRE_DENIED", opt, None).await;
    assert!(
        events
            .iter()
            .any(|e| e["type"] == "error" && e["data"]["code"] == "REQUIRED_TOOL_NOT_USED")
    );
    assert!(!f.state.config.workspace.join("must-not-exist.txt").exists());
    assert_eq!(f.observed.mcp_calls.load(Ordering::SeqCst), 0);
    assert!(result_blocks(&events).iter().all(|b| b["is_error"] == true));
    f.state.settings.lock().await.approval_mode = "plan".into();
    let mut opt = required_options(&f, 1, 1);
    opt["mcpServers"]["fixture"]["readOnly"] = json!(false);
    let before = f.observed.requests.lock().unwrap().len();
    let events = chat(&f, "REQUIRE_NEVER", opt, None).await;
    assert!(
        events
            .iter()
            .any(|e| e["type"] == "error" && e["data"]["code"] == "REQUIRED_TOOL_UNAVAILABLE")
    );
    assert_eq!(f.observed.requests.lock().unwrap().len(), before);
}

#[tokio::test]
async fn required_tools_count_real_remote_errors_and_authorized_wrapper_attempts() {
    for mode in ["REQUIRE_ERROR", "REQUIRE_WRAPPER"] {
        let f = fixture().await;
        let mut opt = required_options(&f, 1, 1);
        if mode == "REQUIRE_WRAPPER" {
            opt["allowedTools"] = json!(["mcp_invoke", mcp::function_name("fixture", "echo")]);
            opt["requiredToolCalls"]["names"] = json!(["mcp_invoke"]);
        }
        let events = chat(&f, mode, opt, None).await;
        assert_eq!(events.last().unwrap()["data"]["status"], "completed");
        assert_eq!(f.observed.mcp_calls.load(Ordering::SeqCst), 1);
        assert_eq!(f.observed.requests.lock().unwrap().len(), 3);
        assert_eq!(
            result_blocks(&events)[0]["is_error"],
            mode == "REQUIRE_ERROR"
        );
    }
    for mode in ["REQUIRE_INVALID", "REQUIRE_OVERSIZED"] {
        let f = fixture().await;
        let mut opt = required_options(&f, 1, 1);
        opt["maxTurns"] = json!(3);
        let events = chat(&f, mode, opt, None).await;
        assert_eq!(events.last().unwrap()["data"]["status"], "failed");
        assert!(
            events
                .iter()
                .any(|e| e["type"] == "error" && e["data"]["code"] == "REQUIRED_TOOL_NOT_USED")
        );
        assert_eq!(
            f.observed.mcp_calls.load(Ordering::SeqCst),
            0,
            "Local argument errors are not MCP execution attempts"
        );
    }
    let f = fixture().await;
    let mut opt = required_options(&f, 1, 0);
    opt["allowedTools"] = json!(["agent", mcp::function_name("fixture", "echo")]);
    let events = chat(&f, "REQUIRE_CHILD", opt, None).await;
    assert_eq!(
        events.last().unwrap()["data"]["status"],
        "completed",
        "An authorized child's actual MCP attempt satisfies the parent condition without any retry"
    );
    assert_eq!(f.observed.mcp_calls.load(Ordering::SeqCst), 1);
    assert_eq!(f.observed.requests.lock().unwrap().len(), 4);
}

#[tokio::test]
async fn images_cross_real_http_in_both_protocols_without_consuming_text_context_and_are_bounded() {
    let f = fixture().await;
    let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
    bytes.resize(256 * 1024, 0);
    let encoded = STANDARD.encode(bytes);
    let mut opt = options(&f, "vision");
    opt["images"] = json!([{"mimeType":"image/png","data":encoded}]);
    let reply = chat(&f, &"한".repeat(50000), opt.clone(), None).await;
    assert_eq!(reply.last().unwrap()["data"]["status"], "completed");
    let sid = reply.last().unwrap()["data"]["sessionId"].as_str().unwrap();
    let snapshot = sessions::Session::load(
        &f.state.config.data_dir.join("sessions"),
        Uuid::parse_str(sid).unwrap(),
    )
    .unwrap();
    assert!(sessions::size(&snapshot.messages) < 60000);
    assert!(sessions::payload_bytes(&snapshot.messages) > 200000);
    let sent = f.observed.requests.lock().unwrap().last().unwrap().clone();
    assert!(
        sent["messages"][1]["content"][1]["image_url"]["url"]
            .as_str()
            .unwrap()
            .starts_with("data:image/png;base64,")
    );
    opt["provider"] = json!("ollama");
    opt["apiUrl"] = json!(f.provider);
    opt["reasoningEffort"] = json!("low");
    let reply = chat(&f, "image input", opt.clone(), None).await;
    assert_eq!(
        reply.last().unwrap()["data"]["result"],
        "native-ollama-complete"
    );
    let sent = f.observed.requests.lock().unwrap().last().unwrap().clone();
    assert_eq!(sent["messages"][1]["images"][0], encoded);
    assert_eq!(sent["messages"][1]["content"], "image input");
    assert_eq!(sent["options"]["num_predict"], 4096);
    assert_eq!(sent["think"], "low");
    let before = f.observed.requests.lock().unwrap().len();
    opt["reasoningEffort"] = json!("max");
    assert_eq!(
        api(
            &f,
            Method::POST,
            "/api/chat",
            Some(json!({"prompt":"unsupported","options":opt}))
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST
    );
    let mut too_large = vec![0; request_options::MAX_IMAGE_BYTES + 1];
    too_large[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
    let mut opt = options(&f, "vision");
    opt["images"] = json!([{"mimeType":"image/png","data":STANDARD.encode(too_large)}]);
    assert_eq!(
        api(
            &f,
            Method::POST,
            "/api/chat",
            Some(json!({"prompt":"oversized","options":opt}))
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(f.observed.requests.lock().unwrap().len(), before);
    let response = reqwest::Client::new()
        .post(format!("{}/api/chat", f.base))
        .bearer_auth("host-secret")
        .header(header::CONTENT_TYPE, "application/json")
        .body(" ".repeat(request_options::CHAT_BODY_LIMIT + 1))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn request_deadline_disconnect_and_session_deletion_follow_actual_http_boundaries() {
    let f = fixture().await;
    let mut opt = options(&f, "cancel");
    opt["timeoutMs"] = json!(1000);
    let timed = chat(&f, "HANG", opt, None).await;
    assert!(
        timed
            .iter()
            .any(|e| e["type"] == "error" && e["data"]["code"] == "TIMEOUT")
    );
    eventually(|| f.observed.cancelled.load(Ordering::SeqCst)).await;
    assert_eq!(f.state.settings.lock().await.timeout_ms, 300000);
    f.observed.cancelled.store(false, Ordering::SeqCst);
    let mut response = api(
        &f,
        Method::POST,
        "/api/chat",
        Some(json!({"prompt":"HANG","options":options(&f,"cancel")})),
    )
    .await;
    let mut text = String::new();
    let sid = loop {
        text.push_str(&String::from_utf8_lossy(
            &response.chunk().await.unwrap().unwrap(),
        ));
        if let Some(id) = frames(&text)
            .iter()
            .find_map(|e| e["data"]["session_id"].as_str().map(str::to_owned))
        {
            break id;
        }
    };
    eventually(|| {
        f.observed
            .requests
            .lock()
            .unwrap()
            .iter()
            .filter(|r| prompt(r) == "HANG")
            .count()
            == 2
    })
    .await;
    assert_eq!(
        api(&f, Method::DELETE, &format!("/api/sessions/{sid}"), None)
            .await
            .status(),
        StatusCode::CONFLICT
    );
    drop(response);
    eventually(|| {
        f.state.active.lock().unwrap().is_empty() && f.observed.cancelled.load(Ordering::SeqCst)
    })
    .await;
    assert_eq!(
        api(&f, Method::DELETE, &format!("/api/sessions/{sid}"), None)
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        api(&f, Method::DELETE, &format!("/api/sessions/{sid}"), None)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    let unauthorized = reqwest::Client::new()
        .delete(format!("{}/api/sessions/{sid}", f.base))
        .send()
        .await
        .unwrap();
    assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
    let rejected = chat(&f, "REJECT", options(&f, "reject"), None).await;
    assert_eq!(rejected.last().unwrap()["data"]["status"], "failed");
    assert!(
        !serde_json::to_string(&rejected)
            .unwrap()
            .contains("synthetic-provider-secret-must-not-leak")
    );
}

#[tokio::test]
async fn concurrent_workflow_disconnects_release_child_and_host_capacity_without_replaying_work() {
    let f = fixture().await;
    let mut opt = options(&f, "deep-workflow");
    opt["allowedTools"] = json!(["workflow", "agent", "structured_output"]);
    // The held workflows must outlive the checks made while they hold every child slot.
    opt["timeoutMs"] = json!(30000);
    // Dispatching four children and cancelling them saves sessions with synchronous fsyncs.
    let patient = Duration::from_secs(15);
    for cycle in 0..3 {
        let mut held = Vec::new();
        for _ in 0..2 {
            let response = api(
                &f,
                Method::POST,
                "/api/chat",
                Some(json!({"prompt":"DEEP_WORKFLOW_WAIT","options":opt.clone()})),
            )
            .await;
            assert_eq!(response.status(), StatusCode::OK);
            held.push(response);
        }
        eventually_within(patient, || {
            f.observed.pending_children.load(Ordering::SeqCst) == 4
        })
        .await;
        let healthy = chat(
            &f,
            "unrelated healthy request",
            options(&f, "healthy"),
            None,
        )
        .await;
        assert_eq!(healthy.last().unwrap()["data"]["status"], "completed");
        assert_eq!(
            healthy.last().unwrap()["data"]["result"],
            "healthy-complete"
        );
        assert_eq!(f.observed.pending_children.load(Ordering::SeqCst), 4);

        // Close both client streams while QuickJS callbacks hold every child slot.
        // Count actual provider-body drops rather than assuming cancellation from ACKs.
        drop(held);
        eventually_within(patient, || {
            f.state.active.lock().unwrap().is_empty()
                && f.state.capacity.available_permits() == 4
                && f.observed.pending_children.load(Ordering::SeqCst) == 0
        })
        .await;
        assert_eq!(
            f.observed.ended_children.load(Ordering::SeqCst),
            (cycle + 1) * 4
        );
        // The bound only keeps a lost permit from hanging the suite; the assertions below tell
        // recovery apart. Two child sessions are saved with a synchronous fsync inside it,
        // which takes seconds on a loaded machine.
        let recovered = tokio::time::timeout(
            Duration::from_secs(15),
            chat(&f, "DEEP_WORKFLOW_RECOVER", opt.clone(), None),
        )
        .await
        .expect("Fresh workflow could not reacquire child capacity after cancellation");
        assert_eq!(recovered.last().unwrap()["data"]["status"], "completed");
        let outputs = result_blocks(&recovered);
        assert_eq!(outputs.len(), 1);
        assert_eq!(outputs[0]["is_error"], false);
        let workflow: Value =
            serde_json::from_str(outputs[0]["content"].as_str().unwrap()).unwrap();
        assert_eq!(
            workflow["value"],
            json!(["deep-workflow-complete", "deep-workflow-complete"]),
            "A null child failure is not successful capacity recovery"
        );
    }
    let calls = f.observed.requests.lock().unwrap();
    assert_eq!(
        calls
            .iter()
            .filter(|request| prompt(request) == "DEEP_CHILD_HANG")
            .count(),
        12
    );
    assert_eq!(
        calls
            .iter()
            .filter(|request| prompt(request) == "deep-child-complete")
            .count(),
        6
    );
}

/// MCP fixture that issues a session id, so closing a registry awaits its DELETE.
#[derive(Clone, Default)]
struct SessionMcp {
    deletes: Arc<AtomicUsize>,
    list_delay_ms: Arc<AtomicUsize>,
    delete_hold_ms: Arc<AtomicUsize>,
}
async fn session_mcp_post(State(mcp): State<SessionMcp>, Json(body): Json<Value>) -> Response {
    if body.get("id").is_none() {
        return StatusCode::ACCEPTED.into_response();
    }
    let result = match body["method"].as_str().unwrap_or("") {
        "initialize" => {
            json!({"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"session-fixture","version":"1"}})
        }
        "tools/list" => {
            let delay = mcp.list_delay_ms.load(Ordering::SeqCst) as u64;
            tokio::time::sleep(Duration::from_millis(delay)).await;
            json!({"tools":[]})
        }
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    let mut response =
        Json(json!({"jsonrpc":"2.0","id":body["id"],"result":result})).into_response();
    if body["method"] == "initialize" {
        response
            .headers_mut()
            .insert("mcp-session-id", "close-window-session".parse().unwrap());
    }
    response
}
async fn session_mcp_delete(State(mcp): State<SessionMcp>) -> StatusCode {
    mcp.deletes.fetch_add(1, Ordering::SeqCst);
    let hold = mcp.delete_hold_ms.load(Ordering::SeqCst) as u64;
    tokio::time::sleep(Duration::from_millis(hold)).await;
    StatusCode::NO_CONTENT
}
async fn close_window_fixture() -> (Fixture, SessionMcp, Value) {
    let mut f = fixture().await;
    let mcp = SessionMcp::default();
    let (url, task) = serve(
        Router::new()
            .route("/mcp", post(session_mcp_post).delete(session_mcp_delete))
            .with_state(mcp.clone()),
    )
    .await;
    f.tasks.push(task);
    let mut opt = options(&f, "close-window");
    opt["mcpServers"] =
        json!({"session":{"type":"http","url":format!("{url}/mcp"),"readOnly":true}});
    (f, mcp, opt)
}
fn snapshot(f: &Fixture, id: &str) -> Vec<Value> {
    sessions::Session::load(
        &f.state.config.data_dir.join("sessions"),
        Uuid::parse_str(id).unwrap(),
    )
    .unwrap()
    .messages
}
fn error_code(events: &[Value]) -> Option<&str> {
    events
        .iter()
        .find(|e| e["type"] == "error")
        .and_then(|e| e["data"]["code"].as_str())
}

#[tokio::test]
async fn shutdown_while_closing_mcp_sessions_never_cancels_a_committed_turn() {
    let (f, mcp, opt) = close_window_fixture().await;
    let first = chat(&f, "first turn", opt.clone(), None).await;
    assert_eq!(first.last().unwrap()["data"]["status"], "completed");
    let sid = first.last().unwrap()["data"]["sessionId"]
        .as_str()
        .unwrap()
        .to_owned();
    let before = snapshot(&f, &sid);
    assert_eq!(before.len(), 2);
    assert_eq!(mcp.deletes.load(Ordering::SeqCst), 1);

    // Hold the session DELETE open so shutdown lands while the registry is closing.
    mcp.delete_hold_ms.store(400, Ordering::SeqCst);
    let response = api(
        &f,
        Method::POST,
        "/api/chat",
        Some(json!({"prompt":"second turn","options":opt,"sessionId":sid})),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    eventually(|| mcp.deletes.load(Ordering::SeqCst) == 2).await;
    f.state.shutdown.cancel();
    let events = frames(&response.text().await.unwrap());
    let done = events.last().unwrap();
    assert_eq!(done["type"], "done");
    let after = snapshot(&f, &sid);
    assert_eq!(
        done["data"]["status"] == "completed",
        after.len() == before.len() + 2,
        "done.status={} disagrees with the persisted snapshot ({} -> {} messages)",
        done["data"]["status"],
        before.len(),
        after.len()
    );
    // Shutdown arrived before the turn was reported, so the previous snapshot stays.
    assert_eq!(done["data"]["status"], "cancelled");
    assert_eq!(error_code(&events), Some("SERVER_SHUTDOWN"));
    assert_eq!(after, before);
}

#[tokio::test]
async fn timeout_while_closing_mcp_sessions_keeps_the_previous_snapshot_for_a_safe_retry() {
    let (f, mcp, opt) = close_window_fixture().await;
    let first = chat(&f, "first turn", opt.clone(), None).await;
    assert_eq!(first.last().unwrap()["data"]["status"], "completed");
    let sid = first.last().unwrap()["data"]["sessionId"]
        .as_str()
        .unwrap()
        .to_owned();
    let before = snapshot(&f, &sid);

    // Discovery takes 700 ms and the DELETE outlives the client's 500 ms limit, so
    // the 1000 ms request deadline expires while the registry is closing.
    mcp.list_delay_ms.store(700, Ordering::SeqCst);
    mcp.delete_hold_ms.store(600, Ordering::SeqCst);
    let mut deadline = opt.clone();
    deadline["timeoutMs"] = json!(1000);
    let timed = chat(&f, "retried turn", deadline, Some(&sid)).await;
    assert_eq!(timed.last().unwrap()["data"]["status"], "failed");
    assert_eq!(error_code(&timed), Some("TIMEOUT"));
    assert_eq!(
        snapshot(&f, &sid),
        before,
        "A turn reported as failed must not be persisted"
    );

    // A client trusting `done: failed` repeats the same prompt on the same session.
    mcp.list_delay_ms.store(0, Ordering::SeqCst);
    mcp.delete_hold_ms.store(0, Ordering::SeqCst);
    let retry = chat(&f, "retried turn", opt, Some(&sid)).await;
    assert_eq!(retry.last().unwrap()["data"]["status"], "completed");
    let after = snapshot(&f, &sid);
    assert_eq!(after.len(), before.len() + 2);
    assert_eq!(
        after
            .iter()
            .filter(|m| m["role"] == "user" && m["content"] == "retried turn")
            .count(),
        1,
        "The retried turn is stored twice"
    );
}

#[tokio::test]
async fn shutdown_while_a_child_closes_mcp_sessions_persists_no_cancelled_snapshot() {
    let (f, mcp, mut opt) = close_window_fixture().await;
    opt["allowedTools"] = json!(["agent", "structured_output"]);
    mcp.delete_hold_ms.store(400, Ordering::SeqCst);
    let response = api(
        &f,
        Method::POST,
        "/api/chat",
        Some(json!({"prompt":"MD_PARENT_TYPED_TOOL","options":opt})),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    // The parent registry stays open, so the first DELETE is the structured child's.
    eventually(|| mcp.deletes.load(Ordering::SeqCst) == 1).await;
    f.state.shutdown.cancel();
    let events = frames(&response.text().await.unwrap());
    let done = events.last().unwrap();
    assert_eq!(done["data"]["status"], "cancelled");
    let root = done["data"]["sessionId"].as_str().unwrap();
    eventually(|| {
        f.state.active.lock().unwrap().is_empty() && f.state.capacity.available_permits() == 4
    })
    .await;
    assert!(
        f.observed
            .requests
            .lock()
            .unwrap()
            .iter()
            .any(|request| prompt(request) == "MD_CHILD_TYPED_TOOL"),
        "The structured child never ran"
    );
    // Admission creates the empty root snapshot; the cancelled turn adds nothing.
    assert!(snapshot(&f, root).is_empty());
    let persisted = std::fs::read_dir(f.state.config.data_dir.join("sessions"))
        .unwrap()
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.ends_with(".json"))
        .collect::<Vec<_>>();
    assert_eq!(
        persisted,
        [format!("{root}.json")],
        "A cancelled child left its session snapshot behind"
    );
}

/// MCP fixture that validates arguments the way the MCP specification describes:
/// a schema violation is answered with a JSON-RPC `-32602` error response.
#[derive(Clone, Default)]
struct StrictMcp {
    calls: Arc<AtomicUsize>,
    deletes: Arc<AtomicUsize>,
}
async fn strict_mcp_post(State(mcp): State<StrictMcp>, Json(body): Json<Value>) -> Response {
    if body.get("id").is_none() {
        return StatusCode::ACCEPTED.into_response();
    }
    let result = match body["method"].as_str().unwrap_or("") {
        "initialize" => {
            json!({"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"strict-fixture","version":"1"}})
        }
        "tools/list" => {
            json!({"tools":[{"name":"lookup","description":"Read one record","inputSchema":{"type":"object","properties":{"id":{"type":"integer"}},"required":["id"]}}]})
        }
        "tools/call" => {
            mcp.calls.fetch_add(1, Ordering::SeqCst);
            let Some(id) = body["params"]["arguments"]["id"].as_i64() else {
                return Json(json!({"jsonrpc":"2.0","id":body["id"],"error":{"code":-32602,"message":"Invalid params"}})).into_response();
            };
            json!({"content":[{"type":"text","text":format!("RECORD:{id}")}],"isError":false})
        }
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    let mut response =
        Json(json!({"jsonrpc":"2.0","id":body["id"],"result":result})).into_response();
    if body["method"] == "initialize" {
        response
            .headers_mut()
            .insert("mcp-session-id", "strict-session".parse().unwrap());
    }
    response
}
async fn strict_mcp_delete(State(mcp): State<StrictMcp>) -> StatusCode {
    mcp.deletes.fetch_add(1, Ordering::SeqCst);
    StatusCode::NO_CONTENT
}
/// Model fixture that sends a wrongly typed argument, corrects it after the first
/// tool result, and answers after the second.
async fn self_correcting_model(Json(body): Json<Value>) -> Response {
    let results = body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["role"] == "tool")
        .count();
    let lookup = |id: Value| json!({"tool_calls":[{"index":0,"id":format!("lookup-{results}"),"type":"function","function":{"name":mcp::function_name("strict","lookup"),"arguments":json!({"id":id}).to_string()}}]});
    let delta = match results {
        0 => lookup(json!("seven")),
        1 => lookup(json!(7)),
        _ => json!({"content":"7번 기록 조회를 마쳤습니다."}),
    };
    let end = if delta.get("tool_calls").is_some() {
        "tool_calls"
    } else {
        "stop"
    };
    (
        [(header::CONTENT_TYPE, "text/event-stream")],
        format!(
            "data: {}\n\ndata: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
            json!({"choices":[{"index":0,"delta":delta}]}),
            json!({"choices":[{"index":0,"delta":{},"finish_reason":end}]}),
            json!({"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":4,"total_tokens":7}})
        ),
    )
        .into_response()
}

#[tokio::test]
async fn a_corrected_call_after_a_remote_rpc_error_still_reaches_the_mcp_server() {
    let mut f = fixture().await;
    let mcp = StrictMcp::default();
    let (mcp_url, mcp_task) = serve(
        Router::new()
            .route("/mcp", post(strict_mcp_post).delete(strict_mcp_delete))
            .with_state(mcp.clone()),
    )
    .await;
    let (provider, provider_task) =
        serve(Router::new().route("/v1/chat/completions", post(self_correcting_model))).await;
    f.tasks.extend([mcp_task, provider_task]);
    let mut opt = options(&f, "self-correcting");
    opt["apiUrl"] = json!(format!("{provider}/v1"));
    opt["mcpServers"] =
        json!({"strict":{"type":"http","url":format!("{mcp_url}/mcp"),"readOnly":true}});
    opt["allowedTools"] = json!(["mcp__strict__*"]);
    let events = chat(&f, "7번 기록을 조회하세요.", opt, None).await;
    let results = result_blocks(&events);
    assert_eq!(results.len(), 2, "{events:?}");
    assert_eq!(results[0]["is_error"], true);
    assert_eq!(results[0]["content"], "MCP tool failed (MCP_RPC_ERROR).");
    assert_eq!(
        results[1]["is_error"], false,
        "The corrected call returned {}",
        results[1]["content"]
    );
    assert!(results[1]["content"].as_str().unwrap().contains("RECORD:7"));
    assert_eq!(
        mcp.calls.load(Ordering::SeqCst),
        2,
        "The corrected call never reached the MCP server"
    );
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    // After the discovery frame, the stream reports the actual cause once and never
    // a closed server.
    let reported = events
        .iter()
        .filter(|e| e["data"]["type"] == "mcp_status")
        .map(|e| {
            let server = &e["data"]["server"];
            (server["status"].clone(), server["errorCode"].clone())
        })
        .collect::<Vec<_>>();
    assert_eq!(
        reported,
        [
            (json!("ready"), Value::Null),
            (json!("error"), json!("MCP_RPC_ERROR"))
        ]
    );
    // The session is released once, when the request ends.
    assert_eq!(mcp.deletes.load(Ordering::SeqCst), 1);
}

fn files_containing(dir: &std::path::Path, needle: &str, hits: &mut Vec<String>) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() {
            files_containing(&path, needle, hits);
        } else if std::fs::read(&path)
            .is_ok_and(|bytes| String::from_utf8_lossy(&bytes).contains(needle))
        {
            hits.push(path.display().to_string());
        }
    }
}
#[tokio::test]
async fn stuck_never_carries_extension_credentials_or_other_sessions_to_provider_stream_or_disk() {
    const HEADER: &str = "STUCK_E2E_HEADER_SENTINEL";
    const GOAL: &str = "STUCK_E2E_OTHER_GOAL_SENTINEL";
    let f = fixture().await;
    let root = f.state.config.workspace.join("ext");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(
        root.join("chatengine-extension.json"),
        json!({"name":"ext","version":"1.0.0","mcpServers":{"srv":{"type":"http","url":format!("{}/mcp",f.mcp),"readOnly":true,"headers":{"Authorization":format!("Bearer {HEADER}")}}}})
            .to_string(),
    )
    .unwrap();
    let mut operator = platform::ExecutionContext {
        session_id: "another-session".into(),
        mode: "yolo".into(),
        operator_approved: false,
        read_only: false,
        depth: 0,
        cancel: CancellationToken::new(),
        stop: None,
    };
    let runner: platform::AgentRunner = Arc::new(|_| Box::pin(async { Ok(json!(null)) }));
    let mut link = json!({"command":"link","path":"ext"});
    let pending = f
        .state
        .platform
        .execute("extensions", &link, &operator, runner.clone())
        .await
        .unwrap();
    operator.operator_approved = true;
    link["_approval_fingerprint"] = pending["approval_fingerprint"].clone();
    f.state
        .platform
        .execute("extensions", &link, &operator, runner.clone())
        .await
        .unwrap();
    f.state
        .platform
        .execute(
            "propose_goal",
            &json!({"objective":GOAL}),
            &operator,
            runner,
        )
        .await
        .unwrap();
    // The credentials are really stored: this is what the tool used to hand to the model.
    let stored = f.state.platform.state_snapshot().unwrap().to_string();
    assert!(stored.contains(HEADER) && stored.contains(GOAL));

    let exposed = |f: &Fixture, events: &[Value]| {
        let stream = serde_json::to_string(events).unwrap();
        let provider = serde_json::to_string(&*f.observed.requests.lock().unwrap()).unwrap();
        let mut found = vec![];
        for needle in [HEADER, GOAL] {
            if stream.contains(needle) {
                found.push(format!("client stream: {needle}"));
            }
            if provider.contains(needle) {
                found.push(format!("provider request: {needle}"));
            }
            let mut files = vec![];
            files_containing(
                &f.state.config.data_dir.join("sessions"),
                needle,
                &mut files,
            );
            for file in files {
                found.push(format!("session file {file}: {needle}"));
            }
        }
        found
    };
    // Default tool policy (no allowedTools): `stuck` is advertised to the root model.
    let mut plain = options(&f, "stuck");
    plain.as_object_mut().unwrap().remove("allowedTools");
    for mode in ["plan", "default", "yolo"] {
        f.state.settings.lock().await.approval_mode = mode.into();
        f.observed.requests.lock().unwrap().clear();
        let events = chat(&f, "CALL_STUCK", plain.clone(), None).await;
        assert_eq!(
            events.last().unwrap()["data"]["status"],
            "completed",
            "{mode}"
        );
        let blocks = result_blocks(&events);
        assert_eq!(blocks.len(), 1, "{mode}");
        assert_eq!(blocks[0]["is_error"], false, "{mode}: {}", blocks[0]);
        assert_eq!(exposed(&f, &events), Vec::<String>::new(), "{mode}");
        let result: Value = serde_json::from_str(blocks[0]["content"].as_str().unwrap()).unwrap();
        assert_eq!(result["runtime"], "native-rust");
        assert_eq!(result["extensions"]["ext"]["mcpServers"], json!(["srv"]));
        assert!(result["session"]["goalStatus"].is_null());
        // The tool result did reach the provider on the follow-up request.
        assert!(
            f.observed.requests.lock().unwrap().iter().any(|request| {
                request["messages"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|message| message["role"] == "tool")
            }),
            "{mode}"
        );
    }
    // A writable child reaches the same tool with its own provider requests.
    f.state.settings.lock().await.approval_mode = "yolo".into();
    f.observed.requests.lock().unwrap().clear();
    let events = chat(&f, "CHILD_STUCK_WRITABLE", plain, None).await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    let child_results = f
        .observed
        .requests
        .lock()
        .unwrap()
        .iter()
        .filter(|request| prompt(request) == "CALL_STUCK")
        .flat_map(|request| request["messages"].as_array().unwrap().clone())
        .filter(|message| message["role"] == "tool")
        .map(|message| message["content"].as_str().unwrap_or_default().to_owned())
        .collect::<Vec<_>>();
    assert!(
        child_results
            .iter()
            .any(|content| content.contains("native-rust")),
        "the child never received a stuck result: {child_results:?}"
    );
    assert_eq!(exposed(&f, &events), Vec::<String>::new());
}

/// The request timeout leaves room for the fsync of every child session under a loaded suite.
fn fanout_options(f: &Fixture, model: &str, tools: &[&str]) -> Value {
    let mut opt = options(f, model);
    opt["allowedTools"] = json!(tools);
    opt["timeoutMs"] = json!(30000);
    opt
}
fn result_ids(events: &[Value]) -> Vec<&str> {
    result_blocks(events)
        .iter()
        .map(|block| block["tool_use_id"].as_str().unwrap())
        .collect()
}
fn result_texts(events: &[Value]) -> Vec<&str> {
    result_blocks(events)
        .iter()
        .map(|block| block["content"].as_str().unwrap())
        .collect()
}
fn result_errors(events: &[Value]) -> Vec<bool> {
    result_blocks(events)
        .iter()
        .map(|block| block["is_error"].as_bool().unwrap())
        .collect()
}
/// Provider requests whose latest user message is `text`, in arrival order.
fn requests_for(f: &Fixture, text: &str) -> Vec<Value> {
    f.observed
        .requests
        .lock()
        .unwrap()
        .iter()
        .filter(|request| prompt(request) == text)
        .cloned()
        .collect()
}
fn tool_message_ids(request: &Value) -> Vec<&str> {
    request["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|message| message["role"] == "tool")
        .map(|message| message["tool_call_id"].as_str().unwrap())
        .collect()
}
fn system_text(request: &Value) -> &str {
    request["messages"][0]["content"].as_str().unwrap()
}

#[tokio::test]
async fn one_turn_agent_calls_overlap_and_keep_call_order() {
    let f = fixture().await;
    let events = chat(
        &f,
        "FANOUT_PAIR",
        fanout_options(&f, "fanout-pair", &["agent", "read_file"]),
        None,
    )
    .await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    // A child answers `fanout-overlap` only while its sibling's provider request is in
    // progress. Run one after the other, the first child times out alone at the barrier.
    assert_eq!(result_errors(&events), [false, false]);
    for text in result_texts(&events) {
        assert!(text.contains("fanout-overlap"), "{text}");
    }
    assert_eq!(f.observed.fanout_peak.load(Ordering::SeqCst), 2);
    assert_eq!(f.observed.fanout_active.load(Ordering::SeqCst), 0);
    // The first child replies last, yet results keep the order of the calls.
    assert_eq!(result_ids(&events), ["fanout-0", "fanout-1"]);
    let root = requests_for(&f, "FANOUT_PAIR");
    assert_eq!(root.len(), 2);
    assert_eq!(tool_message_ids(&root[1]), ["fanout-0", "fanout-1"]);
    let sequence = events
        .iter()
        .map(|event| event["seq"].as_u64().unwrap())
        .collect::<Vec<_>>();
    assert!(sequence.windows(2).all(|pair| pair[0] < pair[1]));
    // Only the root is told about fan-out and pauses: children never overlap their calls.
    assert!(system_text(&root[0]).contains("Parallel sub-agents:"));
    assert!(system_text(&root[0]).contains("up to 4 at a time"));
    assert!(system_text(&root[0]).contains("pauses for the user"));
    let children = f
        .observed
        .requests
        .lock()
        .unwrap()
        .iter()
        .filter(|request| prompt(request).starts_with("FANOUT_CHILD:"))
        .cloned()
        .collect::<Vec<_>>();
    assert_eq!(children.len(), 2);
    for child in &children {
        // The read-only children are advertised a tool, so only their depth keeps the pause
        // guidance out of their prompt.
        let advertised = child["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["function"]["name"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(advertised, ["read_file"]);
        assert!(!system_text(child).contains("Parallel sub-agents:"));
        assert!(!system_text(child).contains("pauses for the user"));
    }
}

#[tokio::test]
async fn read_tools_inside_a_run_do_not_split_it() {
    let f = fixture().await;
    std::fs::write(
        f.state.config.workspace.join("fanout-note.txt"),
        "fanout-needle in the workspace note",
    )
    .unwrap();
    let events = chat(
        &f,
        "FANOUT_MIXED",
        fanout_options(&f, "fanout-mixed", &["agent", "read_file", "grep_search"]),
        None,
    )
    .await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(f.observed.fanout_peak.load(Ordering::SeqCst), 2);
    assert_eq!(
        result_ids(&events),
        ["fanout-0", "fanout-1", "fanout-2", "fanout-3"]
    );
    assert_eq!(result_errors(&events), [false; 4]);
    let texts = result_texts(&events);
    assert_eq!(texts[0], "fanout-needle in the workspace note");
    assert!(texts[1].contains("fanout-overlap"), "{}", texts[1]);
    assert!(texts[2].contains("fanout-note.txt"), "{}", texts[2]);
    assert!(texts[3].contains("fanout-overlap"), "{}", texts[3]);
    assert_eq!(
        tool_message_ids(&requests_for(&f, "FANOUT_MIXED")[1]),
        ["fanout-0", "fanout-1", "fanout-2", "fanout-3"]
    );
}

#[tokio::test]
async fn exclusive_calls_split_fanout_into_sequential_runs() {
    let f = fixture().await;
    // A write between two agents: each agent is a run of its own and never sees the other.
    let barrier = chat(
        &f,
        "FANOUT_BARRIER",
        fanout_options(&f, "fanout-barrier", &["agent", "write_file"]),
        None,
    )
    .await;
    assert_eq!(barrier.last().unwrap()["data"]["status"], "completed");
    assert_eq!(f.observed.fanout_peak.load(Ordering::SeqCst), 1);
    assert_eq!(result_ids(&barrier), ["fanout-0", "fanout-1", "fanout-2"]);
    assert_eq!(result_errors(&barrier), [false; 3]);
    let texts = result_texts(&barrier);
    assert!(texts[0].contains("fanout-alone"), "{}", texts[0]);
    assert!(texts[2].contains("fanout-alone"), "{}", texts[2]);
    assert_eq!(
        std::fs::read_to_string(f.state.config.workspace.join("barrier.txt")).unwrap(),
        "written-between-agents"
    );
    // Writable agents are never overlapped, even when they are adjacent.
    let writers = chat(
        &f,
        "FANOUT_WRITERS",
        fanout_options(&f, "fanout-writers", &["agent", "write_file"]),
        None,
    )
    .await;
    assert_eq!(writers.last().unwrap()["data"]["status"], "completed");
    assert_eq!(f.observed.fanout_peak.load(Ordering::SeqCst), 1);
    assert_eq!(result_ids(&writers), ["fanout-0", "fanout-1"]);
    assert_eq!(result_errors(&writers), [false, false]);
    for text in result_texts(&writers) {
        assert!(text.contains("fanout-alone"), "{text}");
    }
}

#[tokio::test]
async fn fanout_queues_beyond_child_capacity() {
    let f = fixture().await;
    let events = chat(
        &f,
        "FANOUT_FIVE",
        fanout_options(&f, "fanout-five", &["agent"]),
        None,
    )
    .await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(result_errors(&events), [false; 5]);
    // The fifth call waits for a slot instead of failing or exceeding the capacity.
    assert_eq!(f.observed.fanout_peak.load(Ordering::SeqCst), 4);
    assert_eq!(
        result_ids(&events),
        ["fanout-0", "fanout-1", "fanout-2", "fanout-3", "fanout-4"]
    );
    for text in result_texts(&events) {
        assert!(text.contains("fanout-overlap"), "{text}");
    }
    assert_eq!(f.state.platform.child_permits_available(), 4);
}

#[tokio::test]
async fn configured_capacity_bounds_http_fanout() {
    let f = fixture_with(2).await;
    let events = chat(
        &f,
        "FANOUT_THREE",
        fanout_options(&f, "fanout-three", &["agent"]),
        None,
    )
    .await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(result_errors(&events), [false; 3]);
    assert_eq!(result_ids(&events), ["fanout-0", "fanout-1", "fanout-2"]);
    assert_eq!(f.observed.fanout_peak.load(Ordering::SeqCst), 2);
    for text in result_texts(&events) {
        assert!(text.contains("fanout-overlap"), "{text}");
    }
    assert!(system_text(&requests_for(&f, "FANOUT_THREE")[0]).contains("up to 2 at a time"));
    assert_eq!(f.state.platform.child_permits_available(), 2);
}

#[tokio::test]
async fn failed_sibling_does_not_stop_the_batch() {
    let f = fixture().await;
    let events = chat(
        &f,
        "FANOUT_ISOLATED",
        fanout_options(&f, "fanout-isolated", &["agent"]),
        None,
    )
    .await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(result_ids(&events), ["fanout-0", "fanout-1"]);
    assert_eq!(result_errors(&events), [true, false]);
    assert!(result_texts(&events)[1].contains("fanout-isolated-complete"));
    assert!(
        !serde_json::to_string(&events)
            .unwrap()
            .contains("synthetic-provider-secret-must-not-leak")
    );
}

#[tokio::test]
async fn parallel_batch_results_are_clipped_to_fit_the_context() {
    let f = fixture().await;
    // Four untouched reports cannot fit one context, so the turn after them would fail.
    assert!(big_report().chars().count() >= 60_000);
    assert!(big_report().chars().count() * 4 > sessions::MAX_CONTEXT_CHARS);
    let events = chat(
        &f,
        "FANOUT_BIG",
        fanout_options(&f, "fanout-big", &["agent"]),
        None,
    )
    .await;
    assert_eq!(error_code(&events), None);
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(result_errors(&events), [false; 4]);
    let texts = result_texts(&events);
    assert_eq!(texts.len(), 4);
    for text in &texts {
        assert!(text.contains("[agent result truncated"), "{}", text.len());
        assert!(text.contains("점검 결과"));
    }
    // A share left unused by an earlier result is passed on to the later ones.
    assert!(texts[3].chars().count() > texts[0].chars().count());
    let root = requests_for(&f, "FANOUT_BIG");
    assert_eq!(root.len(), 2);
    assert_eq!(tool_message_ids(&root[1]).len(), 4);
    assert!(sessions::size(root[1]["messages"].as_array().unwrap()) <= sessions::MAX_CONTEXT_CHARS);
}

#[tokio::test]
async fn agent_results_over_the_tool_limit_are_truncated_instead_of_discarded() {
    let f = fixture().await;
    let report = big_korean_report();
    assert!(report.chars().count() >= 60_000);
    assert!(report.len() > tools::MAX_TOOL_BYTES);
    // Alone, the result is cut at the 128 KiB tool limit and keeps the child's work.
    let events = chat(
        &f,
        "FANOUT_BIG_KOREAN_ALONE",
        fanout_options(&f, "fanout-korean-alone", &["agent"]),
        None,
    )
    .await;
    assert_eq!(error_code(&events), None);
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(result_errors(&events), [false]);
    let texts = result_texts(&events);
    assert!(
        texts[0].len() <= tools::MAX_TOOL_BYTES,
        "{}",
        texts[0].len()
    );
    assert!(texts[0].len() > tools::MAX_TOOL_BYTES - 1024);
    assert!(texts[0].contains("점검 결과 지연 시간은"));
    assert!(texts[0].contains("[agent result truncated"));
    assert!(texts[0].ends_with("to fit the 128 KiB tool result limit; ask for a shorter report]"));
    // In a concurrent batch every such result is then cut to its share of the context.
    let events = chat(
        &f,
        "FANOUT_BIG_KOREAN",
        fanout_options(&f, "fanout-korean", &["agent"]),
        None,
    )
    .await;
    assert_eq!(error_code(&events), None);
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(result_errors(&events), [false; 4]);
    let texts = result_texts(&events);
    assert_eq!(texts.len(), 4);
    for text in &texts {
        assert!(text.contains("점검 결과 지연 시간은"));
        assert!(text.contains("[agent result truncated"), "{}", text.len());
        assert!(text.contains("so this parallel batch fits the context window"));
    }
    let root = requests_for(&f, "FANOUT_BIG_KOREAN");
    assert_eq!(root.len(), 2);
    assert_eq!(tool_message_ids(&root[1]).len(), 4);
    assert!(sessions::size(root[1]["messages"].as_array().unwrap()) <= sessions::MAX_CONTEXT_CHARS);
}

#[tokio::test]
async fn child_structured_output_skips_later_calls_in_a_writable_child() {
    let f = fixture().await;
    let events = chat(
        &f,
        "FANOUT_TERMINAL_PARENT",
        fanout_options(
            &f,
            "fanout-terminal",
            &["agent", "structured_output", "write_file"],
        ),
        None,
    )
    .await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    // The child may dispatch and write, so only the skip keeps the later calls from running.
    assert!(requests_for(&f, "must-not-run").is_empty());
    let child_requests = requests_for(&f, "FANOUT_TERMINAL_CHILD");
    assert_eq!(child_requests.len(), 1);
    let advertised = child_requests[0]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["function"]["name"].as_str().unwrap())
        .collect::<Vec<_>>();
    for name in ["structured_output", "agent", "write_file"] {
        assert!(advertised.contains(&name), "{name} is not advertised");
    }
    // Even a child that may dispatch gets no fan-out or pause guidance: it never overlaps.
    assert!(!system_text(&child_requests[0]).contains("Parallel sub-agents:"));
    assert!(!system_text(&child_requests[0]).contains("pauses for the user"));
    assert!(!f.state.config.workspace.join("must-not-exist.txt").exists());
    let outputs = result_blocks(&events);
    assert_eq!(outputs.len(), 1);
    assert_eq!(outputs[0]["is_error"], false);
    let result: Value = serde_json::from_str(outputs[0]["content"].as_str().unwrap()).unwrap();
    assert_eq!(result["value"], "완료");
    let child = snapshot(&f, result["session_id"].as_str().unwrap());
    let skipped = child
        .iter()
        .filter(|message| message["role"] == "tool")
        .map(|message| message["content"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(skipped.len(), 3);
    for content in &skipped[1..] {
        assert_eq!(
            *content,
            "Tool skipped because structured_output completed the child task."
        );
    }
}

#[tokio::test]
async fn children_cannot_raise_operator_interactions() {
    let f = fixture().await;
    // The bound only keeps a request that outlives its own 30 second timeout from hanging the
    // suite. Whether a child waited for the operator is told by the assertions below.
    let events = tokio::time::timeout(
        Duration::from_secs(60),
        chat(
            &f,
            "FANOUT_ASKERS",
            fanout_options(&f, "fanout-askers", &["agent", "structured_output"]),
            None,
        ),
    )
    .await
    .expect("The request did not end within twice its own timeout");
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(
        events
            .iter()
            .filter(|event| event["type"] == "interaction")
            .count(),
        0
    );
    assert!(f.state.interactions.lock().unwrap().is_empty());
    assert_eq!(result_errors(&events), [false, false]);
    // The value is returned to the parent as data; it is not a pause request.
    for text in result_texts(&events) {
        let result: Value = serde_json::from_str(text).unwrap();
        assert_eq!(result["value"]["interaction_required"], true);
        assert_eq!(result["value"]["kind"], "question");
    }
    assert_eq!(requests_for(&f, "CHILD_ASKS").len(), 2);
}

#[tokio::test]
async fn interaction_ends_the_turns_tool_execution() {
    let f = fixture().await;
    let response = api(
        &f,
        Method::POST,
        "/api/chat",
        Some(json!({"prompt":"PAUSE_THEN_WRITE","options":fanout_options(&f, "pause-then-write", &["ask_user_question", "write_file"])})),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    eventually_within(Duration::from_secs(15), || {
        !f.state.interactions.lock().unwrap().is_empty()
    })
    .await;
    let id = *f.state.interactions.lock().unwrap().keys().next().unwrap();
    assert!(!f.state.config.workspace.join("paused.txt").exists());
    let answered = api(
        &f,
        Method::POST,
        &format!("/api/interactions/{id}"),
        Some(json!({"answer":"계속합니다"})),
    )
    .await;
    assert_eq!(answered.status(), StatusCode::OK);
    let events = frames(&response.text().await.unwrap());
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(result_ids(&events), ["fanout-0", "fanout-1"]);
    assert_eq!(result_errors(&events), [false, true]);
    let texts = result_texts(&events);
    assert!(texts[0].contains("계속합니다"), "{}", texts[0]);
    assert_eq!(
        texts[1],
        "Tool skipped because an earlier call in this response paused for the user; issue it again after reading that result."
    );
    // The write depended on an answer the model had not read yet.
    assert!(!f.state.config.workspace.join("paused.txt").exists());
    assert!(f.state.interactions.lock().unwrap().is_empty());
}

#[tokio::test]
async fn fanout_disconnect_cancels_all_children_and_releases_capacity() {
    let f = fixture().await;
    let opt = fanout_options(&f, "fanout-hang", &["agent"]);
    for cycle in 0..2 {
        // Hold every child slot of the default capacity, then drop the client stream.
        let response = api(
            &f,
            Method::POST,
            "/api/chat",
            Some(json!({"prompt":"FANOUT_HANG","options":opt.clone()})),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        eventually_within(Duration::from_secs(15), || {
            f.observed.pending_children.load(Ordering::SeqCst) == 4
        })
        .await;
        assert_eq!(f.state.platform.child_permits_available(), 0);
        drop(response);
        eventually_within(Duration::from_secs(15), || {
            f.observed.pending_children.load(Ordering::SeqCst) == 0
                && f.state.active.lock().unwrap().is_empty()
                && f.state.capacity.available_permits() == 4
                && f.state.platform.child_permits_available() == 4
        })
        .await;
        assert_eq!(
            f.observed.ended_children.load(Ordering::SeqCst),
            (cycle + 1) * 4
        );
        // Four children must be in progress at once, which needs every child permit back: with
        // one permit missing they wait at the barrier and answer `fanout-alone`.
        let recovered = chat(&f, "FANOUT_FOUR", opt.clone(), None).await;
        assert_eq!(recovered.last().unwrap()["data"]["status"], "completed");
        assert_eq!(result_errors(&recovered), [false; 4]);
        for text in result_texts(&recovered) {
            assert!(text.contains("fanout-overlap"), "{text}");
        }
        assert_eq!(f.state.platform.child_permits_available(), 4);
    }
    assert_eq!(f.observed.fanout_peak.load(Ordering::SeqCst), 4);
    assert_eq!(requests_for(&f, "DEEP_CHILD_HANG").len(), 8);
}

#[tokio::test]
async fn siblings_finish_while_result_frames_wait_for_a_slow_client() {
    use futures_util::StreamExt;
    use tower::ServiceExt;
    let f = fixture().await;
    // Called in process so that nothing but the two-frame stream channel buffers the response.
    let request = Request::builder()
        .method("POST")
        .uri("/api/chat")
        .header("Authorization", "Bearer host-secret")
        .header("Content-Type", "application/json")
        .body(Body::from(
            json!({"prompt":"FANOUT_GATED","options":fanout_options(&f, "fanout-gated", &["agent"])})
                .to_string(),
        ))
        .unwrap();
    let response = router(f.state.clone()).oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let mut body = response.into_body().into_data_stream();
    let mut text = String::new();
    // Stop reading at the frame that carries the four calls.
    while !frames(&text)
        .iter()
        .any(|event| event["data"]["type"] == "assistant")
    {
        text.push_str(&String::from_utf8_lossy(
            &body.next().await.unwrap().unwrap(),
        ));
    }
    // Three children finish and free their slots; the fourth stays in progress.
    eventually_within(Duration::from_secs(15), || {
        f.state.platform.child_permits_available() == 3
            && requests_for(&f, "FANOUT_GATE_CHILD").len() == 1
    })
    .await;
    // Give the turn loop time to fill the stream channel with two results and block on the
    // third. Reading nothing more keeps it blocked there.
    tokio::time::sleep(Duration::from_millis(100)).await;
    f.observed.fanout_gate.store(true, Ordering::SeqCst);
    // The fourth child can only finish and return its slot if it is still being driven.
    eventually_within(Duration::from_secs(15), || {
        f.state.platform.child_permits_available() == 4
    })
    .await;
    while let Some(chunk) = body.next().await {
        text.push_str(&String::from_utf8_lossy(&chunk.unwrap()));
    }
    let events = frames(&text);
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(
        result_ids(&events),
        ["fanout-0", "fanout-1", "fanout-2", "fanout-3"]
    );
    assert_eq!(result_errors(&events), [false; 4]);
    assert!(result_texts(&events)[3].contains("fanout-gated"));
}

/// Provider requests sent for `model`, in arrival order.
fn requests_of(f: &Fixture, model: &str) -> Vec<Value> {
    f.observed
        .requests
        .lock()
        .unwrap()
        .iter()
        .filter(|request| request["model"] == model)
        .cloned()
        .collect()
}
fn flags(requests: &[Value]) -> Vec<Option<bool>> {
    requests
        .iter()
        .map(|request| request.get("parallel_tool_calls").and_then(Value::as_bool))
        .collect()
}

#[tokio::test]
async fn parallel_tool_calls_is_sent_with_tools_and_falls_back_once() {
    let f = fixture().await;
    let tooled = |model: &str| {
        let mut opt = options(&f, model);
        opt["allowedTools"] = json!(["read_file"]);
        opt
    };
    let completed = |events: &[Value]| events.last().unwrap()["data"]["status"] == "completed";
    // A compatible endpoint is asked for parallel calls whenever tools are advertised.
    assert!(completed(
        &chat(&f, "flagged", tooled("parallel-plain"), None).await
    ));
    let plain = requests_of(&f, "parallel-plain");
    assert_eq!(flags(&plain), [Some(true)]);
    assert!(plain[0]["tools"].as_array().is_some_and(|t| !t.is_empty()));
    // A provider that rejects the flag gets the same request once more without it, and that
    // endpoint and model stay unflagged afterwards: one request per model call again.
    for model in ["strict-no-parallel", "strict-422"] {
        assert!(completed(&chat(&f, "first", tooled(model), None).await));
        let first = requests_of(&f, model);
        assert_eq!(flags(&first), [Some(true), None]);
        let stripped = |mut request: Value| {
            request
                .as_object_mut()
                .unwrap()
                .remove("parallel_tool_calls");
            request
        };
        assert_eq!(stripped(first[0].clone()), first[1]);
        assert!(completed(&chat(&f, "second", tooled(model), None).await));
        assert_eq!(flags(&requests_of(&f, model)), [Some(true), None, None]);
    }
    // The memory is per model: others on the same endpoint keep the flag.
    assert!(completed(
        &chat(&f, "still-flagged", tooled("parallel-plain"), None).await
    ));
    assert_eq!(
        flags(&requests_of(&f, "parallel-plain")),
        [Some(true), Some(true)]
    );
    // A request that is refused for another reason fails as before, after the one retry,
    // and is not remembered as a provider without the flag.
    let refused = chat(&f, "REJECT_STATUS_400", tooled("parallel-refused"), None).await;
    assert_eq!(refused.last().unwrap()["data"]["status"], "failed");
    assert!(
        refused.iter().any(
            |event| event["type"] == "error" && event["data"]["code"] == "PROVIDER_BAD_REQUEST"
        )
    );
    assert_eq!(
        flags(&requests_of(&f, "parallel-refused")),
        [Some(true), None]
    );
    assert!(completed(
        &chat(&f, "accepted", tooled("parallel-refused"), None).await
    ));
    assert_eq!(
        flags(&requests_of(&f, "parallel-refused")),
        [Some(true), None, Some(true)]
    );
    // Native Ollama has no such parameter.
    let mut native = tooled("parallel-native");
    native["provider"] = json!("ollama");
    native["apiUrl"] = json!(f.provider);
    native["reasoningEffort"] = json!("low");
    assert!(completed(&chat(&f, "native", native, None).await));
    let native = requests_of(&f, "parallel-native");
    assert_eq!(flags(&native), [None]);
    assert!(native[0]["tools"].as_array().is_some_and(|t| !t.is_empty()));
    assert!(f.state.logger.flush());
    let logs = std::fs::read_dir(f.state.config.data_dir.join("logs"))
        .unwrap()
        .map(|file| std::fs::read_to_string(file.unwrap().path()).unwrap())
        .collect::<String>();
    let records = logs
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .collect::<Vec<_>>();
    let unsupported = records
        .iter()
        .filter(|record| record["event"] == "provider.parallel_tool_calls_unsupported")
        .map(|record| record["status"].as_u64().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(unsupported, [400, 422]);
    // Every attempt is logged with whether it carried the flag: 6 flagged, 6 without.
    let attempts = records
        .iter()
        .filter(|record| record["event"] == "provider.request")
        .map(|record| record["parallelToolCalls"].as_bool().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(attempts.len(), 12);
    assert_eq!(attempts.iter().filter(|flagged| **flagged).count(), 6);
    for private in ["strict-no-parallel", "strict-422", f.provider.as_str()] {
        assert!(!logs.contains(private), "{private} leaked into diagnostics");
    }
}

#[tokio::test]
async fn indexless_parallel_calls_are_separate_tool_calls() {
    for provider in ["openai", "ollama"] {
        let f = fixture().await;
        std::fs::write(
            f.state.config.workspace.join("indexless-note.txt"),
            "indexless-note-body",
        )
        .unwrap();
        let mut opt = options(&f, "indexless");
        opt["allowedTools"] = json!(["read_file", "list_files"]);
        if provider == "ollama" {
            opt["provider"] = json!("ollama");
            opt["apiUrl"] = json!(f.provider);
            opt["reasoningEffort"] = json!("low");
        }
        let events = chat(&f, "INDEXLESS_PAIR", opt, None).await;
        assert_eq!(
            events.last().unwrap()["data"]["status"],
            "completed",
            "{provider}"
        );
        // Merged into one call, the names would concatenate into an unknown tool.
        assert_eq!(result_errors(&events), [false, false], "{provider}");
        let texts = result_texts(&events);
        assert_eq!(texts[0], "indexless-note-body", "{provider}");
        assert!(texts[1].contains("indexless-note.txt"), "{}", texts[1]);
        let ids = result_ids(&events);
        assert_ne!(ids[0], ids[1], "{provider}");
        if provider == "openai" {
            assert_eq!(ids, ["a", "b"]);
        }
        let uses = events
            .iter()
            .filter(|event| event["type"] == "qwen" && event["data"]["type"] == "assistant")
            .flat_map(|event| event["data"]["message"]["content"].as_array().unwrap())
            .filter(|block| block["type"] == "tool_use")
            .map(|block| block["name"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(uses, ["read_file", "list_files"], "{provider}");
        assert_eq!(requests_for(&f, "INDEXLESS_PAIR").len(), 2, "{provider}");
    }
}

#[tokio::test]
async fn indexless_argument_fragments_reach_their_own_call() {
    let f = fixture().await;
    let workspace = &f.state.config.workspace;
    std::fs::write(workspace.join("indexless-note.txt"), "indexless-note-body").unwrap();
    std::fs::create_dir(workspace.join("nested")).unwrap();
    std::fs::write(workspace.join("nested/inner-note.txt"), "inner").unwrap();
    let mut opt = options(&f, "indexless-fragments");
    opt["allowedTools"] = json!(["read_file", "list_files"]);
    let events = chat(&f, "INDEXLESS_FRAGMENTS", opt, None).await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(result_ids(&events), ["a", "b"]);
    // Appended to the first call, the second argument string made that call unparsable and
    // left the second one to run with empty arguments, listing the workspace root.
    assert_eq!(result_errors(&events), [false, false]);
    let texts = result_texts(&events);
    assert_eq!(texts[0], "indexless-note-body");
    assert_eq!(texts[1], "inner-note.txt");
    assert_eq!(requests_for(&f, "INDEXLESS_FRAGMENTS").len(), 2);
}

#[tokio::test]
async fn indexless_name_fragments_stay_one_call() {
    let f = fixture().await;
    std::fs::write(
        f.state.config.workspace.join("indexless-note.txt"),
        "indexless-note-body",
    )
    .unwrap();
    let mut opt = options(&f, "indexless-name");
    opt["allowedTools"] = json!(["read_file"]);
    let events = chat(&f, "INDEXLESS_NAME_FRAGMENTS", opt, None).await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    // Split at the second half of the name, the call became two tools nobody advertised.
    assert_eq!(result_ids(&events), ["a"]);
    assert_eq!(result_errors(&events), [false]);
    assert_eq!(result_texts(&events), ["indexless-note-body"]);
    assert_eq!(requests_for(&f, "INDEXLESS_NAME_FRAGMENTS").len(), 2);
}

#[tokio::test]
async fn concurrent_flag_refusals_are_logged_once_per_endpoint_and_model() {
    let f = fixture().await;
    let mut opt = options(&f, "strict-pair");
    opt["allowedTools"] = json!(["read_file"]);
    // Both requests leave with the flag before either refusal is known.
    let (one, two) = tokio::join!(
        chat(&f, "first", opt.clone(), None),
        chat(&f, "second", opt.clone(), None)
    );
    for events in [&one, &two] {
        assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    }
    assert_eq!(
        flags(&requests_of(&f, "strict-pair")),
        [Some(true), Some(true), None, None]
    );
    let later = chat(&f, "third", opt, None).await;
    assert_eq!(later.last().unwrap()["data"]["status"], "completed");
    assert_eq!(flags(&requests_of(&f, "strict-pair"))[4..], [None]);
    // Each request retried on its own, but the pair was learned once.
    let learned = diagnostics(&f)
        .iter()
        .filter(|record| record["event"] == "provider.parallel_tool_calls_unsupported")
        .count();
    assert_eq!(learned, 1);
}

/// Every diagnostic record written so far.
fn diagnostics(f: &Fixture) -> Vec<Value> {
    assert!(f.state.logger.flush());
    std::fs::read_dir(f.state.config.data_dir.join("logs"))
        .unwrap()
        .flat_map(|file| {
            std::fs::read_to_string(file.unwrap().path())
                .unwrap()
                .lines()
                .map(|line| serde_json::from_str::<Value>(line).unwrap())
                .collect::<Vec<_>>()
        })
        .collect()
}

#[tokio::test]
async fn fanout_starts_no_more_calls_than_the_child_capacity() {
    let f = fixture_with(2).await;
    // Calls of the four-agent run that the turn loop has started.
    let started = || {
        diagnostics(&f)
            .iter()
            .filter(|record| record["event"] == "tool.start" && record["parallel"] == 4)
            .count()
    };
    let response = api(
        &f,
        Method::POST,
        "/api/chat",
        Some(json!({"prompt":"FANOUT_HANG","options":fanout_options(&f, "fanout-window", &["agent"])})),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    eventually_within(Duration::from_secs(15), || {
        f.observed.pending_children.load(Ordering::SeqCst) == 2
    })
    .await;
    // Both slots are taken and stay taken. The other two calls are not started at all: they
    // neither queue for a child slot nor run the steps that precede it. The slot limit alone
    // would also hold the provider requests at two, so only the start records tell.
    assert_eq!(f.state.platform.child_permits_available(), 0);
    assert_eq!(started(), 2);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(started(), 2);
    assert_eq!(f.observed.pending_children.load(Ordering::SeqCst), 2);
    drop(response);
    eventually_within(Duration::from_secs(15), || {
        f.observed.pending_children.load(Ordering::SeqCst) == 0
            && f.state.active.lock().unwrap().is_empty()
            && f.state.platform.child_permits_available() == 2
    })
    .await;
    // Cancellation starts none of the calls that were still waiting for their turn.
    assert_eq!(started(), 2);
    assert_eq!(requests_for(&f, "DEEP_CHILD_HANG").len(), 2);
}

#[tokio::test]
async fn calls_inside_a_child_never_overlap() {
    let f = fixture_with(2).await;
    let events = chat(
        &f,
        "FANOUT_NESTED_PARENT",
        fanout_options(&f, "fanout-nested", &["agent"]),
        None,
    )
    .await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    let outputs = result_blocks(&events);
    assert_eq!(outputs.len(), 1);
    assert_eq!(outputs[0]["is_error"], false);
    let result: Value = serde_json::from_str(outputs[0]["content"].as_str().unwrap()).unwrap();
    let child = snapshot(&f, result["session_id"].as_str().unwrap());
    let nested = child
        .iter()
        .filter(|message| message["role"] == "tool")
        .map(|message| message["content"].as_str().unwrap())
        .collect::<Vec<_>>();
    // The child holds one of the two slots, and a nested dispatch cannot wait for one. Run one
    // after the other, each call finds the free slot; overlapped, the second is refused.
    assert_eq!(nested.len(), 2);
    for content in nested {
        assert!(content.contains("fanout-alone"), "{content}");
        assert!(!content.contains("Child capacity is full"), "{content}");
    }
    assert_eq!(f.observed.fanout_peak.load(Ordering::SeqCst), 1);
    assert_eq!(requests_for(&f, "FANOUT_NESTED_CHILD").len(), 2);
    assert_eq!(f.state.platform.child_permits_available(), 2);
}

#[tokio::test]
async fn interaction_skips_a_later_fanout_run() {
    let f = fixture().await;
    let response = api(
        &f,
        Method::POST,
        "/api/chat",
        Some(json!({"prompt":"PAUSE_THEN_FANOUT","options":fanout_options(&f, "pause-then-fanout", &["ask_user_question", "agent"])})),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    eventually_within(Duration::from_secs(15), || {
        !f.state.interactions.lock().unwrap().is_empty()
    })
    .await;
    let id = *f.state.interactions.lock().unwrap().keys().next().unwrap();
    let answered = api(
        &f,
        Method::POST,
        &format!("/api/interactions/{id}"),
        Some(json!({"answer":"계속합니다"})),
    )
    .await;
    assert_eq!(answered.status(), StatusCode::OK);
    let events = frames(&response.text().await.unwrap());
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(result_ids(&events), ["fanout-0", "fanout-1", "fanout-2"]);
    assert_eq!(result_errors(&events), [false, true, true]);
    let texts = result_texts(&events);
    assert!(texts[0].contains("계속합니다"), "{}", texts[0]);
    for text in &texts[1..] {
        assert_eq!(
            *text,
            "Tool skipped because an earlier call in this response paused for the user; issue it again after reading that result."
        );
    }
    // The two agents are a run of their own, and it must not be dispatched after the pause.
    assert!(
        !f.observed
            .requests
            .lock()
            .unwrap()
            .iter()
            .any(|request| prompt(request).starts_with("FANOUT_CHILD:"))
    );
    assert_eq!(f.observed.fanout_peak.load(Ordering::SeqCst), 0);
    assert_eq!(f.state.platform.child_permits_available(), 4);
}

#[tokio::test]
async fn tool_search_inside_a_fanout_run_returns_its_result() {
    let f = fixture().await;
    let echo = mcp::function_name("fixture", "echo");
    let mut opt = fanout_options(&f, "fanout-search", &["agent", "mcp_tool_search", &echo]);
    opt["mcpServers"] =
        json!({"fixture":{"type":"http","url":format!("{}/mcp",f.mcp),"readOnly":true}});
    let events = chat(&f, "FANOUT_SEARCH", opt, None).await;
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(result_ids(&events), ["fanout-0", "fanout-1", "fanout-2"]);
    assert_eq!(result_errors(&events), [false; 3]);
    // The search sits between the two agents without splitting their run.
    assert_eq!(f.observed.fanout_peak.load(Ordering::SeqCst), 2);
    let texts = result_texts(&events);
    assert!(texts[0].contains("fanout-overlap"), "{}", texts[0]);
    assert!(texts[2].contains("fanout-overlap"), "{}", texts[2]);
    // Its result is the one computed from this request's registry and tool policy.
    let found: Value = serde_json::from_str(texts[1]).unwrap();
    assert_eq!(found.as_array().unwrap().len(), 1);
    assert_eq!(found[0]["function"]["name"], echo);
}

#[tokio::test]
async fn overlapping_agent_calls_count_toward_required_tool_calls() {
    let f = fixture().await;
    let mut opt = fanout_options(&f, "fanout-required", &["agent"]);
    opt["requiredToolCalls"] = json!({"names":["agent"],"minimum":2,"retryLimit":0});
    let events = chat(&f, "FANOUT_PAIR", opt, None).await;
    // Uncounted, the two dispatches would leave the requirement unmet and fail the request.
    assert_eq!(error_code(&events), None);
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(result_errors(&events), [false, false]);
    assert_eq!(f.observed.fanout_peak.load(Ordering::SeqCst), 2);
    assert_eq!(requests_for(&f, "FANOUT_PAIR").len(), 2);
}

#[tokio::test]
async fn parallel_tool_calls_off_never_sends_the_flag() {
    let f = fixture_from(platform::DEFAULT_CHILD_CAPACITY, false).await;
    // `strict-no-parallel` refuses any request that carries the flag.
    for model in ["parallel-off", "strict-no-parallel"] {
        let mut opt = options(&f, model);
        opt["allowedTools"] = json!(["read_file"]);
        let events = chat(&f, "unflagged", opt, None).await;
        assert_eq!(events.last().unwrap()["data"]["status"], "completed");
        let sent = requests_of(&f, model);
        assert_eq!(flags(&sent), [None], "{model}");
        assert!(sent[0]["tools"].as_array().is_some_and(|t| !t.is_empty()));
    }
    let attempts = diagnostics(&f)
        .iter()
        .filter(|record| record["event"] == "provider.request")
        .map(|record| record["parallelToolCalls"].as_bool().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(attempts, [false, false]);
}

#[tokio::test]
async fn earlier_turns_do_not_shrink_the_fanout_result_budget() {
    let f = fixture().await;
    let opt = fanout_options(&f, "fanout-history", &["agent"]);
    // Two long turns leave the session close to the context limit before the fan-out turn.
    let fillers = ["earlier turn one. ", "earlier turn two. "].map(|line| line.repeat(4900));
    let first = chat(&f, &fillers[0], opt.clone(), None).await;
    assert_eq!(first.last().unwrap()["data"]["status"], "completed");
    let sid = first.last().unwrap()["data"]["sessionId"]
        .as_str()
        .unwrap()
        .to_owned();
    let second = chat(&f, &fillers[1], opt.clone(), Some(&sid)).await;
    assert_eq!(second.last().unwrap()["data"]["status"], "completed");
    assert!(sessions::size(&snapshot(&f, &sid)) > 176_000);
    let events = chat(&f, "FANOUT_BIG", opt, Some(&sid)).await;
    assert_eq!(error_code(&events), None);
    assert_eq!(events.last().unwrap()["data"]["status"], "completed");
    assert_eq!(result_errors(&events), [false; 4]);
    let carries = |request: &Value, filler: &str| {
        request["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|message| message["content"] == filler)
    };
    let root = requests_for(&f, "FANOUT_BIG");
    assert_eq!(root.len(), 2);
    // The batch started with the whole history in context, which left room for almost nothing.
    assert!(carries(&root[0], &fillers[0]) && carries(&root[0], &fillers[1]));
    // Earlier turns can be dropped, so they are not charged to the batch: every report keeps
    // several times the 4000-character floor, as it does in a session without history.
    let texts = result_texts(&events);
    assert_eq!(texts.len(), 4);
    for text in &texts {
        assert!(text.chars().count() > 16_000, "{}", text.chars().count());
        assert!(text.contains("[agent result truncated"));
    }
    // The turn after the batch gives up the old turns instead, like after any other tool call.
    assert_eq!(tool_message_ids(&root[1]).len(), 4);
    assert!(!carries(&root[1], &fillers[0]) && !carries(&root[1], &fillers[1]));
    assert!(sessions::size(root[1]["messages"].as_array().unwrap()) <= sessions::MAX_CONTEXT_CHARS);
    assert!(sessions::size(&snapshot(&f, &sid)) <= sessions::MAX_CONTEXT_CHARS);
}

#[tokio::test]
async fn provider_diagnostics_measure_wire_fields_and_count_retries_once() {
    let f = fixture().await;
    let marker = "private input 한글 \"line\"\nsecond line";
    let mut openai = options(&f, "strict-no-parallel");
    openai["allowedTools"] = json!(["read_file"]);
    let mut native = options(&f, "private-model-label");
    native["provider"] = json!("ollama");
    native["apiUrl"] = json!(f.provider);
    native["reasoningEffort"] = json!("low");
    native["images"] =
        json!([{"mimeType":"image/png","data":STANDARD.encode(b"\x89PNG\r\n\x1a\nprivate image")}]);
    let mut partial = native.clone();
    partial["model"] = json!("native-partial-usage");
    let no_usage = options(&f, "unmetered");
    for (opt, prompt, expected_attempts, expected_tokens) in [
        (openai, marker, 2, [Some(3), Some(4), Some(7)]),
        (native, marker, 1, [Some(3), Some(4), Some(7)]),
        (partial, marker, 1, [None, Some(4), None]),
        (no_usage, "LANGUAGE_STREAM_NEUTRAL_SYMBOLS", 1, [None; 3]),
    ] {
        let model = opt["model"].as_str().unwrap().to_owned();
        let response = chat(&f, prompt, opt, None).await;
        assert_eq!(response.last().unwrap()["data"]["status"], "completed");
        let records = diagnostics(&f);
        let rounds: Vec<_> = records
            .iter()
            .filter(|r| {
                r["requestId"] == response[0]["requestId"] && r["event"] == "provider.round"
            })
            .collect();
        assert_eq!(rounds.len(), 1);
        let round = rounds[0];
        assert!(
            round["roundId"]
                .as_str()
                .and_then(|id| Uuid::parse_str(id).ok())
                .is_some()
        );
        let actual = requests_of(&f, &model);
        let sent = &actual[0];
        assert_eq!(
            round["messageCount"],
            sent["messages"].as_array().unwrap().len()
        );
        assert_eq!(round["messageBytes"], sent["messages"].to_string().len());
        assert_eq!(
            round["toolCount"],
            sent["tools"].as_array().map_or(0, Vec::len)
        );
        assert_eq!(
            round["toolSchemaBytes"],
            sent.get("tools").map_or(0, |v| v.to_string().len())
        );
        let related = |r: &&Value| r["roundId"] == round["roundId"];
        let attempts = records
            .iter()
            .filter(related)
            .filter(|r| r["event"] == "provider.request")
            .count();
        assert_eq!(attempts, expected_attempts);
        assert_eq!(attempts, actual.len());
        let usage: Vec<_> = records
            .iter()
            .filter(related)
            .filter(|r| r["event"] == "provider.usage")
            .collect();
        assert_eq!(usage.len(), 1);
        for (field, expected) in ["promptTokens", "completionTokens", "totalTokens"]
            .into_iter()
            .zip(expected_tokens)
        {
            assert_eq!(usage[0].get(field), Some(&json!(expected)));
        }
    }
    let logs = json!(diagnostics(&f)).to_string();
    for private in [
        "private input",
        "private-model-label",
        "strict-no-parallel",
        f.provider.as_str(),
    ] {
        assert!(!logs.contains(private));
    }
}
