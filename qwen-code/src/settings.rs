use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::{self, Write},
    path::Path,
};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    #[serde(default = "default_provider")]
    pub provider: String,
    pub api_key: String,
    pub api_url: String,
    pub model: String,
    pub approval_mode: String,
    pub max_turns: u32,
    pub timeout_ms: u64,
    #[serde(default)]
    pub mcp_servers: BTreeMap<String, crate::mcp::McpConfig>,
}

/// First-startup failure shown to the operator; it names variables only, never values.
pub const ENDPOINT_REQUIRED: &str = "Provider endpoint missing: the environment supplies an API key or selects Ollama, so set OPENAI_BASE_URL (openai), OLLAMA_ENDPOINT (ollama), or CHATENGINE_API_URL. No endpoint is assumed for an imported credential.";

fn default_provider() -> String {
    "openai".into()
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            provider: default_provider(),
            api_key: String::new(),
            api_url: "https://dashscope.aliyuncs.com/compatible-mode/v1".into(),
            model: "qwen3-coder-plus".into(),
            approval_mode: "default".into(),
            max_turns: 30,
            timeout_ms: 300_000,
            mcp_servers: BTreeMap::new(),
        }
    }
}

impl Settings {
    /// Seed a new private settings file without mutating the server environment.
    /// A saved settings file always wins, including an intentionally cleared key.
    pub fn load_or_bootstrap(path: &Path, env_path: &Path) -> io::Result<Self> {
        Self::load_or_bootstrap_with(path, env_path, |key| std::env::var(key).ok())
    }

    fn load_or_bootstrap_with(
        path: &Path,
        env_path: &Path,
        process: impl Fn(&str) -> Option<String>,
    ) -> io::Result<Self> {
        if path.try_exists()? {
            return Self::load(path);
        }
        let mut values = match fs::read_to_string(env_path) {
            Ok(content) => parse_environment(&content),
            Err(error) if error.kind() == io::ErrorKind::NotFound => HashMap::new(),
            Err(_) => return Err(io::Error::other("Unable to read environment file")),
        };
        for key in [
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
        ] {
            if let Some(value) = process(key) {
                values.insert(key.to_owned(), value);
            }
        }
        let settings = Self::from_environment(&values).map_err(io::Error::other)?;
        atomic_json(path, &settings)?;
        Ok(settings)
    }

    fn from_environment(values: &HashMap<String, String>) -> Result<Self, &'static str> {
        let mut settings = Self::default();
        let ollama = values
            .get("LLM_PROVIDER")
            .is_some_and(|value| value.trim().eq_ignore_ascii_case("ollama"));
        settings.provider = if ollama { "ollama" } else { "openai" }.into();
        let key = if ollama {
            values.get("OLLAMA_API_KEY")
        } else {
            values.get("OPENAI_API_KEY")
        };
        let model = if ollama {
            values.get("OLLAMA_MODEL")
        } else {
            values.get("OPENAI_MODEL").or_else(|| values.get("MODEL"))
        };
        let url = if ollama {
            values.get("OLLAMA_ENDPOINT")
        } else {
            values.get("OPENAI_BASE_URL")
        };
        if let Some(value) = values.get("CHATENGINE_PROVIDER_API_KEY").or(key) {
            settings.api_key = value.clone();
        }
        if let Some(value) = values.get("CHATENGINE_MODEL").or(model) {
            settings.model = value.clone();
        }
        match values.get("CHATENGINE_API_URL").or(url) {
            Some(value) => settings.api_url = value.clone(),
            // The built-in endpoint is a placeholder for an unconfigured server. An imported
            // credential or a native Ollama selection must name its own destination.
            None if ollama || !settings.api_key.is_empty() => return Err(ENDPOINT_REQUIRED),
            None => {}
        }
        settings.validate()?;
        Ok(settings)
    }
    pub fn patch(&self, mut patch: Value) -> Result<Self, &'static str> {
        crate::mcp::restore_masks(
            &serde_json::to_value(self).expect("settings serialize"),
            &mut patch,
        )?;
        let object = patch.as_object().ok_or("Settings must be a JSON object.")?;
        let mut merged = serde_json::to_value(self).expect("settings serialize");
        for (key, value) in object {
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
        crate::mcp::validate(&self.mcp_servers)?;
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
        if self.api_url.chars().count() > 2048 {
            return Err("apiUrl must contain at most 2048 characters.");
        }
        if !["default", "auto-edit", "yolo", "plan"].contains(&self.approval_mode.as_str()) {
            return Err("Invalid approvalMode.");
        }
        if !(1..=100).contains(&self.max_turns) {
            return Err("maxTurns must be an integer from 1 to 100.");
        }
        if !(1000..=3_600_000).contains(&self.timeout_ms) {
            return Err("timeoutMs must be an integer from 1000 to 3600000.");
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
        Ok(())
    }

    pub fn public(&self, reveal: bool) -> Value {
        let mut output = serde_json::to_value(self).expect("settings serialize");
        output["apiKeySet"] = Value::Bool(!self.api_key.is_empty());
        if !reveal {
            output["apiKey"] = Value::String(String::new());
            crate::mcp::mask(&mut output);
        }
        output
    }

    pub fn load(path: &Path) -> io::Result<Self> {
        match fs::read(path) {
            Ok(content) => {
                let settings: Self = serde_json::from_slice(&content)
                    .map_err(|_| io::Error::other("Invalid settings file"))?;
                settings.validate().map_err(io::Error::other)?;
                private_file(path)?;
                Ok(settings)
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => Err(error),
        }
    }
}

/// Whether a bootstrap failure is the missing-endpoint case the operator fixes in the environment.
pub fn endpoint_required(error: &io::Error) -> bool {
    error
        .get_ref()
        .is_some_and(|cause| cause.to_string() == ENDPOINT_REQUIRED)
}

/// Literal .env subset matching Node's parseEnv: no shell execution or variable expansion.
fn parse_environment(content: &str) -> HashMap<String, String> {
    let mut values = HashMap::new();
    let mut lines = content.trim_start_matches('\u{feff}').split('\n');
    while let Some(line) = lines.next() {
        let mut assignment = line.trim_start();
        if let Some(rest) = assignment
            .strip_prefix("export")
            .filter(|rest| rest.starts_with(char::is_whitespace))
        {
            assignment = rest.trim_start();
        }
        let Some((key, value)) = assignment.split_once('=') else {
            continue;
        };
        let key = key.trim();
        let mut chars = key.chars();
        if !chars
            .next()
            .is_some_and(|character| character.is_ascii_alphabetic() || character == '_')
            || !chars.all(|character| character.is_ascii_alphanumeric() || character == '_')
        {
            continue;
        }
        let raw = value.trim_start();
        let quote = raw
            .chars()
            .next()
            .filter(|quote| ['\'', '"', '`'].contains(quote));
        let value = if let Some(quote) = quote {
            let mut remaining = raw[1..].to_owned();
            let end = loop {
                if let Some(end) = remaining.find(quote) {
                    break Some(end);
                }
                if let Some(line) = lines.next() {
                    remaining.push('\n');
                    remaining.push_str(line);
                } else {
                    break None;
                }
            };
            let Some(end) = end else {
                continue;
            };
            let value = remaining[..end].to_owned();
            if quote == '"' {
                value.replace("\\n", "\n").replace("\\r", "\r")
            } else {
                value
            }
        } else {
            raw.split('#').next().unwrap_or_default().trim().to_owned()
        };
        values.insert(key.to_owned(), value);
    }
    values
}

pub fn private_dir(path: &Path) -> io::Result<()> {
    fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub fn private_file(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

pub fn atomic_json(path: &Path, value: &impl Serialize) -> io::Result<()> {
    let temp = path.with_extension(format!("{}.tmp", Uuid::new_v4()));
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp)?;
        serde_json::to_writer_pretty(&mut file, value)?;
        file.write_all(b"\n")?;
        file.sync_all()?;
        fs::rename(&temp, path)?;
        // Windows cannot open a directory as a file, so only Unix flushes the rename itself.
        #[cfg(unix)]
        if let Some(parent) = path.parent() {
            fs::File::open(parent)?.sync_all()?;
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn settings_patch_retains_fields_and_rejects_unsafe_input() {
        let settings = Settings::default()
            .patch(json!({"apiKey":"sensitive-value"}))
            .unwrap();
        let updated = settings.patch(json!({"model":"other"})).unwrap();
        assert_eq!(updated.api_key, "sensitive-value");
        assert_eq!(updated.public(false)["apiKey"], "");
        assert_eq!(updated.public(true)["apiKey"], "sensitive-value");
        assert_eq!(updated.public(false)["apiKeySet"], true);
        for bad in [
            json!({"unknown":1}),
            json!({"maxTurns":0}),
            json!({"maxTurns":1.5}),
            json!({"timeoutMs":999}),
            json!({"apiUrl":"https://user:secret@host/"}),
            json!({"apiUrl":"https://host/?key=secret"}),
            json!({"apiUrl":"file:///tmp"}),
            json!({"apiKey":null}),
            json!({"approvalMode":"unsafe"}),
        ] {
            assert!(settings.patch(bad).is_err());
        }
        assert_eq!(
            updated.patch(json!({"apiKey":""})).unwrap().public(false)["apiKeySet"],
            false
        );
    }

    #[test]
    fn settings_are_atomically_persisted_with_private_permissions() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("settings.json");
        atomic_json(&path, &Settings::default()).unwrap();
        assert_eq!(Settings::load(&path).unwrap().model, "qwen3-coder-plus");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
    }

    #[test]
    fn settings_validate_controls_and_unicode_boundaries() {
        let settings = Settings::default();
        for field in ["apiKey", "model"] {
            for control in ['\r', '\n', '\0'] {
                assert!(
                    settings
                        .patch(json!({field:format!("before{control}after")}))
                        .is_err()
                );
            }
        }
        assert!(
            settings
                .patch(json!({"model":"가".repeat(200),"apiKey":"🔑".repeat(8192)}))
                .is_ok()
        );
        assert!(settings.patch(json!({"model":"가".repeat(201)})).is_err());
        assert!(settings.patch(json!({"apiKey":"🔑".repeat(8193)})).is_err());
        let base = "https://example.com/";
        assert!(
            settings
                .patch(json!({"apiUrl":format!("{base}{}","a".repeat(2048-base.len()))}))
                .is_ok()
        );
        assert!(
            settings
                .patch(json!({"apiUrl":format!("{base}{}","a".repeat(2049-base.len()))}))
                .is_err()
        );
        assert!(
            settings
                .patch(json!({"maxTurns":100,"timeoutMs":3_600_000}))
                .is_ok()
        );
        assert!(settings.patch(json!({"maxTurns":101})).is_err());
        assert!(settings.patch(json!({"timeoutMs":3_600_001})).is_err());
    }

    #[test]
    fn bootstrap_provider_mapping_and_generic_overrides() {
        let values: HashMap<String, String> = [
            ("LLM_PROVIDER", "ollama"),
            ("OLLAMA_API_KEY", "synthetic-ollama"),
            ("OLLAMA_MODEL", "local-model"),
            ("OLLAMA_ENDPOINT", "http://127.0.0.1:11434/v1"),
            ("OPENAI_API_KEY", "unused"),
        ]
        .into_iter()
        .map(|(key, value)| (key.into(), value.into()))
        .collect();
        let settings = Settings::from_environment(&values).unwrap();
        assert_eq!(settings.api_key, "synthetic-ollama");
        assert_eq!(settings.provider, "ollama");
        assert_eq!(settings.model, "local-model");
        assert_eq!(settings.api_url, "http://127.0.0.1:11434/v1");
        let mut overrides = values;
        overrides.insert("CHATENGINE_MODEL".into(), "override-model".into());
        overrides.insert("CHATENGINE_PROVIDER_API_KEY".into(), "".into());
        assert_eq!(
            Settings::from_environment(&overrides).unwrap().model,
            "override-model"
        );
        assert_eq!(Settings::from_environment(&overrides).unwrap().api_key, "");
        let generic: HashMap<String, String> = [
            ("OPENAI_API_KEY", "synthetic-openai"),
            ("MODEL", "fallback-model"),
            ("OPENAI_BASE_URL", "https://api.example.com/v1"),
        ]
        .into_iter()
        .map(|(key, value)| (key.into(), value.into()))
        .collect();
        assert_eq!(
            Settings::from_environment(&generic).unwrap().model,
            "fallback-model"
        );
        assert_eq!(
            Settings::from_environment(&generic).unwrap().provider,
            "openai"
        );
    }

    #[test]
    fn provider_is_public_validated_and_defaults_for_saved_settings() {
        let settings = Settings::default();
        assert_eq!(settings.public(false)["provider"], "openai");
        assert_eq!(
            settings
                .patch(json!({"provider":"ollama"}))
                .unwrap()
                .provider,
            "ollama"
        );
        assert!(settings.patch(json!({"provider":"unsupported"})).is_err());
        assert!(settings.patch(json!({"provider":null})).is_err());
        let mut old = serde_json::to_value(settings).unwrap();
        old.as_object_mut().unwrap().remove("provider");
        assert_eq!(
            serde_json::from_value::<Settings>(old).unwrap().provider,
            "openai"
        );
    }

    #[test]
    fn saved_settings_skip_environment_file_even_when_cleared() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("settings.json");
        let env_path = directory.path().join("never-read.env");
        fs::write(&env_path, "this=\"invalid-unclosed").unwrap();
        atomic_json(&path, &Settings::default()).unwrap();
        assert_eq!(
            Settings::load_or_bootstrap(&path, &env_path)
                .unwrap()
                .api_key,
            ""
        );
    }

    fn environment(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect()
    }

    #[test]
    fn bootstrap_never_pairs_an_imported_key_with_the_builtin_endpoint() {
        let builtin = Settings::default().api_url;
        for pairs in [
            &[
                ("OPENAI_API_KEY", "synthetic-openai"),
                ("OPENAI_MODEL", "gpt-4.1-mini"),
            ][..],
            &[
                ("LLM_PROVIDER", "ollama"),
                ("OLLAMA_API_KEY", "synthetic-ollama"),
                ("OLLAMA_MODEL", "local-model"),
            ],
            &[("CHATENGINE_PROVIDER_API_KEY", "synthetic-generic")],
            // The other provider's endpoint variable is never applied, so it cannot count.
            &[
                ("OPENAI_API_KEY", "synthetic-openai"),
                ("OLLAMA_ENDPOINT", "http://127.0.0.1:11434"),
            ],
            &[
                ("LLM_PROVIDER", "ollama"),
                ("OLLAMA_API_KEY", "synthetic-ollama"),
                ("OPENAI_BASE_URL", "https://api.openai.com/v1"),
            ],
            // Native Ollama can never be served by the built-in OpenAI-compatible endpoint.
            &[("LLM_PROVIDER", "ollama"), ("OLLAMA_MODEL", "local-model")],
        ] {
            let outcome = Settings::from_environment(&environment(pairs))
                .map(|settings| (settings.provider, settings.api_url));
            assert_eq!(
                outcome,
                Err(ENDPOINT_REQUIRED),
                "{pairs:?} (built-in endpoint: {builtin})"
            );
        }
    }

    #[test]
    fn bootstrap_keeps_supported_endpoint_and_unconfigured_cases() {
        let builtin = Settings::default().api_url;
        let unconfigured = Settings::from_environment(&HashMap::new()).unwrap();
        assert_eq!(unconfigured.api_url, builtin);
        assert_eq!(unconfigured.api_key, "");
        // A blank or cleared key imports no credential, so the placeholder endpoint stays.
        for pairs in [
            &[("OPENAI_API_KEY", ""), ("OPENAI_MODEL", "gpt-4.1-mini")][..],
            &[
                ("OPENAI_API_KEY", "synthetic-openai"),
                ("CHATENGINE_PROVIDER_API_KEY", ""),
            ],
        ] {
            let settings = Settings::from_environment(&environment(pairs)).unwrap();
            assert_eq!(settings.api_url, builtin);
            assert_eq!(settings.api_key, "");
        }
        for (pairs, expected) in [
            (
                &[
                    ("OPENAI_API_KEY", "synthetic-openai"),
                    ("OPENAI_BASE_URL", "https://api.openai.com/v1"),
                ][..],
                "https://api.openai.com/v1",
            ),
            (
                &[
                    ("OPENAI_API_KEY", "synthetic-openai"),
                    ("CHATENGINE_API_URL", "https://gateway.example.com/v1"),
                ],
                "https://gateway.example.com/v1",
            ),
            (
                &[
                    ("LLM_PROVIDER", "ollama"),
                    ("OLLAMA_ENDPOINT", "http://127.0.0.1:11434"),
                ],
                "http://127.0.0.1:11434",
            ),
            (
                &[
                    ("LLM_PROVIDER", "ollama"),
                    ("OLLAMA_API_KEY", "synthetic-ollama"),
                    ("CHATENGINE_API_URL", "https://ollama.example.com"),
                ],
                "https://ollama.example.com",
            ),
        ] {
            assert_eq!(
                Settings::from_environment(&environment(pairs))
                    .unwrap()
                    .api_url,
                expected
            );
        }
    }

    #[test]
    fn bootstrap_without_endpoint_fails_before_saving_settings() {
        let directory = tempfile::tempdir().unwrap();
        let env_path = directory.path().join("partial.env");
        fs::write(
            &env_path,
            "OPENAI_API_KEY=synthetic-file-key\nOPENAI_MODEL=gpt-4.1-mini\n",
        )
        .unwrap();
        let from_file = directory.path().join("from-file.json");
        let outcome = Settings::load_or_bootstrap_with(&from_file, &env_path, |_| None)
            .map(|settings| settings.api_url)
            .map_err(|error| endpoint_required(&error));
        assert_eq!(outcome, Err(true));
        assert!(!from_file.exists());

        // A key exported in the shell reaches the same import without any .env file.
        let from_process = directory.path().join("from-process.json");
        let outcome = Settings::load_or_bootstrap_with(
            &from_process,
            &directory.path().join("missing.env"),
            |key| (key == "OPENAI_API_KEY").then(|| "synthetic-process-key".to_owned()),
        )
        .map(|settings| settings.api_url)
        .map_err(|error| endpoint_required(&error));
        assert_eq!(outcome, Err(true));
        assert!(!from_process.exists());
        // Other bootstrap failures keep the generic startup message.
        assert!(!endpoint_required(&io::Error::other(
            "apiUrl must be an absolute HTTP or HTTPS URL."
        )));
        assert!(!endpoint_required(&io::Error::from(
            io::ErrorKind::PermissionDenied
        )));

        // The process environment may supply the endpoint the file omits.
        let completed = directory.path().join("completed.json");
        let settings = Settings::load_or_bootstrap_with(&completed, &env_path, |key| {
            (key == "OPENAI_BASE_URL").then(|| "https://api.openai.com/v1".to_owned())
        })
        .unwrap();
        assert_eq!(settings.api_key, "synthetic-file-key");
        assert_eq!(settings.api_url, "https://api.openai.com/v1");
        assert_eq!(
            Settings::load(&completed).unwrap().api_url,
            "https://api.openai.com/v1"
        );
    }

    #[test]
    fn environment_parser_is_literal_and_supports_quotes_comments_and_empty_values() {
        let parsed = parse_environment(
            "export LLM_PROVIDER = ollama # selected\nOLLAMA_API_KEY='key#with$dollar'\nOLLAMA_MODEL= model-name # comment\nCHATENGINE_MODEL=\"literal$VAR${OTHER}\"\nEMPTY=\nBACKTICK=`literal#text`\nMULTILINE=\"first\nsecond\"\nESCAPES=\"first\\nsecond\\rthird\"\ninvalid line\n1BAD=skip\n",
        );
        assert_eq!(parsed["LLM_PROVIDER"], "ollama");
        assert_eq!(parsed["OLLAMA_API_KEY"], "key#with$dollar");
        assert_eq!(parsed["OLLAMA_MODEL"], "model-name");
        assert_eq!(parsed["CHATENGINE_MODEL"], "literal$VAR${OTHER}");
        assert_eq!(parsed["EMPTY"], "");
        assert_eq!(parsed["BACKTICK"], "literal#text");
        assert_eq!(parsed["MULTILINE"], "first\nsecond");
        assert_eq!(parsed["ESCAPES"], "first\nsecond\rthird");
        assert!(!parsed.contains_key("1BAD"));
    }
}
