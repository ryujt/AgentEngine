//! Generic application request settings. Values are immutable for one execution,
//! never persisted as global settings, and never included in diagnostic records.
use crate::settings::Settings;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
pub const CHAT_BODY_LIMIT: usize = 16 * 1024 * 1024;
#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RequestOptions {
    pub system_prompt: Option<String>,
    #[serde(default)]
    pub skill_catalog: bool,
    #[serde(default)]
    pub isolate_platform_context: bool,
    pub reasoning_effort: Option<String>,
    pub max_output_tokens: Option<u32>,
    pub allowed_tools: Option<Vec<String>>,
    pub required_tool_calls: Option<RequiredToolCalls>,
    pub response_schema: Option<Value>,
    #[serde(default)]
    pub markdown_document: bool,
    #[serde(skip)]
    pub response_validator: Option<std::sync::Arc<jsonschema::Validator>>,
    #[serde(default)]
    pub images: Vec<Image>,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RequiredToolCalls {
    pub names: Vec<String>,
    pub minimum: u8,
    #[serde(default = "one_retry")]
    pub retry_limit: u8,
}
fn one_retry() -> u8 {
    1
}
fn valid_selector(selector: &str) -> bool {
    !selector.is_empty()
        && selector.len() <= 128
        && !selector.strip_suffix('*').unwrap_or(selector).contains('*')
        && selector
            .trim_end_matches('*')
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ['_', '-', '.'].contains(&c))
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Image {
    pub mime_type: String,
    pub data: String,
}
impl RequestOptions {
    pub fn parse(
        value: Option<&Value>,
        original: &Settings,
    ) -> Result<(Settings, Self, Option<String>), &'static str> {
        let Some(value) = value else {
            return Ok((original.clone(), Self::default(), None));
        };
        let object = value.as_object().ok_or("options must be a JSON object.")?;
        let runtime_fields = [
            "systemPrompt",
            "skillCatalog",
            "isolatePlatformContext",
            "reasoningEffort",
            "maxOutputTokens",
            "allowedTools",
            "requiredToolCalls",
            "responseSchema",
            "markdownDocument",
            "images",
        ];
        let settings_fields = [
            "provider",
            "apiKey",
            "apiUrl",
            "model",
            "timeoutMs",
            "maxTurns",
            "mcpServers",
        ];
        if object.iter().any(|(key, value)| {
            value.is_null()
                || !runtime_fields.contains(&key.as_str())
                    && !settings_fields.contains(&key.as_str())
        }) {
            return Err("Unknown or null request option.");
        }
        let patch: serde_json::Map<_, _> = object
            .iter()
            .filter(|(key, _)| settings_fields.contains(&key.as_str()))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        let settings = original.patch(Value::Object(patch))?;
        let runtime: serde_json::Map<_, _> = object
            .iter()
            .filter(|(key, _)| runtime_fields.contains(&key.as_str()))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        let mut options: Self = serde_json::from_value(Value::Object(runtime))
            .map_err(|_| "Invalid request option type.")?;
        if options.markdown_document && options.response_schema.is_some() {
            return Err("markdownDocument cannot be combined with responseSchema.");
        }
        if options
            .system_prompt
            .as_ref()
            .is_some_and(|text| text.chars().count() > 100_000 || text.contains('\0'))
        {
            return Err("systemPrompt must contain at most 100000 characters without NUL.");
        }
        if options
            .max_output_tokens
            .is_some_and(|n| n == 0 || n > 131072)
        {
            return Err("maxOutputTokens must be an integer from 1 to 131072.");
        }
        if let Some(effort) = options.reasoning_effort.as_deref() {
            if !["none", "minimal", "low", "medium", "high", "xhigh", "max"].contains(&effort) {
                return Err("Unsupported reasoningEffort.");
            }
            if settings.provider == "ollama" && !["none", "low", "medium", "high"].contains(&effort)
            {
                return Err(
                    "Native Ollama supports reasoningEffort none, low, medium or high; use the compatible OpenAI protocol for other provider-specific efforts.",
                );
            }
        }
        if let Some(selectors) = &options.allowed_tools {
            if selectors.len() > 128 || selectors.iter().any(|selector| !valid_selector(selector)) {
                return Err(
                    "allowedTools must contain at most 128 exact tool names or trailing-star prefix selectors.",
                );
            }
        }
        if let Some(required) = &options.required_tool_calls {
            if required.names.is_empty()
                || required.names.len() > 128
                || required
                    .names
                    .iter()
                    .any(|selector| !valid_selector(selector))
                || !(1..=8).contains(&required.minimum)
                || required.retry_limit > 2
            {
                return Err(
                    "requiredToolCalls requires 1 to 128 exact/prefix names, minimum 1 to 8, and retryLimit 0 to 2.",
                );
            }
        }
        if let Some(schema) = &options.response_schema {
            if !schema.is_object() || schema.to_string().len() > 64 * 1024 {
                return Err("responseSchema must be a JSON Schema object of at most 64 KiB.");
            }
            let mut pending = vec![(schema, 0u8)];
            let mut nodes = 0usize;
            while let Some((value, depth)) = pending.pop() {
                nodes += 1;
                if depth > 64 || nodes > 4096 {
                    return Err("responseSchema exceeds its depth or node bound.");
                }
                match value {
                    Value::Object(object) => {
                        pending.extend(object.values().map(|value| (value, depth + 1)))
                    }
                    Value::Array(array) => {
                        pending.extend(array.iter().map(|value| (value, depth + 1)))
                    }
                    _ => {}
                }
            }
            let validator = jsonschema::options()
                .offline()
                .with_pattern_options(jsonschema::PatternOptions::regex())
                .build(schema)
                .map_err(
                    |_| "responseSchema is invalid or references an unavailable external schema.",
                )?;
            options.response_validator = Some(std::sync::Arc::new(validator));
        }
        if options.images.len() > 16 {
            return Err("At most sixteen images are allowed.");
        }
        let mut image_bytes = 0usize;
        for image in &options.images {
            if image.data.len() > MAX_IMAGE_BYTES * 4 / 3 + 8 {
                return Err("Image payloads exceed 10 MiB.");
            }
            let bytes = STANDARD
                .decode(&image.data)
                .map_err(|_| "Image data must be valid padded base64.")?;
            image_bytes = image_bytes
                .checked_add(bytes.len())
                .ok_or("Image payloads exceed 10 MiB.")?;
            if image_bytes > MAX_IMAGE_BYTES {
                return Err("Image payloads exceed 10 MiB.");
            }
            let valid = match image.mime_type.as_str() {
                "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
                "image/jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
                "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
                _ => false,
            };
            if !valid {
                return Err("Image must be PNG, JPEG or WebP with matching MIME type.");
            }
        }
        // Per-turn effort/deadline can change. Identity, instructions, generation
        // limits and tool authority remain pinned for all successful continuations.
        let mut identity = json!({"provider":settings.provider,"apiUrl":settings.api_url,"apiKey":settings.api_key,"model":settings.model,"mcpServers":settings.mcp_servers,"systemPrompt":options.system_prompt,"maxOutputTokens":options.max_output_tokens,"allowedTools":options.allowed_tools});
        // Preserve existing schema-free session fingerprints across upgrades.
        if let Some(schema) = &options.response_schema {
            identity["responseSchema"] = schema.clone();
        }
        // Keep the legacy document flag in session fingerprints for continuations.
        if options.markdown_document {
            identity["markdownDocument"] = json!(true);
        }
        // Catalog visibility is pinned, while omitted/false retains the legacy profile.
        if options.skill_catalog {
            identity["skillCatalog"] = json!(true);
        }
        if options.isolate_platform_context {
            identity["isolatePlatformContext"] = json!(true);
        }
        let fingerprint = format!("{:x}", Sha256::digest(identity.to_string()));
        Ok((settings, options, Some(fingerprint)))
    }
    pub fn user_content(&self, text: &str) -> Value {
        if self.images.is_empty() {
            return json!(text);
        }
        let mut blocks = vec![json!({"type":"text","text":text})];
        blocks.extend(self.images.iter().map(|image|json!({"type":"image_url","image_url":{"url":format!("data:{};base64,{}",image.mime_type,image.data)}})));
        json!(blocks)
    }
}
pub fn selector_matches(selector: &str, name: &str) -> bool {
    selector
        .strip_suffix('*')
        .map_or(selector == name, |prefix| name.starts_with(prefix))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn options_are_validated_without_mutating_the_saved_profile() {
        let original = Settings::default();
        let (changed,options,fingerprint)=RequestOptions::parse(Some(&json!({"model":"request-model","systemPrompt":"An application analyst","maxOutputTokens":8192,"reasoningEffort":"max","allowedTools":["mcp__*"]})),&original).unwrap();
        assert_eq!(changed.model, "request-model");
        assert_eq!(original.model, "qwen3-coder-plus");
        assert_eq!(options.reasoning_effort.as_deref(), Some("max"));
        assert!(fingerprint.is_some());
        assert!(selector_matches("mcp__*", "mcp__application__fetch"));
        assert!(!selector_matches("mcp__*", "write_file"));
        for invalid in [
            json!(null),
            json!({"model":null}),
            json!({"approvalMode":"yolo"}),
            json!({"isolatePlatformContext":"true"}),
            json!({"isolatePlatformContext":null}),
            json!({"maxOutputTokens":0}),
            json!({"maxOutputTokens":131073}),
            json!({"allowedTools":["mcp_*_fetch"]}),
            json!({"requiredToolCalls":{"names":[],"minimum":1}}),
            json!({"requiredToolCalls":{"names":["mcp__*"],"minimum":0}}),
            json!({"requiredToolCalls":{"names":["mcp__*"],"minimum":9}}),
            json!({"requiredToolCalls":{"names":["mcp__*"],"minimum":1,"retryLimit":3}}),
            json!({"requiredToolCalls":{"names":["mcp_*_fetch"],"minimum":1}}),
            json!({"provider":"ollama","reasoningEffort":"max"}),
            json!({"images":[{"mimeType":"image/png","data":"bm90LWltYWdl"}]}),
        ] {
            assert!(RequestOptions::parse(Some(&invalid), &original).is_err());
        }
        let (_, opts, first) = RequestOptions::parse(
            Some(&json!({"requiredToolCalls":{"names":["mcp__*"],"minimum":1}})),
            &original,
        )
        .unwrap();
        let (_, _, second) = RequestOptions::parse(Some(&json!({})), &original).unwrap();
        assert_eq!(
            first, second,
            "Completion requirements are per turn, not profile identity"
        );
        assert_eq!(opts.required_tool_calls.unwrap().retry_limit, 1);
    }
    #[test]
    fn response_schema_cycles_are_bounded_and_local_recursive_constraints_remain_effective() {
        let original = Settings::default();
        for schema in [
            json!({"$ref":"#"}),
            json!({"$ref":"#/$defs/a","$defs":{"a":{"$ref":"#/$defs/b"},"b":{"$ref":"#/$defs/a"}}}),
        ] {
            let (_, options, _) =
                RequestOptions::parse(Some(&json!({"responseSchema":schema})), &original).unwrap();
            assert!(
                options
                    .response_validator
                    .unwrap()
                    .is_valid(&json!({"value":"cycle detection completes"}))
            );
        }
        let (_,options,_)=RequestOptions::parse(Some(&json!({"responseSchema":{"type":"object","properties":{"child":{"$ref":"#"}},"additionalProperties":false}})),&original).unwrap();
        let validator = options.response_validator.unwrap();
        assert!(validator.is_valid(&json!({"child":{"child":{}}})));
        assert!(!validator.is_valid(&json!({"child":1})));
    }

    #[test]
    fn markdown_document_preserves_legacy_identity_and_pins_only_explicit_documents() {
        let original = Settings::default();
        let legacy = json!({"provider":"openai","apiKey":"compat-profile-fixture","apiUrl":"https://fixture.invalid/v1","model":"stable-model","mcpServers":{},"systemPrompt":"Stable application.","maxOutputTokens":1024,"allowedTools":[]});
        let (_, options, identity) = RequestOptions::parse(Some(&legacy), &original).unwrap();
        assert!(!options.markdown_document);
        // Golden digest from the pre-option identity shape, independently
        // calculated from its fixed synthetic fixture before adding the field.
        assert_eq!(
            identity.as_deref(),
            Some("a27b391f52fe43e37190959237a489ebfed39bdece8d4432ba82f86eecb41808")
        );
        let mut explicit = legacy.clone();
        explicit["markdownDocument"] = json!(false);
        let (_, options, false_identity) =
            RequestOptions::parse(Some(&explicit), &original).unwrap();
        assert!(!options.markdown_document);
        assert_eq!(identity, false_identity);
        explicit["markdownDocument"] = json!(true);
        let (_, options, document_identity) =
            RequestOptions::parse(Some(&explicit), &original).unwrap();
        assert!(options.markdown_document);
        assert_ne!(identity, document_identity);
        assert!(RequestOptions::parse(None, &original).unwrap().2.is_none());
        for invalid in [json!(null), json!("true"), json!(1), json!([]), json!({})] {
            explicit["markdownDocument"] = invalid;
            assert!(RequestOptions::parse(Some(&explicit), &original).is_err());
        }
        explicit["markdownDocument"] = json!(true);
        explicit["responseSchema"] = json!({"type":"object"});
        assert!(RequestOptions::parse(Some(&explicit), &original).is_err());
        explicit["markdownDocument"] = json!(false);
        assert!(RequestOptions::parse(Some(&explicit), &original).is_ok());
    }

    #[test]
    fn skill_catalog_is_a_strict_opt_in_with_legacy_profile_compatibility() {
        let original = Settings::default();
        let legacy = json!({"provider":"openai","apiKey":"compat-profile-fixture","apiUrl":"https://fixture.invalid/v1","model":"stable-model","mcpServers":{},"systemPrompt":"Stable application.","maxOutputTokens":1024,"allowedTools":[]});
        let (_, options, identity) = RequestOptions::parse(Some(&legacy), &original).unwrap();
        assert!(!options.skill_catalog);
        assert_eq!(
            identity.as_deref(),
            Some("a27b391f52fe43e37190959237a489ebfed39bdece8d4432ba82f86eecb41808")
        );
        let mut explicit = legacy.clone();
        explicit["skillCatalog"] = json!(false);
        let (_, options, disabled_identity) =
            RequestOptions::parse(Some(&explicit), &original).unwrap();
        assert!(!options.skill_catalog);
        assert_eq!(identity, disabled_identity);
        explicit["skillCatalog"] = json!(true);
        let (_, options, enabled_identity) =
            RequestOptions::parse(Some(&explicit), &original).unwrap();
        assert!(options.skill_catalog);
        assert_ne!(identity, enabled_identity);
        assert!(RequestOptions::parse(None, &original).unwrap().2.is_none());
        for invalid in [json!(null), json!("true"), json!(1), json!([]), json!({})] {
            explicit["skillCatalog"] = invalid;
            assert!(RequestOptions::parse(Some(&explicit), &original).is_err());
        }
    }
}
