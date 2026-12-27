//! The resident in-process Codex runtime (`InProcessAppServerClient`) and the hub that
//! fans its traffic out to HTTP callers:
//! - every notification and server request goes to `/api/events` subscribers (broadcast);
//! - traffic carrying a `threadId` also goes to the chat stream that owns that thread;
//! - server requests (approvals, questions, elicitations, dynamic tool calls, ...) are
//!   parked under a UUID until answered over HTTP.

use codex_app_server_client::{
    DEFAULT_IN_PROCESS_CHANNEL_CAPACITY, EmbeddedNetworkPolicy, EnvironmentManager,
    ExecServerRuntimeOptions, InProcessAppServerClient, InProcessAppServerRequestHandle,
    InProcessClientStartArgs, InProcessServerEvent,
};
use codex_app_server_protocol::{ClientRequest, JSONRPCErrorError, RequestId};
use codex_arg0::Arg0DispatchPaths;
use codex_config::{CloudConfigBundleLoader, LoaderOverrides};
use codex_core::config::ConfigBuilder;
use codex_protocol::protocol::SessionSource;
use codex_utils_absolute_path::AbsolutePathBuf;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use tokio::sync::{RwLock, broadcast, mpsc, oneshot};
use uuid::Uuid;

#[derive(Clone, Debug)]
pub enum HubEvent {
    Notification { method: String, params: Value },
    Request { id: Uuid, method: String, params: Value },
}

#[derive(Clone, Debug)]
pub struct PendingRequest {
    pub request_id: Value,
    pub method: String,
    pub params: Value,
    pub thread_id: Option<String>,
    pub generation: u64,
}

type Reply = (RequestId, Result<Value, JSONRPCErrorError>, oneshot::Sender<std::io::Result<()>>);

pub struct Engine {
    handle: InProcessAppServerRequestHandle,
    replies: mpsc::UnboundedSender<Reply>,
    stop: oneshot::Sender<()>,
    pump: tokio::task::JoinHandle<()>,
    pub generation: u64,
}

pub struct StartOptions {
    pub codex_home: PathBuf,
    pub workspace: PathBuf,
    pub skills_dir: Option<PathBuf>,
    pub arg0: Arg0DispatchPaths,
}

pub struct Hub {
    engine: RwLock<Option<Engine>>,
    generation: AtomicU64,
    next_id: AtomicI64,
    pub threads: Mutex<HashMap<String, mpsc::UnboundedSender<HubEvent>>>,
    pub events: broadcast::Sender<Value>,
    pub pending: Mutex<HashMap<Uuid, PendingRequest>>,
    pub last_error: Mutex<Option<String>>,
}

pub fn thread_of(params: &Value) -> Option<String> {
    params["threadId"]
        .as_str()
        .or_else(|| params["thread"]["id"].as_str())
        .or_else(|| params["conversationId"].as_str())
        .map(str::to_owned)
}

impl Default for Hub {
    fn default() -> Self {
        Self {
            engine: RwLock::new(None),
            generation: AtomicU64::new(0),
            next_id: AtomicI64::new(1),
            threads: Mutex::default(),
            events: broadcast::channel(1024).0,
            pending: Mutex::default(),
            last_error: Mutex::default(),
        }
    }
}

impl Hub {
    pub async fn ready(&self) -> bool {
        self.engine.read().await.is_some()
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// Start (or restart) the runtime. The previous runtime is shut down first; parked
    /// server requests of the old generation are dropped.
    pub async fn start(self: &std::sync::Arc<Self>, options: &StartOptions) -> anyhow::Result<()> {
        let mut slot = self.engine.write().await;
        if let Some(old) = slot.take() {
            let _ = old.stop.send(());
            let _ = tokio::time::timeout(std::time::Duration::from_secs(50), old.pump).await;
        }
        self.pending.lock().unwrap().clear();
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        match start_client(options).await {
            Ok(client) => {
                let handle = client.request_handle();
                let (stop, stopped) = oneshot::channel();
                let (replies, reply_rx) = mpsc::unbounded_channel();
                let pump = tokio::spawn(pump(self.clone(), client, stopped, reply_rx, generation));
                *slot = Some(Engine { handle, replies, stop, pump, generation });
                *self.last_error.lock().unwrap() = None;
                drop(slot);
                if let Some(dir) = options.skills_dir.as_ref().filter(|d| d.is_dir()) {
                    let result = self.request("skills/extraRoots/set", json!({"extraRoots":[dir]})).await;
                    if let Err(error) = result {
                        eprintln!("warning: skills/extraRoots/set failed: {}", error.message);
                    }
                }
                Ok(())
            }
            Err(error) => {
                *self.last_error.lock().unwrap() = Some(format!("{error:#}"));
                Err(error)
            }
        }
    }

    pub async fn shutdown(&self) {
        if let Some(old) = self.engine.write().await.take() {
            let _ = old.stop.send(());
            let _ = tokio::time::timeout(std::time::Duration::from_secs(50), old.pump).await;
        }
    }

    /// Send any app-server `ClientRequest` by method name.
    pub async fn request(&self, method: &str, params: Value) -> Result<Value, JSONRPCErrorError> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let request: ClientRequest = serde_json::from_value(json!({"method":method,"id":id,"params":params}))
            .map_err(|e| {
                let detail = e.to_string();
                let detail = match detail.find(", expected one of") {
                    Some(cut) => format!("{} (see app-server-protocol for the method list)", &detail[..cut]),
                    None => detail,
                };
                rpc_error(-32602, format!("Invalid request for {method}: {detail}"))
            })?;
        let handle = {
            let engine = self.engine.read().await;
            engine.as_ref().map(|e| e.handle.clone()).ok_or_else(|| rpc_error(-32000, "The Codex runtime is not running."))?
        };
        match handle.request(request).await {
            Ok(result) => result,
            Err(error) => Err(rpc_error(-32000, error.to_string())),
        }
    }

    /// Answer a parked server request with a raw JSON-RPC result.
    pub async fn resolve(&self, id: Uuid, result: Result<Value, JSONRPCErrorError>) -> Result<(), &'static str> {
        let pending = self.pending.lock().unwrap().remove(&id).ok_or("INTERACTION_NOT_FOUND")?;
        let request_id: RequestId = serde_json::from_value(pending.request_id).map_err(|_| "INTERACTION_EXPIRED")?;
        let (done, outcome) = oneshot::channel();
        {
            let engine = self.engine.read().await;
            let engine = engine.as_ref().filter(|e| e.generation == pending.generation).ok_or("INTERACTION_EXPIRED")?;
            engine.replies.send((request_id, result, done)).map_err(|_| "INTERACTION_EXPIRED")?;
        }
        let sent = outcome.await.map_err(|_| "INTERACTION_EXPIRED")?;
        let _ = self.events.send(json!({"type":"serverRequest/resolved","id":id}));
        sent.map_err(|_| "INTERACTION_EXPIRED")
    }

    pub fn subscribe_thread(&self, thread_id: &str) -> mpsc::UnboundedReceiver<HubEvent> {
        let (tx, rx) = mpsc::unbounded_channel();
        self.threads.lock().unwrap().insert(thread_id.to_owned(), tx);
        rx
    }

    pub fn unsubscribe_thread(&self, thread_id: &str) {
        self.threads.lock().unwrap().remove(thread_id);
    }

    pub(crate) fn dispatch(&self, generation: u64, event: InProcessServerEvent) {
        match event {
            InProcessServerEvent::ServerNotification(notification) => {
                let value = serde_json::to_value(&*notification).unwrap_or(Value::Null);
                let method = value["method"].as_str().unwrap_or_default().to_owned();
                let params = value["params"].clone();
                let _ = self.events.send(json!({"type":"notification","method":method,"params":params}));
                self.to_thread(&params, HubEvent::Notification { method, params: params.clone() });
            }
            InProcessServerEvent::ServerRequest(request) => {
                let value = serde_json::to_value(&*request).unwrap_or(Value::Null);
                let method = value["method"].as_str().unwrap_or_default().to_owned();
                let params = value["params"].clone();
                let id = Uuid::new_v4();
                let thread_id = thread_of(&params);
                self.pending.lock().unwrap().insert(
                    id,
                    PendingRequest { request_id: value["id"].clone(), method: method.clone(), params: params.clone(), thread_id, generation },
                );
                let _ = self.events.send(json!({"type":"serverRequest","id":id,"method":method,"params":params}));
                self.to_thread(&params, HubEvent::Request { id, method, params: params.clone() });
            }
            InProcessServerEvent::Lagged { skipped } => {
                let _ = self.events.send(json!({"type":"lagged","skipped":skipped}));
            }
        }
    }

    fn to_thread(&self, params: &Value, event: HubEvent) {
        if let Some(thread) = thread_of(params) {
            let mut threads = self.threads.lock().unwrap();
            if let Some(tx) = threads.get(&thread) {
                if tx.send(event).is_err() {
                    threads.remove(&thread);
                }
            }
        }
    }
}

pub fn rpc_error(code: i64, message: impl Into<String>) -> JSONRPCErrorError {
    JSONRPCErrorError { code, data: None, message: message.into() }
}

async fn pump(
    hub: std::sync::Arc<Hub>,
    mut client: InProcessAppServerClient,
    mut stop: oneshot::Receiver<()>,
    mut replies: mpsc::UnboundedReceiver<Reply>,
    generation: u64,
) {
    loop {
        tokio::select! {
            _ = &mut stop => break,
            Some((id, result, done)) = replies.recv() => {
                let sent = match result {
                    Ok(value) => client.resolve_server_request(id, value).await,
                    Err(error) => client.reject_server_request(id, error).await,
                };
                let _ = done.send(sent);
            }
            event = client.next_event() => match event {
                Some(event) => hub.dispatch(generation, event),
                None => {
                    *hub.last_error.lock().unwrap() = Some("The Codex runtime stopped.".into());
                    break;
                }
            }
        }
    }
    if let Err(error) = client.shutdown().await {
        eprintln!("warning: Codex runtime shutdown: {error}");
    }
}

/// Mirrors `codex exec`'s embedded startup with this server's CODEX_HOME and workspace.
async fn start_client(options: &StartOptions) -> anyhow::Result<InProcessAppServerClient> {
    let workspace = AbsolutePathBuf::from_absolute_path(&options.workspace)?;
    let loader_overrides = LoaderOverrides { default_cwd: Some(workspace), ..Default::default() };
    let network_policy = EmbeddedNetworkPolicy::load(&loader_overrides).await;
    let mut config = ConfigBuilder::default()
        .codex_home(options.codex_home.clone())
        .loader_overrides(loader_overrides.clone())
        .cloud_config_bundle(CloudConfigBundleLoader::default())
        .build()
        .await?;
    network_policy.activate(&mut config);
    let config_warnings = config
        .startup_warnings
        .iter()
        .map(|summary| codex_app_server_protocol::ConfigWarningNotification {
            summary: summary.clone(),
            details: None,
            path: None,
            range: None,
        })
        .collect();
    let runtime_paths = ExecServerRuntimeOptions::from_optional_paths(
        options.arg0.codex_self_exe.clone(),
        options.arg0.codex_linux_sandbox_exe.clone(),
    )?;
    let state_db = codex_core::init_state_db(&config).await;
    let environment_manager = EnvironmentManager::from_codex_home(
        config.codex_home.clone(),
        Some(runtime_paths),
        network_policy.bind(config.http_client_factory()),
    )
    .await?;
    let args = InProcessClientStartArgs {
        required_human_approval: false,
        arg0_paths: options.arg0.clone(),
        config: std::sync::Arc::new(config),
        cli_overrides: Vec::new(),
        loader_overrides,
        strict_config: false,
        cloud_config_bundle: CloudConfigBundleLoader::default(),
        embedded_network_policy: network_policy,
        feedback: codex_feedback::CodexFeedback::new(),
        log_db: None,
        state_db,
        environment_manager: std::sync::Arc::new(environment_manager),
        config_warnings,
        session_source: SessionSource::Cli,
        enable_codex_api_key_env: false,
        client_name: "chatengine_codex".into(),
        client_version: env!("CARGO_PKG_VERSION").into(),
        experimental_api: true,
        mcp_server_openai_form_elicitation: false,
        opt_out_notification_methods: Vec::new(),
        channel_capacity: DEFAULT_IN_PROCESS_CHANNEL_CAPACITY,
    };
    Ok(InProcessAppServerClient::start(args).await?)
}
