//! One `/api/chat` request on the resident runtime: start or resume the thread, subscribe
//! to its traffic, run a turn and stream console envelopes until the turn ends, the client
//! disconnects, the timeout fires or the server shuts down.

use crate::AppState;
use crate::convert::{self, Converter, Frame, TurnEnd};
use crate::runtime::HubEvent;
use axum::response::sse::Event;
use serde_json::{Value, json};
use std::convert::Infallible;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{OwnedSemaphorePermit, mpsc};
use uuid::Uuid;

pub type Sender = mpsc::Sender<Result<Event, Infallible>>;

pub struct Events {
    request_id: Uuid,
    seq: u64,
    sender: Sender,
}

impl Events {
    pub fn new(request_id: Uuid, sender: Sender) -> Self {
        Self { request_id, seq: 0, sender }
    }

    pub async fn send(&mut self, kind: &'static str, data: Value) -> Result<(), Failure> {
        self.seq += 1;
        let envelope = json!({"requestId":self.request_id,"seq":self.seq,
            "timestamp":chrono::Utc::now().to_rfc3339(),"type":kind,"data":data});
        let event = Event::default()
            .event(kind)
            .id(format!("{}:{}", self.request_id, self.seq))
            .data(envelope.to_string());
        self.sender
            .send(Ok(event))
            .await
            .map_err(|_| Failure::new("CLIENT_DISCONNECTED", "The client disconnected."))
    }

    async fn frames(&mut self, frames: Vec<Frame>) -> Result<(), Failure> {
        for (kind, data) in frames {
            self.send(kind, data).await?;
        }
        Ok(())
    }
}

#[derive(Debug)]
pub struct Failure {
    pub code: &'static str,
    pub message: String,
}

impl Failure {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

/// Per-request options (all optional): model, effort, approvalPolicy, sandbox, images.
#[derive(Clone, Debug, Default)]
pub struct ChatOptions {
    pub model: Option<String>,
    pub effort: Option<String>,
    pub approval_policy: Option<String>,
    pub sandbox: Option<String>,
    pub images: Vec<String>,
}

impl ChatOptions {
    pub fn parse(value: Option<&Value>) -> Result<Self, &'static str> {
        let Some(value) = value.filter(|v| !v.is_null()) else { return Ok(Self::default()) };
        let object = value.as_object().ok_or("options must be an object.")?;
        if object.keys().any(|k| !["model", "effort", "approvalPolicy", "sandbox", "images"].contains(&k.as_str())) {
            return Err("Unknown options field.");
        }
        let text = |key: &str, allowed: &[&str]| -> Result<Option<String>, &'static str> {
            match object.get(key) {
                None | Some(Value::Null) => Ok(None),
                Some(Value::String(s)) if !s.is_empty() && s.len() <= 200 && (allowed.is_empty() || allowed.contains(&s.as_str())) => Ok(Some(s.clone())),
                _ => Err("Invalid options value."),
            }
        };
        let images = match object.get("images") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(items)) if items.len() <= 8 => items
                .iter()
                .map(|i| i.as_str().filter(|s| s.starts_with("http") || s.starts_with("data:image/")).map(str::to_owned))
                .collect::<Option<Vec<_>>>()
                .ok_or("images must be http(s) or data:image URLs.")?,
            _ => return Err("images must be an array of at most 8 URLs."),
        };
        Ok(Self {
            model: text("model", &[])?,
            effort: text("effort", &["none", "minimal", "low", "medium", "high", "xhigh"])?,
            approval_policy: text("approvalPolicy", &["never", "on-request", "on-failure"])?,
            sandbox: text("sandbox", &["read-only", "workspace-write", "danger-full-access"])?,
            images,
        })
    }
}

/// Releases the session lock and capacity permit when the request ends.
pub struct Admission {
    pub state: Arc<AppState>,
    pub session_id: Option<String>,
    pub _permit: OwnedSemaphorePermit,
}

impl Drop for Admission {
    fn drop(&mut self) {
        if let Some(id) = &self.session_id {
            self.state.active.lock().unwrap().remove(id);
        }
    }
}

pub async fn run(
    state: Arc<AppState>,
    mut admission: Admission,
    prompt: String,
    resume: Option<String>,
    options: ChatOptions,
    request_id: Uuid,
    sender: Sender,
) {
    let settings = state.settings.lock().await.clone();
    let started = Instant::now();
    let deadline = started + Duration::from_millis(settings.timeout_ms);
    let mut events = Events::new(request_id, sender.clone());
    let mut session_id = resume.clone().unwrap_or_default();
    let mut turn: Option<String> = None;
    state.log("request.start", request_id, json!({"resume":resume.is_some(),"provider":settings.provider,"promptBytes":prompt.len()}));

    let outcome = {
        let work = execute(&state, &settings, &prompt, resume.as_deref(), &options, &mut events, &mut session_id, &mut turn, &mut admission);
        tokio::pin!(work);
        tokio::select! {biased;
            _ = state.shutdown.cancelled() => Err(Failure::new("SERVER_SHUTDOWN", "The server is shutting down.")),
            _ = sender.closed() => Err(Failure::new("CLIENT_DISCONNECTED", "The client disconnected.")),
            _ = tokio::time::sleep_until(deadline.into()) => Err(Failure::new("TIMEOUT", "The request exceeded the configured timeout.")),
            result = &mut work => result,
        }
    };

    if !session_id.is_empty() {
        state.hub.unsubscribe_thread(&session_id);
        // Stop an unfinished turn, then cancel anything it is still waiting on.
        if let (Err(_), Some(turn_id)) = (&outcome, &turn) {
            let _ = tokio::time::timeout(
                Duration::from_secs(5),
                state.hub.request("turn/interrupt", json!({"threadId":session_id,"turnId":turn_id})),
            )
            .await;
        }
        let abandoned: Vec<(Uuid, String, Value)> = state
            .hub
            .pending
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, p)| p.thread_id.as_deref() == Some(session_id.as_str()))
            .map(|(id, p)| (*id, p.method.clone(), p.params.clone()))
            .collect();
        for (id, method, params) in abandoned {
            let _ = state.hub.resolve(id, Ok(convert::cancel_result(&method, &params))).await;
        }
    }

    let (status, result, code) = match outcome {
        Ok(text) => ("completed", text, None),
        Err(error) => {
            let status = if ["SERVER_SHUTDOWN", "CLIENT_DISCONNECTED", "INTERRUPTED"].contains(&error.code) { "cancelled" } else { "failed" };
            let _ = tokio::time::timeout(Duration::from_secs(2), events.send("error", json!({"code":error.code,"message":error.message}))).await;
            (status, String::new(), Some(error.code))
        }
    };
    state.log("request.done", request_id, json!({"status":status,"code":code,"elapsedMs":started.elapsed().as_millis()}));
    let session = (!session_id.is_empty()).then_some(session_id);
    let _ = tokio::time::timeout(
        Duration::from_secs(2),
        events.send("done", json!({"status":status,"sessionId":session,"result":result,"exitCode":if status == "completed" {Some(0)} else {None}})),
    )
    .await;
    drop(admission);
}

#[allow(clippy::too_many_arguments)]
async fn execute(
    state: &Arc<AppState>,
    settings: &crate::settings::Settings,
    prompt: &str,
    resume: Option<&str>,
    options: &ChatOptions,
    events: &mut Events,
    session_id: &mut String,
    turn: &mut Option<String>,
    admission: &mut Admission,
) -> Result<String, Failure> {
    events.send("start", json!({"implementation":"codex"})).await?;
    let engine = |e: codex_app_server_protocol::JSONRPCErrorError| Failure::new("ENGINE_ERROR", e.message);
    if !state.hub.ready().await {
        let reason = state.hub.last_error.lock().unwrap().clone().unwrap_or_else(|| "not started".into());
        return Err(Failure::new("ENGINE_UNAVAILABLE", format!("The Codex runtime is unavailable: {reason}")));
    }
    let (approval, sandbox) = crate::settings::policy(&settings.approval_mode, state.config.sandbox_override.as_deref());
    let mut params = json!({
        "model": options.model.clone().unwrap_or_else(|| settings.model.clone()),
        "modelProvider": crate::settings::PROVIDER_ID,
        "cwd": state.config.workspace,
        "approvalPolicy": options.approval_policy.clone().unwrap_or_else(|| approval.to_owned()),
        "sandbox": options.sandbox.clone().unwrap_or(sandbox),
    });
    let started = match resume {
        Some(thread_id) => {
            params["threadId"] = json!(thread_id);
            params["excludeTurns"] = json!(true);
            state.hub.request("thread/resume", params).await.map_err(|e| {
                Failure::new("SESSION_NOT_FOUND", format!("The session is unavailable: {}", e.message))
            })?
        }
        None => state.hub.request("thread/start", params).await.map_err(engine)?,
    };
    let thread_id = started["thread"]["id"].as_str().ok_or_else(|| Failure::new("ENGINE_ERROR", "thread/start returned no thread id."))?.to_owned();
    if admission.session_id.is_none() {
        state.active.lock().unwrap().insert(thread_id.clone());
        admission.session_id = Some(thread_id.clone());
    }
    *session_id = thread_id.clone();
    let mut incoming = state.hub.subscribe_thread(&thread_id);
    let mut converter = Converter::new(thread_id.clone());
    let model = started["model"].as_str().unwrap_or(&settings.model).to_owned();
    events.send("qwen", converter.init(&model, &state.config.workspace.to_string_lossy()).1).await?;

    let mut input = vec![json!({"type":"text","text":prompt,"text_elements":[]})];
    input.extend(options.images.iter().map(|url| json!({"type":"image","url":url})));
    let mut turn_params = json!({"threadId":thread_id,"input":input});
    if let Some(effort) = &options.effort {
        turn_params["effort"] = json!(effort);
    }
    let response = state.hub.request("turn/start", turn_params).await.map_err(engine)?;
    let turn_id = response["turn"]["id"].as_str().unwrap_or_default().to_owned();
    *turn = Some(turn_id.clone());

    loop {
        let Some(event) = incoming.recv().await else {
            return Err(Failure::new("ENGINE_ERROR", "The Codex runtime stopped before the turn completed."));
        };
        match event {
            HubEvent::Notification { method, params } => {
                if method == "turn/completed" {
                    if params["turn"]["id"] != turn_id.as_str() {
                        continue;
                    }
                    let (end, frame) = converter.turn_end(&params);
                    events.send(frame.0, frame.1).await?;
                    *turn = None;
                    return match end {
                        TurnEnd::Completed(text) => Ok(text),
                        TurnEnd::Failed(message) => Err(Failure::new("ENGINE_ERROR", message)),
                        TurnEnd::Interrupted => Err(Failure::new("INTERRUPTED", "The turn was interrupted.")),
                    };
                }
                let frames = converter.notification(&method, &params);
                events.frames(frames).await?;
            }
            HubEvent::Request { id, method, params } => {
                let Some(spec) = convert::interaction(&method, &params) else {
                    // Left parked: answer it with POST /api/server-requests/{id}.
                    events.send("qwen", json!({"type":"system","subtype":"server_request","session_id":thread_id,"id":id,"method":method,"params":params})).await?;
                    continue;
                };
                events
                    .send("interaction", json!({"id":id,"sessionId":thread_id,"tool":spec.tool,"arguments":spec.arguments,
                        "kind":if spec.approval {"approval"} else {"question"},"question":spec.question,"questions":spec.questions,
                        "preview":spec.preview,"options":spec.options}))
                    .await?;
            }
        }
    }
}
