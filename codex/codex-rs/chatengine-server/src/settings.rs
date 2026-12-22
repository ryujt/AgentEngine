//! Console-facing settings (same fields as qwen-code) and their translation into a
//! Codex `config.toml`. The API key never enters the config file: the gateway passes it
//! as `experimental_bearer_token` in the private (0600) config.toml inside the private
//! (0700) data directory, so it never enters the process environment that tools inherit.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{self, Write};
use std::path::Path;

pub const MASK: &str = "********";
pub const PROVIDER_ID: &str = "chatengine";
pub const ENDPOINT_REQUIRED: &str = "Provider endpoint missing: set OPENAI_BASE_URL (openai), OLLAMA_ENDPOINT (ollama), or CHATENGINE_API_URL.";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub provider: String,
    pub api_key: String,
    pub api_url: String,
    pub model: String,
    pub approval_mode: String,
    pub max_turns: u32,
    pub timeout_ms: u64,
    #[serde(default)]
    pub mcp_servers: BTreeMap<String, Value>,
    /// Codex `web_search` mode: disabled | cached | live.
    #[serde(default = "default_web_search")]
    pub web_search: String,
    /// Codex `[features]` toggles (see experimentalFeature/list).
    #[serde(default)]
    pub features: BTreeMap<String, bool>,
    /// Any further Codex config.toml keys (JSON form), e.g. memories, agents, skills,
    /// shell_environment_policy. `model_provider(s)` are managed by the server.
    #[serde(default)]
    pub extra_config: serde_json::Map<String, Value>,
}

fn default_web_search() -> String {
    "disabled".into()
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            provider: "openai".into(),
            api_key: String::new(),
            api_url: "https://api.openai.com/v1".into(),
            model: "gpt-5".into(),
            approval_mode: "default".into(),
            max_turns: 30,
            timeout_ms: 300_000,
            mcp_servers: BTreeMap::new(),
            web_search: default_web_search(),
            features: BTreeMap::new(),
            extra_config: serde_json::Map::new(),
        }
    }
}

const ENV_KEYS: [&str; 11] = [
    "LLM_PROVIDER",
    "OLLAMA_API_KEY",
    "OLLAMA_MODEL",
    "OLLAMA_ENDPOINT",
    "OPENAI_API_KEY",
    "OPENAI_MODEL",
    "MODEL",
    "OPENAI_BASE_URL",
    "CHATENGINE_PROVIDER_API_KEY",
    "CHATENGINE_MODEL",
    "CHATENGINE_API_URL",
];

impl Settings {
    /// A saved settings file always wins; otherwise seed one from `.env` and the process
    /// environment (process values override the file).
    pub fn load_or_bootstrap_with(
        path: &Path,
        env_path: &Path,
        process: impl Fn(&str) -> Option<String>,
    ) -> io::Result<Self> {
        if path.try_exists()? {
            let settings: Self = serde_json::from_slice(&fs::read(path)?)
                .map_err(|_| io::Error::other("Invalid settings file"))?;
            settings.validate().map_err(io::Error::other)?;
            return Ok(settings);
        }
        let mut values = match fs::read_to_string(env_path) {
            Ok(content) => parse_environment(&content),
            Err(error) if error.kind() == io::ErrorKind::NotFound => HashMap::new(),
            Err(_) => return Err(io::Error::other("Unable to read environment file")),
        };
        for key in ENV_KEYS {
            if let Some(value) = process(key).filter(|value| !value.is_empty()) {
                values.insert(key.to_owned(), value);
            }
        }
        let settings = Self::from_environment(&values).map_err(io::Error::other)?;
        atomic_write(path, &serde_json::to_vec_pretty(&settings)?)?;
        Ok(settings)
    }

    pub fn from_environment(values: &HashMap<String, String>) -> Result<Self, &'static str> {
        let mut settings = Self::default();
        let get = |key: &str| values.get(key).filter(|value| !value.is_empty());
        let ollama = get("LLM_PROVIDER").is_some_and(|v| v.trim().eq_ignore_ascii_case("ollama"));
        settings.provider = if ollama { "ollama" } else { "openai" }.into();
        let (key, model, url) = if ollama {
            (get("OLLAMA_API_KEY"), get("OLLAMA_MODEL"), get("OLLAMA_ENDPOINT"))
        } else {
            (
                get("OPENAI_API_KEY"),
                get("OPENAI_MODEL").or_else(|| get("MODEL")),
                get("OPENAI_BASE_URL"),
            )
        };
        if let Some(value) = get("CHATENGINE_PROVIDER_API_KEY").or(key) {
            settings.api_key = value.clone();
        }
        if let Some(value) = get("CHATENGINE_MODEL").or(model) {
            settings.model = value.clone();
        }
        match get("CHATENGINE_API_URL").or(url) {
            Some(value) => settings.api_url = value.clone(),
            None if ollama => return Err(ENDPOINT_REQUIRED),
            None => {}
        }
        settings.validate()?;
        Ok(settings)
    }

    pub fn patch(&self, mut patch: Value) -> Result<Self, &'static str> {
        let object = patch.as_object_mut().ok_or("Settings must be a JSON object.")?;
        if let Some(servers) = object.get_mut("mcpServers") {
            restore_masks(&self.mcp_servers, servers);
        }
        let mut merged = serde_json::to_value(self).expect("settings serialize");
        for (key, value) in object.iter() {
            if merged.get(key).is_none() {
                return Err("Unknown settings field.");
            }
            merged[key] = value.clone();
        }
        let candidate: Self =
            serde_json::from_value(merged).map_err(|_| "Invalid settings field type.")?;
        candidate.validate()?;
        Ok(candidate)
    }

    pub fn validate(&self) -> Result<(), &'static str> {
        if !["openai", "ollama"].contains(&self.provider.as_str()) {
            return Err("provider must be openai or ollama.");
        }
        if self.api_key.chars().count() > 8192 || self.api_key.contains(['\r', '\n', '\0']) {
            return Err("apiKey must contain at most 8192 characters without CR, LF, or NUL.");
        }
        if self.model.trim().is_empty()
            || self.model.chars().count() > 200
            || self.model.contains(['\r', '\n', '\0'])
        {
            return Err("model must contain 1 to 200 characters without CR, LF, or NUL.");
        }
        if !APPROVAL_MODES.contains(&self.approval_mode.as_str()) {
            return Err("Invalid approvalMode.");
        }
        if !(1..=100).contains(&self.max_turns) {
            return Err("maxTurns must be an integer from 1 to 100.");
        }
        if !(1000..=3_600_000).contains(&self.timeout_ms) {
            return Err("timeoutMs must be an integer from 1000 to 3600000.");
        }
        if self.api_url.chars().count() > 2048 {
            return Err("apiUrl must contain at most 2048 characters.");
        }
        let parsed = url::Url::parse(&self.api_url)
            .map_err(|_| "apiUrl must be an absolute HTTP or HTTPS URL.")?;
        if !["http", "https"].contains(&parsed.scheme())
            || parsed.host_str().is_none()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.query().is_some()
            || parsed.fragment().is_some()
        {
            return Err("apiUrl must use HTTP or HTTPS without credentials, query, or fragment.");
        }
        if !["disabled", "cached", "live"].contains(&self.web_search.as_str()) {
            return Err("webSearch must be disabled, cached or live.");
        }
        if self.features.len() > 128 || self.features.keys().any(|k| k.is_empty() || k.len() > 128) {
            return Err("features must map at most 128 names to booleans.");
        }
        if self.extra_config.keys().any(|k| MANAGED_KEYS.contains(&k.as_str())) {
            return Err("extraConfig cannot set model_provider, model_providers, model, approval_policy, sandbox_mode, web_search, features or mcp_servers; use the dedicated fields.");
        }
        if serde_json::to_vec(&self.extra_config).map(|v| v.len()).unwrap_or(usize::MAX) > 65_536 {
            return Err("extraConfig must be at most 64 KiB.");
        }
        if toml::Value::try_from(&self.extra_config).is_err() {
            return Err("extraConfig must be representable as TOML (no null values).");
        }
        validate_mcp(&self.mcp_servers)
    }

    /// The GET representation: the key is blanked (`apiKeySet` tells whether one exists)
    /// and MCP env/header values are masked, exactly like qwen-code.
    pub fn public(&self, reveal: bool) -> Value {
        let mut output = serde_json::to_value(self).expect("settings serialize");
        output["apiKeySet"] = Value::Bool(!self.api_key.is_empty());
        if !reveal {
            output["apiKey"] = Value::String(String::new());
            if let Some(servers) = output["mcpServers"].as_object_mut() {
                for server in servers.values_mut() {
                    mask_server(server);
                }
            }
        }
        output
    }

    /// Responses API base URL. Codex only speaks `wire_api = "responses"`, so an Ollama
    /// endpoint must point at its OpenAI-compatible `/v1` root.
    pub fn base_url(&self) -> String {
        let mut url = self.api_url.trim_end_matches('/').to_owned();
        if self.provider == "ollama" {
            // api.ollama.com answers POST with a 301 to ollama.com, which HTTP clients
            // replay as GET. Use the canonical host directly.
            if let Some(rest) = url.strip_prefix("https://api.ollama.com") {
                url = format!("https://ollama.com{rest}");
            }
            if !url.ends_with("/v1") {
                url.push_str("/v1");
            }
        }
        url
    }
}

pub const APPROVAL_MODES: [&str; 6] = ["default", "auto-edit", "yolo", "plan", "on-request", "never"];
const MANAGED_KEYS: [&str; 8] = [
    "model_provider", "model_providers", "model", "approval_policy", "sandbox_mode", "web_search", "features", "mcp_servers",
];

/// Codex approval policy and sandbox mode for a console approvalMode.
/// The server runs agents autonomously by default (`never`): it writes and runs code
/// itself. `on-request` (or `plan`) restores interactive approvals.
/// `sandbox_override` (CHATENGINE_CODEX_SANDBOX) replaces the sandbox, e.g. inside Docker
/// where the container is the boundary. Without a working sandbox, the read-only `plan`
/// mode falls back to `on-request`.
pub fn policy(approval_mode: &str, sandbox_override: Option<&str>) -> (&'static str, String) {
    // Codex removed `untrusted`; `on-request` is the strictest interactive policy.
    let (approval, sandbox) = match approval_mode {
        "on-request" => ("on-request", "workspace-write"),
        "yolo" => ("never", "danger-full-access"),
        "plan" => ("never", "read-only"),
        _ => ("never", "workspace-write"),
    };
    match sandbox_override {
        Some(forced) if forced != sandbox => {
            let approval = if approval_mode == "plan" { "on-request" } else { approval };
            (approval, forced.to_owned())
        }
        _ => (approval, sandbox.to_owned()),
    }
}

/// Render `$CODEX_HOME/config.toml`. Contains no secret.
pub fn codex_config(settings: &Settings, sandbox_override: Option<&str>) -> String {
    let (approval, sandbox) = policy(&settings.approval_mode, sandbox_override);
    let mut provider = toml::Table::new();
    provider.insert("name".into(), "ChatEngine".into());
    provider.insert("base_url".into(), settings.base_url().into());
    provider.insert("wire_api".into(), "responses".into());
    if !settings.api_key.is_empty() {
        provider.insert("experimental_bearer_token".into(), settings.api_key.clone().into());
    }
    let mut providers = toml::Table::new();
    providers.insert(PROVIDER_ID.into(), provider.into());
    let mut root: toml::Table = toml::Value::try_from(&settings.extra_config)
        .ok()
        .and_then(|v| v.as_table().cloned())
        .unwrap_or_default();
    root.insert("model".into(), settings.model.clone().into());
    root.insert("model_provider".into(), PROVIDER_ID.into());
    root.insert("approval_policy".into(), approval.into());
    root.insert("sandbox_mode".into(), sandbox.into());
    root.insert("check_for_update_on_startup".into(), false.into());
    root.insert("web_search".into(), settings.web_search.clone().into());
    if !settings.features.is_empty() {
        let features: toml::Table = settings.features.iter().map(|(k, v)| (k.clone(), (*v).into())).collect();
        root.insert("features".into(), features.into());
    }
    // Agents may install packages and call APIs: allow network in workspace-write unless
    // extraConfig says otherwise.
    if !root.contains_key("sandbox_workspace_write") {
        let mut write = toml::Table::new();
        write.insert("network_access".into(), true.into());
        root.insert("sandbox_workspace_write".into(), write.into());
    }
    root.insert("model_providers".into(), providers.into());
    let mut servers = toml::Table::new();
    for (name, server) in &settings.mcp_servers {
        let mut table = toml::Table::new();
        if let Some(command) = server["command"].as_str() {
            table.insert("command".into(), command.into());
            let args: Vec<toml::Value> = server["args"]
                .as_array()
                .map(|a| a.iter().filter_map(Value::as_str).map(Into::into).collect())
                .unwrap_or_default();
            table.insert("args".into(), args.into());
            if let Some(env) = string_map(&server["env"]) {
                table.insert("env".into(), env.into());
            }
        } else if let Some(url) = server["url"].as_str() {
            table.insert("url".into(), url.into());
            if let Some(headers) = string_map(&server["headers"]) {
                table.insert("http_headers".into(), headers.into());
            }
        }
        servers.insert(name.clone(), table.into());
    }
    if !servers.is_empty() {
        root.insert("mcp_servers".into(), servers.into());
    }
    toml::to_string(&root).expect("config serializes")
}

fn string_map(value: &Value) -> Option<toml::Table> {
    let object = value.as_object()?;
    Some(
        object
            .iter()
            .filter_map(|(k, v)| Some((k.clone(), toml::Value::from(v.as_str()?))))
            .collect(),
    )
}

fn validate_mcp(servers: &BTreeMap<String, Value>) -> Result<(), &'static str> {
    const INVALID: &str = "mcpServers entries need command (+args, env) or url (+headers) with string values.";
    if servers.len() > 16 {
        return Err("At most 16 MCP servers are allowed.");
    }
    let strings = |value: &Value| {
        value.is_null()
            || value
                .as_object()
                .is_some_and(|o| o.len() <= 64 && o.values().all(Value::is_string))
    };
    for (name, server) in servers {
        if name.is_empty()
            || name.len() > 64
            || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            return Err("MCP server names must use 1 to 64 letters, digits, _ or -.");
        }
        let object = server.as_object().ok_or(INVALID)?;
        if object
            .keys()
            .any(|k| !["command", "args", "env", "url", "headers"].contains(&k.as_str()))
        {
            return Err(INVALID);
        }
        let command = server["command"].as_str().is_some_and(|c| !c.trim().is_empty());
        let url = server["url"]
            .as_str()
            .and_then(|u| url::Url::parse(u).ok())
            .is_some_and(|u| ["http", "https"].contains(&u.scheme()));
        let args = server["args"].is_null()
            || server["args"].as_array().is_some_and(|a| a.len() <= 64 && a.iter().all(Value::is_string));
        if command == url || !args || !strings(&server["env"]) || !strings(&server["headers"]) {
            return Err(INVALID);
        }
    }
    Ok(())
}

fn mask_server(server: &mut Value) {
    for field in ["env", "headers"] {
        if let Some(values) = server[field].as_object_mut() {
            for value in values.values_mut() {
                *value = json!(MASK);
            }
        }
    }
}

/// A PATCH echoing a masked GET keeps the stored secret for that server/field/key.
fn restore_masks(current: &BTreeMap<String, Value>, patch: &mut Value) {
    let Some(servers) = patch.as_object_mut() else { return };
    for (name, server) in servers {
        for field in ["env", "headers"] {
            if let Some(values) = server.get_mut(field).and_then(Value::as_object_mut) {
                for (key, value) in values.iter_mut() {
                    if value == MASK {
                        if let Some(stored) = current.get(name).map(|s| &s[field][key]).filter(|v| v.is_string()) {
                            *value = stored.clone();
                        }
                    }
                }
            }
        }
    }
}

pub fn parse_environment(content: &str) -> HashMap<String, String> {
    content
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                return None;
            }
            let line = line.strip_prefix("export ").unwrap_or(line);
            let (key, value) = line.split_once('=')?;
            let value = value.trim();
            let value = value
                .strip_prefix('"')
                .and_then(|v| v.strip_suffix('"'))
                .or_else(|| value.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')))
                .unwrap_or(value);
            Some((key.trim().to_owned(), value.to_owned()))
        })
        .collect()
}

/// Write a private (0600) file atomically inside a private (0700) directory.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let dir = path.parent().ok_or_else(|| io::Error::other("no parent"))?;
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    let temporary = dir.join(format!(".{}.tmp", uuid::Uuid::new_v4()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let result = (|| {
        let mut file = options.open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temporary, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn public_masks_key_and_mcp_secrets() {
        let settings = Settings::default()
            .patch(json!({"apiKey":"sensitive","mcpServers":{"s":{"command":"x","env":{"TOKEN":"t"}}}}))
            .unwrap();
        let public = settings.public(false);
        assert_eq!(public["apiKey"], "");
        assert_eq!(public["apiKeySet"], true);
        assert_eq!(public["mcpServers"]["s"]["env"]["TOKEN"], MASK);
        assert!(!public.to_string().contains("sensitive"));
        assert_eq!(settings.public(true)["apiKey"], "sensitive");
        let cleared = settings.patch(json!({"apiKey":""})).unwrap();
        assert_eq!(cleared.public(false)["apiKeySet"], false);
    }

    #[test]
    fn masked_echo_keeps_stored_secret() {
        let settings = Settings::default()
            .patch(json!({"mcpServers":{"s":{"command":"x","env":{"TOKEN":"t"}}}}))
            .unwrap();
        let echoed = settings.public(false)["mcpServers"].clone();
        let saved = settings.patch(json!({"mcpServers":echoed})).unwrap();
        assert_eq!(saved.mcp_servers["s"]["env"]["TOKEN"], "t");
    }

    #[test]
    fn patch_rejects_invalid_values() {
        let settings = Settings::default();
        assert!(settings.patch(json!({"unknown":1})).is_err());
        assert!(settings.patch(json!({"provider":"other"})).is_err());
        assert!(settings.patch(json!({"approvalMode":"x"})).is_err());
        assert!(settings.patch(json!({"apiUrl":"https://u:p@h/v1"})).is_err());
        assert!(settings.patch(json!({"maxTurns":0})).is_err());
        assert!(settings.patch(json!({"mcpServers":{"bad name":{"command":"x"}}})).is_err());
        assert!(settings.patch(json!({"mcpServers":{"s":{"command":"x","url":"http://h"}}})).is_err());
        assert!(settings.patch(json!({"webSearch":"always"})).is_err());
        assert!(settings.patch(json!({"extraConfig":{"model_providers":{}}})).is_err());
        assert!(settings.patch(json!({"extraConfig":{"x":null}})).is_err());
        let extra = settings
            .patch(json!({"webSearch":"live","features":{"memories":true},"extraConfig":{"memories":{"use_memories":true}}}))
            .unwrap();
        let parsed: toml::Table = codex_config(&extra, None).parse().unwrap();
        assert_eq!(parsed["features"]["memories"].as_bool(), Some(true));
        assert_eq!(parsed["memories"]["use_memories"].as_bool(), Some(true));
        assert_eq!(parsed["web_search"].as_str(), Some("live"));
    }

    #[test]
    fn environment_uses_qwen_variable_names() {
        let s = Settings::from_environment(&env(&[
            ("LLM_PROVIDER", "ollama"),
            ("OLLAMA_API_KEY", "k"),
            ("OLLAMA_MODEL", "m"),
            ("OLLAMA_ENDPOINT", "https://api.ollama.com"),
            ("OPENAI_API_KEY", "unused"),
        ]))
        .unwrap();
        assert_eq!((s.provider.as_str(), s.api_key.as_str(), s.model.as_str()), ("ollama", "k", "m"));
        assert_eq!(s.base_url(), "https://ollama.com/v1");
        let s = Settings::from_environment(&env(&[
            ("OPENAI_API_KEY", "o"),
            ("OPENAI_BASE_URL", "https://api.example.com/v1/"),
        ]))
        .unwrap();
        assert_eq!(s.provider, "openai");
        assert_eq!(s.base_url(), "https://api.example.com/v1");
        assert!(Settings::from_environment(&env(&[("LLM_PROVIDER", "ollama")])).is_err());
    }

    #[test]
    fn bootstrap_writes_private_file_and_saved_file_wins() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("data/settings.json");
        let env_path = dir.path().join(".env");
        fs::write(&env_path, "LLM_PROVIDER=ollama\nOLLAMA_ENDPOINT=http://h:11434\nOLLAMA_MODEL=a\n").unwrap();
        let first = Settings::load_or_bootstrap_with(&path, &env_path, |k| {
            (k == "OLLAMA_MODEL").then(|| "b".to_owned())
        })
        .unwrap();
        assert_eq!(first.model, "b");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        fs::write(&env_path, "OLLAMA_MODEL=c\n").unwrap();
        let again = Settings::load_or_bootstrap_with(&path, &env_path, |_| None).unwrap();
        assert_eq!(again, first);
    }

    #[test]
    fn config_carries_key_only_as_bearer_and_maps_policy() {
        let settings = Settings::from_environment(&env(&[
            ("LLM_PROVIDER", "ollama"),
            ("OLLAMA_API_KEY", "top-secret"),
            ("OLLAMA_MODEL", "gpt-oss:120b-cloud"),
            ("OLLAMA_ENDPOINT", "http://127.0.0.1:11434"),
        ]))
        .unwrap();
        let text = codex_config(&settings, None);
        let parsed: toml::Table = text.parse().unwrap();
        assert_eq!(parsed["model_provider"].as_str(), Some(PROVIDER_ID));
        assert_eq!(parsed["approval_policy"].as_str(), Some("never"));
        assert_eq!(parsed["sandbox_workspace_write"]["network_access"].as_bool(), Some(true));
        assert_eq!(parsed["web_search"].as_str(), Some("disabled"));
        let provider = &parsed["model_providers"][PROVIDER_ID];
        assert_eq!(provider["base_url"].as_str(), Some("http://127.0.0.1:11434/v1"));
        assert_eq!(provider["wire_api"].as_str(), Some("responses"));
        assert_eq!(provider["experimental_bearer_token"].as_str(), Some("top-secret"));
        assert!(provider.get("env_key").is_none());
        assert_eq!(policy("on-request", None), ("on-request", "workspace-write".into()));
        assert_eq!(policy("plan", None), ("never", "read-only".into()));
        assert_eq!(policy("plan", Some("danger-full-access")), ("on-request", "danger-full-access".into()));
        assert_eq!(policy("yolo", Some("danger-full-access")), ("never", "danger-full-access".into()));
    }
}
