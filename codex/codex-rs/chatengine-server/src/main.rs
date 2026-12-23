// Apple ld reports that __eh_frame exceeds the 16 MB compact-unwind limit. Only panic unwinding speed is
// affected, and neither fat LTO nor opt-level="s" is a reasonable way below the limit for this binary.
#![cfg_attr(target_os = "macos", allow(linker_messages))]
#![recursion_limit = "256"]
//! ChatEngine Codex server: the whole Codex agent (app-server, in-process) behind HTTP.
//! Console contract of qwen-code + full app-server protocol (`/api/rpc`, `/api/events`).

mod chat;
mod convert;
mod runtime;
mod settings;

use axum::body::to_bytes;
use axum::extract::{Path as AxumPath, Query, Request, State};
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use futures::StreamExt;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::env;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{Mutex as AsyncMutex, Semaphore, mpsc};
use tokio_stream::wrappers::{BroadcastStream, ReceiverStream};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const BODY_LIMIT: usize = 256 * 1024;
const CHAT_BODY_LIMIT: usize = 8 * 1024 * 1024;
const RPC_BODY_LIMIT: usize = 8 * 1024 * 1024;
const MAX_ACTIVE: usize = 4;

#[derive(Clone, Debug)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub data_dir: PathBuf,
    pub workspace: PathBuf,
    pub skills_dir: PathBuf,
    pub env_file: PathBuf,
    pub sandbox_override: Option<String>,
    pub token: Option<String>,
    pub cors_origin: Option<String>,
}

impl Config {
    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        let cwd = env::current_dir().map_err(|_| "Cannot resolve the working directory")?;
        let root = get("CHATENGINE_ROOT").map(PathBuf::from).unwrap_or_else(|| cwd.clone());
        let absolute = |path: PathBuf| if path.is_relative() { cwd.join(path) } else { path };
        let sandbox_override = get("CHATENGINE_CODEX_SANDBOX");
        if let Some(mode) = &sandbox_override {
            if !["read-only", "workspace-write", "danger-full-access"].contains(&mode.as_str()) {
                return Err("CHATENGINE_CODEX_SANDBOX must be read-only, workspace-write or danger-full-access".into());
            }
        }
        let path = |key: &str, default: &str| absolute(get(key).map(PathBuf::from).unwrap_or_else(|| root.join(default)));
        let config = Self {
            host: get("HOST").unwrap_or_else(|| "127.0.0.1".into()),
            port: get("PORT").unwrap_or_else(|| "3003".into()).parse().map_err(|_| "PORT must be an integer from 0 to 65535")?,
            data_dir: path("CHATENGINE_DATA_DIR", ".chatengine"),
            workspace: path("CHATENGINE_WORKSPACE", "workspace"),
            skills_dir: path("CHATENGINE_SKILLS_DIR", "skills"),
            env_file: path("CHATENGINE_ENV_FILE", ".env"),
            sandbox_override,
            token: get("CHATENGINE_API_TOKEN"),
            cors_origin: get("CHATENGINE_CORS_ORIGIN"),
        };
        if !matches!(config.host.as_str(), "127.0.0.1" | "localhost" | "::1") && config.token.is_none() {
            return Err("CHATENGINE_API_TOKEN is required when HOST is not loopback".into());
        }
        Ok(config)
    }

    pub fn codex_home(&self) -> PathBuf {
        self.data_dir.join("codex-home")
    }
}

pub struct AppState {
    pub config: Config,
    pub settings: AsyncMutex<settings::Settings>,
    pub hub: Arc<runtime::Hub>,
    pub arg0: codex_arg0::Arg0DispatchPaths,
    pub active: Mutex<HashSet<String>>,
    pub capacity: Arc<Semaphore>,
    pub shutdown: CancellationToken,
    pub restart: AsyncMutex<()>,
}

impl AppState {
    pub fn new(config: Config, settings: settings::Settings, arg0: codex_arg0::Arg0DispatchPaths) -> std::io::Result<Arc<Self>> {
        std::fs::create_dir_all(&config.workspace)?;
        write_codex_config(&config, &settings)?;
        Ok(Arc::new(Self {
            config,
            settings: AsyncMutex::new(settings),
            hub: Arc::new(runtime::Hub::default()),
            arg0,
            active: Mutex::default(),
            capacity: Arc::new(Semaphore::new(MAX_ACTIVE)),
            shutdown: CancellationToken::new(),
            restart: AsyncMutex::new(()),
        }))
    }

    pub fn start_options(&self) -> runtime::StartOptions {
        runtime::StartOptions {
            codex_home: self.config.codex_home(),
            workspace: self.config.workspace.clone(),
            skills_dir: Some(self.config.skills_dir.clone()),
            arg0: self.arg0.clone(),
        }
    }

    pub fn log(&self, event: &str, request_id: Uuid, fields: Value) {
        eprintln!("{}", json!({"ts":chrono::Utc::now().to_rfc3339(),"event":event,"requestId":request_id,"fields":fields}));
    }
}

fn write_codex_config(config: &Config, settings: &settings::Settings) -> std::io::Result<()> {
    let text = settings::codex_config(settings, config.sandbox_override.as_deref());
    settings::atomic_write(&config.codex_home().join("config.toml"), text.as_bytes())
}

pub struct ApiError(StatusCode, &'static str, String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":{"code":self.1,"message":self.2}}))).into_response()
    }
}

fn bad(code: &'static str, message: impl Into<String>) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, code, message.into())
}

type ApiResult = Result<Response, ApiError>;

pub fn router(state: Arc<AppState>) -> Router {
    Router::new()
        // Console contract (qwen-code compatible)
        .route("/api/health", get(health))
        .route("/api/settings", get(get_settings).patch(patch_settings))
        .route("/api/mcp", get(get_mcp))
        .route("/api/chat", post(chat))
        .route("/api/interactions/{id}", post(answer_interaction))
        .route("/api/sessions/{id}", delete(delete_session))
        .route("/api/skills", get(get_skills))
        .route("/api/tools", get(get_tools))
        .route("/api/runtime", get(get_runtime).post(restart_runtime))
        .route("/api/jobs", get(get_jobs))
        // Full Codex app-server protocol
        .route("/api/rpc", post(rpc))
        .route("/api/events", get(events))
        .route("/api/server-requests", get(list_server_requests))
        .route("/api/server-requests/{id}", post(answer_server_request))
        // Convenience routes over common protocol methods
        .route("/api/threads", get(list_threads).post(start_thread))
        .route("/api/threads/{id}", get(read_thread).delete(delete_session))
        .route("/api/threads/{id}/{action}", post(thread_action))
        .route("/api/models", get(list_models))
        .route("/api/features", get(list_features))
        .route("/api/config", get(read_config))
        .route("/api/account", get(read_account))
        .fallback(|| async { ApiError(StatusCode::NOT_FOUND, "NOT_FOUND", "Endpoint not found.".into()) })
        .method_not_allowed_fallback(|| async { ApiError(StatusCode::METHOD_NOT_ALLOWED, "METHOD_NOT_ALLOWED", "Method not allowed.".into()) })
        .layer(middleware::from_fn_with_state(state.clone(), security))
        .with_state(state)
}

fn allowed_origin(config: &Config, origin: &str) -> bool {
    ["http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:4173", "http://127.0.0.1:4173"].contains(&origin)
        || config.cors_origin.as_deref() == Some(origin)
}

/// Constant-time Bearer comparison.
fn authorized(header: Option<&str>, token: &str) -> bool {
    let Some(provided) = header.and_then(|value| value.strip_prefix("Bearer ")) else { return false };
    let mut difference = provided.len() ^ token.len();
    for (index, expected) in token.bytes().enumerate() {
        difference |= usize::from(expected ^ provided.as_bytes().get(index).copied().unwrap_or(0));
    }
    difference == 0
}

async fn security(State(state): State<Arc<AppState>>, request: Request, next: Next) -> Response {
    let origin = request.headers().get(header::ORIGIN).cloned();
    let origin_ok = |value: &HeaderValue| value.to_str().is_ok_and(|o| allowed_origin(&state.config, o));
    let public = request.uri().path() == "/api/health";
    let mut response = if origin.as_ref().is_some_and(|value| !origin_ok(value)) {
        ApiError(StatusCode::FORBIDDEN, "ORIGIN_FORBIDDEN", "This browser origin is not allowed.".into()).into_response()
    } else if request.method() == Method::OPTIONS {
        StatusCode::NO_CONTENT.into_response()
    } else if !public
        && state.config.token.as_ref().is_some_and(|token| !authorized(request.headers().get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()), token))
    {
        ApiError(StatusCode::UNAUTHORIZED, "UNAUTHORIZED", "A valid Bearer token is required.".into()).into_response()
    } else {
        let mut request = request;
        request.extensions_mut().insert(Uuid::new_v4());
        next.run(request).await
    };
    let headers = response.headers_mut();
    if let Some(origin) = origin.filter(origin_ok) {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        headers.insert(header::VARY, HeaderValue::from_static("Origin"));
        headers.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("GET, PATCH, POST, DELETE, OPTIONS"));
        headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("Content-Type, Authorization"));
    }
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    response
}

async fn read_json(request: Request, limit: usize) -> Result<Value, ApiError> {
    let json_type = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("application/json"));
    if !json_type {
        return Err(ApiError(StatusCode::UNSUPPORTED_MEDIA_TYPE, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json.".into()));
    }
    let bytes = to_bytes(request.into_body(), limit)
        .await
        .map_err(|_| ApiError(StatusCode::PAYLOAD_TOO_LARGE, "BODY_TOO_LARGE", "Request body exceeds the endpoint limit.".into()))?;
    serde_json::from_slice(&bytes).map_err(|_| bad("INVALID_JSON", "Request body must be valid JSON."))
}

/// Run a protocol method and wrap the result as an HTTP response.
async fn call(state: &AppState, method: &str, params: Value) -> Result<Value, ApiError> {
    state.hub.request(method, params).await.map_err(|error| {
        let status = if error.code == -32602 || error.code == -32600 { StatusCode::BAD_REQUEST } else { StatusCode::BAD_GATEWAY };
        ApiError(status, "RPC_ERROR", error.message)
    })
}

async fn health(State(state): State<Arc<AppState>>) -> Json<Value> {
    let ready = state.hub.ready().await;
    Json(json!({"status":"ok","implementation":"codex","engineReady":ready,"runtime":"in-process"}))
}

async fn get_settings(State(state): State<Arc<AppState>>, request: Request) -> Json<Value> {
    let reveal = request
        .uri()
        .query()
        .is_some_and(|query| url::form_urlencoded::parse(query.as_bytes()).any(|(key, value)| key == "reveal" && value == "true"));
    Json(state.settings.lock().await.public(reveal))
}

/// Save settings, rewrite config.toml and restart the runtime. Refused while chats run,
/// so no turn is cut off by a settings change.
async fn patch_settings(State(state): State<Arc<AppState>>, request: Request) -> ApiResult {
    let body = read_json(request, BODY_LIMIT).await?;
    let _restart = state.restart.lock().await;
    let mut current = state.settings.lock().await;
    let candidate = current.patch(body).map_err(|message| bad("INVALID_SETTINGS", message))?;
    if !state.active.lock().unwrap().is_empty() {
        return Err(ApiError(StatusCode::CONFLICT, "RUNTIME_BUSY", "Settings cannot change while a chat request is running.".into()));
    }
    let failed = |_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, "SETTINGS_SAVE_FAILED", "Unable to save settings.".into());
    let bytes = serde_json::to_vec_pretty(&candidate).expect("settings serialize");
    settings::atomic_write(&state.config.data_dir.join("settings.json"), &bytes).map_err(failed)?;
    write_codex_config(&state.config, &candidate).map_err(failed)?;
    *current = candidate;
    let public = current.public(false);
    drop(current);
    if let Err(error) = state.hub.start(&state.start_options()).await {
        return Err(ApiError(StatusCode::INTERNAL_SERVER_ERROR, "RUNTIME_RESTART_FAILED", format!("Settings saved but the runtime failed to start: {error:#}")));
    }
    Ok(Json(public).into_response())
}

async fn restart_runtime(State(state): State<Arc<AppState>>) -> ApiResult {
    let _restart = state.restart.lock().await;
    if !state.active.lock().unwrap().is_empty() {
        return Err(ApiError(StatusCode::CONFLICT, "RUNTIME_BUSY", "A chat request is running.".into()));
    }
    state
        .hub
        .start(&state.start_options())
        .await
        .map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, "RUNTIME_RESTART_FAILED", format!("{e:#}")))?;
    Ok(Json(json!({"restarted":true,"generation":state.hub.generation()})).into_response())
}

/// MCP servers as Codex sees them (`mcpServerStatus/list`), in the console's shape;
/// `raw` keeps the full protocol entries.
async fn get_mcp(State(state): State<Arc<AppState>>) -> ApiResult {
    let result = call(&state, "mcpServerStatus/list", json!({})).await?;
    let entries = result["data"].as_array().cloned().unwrap_or_default();
    let servers: Vec<Value> = entries
        .iter()
        .map(|s| {
            let status = s["runtimeStatus"].as_str().map(str::to_owned).or_else(|| s["runtimeStatus"]["status"].as_str().map(str::to_owned));
            json!({"name":s["name"],"status":status.unwrap_or_else(|| if s["toolsError"].is_null() {"configured".into()} else {"error".into()}),
                "toolCount":s["tools"].as_object().map(|t| t.len()).unwrap_or(0),"errorCode":s["toolsError"]})
        })
        .collect();
    Ok(Json(json!({"servers":servers,"raw":entries})).into_response())
}

async fn get_skills(State(state): State<Arc<AppState>>) -> ApiResult {
    let result = call(&state, "skills/list", json!({"cwds":[state.config.workspace],"forceReload":true})).await?;
    Ok(Json(json!({"skills":result["data"],"skillsDir":state.config.skills_dir,"raw":result})).into_response())
}

/// Codex has no tool-catalog RPC: built-in tools depend on model, features and settings.
/// Report the built-ins this server enables plus live MCP tools.
async fn get_tools(State(state): State<Arc<AppState>>) -> ApiResult {
    let settings = state.settings.lock().await.clone();
    let mcp = call(&state, "mcpServerStatus/list", json!({})).await?;
    let mcp_tools: Vec<Value> = mcp["data"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|s| s["tools"].as_object().into_iter().flatten().map(move |(name, _)| json!(format!("{}/{}", s["name"].as_str().unwrap_or("mcp"), name))))
        .collect();
    let mut builtin = vec!["shell (exec_command / write_stdin)", "apply_patch", "update_plan", "view_image", "request_user_input", "spawn_agent / send_input / wait (multi-agent, feature-gated)"];
    if settings.web_search != "disabled" {
        builtin.push("web_search");
    }
    Ok(Json(json!({"builtin":builtin,"mcp":mcp_tools,"note":"Exact built-in tools depend on the model family and [features]; see /api/features."})).into_response())
}

async fn get_runtime(State(state): State<Arc<AppState>>) -> ApiResult {
    let loaded = state.hub.request("thread/loaded/list", json!({})).await.ok();
    let pending = state.hub.pending.lock().unwrap().len();
    Ok(Json(json!({
        "runtime":"codex-in-process",
        "ready":state.hub.ready().await,
        "generation":state.hub.generation(),
        "lastError":*state.hub.last_error.lock().unwrap(),
        "codexHome":state.config.codex_home(),
        "workspace":state.config.workspace,
        "skillsDir":state.config.skills_dir,
        "sandboxOverride":state.config.sandbox_override,
        "activeSessions":state.active.lock().unwrap().iter().collect::<Vec<_>>(),
        "pendingServerRequests":pending,
        "loadedThreads":loaded,
    }))
    .into_response())
}

/// Running chat turns plus background terminals of loaded threads.
async fn get_jobs(State(state): State<Arc<AppState>>) -> ApiResult {
    let active: Vec<String> = state.active.lock().unwrap().iter().cloned().collect();
    let mut jobs: Vec<Value> = active.iter().map(|id| json!({"kind":"chat","sessionId":id,"status":"running"})).collect();
    for id in &active {
        if let Ok(terminals) = state.hub.request("thread/backgroundTerminals/list", json!({"threadId":id})).await {
            jobs.push(json!({"kind":"backgroundTerminals","sessionId":id,"terminals":terminals}));
        }
    }
    Ok(Json(json!({"jobs":jobs})).into_response())
}

fn valid_uuid(id: &str) -> bool {
    id.len() == 36 && Uuid::parse_str(id).is_ok()
}

async fn chat(State(state): State<Arc<AppState>>, request: Request) -> ApiResult {
    let request_id = request.extensions().get::<Uuid>().copied().unwrap_or_else(Uuid::new_v4);
    let body = read_json(request, CHAT_BODY_LIMIT).await?;
    let object = body.as_object().ok_or_else(|| bad("INVALID_REQUEST", "Chat must be a JSON object."))?;
    if object.keys().any(|key| !["prompt", "sessionId", "options", "skills"].contains(&key.as_str())) {
        return Err(bad("INVALID_REQUEST", "Unknown chat field."));
    }
    let mut prompt = object
        .get("prompt")
        .and_then(Value::as_str)
        .filter(|p| !p.trim().is_empty() && !p.contains('\0') && p.chars().count() <= 100_000)
        .ok_or_else(|| bad("INVALID_REQUEST", "prompt must contain 1 to 100000 characters."))?
        .to_owned();
    // qwen-code compatible skill selection: Codex activates skills by `$name` mention.
    if let Some(skills) = object.get("skills").filter(|v| !v.is_null()) {
        let names = skills.as_array().filter(|a| a.len() <= 16).ok_or_else(|| bad("INVALID_REQUEST", "skills must be an array of names."))?;
        for name in names {
            let name = name
                .as_str()
                .filter(|n| !n.is_empty() && n.len() <= 64 && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ':'))
                .ok_or_else(|| bad("INVALID_REQUEST", "Invalid skill name."))?;
            prompt = format!("${name} {prompt}");
        }
    }
    let options = chat::ChatOptions::parse(object.get("options")).map_err(|m| bad("INVALID_OPTIONS", m))?;
    let resume = match object.get("sessionId") {
        None | Some(Value::Null) => None,
        Some(Value::String(id)) if valid_uuid(id) => Some(id.to_ascii_lowercase()),
        Some(_) => return Err(bad("INVALID_REQUEST", "sessionId must be a UUID.")),
    };
    if state.shutdown.is_cancelled() {
        return Err(ApiError(StatusCode::SERVICE_UNAVAILABLE, "SHUTTING_DOWN", "The host is shutting down.".into()));
    }
    {
        let settings = state.settings.lock().await;
        if settings.provider == "openai" && settings.api_key.is_empty() {
            return Err(bad("API_KEY_REQUIRED", "Configure an API key before sending an OpenAI chat request."));
        }
    }
    let permit;
    {
        let mut active = state.active.lock().unwrap();
        if resume.as_ref().is_some_and(|id| active.contains(id)) {
            return Err(ApiError(StatusCode::CONFLICT, "SESSION_BUSY", "This session already has an active request.".into()));
        }
        permit = state
            .capacity
            .clone()
            .try_acquire_owned()
            .map_err(|_| ApiError(StatusCode::TOO_MANY_REQUESTS, "CAPACITY_EXCEEDED", "Four chat requests are already active.".into()))?;
        if let Some(id) = &resume {
            active.insert(id.clone());
        }
    }
    let admission = chat::Admission { state: state.clone(), session_id: resume.clone(), _permit: permit };
    let (sender, receiver) = mpsc::channel(64);
    tokio::spawn(chat::run(state.clone(), admission, prompt, resume, options, request_id, sender));
    let mut response = Sse::new(ReceiverStream::new(receiver))
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("keepalive"))
        .into_response();
    response.headers_mut().insert("x-accel-buffering", HeaderValue::from_static("no"));
    Ok(response)
}

fn parse_id(id: &str) -> Result<Uuid, ApiError> {
    Some(id).filter(|id| valid_uuid(id)).and_then(|id| Uuid::parse_str(id).ok()).ok_or_else(|| bad("INVALID_INTERACTION", "Interaction ID must be a UUID."))
}

fn resolve_error(code: &'static str) -> ApiError {
    match code {
        "INTERACTION_NOT_FOUND" => ApiError(StatusCode::NOT_FOUND, code, "This interaction is unavailable or already answered.".into()),
        _ => ApiError(StatusCode::GONE, "INTERACTION_EXPIRED", "The waiting request has ended.".into()),
    }
}

/// Console answer: `{answer}`; approvals accept exactly Approve or Cancel.
async fn answer_interaction(State(state): State<Arc<AppState>>, AxumPath(id): AxumPath<String>, request: Request) -> ApiResult {
    let id = parse_id(&id)?;
    let body = read_json(request, BODY_LIMIT).await?;
    let object = body.as_object().ok_or_else(|| bad("INVALID_INTERACTION", "Expected an answer object."))?;
    if object.len() != 1 || !object.contains_key("answer") {
        return Err(bad("INVALID_INTERACTION", "Only answer is accepted."));
    }
    let answer = body["answer"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 16000 && !s.contains('\0'))
        .ok_or_else(|| bad("INVALID_INTERACTION", "answer must be a nonempty string of at most 16000 bytes."))?;
    let pending = state.hub.pending.lock().unwrap().get(&id).cloned().ok_or_else(|| resolve_error("INTERACTION_NOT_FOUND"))?;
    let spec = convert::interaction(&pending.method, &pending.params)
        .ok_or_else(|| bad("INVALID_INTERACTION", "Answer this request with POST /api/server-requests/{id}."))?;
    if spec.approval && !["Approve", "Cancel"].contains(&answer) {
        return Err(bad("INVALID_INTERACTION", "This action requires Approve or Cancel."));
    }
    let result = convert::answer_result(&pending.method, &pending.params, answer);
    state.hub.resolve(id, Ok(result)).await.map_err(resolve_error)?;
    Ok(Json(json!({"accepted":true,"id":id})).into_response())
}

async fn list_server_requests(State(state): State<Arc<AppState>>) -> Json<Value> {
    let pending: Vec<Value> = state
        .hub
        .pending
        .lock()
        .unwrap()
        .iter()
        .map(|(id, p)| json!({"id":id,"method":p.method,"params":p.params,"threadId":p.thread_id}))
        .collect();
    Json(json!({"requests":pending}))
}

/// Raw answer for any server request: `{result: <JSON-RPC result>}` or
/// `{error: {code, message}}`.
async fn answer_server_request(State(state): State<Arc<AppState>>, AxumPath(id): AxumPath<String>, request: Request) -> ApiResult {
    let id = parse_id(&id)?;
    let body = read_json(request, RPC_BODY_LIMIT).await?;
    let result = match (body.get("result"), body.get("error")) {
        (Some(result), None) => Ok(result.clone()),
        (None, Some(error)) => Err(runtime::rpc_error(
            error["code"].as_i64().unwrap_or(-32000),
            error["message"].as_str().unwrap_or("Rejected by client").to_owned(),
        )),
        _ => return Err(bad("INVALID_REQUEST", "Send exactly one of result or error.")),
    };
    state.hub.resolve(id, result).await.map_err(resolve_error)?;
    Ok(Json(json!({"accepted":true,"id":id})).into_response())
}

/// Any app-server ClientRequest: `{method, params}` → `{result}` or `{error}`.
async fn rpc(State(state): State<Arc<AppState>>, request: Request) -> ApiResult {
    let body = read_json(request, RPC_BODY_LIMIT).await?;
    let method = body["method"].as_str().filter(|m| !m.is_empty() && m.len() <= 200).ok_or_else(|| bad("INVALID_REQUEST", "method is required."))?;
    if method == "initialize" {
        return Err(bad("INVALID_REQUEST", "The server already initialized the runtime."));
    }
    let params = body.get("params").cloned().unwrap_or(Value::Null);
    match state.hub.request(method, params).await {
        Ok(result) => Ok(Json(json!({"result":result})).into_response()),
        Err(error) => {
            let status = if error.code == -32602 || error.code == -32600 || error.code == -32601 { StatusCode::BAD_REQUEST } else { StatusCode::OK };
            Ok((status, Json(json!({"error":error}))).into_response())
        }
    }
}

/// All runtime traffic as SSE: `notification`, `serverRequest`, `serverRequest/resolved`,
/// `lagged`. Optional `?threadId=` filter.
async fn events(State(state): State<Arc<AppState>>, Query(query): Query<HashMap<String, String>>) -> Response {
    let thread = query.get("threadId").cloned();
    let stream = BroadcastStream::new(state.hub.events.subscribe()).filter_map(move |item| {
        let thread = thread.clone();
        async move {
            let value = match item {
                Ok(value) => value,
                Err(tokio_stream::wrappers::errors::BroadcastStreamRecvError::Lagged(n)) => json!({"type":"lagged","skipped":n}),
            };
            if let Some(thread) = &thread {
                if runtime::thread_of(&value["params"]).as_deref() != Some(thread.as_str()) {
                    return None;
                }
            }
            let kind = value["type"].as_str().unwrap_or("event").to_owned();
            Some(Ok::<_, std::convert::Infallible>(Event::default().event(kind).data(value.to_string())))
        }
    });
    let mut response = Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("keepalive")).into_response();
    response.headers_mut().insert("x-accel-buffering", HeaderValue::from_static("no"));
    response
}

async fn delete_session(State(state): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult {
    if !valid_uuid(&id) {
        return Err(bad("INVALID_SESSION", "The session id must be a UUID."));
    }
    if state.active.lock().unwrap().contains(&id) {
        return Err(ApiError(StatusCode::CONFLICT, "SESSION_BUSY", "Cancel the active request before deleting this session.".into()));
    }
    state
        .hub
        .request("thread/delete", json!({"threadId":id}))
        .await
        .map_err(|e| ApiError(StatusCode::NOT_FOUND, "SESSION_NOT_FOUND", e.message))?;
    Ok(Json(json!({"deleted":true,"sessionId":id})).into_response())
}

fn query_params(query: &HashMap<String, String>) -> Value {
    let mut params = serde_json::Map::new();
    for (key, value) in query {
        let parsed = match value.as_str() {
            "true" => json!(true),
            "false" => json!(false),
            v => v.parse::<i64>().map(Value::from).unwrap_or_else(|_| json!(v)),
        };
        params.insert(key.clone(), parsed);
    }
    Value::Object(params)
}

async fn list_threads(State(state): State<Arc<AppState>>, Query(query): Query<HashMap<String, String>>) -> ApiResult {
    Ok(Json(call(&state, "thread/list", query_params(&query)).await?).into_response())
}

/// Start a thread with server defaults; body fields override (ThreadStartParams).
async fn start_thread(State(state): State<Arc<AppState>>, request: Request) -> ApiResult {
    let body = if request.headers().contains_key(header::CONTENT_TYPE) { read_json(request, RPC_BODY_LIMIT).await? } else { json!({}) };
    let settings = state.settings.lock().await.clone();
    let (approval, sandbox) = settings::policy(&settings.approval_mode, state.config.sandbox_override.as_deref());
    let mut params = json!({"model":settings.model,"modelProvider":settings::PROVIDER_ID,"cwd":state.config.workspace,"approvalPolicy":approval,"sandbox":sandbox});
    if let Some(fields) = body.as_object() {
        for (k, v) in fields {
            params[k] = v.clone();
        }
    }
    Ok(Json(call(&state, "thread/start", params).await?).into_response())
}

async fn read_thread(State(state): State<Arc<AppState>>, AxumPath(id): AxumPath<String>, Query(query): Query<HashMap<String, String>>) -> ApiResult {
    let include = query.get("includeTurns").is_none_or(|v| v != "false");
    Ok(Json(call(&state, "thread/read", json!({"threadId":id,"includeTurns":include})).await?).into_response())
}

/// `POST /api/threads/{id}/{action}` → `thread/{action}` style methods. The body is merged
/// into the params after `threadId`.
async fn thread_action(State(state): State<Arc<AppState>>, AxumPath((id, action)): AxumPath<(String, String)>, request: Request) -> ApiResult {
    let method = match action.as_str() {
        "resume" => "thread/resume",
        "fork" => "thread/fork",
        "archive" => "thread/archive",
        "unarchive" => "thread/unarchive",
        "compact" => "thread/compact/start",
        "rollback" | "revert" => "thread/revert",
        "name" => "thread/name/set",
        "interrupt" => "turn/interrupt",
        "steer" => "turn/steer",
        "turn" => "turn/start",
        "review" => "review/start",
        "shell" => "thread/shellCommand",
        "turns" => "thread/turns/list",
        "unsubscribe" => "thread/unsubscribe",
        _ => return Err(ApiError(StatusCode::NOT_FOUND, "NOT_FOUND", "Unknown thread action.".into())),
    };
    let body = if request.headers().contains_key(header::CONTENT_TYPE) { read_json(request, RPC_BODY_LIMIT).await? } else { json!({}) };
    let mut params = json!({"threadId":id});
    if let Some(fields) = body.as_object() {
        for (k, v) in fields {
            params[k] = v.clone();
        }
    }
    if action == "review" && params.get("target").is_none() {
        params["target"] = json!({"type":"uncommittedChanges"});
    }
    Ok(Json(call(&state, method, params).await?).into_response())
}

async fn list_models(State(state): State<Arc<AppState>>, Query(query): Query<HashMap<String, String>>) -> ApiResult {
    Ok(Json(call(&state, "model/list", query_params(&query)).await?).into_response())
}

async fn list_features(State(state): State<Arc<AppState>>) -> ApiResult {
    Ok(Json(call(&state, "experimentalFeature/list", json!({})).await?).into_response())
}

async fn read_config(State(state): State<Arc<AppState>>) -> ApiResult {
    Ok(Json(call(&state, "config/read", json!({})).await?).into_response())
}

async fn read_account(State(state): State<Arc<AppState>>) -> ApiResult {
    Ok(Json(call(&state, "account/read", json!({})).await?).into_response())
}

/// Variables captured at startup and removed from the process environment, so shells and
/// MCP servers started by the agent never inherit the HTTP token or provider keys.
const SECRET_VARS: [&str; 5] = ["CHATENGINE_API_TOKEN", "OPENAI_API_KEY", "OLLAMA_API_KEY", "CHATENGINE_PROVIDER_API_KEY", "CODEX_API_KEY"];

fn main() -> anyhow::Result<()> {
    let secrets: HashMap<String, String> = SECRET_VARS
        .iter()
        .filter_map(|key| env::var(key).ok().map(|value| (key.to_string(), value)))
        .collect();
    for key in SECRET_VARS {
        // SAFETY: main thread, before any runtime or thread is created.
        unsafe { env::remove_var(key) };
    }
    // arg0 dispatch lets this binary also act as Codex's apply_patch / Linux sandbox helper.
    codex_arg0::arg0_dispatch_or_else(|arg0| async move { serve(arg0, secrets).await })
}

async fn serve(arg0: codex_arg0::Arg0DispatchPaths, secrets: HashMap<String, String>) -> anyhow::Result<()> {
    let lookup = |key: &str| secrets.get(key).cloned().or_else(|| env::var(key).ok()).filter(|v| !v.is_empty());
    let _ = tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_env("CODEX_RUST_LOG").unwrap_or_else(|_| "warn".into()))
        .try_init();
    let config = Config::from_lookup(lookup).map_err(anyhow::Error::msg)?;
    let settings = settings::Settings::load_or_bootstrap_with(&config.data_dir.join("settings.json"), &config.env_file, lookup)?;
    env::set_current_dir(&config.workspace).or_else(|_| {
        std::fs::create_dir_all(&config.workspace)?;
        env::set_current_dir(&config.workspace)
    })?;
    let address = format!("{}:{}", config.host, config.port);
    let state = AppState::new(config, settings, arg0)?;
    if let Err(error) = state.hub.start(&state.start_options()).await {
        eprintln!("warning: Codex runtime failed to start: {error:#}");
    }
    let listener = tokio::net::TcpListener::bind(&address).await?;
    eprintln!("chatengine-codex listening on http://{}", listener.local_addr()?);
    let shutdown = state.shutdown.clone();
    axum::serve(listener, router(state.clone()))
        .with_graceful_shutdown(async move {
            let terminate = async {
                #[cfg(unix)]
                if let Ok(mut signal) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
                    signal.recv().await;
                    return;
                }
                std::future::pending::<()>().await;
            };
            tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = terminate => {} }
            shutdown.cancel();
        })
        .await?;
    state.hub.shutdown().await;
    Ok(())
}

#[cfg(test)]
mod tests;
