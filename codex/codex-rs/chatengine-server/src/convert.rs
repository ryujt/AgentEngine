//! Pure translation from Codex app-server JSON-RPC traffic to the console SSE contract.
//! Codex `item/*` notifications become the Claude-style `qwen` frames that
//! console/src/lib/chat.js already understands.

use serde_json::{Value, json};

pub type Frame = (&'static str, Value);

#[derive(Debug, PartialEq)]
pub enum TurnEnd {
    Completed(String),
    Failed(String),
    Interrupted,
}

#[derive(Default)]
pub struct Converter {
    pub session_id: String,
    pub last_text: String,
    pub usage: Value,
    pub last_error: Option<String>,
}

fn readable(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        other => serde_json::to_string_pretty(other).unwrap_or_default(),
    }
}

impl Converter {
    pub fn new(session_id: impl Into<String>) -> Self {
        Self { session_id: session_id.into(), usage: json!({}), ..Self::default() }
    }

    fn qwen(&self, mut data: Value) -> Frame {
        data["session_id"] = json!(self.session_id);
        ("qwen", data)
    }

    fn stream(&self, event: Value) -> Frame {
        self.qwen(json!({"type":"stream_event","event":event}))
    }

    fn assistant(&self, content: Value) -> Frame {
        self.qwen(json!({"type":"assistant","message":{"role":"assistant","content":content}}))
    }

    fn tool_result(&self, id: &str, content: String, is_error: bool) -> Frame {
        self.qwen(json!({"type":"user","message":{"role":"user","content":[
            {"type":"tool_result","tool_use_id":id,"content":content,"is_error":is_error}]}}))
    }

    /// Live output of a running tool. The later `tool_result` carries the full output.
    fn tool_progress(&self, params: &Value, output: String) -> Frame {
        self.qwen(json!({"type":"tool_progress","tool_use_id":params["itemId"],"output_delta":output}))
    }

    pub fn init(&self, model: &str, cwd: &str) -> Frame {
        self.qwen(json!({"type":"system","subtype":"init","model":model,"cwd":cwd,"engine":"codex"}))
    }

    /// Frames for one server notification. `turn/completed` is handled by [`Self::turn_end`].
    pub fn notification(&mut self, method: &str, params: &Value) -> Vec<Frame> {
        match method {
            "item/agentMessage/delta" => vec![self.stream(json!({"type":"content_block_delta","index":0,
                "delta":{"type":"text_delta","text":params["delta"]}}))],
            "item/reasoning/textDelta" | "item/reasoning/summaryTextDelta" => {
                vec![self.stream(json!({"type":"content_block_delta","index":0,
                    "delta":{"type":"thinking_delta","thinking":params["delta"]}}))]
            }
            // Separate summary parts, whose deltas otherwise run together.
            "item/reasoning/summaryPartAdded" if params["summaryIndex"].as_i64().is_some_and(|i| i > 0) => {
                vec![self.stream(json!({"type":"content_block_delta","index":0,
                    "delta":{"type":"thinking_delta","thinking":"\n\n"}}))]
            }
            "item/commandExecution/outputDelta" => {
                vec![self.tool_progress(params, params["delta"].as_str().unwrap_or_default().to_owned())]
            }
            "item/mcpToolCall/progress" => {
                vec![self.tool_progress(params, format!("{}\n", params["message"].as_str().unwrap_or_default()))]
            }
            "turn/plan/updated" => vec![self.qwen(json!({"type":"system","subtype":"plan_update",
                "explanation":params["explanation"],"plan":params["plan"]}))],
            "item/started" => self.item_started(&params["item"]),
            "item/completed" => self.item_completed(&params["item"]),
            "thread/tokenUsage/updated" => {
                let total = &params["tokenUsage"]["total"];
                self.usage = json!({
                    "input_tokens": total["inputTokens"],
                    "output_tokens": total["outputTokens"],
                    "cached_input_tokens": total["cachedInputTokens"],
                    "reasoning_output_tokens": total["reasoningOutputTokens"],
                    "total_tokens": total["totalTokens"],
                    "prompt_tokens": total["inputTokens"],
                    "completion_tokens": total["outputTokens"],
                });
                vec![]
            }
            "error" => {
                let message = params["error"]["message"].as_str().unwrap_or("Codex error").to_owned();
                if params["willRetry"].as_bool() == Some(true) {
                    vec![self.qwen(json!({"type":"system","subtype":"retry","message":message}))]
                } else {
                    self.last_error = Some(message);
                    vec![]
                }
            }
            _ => vec![],
        }
    }

    fn item_started(&mut self, item: &Value) -> Vec<Frame> {
        let id = item["id"].as_str().unwrap_or_default();
        match item["type"].as_str().unwrap_or_default() {
            // A new agent message or reasoning block starts a new paragraph in the console.
            "agentMessage" | "reasoning" => vec![self.stream(json!({"type":"message_start"}))],
            "commandExecution" => vec![self.assistant(json!([{"type":"tool_use","id":id,"name":"shell",
                "input":{"command":item["command"],"cwd":item["cwd"]}}]))],
            "fileChange" => vec![self.assistant(json!([{"type":"tool_use","id":id,"name":"apply_patch",
                "input":{"changes":item["changes"]}}]))],
            "mcpToolCall" => {
                let name = format!("{}/{}", item["server"].as_str().unwrap_or("mcp"), item["tool"].as_str().unwrap_or("tool"));
                vec![self.assistant(json!([{"type":"tool_use","id":id,"name":name,"input":item["arguments"]}]))]
            }
            "dynamicToolCall" => vec![self.assistant(json!([{"type":"tool_use","id":id,
                "name":item["tool"],"input":item["arguments"]}]))],
            "webSearch" | "imageView" | "imageGeneration" | "collabAgentToolCall" | "subAgentActivity" => {
                vec![self.assistant(json!([{"type":"tool_use","id":id,"name":item["type"],"input":item}]))]
            }
            _ => vec![],
        }
    }

    fn item_completed(&mut self, item: &Value) -> Vec<Frame> {
        let id = item["id"].as_str().unwrap_or_default();
        let status = item["status"].as_str().unwrap_or("completed");
        let failed = matches!(status, "failed" | "declined");
        match item["type"].as_str().unwrap_or_default() {
            "agentMessage" => {
                let text = item["text"].as_str().unwrap_or_default().to_owned();
                if !text.is_empty() {
                    self.last_text = text.clone();
                }
                vec![self.assistant(json!([{"type":"text","text":text}]))]
            }
            "reasoning" => {
                let parts = item["content"].as_array().filter(|a| !a.is_empty()).or(item["summary"].as_array());
                let text = parts
                    .map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n"))
                    .unwrap_or_default();
                if text.is_empty() {
                    vec![]
                } else {
                    vec![self.assistant(json!([{"type":"thinking","thinking":text}]))]
                }
            }
            "commandExecution" => {
                let mut output = item["aggregatedOutput"].as_str().unwrap_or_default().to_owned();
                if let Some(code) = item["exitCode"].as_i64().filter(|c| *c != 0) {
                    output.push_str(&format!("\n(exit code {code})"));
                }
                let error = failed || item["exitCode"].as_i64().is_some_and(|c| c != 0);
                vec![self.tool_result(id, output, error)]
            }
            "fileChange" => {
                let files: Vec<String> = item["changes"]
                    .as_array()
                    .map(|a| a.iter().filter_map(|c| c["path"].as_str().map(str::to_owned)).collect())
                    .unwrap_or_default();
                vec![self.tool_result(id, format!("{status}: {}", files.join(", ")), failed)]
            }
            "mcpToolCall" => {
                let error = !item["error"].is_null() || failed;
                let content = if error { readable(&item["error"]) } else { readable(&item["result"]["content"]) };
                vec![self.tool_result(id, content, error)]
            }
            "dynamicToolCall" => {
                let error = item["success"].as_bool() == Some(false) || failed;
                vec![self.tool_result(id, readable(&item["contentItems"]), error)]
            }
            "webSearch" | "imageView" | "imageGeneration" | "collabAgentToolCall" | "subAgentActivity" => {
                vec![self.tool_result(id, readable(item), failed)]
            }
            "plan" => vec![self.qwen(json!({"type":"system","subtype":"plan","text":item["text"]}))],
            "contextCompaction" => vec![self.qwen(json!({"type":"system","subtype":"compaction"}))],
            _ => vec![],
        }
    }

    /// Interpret `turn/completed` and build the final `result` frame.
    pub fn turn_end(&mut self, params: &Value) -> (TurnEnd, Frame) {
        let turn = &params["turn"];
        let end = match turn["status"].as_str() {
            Some("completed") => TurnEnd::Completed(self.last_text.clone()),
            Some("interrupted") => TurnEnd::Interrupted,
            _ => TurnEnd::Failed(
                turn["error"]["message"]
                    .as_str()
                    .map(str::to_owned)
                    .or_else(|| self.last_error.clone())
                    .unwrap_or_else(|| "The Codex turn failed.".into()),
            ),
        };
        let frame = match &end {
            TurnEnd::Completed(text) => self.qwen(json!({"type":"result","subtype":"success","is_error":false,
                "result":text,"usage":self.usage})),
            TurnEnd::Failed(message) => self.qwen(json!({"type":"result","subtype":"error","is_error":true,
                "result":"","errors":[message],"usage":self.usage})),
            TurnEnd::Interrupted => self.qwen(json!({"type":"result","subtype":"error","is_error":true,
                "result":"","usage":self.usage})),
        };
        (end, frame)
    }
}

/// What the console shows for a Codex server request.
#[derive(Debug)]
pub struct InteractionSpec {
    pub tool: String,
    pub arguments: Value,
    pub approval: bool,
    pub question: String,
    pub questions: Value,
    pub preview: Value,
    pub options: Vec<String>,
}

const APPROVE: &str = "Approve";
const CANCEL: &str = "Cancel";

/// Map a server request to an interaction, or `None` for unsupported requests
/// (which are answered with a JSON-RPC error).
pub fn interaction(method: &str, params: &Value) -> Option<InteractionSpec> {
    let approval = |tool: &str, arguments: Value, question: String, preview: Value| InteractionSpec {
        tool: tool.into(),
        arguments,
        approval: true,
        question,
        questions: Value::Null,
        preview,
        options: vec![APPROVE.into(), CANCEL.into()],
    };
    let reason = params["reason"].as_str().map(|r| format!("\n{r}")).unwrap_or_default();
    match method {
        "item/commandExecution/requestApproval" => Some(approval(
            "shell",
            json!({"command":params["command"],"cwd":params["cwd"]}),
            format!("명령을 실행할까요?{reason}"),
            params["command"].clone(),
        )),
        "item/fileChange/requestApproval" => Some(approval(
            "apply_patch",
            json!({"itemId":params["itemId"],"grantRoot":params["grantRoot"]}),
            format!("파일 변경을 적용할까요?{reason}"),
            Value::Null,
        )),
        "item/permissions/requestApproval" => Some(approval(
            "permissions",
            params["permissions"].clone(),
            format!("추가 권한을 허용할까요?{reason}"),
            params["permissions"].clone(),
        )),
        "mcpServer/elicitation/request" => Some(approval(
            "mcp_elicitation",
            params.clone(),
            params["message"].as_str().unwrap_or("MCP 서버 요청을 허용할까요?").to_owned(),
            params.clone(),
        )),
        "item/tool/requestUserInput" => {
            let questions = params["questions"].clone();
            let list = questions.as_array().cloned().unwrap_or_default();
            let question = list
                .iter()
                .filter_map(|q| q["question"].as_str())
                .collect::<Vec<_>>()
                .join("\n");
            let options = list
                .first()
                .and_then(|q| q["options"].as_array())
                .map(|o| o.iter().filter_map(|o| o["label"].as_str().or(o.as_str())).map(str::to_owned).collect())
                .unwrap_or_default();
            Some(InteractionSpec {
                tool: "request_user_input".into(),
                arguments: params.clone(),
                approval: false,
                question: if question.is_empty() { "답변을 입력해 주세요.".into() } else { question },
                questions,
                preview: Value::Null,
                options,
            })
        }
        _ => None,
    }
}

/// JSON-RPC result for a console answer. Approvals accept exactly Approve/Cancel.
pub fn answer_result(method: &str, params: &Value, answer: &str) -> Value {
    let approved = answer == APPROVE;
    match method {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
            json!({"decision": if approved {"accept"} else {"decline"}})
        }
        "item/permissions/requestApproval" => {
            let granted = if approved {
                let mut granted = serde_json::Map::new();
                for key in ["network", "fileSystem"] {
                    if !params["permissions"][key].is_null() {
                        granted.insert(key.into(), params["permissions"][key].clone());
                    }
                }
                Value::Object(granted)
            } else {
                json!({})
            };
            json!({"permissions":granted,"scope":"turn"})
        }
        "mcpServer/elicitation/request" => {
            json!({"action": if approved {"accept"} else {"decline"},"content":null,"_meta":null})
        }
        "item/tool/requestUserInput" => {
            let answers: serde_json::Map<String, Value> = params["questions"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|q| q["id"].as_str())
                        .map(|id| (id.to_owned(), json!({"answers":[answer]})))
                        .collect()
                })
                .unwrap_or_default();
            json!({"answers":answers})
        }
        _ => Value::Null,
    }
}

/// Response for a request that is abandoned (timeout, disconnect, shutdown).
pub fn cancel_result(method: &str, params: &Value) -> Value {
    match method {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => json!({"decision":"cancel"}),
        "mcpServer/elicitation/request" => json!({"action":"cancel","content":null,"_meta":null}),
        _ => answer_result(method, params, CANCEL),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(frames: &[Frame]) -> Vec<String> {
        frames
            .iter()
            .map(|(k, d)| format!("{k}:{}:{}", d["type"].as_str().unwrap_or(""), d["event"]["type"].as_str().unwrap_or("")))
            .collect()
    }

    #[test]
    fn multilingual_agent_message_maps_to_stream_and_assistant_frames() {
        let mut c = Converter::new("thread-1");
        let answer = "서울 東京 Привет 끝";
        let mut frames = c.notification("item/started", &json!({"item":{"type":"agentMessage","id":"m1","text":""}}));
        frames.extend(c.notification("item/agentMessage/delta", &json!({"delta":"서울 東京 Привет"})));
        frames.extend(c.notification("item/agentMessage/delta", &json!({"delta":" 끝"})));
        frames.extend(c.notification("item/completed", &json!({"item":{"type":"agentMessage","id":"m1","text":answer}})));
        assert_eq!(kinds(&frames), ["qwen:stream_event:message_start", "qwen:stream_event:content_block_delta", "qwen:stream_event:content_block_delta", "qwen:assistant:"]);
        assert_eq!(frames[1].1["event"]["delta"]["text"], "서울 東京 Привет");
        assert_eq!(frames[2].1["event"]["delta"]["text"], " 끝");
        assert_eq!(frames[3].1["message"]["content"][0]["text"], answer);
        assert!(frames.iter().all(|(_, d)| d["session_id"] == "thread-1"));
        let (end, result) = c.turn_end(&json!({"turn":{"status":"completed"}}));
        assert_eq!(end, TurnEnd::Completed(answer.into()));
        assert_eq!(result.1["type"], "result");
        assert_eq!(result.1["is_error"], false);
        assert_eq!(result.1["result"], answer);
    }

    #[test]
    fn reasoning_maps_to_thinking() {
        let mut c = Converter::new("t");
        let delta = c.notification("item/reasoning/summaryTextDelta", &json!({"delta":"생각"}));
        assert_eq!(delta[0].1["event"]["delta"]["thinking"], "생각");
        let done = c.notification("item/completed", &json!({"item":{"type":"reasoning","id":"r","summary":["요약"],"content":[]}}));
        assert_eq!(done[0].1["message"]["content"][0], json!({"type":"thinking","thinking":"요약"}));
        assert!(c.notification("item/completed", &json!({"item":{"type":"reasoning","id":"r","summary":[],"content":[]}})).is_empty());
    }

    #[test]
    fn command_execution_maps_to_tool_use_and_result() {
        let mut c = Converter::new("t");
        let start = c.notification("item/started", &json!({"item":{"type":"commandExecution","id":"c1","command":"ls","cwd":"/w","status":"inProgress"}}));
        assert_eq!(start[0].1["message"]["content"][0]["type"], "tool_use");
        assert_eq!(start[0].1["message"]["content"][0]["id"], "c1");
        assert_eq!(start[0].1["message"]["content"][0]["input"]["command"], "ls");
        let done = c.notification("item/completed", &json!({"item":{"type":"commandExecution","id":"c1","status":"failed","aggregatedOutput":"nope","exitCode":2}}));
        let block = &done[0].1["message"]["content"][0];
        assert_eq!(done[0].1["type"], "user");
        assert_eq!(block["tool_use_id"], "c1");
        assert_eq!(block["is_error"], true);
        assert!(block["content"].as_str().unwrap().contains("exit code 2"));
    }

    #[test]
    fn live_progress_is_forwarded() {
        let mut c = Converter::new("t");
        let output = c.notification("item/commandExecution/outputDelta", &json!({"itemId":"c1","delta":"빌드 중\n"}));
        assert_eq!(output, [("qwen", json!({"type":"tool_progress","tool_use_id":"c1","output_delta":"빌드 중\n","session_id":"t"}))]);
        let mcp = c.notification("item/mcpToolCall/progress", &json!({"itemId":"x","message":"50%"}));
        assert_eq!(mcp[0].1["output_delta"], "50%\n");
        let plan = c.notification("turn/plan/updated", &json!({"explanation":null,"plan":[{"step":"작성","status":"inProgress"}]}));
        assert_eq!(plan[0].1["subtype"], "plan_update");
        assert_eq!(plan[0].1["plan"][0]["step"], "작성");
        assert!(c.notification("item/reasoning/summaryPartAdded", &json!({"summaryIndex":0})).is_empty());
        let part = c.notification("item/reasoning/summaryPartAdded", &json!({"summaryIndex":1}));
        assert_eq!(part[0].1["event"]["delta"]["thinking"], "\n\n");
    }

    #[test]
    fn mcp_and_file_change_results() {
        let mut c = Converter::new("t");
        let start = c.notification("item/started", &json!({"item":{"type":"mcpToolCall","id":"x","server":"s","tool":"t","arguments":{"a":1}}}));
        assert_eq!(start[0].1["message"]["content"][0]["name"], "s/t");
        let done = c.notification("item/completed", &json!({"item":{"type":"mcpToolCall","id":"x","status":"completed","result":{"content":[{"type":"text","text":"ok"}]},"error":null}}));
        assert_eq!(done[0].1["message"]["content"][0]["is_error"], false);
        let file = c.notification("item/completed", &json!({"item":{"type":"fileChange","id":"f","status":"completed","changes":[{"path":"a.txt"}]}}));
        assert_eq!(file[0].1["message"]["content"][0]["content"], "completed: a.txt");
        assert!(c.notification("item/started", &json!({"item":{"type":"userMessage","id":"u"}})).is_empty());
    }

    #[test]
    fn usage_errors_and_failed_turns() {
        let mut c = Converter::new("t");
        c.notification("thread/tokenUsage/updated", &json!({"tokenUsage":{"total":{"inputTokens":3,"outputTokens":2,"totalTokens":5,"cachedInputTokens":0,"reasoningOutputTokens":1}}}));
        let retry = c.notification("error", &json!({"error":{"message":"busy"},"willRetry":true}));
        assert_eq!(retry[0].1["subtype"], "retry");
        assert!(c.notification("error", &json!({"error":{"message":"401 Unauthorized"},"willRetry":false})).is_empty());
        let (end, frame) = c.turn_end(&json!({"turn":{"status":"failed","error":null}}));
        assert_eq!(end, TurnEnd::Failed("401 Unauthorized".into()));
        assert_eq!(frame.1["is_error"], true);
        assert_eq!(frame.1["usage"]["total_tokens"], 5);
        assert_eq!(c.turn_end(&json!({"turn":{"status":"interrupted"}})).0, TurnEnd::Interrupted);
    }

    #[test]
    fn approvals_and_questions_round_trip() {
        let params = json!({"command":"rm -rf x","cwd":"/w","reason":"cleanup"});
        let spec = interaction("item/commandExecution/requestApproval", &params).unwrap();
        assert!(spec.approval);
        assert_eq!(spec.options, ["Approve", "Cancel"]);
        assert!(spec.question.contains("cleanup"));
        assert_eq!(answer_result("item/commandExecution/requestApproval", &params, "Approve"), json!({"decision":"accept"}));
        assert_eq!(answer_result("item/commandExecution/requestApproval", &params, "Cancel"), json!({"decision":"decline"}));
        assert_eq!(cancel_result("item/fileChange/requestApproval", &params), json!({"decision":"cancel"}));

        let ask = json!({"questions":[{"id":"q1","question":"어느 쪽?","options":[{"label":"A"},{"label":"B"}]}]});
        let spec = interaction("item/tool/requestUserInput", &ask).unwrap();
        assert!(!spec.approval);
        assert_eq!(spec.options, ["A", "B"]);
        assert_eq!(answer_result("item/tool/requestUserInput", &ask, "B"), json!({"answers":{"q1":{"answers":["B"]}}}));

        let perms = json!({"permissions":{"network":{"enabled":true},"fileSystem":null}});
        assert_eq!(answer_result("item/permissions/requestApproval", &perms, "Approve"), json!({"permissions":{"network":{"enabled":true}},"scope":"turn"}));
        assert_eq!(answer_result("item/permissions/requestApproval", &perms, "Cancel"), json!({"permissions":{},"scope":"turn"}));
        assert!(interaction("account/chatgptAuthTokens/refresh", &json!({})).is_none());
    }
}
