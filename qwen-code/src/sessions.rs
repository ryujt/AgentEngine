//! Versioned native conversation snapshots; only complete successful turns are committed.
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashSet, fs, path::Path};
use uuid::Uuid;
pub const MAX_CONTEXT_CHARS: usize = 200_000;
const MAX_SNAPSHOT_BYTES: u64 = 16 * 1024 * 1024;
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Session {
    pub version: u32,
    pub session_id: Uuid,
    pub created_at: String,
    pub updated_at: String,
    pub messages: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution_profile: Option<String>,
    /// An isolated delegated run has a narrower policy than a public root turn.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub isolated_child: bool,
}
impl Session {
    pub fn new(id: Uuid) -> Self {
        let now = Utc::now().to_rfc3339();
        Self {
            version: 1,
            session_id: id,
            created_at: now.clone(),
            updated_at: now,
            messages: Vec::new(),
            execution_profile: None,
            isolated_child: false,
        }
    }
    pub fn load(directory: &Path, id: Uuid) -> Result<Self, &'static str> {
        use std::io::Read;
        let path = directory.join(format!("{id}.json"));
        let metadata = fs::symlink_metadata(&path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "SESSION_NOT_FOUND"
            } else {
                "SESSION_UNAVAILABLE"
            }
        })?;
        if !metadata.is_file() || metadata.len() > MAX_SNAPSHOT_BYTES {
            return Err("SESSION_UNAVAILABLE");
        }
        let mut bytes = Vec::new();
        fs::File::open(path)
            .map_err(|_| "SESSION_UNAVAILABLE")?
            .take(MAX_SNAPSHOT_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "SESSION_UNAVAILABLE")?;
        let session: Self = serde_json::from_slice(&bytes).map_err(|_| "SESSION_UNAVAILABLE")?;
        if session.version != 1
            || session.session_id != id
            || !complete_messages(&session.messages)
            || size(&session.messages) > MAX_CONTEXT_CHARS
            || session.execution_profile.as_ref().is_some_and(|hash| {
                hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit())
            })
        {
            return Err("SESSION_UNAVAILABLE");
        }
        Ok(session)
    }
    pub fn save(&mut self, directory: &Path) -> Result<(), &'static str> {
        trim(&mut self.messages);
        if !complete_messages(&self.messages)
            || size(&self.messages) > MAX_CONTEXT_CHARS
            || payload_bytes(&self.messages) > MAX_SNAPSHOT_BYTES
        {
            return Err("CONTEXT_LIMIT");
        }
        self.updated_at = Utc::now().to_rfc3339();
        crate::settings::atomic_json(&directory.join(format!("{}.json", self.session_id)), self)
            .map_err(|_| "SESSION_SAVE_FAILED")
    }
}
/// Keep the existing text context budget; image bytes have their own 10 MiB cap.
pub fn size(messages: &[Value]) -> usize {
    messages
        .iter()
        .map(|message| {
            if let Some(blocks) = message["content"].as_array() {
                blocks
                    .iter()
                    .map(|block| {
                        if block["type"] == "image_url" {
                            256
                        } else {
                            block.to_string().chars().count()
                        }
                    })
                    .sum::<usize>()
                    + 256
            } else {
                message.to_string().chars().count()
            }
        })
        .sum()
}
pub fn payload_bytes(messages: &[Value]) -> u64 {
    serde_json::to_vec(messages).map_or(u64::MAX, |bytes| bytes.len() as u64)
}
pub fn valid_user_content(content: &Value) -> bool {
    if content.is_string() {
        return true;
    }
    let Some(blocks) = content
        .as_array()
        .filter(|blocks| !blocks.is_empty() && blocks.len() <= 17)
    else {
        return false;
    };
    blocks.iter().all(|block| match block["type"].as_str() {
        Some("text") => block["text"].is_string(),
        Some("image_url") => block["image_url"]["url"].as_str().is_some_and(|url| {
            url.starts_with("data:image/png;base64,")
                || url.starts_with("data:image/jpeg;base64,")
                || url.starts_with("data:image/webp;base64,")
        }),
        _ => false,
    })
}
fn starts_turn(message: &Value) -> bool {
    message["role"] == "user" && message.get("tool_call_id").is_none()
}
/// The turn in progress: every message from the last user prompt on. `trim` can drop each turn
/// before it, oldest first, but never a part of this one.
pub fn current_turn(messages: &[Value]) -> &[Value] {
    &messages[messages.iter().rposition(starts_turn).unwrap_or(0)..]
}
pub fn trim(messages: &mut Vec<Value>) {
    while size(messages) > MAX_CONTEXT_CHARS || payload_bytes(messages) > MAX_SNAPSHOT_BYTES {
        let Some(next) = messages
            .iter()
            .enumerate()
            .skip(1)
            .find(|(_, m)| starts_turn(m))
            .map(|(i, _)| i)
        else {
            break;
        };
        messages.drain(..next);
    }
}
pub fn complete_messages(messages: &[Value]) -> bool {
    let mut pending = HashSet::new();
    let mut has_user = false;
    for message in messages {
        let Some(role) = message.get("role").and_then(Value::as_str) else {
            return false;
        };
        match role {
            "user" => {
                if !pending.is_empty() || !valid_user_content(&message["content"]) {
                    return false;
                }
                has_user = true;
            }
            "assistant" => {
                if !has_user || !pending.is_empty() {
                    return false;
                }
                if let Some(calls) = message.get("tool_calls") {
                    let Some(calls) = calls.as_array().filter(|a| !a.is_empty() && a.len() <= 64)
                    else {
                        return false;
                    };
                    for call in calls {
                        let Some(id) = call
                            .get("id")
                            .and_then(Value::as_str)
                            .filter(|v| !v.is_empty())
                        else {
                            return false;
                        };
                        if !pending.insert(id.to_owned()) {
                            return false;
                        }
                        if !call["function"]["name"].is_string()
                            || !call["function"]["arguments"].is_string()
                        {
                            return false;
                        }
                    }
                } else if !message["content"].is_string() {
                    return false;
                }
            }
            "tool" => {
                let Some(id) = message.get("tool_call_id").and_then(Value::as_str) else {
                    return false;
                };
                if !pending.remove(id) || !message["content"].is_string() {
                    return false;
                }
            }
            _ => return false,
        }
    }
    pending.is_empty()
        && (messages.is_empty()
            || messages
                .last()
                .is_some_and(|m| m["role"] == "assistant" && m.get("tool_calls").is_none()))
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn snapshots_are_native_private_and_group_trim_preserves_tool_pairs() {
        let dir = tempfile::tempdir().unwrap();
        let id = Uuid::new_v4();
        let mut s = Session::new(id);
        s.messages = vec![
            json!({"role":"user","content":"old".repeat(70000)}),
            json!({"role":"assistant","content":"old answer"}),
            json!({"role":"user","content":"new"}),
            json!({"role":"assistant","content":null,"tool_calls":[{"id":"a","function":{"name":"read_file","arguments":"{}"}}]}),
            json!({"role":"tool","tool_call_id":"a","content":"contents"}),
            json!({"role":"assistant","content":"done"}),
        ];
        s.save(dir.path()).unwrap();
        let read = Session::load(dir.path(), id).unwrap();
        assert_eq!(read.messages.len(), 4);
        assert!(complete_messages(&read.messages));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(dir.path().join(format!("{id}.json")))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
        fs::write(
            dir.path().join(format!("{id}.json")),
            r#"{"sessionId":"legacy"}"#,
        )
        .unwrap();
        assert!(matches!(
            Session::load(dir.path(), id),
            Err("SESSION_UNAVAILABLE")
        ));
    }
    #[test]
    fn current_turn_starts_at_the_last_user_prompt() {
        let messages = vec![
            json!({"role":"user","content":"old"}),
            json!({"role":"assistant","content":"old answer"}),
            json!({"role":"user","content":"new"}),
            json!({"role":"assistant","content":null,"tool_calls":[{"id":"a","function":{"name":"read_file","arguments":"{}"}}]}),
            json!({"role":"tool","tool_call_id":"a","content":"contents"}),
        ];
        // Tool results belong to the turn of the prompt before them.
        assert_eq!(current_turn(&messages), &messages[2..]);
        assert_eq!(current_turn(&messages[..2]), &messages[..2]);
        assert!(current_turn(&[]).is_empty());
        // Without a prompt nothing can be told apart from the turn in progress.
        assert_eq!(current_turn(&messages[3..]), &messages[3..]);
    }
}
