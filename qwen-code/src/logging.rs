//! Metadata-only diagnostics. Neither callers nor the writer accept raw bodies.
use chrono::{DateTime, Duration, Utc};
use serde_json::{Value, json};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, BufRead, BufReader, Write},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::Instant,
};
use uuid::Uuid;

const MAX_BYTES: u64 = 4 * 1024 * 1024;
const MAX_FILES: usize = 128;

#[derive(Clone)]
pub struct Logger {
    sender: mpsc::SyncSender<Message>,
    dropped: Arc<AtomicU64>,
}

enum Message {
    Record(Value),
    Flush(mpsc::SyncSender<()>),
}

impl Logger {
    pub fn new(directory: PathBuf) -> io::Result<Self> {
        crate::settings::private_dir(&directory)?;
        let (sender, receiver) = mpsc::sync_channel(2048);
        let dropped = Arc::new(AtomicU64::new(0));
        let lost = dropped.clone();
        thread::Builder::new().name("diagnostic-writer".into()).spawn(move || {
            let mut writer = Writer::new(directory);
            writer.cleanup(Utc::now());
            loop {
                match receiver.recv_timeout(std::time::Duration::from_secs(60)) {
                    Ok(Message::Record(record)) => {
                        let count = lost.swap(0, Ordering::Relaxed);
                        if count > 0 { writer.write(json!({"timestamp": Utc::now().to_rfc3339(), "level":"WARN", "implementation":"rust", "event":"log.dropped", "count":count})); }
                        writer.write(record);
                    }
                    Ok(Message::Flush(reply)) => {
                        if writer.file.as_mut().is_some_and(|file|file.flush().is_err()) { writer.failure(); }
                        let _ = reply.try_send(());
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
                if writer.cleaned.elapsed().as_secs() >= 3600 { writer.cleanup(Utc::now()); }
            }
        })?;
        Ok(Self { sender, dropped })
    }

    /// Callers supply only explicitly selected metadata; never serialize engine frames here.
    pub fn event(
        &self,
        event: &'static str,
        request_id: Option<Uuid>,
        sequence: Option<u64>,
        fields: Value,
    ) {
        let mut record = json!({"timestamp":Utc::now().to_rfc3339(), "level":"INFO", "implementation":"rust", "event":event});
        if let Some(id) = request_id {
            record["requestId"] = json!(id);
        }
        if let Some(seq) = sequence {
            record["sequence"] = json!(seq);
        }
        if let Some(fields) = fields.as_object() {
            for (key, value) in fields {
                record[key] = value.clone();
            }
        }
        if self.sender.try_send(Message::Record(record)).is_err() {
            self.dropped.fetch_add(1, Ordering::Relaxed);
        }
    }

    /// Bounded shutdown barrier: all records before this marker reach the writer.
    pub fn flush(&self) -> bool {
        let started = Instant::now();
        let limit = std::time::Duration::from_secs(2);
        let (sender, receiver) = mpsc::sync_channel(1);
        let mut message = Message::Flush(sender);
        loop {
            match self.sender.try_send(message) {
                Ok(()) => {
                    return receiver
                        .recv_timeout(limit.saturating_sub(started.elapsed()))
                        .is_ok();
                }
                Err(mpsc::TrySendError::Full(returned)) if started.elapsed() < limit => {
                    message = returned;
                    thread::sleep(std::time::Duration::from_millis(5));
                }
                Err(_) => return false,
            }
        }
    }
}

struct Writer {
    directory: PathBuf,
    file: Option<File>,
    active_path: Option<PathBuf>,
    hour: String,
    bytes: u64,
    cleaned: Instant,
    warned: bool,
}

impl Writer {
    fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            file: None,
            active_path: None,
            hour: String::new(),
            bytes: 0,
            cleaned: Instant::now(),
            warned: false,
        }
    }
    fn failure(&mut self) {
        if !self.warned {
            eprintln!(
                "{{\"implementation\":\"rust\",\"event\":\"log.write_failed\",\"level\":\"WARN\"}}"
            );
            self.warned = true;
        }
    }
    fn write(&mut self, record: Value) {
        let mut bytes = serde_json::to_vec(&record).expect("JSON log");
        bytes.push(b'\n');
        let hour = Utc::now().format("%Y%m%dT%H").to_string();
        if self.file.is_none() || self.hour != hour || self.bytes + bytes.len() as u64 > MAX_BYTES {
            self.file.take();
            self.active_path.take();
            let path = self
                .directory
                .join(format!("engine-{hour}-{}.jsonl", Uuid::new_v4()));
            let mut options = OpenOptions::new();
            options.create_new(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            match options.open(&path) {
                Ok(file) => {
                    self.file = Some(file);
                    self.active_path = Some(path);
                    self.hour = hour;
                    self.bytes = 0;
                    self.cleanup(Utc::now());
                }
                Err(_) => {
                    self.failure();
                    return;
                }
            }
        }
        if self
            .file
            .as_mut()
            .is_some_and(|f| f.write_all(&bytes).is_ok())
        {
            self.bytes += bytes.len() as u64;
            self.warned = false;
        } else {
            self.failure();
            self.file.take();
            self.active_path.take();
        }
    }
    fn cleanup(&mut self, now: DateTime<Utc>) {
        self.cleaned = Instant::now();
        // Idle processes also close yesterday's file before expiry maintenance.
        if self.hour != now.format("%Y%m%dT%H").to_string() {
            self.file.take();
            self.active_path.take();
            self.bytes = 0;
        }
        if prune(&self.directory, now, self.active_path.as_deref()).is_err() {
            self.failure();
        }
    }
}

fn owned(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    name.starts_with("engine-")
        && name.ends_with(".jsonl")
        && name.len() == "engine-20261110T08-00000000-0000-0000-0000-000000000000.jsonl".len()
        && name
            .get(19..55)
            .is_some_and(|id| Uuid::parse_str(id).is_ok())
}

/// Timestamps inside records govern expiry, including files containing a cutoff boundary.
fn prune(directory: &Path, now: DateTime<Utc>, active: Option<&Path>) -> io::Result<()> {
    let cutoff = now - Duration::days(7);
    let mut files = Vec::new();
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let path = entry.path();
        if !owned(&path) || !entry.file_type()?.is_file() {
            continue;
        }
        if active == Some(path.as_path()) {
            files.push(path);
            continue;
        }
        let file = File::open(&path)?;
        let mut keep = Vec::new();
        let mut expired = false;
        for line in BufReader::new(file).lines() {
            let line = line?;
            let timestamp = serde_json::from_str::<Value>(&line).ok().and_then(|value| {
                value
                    .get("timestamp")
                    .and_then(Value::as_str)
                    .and_then(|timestamp| DateTime::parse_from_rfc3339(timestamp).ok())
            });
            if timestamp.is_some_and(|timestamp| timestamp <= cutoff) {
                expired = true;
            } else {
                keep.push(line);
            }
        }
        if keep.is_empty() && expired {
            fs::remove_file(&path)?;
            continue;
        }
        if expired {
            let temporary = path.with_extension("prune-tmp");
            let mut out = OpenOptions::new()
                .create(true)
                .truncate(true)
                .write(true)
                .open(&temporary)?;
            crate::settings::private_file(&temporary)?;
            for line in keep {
                writeln!(out, "{line}")?;
            }
            out.sync_all()?;
            fs::rename(temporary, &path)?;
        }
        files.push(path);
    }
    files.sort();
    let excess = files.len().saturating_sub(MAX_FILES);
    for path in files
        .into_iter()
        .filter(|path| active != Some(path.as_path()))
        .take(excess)
    {
        fs::remove_file(path)?;
    }
    Ok(())
}

pub fn frame_type(frame: &Value) -> &'static str {
    match frame.get("type").and_then(Value::as_str) {
        Some("system") => "system",
        Some("assistant") => "assistant",
        Some("user") => "user",
        Some("result") => "result",
        Some("stream_event") => "stream_event",
        Some("tool_use") => "tool_use",
        Some("tool_result") => "tool_result",
        _ => "other",
    }
}

pub fn tool_names(frame: &Value) -> Vec<&'static str> {
    fn scan(value: &Value, names: &mut Vec<&'static str>) {
        match value {
            Value::Object(object) => {
                if object.get("type").and_then(Value::as_str) == Some("tool_use") {
                    let name = match object.get("name").and_then(Value::as_str) {
                        Some("read_file") => "read_file",
                        Some("write_file") => "write_file",
                        Some("edit_file") => "edit_file",
                        Some("run_shell_command") => "run_shell_command",
                        Some("run_python") => "run_python",
                        Some("list_files") => "list_files",
                        Some("search_files") => "search_files",
                        Some("read_skill") => "read_skill",
                        Some("web_fetch") => "web_fetch",
                        Some("web_search") => "web_search",
                        Some("todo_write") => "todo_write",
                        Some("task") => "task",
                        _ => "custom",
                    };
                    names.push(name);
                }
                for (key, value) in object {
                    if ["message", "content", "event", "content_block"].contains(&key.as_str()) {
                        scan(value, names);
                    }
                }
            }
            Value::Array(values) => {
                for value in values {
                    scan(value, names);
                }
            }
            _ => {}
        }
    }
    let mut names = Vec::new();
    scan(frame, &mut names);
    names.sort();
    names.dedup();
    names
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retention_obeys_record_time_and_preserves_unowned_files() {
        let directory = tempfile::tempdir().unwrap();
        let now = Utc::now();
        let path = directory.path().join(format!(
            "engine-{}-{}.jsonl",
            now.format("%Y%m%dT%H"),
            Uuid::new_v4()
        ));
        assert!(owned(&path));
        let cutoff = now - Duration::days(7);
        fs::write(
            &path,
            format!(
                "{}\n{}\n{}\n",
                json!({"timestamp":(cutoff-Duration::milliseconds(1)).to_rfc3339()}),
                json!({"timestamp":cutoff.to_rfc3339()}),
                json!({"timestamp":(cutoff+Duration::milliseconds(1)).to_rfc3339()})
            ),
        )
        .unwrap();
        fs::write(directory.path().join("notes.jsonl"), "preserve").unwrap();
        prune(directory.path(), now, None).unwrap();
        assert_eq!(fs::read_to_string(path).unwrap().lines().count(), 1);
        assert_eq!(
            fs::read_to_string(directory.path().join("notes.jsonl")).unwrap(),
            "preserve"
        );
    }
    #[test]
    fn diagnostic_metadata_does_not_include_tool_arguments_or_unknown_names() {
        let frame = json!({"type":"assistant", "message":{"content":[{"type":"tool_use","name":"secret-key","input":{"secret":"DO-NOT-LOG"}}, {"type":"tool_use","name":"read_file","input":{"file":"PRIVATE"}}]}});
        assert_eq!(tool_names(&frame), vec!["custom", "read_file"]);
        assert_eq!(frame_type(&json!({"type":"SECRET"})), "other");
    }

    #[test]
    fn file_cap_never_deletes_the_current_writer() {
        let directory = tempfile::tempdir().unwrap();
        let now = Utc::now();
        let active = directory.path().join(format!(
            "engine-{}-{}.jsonl",
            now.format("%Y%m%dT%H"),
            Uuid::nil()
        ));
        fs::write(&active, "").unwrap();
        for _ in 0..MAX_FILES {
            fs::write(
                directory.path().join(format!(
                    "engine-{}-{}.jsonl",
                    now.format("%Y%m%dT%H"),
                    Uuid::new_v4()
                )),
                format!("{}\n", json!({"timestamp":now.to_rfc3339()})),
            )
            .unwrap();
        }
        prune(directory.path(), now, Some(&active)).unwrap();
        assert!(active.is_file());
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), MAX_FILES);
    }

    #[test]
    fn flush_is_a_queue_barrier() {
        let directory = tempfile::tempdir().unwrap();
        let logger = Logger::new(directory.path().into()).unwrap();
        logger.event(
            "test.event",
            Some(Uuid::new_v4()),
            Some(1),
            json!({"bytes":32}),
        );
        assert!(logger.flush());
        let files: Vec<_> = fs::read_dir(directory.path()).unwrap().collect();
        assert_eq!(files.len(), 1);
        let content = fs::read_to_string(files[0].as_ref().unwrap().path()).unwrap();
        assert!(content.contains("test.event"));
    }

    #[test]
    fn idle_writer_closes_expired_active_file_before_cleanup() {
        let directory = tempfile::tempdir().unwrap();
        let now = Utc::now();
        let mut writer = Writer::new(directory.path().into());
        writer.write(json!({"timestamp":now.to_rfc3339()}));
        assert!(writer.active_path.is_some());
        writer.cleanup(now + Duration::days(8));
        assert!(writer.active_path.is_none());
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 0);
    }
}
