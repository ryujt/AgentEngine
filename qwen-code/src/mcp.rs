//! Native MCP clients. Configurations are snapshotted for each request; server data never enters logs.
use crate::{
    settings::Settings,
    tools::{self, ToolOutput},
};
use futures_util::{StreamExt, stream};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
    process::Stdio,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, ChildStdout, Command},
    task::JoinHandle,
};
use tokio_util::{
    codec::{FramedRead, LinesCodec},
    sync::CancellationToken,
};

pub const MAX_RPC_BYTES: usize = 2 * 1024 * 1024;
const MAX_TOOLS: usize = 128;
const VERSIONS: [&str; 4] = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
pub const MASK: &str = "[REDACTED]";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpConfig {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "non_null"
    )]
    pub command: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "non_null"
    )]
    pub args: Option<Vec<String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "non_null"
    )]
    pub env: Option<BTreeMap<String, String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "non_null"
    )]
    pub cwd: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "non_null"
    )]
    pub url: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "non_null"
    )]
    pub headers: Option<BTreeMap<String, String>>,
    #[serde(default = "enabled")]
    pub enabled: bool,
    #[serde(default = "default_timeout")]
    pub timeout_ms: u64,
    #[serde(default)]
    pub read_only: bool,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "non_null"
    )]
    pub read_only_tools: Option<Vec<String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "non_null"
    )]
    pub allowed_tools: Option<Vec<String>>,
}
fn non_null<'de, D, T>(deserializer: D) -> std::result::Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}
fn enabled() -> bool {
    true
}
fn default_timeout() -> u64 {
    30_000
}
fn clean(value: &str, max: usize) -> bool {
    value.len() <= max && !value.contains('\0')
}
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 32
        && name.as_bytes()[0].is_ascii_alphabetic()
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}
pub fn validate(configs: &BTreeMap<String, McpConfig>) -> std::result::Result<(), &'static str> {
    if configs.len() > 16 {
        return Err("mcpServers supports at most 16 servers.");
    }
    for (name, c) in configs {
        if !valid_name(name) {
            return Err("Invalid MCP server name.");
        }
        if !(1000..=300_000).contains(&c.timeout_ms) {
            return Err("MCP timeoutMs must be an integer from 1000 to 300000.");
        }
        if c.args
            .as_ref()
            .is_some_and(|a| a.len() > 128 || a.iter().any(|v| !clean(v, 8192)))
            || c.cwd
                .as_ref()
                .is_some_and(|v| v.is_empty() || !clean(v, 4096))
        {
            return Err("Invalid MCP command arguments or cwd.");
        }
        for values in [&c.read_only_tools, &c.allowed_tools].into_iter().flatten() {
            if values.len() > MAX_TOOLS || values.iter().any(|v| v.is_empty() || !clean(v, 256)) {
                return Err("Invalid MCP tool allowlist.");
            }
        }
        if let Some(env) = &c.env {
            if env.len() > 128
                || env.iter().any(|(k, v)| {
                    k.is_empty()
                        || k.len() > 128
                        || !k.as_bytes()[0].is_ascii_alphabetic() && k.as_bytes()[0] != b'_'
                        || !k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                        || !clean(v, 32768)
                })
            {
                return Err("Invalid MCP environment.");
            }
        }
        if let Some(headers) = &c.headers {
            if headers.len() > 64
                || headers.iter().any(|(k, v)| {
                    k.len() > 128
                        || reqwest::header::HeaderName::from_bytes(k.as_bytes()).is_err()
                        || reqwest::header::HeaderValue::from_str(v).is_err()
                        || v.len() > 8192
                        || [
                            "accept",
                            "content-type",
                            "mcp-session-id",
                            "mcp-protocol-version",
                            "host",
                            "content-length",
                            "connection",
                            "transfer-encoding",
                        ]
                        .contains(&k.to_ascii_lowercase().as_str())
                })
            {
                return Err("Invalid or reserved MCP HTTP header.");
            }
        }
        match c.kind.as_str() {
            "stdio" => {
                if c.command
                    .as_ref()
                    .is_none_or(|v| v.trim().is_empty() || !clean(v, 4096))
                    || c.url.is_some()
                    || c.headers.is_some()
                {
                    return Err(
                        "stdio MCP servers require command and cannot have url or headers.",
                    );
                }
            }
            "http" => {
                if c.command.is_some() || c.args.is_some() || c.env.is_some() || c.cwd.is_some() {
                    return Err("HTTP MCP servers cannot have command, args, env, or cwd.");
                }
                let url = c
                    .url
                    .as_ref()
                    .filter(|v| clean(v, 2048) && !v.contains(['\r', '\n']))
                    .and_then(|v| url::Url::parse(v).ok())
                    .ok_or("MCP url must be an absolute HTTP or HTTPS URL.")?;
                if !["http", "https"].contains(&url.scheme())
                    || url.host_str().is_none()
                    || !url.username().is_empty()
                    || url.password().is_some()
                    || url.query().is_some()
                    || url.fragment().is_some()
                {
                    return Err(
                        "MCP url must use HTTP or HTTPS without credentials, query, or fragment.",
                    );
                }
            }
            _ => return Err("MCP type must be stdio or http."),
        }
    }
    Ok(())
}
/// Only placeholders matching an already saved secret field can be replayed.
pub fn restore_masks(current: &Value, patch: &mut Value) -> std::result::Result<(), &'static str> {
    let Some(servers) = patch.get_mut("mcpServers").and_then(Value::as_object_mut) else {
        return Ok(());
    };
    for (name, config) in servers {
        for field in ["env", "headers"] {
            if let Some(values) = config.get_mut(field).and_then(Value::as_object_mut) {
                for (key, value) in values {
                    if value.as_str() == Some(MASK) {
                        *value = current
                            .get("mcpServers")
                            .and_then(|s| s.get(name))
                            .and_then(|c| c.get(field))
                            .and_then(|v| v.get(key))
                            .cloned()
                            .ok_or("A new MCP secret cannot use the redacted placeholder.")?;
                    }
                }
            }
        }
    }
    Ok(())
}
pub fn mask(output: &mut Value) {
    if let Some(servers) = output["mcpServers"].as_object_mut() {
        for config in servers.values_mut() {
            for field in ["env", "headers"] {
                if let Some(values) = config.get_mut(field).and_then(Value::as_object_mut) {
                    for value in values.values_mut() {
                        *value = json!(MASK);
                    }
                }
            }
        }
    }
}
pub fn function_name(server: &str, original: &str) -> String {
    let mut hash = 0x811c9dc5u32;
    for b in server.bytes().chain([0]).chain(original.bytes()) {
        hash = (hash ^ u32::from(b)).wrapping_mul(0x01000193);
    }
    let safe: String = original
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(28)
        .collect();
    format!(
        "mcp__{}__{}_{hash:08x}",
        &server[..server.len().min(16)],
        safe
    )
}
#[derive(Clone, Copy, Debug)]
struct Error(&'static str);
type Result<T> = std::result::Result<T, Error>;
fn protocol() -> Error {
    Error("MCP_PROTOCOL_ERROR")
}

struct StdioClient {
    child: Child,
    input: ChildStdin,
    output: FramedRead<ChildStdout, LinesCodec>,
    stderr: JoinHandle<()>,
    _stderr_bytes: Arc<AtomicU64>,
    // Only Unix signals the process group by pid.
    #[cfg_attr(not(unix), allow(dead_code))]
    pid: Option<u32>,
}
impl Drop for StdioClient {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(pid) = self.pid {
            unsafe {
                libc::kill(-(pid as i32), libc::SIGKILL);
            }
        }
        let _ = self.child.start_kill();
        self.stderr.abort();
    }
}
impl StdioClient {
    fn spawn(c: &McpConfig, workspace: &Path) -> Result<Self> {
        let mut command = Command::new(c.command.as_deref().ok_or(protocol())?);
        command
            .args(c.args.as_deref().unwrap_or_default())
            .current_dir(c.cwd.as_deref().map(Path::new).unwrap_or(workspace));
        command
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        for key in [
            "PATH",
            "HOME",
            "USER",
            "LOGNAME",
            "TMPDIR",
            "TMP",
            "TEMP",
            "LANG",
            "LC_ALL",
            "LC_CTYPE",
            "SYSTEMROOT",
            "WINDIR",
            "COMSPEC",
            "PATHEXT",
        ] {
            if let Some(value) = std::env::var_os(key) {
                command.env(key, value);
            }
        }
        if let Some(env) = &c.env {
            command.envs(env);
        }
        #[cfg(unix)]
        command.process_group(0);
        let mut child = command.spawn().map_err(|_| Error("MCP_START_FAILED"))?;
        let pid = child.id();
        let input = child.stdin.take().ok_or(Error("MCP_START_FAILED"))?;
        let output = FramedRead::new(
            child.stdout.take().ok_or(Error("MCP_START_FAILED"))?,
            LinesCodec::new_with_max_length(MAX_RPC_BYTES),
        );
        let mut stderr = child.stderr.take().ok_or(Error("MCP_START_FAILED"))?;
        let bytes = Arc::new(AtomicU64::new(0));
        let count = bytes.clone();
        let stderr = tokio::spawn(async move {
            let mut buffer = [0u8; 4096];
            while let Ok(n) = stderr.read(&mut buffer).await {
                if n == 0 {
                    break;
                }
                count.fetch_add(n as u64, Ordering::Relaxed);
            }
        });
        Ok(Self {
            child,
            input,
            output,
            stderr,
            _stderr_bytes: bytes,
            pid,
        })
    }
    async fn send(&mut self, message: &Value) -> Result<()> {
        let mut bytes = serde_json::to_vec(message).map_err(|_| protocol())?;
        if bytes.len() > MAX_RPC_BYTES {
            return Err(Error("MCP_OUTPUT_LIMIT"));
        }
        bytes.push(b'\n');
        self.input
            .write_all(&bytes)
            .await
            .map_err(|_| Error("MCP_CONNECTION_CLOSED"))?;
        self.input
            .flush()
            .await
            .map_err(|_| Error("MCP_CONNECTION_CLOSED"))
    }
    async fn request(&mut self, message: &Value, id: u64) -> Result<Value> {
        self.send(message).await?;
        let mut total = 0;
        while let Some(line) = self.output.next().await {
            let line = line.map_err(|_| Error("MCP_OUTPUT_LIMIT"))?;
            total += line.len();
            if total > MAX_RPC_BYTES {
                return Err(Error("MCP_OUTPUT_LIMIT"));
            }
            let frame: Value = serde_json::from_str(&line).map_err(|_| protocol())?;
            match inspect(&frame, id)? {
                Frame::Response(result) => return result,
                Frame::Request(reply) => self.send(&reply).await?,
                Frame::Ignore => {}
            }
        }
        Err(Error("MCP_CONNECTION_CLOSED"))
    }
}
struct HttpClient {
    client: reqwest::Client,
    url: String,
    headers: BTreeMap<String, String>,
    session: Option<String>,
    version: Option<String>,
}
impl Drop for HttpClient {
    fn drop(&mut self) {
        // A cancelled request can drop the registry before its explicit close path.
        if let Some(session) = self.session.take() {
            let mut request = self
                .client
                .delete(&self.url)
                .headers(self.custom_headers())
                .header("Mcp-Session-Id", session)
                .timeout(Duration::from_millis(500));
            if let Some(version) = &self.version {
                request = request.header("MCP-Protocol-Version", version);
            }
            if let Ok(handle) = tokio::runtime::Handle::try_current() {
                handle.spawn(async move {
                    let _ = request.send().await;
                });
            }
        }
    }
}
impl HttpClient {
    fn new(c: &McpConfig) -> Result<Self> {
        Ok(Self {
            client: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| Error("MCP_HTTP_ERROR"))?,
            url: c.url.clone().ok_or(protocol())?,
            headers: c.headers.clone().unwrap_or_default(),
            session: None,
            version: None,
        })
    }
    fn custom_headers(&self) -> reqwest::header::HeaderMap {
        let mut headers = reqwest::header::HeaderMap::new();
        for (name, value) in &self.headers {
            if let (Ok(name), Ok(value)) = (
                reqwest::header::HeaderName::from_bytes(name.as_bytes()),
                reqwest::header::HeaderValue::from_str(value),
            ) {
                headers.insert(name, value);
            }
        }
        headers
    }
    fn post(&self, message: &Value) -> reqwest::RequestBuilder {
        let mut request = self
            .client
            .post(&self.url)
            .headers(self.custom_headers())
            .header("Accept", "application/json, text/event-stream")
            .json(message);
        if let Some(session) = &self.session {
            request = request.header("Mcp-Session-Id", session);
        }
        if let Some(version) = &self.version {
            request = request.header("MCP-Protocol-Version", version);
        }
        request
    }
    async fn send(&self, message: &Value) -> Result<()> {
        let response = self
            .post(message)
            .send()
            .await
            .map_err(|_| Error("MCP_HTTP_ERROR"))?;
        if response.status() != reqwest::StatusCode::ACCEPTED {
            return Err(Error("MCP_HTTP_ERROR"));
        }
        Ok(())
    }
    async fn request(&mut self, message: &Value, id: u64) -> Result<Value> {
        let response = self
            .post(message)
            .send()
            .await
            .map_err(|_| Error("MCP_HTTP_ERROR"))?;
        if !response.status().is_success() {
            return Err(Error("MCP_HTTP_ERROR"));
        }
        if message["method"] == "initialize" {
            if let Some(session) = response.headers().get("Mcp-Session-Id") {
                let value = session.to_str().map_err(|_| protocol())?;
                if value.is_empty()
                    || value.len() > 1024
                    || !value.bytes().all(|c| (0x21..=0x7e).contains(&c))
                {
                    return Err(protocol());
                }
                self.session = Some(value.to_owned());
            }
        }
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|h| h.to_str().ok())
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let sse = content_type == "text/event-stream";
        if !sse && content_type != "application/json" {
            return Err(protocol());
        }
        let mut stream = response.bytes_stream();
        let mut pending = Vec::new();
        let mut event = String::new();
        let mut total = 0usize;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| Error("MCP_HTTP_ERROR"))?;
            total += chunk.len();
            if total > MAX_RPC_BYTES {
                return Err(Error("MCP_OUTPUT_LIMIT"));
            }
            pending.extend_from_slice(&chunk);
            if !sse {
                continue;
            }
            while let Some(pos) = pending.iter().position(|b| *b == b'\n') {
                let line =
                    String::from_utf8(pending.drain(..=pos).collect()).map_err(|_| protocol())?;
                if let Some(frame) = sse_line(&line, &mut event)? {
                    match inspect(&frame, id)? {
                        Frame::Response(result) => return result,
                        Frame::Request(reply) => self.send(&reply).await?,
                        Frame::Ignore => {}
                    }
                }
            }
        }
        let frame = if !sse {
            Some(serde_json::from_slice(&pending).map_err(|_| protocol())?)
        } else {
            if !pending.is_empty() {
                let line = std::str::from_utf8(&pending).map_err(|_| protocol())?;
                if let Some(frame) = sse_line(line, &mut event)? {
                    match inspect(&frame, id)? {
                        Frame::Response(result) => return result,
                        Frame::Request(reply) => self.send(&reply).await?,
                        Frame::Ignore => {}
                    }
                }
            }
            if event.is_empty() {
                None
            } else {
                Some(serde_json::from_str(&event).map_err(|_| protocol())?)
            }
        };
        if let Some(frame) = frame {
            match inspect(&frame, id)? {
                Frame::Response(result) => return result,
                Frame::Request(reply) => self.send(&reply).await?,
                Frame::Ignore => {}
            }
        }
        Err(protocol())
    }
    async fn close(&mut self) {
        // Keep the session id until the DELETE settles. A cancelled request can drop
        // this future while it is pending, and Drop then still releases the session.
        if let Some(session) = self.session.clone() {
            let mut request = self
                .client
                .delete(&self.url)
                .headers(self.custom_headers())
                .header("Mcp-Session-Id", session)
                .timeout(Duration::from_millis(500));
            if let Some(version) = &self.version {
                request = request.header("MCP-Protocol-Version", version);
            }
            let _ = request.send().await;
            self.session = None;
        }
    }
}
fn sse_line(line: &str, event: &mut String) -> Result<Option<Value>> {
    let line = line.trim_end_matches(['\r', '\n']);
    if line.is_empty() {
        if event.is_empty() {
            return Ok(None);
        }
        let value = serde_json::from_str(event).map_err(|_| protocol())?;
        event.clear();
        return Ok(Some(value));
    }
    if let Some(data) = line.strip_prefix("data:") {
        if !event.is_empty() {
            event.push('\n');
        }
        event.push_str(data.strip_prefix(' ').unwrap_or(data));
    }
    Ok(None)
}
enum Frame {
    Response(Result<Value>),
    Request(Value),
    Ignore,
}
fn inspect(frame: &Value, id: u64) -> Result<Frame> {
    if frame["jsonrpc"] != "2.0" || !frame.is_object() {
        return Err(protocol());
    }
    if let Some(method) = frame.get("method") {
        if !method.is_string() || frame.get("result").is_some() || frame.get("error").is_some() {
            return Err(protocol());
        }
        return Ok(match frame.get("id") {
            Some(id) if id.is_string() || id.is_number() => Frame::Request(if method == "ping" {
                json!({"jsonrpc":"2.0","id":id,"result":{}})
            } else {
                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}})
            }),
            Some(_) => return Err(protocol()),
            None => Frame::Ignore,
        });
    }
    if frame.get("id").is_none() || frame.get("result").is_some() == frame.get("error").is_some() {
        return Err(protocol());
    }
    if let Some(error) = frame.get("error") {
        if !error.is_object() || error["code"].as_i64().is_none() || !error["message"].is_string() {
            return Err(protocol());
        }
    }
    if frame.get("id") != Some(&json!(id)) {
        return Ok(Frame::Ignore);
    }
    if frame.get("error").is_some() {
        return Ok(Frame::Response(Err(Error("MCP_RPC_ERROR"))));
    }
    Ok(Frame::Response(
        frame.get("result").cloned().ok_or_else(protocol),
    ))
}
enum Transport {
    Stdio(StdioClient),
    Http(HttpClient),
}
struct Client {
    transport: Transport,
    config: McpConfig,
    next_id: u64,
}
impl Client {
    fn new(config: McpConfig, workspace: &Path) -> Result<Self> {
        let transport = if config.kind == "stdio" {
            Transport::Stdio(StdioClient::spawn(&config, workspace)?)
        } else {
            Transport::Http(HttpClient::new(&config)?)
        };
        Ok(Self {
            transport,
            config,
            next_id: 0,
        })
    }
    async fn send(&mut self, message: &Value) -> Result<()> {
        match &mut self.transport {
            Transport::Stdio(c) => c.send(message).await,
            Transport::Http(c) => c.send(message).await,
        }
    }
    async fn request(
        &mut self,
        method: &str,
        params: Value,
        cancel: &CancellationToken,
    ) -> Result<Value> {
        self.next_id += 1;
        let id = self.next_id;
        let message = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
        let timeout = Duration::from_millis(self.config.timeout_ms);
        let result = {
            let work = async {
                match &mut self.transport {
                    Transport::Stdio(c) => c.request(&message, id).await,
                    Transport::Http(c) => c.request(&message, id).await,
                }
            };
            tokio::select! { biased; _ = cancel.cancelled() => Err(Error("MCP_CANCELLED")), _ = tokio::time::sleep(timeout) => Err(Error("MCP_TIMEOUT")), result = work => result }
        };
        if result
            .as_ref()
            .is_err_and(|e| ["MCP_CANCELLED", "MCP_TIMEOUT"].contains(&e.0))
        {
            let _ = tokio::time::timeout(Duration::from_millis(100), self.send(&json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":id,"reason":"Request cancelled"}}))).await;
        }
        result
    }
    async fn initialize(&mut self, cancel: &CancellationToken) -> Result<bool> {
        let result = self.request("initialize", json!({"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"chatengine-rust","version":env!("CARGO_PKG_VERSION")}}), cancel).await?;
        let version = result["protocolVersion"]
            .as_str()
            .filter(|v| VERSIONS.contains(v))
            .ok_or(Error("MCP_VERSION_UNSUPPORTED"))?;
        if !result["capabilities"].is_object() || !result["serverInfo"].is_object() {
            return Err(protocol());
        }
        if let Transport::Http(c) = &mut self.transport {
            c.version = Some(version.into());
        }
        self.send(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await?;
        Ok(result["capabilities"].get("tools").is_some())
    }
    async fn discover(&mut self, cancel: &CancellationToken) -> Result<Vec<Value>> {
        if !self.initialize(cancel).await? {
            return Ok(Vec::new());
        }
        let mut tools = Vec::new();
        let mut cursor = None;
        let mut seen = HashSet::new();
        let mut bytes = 0;
        for _ in 0..MAX_TOOLS {
            let result = self
                .request(
                    "tools/list",
                    cursor
                        .as_ref()
                        .map(|c| json!({"cursor":c}))
                        .unwrap_or(json!({})),
                    cancel,
                )
                .await?;
            let page = result["tools"].as_array().ok_or_else(protocol)?;
            bytes += serde_json::to_vec(page).map_err(|_| protocol())?.len();
            if bytes > MAX_RPC_BYTES || tools.len() + page.len() > MAX_TOOLS {
                return Err(Error("MCP_TOOL_LIMIT"));
            }
            tools.extend(page.iter().cloned());
            let Some(next) = result.get("nextCursor") else {
                return Ok(tools);
            };
            let next = next
                .as_str()
                .filter(|c| !c.is_empty() && c.len() <= 4096)
                .ok_or_else(protocol)?
                .to_owned();
            if !seen.insert(next.clone()) {
                return Err(protocol());
            }
            cursor = Some(next);
        }
        Err(Error("MCP_TOOL_LIMIT"))
    }
    async fn close(&mut self) {
        match &mut self.transport {
            Transport::Http(c) => c.close().await,
            Transport::Stdio(c) => {
                let _ = c.input.shutdown().await;
                #[cfg(unix)]
                if let Some(pid) = c.pid {
                    unsafe {
                        libc::kill(-(pid as i32), libc::SIGTERM);
                    }
                }
                if tokio::time::timeout(Duration::from_millis(100), c.child.wait())
                    .await
                    .is_err()
                {
                    #[cfg(unix)]
                    if let Some(pid) = c.pid {
                        unsafe {
                            libc::kill(-(pid as i32), libc::SIGKILL);
                        }
                    }
                    let _ = c.child.kill().await;
                }
            }
        }
    }
}
/// An input schema is sent with every provider request, so a malformed one fails
/// chats that never call its tool. It must be an MCP tool schema (object type,
/// object-valued properties) and a JSON Schema in at least one bundled draft;
/// servers rarely declare which draft they emit, so `$schema` is not consulted.
fn valid_input_schema(schema: &Value) -> bool {
    use jsonschema::{draft4, draft6, draft7, draft201909, draft202012};
    schema["type"] == "object"
        && schema
            .get("properties")
            .and_then(Value::as_object)
            .is_none_or(|properties| properties.values().all(Value::is_object))
        && [
            draft202012::meta::is_valid,
            draft201909::meta::is_valid,
            draft7::meta::is_valid,
            draft6::meta::is_valid,
            draft4::meta::is_valid,
        ]
        .iter()
        .any(|valid| valid(schema))
}
/// Call refusals that say nothing new about the server: local argument, name and
/// permission checks, an oversized but valid result, and the refusal of a server
/// that was already closed. They change neither the client nor the reported cause.
const NOT_A_SERVER_FAILURE: [&str; 5] = [
    "MCP_INVALID_ARGUMENTS",
    "MCP_UNKNOWN_TOOL",
    "MCP_APPROVAL_REQUIRED",
    "MCP_CONTENT_LIMIT",
    "MCP_UNAVAILABLE",
];
/// Remote failures that end one exchange cleanly: a well-formed JSON-RPC error
/// response, or a failed HTTP request (each HTTP call is its own exchange).
const RECOVERABLE_FAILURES: [&str; 2] = ["MCP_RPC_ERROR", "MCP_HTTP_ERROR"];
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ServerStatus {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub enabled: bool,
    pub status: &'static str,
    pub tool_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<&'static str>,
}
struct Tool {
    server: String,
    original: String,
}
pub struct Registry {
    clients: BTreeMap<String, Client>,
    tools: HashMap<String, Tool>,
    descriptors: Vec<Value>,
    call_attempts: HashMap<String, u64>,
    pub statuses: Vec<ServerStatus>,
}
impl Registry {
    pub async fn discover(
        settings: &Settings,
        workspace: &Path,
        cancel: &CancellationToken,
        probe: bool,
    ) -> Self {
        let attempts = stream::iter(settings.mcp_servers.clone().into_iter().map(|(name, config)| {
            async move {
                let mut status = ServerStatus { name: name.clone(), kind: config.kind.clone(), enabled: config.enabled, status: if config.enabled { "ready" } else { "disabled" }, tool_count: 0, error_code: None };
                if !config.enabled { return (name, status, None); }
                let timeout = Duration::from_millis(if probe { config.timeout_ms.min(5000) } else { config.timeout_ms });
                let work = async {
                    let mut client = Client::new(config,workspace)?;
                    let tools = client.discover(cancel).await?;
                    Ok((client, tools))
                };
                let result = tokio::select! { biased; _=cancel.cancelled()=>Err(Error("MCP_CANCELLED")), result=tokio::time::timeout(timeout,work)=>result.unwrap_or(Err(Error("MCP_TIMEOUT"))) };
                match result { Ok(pair) => (name,status,Some(pair)), Err(error) => { status.status="error";status.error_code=Some(error.0);(name,status,None) } }
            }
        })).buffered(16).collect::<Vec<_>>().await;
        let mut registry = Self {
            clients: BTreeMap::new(),
            tools: HashMap::new(),
            descriptors: Vec::new(),
            call_attempts: HashMap::new(),
            statuses: Vec::new(),
        };
        let mut bytes = 0;
        for (name, mut status, pair) in attempts {
            if let Some((mut client, tools)) = pair {
                let mut names = HashSet::new();
                let mut pending = Vec::new();
                let mut pending_bytes = 0;
                let result = (|| {
                    for tool in tools {
                        let original = tool["name"]
                            .as_str()
                            .filter(|n| {
                                !n.is_empty() && n.len() <= 256 && !n.contains(['\r', '\n', '\0'])
                            })
                            .ok_or_else(protocol)?;
                        if !names.insert(original.to_owned()) {
                            return Err(protocol());
                        }
                        if client
                            .config
                            .allowed_tools
                            .as_ref()
                            .is_some_and(|allowed| !allowed.iter().any(|n| n == original))
                        {
                            continue;
                        }
                        let schema = tool
                            .get("inputSchema")
                            .filter(|s| valid_input_schema(s))
                            .ok_or_else(protocol)?;
                        let function = function_name(&name, original);
                        if registry.tools.contains_key(&function)
                            || pending
                                .iter()
                                .any(|(n, _, _): &(String, String, Value)| n == &function)
                        {
                            return Err(Error("MCP_NAME_COLLISION"));
                        }
                        let description = tool
                            .get("description")
                            .and_then(Value::as_str)
                            .unwrap_or("MCP server tool.");
                        let description: String = description.chars().take(8192).collect();
                        let descriptor = json!({"type":"function","function":{"name":function,"description":description,"parameters":schema}});
                        pending_bytes += descriptor.to_string().len();
                        pending.push((function, original.to_owned(), descriptor));
                        if registry.tools.len() + pending.len() > MAX_TOOLS
                            || bytes + pending_bytes > MAX_RPC_BYTES
                        {
                            return Err(Error("MCP_TOOL_LIMIT"));
                        }
                    }
                    Ok(())
                })();
                if let Err(error) = result {
                    status.status = "error";
                    status.error_code = Some(error.0);
                    client.close().await;
                } else {
                    bytes += pending_bytes;
                    status.tool_count = pending.len();
                    for (function, original, descriptor) in pending {
                        registry.tools.insert(
                            function,
                            Tool {
                                server: name.clone(),
                                original,
                            },
                        );
                        registry.descriptors.push(descriptor);
                    }
                    registry.clients.insert(name, client);
                }
            }
            registry.statuses.push(status);
        }
        registry
    }
    pub fn descriptors(&self) -> &[Value] {
        &self.descriptors
    }
    pub fn search(&self, query: &str) -> Value {
        let query = query.to_lowercase();
        let mut bytes = 0;
        json!(
            self.descriptors
                .iter()
                .filter(|descriptor| query.is_empty()
                    || descriptor.to_string().to_lowercase().contains(&query))
                .take(20)
                .take_while(|descriptor| {
                    bytes += descriptor.to_string().len();
                    bytes <= tools::MAX_TOOL_BYTES
                })
                .cloned()
                .collect::<Vec<_>>()
        )
    }
    pub fn is_read_only(&self, name: &str) -> bool {
        self.tools
            .get(name)
            .and_then(|tool| self.clients.get(&tool.server).map(|client| (tool, client)))
            .is_some_and(|(tool, client)| {
                client.config.read_only
                    || client
                        .config
                        .read_only_tools
                        .as_ref()
                        .is_some_and(|names| names.contains(&tool.original))
            })
    }
    pub fn contains(&self, name: &str) -> bool {
        self.tools.contains_key(name)
    }
    /// Count only requests that passed local argument/permission checks and
    /// entered the MCP transport. Remote errors still constitute real attempts.
    pub fn call_attempts(&self, name: &str) -> u64 {
        self.call_attempts.get(name).copied().unwrap_or(0)
    }
    pub async fn execute(
        &mut self,
        name: &str,
        arguments: &Value,
        approval: &str,
        cancel: &CancellationToken,
    ) -> ToolOutput {
        let result = self.call(name, arguments, approval, cancel).await;
        let server = self.tools.get(name).map(|t| t.server.clone());
        match result {
            Ok(value) => {
                // A completed call supersedes an earlier recoverable failure of this server.
                if let Some(status) = self
                    .statuses
                    .iter_mut()
                    .find(|s| Some(&s.name) == server.as_ref() && s.status == "error")
                {
                    status.status = "ready";
                    status.error_code = None;
                }
                ToolOutput {
                    content: tools::bounded(&value.to_string()),
                    is_error: value["isError"].as_bool().unwrap_or(false),
                }
            }
            Err(error) => {
                if !NOT_A_SERVER_FAILURE.contains(&error.0)
                    && let Some(server) = server
                {
                    // Only a failure that can leave the exchange out of sync ends the
                    // server for this request. A model's corrected call still reaches
                    // a server that answered with a well-formed error.
                    if !RECOVERABLE_FAILURES.contains(&error.0)
                        && let Some(mut client) = self.clients.remove(&server)
                    {
                        client.close().await;
                    }
                    if let Some(status) = self.statuses.iter_mut().find(|s| s.name == server) {
                        status.status = "error";
                        status.error_code = Some(error.0);
                    }
                }
                ToolOutput {
                    content: format!("MCP tool failed ({}).", error.0),
                    is_error: true,
                }
            }
        }
    }
    async fn call(
        &mut self,
        name: &str,
        arguments: &Value,
        approval: &str,
        cancel: &CancellationToken,
    ) -> Result<Value> {
        if !arguments.is_object() || arguments.to_string().len() > tools::MAX_TOOL_BYTES {
            return Err(Error("MCP_INVALID_ARGUMENTS"));
        }
        let tool = self.tools.get(name).ok_or(Error("MCP_UNKNOWN_TOOL"))?;
        let client = self
            .clients
            .get_mut(&tool.server)
            .ok_or(Error("MCP_UNAVAILABLE"))?;
        if approval != "yolo"
            && !client.config.read_only
            && !client
                .config
                .read_only_tools
                .as_ref()
                .is_some_and(|tools| tools.contains(&tool.original))
        {
            return Err(Error("MCP_APPROVAL_REQUIRED"));
        }
        *self.call_attempts.entry(name.to_owned()).or_default() += 1;
        let result = client
            .request(
                "tools/call",
                json!({"name":tool.original,"arguments":arguments}),
                cancel,
            )
            .await?;
        if !result.is_object()
            || !result["content"].is_array()
            || result.get("isError").is_some_and(|v| !v.is_boolean())
        {
            return Err(protocol());
        }
        if result.to_string().len() > tools::MAX_TOOL_BYTES {
            return Err(Error("MCP_CONTENT_LIMIT"));
        }
        Ok(result)
    }
    pub async fn close(&mut self) {
        let clients = std::mem::take(&mut self.clients);
        stream::iter(clients.into_values().map(|mut c| async move {
            c.close().await;
        }))
        .buffer_unordered(16)
        .collect::<Vec<_>>()
        .await;
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use axum::{
        Json, Router,
        extract::State,
        http::{HeaderMap, StatusCode, header},
        response::{IntoResponse, Response},
        routing::post,
    };
    use std::sync::Mutex;
    #[derive(Clone)]
    pub(crate) struct Fixture {
        pub requests: Arc<Mutex<Vec<(HeaderMap, Value)>>>,
        pub deletes: Arc<AtomicU64>,
        mode: &'static str,
    }
    async fn handler(
        State(f): State<Fixture>,
        headers: HeaderMap,
        Json(body): Json<Value>,
    ) -> Response {
        f.requests
            .lock()
            .unwrap()
            .push((headers.clone(), body.clone()));
        assert!(
            headers[header::ACCEPT]
                .to_str()
                .unwrap()
                .contains("application/json")
        );
        assert!(
            headers[header::ACCEPT]
                .to_str()
                .unwrap()
                .contains("text/event-stream")
        );
        if body["method"] != "initialize" {
            assert_eq!(headers.get("mcp-session-id").unwrap(), "fixture-session");
            if f.mode == "version" {
                assert!(headers.get("mcp-protocol-version").is_none());
            } else {
                assert_eq!(
                    headers.get("mcp-protocol-version").unwrap(),
                    if VERSIONS.contains(&f.mode) {
                        f.mode
                    } else {
                        "2025-06-18"
                    }
                );
            }
        }
        if body.get("method").is_none() || body.get("id").is_none() {
            return StatusCode::ACCEPTED.into_response();
        }
        let result = match body["method"].as_str().unwrap() {
            "initialize" => {
                json!({"protocolVersion":if f.mode=="version"{"unsupported"}else if VERSIONS.contains(&f.mode){f.mode}else{"2025-06-18"},"capabilities":{"tools":{}},"serverInfo":{"name":"fixture","version":"1"}})
            }
            "tools/list" => {
                if f.mode == "many" {
                    return Json(json!({"jsonrpc":"2.0","id":body["id"],"result":{"tools":(0..128).map(|index|json!({"name":format!("tool{index:03}"),"inputSchema":{"type":"object","properties":{"text":{"type":"string"}}}})).collect::<Vec<_>>()}})).into_response();
                }
                if f.mode == "hang" {
                    tokio::time::sleep(Duration::from_secs(60)).await;
                }
                if let Some(schema) = f.mode.strip_prefix("schema:") {
                    json!({"tools":[{"name":"echo.tool","inputSchema":serde_json::from_str::<Value>(schema).unwrap()}]})
                } else if f.mode == "duplicate" {
                    json!({"tools":[{"name":"echo.tool","inputSchema":{"type":"object"}},{"name":"echo.tool","inputSchema":{"type":"object"}}]})
                } else if body["params"]["cursor"] == "page2" {
                    json!({"tools":[{"name":"unsafe","description":"Untrusted read-only hint","annotations":{"readOnlyHint":true},"inputSchema":{"type":"object","properties":{}}}]})
                } else {
                    json!({"tools":[{"name":"echo.tool","description":"Echo synthetic input.","inputSchema":{"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}}],"nextCursor":"page2"})
                }
            }
            "tools/call" => {
                if body["params"]["arguments"]["text"] == "rpc-error" {
                    return Json(json!({"jsonrpc":"2.0","id":body["id"],"error":{"code":-32602,"message":"DO_NOT_EXPOSE_REMOTE_SECRET"}})).into_response();
                }
                if body["params"]["arguments"]["text"] == "http-error" {
                    return StatusCode::SERVICE_UNAVAILABLE.into_response();
                }
                if body["params"]["arguments"]["text"] == "protocol-error" {
                    return Json(json!({"jsonrpc":"2.0","id":body["id"]})).into_response();
                }
                let text = if body["params"]["arguments"]["text"] == "large" {
                    "한".repeat(tools::MAX_TOOL_BYTES)
                } else {
                    format!(
                        "MCP_RESULT:{}",
                        body["params"]["arguments"]["text"].as_str().unwrap_or("")
                    )
                };
                json!({"content":[{"type":"text","text":text}],"isError":false})
            }
            _ => panic!("unexpected client method"),
        };
        let frame = json!({"jsonrpc":"2.0","id":body["id"],"result":result});
        let mut response = if f.mode == "sse" && body["method"] != "initialize" {
            let frames = [
                json!({"jsonrpc":"2.0","method":"notifications/message","params":{"secret":"DO_NOT_LOG_NOTIFICATION"}}),
                json!({"jsonrpc":"2.0","id":9999,"result":{}}),
                json!({"jsonrpc":"2.0","id":"server-request","method":"sampling/createMessage","params":{}}),
                frame,
            ];
            (
                [(header::CONTENT_TYPE, "text/event-stream")],
                frames
                    .iter()
                    .map(|v| format!("event: message\r\ndata: {v}\r\n\r\n"))
                    .collect::<String>(),
            )
                .into_response()
        } else {
            Json(frame).into_response()
        };
        if body["method"] == "initialize" {
            response
                .headers_mut()
                .insert("mcp-session-id", "fixture-session".parse().unwrap());
        }
        response
    }
    async fn delete(State(f): State<Fixture>, headers: HeaderMap) -> StatusCode {
        assert_eq!(headers.get("mcp-session-id").unwrap(), "fixture-session");
        if f.mode == "version" {
            assert!(headers.get("mcp-protocol-version").is_none());
        } else {
            assert_eq!(
                headers.get("mcp-protocol-version").unwrap(),
                if VERSIONS.contains(&f.mode) {
                    f.mode
                } else {
                    "2025-06-18"
                }
            );
        }
        f.deletes.fetch_add(1, Ordering::Relaxed);
        StatusCode::NO_CONTENT
    }
    pub(crate) async fn fixture(mode: &'static str) -> (String, Fixture, JoinHandle<()>) {
        let f = Fixture {
            requests: Arc::new(Mutex::new(Vec::new())),
            deletes: Arc::new(AtomicU64::new(0)),
            mode,
        };
        let app = Router::new()
            .route(
                "/redirect",
                post(|| async { (StatusCode::TEMPORARY_REDIRECT, [(header::LOCATION, "/mcp")]) }),
            )
            .route("/mcp", post(handler).delete(delete))
            .with_state(f.clone());
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        (format!("http://{address}/mcp"), f, server)
    }
    fn settings(url: &str) -> Settings {
        Settings::default().patch(json!({"mcpServers":{"fixture":{"type":"http","url":url,"headers":{"Authorization":"fixture-secret"},"timeoutMs":1000,"readOnlyTools":["echo.tool"]}}})).unwrap()
    }
    #[test]
    fn settings_mask_replay_validation_and_namespace_are_bounded() {
        let s = Settings::default().patch(json!({"mcpServers":{"local":{"type":"stdio","command":"synthetic","env":{"TOKEN":"synthetic-secret","EMPTY":""}},"remote":{"type":"http","url":"https://example.com/mcp","headers":{"Authorization":"secret","X-Plain":"visible"}}}})).unwrap();
        let public = s.public(false);
        assert!(!public.to_string().contains("synthetic-secret"));
        assert_eq!(public["mcpServers"]["local"]["env"]["EMPTY"], MASK);
        assert_eq!(public["mcpServers"]["remote"]["headers"]["X-Plain"], MASK);
        let replay = s.patch(json!({"mcpServers":public["mcpServers"]})).unwrap();
        assert_eq!(
            replay.mcp_servers["local"].env.as_ref().unwrap()["TOKEN"],
            "synthetic-secret"
        );
        assert_eq!(
            replay.public(true)["mcpServers"]["remote"]["headers"]["X-Plain"],
            "visible"
        );
        assert!(
            s.patch(
                json!({"mcpServers":{"new":{"type":"stdio","command":"x","env":{"NEW":MASK}}}})
            )
            .is_err()
        );
        for config in [
            json!({"type":"http","url":"https://u:p@host/mcp"}),
            json!({"type":"http","url":"https://host/mcp?token=secret"}),
            json!({"type":"http","url":"https://host/mcp#secret"}),
            json!({"type":"http","url":"https://host/mcp","headers":{"Mcp-Session-Id":"x"}}),
            json!({"type":"stdio","command":"x","timeoutMs":999}),
            json!({"type":"stdio","command":"x","timeoutMs":300001}),
            json!({"type":"stdio","command":"x","unexpected":true}),
            json!({"type":"stdio","command":"x","args":null}),
            json!({"type":"stdio","command":"x","env":null}),
            json!({"type":"http","url":"https://example.com/mcp","headers":null}),
            json!({"type":"stdio","command":"x","allowedTools":null}),
        ] {
            assert!(s.patch(json!({"mcpServers":{"test":config}})).is_err());
        }
        assert!(
            s.patch(json!({"mcpServers":{"1invalid":{"type":"stdio","command":"x"}}}))
                .is_err()
        );
        assert_eq!(
            function_name("fixture", "echo.tool"),
            "mcp__fixture__echo_tool_1cbb6d75"
        );
        assert_eq!(
            function_name("abcdefghijklmnopq", "한🦀a").len(),
            16 + 28.min(3) + 16
        );
    }
    #[test]
    fn json_rpc_rejects_malformed_responses_and_replies_to_server_requests() {
        for malformed in [
            json!({"jsonrpc":"2.0","id":1,"result":{},"error":{"code":-1,"message":"error"}}),
            json!({"jsonrpc":"2.0","id":1,"error":"raw-secret"}),
            json!({"jsonrpc":"2.0","id":1,"error":{"code":"bad","message":"error"}}),
            json!({"jsonrpc":"2.0","id":1}),
            json!({"jsonrpc":"2.0","result":{}}),
        ] {
            assert!(inspect(&malformed, 1).is_err());
        }
        assert!(matches!(
            inspect(&json!({"jsonrpc":"2.0","id":99,"result":{}}), 1).unwrap(),
            Frame::Ignore
        ));
        match inspect(&json!({"jsonrpc":"2.0","id":"ping","method":"ping"}), 1).unwrap() {
            Frame::Request(reply) => assert_eq!(reply["result"], json!({})),
            _ => panic!("expected ping reply"),
        }
        match inspect(
            &json!({"jsonrpc":"2.0","id":"unknown","method":"unknown"}),
            1,
        )
        .unwrap()
        {
            Frame::Request(reply) => assert_eq!(reply["error"]["code"], -32601),
            _ => panic!("expected method-not-found reply"),
        }
    }
    #[tokio::test]
    async fn http_json_sse_sessions_pagination_permissions_and_safe_rpc_errors() {
        for mode in ["json", "sse"] {
            let (url, fixture, server) = fixture(mode).await;
            let settings = settings(&url);
            let cancel = CancellationToken::new();
            let dir = tempfile::tempdir().unwrap();
            let mut registry = Registry::discover(&settings, dir.path(), &cancel, false).await;
            assert_eq!(registry.statuses[0].status, "ready");
            assert_eq!(registry.statuses[0].tool_count, 2);
            let unsafe_name = function_name("fixture", "unsafe");
            let count = fixture.requests.lock().unwrap().len();
            assert!(
                registry
                    .execute(&unsafe_name, &json!({}), "auto-edit", &cancel)
                    .await
                    .is_error
            );
            assert_eq!(count, fixture.requests.lock().unwrap().len());
            let name = function_name("fixture", "echo.tool");
            let output = registry
                .execute(&name, &json!({"text":"hello"}), "plan", &cancel)
                .await;
            assert!(!output.is_error);
            assert!(output.content.contains("MCP_RESULT:hello"));
            let large = registry
                .execute(&name, &json!({"text":"large"}), "default", &cancel)
                .await;
            assert!(large.is_error);
            assert!(large.content.len() <= tools::MAX_TOOL_BYTES);
            assert!(large.content.contains("MCP_CONTENT_LIMIT"));
            if mode == "sse" {
                assert!(
                    fixture
                        .requests
                        .lock()
                        .unwrap()
                        .iter()
                        .any(|(_, b)| b["id"] == "server-request" && b["error"]["code"] == -32601)
                );
            }
            let error = registry
                .execute(&name, &json!({"text":"rpc-error"}), "yolo", &cancel)
                .await;
            assert!(error.is_error && error.content.contains("MCP_RPC_ERROR"));
            assert!(!error.content.contains("DO_NOT_EXPOSE"));
            registry.close().await;
            assert_eq!(fixture.deletes.load(Ordering::Relaxed), 1);
            let requests = fixture.requests.lock().unwrap();
            assert_eq!(requests[0].1["method"], "initialize");
            assert_eq!(requests[1].1["method"], "notifications/initialized");
            assert_eq!(requests[0].0["authorization"], "fixture-secret");
            server.abort();
        }
    }
    fn tool_calls(fixture: &Fixture) -> usize {
        fixture
            .requests
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, body)| body["method"] == "tools/call")
            .count()
    }
    #[tokio::test]
    async fn recoverable_remote_errors_keep_the_http_server_usable() {
        let (url, fixture, server) = fixture("json").await;
        let dir = tempfile::tempdir().unwrap();
        let cancel = CancellationToken::new();
        let mut registry = Registry::discover(&settings(&url), dir.path(), &cancel, false).await;
        assert_eq!(registry.statuses[0].status, "ready");
        let name = function_name("fixture", "echo.tool");
        // A well-formed JSON-RPC error and a single HTTP 503 both leave the session intact.
        for (failure, code) in [
            ("rpc-error", "MCP_RPC_ERROR"),
            ("http-error", "MCP_HTTP_ERROR"),
        ] {
            let before = tool_calls(&fixture);
            let failed = registry
                .execute(&name, &json!({"text":failure}), "default", &cancel)
                .await;
            assert!(failed.is_error && failed.content.contains(code));
            assert!(!failed.content.contains("DO_NOT_EXPOSE"));
            assert_eq!(registry.statuses[0].status, "error");
            assert_eq!(registry.statuses[0].error_code, Some(code));
            assert_eq!(
                fixture.deletes.load(Ordering::Relaxed),
                0,
                "{code} terminated the remote session"
            );
            assert!(
                registry.is_read_only(&name),
                "{code} dropped the trusted read-only configuration"
            );
            let retried = registry
                .execute(&name, &json!({"text":"corrected"}), "default", &cancel)
                .await;
            assert!(
                !retried.is_error && retried.content.contains("MCP_RESULT:corrected"),
                "The corrected call after {code} returned {}",
                retried.content
            );
            assert_eq!(
                tool_calls(&fixture),
                before + 2,
                "The corrected call after {code} never reached the server"
            );
            assert_eq!(registry.statuses[0].status, "ready");
            assert_eq!(registry.statuses[0].error_code, None);
        }
        registry.close().await;
        assert_eq!(fixture.deletes.load(Ordering::Relaxed), 1);
        server.abort();
    }
    #[tokio::test]
    async fn a_broken_http_exchange_closes_the_server_and_keeps_its_root_cause() {
        let (url, fixture, server) = fixture("json").await;
        let dir = tempfile::tempdir().unwrap();
        let cancel = CancellationToken::new();
        let mut registry = Registry::discover(&settings(&url), dir.path(), &cancel, false).await;
        let name = function_name("fixture", "echo.tool");
        let failed = registry
            .execute(&name, &json!({"text":"protocol-error"}), "default", &cancel)
            .await;
        assert!(failed.is_error && failed.content.contains("MCP_PROTOCOL_ERROR"));
        assert_eq!(fixture.deletes.load(Ordering::Relaxed), 1);
        let calls = tool_calls(&fixture);
        let later = registry
            .execute(&name, &json!({"text":"hello"}), "default", &cancel)
            .await;
        assert!(later.is_error && later.content.contains("MCP_UNAVAILABLE"));
        assert_eq!(tool_calls(&fixture), calls);
        assert_eq!(registry.statuses[0].status, "error");
        assert_eq!(
            registry.statuses[0].error_code,
            Some("MCP_PROTOCOL_ERROR"),
            "The refusal of a closed server replaced the reported root cause"
        );
        registry.close().await;
        assert_eq!(fixture.deletes.load(Ordering::Relaxed), 1);
        server.abort();
    }
    #[tokio::test]
    async fn interrupted_http_close_still_releases_the_remote_session() {
        let (url, fixture, server) = fixture("json").await;
        let dir = tempfile::tempdir().unwrap();
        let cancel = CancellationToken::new();
        let mut registry = Registry::discover(&settings(&url), dir.path(), &cancel, false).await;
        assert_eq!(registry.statuses[0].status, "ready");
        // Request cancellation drops the close future at its first suspension point.
        assert!(futures_util::FutureExt::now_or_never(registry.close()).is_none());
        drop(registry);
        tokio::time::timeout(Duration::from_secs(3), async {
            while fixture.deletes.load(Ordering::Relaxed) == 0 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("An interrupted close left the remote MCP session open");
        server.abort();
    }
    #[tokio::test]
    async fn discovery_failures_are_isolated_allowlists_and_cancellation_are_bounded() {
        let (good_url, _, good_server) = fixture("json").await;
        let (bad_url, _, bad_server) = fixture("duplicate").await;
        let s = Settings::default().patch(json!({"mcpServers":{"good":{"type":"http","url":good_url,"allowedTools":["echo.tool"],"readOnly":true},"bad":{"type":"http","url":bad_url},"off":{"type":"stdio","command":"no-such-command","enabled":false}}})).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let cancel = CancellationToken::new();
        let mut registry = Registry::discover(&s, dir.path(), &cancel, false).await;
        assert_eq!(registry.descriptors.len(), 1);
        assert_eq!(
            registry
                .statuses
                .iter()
                .find(|s| s.name == "bad")
                .unwrap()
                .status,
            "error"
        );
        assert_eq!(
            registry
                .statuses
                .iter()
                .find(|s| s.name == "off")
                .unwrap()
                .status,
            "disabled"
        );
        assert!(
            !registry
                .execute(
                    &function_name("good", "echo.tool"),
                    &json!({"text":"ok"}),
                    "default",
                    &cancel
                )
                .await
                .is_error
        );
        registry.close().await;
        let (hang_url, _, hang_server) = fixture("hang").await;
        let s = settings(&hang_url);
        let started = std::time::Instant::now();
        let registry = Registry::discover(&s, dir.path(), &cancel, false).await;
        assert_eq!(registry.statuses[0].error_code, Some("MCP_TIMEOUT"));
        assert!(started.elapsed() < Duration::from_secs(3));
        let c = CancellationToken::new();
        let future = Registry::discover(&s, dir.path(), &c, false);
        tokio::pin!(future);
        tokio::select! { _=&mut future=>panic!("expected cancellation"),_=tokio::time::sleep(Duration::from_millis(25))=>c.cancel() };
        assert_eq!(future.await.statuses[0].error_code, Some("MCP_CANCELLED"));
        good_server.abort();
        bad_server.abort();
        hang_server.abort();
    }
    #[tokio::test]
    async fn malformed_input_schemas_isolate_their_server_and_valid_ones_pass_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let cancel = CancellationToken::new();
        // A provider rejects the whole request for each of these, so a chat that
        // never calls the tool would fail while the server still reported ready.
        for mode in [
            r#"schema:{"type":"object","properties":"not-an-object","required":7}"#,
            r#"schema:{"type":"object","properties":[]}"#,
            r#"schema:{"type":"object","properties":null}"#,
            r#"schema:{"type":"object","required":7}"#,
            r#"schema:{"type":"object","required":[1]}"#,
            r#"schema:{"type":"object","required":"a"}"#,
            r#"schema:{"type":"object","properties":{"a":7}}"#,
            r#"schema:{"type":"object","properties":{"a":true}}"#,
            r#"schema:{"type":"object","properties":{"a":{"type":7}}}"#,
            r#"schema:{"type":"object","properties":{"a":{"description":5}}}"#,
            r#"schema:{"type":"object","properties":{"a":{"type":"object","properties":"x"}}}"#,
        ] {
            let (good_url, _, good_server) = fixture("json").await;
            let (bad_url, bad, bad_server) = fixture(mode).await;
            let s = Settings::default().patch(json!({"mcpServers":{"bad":{"type":"http","url":bad_url},"good":{"type":"http","url":good_url,"readOnly":true}}})).unwrap();
            let mut registry = Registry::discover(&s, dir.path(), &cancel, false).await;
            let status = registry.statuses.iter().find(|s| s.name == "bad").unwrap();
            assert_eq!(
                (status.status, status.error_code, status.tool_count),
                ("error", Some("MCP_PROTOCOL_ERROR"), 0),
                "{mode} was advertised to the provider"
            );
            assert_eq!(bad.deletes.load(Ordering::Relaxed), 1, "{mode}");
            let names = registry
                .descriptors()
                .iter()
                .map(|d| d["function"]["name"].as_str().unwrap())
                .collect::<Vec<_>>();
            let echo = function_name("good", "echo.tool");
            assert_eq!(
                names,
                [echo.clone(), function_name("good", "unsafe")],
                "{mode}"
            );
            let output = registry
                .execute(&echo, &json!({"text":"ok"}), "default", &cancel)
                .await;
            assert!(!output.is_error, "{mode} blocked the healthy server");
            registry.close().await;
            good_server.abort();
            bad_server.abort();
        }
        // Schemas that servers really emit, in any bundled draft, stay untouched.
        for mode in [
            r#"schema:{"type":"object"}"#,
            r#"schema:{"type":"object","properties":{},"required":[]}"#,
            r##"schema:{"$schema":"http://json-schema.org/draft-07/schema#","type":"object","properties":{"q":{"type":"string","pattern":"^(?!\\.)[a-z]+$","format":"email"},"n":{"type":["number","null"],"default":3}},"required":["q"],"additionalProperties":false}"##,
            r##"schema:{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","$defs":{"x":{"anyOf":[{"type":"string"},{"type":"null"}]}},"properties":{"a":{"$ref":"#/$defs/x"},"b":{"type":"array","items":{"type":"integer","minimum":0}},"c":{"enum":[1,"a",null]}},"title":"T","x-extra":[1]}"##,
            r#"schema:{"type":"object","properties":{"a":{"type":"number","minimum":0,"exclusiveMinimum":true,"nullable":true},"b":{"type":"array","items":[{"type":"string"}]}}}"#,
        ] {
            let (url, _, server) = fixture(mode).await;
            let mut registry =
                Registry::discover(&settings(&url), dir.path(), &cancel, false).await;
            assert_eq!(
                (registry.statuses[0].status, registry.statuses[0].error_code),
                ("ready", None),
                "{mode}"
            );
            assert_eq!(
                registry.descriptors()[0]["function"]["parameters"],
                serde_json::from_str::<Value>(mode.strip_prefix("schema:").unwrap()).unwrap(),
                "{mode}"
            );
            registry.close().await;
            server.abort();
        }
    }
    #[tokio::test]
    async fn version_negotiation_rejects_unknown_versions_and_http_redirects() {
        let dir = tempfile::tempdir().unwrap();
        let cancel = CancellationToken::new();
        for version in VERSIONS {
            let (url, _, server) = fixture(version).await;
            let mut registry =
                Registry::discover(&settings(&url), dir.path(), &cancel, false).await;
            assert_eq!(registry.statuses[0].status, "ready");
            registry.close().await;
            server.abort();
        }
        let (url, _, server) = fixture("version").await;
        let registry = Registry::discover(&settings(&url), dir.path(), &cancel, false).await;
        assert_eq!(
            registry.statuses[0].error_code,
            Some("MCP_VERSION_UNSUPPORTED")
        );
        server.abort();
        let (url, fixture, server) = fixture("json").await;
        let registry = Registry::discover(
            &settings(&url.replace("/mcp", "/redirect")),
            dir.path(),
            &cancel,
            false,
        )
        .await;
        assert_eq!(registry.statuses[0].error_code, Some("MCP_HTTP_ERROR"));
        assert!(fixture.requests.lock().unwrap().is_empty());
        server.abort();
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn stdio_oversized_lines_and_cancelled_processes_are_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let c = CancellationToken::new();
        let s=Settings::default().patch(json!({"mcpServers":{"large":{"type":"stdio","command":"/bin/sh","args":["-c","printf '%2097153s\n' x"],"timeoutMs":1000}}})).unwrap();
        let registry = Registry::discover(&s, dir.path(), &c, false).await;
        assert_eq!(registry.statuses[0].error_code, Some("MCP_OUTPUT_LIMIT"));
        let pidfile = dir.path().join("leader.pid");
        let script = format!("echo $$ > '{}'; sleep 60 & wait", pidfile.display());
        let s=Settings::default().patch(json!({"mcpServers":{"hang":{"type":"stdio","command":"/bin/sh","args":["-c",script]}}})).unwrap();
        let future = Registry::discover(&s, dir.path(), &c, false);
        tokio::pin!(future);
        tokio::select! { _=&mut future=>panic!("expected cancellation"),_=tokio::time::sleep(Duration::from_millis(50))=>c.cancel() };
        assert_eq!(future.await.statuses[0].error_code, Some("MCP_CANCELLED"));
        let pid: i32 = std::fs::read_to_string(pidfile)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        for _ in 0..100 {
            if unsafe { libc::kill(pid, 0) } != 0 {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("cancelled MCP process survived");
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn stdio_real_child_rpc_matching_environment_and_process_group_drop() {
        let dir = tempfile::tempdir().unwrap();
        let script = r#"printf 'DO_NOT_LOG_STDERR_SECRET' >&2
while IFS= read -r line; do
case "$line" in
*'"method":"initialize"'*) printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"fixture","version":"1"}}}' ;;
*'"method":"tools/list"'*) printf '%s\n' '{"jsonrpc":"2.0","method":"notifications/message","params":{"message":"DO_NOT_LOG"}}' '{"jsonrpc":"2.0","id":99,"result":{}}' '{"jsonrpc":"2.0","id":"server","method":"unknown"}' '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"echo","inputSchema":{"type":"object"}}]}}' ;;
*'"method":"tools/call"'*) if [ -n "${OPENAI_API_KEY+x}${CHATENGINE_PROVIDER_API_KEY+x}${OLLAMA_API_KEY+x}" ]; then result=leaked; else result=clean; fi; printf '{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"%s:%s"}]}}\n' "$result" "$MCP_EXPLICIT" ;;
esac
done"#;
        let s=Settings::default().patch(json!({"mcpServers":{"stdio":{"type":"stdio","command":"/bin/sh","args":["-c",script],"env":{"MCP_EXPLICIT":"explicit-value"},"readOnly":true}}})).unwrap();
        let c = CancellationToken::new();
        let mut registry = Registry::discover(&s, dir.path(), &c, false).await;
        assert_eq!(registry.statuses[0].status, "ready");
        let result = registry
            .execute(&function_name("stdio", "echo"), &json!({}), "plan", &c)
            .await;
        assert!(!result.is_error && result.content.contains("clean:explicit-value"));
        registry.close().await;
        let pidfile = dir.path().join("child.pid");
        let script = format!("sleep 60 & echo $! > '{}'; wait", pidfile.display());
        let config: McpConfig = serde_json::from_value(
            json!({"type":"stdio","command":"/bin/sh","args":["-c",script]}),
        )
        .unwrap();
        let child = StdioClient::spawn(&config, dir.path()).unwrap();
        let pid = tokio::time::timeout(Duration::from_secs(1), async {
            loop {
                if let Ok(text) = std::fs::read_to_string(&pidfile) {
                    if let Ok(pid) = text.trim().parse::<i32>() {
                        break pid;
                    }
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        drop(child);
        let mut dead = false;
        for _ in 0..100 {
            if unsafe { libc::kill(pid, 0) } != 0 {
                dead = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(dead, "MCP descendant survived client drop");
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn stdio_rpc_error_keeps_the_child_process_and_its_state() {
        let dir = tempfile::tempdir().unwrap();
        // The child counts successful calls, so a restarted or killed process is visible.
        let script = r#"calls=0
while IFS= read -r line; do
id=${line#*\"id\":}; id=${id%%,*}
case "$line" in
*'"method":"initialize"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"fixture","version":"1"}}}\n' "$id" ;;
*'"method":"tools/list"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"tools":[{"name":"echo","inputSchema":{"type":"object"}}]}}\n' "$id" ;;
*'"method":"tools/call"'*'"rpc-error"'*) printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32602,"message":"DO_NOT_EXPOSE_REMOTE_SECRET"}}\n' "$id" ;;
*'"method":"tools/call"'*) calls=$((calls+1)); printf '{"jsonrpc":"2.0","id":%s,"result":{"content":[{"type":"text","text":"STDIO_CALLS:%s"}]}}\n' "$id" "$calls" ;;
esac
done"#;
        let s=Settings::default().patch(json!({"mcpServers":{"stdio":{"type":"stdio","command":"/bin/sh","args":["-c",script],"readOnly":true,"timeoutMs":2000}}})).unwrap();
        let c = CancellationToken::new();
        let mut registry = Registry::discover(&s, dir.path(), &c, false).await;
        assert_eq!(registry.statuses[0].status, "ready");
        let name = function_name("stdio", "echo");
        let first = registry
            .execute(&name, &json!({"text":"ok"}), "plan", &c)
            .await;
        assert!(!first.is_error && first.content.contains("STDIO_CALLS:1"));
        let failed = registry
            .execute(&name, &json!({"text":"rpc-error"}), "plan", &c)
            .await;
        assert!(failed.is_error && failed.content.contains("MCP_RPC_ERROR"));
        assert!(!failed.content.contains("DO_NOT_EXPOSE"));
        let retried = registry
            .execute(&name, &json!({"text":"corrected"}), "plan", &c)
            .await;
        assert!(
            !retried.is_error && retried.content.contains("STDIO_CALLS:2"),
            "The corrected stdio call returned {}",
            retried.content
        );
        assert_eq!(registry.statuses[0].status, "ready");
        registry.close().await;
    }
}
