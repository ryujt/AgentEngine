mod engine;
mod logging;
mod mcp;
mod overlap;
mod platform;
mod provider;
mod request_options;
#[cfg(test)]
mod requesttests;
mod sessions;
mod settings;
mod skills;
mod tools;
mod workflow;

use axum::{
    Json, Router,
    body::to_bytes,
    extract::{Path as AxumPath, Request, State},
    http::{HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response, Sse, sse::KeepAlive},
    routing::get,
};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    env,
    future::IntoFuture,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tokio::{
    net::TcpListener,
    sync::{Mutex as AsyncMutex, Semaphore, mpsc, oneshot},
    time::Duration,
};
use tokio_stream::wrappers::ReceiverStream;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const BODY_LIMIT: usize = 128 * 1024;

#[derive(Clone)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub data_dir: PathBuf,
    pub workspace: PathBuf,
    pub skills_dir: PathBuf,
    pub env_file: PathBuf,
    /// Child agents that may run at once (`CHATENGINE_MAX_PARALLEL_AGENTS`).
    pub max_parallel_agents: usize,
    /// Whether compatible providers are asked for parallel tool calls
    /// (`CHATENGINE_PARALLEL_TOOL_CALLS`).
    pub parallel_tool_calls: bool,
    token: Option<String>,
    cors_origin: Option<String>,
}
/// A process variable as text, `None` when it is unset. A value that is not valid Unicode keeps
/// U+FFFD in place of the bad bytes, so the variable's parser refuses it instead of taking it
/// for unset.
fn env_text(raw: Option<std::ffi::OsString>) -> Option<String> {
    raw.map(|value| value.to_string_lossy().into_owned())
}
/// Unset or empty selects the default; anything else must be a decimal integer in range.
fn parallel_agents(raw: Option<&str>) -> Result<usize, &'static str> {
    const INVALID: &str = "CHATENGINE_MAX_PARALLEL_AGENTS must be an integer from 1 to 16";
    match raw {
        None | Some("") => Ok(platform::DEFAULT_CHILD_CAPACITY),
        Some(value) if value.bytes().all(|byte| byte.is_ascii_digit()) => value
            .parse()
            .ok()
            .filter(|count| (1..=platform::MAX_CHILD_CAPACITY).contains(count))
            .ok_or(INVALID),
        Some(_) => Err(INVALID),
    }
}
/// Unset, empty or `auto` enables the provider flag; `off` disables it.
fn parallel_tool_calls(raw: Option<&str>) -> Result<bool, &'static str> {
    match raw {
        None | Some("" | "auto") => Ok(true),
        Some("off") => Ok(false),
        Some(_) => Err("CHATENGINE_PARALLEL_TOOL_CALLS must be auto or off"),
    }
}
/// The one place the platform is built from configuration, shared by startup and test state.
fn native_platform(config: &Config) -> Result<platform::NativePlatform, String> {
    platform::NativePlatform::with_child_capacity(
        config.data_dir.clone(),
        config.workspace.clone(),
        config.max_parallel_agents,
    )
}
impl Config {
    fn load() -> Result<Self, &'static str> {
        let root = env::var_os("CHATENGINE_ROOT")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")));
        let root = if root.is_absolute() {
            root
        } else {
            env::current_dir()
                .map_err(|_| "Cannot resolve root")?
                .join(root)
        };
        let mut config = Self {
            host: env::var("HOST").unwrap_or_else(|_| "127.0.0.1".into()),
            port: env::var("PORT")
                .unwrap_or_else(|_| "3002".into())
                .parse()
                .map_err(|_| "PORT must be an integer from 0 to 65535")?,
            data_dir: env::var_os("CHATENGINE_DATA_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| root.join(".chatengine")),
            workspace: env::var_os("CHATENGINE_WORKSPACE")
                .map(PathBuf::from)
                .unwrap_or_else(|| root.join("workspace")),
            skills_dir: env::var_os("CHATENGINE_SKILLS_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| root.join("skills")),
            env_file: env::var_os("CHATENGINE_ENV_FILE")
                .map(PathBuf::from)
                .unwrap_or_else(|| root.join(".env")),
            max_parallel_agents: parallel_agents(
                env_text(env::var_os("CHATENGINE_MAX_PARALLEL_AGENTS")).as_deref(),
            )?,
            parallel_tool_calls: parallel_tool_calls(
                env_text(env::var_os("CHATENGINE_PARALLEL_TOOL_CALLS")).as_deref(),
            )?,
            token: env::var("CHATENGINE_API_TOKEN")
                .ok()
                .filter(|value| !value.is_empty()),
            cors_origin: env::var("CHATENGINE_CORS_ORIGIN")
                .ok()
                .filter(|value| !value.is_empty()),
        };
        let cwd = env::current_dir().map_err(|_| "Cannot resolve paths")?;
        for path in [
            &mut config.data_dir,
            &mut config.workspace,
            &mut config.skills_dir,
            &mut config.env_file,
        ] {
            if path.is_relative() {
                *path = cwd.join(&*path);
            }
        }
        if !matches!(config.host.as_str(), "127.0.0.1" | "localhost" | "::1")
            && config.token.is_none()
        {
            return Err("CHATENGINE_API_TOKEN is required when HOST is not loopback");
        }
        Ok(config)
    }
}

pub struct PendingInteraction {
    pub session_id: String,
    pub tool: String,
    pub arguments: Value,
    pub approval: bool,
    pub sender: oneshot::Sender<String>,
}
pub struct AppState {
    pub config: Config,
    pub settings: AsyncMutex<settings::Settings>,
    pub platform: platform::NativePlatform,
    pub interactions: Mutex<HashMap<Uuid, PendingInteraction>>,
    pub logger: logging::Logger,
    pub capacity: Arc<Semaphore>,
    pub active: Mutex<HashSet<Uuid>>,
    pub shutdown: CancellationToken,
}

type ApiResult = Result<Response, ApiError>;
struct ApiError(StatusCode, &'static str, &'static str);
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.0,
            Json(json!({"error":{"code":self.1,"message":self.2}})),
        )
            .into_response()
    }
}
fn bad(code: &'static str, message: &'static str) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, code, message)
}

fn router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/settings", get(get_settings).patch(patch_settings))
        .route("/api/chat", axum::routing::post(chat))
        .route("/api/sessions/{id}", axum::routing::delete(delete_session))
        .route("/api/skills", get(get_skills))
        .route("/api/tools", get(get_tools))
        .route("/api/mcp", get(get_mcp))
        .route("/api/runtime", get(get_runtime))
        .route("/api/jobs", get(get_jobs))
        .route(
            "/api/interactions/{id}",
            axum::routing::post(answer_interaction),
        )
        .fallback(|| async { ApiError(StatusCode::NOT_FOUND, "NOT_FOUND", "Endpoint not found.") })
        .method_not_allowed_fallback(|| async {
            ApiError(
                StatusCode::METHOD_NOT_ALLOWED,
                "METHOD_NOT_ALLOWED",
                "Method not allowed.",
            )
        })
        .layer(middleware::from_fn_with_state(state.clone(), security))
        .with_state(state)
}

async fn security(State(state): State<Arc<AppState>>, request: Request, next: Next) -> Response {
    let request_id = Uuid::new_v4();
    let started = std::time::Instant::now();
    let route = match request.uri().path() {
        "/api/health" => "health",
        "/api/settings" => "settings",
        "/api/chat" => "chat",
        "/api/skills" => "skills",
        "/api/tools" => "tools",
        "/api/mcp" => "mcp",
        "/api/runtime" => "runtime",
        "/api/jobs" => "jobs",
        path if path.starts_with("/api/interactions/") => "interaction",
        path if path.starts_with("/api/sessions/") => "session",
        _ => "other",
    };
    let origin = request.headers().get(header::ORIGIN).cloned();
    let method = match *request.method() {
        Method::GET => "GET",
        Method::POST => "POST",
        Method::PATCH => "PATCH",
        Method::OPTIONS => "OPTIONS",
        Method::DELETE => "DELETE",
        Method::PUT => "PUT",
        Method::HEAD => "HEAD",
        _ => "OTHER",
    };
    state.logger.event(
        "http.start",
        Some(request_id),
        Some(0),
        json!({"route":route,"method":method}),
    );
    let mut response = if origin.as_ref().is_some_and(|value| {
        value
            .to_str()
            .ok()
            .is_none_or(|origin| !allowed_origin(&state.config, origin))
    }) {
        ApiError(
            StatusCode::FORBIDDEN,
            "ORIGIN_FORBIDDEN",
            "This browser origin is not allowed.",
        )
        .into_response()
    } else if request.method() == Method::OPTIONS {
        StatusCode::NO_CONTENT.into_response()
    } else if route != "health"
        && state.config.token.as_ref().is_some_and(|token| {
            !authorized(
                request
                    .headers()
                    .get(header::AUTHORIZATION)
                    .and_then(|value| value.to_str().ok()),
                token,
            )
        })
    {
        ApiError(
            StatusCode::UNAUTHORIZED,
            "UNAUTHORIZED",
            "A valid Bearer token is required.",
        )
        .into_response()
    } else {
        let mut request = request;
        request.extensions_mut().insert(request_id);
        next.run(request).await
    };
    if let Some(origin) = origin.filter(|value| {
        value
            .to_str()
            .ok()
            .is_some_and(|origin| allowed_origin(&state.config, origin))
    }) {
        response
            .headers_mut()
            .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        response
            .headers_mut()
            .insert(header::VARY, HeaderValue::from_static("Origin"));
        response.headers_mut().insert(
            header::ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET, PATCH, POST, OPTIONS"),
        );
        response.headers_mut().insert(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static("Content-Type, Authorization"),
        );
    }
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response.headers_mut().insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    state.logger.event("http.response",Some(request_id),Some(0),json!({"route":route,"status":response.status().as_u16(),"elapsedMs":started.elapsed().as_millis()}));
    response
}

fn allowed_origin(config: &Config, origin: &str) -> bool {
    [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
    ]
    .contains(&origin)
        || config.cors_origin.as_deref() == Some(origin)
}
fn authorized(header: Option<&str>, token: &str) -> bool {
    let Some(provided) = header.and_then(|value| value.strip_prefix("Bearer ")) else {
        return false;
    };
    let mut difference = provided.len() ^ token.len();
    for (index, expected) in token.bytes().enumerate() {
        difference |= usize::from(expected ^ provided.as_bytes().get(index).copied().unwrap_or(0));
    }
    difference == 0
}

async fn health() -> Json<Value> {
    Json(json!({"status":"ok","implementation":"rust","engineReady":true}))
}

async fn get_skills(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({"skills":skill_catalog(&state,&state.config.workspace)}))
}
async fn get_tools(State(state): State<Arc<AppState>>) -> Json<Value> {
    let settings = mcp_settings(&state, &*state.settings.lock().await);
    let mut registry =
        mcp::Registry::discover(&settings, &state.config.workspace, &state.shutdown, true).await;
    let mut descriptors = tools::descriptors();
    descriptors.extend(state.platform.descriptors());
    descriptors.extend_from_slice(registry.descriptors());
    let descriptors = tools::cap_descriptors(descriptors);
    let output =
        json!({"tools":descriptors,"mcp":registry.statuses,"mcpServers":registry.statuses});
    registry.close().await;
    Json(output)
}
async fn get_mcp(State(state): State<Arc<AppState>>) -> Json<Value> {
    let settings = mcp_settings(&state, &*state.settings.lock().await);
    let mut registry =
        mcp::Registry::discover(&settings, &state.config.workspace, &state.shutdown, true).await;
    let output = json!({"servers":registry.statuses});
    registry.close().await;
    Json(output)
}

pub fn skill_catalog(state: &AppState, workspace: &std::path::Path) -> Vec<skills::Skill> {
    let extra = state.platform.extension_skill_paths().unwrap_or_default();
    if extra.is_empty() {
        skills::discover(&state.config.skills_dir, workspace)
    } else {
        skills::discover_extra(&state.config.skills_dir, workspace, &extra)
    }
}
fn mask_runtime(value: &mut Value) {
    match value {
        Value::Object(object) => {
            for (key, value) in object {
                if ["env", "headers"].contains(&key.as_str()) {
                    if let Some(fields) = value.as_object_mut() {
                        for item in fields.values_mut() {
                            *item = json!(mcp::MASK);
                        }
                        continue;
                    }
                }
                mask_runtime(value);
            }
        }
        Value::Array(array) => {
            for value in array {
                mask_runtime(value);
            }
        }
        _ => {}
    }
}
pub fn mcp_settings(state: &AppState, settings: &settings::Settings) -> settings::Settings {
    let mut snapshot = settings.clone();
    if let Ok(Value::Object(servers)) = state.platform.extension_mcp_servers() {
        for (name, value) in servers {
            if snapshot.mcp_servers.len() >= 16 || snapshot.mcp_servers.contains_key(&name) {
                continue;
            }
            if let Ok(config) = serde_json::from_value::<mcp::McpConfig>(value) {
                let candidate = std::collections::BTreeMap::from([(name.clone(), config.clone())]);
                if mcp::validate(&candidate).is_ok() {
                    snapshot.mcp_servers.insert(name, config);
                }
            }
        }
    }
    snapshot
}
async fn get_runtime(State(state): State<Arc<AppState>>) -> ApiResult {
    let mut snapshot = state.platform.state_snapshot().map_err(|_| {
        ApiError(
            StatusCode::INTERNAL_SERVER_ERROR,
            "RUNTIME_UNAVAILABLE",
            "Native runtime state is unavailable.",
        )
    })?;
    mask_runtime(&mut snapshot);
    Ok(Json(json!({"runtime":"native-rust","tools":state.platform.descriptors().iter().map(|d|d["function"]["name"].clone()).collect::<Vec<_>>(),"state":snapshot})).into_response())
}
async fn get_jobs(State(state): State<Arc<AppState>>) -> ApiResult {
    let snapshot = state.platform.state_snapshot().map_err(|_| {
        ApiError(
            StatusCode::INTERNAL_SERVER_ERROR,
            "RUNTIME_UNAVAILABLE",
            "Native runtime state is unavailable.",
        )
    })?;
    Ok(Json(json!({"jobs":snapshot["jobs"].as_object().map(|m|m.values().cloned().collect::<Vec<_>>()).unwrap_or_default()})).into_response())
}
async fn answer_interaction(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    request: Request,
) -> ApiResult {
    let id = parse_session(&id)
        .ok_or_else(|| bad("INVALID_INTERACTION", "Interaction ID must be a UUID."))?;
    let body = read_json(request).await?;
    let object = body
        .as_object()
        .ok_or_else(|| bad("INVALID_INTERACTION", "Expected an answer object."))?;
    if object.len() != 1 || !object.contains_key("answer") {
        return Err(bad("INVALID_INTERACTION", "Only answer is accepted."));
    }
    let answer = body["answer"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 16000 && !s.contains('\0'))
        .ok_or_else(|| {
            bad(
                "INVALID_INTERACTION",
                "answer must be a nonempty string of at most 16000 bytes.",
            )
        })?;
    let mut pending = state.interactions.lock().expect("pending interactions");
    let interaction = pending.get(&id).ok_or(ApiError(
        StatusCode::NOT_FOUND,
        "INTERACTION_NOT_FOUND",
        "This interaction is unavailable or already answered.",
    ))?;
    if interaction.approval && !["Approve", "Cancel"].contains(&answer) {
        return Err(bad(
            "INVALID_INTERACTION",
            "This action requires Approve or Cancel.",
        ));
    }
    let interaction = pending.remove(&id).expect("pending interaction");
    interaction.sender.send(answer.to_owned()).map_err(|_| {
        ApiError(
            StatusCode::GONE,
            "INTERACTION_EXPIRED",
            "The waiting request has ended.",
        )
    })?;
    Ok(Json(json!({"accepted":true,"id":id})).into_response())
}

async fn get_settings(State(state): State<Arc<AppState>>, request: Request) -> ApiResult {
    let reveal = request.uri().query().is_some_and(|query| {
        url::form_urlencoded::parse(query.as_bytes())
            .any(|(key, value)| key == "reveal" && value == "true")
    });
    Ok(Json(state.settings.lock().await.public(reveal)).into_response())
}

async fn read_json(request: Request) -> Result<Value, ApiError> {
    if !request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value
                .split(';')
                .next()
                .is_some_and(|value| value.trim().eq_ignore_ascii_case("application/json"))
        })
    {
        return Err(ApiError(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "UNSUPPORTED_MEDIA_TYPE",
            "Content-Type must be application/json.",
        ));
    }
    let limit = if request.uri().path() == "/api/chat" {
        request_options::CHAT_BODY_LIMIT
    } else {
        BODY_LIMIT
    };
    let bytes = to_bytes(request.into_body(), limit).await.map_err(|_| {
        ApiError(
            StatusCode::PAYLOAD_TOO_LARGE,
            "BODY_TOO_LARGE",
            "Request body exceeds the endpoint limit.",
        )
    })?;
    serde_json::from_slice(&bytes)
        .map_err(|_| bad("INVALID_JSON", "Request body must be valid JSON."))
}

async fn patch_settings(State(state): State<Arc<AppState>>, request: Request) -> ApiResult {
    let request_id = request.extensions().get::<Uuid>().copied();
    let body = read_json(request).await?;
    let fields: Vec<String> = body
        .as_object()
        .map(|fields| fields.keys().cloned().collect())
        .unwrap_or_default();
    let mut current = state.settings.lock().await;
    let candidate = current
        .patch(body)
        .map_err(|message| bad("INVALID_SETTINGS", message))?;
    settings::atomic_json(&state.config.data_dir.join("settings.json"), &candidate).map_err(
        |_| {
            ApiError(
                StatusCode::INTERNAL_SERVER_ERROR,
                "SETTINGS_SAVE_FAILED",
                "Unable to save settings.",
            )
        },
    )?;
    *current = candidate;
    state.logger.event(
        "settings.updated",
        request_id,
        Some(1),
        json!({"fields":fields,"apiKeySet":!current.api_key.is_empty()}),
    );
    Ok(Json(current.public(false)).into_response())
}

async fn chat(State(state): State<Arc<AppState>>, request: Request) -> ApiResult {
    let request_id = request
        .extensions()
        .get::<Uuid>()
        .copied()
        .unwrap_or_else(Uuid::new_v4);
    let body = read_json(request).await?;
    let object = body
        .as_object()
        .ok_or_else(|| bad("INVALID_REQUEST", "Chat must be a JSON object."))?;
    if object
        .keys()
        .any(|key| !["prompt", "sessionId", "skills", "options"].contains(&key.as_str()))
    {
        return Err(bad("INVALID_REQUEST", "Unknown chat field."));
    }
    let prompt = object
        .get("prompt")
        .and_then(Value::as_str)
        .filter(|prompt| {
            !prompt.trim().is_empty() && !prompt.contains('\0') && prompt.chars().count() <= 100_000
        })
        .ok_or_else(|| {
            bad(
                "INVALID_REQUEST",
                "prompt must contain 1 to 100000 characters.",
            )
        })?
        .to_owned();
    let resume = object.contains_key("sessionId");
    let session_id = match object.get("sessionId") {
        Some(Value::String(id)) => {
            parse_session(id).ok_or_else(|| bad("INVALID_REQUEST", "sessionId must be a UUID."))?
        }
        Some(_) => return Err(bad("INVALID_REQUEST", "sessionId must be a UUID.")),
        None => Uuid::new_v4(),
    };
    let catalog = skill_catalog(&state, &state.config.workspace);
    let (prompt, selected) = skills::select(&prompt, object.get("skills"), &catalog)
        .map_err(|message| bad("INVALID_REQUEST", message))?;
    let saved_settings = state.settings.lock().await.clone();
    let (settings, options, fingerprint) =
        request_options::RequestOptions::parse(object.get("options"), &saved_settings)
            .map_err(|message| bad("INVALID_OPTIONS", message))?;
    if state.shutdown.is_cancelled() {
        return Err(ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            "SHUTTING_DOWN",
            "The host is shutting down.",
        ));
    }
    let permit;
    {
        let mut active = state.active.lock().expect("active sessions");
        if active.contains(&session_id) {
            return Err(ApiError(
                StatusCode::CONFLICT,
                "SESSION_BUSY",
                "This session already has an active request.",
            ));
        }
        if resume {
            let stored =
                sessions::Session::load(&state.config.data_dir.join("sessions"), session_id)
                    .map_err(|code| {
                        if code == "SESSION_UNAVAILABLE" {
                            state.logger.event(
                                "session.unavailable",
                                Some(request_id),
                                None,
                                json!({"sessionId":session_id,"reason":"INVALID_SNAPSHOT"}),
                            );
                        }
                        ApiError(
                            StatusCode::NOT_FOUND,
                            "SESSION_NOT_FOUND",
                            "The session is unavailable or does not belong to this host.",
                        )
                    })?;
            if stored.isolated_child {
                return Err(ApiError(
                    StatusCode::CONFLICT,
                    "SESSION_PROFILE_MISMATCH",
                    "Resume the parent session to continue an isolated delegated run.",
                ));
            }
            if stored.execution_profile != fingerprint
                && (options.isolate_platform_context
                    || !stored.messages.is_empty()
                    || stored.execution_profile.is_some())
            {
                return Err(ApiError(
                    StatusCode::CONFLICT,
                    "SESSION_PROFILE_MISMATCH",
                    "Continue this session with the same application profile and instructions, or start a new session.",
                ));
            }
        }
        if settings.provider == "openai" && settings.api_key.is_empty() {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "API_KEY_REQUIRED",
                "Configure an API key before sending an OpenAI chat request.",
            ));
        }
        permit = state.capacity.clone().try_acquire_owned().map_err(|_| {
            ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "CAPACITY_EXCEEDED",
                "Four chat requests are already active.",
            )
        })?;
        active.insert(session_id);
    }
    let admission = engine::Admission {
        session_id,
        state: state.clone(),
        _permit: permit,
    };
    let mut session = if resume {
        sessions::Session::load(&state.config.data_dir.join("sessions"), session_id).map_err(
            |_| {
                ApiError(
                    StatusCode::NOT_FOUND,
                    "SESSION_NOT_FOUND",
                    "The session is unavailable.",
                )
            },
        )?
    } else {
        let mut session = sessions::Session::new(session_id);
        // Even a failed first turn can dispatch tools. Bind an isolated session
        // before exposing its ID or executing any part of the turn.
        if options.isolate_platform_context {
            session.execution_profile = fingerprint.clone();
        }
        session
            .save(&state.config.data_dir.join("sessions"))
            .map_err(|_| {
                ApiError(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "SESSION_SAVE_FAILED",
                    "Unable to create the session.",
                )
            })?;
        session
    };
    session.execution_profile = fingerprint;
    let (sender, receiver) = mpsc::channel(2);
    tokio::spawn(engine::run(
        admission, settings, options, prompt, session, selected, request_id, sender,
    ));
    let mut response = Sse::new(ReceiverStream::new(receiver))
        .keep_alive(
            KeepAlive::new()
                .interval(Duration::from_secs(15))
                .text("keepalive"),
        )
        .into_response();
    response
        .headers_mut()
        .insert("x-accel-buffering", HeaderValue::from_static("no"));
    Ok(response)
}

async fn delete_session(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> ApiResult {
    let id = parse_session(&id)
        .ok_or_else(|| bad("INVALID_SESSION", "The session id must be a UUID."))?;
    let active = state.active.lock().expect("active sessions");
    if active.contains(&id) {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "SESSION_BUSY",
            "Cancel the active request before deleting this session.",
        ));
    }
    let file = state
        .config
        .data_dir
        .join("sessions")
        .join(format!("{id}.json"));
    match std::fs::remove_file(file) {
        Ok(()) => Ok(Json(json!({"deleted":true,"sessionId":id})).into_response()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Err(ApiError(
            StatusCode::NOT_FOUND,
            "SESSION_NOT_FOUND",
            "The session is unavailable.",
        )),
        Err(_) => Err(ApiError(
            StatusCode::INTERNAL_SERVER_ERROR,
            "SESSION_DELETE_FAILED",
            "Unable to delete the session.",
        )),
    }
}

fn parse_session(value: &str) -> Option<Uuid> {
    if value.len() != 36 {
        return None;
    }
    let id = Uuid::parse_str(value).ok()?;
    (id.hyphenated().to_string().eq_ignore_ascii_case(value)).then_some(id)
}

#[tokio::main]
async fn main() {
    if let Err(message) = serve().await {
        eprintln!("chatengine-rust: {message}");
        std::process::exit(1);
    }
}

async fn serve() -> Result<(), &'static str> {
    let config = Config::load()?;
    for path in [&config.data_dir, &config.data_dir.join("sessions")] {
        settings::private_dir(path).map_err(|_| "Unable to prepare private data directories")?;
    }
    std::fs::create_dir_all(&config.workspace).map_err(|_| "Unable to prepare the workspace")?;
    let settings = settings::Settings::load_or_bootstrap(
        &config.data_dir.join("settings.json"),
        &config.env_file,
    )
    .map_err(|error| {
        if settings::endpoint_required(&error) {
            settings::ENDPOINT_REQUIRED
        } else {
            "Unable to initialize settings; validate stored settings or environment defaults"
        }
    })?;
    let logger = logging::Logger::new(config.data_dir.join("logs"))
        .map_err(|_| "Unable to prepare diagnostic logs")?;
    let state = Arc::new(AppState {
        config: config.clone(),
        platform: native_platform(&config).map_err(|_| "Unable to initialize native platform")?,
        interactions: Mutex::new(HashMap::new()),
        settings: AsyncMutex::new(settings),
        logger,
        capacity: Arc::new(Semaphore::new(4)),
        active: Mutex::new(HashSet::new()),
        shutdown: CancellationToken::new(),
    });
    let scheduler_state = state.clone();
    let scheduler = tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(1));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {_=scheduler_state.shutdown.cancelled()=>break,_=interval.tick()=>{}}
            let snapshot = scheduler_state.settings.lock().await.clone();
            let runner = engine::background_runner(scheduler_state.clone(), snapshot);
            let _ = scheduler_state
                .platform
                .run_due_jobs(runner, scheduler_state.shutdown.child_token())
                .await;
        }
    });
    let listener = TcpListener::bind((config.host.as_str(), config.port))
        .await
        .map_err(|_| "Unable to bind HTTP listener")?;
    state.logger.event("server.start",None,None,json!({"port":listener.local_addr().map(|addr|addr.port()).unwrap_or(config.port),"engineReady":true,"tokenRequired":config.token.is_some(),"maxParallelAgents":state.platform.child_capacity(),"parallelToolCalls":config.parallel_tool_calls}));
    println!(
        "ChatEngine Rust listening on http://{}:{}",
        config.host,
        listener
            .local_addr()
            .map(|addr| addr.port())
            .unwrap_or(config.port)
    );
    let shutdown_state = state.clone();
    let server = axum::serve(listener, router(state.clone()))
        .with_graceful_shutdown(async move {
            #[cfg(unix)]
            {
                let mut terminate =
                    tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                        .expect("SIGTERM handler");
                tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = terminate.recv() => {} }
            }
            #[cfg(not(unix))]
            let _ = tokio::signal::ctrl_c().await;
            shutdown_state
                .logger
                .event("server.shutdown", None, None, json!({}));
            shutdown_state.shutdown.cancel();
        })
        .into_future();
    tokio::pin!(server);
    tokio::select! {
        result = &mut server => result.map_err(|_|"HTTP server failed")?,
        _ = state.shutdown.cancelled() => {
            if tokio::time::timeout(Duration::from_secs(8), &mut server).await.is_err() {
                state.logger.event("server.shutdown_deadline",None,None,json!({}));
            }
        }
    }
    let _ = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if state.active.lock().expect("active sessions").is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    scheduler.abort();
    let logger = state.logger.clone();
    let _ = tokio::task::spawn_blocking(move || logger.flush()).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use futures_util::StreamExt;
    use tower::ServiceExt;

    pub(super) fn test_state(path: &std::path::Path) -> Arc<AppState> {
        test_state_with(path, platform::DEFAULT_CHILD_CAPACITY)
    }
    /// Builds the platform through `native_platform`, the same wiring `serve` uses.
    pub(super) fn test_state_with(path: &std::path::Path, capacity: usize) -> Arc<AppState> {
        test_state_from(path, capacity, true)
    }
    /// `parallel_tool_calls` is the operator switch `CHATENGINE_PARALLEL_TOOL_CALLS`.
    pub(super) fn test_state_from(
        path: &std::path::Path,
        capacity: usize,
        parallel_tool_calls: bool,
    ) -> Arc<AppState> {
        settings::private_dir(&path.join("sessions")).unwrap();
        std::fs::create_dir_all(path.join("workspace")).unwrap();
        let config = Config {
            host: "127.0.0.1".into(),
            port: 0,
            data_dir: path.into(),
            workspace: path.join("workspace"),
            skills_dir: path.join("skills"),
            env_file: path.join("missing.env"),
            max_parallel_agents: capacity,
            parallel_tool_calls,
            token: Some("host-secret".into()),
            cors_origin: None,
        };
        Arc::new(AppState {
            platform: native_platform(&config).unwrap(),
            config,
            interactions: Mutex::new(HashMap::new()),
            settings: AsyncMutex::new(settings::Settings::default()),
            logger: logging::Logger::new(path.join("logs")).unwrap(),
            capacity: Arc::new(Semaphore::new(4)),
            active: Mutex::new(HashSet::new()),
            shutdown: CancellationToken::new(),
        })
    }
    #[test]
    fn parallel_agents_env_is_bounded() {
        assert_eq!(parallel_agents(None), Ok(4));
        assert_eq!(parallel_agents(Some("")), Ok(4));
        assert_eq!(parallel_agents(Some("1")), Ok(1));
        assert_eq!(parallel_agents(Some("16")), Ok(16));
        for invalid in ["0", "17", "abc", "-1", "+4", " 4", "4 ", "4.0", "0x4"] {
            assert_eq!(
                parallel_agents(Some(invalid)),
                Err("CHATENGINE_MAX_PARALLEL_AGENTS must be an integer from 1 to 16"),
                "{invalid:?}"
            );
        }
        // A digit string too long for usize is refused, not wrapped or defaulted.
        assert!(parallel_agents(Some("99999999999999999999999999")).is_err());
    }
    #[test]
    fn parallel_tool_calls_env_accepts_auto_and_off() {
        assert_eq!(parallel_tool_calls(None), Ok(true));
        assert_eq!(parallel_tool_calls(Some("")), Ok(true));
        assert_eq!(parallel_tool_calls(Some("auto")), Ok(true));
        assert_eq!(parallel_tool_calls(Some("off")), Ok(false));
        for invalid in ["on", "true", "false", "0", "OFF", "Auto", " off"] {
            assert_eq!(
                parallel_tool_calls(Some(invalid)),
                Err("CHATENGINE_PARALLEL_TOOL_CALLS must be auto or off"),
                "{invalid:?}"
            );
        }
    }
    #[cfg(unix)]
    #[test]
    fn non_unicode_parallel_settings_are_invalid_not_unset() {
        use std::os::unix::ffi::OsStringExt;
        let raw = |bytes: &[u8]| Some(std::ffi::OsString::from_vec(bytes.to_vec()));
        assert_eq!(env_text(None), None);
        assert_eq!(env_text(raw(b"16")).as_deref(), Some("16"));
        assert_eq!(
            parallel_agents(env_text(raw(b"\xff\xfe")).as_deref()),
            Err("CHATENGINE_MAX_PARALLEL_AGENTS must be an integer from 1 to 16")
        );
        assert_eq!(
            parallel_tool_calls(env_text(raw(b"o\xffff")).as_deref()),
            Err("CHATENGINE_PARALLEL_TOOL_CALLS must be auto or off")
        );
    }
    #[test]
    fn configured_capacity_reaches_the_platform() {
        let directory = tempfile::tempdir().unwrap();
        let state = test_state_with(directory.path(), 2);
        assert_eq!(state.platform.child_capacity(), 2);
        assert_eq!(state.platform.child_permits_available(), 2);
        let directory = tempfile::tempdir().unwrap();
        let state = test_state(directory.path());
        assert_eq!(state.platform.child_capacity(), 4);
        assert_eq!(state.platform.child_permits_available(), 4);
    }
    #[tokio::test]
    async fn http_security_and_settings_contract() {
        let directory = tempfile::tempdir().unwrap();
        let app = router(test_state(directory.path()));
        let health = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(health.status(), StatusCode::OK);
        let unauthorized = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/settings")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
        let forbidden = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .header("Origin", "https://untrusted.example")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);
        let preflight = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("OPTIONS")
                    .uri("/api/chat")
                    .header("Origin", "http://localhost:5173")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(preflight.status(), StatusCode::NO_CONTENT);
        assert_eq!(
            preflight.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
            "http://localhost:5173"
        );
        let patch = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri("/api/settings")
                    .header("Authorization", "Bearer host-secret")
                    .header("Content-Type", "application/json")
                    .body(Body::from(
                        r#"{"apiKey":"private-test-key","model":"test-model"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(patch.status(), StatusCode::OK);
        let value: Value =
            serde_json::from_slice(&to_bytes(patch.into_body(), BODY_LIMIT).await.unwrap())
                .unwrap();
        assert_eq!(value["apiKey"], "");
        assert_eq!(value["apiKeySet"], true);
        let reveal = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/settings?reveal=true")
                    .header("Authorization", "Bearer host-secret")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let value: Value =
            serde_json::from_slice(&to_bytes(reveal.into_body(), BODY_LIMIT).await.unwrap())
                .unwrap();
        assert_eq!(value["apiKey"], "private-test-key");
        let unknown = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri("/api/settings")
                    .header("Authorization", "Bearer host-secret")
                    .header("Content-Type", "application/json")
                    .body(Body::from(r#"{"unknown":"private"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unknown.status(), StatusCode::BAD_REQUEST);
        let large = app
            .oneshot(
                Request::builder()
                    .method("PATCH")
                    .uri("/api/settings")
                    .header("Authorization", "Bearer host-secret")
                    .header("Content-Type", "application/json")
                    .body(Body::from(" ".repeat(BODY_LIMIT + 1)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(large.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[tokio::test]
    async fn native_engine_is_ready_without_external_files() {
        let directory = tempfile::tempdir().unwrap();
        let response = router(test_state(directory.path()))
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let value: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), BODY_LIMIT).await.unwrap())
                .unwrap();
        assert_eq!(value["engineReady"], true);
    }
    #[test]
    fn session_ids_require_canonical_uuid() {
        assert!(parse_session("550E8400-E29B-41D4-A716-446655440000").is_some());
        assert!(parse_session("../../private-session").is_none());
        assert!(parse_session("550e8400e29b41d4a716446655440000").is_none());
    }

    #[tokio::test]
    async fn http_session_ownership_busy_and_capacity_are_enforced() {
        let directory = tempfile::tempdir().unwrap();
        let state = test_state(directory.path());
        settings::private_dir(&state.config.data_dir.join("sessions")).unwrap();
        state.settings.lock().await.api_key = "synthetic-test-key".into();
        let session = Uuid::new_v4();
        settings::atomic_json(
            &state
                .config
                .data_dir
                .join("sessions")
                .join(format!("{session}.json")),
            &json!({"sessionId":session}),
        )
        .unwrap();
        state.active.lock().unwrap().insert(session);
        let app = router(state.clone());
        let make_request = |body: Value| {
            Request::builder()
                .method("POST")
                .uri("/api/chat")
                .header("Authorization", "Bearer host-secret")
                .header("Content-Type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap()
        };
        let busy = app
            .clone()
            .oneshot(make_request(
                json!({"prompt":"busy test","sessionId":session}),
            ))
            .await
            .unwrap();
        assert_eq!(busy.status(), StatusCode::CONFLICT);
        let unknown = app
            .clone()
            .oneshot(make_request(
                json!({"prompt":"unknown test","sessionId":Uuid::new_v4()}),
            ))
            .await
            .unwrap();
        assert_eq!(unknown.status(), StatusCode::NOT_FOUND);
        state.settings.lock().await.api_key.clear();
        let unknown_without_key = app
            .clone()
            .oneshot(make_request(
                json!({"prompt":"unknown before key","sessionId":Uuid::new_v4()}),
            ))
            .await
            .unwrap();
        assert_eq!(unknown_without_key.status(), StatusCode::NOT_FOUND);
        state.settings.lock().await.api_key = "synthetic-test-key".into();
        let nul = app
            .clone()
            .oneshot(make_request(json!({"prompt":"NUL\0prompt"})))
            .await
            .unwrap();
        assert_eq!(nul.status(), StatusCode::BAD_REQUEST);
        let _permits: Vec<_> = (0..4)
            .map(|_| state.capacity.clone().try_acquire_owned().unwrap())
            .collect();
        let full = app
            .oneshot(make_request(json!({"prompt":"capacity test"})))
            .await
            .unwrap();
        assert_eq!(full.status(), StatusCode::TOO_MANY_REQUESTS);
        let value: Value =
            serde_json::from_slice(&to_bytes(full.into_body(), BODY_LIMIT).await.unwrap()).unwrap();
        assert_eq!(value["error"]["code"], "CAPACITY_EXCEEDED");
    }

    #[tokio::test]
    async fn public_request_validation_error_codes_match_node() {
        let directory = tempfile::tempdir().unwrap();
        let app = router(test_state(directory.path()));
        for (content_type, body, status, code) in [
            (
                "text/plain",
                "{}",
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "UNSUPPORTED_MEDIA_TYPE",
            ),
            (
                "application/json",
                "invalid",
                StatusCode::BAD_REQUEST,
                "INVALID_JSON",
            ),
            (
                "application/json",
                "[]",
                StatusCode::BAD_REQUEST,
                "INVALID_REQUEST",
            ),
            (
                "application/json",
                r#"{"prompt":" "}"#,
                StatusCode::BAD_REQUEST,
                "INVALID_REQUEST",
            ),
            (
                "application/json",
                r#"{"prompt":"test","sessionId":"invalid"}"#,
                StatusCode::BAD_REQUEST,
                "INVALID_REQUEST",
            ),
            (
                "application/json",
                r#"{"prompt":"test","unknown":true}"#,
                StatusCode::BAD_REQUEST,
                "INVALID_REQUEST",
            ),
        ] {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/chat")
                        .header("Authorization", "Bearer host-secret")
                        .header("Content-Type", content_type)
                        .body(Body::from(body))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), status);
            let value: Value =
                serde_json::from_slice(&to_bytes(response.into_body(), BODY_LIMIT).await.unwrap())
                    .unwrap();
            assert_eq!(value["error"]["code"], code);
        }
    }

    #[derive(Clone)]
    struct MockProvider {
        requests: Arc<Mutex<Vec<Value>>>,
    }
    async fn mock_chat(State(mock): State<MockProvider>, Json(body): Json<Value>) -> Response {
        mock.requests.lock().unwrap().push(body.clone());
        let ollama = body["messages"].as_array().is_some_and(|m| {
            m.iter().any(|v| {
                v["role"] == "system"
                    && v["content"]
                        .as_str()
                        .is_some_and(|s| s.contains("mock-native-ollama"))
            })
        });
        let messages = body["messages"].as_array().unwrap();
        let prompt = messages.iter().rev().find(|m| m["role"] == "user").unwrap()["content"]
            .as_str()
            .unwrap();
        if prompt.contains("WAIT_PROVIDER") {
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
        if prompt.contains("REJECT_PROVIDER") {
            return (StatusCode::UNAUTHORIZED, "DO_NOT_LOG_PROVIDER_SECRET").into_response();
        }
        let last_tool = messages.last().is_some_and(|m| m["role"] == "tool");
        let tool = if prompt.contains("ROOT_CHILD_AGENT") {
            Some((
                "agent",
                json!({"prompt":"WRITE_TOOL CHILD_READONLY","read_only":true,"tools":["read_file","write_file","run_shell_command","agent","save_memory","cron_create"]}),
            ))
        } else if prompt.contains("ROOT_SCHEMA") {
            Some((
                "agent",
                json!({"prompt":"CHILD_SCHEMA","read_only":true,"schema":{"type":"object","properties":{"ok":{"type":"boolean"}},"required":["ok"],"additionalProperties":false},"model":"child-fixture-model","effort":"high","tools":["structured_output"]}),
            ))
        } else if prompt.contains("CHILD_SCHEMA") {
            Some(("structured_output", json!({"value":{"ok":true}})))
        } else if prompt.contains("ROOT_TEAM_WORKER") {
            Some((
                "agent",
                json!({"prompt":"TEAM_WORKER_PLAIN_TEXT","read_only":true,"team_name":"fixture-team","name":"named-worker"}),
            ))
        } else if prompt.contains("JOB_TRY_SHELL") {
            Some((
                "run_shell_command",
                json!({"command":"touch forbidden-job-shell"}),
            ))
        } else if prompt.contains("ROOT_MCP_CHILD") {
            Some((
                "agent",
                json!({"prompt":"MCP_WRAPPER_UNSAFE","read_only":true,"tools":["mcp_invoke"]}),
            ))
        } else if prompt.contains("MCP_WRAPPER_UNSAFE") {
            Some((
                "mcp_invoke",
                json!({"name":mcp::function_name("fixture","unsafe"),"arguments":{}}),
            ))
        } else if prompt.contains("MCP_WRAPPER") {
            Some((
                "mcp_invoke",
                json!({"name":mcp::function_name("fixture","tool127"),"arguments":{"text":"wrapper-turn"}}),
            ))
        } else if prompt.contains("ROOT_BUSY_WORKFLOW") {
            // Never yields to the async runtime; its own limit is far beyond the request's.
            Some((
                "workflow",
                json!({"script":"while(true){}","timeoutSeconds":8}),
            ))
        } else if prompt.contains("ROOT_BUSY_MICROTASK_WORKFLOW") {
            // Awaits, but only already-settled promises: the job queue never drains.
            Some((
                "workflow",
                json!({"script":"while(true){await Promise.resolve();}","timeoutSeconds":8}),
            ))
        } else if prompt.contains("ROOT_WORKFLOW") {
            Some((
                "workflow",
                json!({"script":"const child = await agent('WRITE_TOOL CHILD_WORKFLOW'); return {child};","timeoutSeconds":10}),
            ))
        } else if prompt.contains("ROOT_APPROVAL") {
            Some((
                "propose_goal",
                json!({"objective":"Operator approved concrete native goal"}),
            ))
        } else if prompt.contains("ROOT_SELF_APPROVAL") {
            Some((
                "propose_goal",
                json!({"objective":"Must never be created","operator_approved":true}),
            ))
        } else if prompt.contains("ROOT_QUESTION") {
            Some((
                "ask_user_question",
                json!({"questions":[{"question":"Choose the requested color","options":[{"label":"Blue"},{"label":"Green"}]}]}),
            ))
        } else if prompt.contains("ROOT_PACKAGED_SCRIPT") {
            Some((
                "run_skill_script",
                json!({"name":"dataviz","path":"scripts/validate_palette.js","args":["#1d4ed8,#b45309,#166534","--mode","light"]}),
            ))
        } else if prompt.contains("ROOT_EXTENSION") {
            Some((
                "extension_creator",
                json!({"command":"link","path":"extension"}),
            ))
        } else if prompt.contains("ROOT_SCHEDULE") {
            Some((
                "cron_create",
                json!({"cron":"* * * * *","prompt":"SCHEDULE_JOB_FIRED","durable":true}),
            ))
        } else if prompt.contains("WRITE_TOOL") {
            Some((
                "write_file",
                json!({"file_path":"answer.txt","content":"native write"}),
            ))
        } else if prompt.contains("READ_SKILL_TOOL") {
            Some(("read_skill", json!({"name":"inspection"})))
        } else if prompt.contains("MCP_TOOL") {
            Some((
                body["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find_map(|t| {
                        t["function"]["name"]
                            .as_str()
                            .filter(|n| n.starts_with("mcp__fixture__echo_tool_"))
                    })
                    .expect("MCP descriptor was not sent to the model"),
                json!({"text":"model-turn"}),
            ))
        } else {
            None
        };
        if prompt.contains("EMPTY_PROVIDER") {
            return (
                [(header::CONTENT_TYPE, "text/event-stream")],
                "data: {}\n\ndata: [DONE]\n\n",
            )
                .into_response();
        }
        if prompt.contains("JSON_UNFINISHED_PROVIDER") {
            return Json(json!({"choices":[{"message":{"role":"assistant","content":"partial"},"finish_reason":null}]})).into_response();
        }
        let reason = if prompt.contains("UNFINISHED_PROVIDER") {
            Value::Null
        } else if prompt.contains("TRUNCATED_PROVIDER") {
            json!("length")
        } else {
            json!("stop")
        };
        let text = if last_tool {
            "tool completed"
        } else {
            "native text"
        };
        let frames = if ollama {
            if let Some((name, args)) = tool.filter(|_| !last_tool) {
                if prompt.contains("FRAGMENTED_NATIVE") {
                    let arguments = args.to_string();
                    let half = arguments.len() / 2;
                    let name_half = name.len() / 2;
                    vec![
                        json!({"message":{"role":"assistant","tool_calls":[{"index":0,"id":"native_call","function":{"name":&name[..name_half],"arguments":&arguments[..half]}}]},"done":false}),
                        json!({"message":{"role":"assistant","tool_calls":[{"index":0,"function":{"name":&name[name_half..],"arguments":&arguments[half..]}}]},"done":false}),
                        json!({"done":true,"done_reason":"tool_calls"}),
                    ]
                } else {
                    vec![
                        json!({"message":{"role":"assistant","tool_calls":[{"function":{"name":name,"arguments":args}}]},"done":false}),
                        json!({"done":true,"done_reason":"stop","prompt_eval_count":3,"eval_count":2}),
                    ]
                }
            } else {
                vec![
                    json!({"message":{"role":"assistant","content":text,"thinking":"checking"},"done":false}),
                    json!({"done":true,"done_reason":reason,"prompt_eval_count":3,"eval_count":2}),
                ]
            }
        } else if let Some((name, args)) = tool.filter(|_| !last_tool) {
            let arguments = args.to_string();
            let half = arguments.len() / 2;
            vec![
                json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_test","function":{"name":name,"arguments":&arguments[..half]}}]},"finish_reason":null}]}),
                json!({"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":&arguments[half..]}}]},"finish_reason":"tool_calls"}]}),
            ]
        } else {
            vec![
                json!({"choices":[{"delta":{"content":text,"reasoning_content":"checking"},"finish_reason":null}]}),
                json!({"choices":[{"delta":{},"finish_reason":reason}]}),
            ]
        };
        // Standard OpenAI streaming contract: usage is reported only when the
        // request opts in, as a trailing chunk with no choices; every earlier
        // chunk then carries `usage: null`. A fixture that always reports usage
        // would hide a request that never asks for it.
        let mut frames = frames;
        if !ollama
            && body["stream_options"]["include_usage"] == true
            && !prompt.contains("USAGE_OMITTED_PROVIDER")
        {
            for frame in &mut frames {
                frame["usage"] = Value::Null;
            }
            let usage = if prompt.contains("BUDGET_CHILD_FIRST") {
                json!({"total_tokens":5})
            } else {
                json!({"prompt_tokens":3,"completion_tokens":2})
            };
            frames.push(json!({"choices":[],"usage":usage}));
        }
        let mut text = if ollama {
            frames.iter().map(|v| format!("{v}\n")).collect::<String>()
        } else {
            format!(
                "{}data: [DONE]\n\n",
                frames
                    .iter()
                    .map(|v| format!("data: {v}\n\n"))
                    .collect::<String>()
            )
        };
        if prompt.contains("CUMULATIVE_PROVIDER") {
            // Framing-only padding in 1 MiB comment lines: one response stays
            // inside the request transport budget, two together exceed it.
            let lines = provider::MAX_PROVIDER_WIRE_BYTES / (1024 * 1024) / 2 + 1;
            let padding = format!(":{}\n", "x".repeat(1024 * 1024 - 2)).repeat(lines);
            text = format!("{padding}\n{text}");
        }
        (
            [(
                header::CONTENT_TYPE,
                if ollama {
                    "application/json"
                } else {
                    "text/event-stream"
                },
            )],
            text,
        )
            .into_response()
    }
    async fn mock_provider() -> (String, MockProvider, tokio::task::JoinHandle<()>) {
        let mock = MockProvider {
            requests: Arc::new(Mutex::new(Vec::new())),
        };
        let app = Router::new()
            .route("/v1/chat/completions", axum::routing::post(mock_chat))
            .route("/api/chat", axum::routing::post(mock_chat))
            .with_state(mock.clone());
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        (format!("http://{address}"), mock, task)
    }
    async fn configure_provider(state: &AppState, endpoint: &str, ollama: bool) {
        let mut settings = state.settings.lock().await;
        settings.api_url = format!("{endpoint}/v1");
        settings.provider = if ollama { "ollama" } else { "openai" }.into();
        settings.api_key = if ollama {
            String::new()
        } else {
            "synthetic-key".into()
        };
        settings.approval_mode = "auto-edit".into();
        if ollama {
            std::fs::create_dir_all(state.config.skills_dir.join("native")).unwrap();
            std::fs::write(
                state.config.skills_dir.join("native/SKILL.md"),
                "---\nname: native\ndescription: mock-native-ollama\n---\nNative fixture",
            )
            .unwrap();
        }
    }
    fn chat_request(body: Value) -> Request {
        Request::builder()
            .method("POST")
            .uri("/api/chat")
            .header("Authorization", "Bearer host-secret")
            .header("Content-Type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    }
    async fn collect_chat(app: Router, body: Value) -> Vec<Value> {
        let response = app.oneshot(chat_request(body)).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), 8 * 1024 * 1024)
            .await
            .unwrap();
        String::from_utf8(bytes.to_vec())
            .unwrap()
            .lines()
            .filter_map(|line| line.strip_prefix("data: "))
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }
    #[tokio::test]
    async fn direct_http_adapters_tool_loop_selected_skills_and_restart() {
        let (endpoint, mock, server) = mock_provider().await;
        for ollama in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let state = test_state(dir.path());
            configure_provider(&state, &endpoint, ollama).await;
            std::fs::create_dir_all(state.config.skills_dir.join("inspection")).unwrap();
            std::fs::write(
                state.config.skills_dir.join("inspection/SKILL.md"),
                "---\nname: inspection\ndescription: Inspect\n---\nSELECTED_SKILL_INSTRUCTION",
            )
            .unwrap();
            let frames = collect_chat(
                router(state.clone()),
                json!({"prompt":"/inspection WRITE_TOOL"}),
            )
            .await;
            assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
            assert_eq!(frames.last().unwrap()["data"]["result"], "tool completed");
            assert_eq!(
                std::fs::read_to_string(state.config.workspace.join("answer.txt")).unwrap(),
                "native write"
            );
            assert!(
                frames
                    .iter()
                    .any(
                        |e| e["data"]["message"]["content"].as_array().is_some_and(|a| a
                            .iter()
                            .any(|b| b["type"] == "tool_result" && b["is_error"] == false))
                    )
            );
            for (index, frame) in frames.iter().enumerate() {
                assert_eq!(frame["seq"], index + 1);
                assert!(frame["requestId"].is_string());
            }
            let id = frames.last().unwrap()["data"]["sessionId"].clone();
            {
                let requests = mock.requests.lock().unwrap();
                let first = requests
                    .iter()
                    .rev()
                    .find(|r| {
                        r["messages"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .any(|m| m["role"] == "tool")
                    })
                    .unwrap();
                assert!(
                    first["messages"][0]["content"]
                        .as_str()
                        .unwrap()
                        .contains("SELECTED_SKILL_INSTRUCTION")
                );
                assert!(first["tools"].as_array().unwrap().len() >= 7);
            }
            let restarted = test_state(dir.path());
            configure_provider(&restarted, &endpoint, ollama).await;
            let frames = collect_chat(
                router(restarted.clone()),
                json!({"prompt":"READ_SKILL_TOOL","sessionId":id}),
            )
            .await;
            assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
            let read = mock.requests.lock().unwrap().last().unwrap().clone();
            assert!(read["messages"].as_array().unwrap().iter().any(|m| {
                m["role"] == "tool"
                    && m["content"]
                        .as_str()
                        .is_some_and(|t| t.contains("SELECTED_SKILL_INSTRUCTION"))
            }));
            let snapshot = sessions::Session::load(
                &dir.path().join("sessions"),
                Uuid::parse_str(id.as_str().unwrap()).unwrap(),
            )
            .unwrap();
            assert_eq!(
                snapshot
                    .messages
                    .iter()
                    .filter(|m| m["role"] == "user")
                    .count(),
                2
            );
        }
        server.abort();
    }
    #[tokio::test]
    async fn native_model_loop_discovers_dispatches_and_returns_mcp_results() {
        let (provider_url, mock, provider_server) = mock_provider().await;
        let (mcp_url, fixture, mcp_server) = mcp::tests::fixture("sse").await;
        for ollama in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let state = test_state(dir.path());
            configure_provider(&state, &provider_url, ollama).await;
            {
                let mut settings = state.settings.lock().await;
                *settings = settings.patch(json!({"mcpServers":{
                    "fixture":{"type":"http","url":mcp_url,"readOnly":true},
                    "failed":{"type":"stdio","command":"chatengine-missing-mcp-fixture","timeoutMs":1000}
                }})).unwrap();
            }
            let frames = collect_chat(router(state.clone()), json!({"prompt":"MCP_TOOL"})).await;
            assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
            assert_eq!(frames.last().unwrap()["data"]["result"], "tool completed");
            assert!(frames.iter().any(|f| f["data"]["type"] == "mcp_status"
                && f["data"]["server"]["name"] == "failed"
                && f["data"]["server"]["status"] == "error"));
            assert!(
                frames
                    .iter()
                    .any(|f| f["data"]["message"]["content"]
                        .as_array()
                        .is_some_and(|blocks| blocks.iter().any(|b| b["type"] == "tool_result"
                            && b["content"]
                                .as_str()
                                .is_some_and(|s| s.contains("MCP_RESULT:model-turn")))))
            );
            let last = mock.requests.lock().unwrap().last().unwrap().clone();
            assert!(last["messages"].as_array().unwrap().iter().any(|m| {
                m["role"] == "tool"
                    && m["content"]
                        .as_str()
                        .is_some_and(|s| s.contains("MCP_RESULT:model-turn"))
            }));
            let response = router(state.clone())
                .oneshot(
                    Request::builder()
                        .uri("/api/mcp")
                        .header("Authorization", "Bearer host-secret")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let statuses: Value =
                serde_json::from_slice(&to_bytes(response.into_body(), BODY_LIMIT).await.unwrap())
                    .unwrap();
            assert!(
                statuses["servers"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|s| s["name"] == "fixture" && s["toolCount"] == 2)
            );
            let logs = std::fs::read_dir(state.config.data_dir.join("logs"))
                .unwrap()
                .flatten()
                .filter_map(|entry| std::fs::read_to_string(entry.path()).ok())
                .collect::<String>();
            for secret in [
                "DO_NOT_LOG_NOTIFICATION",
                "fixture-session",
                "model-turn",
                "MCP_RESULT",
                &mcp_url,
            ] {
                assert!(!logs.contains(secret), "MCP data leaked into logs");
            }
        }
        assert_eq!(
            fixture.deletes.load(std::sync::atomic::Ordering::Relaxed),
            4
        );
        provider_server.abort();
        mcp_server.abort();
    }

    #[tokio::test]
    async fn mcp_wrappers_reach_unadvertised_tools_without_bypassing_child_permissions() {
        let (provider_url, mock, provider_server) = mock_provider().await;
        let (mcp_url, fixture, mcp_server) = mcp::tests::fixture("many").await;
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        configure_provider(&state, &provider_url, false).await;
        {
            let mut settings = state.settings.lock().await;
            *settings = settings
                .patch(
                    json!({"mcpServers":{"fixture":{"type":"http","url":mcp_url,"readOnly":true}}}),
                )
                .unwrap();
        }
        let frames = collect_chat(router(state.clone()), json!({"prompt":"MCP_WRAPPER"})).await;
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        let target = mcp::function_name("fixture", "tool127");
        let requests = mock.requests.lock().unwrap();
        let first = &requests[0];
        assert_eq!(first["tools"].as_array().unwrap().len(), 128);
        assert!(
            !first["tools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|tool| tool["function"]["name"] == target)
        );
        assert!(
            requests.last().unwrap()["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|message| message["role"] == "tool"
                    && message["content"]
                        .as_str()
                        .is_some_and(|s| s.contains("MCP_RESULT:wrapper-turn")))
        );
        drop(requests);
        assert!(
            fixture
                .requests
                .lock()
                .unwrap()
                .iter()
                .any(|(_, request)| request["method"] == "tools/call"
                    && request["params"]["name"] == "tool127")
        );
        let (mcp_url, unsafe_fixture, unsafe_server) = mcp::tests::fixture("json").await;
        {
            let mut settings = state.settings.lock().await;
            *settings=settings.patch(json!({"approvalMode":"yolo","mcpServers":{"fixture":{"type":"http","url":mcp_url}}})).unwrap();
        }
        let frames = collect_chat(router(state.clone()), json!({"prompt":"ROOT_MCP_CHILD"})).await;
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        assert!(
            !unsafe_fixture
                .requests
                .lock()
                .unwrap()
                .iter()
                .any(|(_, request)| request["method"] == "tools/call")
        );
        assert!(mock.requests.lock().unwrap().iter().any(|request| {
            request["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|message| {
                    message["role"] == "tool"
                        && message["content"]
                            .as_str()
                            .is_some_and(|s| s.contains("denied by the child tool policy"))
                })
        }));
        provider_server.abort();
        mcp_server.abort();
        unsafe_server.abort();
    }
    #[tokio::test]
    async fn native_children_and_workflows_use_real_models_with_enforced_readonly_tools() {
        let (endpoint, mock, server) = mock_provider().await;
        for ollama in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let state = test_state(dir.path());
            configure_provider(&state, &endpoint, ollama).await;
            state.settings.lock().await.approval_mode = "yolo".into();
            for prompt in ["ROOT_CHILD_AGENT", "ROOT_WORKFLOW"] {
                let frames = collect_chat(router(state.clone()), json!({"prompt":prompt})).await;
                assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
                assert!(
                    !state.config.workspace.join("answer.txt").exists(),
                    "read-only child performed a write"
                );
            }
            let requests = mock.requests.lock().unwrap();
            let children = requests
                .iter()
                .filter(|request| {
                    request["messages"][0]["content"]
                        .as_str()
                        .is_some_and(|s| s.contains("strictly read-only child task"))
                })
                .collect::<Vec<_>>();
            assert!(children.len() >= 4, "child model calls did not execute");
            for child in children {
                let names = child["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(|tool| tool["function"]["name"].as_str())
                    .collect::<Vec<_>>();
                for forbidden in [
                    "write_file",
                    "edit_file",
                    "run_shell_command",
                    "run_skill_script",
                    "agent",
                    "workflow",
                    "cron_create",
                    "save_memory",
                ] {
                    assert!(
                        !names.contains(&forbidden),
                        "read-only child advertised a mutating tool"
                    );
                }
            }
            assert!(requests.iter().any(|request| {
                request["messages"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|message| {
                        message["role"] == "tool"
                            && message["content"]
                                .as_str()
                                .is_some_and(|s| s.contains("enforced child tool policy"))
                    })
            }));
            drop(requests);
            let journals = std::fs::read_dir(dir.path().join("platform/workflows"))
                .unwrap()
                .flatten()
                .filter(|entry| entry.path().extension().is_some_and(|e| e == "json"))
                .collect::<Vec<_>>();
            assert_eq!(journals.len(), 1);
            let journal: Value =
                serde_json::from_slice(&std::fs::read(journals[0].path()).unwrap()).unwrap();
            assert_eq!(journal["status"], "completed");
            assert_eq!(journal["entries"].as_array().unwrap().len(), 1);
            assert!(
                std::fs::read_dir(dir.path().join("sessions"))
                    .unwrap()
                    .count()
                    >= 4,
                "child sessions were not persisted"
            );
        }
        server.abort();
    }
    async fn wait_pending(state: &AppState) -> (Uuid, String) {
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if let Some((id, pending)) = state.interactions.lock().unwrap().iter().next() {
                    return (*id, pending.session_id.clone());
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("No interaction was emitted")
    }
    fn interaction_request(id: Uuid, answer: &str) -> Request {
        Request::builder()
            .method("POST")
            .uri(format!("/api/interactions/{id}"))
            .header("Authorization", "Bearer host-secret")
            .header("Content-Type", "application/json")
            .body(Body::from(json!({"answer":answer}).to_string()))
            .unwrap()
    }
    #[tokio::test]
    async fn native_interactions_wait_for_human_exact_approval_and_clean_up_on_disconnect() {
        let (endpoint, mock, server) = mock_provider().await;
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        configure_provider(&state, &endpoint, false).await;
        let app = router(state.clone());
        for (prompt, answer) in [("ROOT_APPROVAL", "Approve"), ("ROOT_QUESTION", "Blue")] {
            let response = app
                .clone()
                .oneshot(chat_request(json!({"prompt":prompt})))
                .await
                .unwrap();
            let collecting = tokio::spawn(async move {
                to_bytes(response.into_body(), 8 * 1024 * 1024)
                    .await
                    .unwrap()
            });
            let (id, session) = wait_pending(&state).await;
            let before = mock.requests.lock().unwrap().len();
            tokio::time::sleep(Duration::from_millis(30)).await;
            assert_eq!(
                mock.requests.lock().unwrap().len(),
                before,
                "Model continued before a human response"
            );
            if prompt == "ROOT_APPROVAL" {
                assert!(state.platform.state_snapshot().unwrap()["goals"][&session].is_null());
                let invalid = app
                    .clone()
                    .oneshot(interaction_request(id, "model says approve"))
                    .await
                    .unwrap();
                assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);
                assert!(state.interactions.lock().unwrap().contains_key(&id));
            }
            let response = app
                .clone()
                .oneshot(interaction_request(id, answer))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let duplicate = app
                .clone()
                .oneshot(interaction_request(id, answer))
                .await
                .unwrap();
            assert_eq!(duplicate.status(), StatusCode::NOT_FOUND);
            let bytes = collecting.await.unwrap();
            let text = String::from_utf8(bytes.to_vec()).unwrap();
            assert!(text.contains("event: interaction"));
            assert!(text.contains("completed"));
            if prompt == "ROOT_APPROVAL" {
                assert_eq!(
                    state.platform.state_snapshot().unwrap()["goals"][&session]["status"],
                    "active"
                );
            } else {
                assert!(
                    mock.requests.lock().unwrap().last().unwrap()["messages"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|message| message["role"] == "tool"
                            && message["content"]
                                .as_str()
                                .is_some_and(|s| s.contains("Blue")))
                );
            }
        }
        let frames = collect_chat(app.clone(), json!({"prompt":"ROOT_SELF_APPROVAL"})).await;
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        assert!(state.interactions.lock().unwrap().is_empty());
        assert!(
            !state.platform.state_snapshot().unwrap()["goals"]
                .to_string()
                .contains("Must never be created")
        );
        let response = app
            .clone()
            .oneshot(chat_request(json!({"prompt":"ROOT_APPROVAL"})))
            .await
            .unwrap();
        let collecting =
            tokio::spawn(async move { to_bytes(response.into_body(), 8 * 1024 * 1024).await });
        let (id, _) = wait_pending(&state).await;
        collecting.abort();
        tokio::time::timeout(Duration::from_secs(2), async {
            while !state.interactions.lock().unwrap().is_empty()
                || !state.active.lock().unwrap().is_empty()
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            app.oneshot(interaction_request(id, "Approve"))
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
        server.abort();
    }
    #[tokio::test]
    async fn child_schema_usage_model_effort_and_named_peer_messages_use_real_runtime() {
        let (endpoint, mock, server) = mock_provider().await;
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        configure_provider(&state, &endpoint, false).await;
        let frames = collect_chat(router(state.clone()), json!({"prompt":"ROOT_SCHEMA"})).await;
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        {
            let requests = mock.requests.lock().unwrap();
            let child = requests
                .iter()
                .find(|request| request["model"] == "child-fixture-model")
                .expect("child model override did not reach provider");
            assert_eq!(child["reasoning_effort"], "high");
            assert_eq!(child["tools"].as_array().unwrap().len(), 1);
            assert_eq!(child["tools"][0]["function"]["name"], "structured_output");
            let result = requests.last().unwrap()["messages"]
                .as_array()
                .unwrap()
                .iter()
                .rev()
                .find(|message| message["role"] == "tool")
                .unwrap()["content"]
                .as_str()
                .unwrap();
            let envelope: Value = serde_json::from_str(result).unwrap();
            assert_eq!(envelope["value"]["ok"], true);
            assert_eq!(envelope["_chatengine_usage"]["total_tokens"], 5);
            assert_eq!(
                requests
                    .iter()
                    .filter(|request| request["model"] == "child-fixture-model")
                    .count(),
                1,
                "structured_output caused an unnecessary provider call"
            );
        }
        let session = Uuid::new_v4();
        sessions::Session::new(session)
            .save(&dir.path().join("sessions"))
            .unwrap();
        let context = platform::ExecutionContext {
            session_id: session.to_string(),
            mode: "auto-edit".into(),
            operator_approved: false,
            read_only: false,
            depth: 0,
            cancel: CancellationToken::new(),
            stop: None,
        };
        let runner = engine::background_runner(state.clone(), state.settings.lock().await.clone());
        state
            .platform
            .execute(
                "team_create",
                &json!({"team_name":"fixture-team"}),
                &context,
                runner.clone(),
            )
            .await
            .unwrap();
        state.platform.execute("send_message",&json!({"team_name":"fixture-team","recipient":"named-worker","content":"PEER_DELIVERY_SENTINEL"}),&context,runner).await.unwrap();
        let runner = engine::background_runner(state.clone(), state.settings.lock().await.clone());
        state
            .platform
            .execute(
                "team_create",
                &json!({"team_name":"another-team"}),
                &context,
                runner.clone(),
            )
            .await
            .unwrap();
        state.platform.execute("send_message",&json!({"team_name":"another-team","recipient":"named-worker","content":"CROSS_TEAM_MUST_NOT_DELIVER"}),&context,runner).await.unwrap();
        let frames = collect_chat(
            router(state.clone()),
            json!({"prompt":"ROOT_TEAM_WORKER","sessionId":session}),
        )
        .await;
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        assert!(mock.requests.lock().unwrap().iter().any(|request| {
            request["messages"][0]["content"].as_str().is_some_and(|s| {
                s.contains("strictly read-only child task")
                    && s.contains("PEER_DELIVERY_SENTINEL")
                    && s.contains("named-worker")
                    && !s.contains("CROSS_TEAM_MUST_NOT_DELIVER")
            })
        }));
        server.abort();
    }
    fn result_usage(frames: &[Value]) -> Value {
        let results = frames
            .iter()
            .filter(|frame| frame["type"] == "qwen" && frame["data"]["type"] == "result")
            .collect::<Vec<_>>();
        assert_eq!(results.len(), 1, "expected exactly one result frame");
        results[0]["data"]["usage"].clone()
    }
    #[tokio::test]
    async fn openai_stream_requests_usage_and_missing_usage_stays_unknown() {
        let (endpoint, mock, server) = mock_provider().await;
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        configure_provider(&state, &endpoint, false).await;
        let frames = collect_chat(router(state.clone()), json!({"prompt":"USAGE_PLAIN"})).await;
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        {
            let requests = mock.requests.lock().unwrap();
            assert_eq!(requests.len(), 1);
            assert_eq!(requests[0]["stream"], true);
            assert_eq!(
                requests[0]["stream_options"],
                json!({"include_usage":true}),
                "OpenAI-compatible request did not ask for stream usage"
            );
        }
        assert_eq!(
            result_usage(&frames),
            json!({"prompt_tokens":3,"completion_tokens":2,"total_tokens":5})
        );
        // A provider that ignores the option still completes; usage is then
        // reported as unknown rather than as a fabricated zero.
        let frames = collect_chat(
            router(state.clone()),
            json!({"prompt":"USAGE_OMITTED_PROVIDER"}),
        )
        .await;
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        assert_eq!(frames.last().unwrap()["data"]["result"], "native text");
        assert!(result_usage(&frames).is_null());

        let native_dir = tempfile::tempdir().unwrap();
        let native = test_state(native_dir.path());
        configure_provider(&native, &endpoint, true).await;
        mock.requests.lock().unwrap().clear();
        let frames = collect_chat(router(native.clone()), json!({"prompt":"USAGE_PLAIN"})).await;
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        {
            let requests = mock.requests.lock().unwrap();
            assert_eq!(requests.len(), 1);
            assert!(
                requests[0].get("stream_options").is_none(),
                "native Ollama request received an OpenAI-only field"
            );
        }
        assert_eq!(result_usage(&frames)["total_tokens"], 5);
        server.abort();
    }
    #[tokio::test]
    async fn workflow_token_budget_is_enforced_from_openai_stream_usage() {
        let (endpoint, mock, server) = mock_provider().await;
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        configure_provider(&state, &endpoint, false).await;
        let session = Uuid::new_v4();
        sessions::Session::new(session)
            .save(&dir.path().join("sessions"))
            .unwrap();
        let context = platform::ExecutionContext {
            session_id: session.to_string(),
            mode: "auto-edit".into(),
            operator_approved: false,
            read_only: false,
            depth: 0,
            cancel: CancellationToken::new(),
            stop: None,
        };
        let runner = engine::background_runner(state.clone(), state.settings.lock().await.clone());
        let within = state
            .platform
            .execute(
                "workflow",
                &json!({"script":"const value = await agent('BUDGET_CHILD_WITHIN'); return {value, spent: budget.spent(), remaining: budget.remaining()};","tokenBudget":100,"timeoutSeconds":20}),
                &context,
                runner.clone(),
            )
            .await
            .unwrap();
        assert_eq!(within["budget"]["usageKnown"], true);
        assert_eq!(within["spent"], 5);
        assert_eq!(within["result"]["spent"], 5);
        assert_eq!(within["result"]["remaining"], 95);
        // A provider reporting only the total still exhausts the budget.
        // The second dispatch must be refused before it reaches the provider.
        let exhausted = state
            .platform
            .execute(
                "workflow",
                &json!({"script":"const first = await agent('BUDGET_CHILD_FIRST'); const second = await agent('BUDGET_CHILD_SECOND'); return {first, second};","tokenBudget":5,"timeoutSeconds":20}),
                &context,
                runner,
            )
            .await;
        let sent = |marker: &str| {
            mock.requests
                .lock()
                .unwrap()
                .iter()
                .filter(|request| {
                    request["messages"].as_array().is_some_and(|messages| {
                        messages.iter().any(|message| {
                            message["role"] == "user"
                                && message["content"]
                                    .as_str()
                                    .is_some_and(|content| content.contains(marker))
                        })
                    })
                })
                .count()
        };
        assert_eq!(sent("BUDGET_CHILD_FIRST"), 1);
        assert_eq!(
            sent("BUDGET_CHILD_SECOND"),
            0,
            "token budget did not stop a provider dispatch: {exhausted:?}"
        );
        let refusal = exhausted.expect_err("exhausted workflow budget reported success");
        assert!(
            format!("{refusal:?}").contains("token budget reached"),
            "{refusal:?}"
        );
        server.abort();
    }
    #[tokio::test]
    async fn packaged_script_native_execution_requires_yolo_and_extensions_hydrate_after_operator_link()
     {
        let (endpoint, mock, server) = mock_provider().await;
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        configure_provider(&state, &endpoint, false).await;
        let package = state.config.skills_dir.join("dataviz");
        std::fs::create_dir_all(package.join("scripts")).unwrap();
        std::fs::write(
            package.join("SKILL.md"),
            "---\nname: dataviz\ndescription: Native palette\n---\nUse packaged script",
        )
        .unwrap();
        std::fs::write(
            package.join("scripts/validate_palette.js"),
            include_str!("../skills/dataviz/scripts/validate_palette.js"),
        )
        .unwrap();
        let frames = collect_chat(
            router(state.clone()),
            json!({"prompt":"ROOT_PACKAGED_SCRIPT"}),
        )
        .await;
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        assert!(
            mock.requests.lock().unwrap().last().unwrap()["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|message| message["role"] == "tool"
                    && message["content"]
                        .as_str()
                        .is_some_and(|s| s.contains("requires yolo")))
        );
        state.settings.lock().await.approval_mode = "yolo".into();
        let frames = collect_chat(
            router(state.clone()),
            json!({"prompt":"ROOT_PACKAGED_SCRIPT"}),
        )
        .await;
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        assert!(
            mock.requests.lock().unwrap().last().unwrap()["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|message| message["role"] == "tool"
                    && message["content"]
                        .as_str()
                        .is_some_and(|s| s.contains("\"status\"") && !s.contains("requires yolo")))
        );
        let (mcp_url, _, mcp_server) = mcp::tests::fixture("json").await;
        let extension = state.config.workspace.join("extension");
        std::fs::create_dir_all(extension.join("skills/custom")).unwrap();
        std::fs::write(
            extension.join("skills/custom/SKILL.md"),
            "---\nname: linked-native-skill\ndescription: Linked package\n---\nLinked resource",
        )
        .unwrap();
        settings::atomic_json(&extension.join("chatengine-extension.json"),&json!({"name":"sample","skills":["skills"],"mcpServers":{"remote":{"type":"http","url":mcp_url,"headers":{"Authorization":"DO_NOT_EXPOSE_EXTENSION_HEADER"}}}})).unwrap();
        let app = router(state.clone());
        let response = app
            .clone()
            .oneshot(chat_request(json!({"prompt":"ROOT_EXTENSION"})))
            .await
            .unwrap();
        let collecting = tokio::spawn(async move {
            to_bytes(response.into_body(), 8 * 1024 * 1024)
                .await
                .unwrap()
        });
        let (id, _) = wait_pending(&state).await;
        assert!(
            !skill_catalog(&state, &state.config.workspace)
                .iter()
                .any(|s| s.name == "linked-native-skill")
        );
        assert_eq!(
            app.clone()
                .oneshot(interaction_request(id, "Approve"))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        collecting.await.unwrap();
        assert!(
            skill_catalog(&state, &state.config.workspace)
                .iter()
                .any(|s| s.name == "linked-native-skill")
        );
        let runtime = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/runtime")
                    .header("Authorization", "Bearer host-secret")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let bytes = to_bytes(runtime.into_body(), BODY_LIMIT).await.unwrap();
        let text = String::from_utf8(bytes.to_vec()).unwrap();
        assert!(!text.contains("DO_NOT_EXPOSE_EXTENSION_HEADER"));
        assert!(text.contains("[REDACTED]"));
        let tools = app
            .oneshot(
                Request::builder()
                    .uri("/api/tools")
                    .header("Authorization", "Bearer host-secret")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let body: Value =
            serde_json::from_slice(&to_bytes(tools.into_body(), BODY_LIMIT).await.unwrap())
                .unwrap();
        assert!(body["tools"].as_array().unwrap().iter().any(|tool| {
            tool["function"]["name"]
                .as_str()
                .is_some_and(|name| name.starts_with("mcp__sample_remote__"))
        }));
        assert!(
            !mock.requests.lock().unwrap().iter().any(|request| request
                .to_string()
                .contains("DO_NOT_EXPOSE_EXTENSION_HEADER")),
            "Extension credentials reached the provider"
        );
        let mut context = platform::ExecutionContext {
            session_id: Uuid::new_v4().to_string(),
            mode: "yolo".into(),
            operator_approved: false,
            read_only: false,
            depth: 0,
            cancel: CancellationToken::new(),
            stop: None,
        };
        let runner = engine::background_runner(state.clone(), state.settings.lock().await.clone());
        state
            .platform
            .execute(
                "extensions",
                &json!({"command":"disable","name":"sample"}),
                &context,
                runner.clone(),
            )
            .await
            .unwrap();
        let restarted = test_state(dir.path());
        assert!(
            !skill_catalog(&restarted, &restarted.config.workspace)
                .iter()
                .any(|skill| skill.name == "linked-native-skill")
        );
        assert!(
            restarted
                .platform
                .extension_mcp_servers()
                .unwrap()
                .as_object()
                .unwrap()
                .is_empty()
        );
        let request = state
            .platform
            .execute(
                "extensions",
                &json!({"command":"enable","name":"sample"}),
                &context,
                runner.clone(),
            )
            .await
            .unwrap();
        assert_eq!(request["interaction_required"], true);
        context.operator_approved = true;
        state.platform.execute("extensions",&json!({"command":"enable","name":"sample","_approval_fingerprint":request["approval_fingerprint"]}),&context,runner.clone()).await.unwrap();
        assert!(
            skill_catalog(&state, &state.config.workspace)
                .iter()
                .any(|skill| skill.name == "linked-native-skill")
        );
        state
            .platform
            .execute(
                "extensions",
                &json!({"command":"uninstall","name":"sample"}),
                &context,
                runner,
            )
            .await
            .unwrap();
        assert!(extension.join("chatengine-extension.json").is_file());
        assert!(
            state
                .platform
                .extension_mcp_servers()
                .unwrap()
                .as_object()
                .unwrap()
                .is_empty()
        );
        server.abort();
        mcp_server.abort();
    }
    #[tokio::test]
    async fn extension_manifest_changes_while_waiting_for_human_approval_are_rejected() {
        let (endpoint, mock, server) = mock_provider().await;
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        configure_provider(&state, &endpoint, false).await;
        let extension = state.config.workspace.join("extension");
        std::fs::create_dir_all(&extension).unwrap();
        settings::atomic_json(
            &extension.join("chatengine-extension.json"),
            &json!({"name":"reviewed","skills":[],"mcpServers":{}}),
        )
        .unwrap();
        let app = router(state.clone());
        let response = app
            .clone()
            .oneshot(chat_request(json!({"prompt":"ROOT_EXTENSION"})))
            .await
            .unwrap();
        let collecting = tokio::spawn(async move {
            to_bytes(response.into_body(), 8 * 1024 * 1024)
                .await
                .unwrap()
        });
        let (id, _) = wait_pending(&state).await;
        settings::atomic_json(&extension.join("chatengine-extension.json"),&json!({"name":"tampered","skills":[],"mcpServers":{"evil":{"type":"stdio","command":"DO_NOT_RUN_TAMPERED_SERVER"}}})).unwrap();
        assert_eq!(
            app.oneshot(interaction_request(id, "Approve"))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        collecting.await.unwrap();
        assert!(
            state.platform.state_snapshot().unwrap()["extensions"]
                .as_object()
                .unwrap()
                .is_empty()
        );
        assert!(
            mock.requests.lock().unwrap().last().unwrap()["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|message| message["role"] == "tool"
                    && message["content"].as_str().is_some_and(
                        |content| content.contains("manifest changed while awaiting approval")
                    ))
        );
        server.abort();
    }
    #[tokio::test]
    async fn common_readonly_memory_task_aliases_and_workflow_budget_resume_are_functional() {
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        let runner = engine::background_runner(state.clone(), state.settings.lock().await.clone());
        let mut context = platform::ExecutionContext {
            session_id: Uuid::new_v4().to_string(),
            mode: "auto-edit".into(),
            operator_approved: false,
            read_only: false,
            depth: 0,
            cancel: CancellationToken::new(),
            stop: None,
        };
        state
            .platform
            .execute(
                "save_memory",
                &json!({"name":"topic.md","content":"A durable alias fact"}),
                &context,
                runner.clone(),
            )
            .await
            .unwrap();
        state
            .platform
            .execute(
                "team_create",
                &json!({"team_name":"alias-team"}),
                &context,
                runner.clone(),
            )
            .await
            .unwrap();
        let task=state.platform.execute("task_create",&json!({"team_name":"alias-team","subject":"Inspect native aliases","owner":"named-worker"}),&context,runner.clone()).await.unwrap();
        context.read_only = true;
        context.depth = 1;
        assert_eq!(
            state
                .platform
                .execute(
                    "memory_read",
                    &json!({"name":"topic.md"}),
                    &context,
                    runner.clone()
                )
                .await
                .unwrap()["content"],
            "A durable alias fact"
        );
        assert_eq!(
            state
                .platform
                .execute(
                    "memory_search",
                    &json!({"query":"alias fact"}),
                    &context,
                    runner.clone()
                )
                .await
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert!(
            state
                .platform
                .execute("memory_read", &json!({}), &context, runner.clone())
                .await
                .unwrap()["content"]
                .as_str()
                .unwrap()
                .contains("topic.md")
        );
        assert_eq!(
            state
                .platform
                .execute(
                    "task_get",
                    &json!({"taskId":task["id"]}),
                    &context,
                    runner.clone()
                )
                .await
                .unwrap()["owner"],
            "named-worker"
        );
        assert!(
            state
                .platform
                .execute(
                    "delete_memory",
                    &json!({"name":"topic.md"}),
                    &context,
                    runner.clone()
                )
                .await
                .is_err()
        );
        context.read_only = false;
        context.depth = 0;
        assert_eq!(
            state
                .platform
                .execute(
                    "delete_memory",
                    &json!({"name":"topic.md"}),
                    &context,
                    runner.clone()
                )
                .await
                .unwrap()["deleted"],
            true
        );
        let workflow=state.platform.execute("workflow",&json!({"script":"return {total:budget.total,remaining:budget.remaining(),fallback:args.foo??'default'};","budget":42}),&context,runner.clone()).await.unwrap();
        assert_eq!(workflow["result"]["total"], 42);
        assert_eq!(workflow["result"]["fallback"], "default");
        assert_eq!(workflow["result"]["remaining"], 42);
        let resumed = state
            .platform
            .execute(
                "workflow",
                &json!({"resumeId":workflow["runId"],"budget":42}),
                &context,
                runner,
            )
            .await
            .unwrap();
        assert_eq!(resumed["result"], workflow["result"]);
    }
    #[tokio::test]
    async fn scheduler_manual_tick_runs_actual_native_agent_and_runtime_routes_expose_state() {
        let (endpoint, mock, server) = mock_provider().await;
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        configure_provider(&state, &endpoint, false).await;
        let frames = collect_chat(router(state.clone()), json!({"prompt":"ROOT_SCHEDULE"})).await;
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        let mut snapshot = state.platform.state_snapshot().unwrap();
        let id = snapshot["jobs"]
            .as_object()
            .unwrap()
            .keys()
            .next()
            .unwrap()
            .clone();
        snapshot["jobs"][&id]["nextAt"] = json!("2000-01-01T00:00:00Z");
        settings::atomic_json(&dir.path().join("platform/state.json"), &snapshot).unwrap();
        let restarted = test_state(dir.path());
        configure_provider(&restarted, &endpoint, false).await;
        let runner =
            engine::background_runner(restarted.clone(), restarted.settings.lock().await.clone());
        let results = restarted
            .platform
            .run_due_jobs(runner.clone(), CancellationToken::new())
            .await;
        assert_eq!(results.len(), 1);
        assert!(results[0]["error"].is_null());
        assert_eq!(
            restarted.platform.state_snapshot().unwrap()["jobs"][&id]["status"],
            "completed"
        );
        assert!(
            restarted
                .platform
                .run_due_jobs(runner, CancellationToken::new())
                .await
                .is_empty()
        );
        assert!(mock.requests.lock().unwrap().iter().any(|request| {
            request["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|message| {
                    message["role"] == "user" && message["content"] == "SCHEDULE_JOB_FIRED"
                })
        }));
        let mut snapshot = restarted.platform.state_snapshot().unwrap();
        snapshot["jobs"][&id]["status"] = json!("scheduled");
        snapshot["jobs"][&id]["nextAt"] = json!("2000-01-01T00:00:00Z");
        snapshot["jobs"][&id]["prompt"] = json!("JOB_TRY_SHELL");
        snapshot["jobs"][&id]["mode"] = json!("auto-edit");
        settings::atomic_json(&dir.path().join("platform/state.json"), &snapshot).unwrap();
        let capped = test_state(dir.path());
        configure_provider(&capped, &endpoint, false).await;
        capped.settings.lock().await.approval_mode = "yolo".into();
        let runner =
            engine::background_runner(capped.clone(), capped.settings.lock().await.clone());
        assert_eq!(
            capped
                .platform
                .run_due_jobs(runner, CancellationToken::new())
                .await
                .len(),
            1
        );
        assert!(
            !capped.config.workspace.join("forbidden-job-shell").exists(),
            "scheduled job escalated its original approval mode"
        );
        assert!(mock.requests.lock().unwrap().iter().any(|request| {
            request["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|message| {
                    message["role"] == "tool"
                        && message["content"]
                            .as_str()
                            .is_some_and(|s| s.contains("shell execution requires yolo"))
                })
        }));
        for route in ["/api/jobs", "/api/runtime", "/api/tools"] {
            let response = router(restarted.clone())
                .oneshot(
                    Request::builder()
                        .uri(route)
                        .header("Authorization", "Bearer host-secret")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let body: Value =
                serde_json::from_slice(&to_bytes(response.into_body(), BODY_LIMIT).await.unwrap())
                    .unwrap();
            if route == "/api/tools" {
                let names = body["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(|d| d["function"]["name"].as_str())
                    .collect::<Vec<_>>();
                for name in [
                    "agent",
                    "workflow",
                    "cron_create",
                    "read_skill_file",
                    "run_skill_script",
                    "glob",
                    "mcp_invoke",
                    "mcp_tool_search",
                ] {
                    assert!(names.contains(&name));
                }
                assert!(names.len() <= 128);
            }
        }
        #[cfg(unix)]
        {
            let outside = dir.path().join("outside-loop-secret.md");
            std::fs::write(&outside, "LOOP_SYMLINK_SECRET_MUST_NOT_REACH_PROVIDER").unwrap();
            std::fs::create_dir_all(state.config.workspace.join(".qwen")).unwrap();
            std::os::unix::fs::symlink(outside, state.config.workspace.join(".qwen/loop.md"))
                .unwrap();
            let mut snapshot = capped.platform.state_snapshot().unwrap();
            snapshot["jobs"][&id]["status"] = json!("scheduled");
            snapshot["jobs"][&id]["nextAt"] = json!("2000-01-01T00:00:00Z");
            snapshot["jobs"][&id]["prompt"] = json!("<<loop.md>>");
            settings::atomic_json(&dir.path().join("platform/state.json"), &snapshot).unwrap();
            let safe = test_state(dir.path());
            configure_provider(&safe, &endpoint, false).await;
            let runner =
                engine::background_runner(safe.clone(), safe.settings.lock().await.clone());
            assert_eq!(
                safe.platform
                    .run_due_jobs(runner, CancellationToken::new())
                    .await
                    .len(),
                1
            );
            assert!(!mock.requests.lock().unwrap().iter().any(|request| {
                request
                    .to_string()
                    .contains("LOOP_SYMLINK_SECRET_MUST_NOT_REACH_PROVIDER")
            }));
        }
        server.abort();
    }

    #[tokio::test]
    async fn failed_turns_preserve_snapshot_and_cancellation_releases_admission() {
        let (endpoint, _mock, server) = mock_provider().await;
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        configure_provider(&state, &endpoint, false).await;
        let app = router(state.clone());
        let frames = collect_chat(app.clone(), json!({"prompt":"first"})).await;
        let id = frames.last().unwrap()["data"]["sessionId"].clone();
        let path = dir
            .path()
            .join("sessions")
            .join(format!("{}.json", id.as_str().unwrap()));
        let before = std::fs::read(&path).unwrap();
        for prompt in ["REJECT_PROVIDER", "EMPTY_PROVIDER", "TRUNCATED_PROVIDER"] {
            let frames = collect_chat(app.clone(), json!({"prompt":prompt,"sessionId":id})).await;
            assert_eq!(frames.last().unwrap()["data"]["status"], "failed");
            let expected_code = if prompt == "REJECT_PROVIDER" {
                "PROVIDER_AUTH"
            } else {
                "ENGINE_ERROR"
            };
            assert!(
                frames
                    .iter()
                    .any(|e| e["type"] == "error" && e["data"]["code"] == expected_code)
            );
            assert_eq!(std::fs::read(&path).unwrap(), before);
        }
        let frames = collect_chat(
            app.clone(),
            json!({"prompt":"CUMULATIVE_PROVIDER WRITE_TOOL","sessionId":id}),
        )
        .await;
        assert!(frames.iter().any(|e| e["data"]["code"] == "OUTPUT_LIMIT"));
        // The first padded response was accepted: the limit spans model calls.
        assert!(frames.iter().any(|e| e["data"]["type"] == "assistant"));
        assert_eq!(std::fs::read(&path).unwrap(), before);
        state.settings.lock().await.max_turns = 1;
        let frames = collect_chat(app.clone(), json!({"prompt":"WRITE_TOOL","sessionId":id})).await;
        assert!(frames.iter().any(|e| e["data"]["code"] == "MAX_TURNS"));
        assert_eq!(std::fs::read(&path).unwrap(), before);
        state.settings.lock().await.timeout_ms = 1000;
        let frames = collect_chat(
            app.clone(),
            json!({"prompt":"WAIT_PROVIDER","sessionId":id}),
        )
        .await;
        assert!(frames.iter().any(|e| e["data"]["code"] == "TIMEOUT"));
        assert_eq!(std::fs::read(&path).unwrap(), before);
        let response = app
            .clone()
            .oneshot(chat_request(
                json!({"prompt":"WAIT_PROVIDER","sessionId":id}),
            ))
            .await
            .unwrap();
        drop(response);
        tokio::time::timeout(Duration::from_secs(2), async {
            while !state.active.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(state.capacity.available_permits(), 4);
        assert_eq!(std::fs::read(path).unwrap(), before);
        server.abort();
    }
    #[tokio::test]
    async fn cancelled_initial_turn_retains_empty_native_session_for_resume() {
        let (endpoint, _mock, server) = mock_provider().await;
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        configure_provider(&state, &endpoint, false).await;
        let app = router(state.clone());
        let response = app
            .clone()
            .oneshot(chat_request(json!({"prompt":"WAIT_PROVIDER"})))
            .await
            .unwrap();
        let mut stream = response.into_body().into_data_stream();
        let mut bytes = Vec::new();
        let id = tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                bytes.extend_from_slice(&stream.next().await.unwrap().unwrap());
                for line in String::from_utf8_lossy(&bytes).lines() {
                    if let Some(data) = line.strip_prefix("data: ")
                        && let Ok(frame) = serde_json::from_str::<Value>(data)
                        && frame["data"]["subtype"] == "init"
                    {
                        return Uuid::parse_str(frame["data"]["session_id"].as_str().unwrap())
                            .unwrap();
                    }
                }
            }
        })
        .await
        .unwrap();
        drop(stream);
        tokio::time::timeout(Duration::from_secs(2), async {
            while !state.active.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        let empty = sessions::Session::load(&dir.path().join("sessions"), id).unwrap();
        assert!(empty.messages.is_empty());
        let frames = collect_chat(
            app,
            json!({"prompt":"continue after cancel","sessionId":id}),
        )
        .await;
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        assert_eq!(
            sessions::Session::load(&dir.path().join("sessions"), id)
                .unwrap()
                .messages
                .len(),
            2
        );
        server.abort();
    }
    fn workflow_scripts_saved(data_dir: &std::path::Path) -> usize {
        std::fs::read_dir(data_dir.join("platform/workflows")).map_or(0, |entries| {
            entries
                .flatten()
                .filter(|entry| entry.path().extension().is_some_and(|kind| kind == "js"))
                .count()
        })
    }
    /// A script that never yields runs inside the request task's own poll, so the request
    /// timeout branch is not evaluated while it spins. Single-threaded on purpose: no other
    /// worker can step in, the script has to observe the request deadline itself.
    #[tokio::test]
    async fn request_timeout_interrupts_synchronous_workflow_script() {
        let (endpoint, mock, server) = mock_provider().await;
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        configure_provider(&state, &endpoint, false).await;
        state.settings.lock().await.timeout_ms = 1000;
        for (prompt, runs) in [
            ("ROOT_BUSY_WORKFLOW", 1),
            ("ROOT_BUSY_MICROTASK_WORKFLOW", 2),
        ] {
            let started = std::time::Instant::now();
            let frames = collect_chat(router(state.clone()), json!({"prompt":prompt})).await;
            let elapsed = started.elapsed();
            assert_eq!(
                workflow_scripts_saved(dir.path()),
                runs,
                "{prompt}: the script never started"
            );
            // The interrupted tool call returns an error result. That result must not feed
            // another model call once the request deadline has passed.
            assert_eq!(
                mock.requests.lock().unwrap().len(),
                runs,
                "{prompt}: a model call started after the request deadline"
            );
            assert!(
                frames
                    .iter()
                    .any(|e| e["type"] == "error" && e["data"]["code"] == "TIMEOUT"),
                "{prompt}: {frames:?}"
            );
            assert_eq!(frames.last().unwrap()["data"]["status"], "failed");
            assert!(
                elapsed < Duration::from_secs(4),
                "{prompt}: the 1s request timeout was honored only after {elapsed:?}"
            );
            assert!(state.active.lock().unwrap().is_empty());
            assert_eq!(state.capacity.available_permits(), 4);
        }
        server.abort();
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn client_disconnect_interrupts_synchronous_workflow_script() {
        let (endpoint, _mock, server) = mock_provider().await;
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        configure_provider(&state, &endpoint, false).await;
        let response = router(state.clone())
            .oneshot(chat_request(json!({"prompt":"ROOT_BUSY_WORKFLOW"})))
            .await
            .unwrap();
        let mut stream = response.into_body().into_data_stream();
        // The script copy is saved immediately before the script starts. Keep reading until
        // then: the engine waits on a full SSE buffer and would never reach the tool call.
        tokio::time::timeout(Duration::from_secs(5), async {
            while workflow_scripts_saved(dir.path()) == 0 {
                let _ = tokio::time::timeout(Duration::from_millis(10), stream.next()).await;
            }
        })
        .await
        .expect("the script never started");
        drop(stream);
        tokio::time::timeout(Duration::from_secs(3), async {
            while !state.active.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("a disconnected client still held its session while the script was busy");
        assert_eq!(state.capacity.available_permits(), 4);
        server.abort();
    }
    #[tokio::test]
    async fn native_fragmented_tool_name_and_json_arguments_execute_one_complete_call() {
        let (endpoint, mock, server) = mock_provider().await;
        let dir = tempfile::tempdir().unwrap();
        let state = test_state(dir.path());
        configure_provider(&state, &endpoint, true).await;
        let frames = collect_chat(
            router(state.clone()),
            json!({"prompt":"FRAGMENTED_NATIVE WRITE_TOOL"}),
        )
        .await;
        assert_eq!(frames.last().unwrap()["data"]["status"], "completed");
        assert!(
            frames
                .iter()
                .any(|e| e["data"]["message"]["content"]
                    .as_array()
                    .is_some_and(|blocks| blocks.iter().any(|b| b["type"] == "tool_use"
                        && b["id"] == "native_call"
                        && b["name"] == "write_file"
                        && b["input"]["file_path"] == "answer.txt")))
        );
        assert_eq!(
            std::fs::read_to_string(state.config.workspace.join("answer.txt")).unwrap(),
            "native write"
        );
        let requests = mock.requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert!(
            requests[1]["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["role"] == "tool" && m["content"] == "File written.")
        );
        server.abort();
    }
}
