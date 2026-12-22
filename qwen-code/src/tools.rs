//! Workspace tools. Filesystem tools reject escapes; the opt-in shell is trusted execution.
use crate::skills::Skill;
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    process::Stdio,
};
use tokio::{io::AsyncReadExt, process::Command};
use tokio_util::sync::CancellationToken;
pub const MAX_TOOL_BYTES: usize = 128 * 1024;
/// Entries one `glob` call may examine, the base path included.
const GLOB_ENTRY_LIMIT: usize = 4096;
fn descriptor(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    json!({"type":"function","function":{"name":name,"description":description,"parameters":{"type":"object","properties":properties,"required":required,"additionalProperties":false}}})
}
pub fn descriptors() -> Vec<Value> {
    vec![
        descriptor(
            "list_files",
            "List files and directories in the workspace.",
            json!({"path":{"type":"string","description":"Directory inside workspace; defaults to ."}}),
            &[],
        ),
        descriptor(
            "read_file",
            "Read a UTF-8 workspace file (maximum 128 KiB).",
            json!({"file_path":{"type":"string"}}),
            &["file_path"],
        ),
        descriptor(
            "write_file",
            "Create or replace a UTF-8 workspace file; requires auto-edit or yolo.",
            json!({"file_path":{"type":"string"},"content":{"type":"string"}}),
            &["file_path", "content"],
        ),
        descriptor(
            "edit_file",
            "Replace exactly one literal occurrence in a workspace file; requires auto-edit or yolo.",
            json!({"file_path":{"type":"string"},"old_text":{"type":"string"},"new_text":{"type":"string"}}),
            &["file_path", "old_text", "new_text"],
        ),
        descriptor(
            "search_files",
            "Find literal text in UTF-8 workspace files.",
            json!({"pattern":{"type":"string"},"path":{"type":"string","description":"Directory inside workspace; defaults to ."}}),
            &["pattern"],
        ),
        descriptor(
            "run_shell_command",
            "Run a trusted shell command in the workspace; requires yolo. This is not a sandbox.",
            json!({"command":{"type":"string"}}),
            &["command"],
        ),
        descriptor(
            "run_python",
            "Run a Python 3 program in the workspace and return its stdout/stderr; requires yolo. Prefer this over reasoning by hand for calculations, data parsing/transformation (CSV/JSON/text), bulk file processing, and checking results. The code is passed on stdin, the working directory is the workspace, there is no network-isolation sandbox, and print() the answer. Timeout defaults to 60 seconds (maximum 300).",
            json!({"code":{"type":"string","description":"Complete Python 3 source to execute."},"timeout_seconds":{"type":"integer","minimum":1,"maximum":300}}),
            &["code"],
        ),
        descriptor(
            "read_skill",
            "Read full local skill instructions by catalog name.",
            json!({"name":{"type":"string"}}),
            &["name"],
        ),
        descriptor(
            "mcp_tool_search",
            "Search all discovered remote MCP tool descriptors; use this when a tool is not individually listed.",
            json!({"query":{"type":"string"}}),
            &["query"],
        ),
        descriptor(
            "mcp_invoke",
            "Invoke a discovered MCP tool by its full namespaced function name. Uses the same server permissions and approval rules.",
            json!({"name":{"type":"string"},"arguments":{"type":"object"}}),
            &["name", "arguments"],
        ),
        descriptor(
            "read_skill_file",
            "Read a packaged skill resource by character offset. Directory paths return a bounded listing.",
            json!({"name":{"type":"string"},"path":{"type":"string"},"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":32768}}),
            &["name", "path"],
        ),
        descriptor(
            "run_skill_script",
            "Run a supported packaged skill script with native execution; requires yolo.",
            json!({"name":{"type":"string"},"path":{"type":"string"},"args":{"type":"array","items":{"type":"string"}}}),
            &["name", "path"],
        ),
        descriptor(
            "glob",
            "Find workspace files matching a workspace-relative wildcard pattern. A result ending with [glob truncated] is incomplete; narrow path or pattern.",
            json!({"pattern":{"type":"string"},"path":{"type":"string"}}),
            &["pattern"],
        ),
        descriptor(
            "grep_search",
            "Find literal text in workspace files.",
            json!({"pattern":{"type":"string"},"path":{"type":"string"}}),
            &["pattern"],
        ),
        descriptor(
            "read_many_files",
            "Read up to 16 workspace files with a combined bounded output.",
            json!({"paths":{"type":"array","items":{"type":"string"},"maxItems":16}}),
            &["paths"],
        ),
        descriptor(
            "edit",
            "Replace one exact occurrence in a workspace file.",
            json!({"file_path":{"type":"string"},"old_string":{"type":"string"},"new_string":{"type":"string"}}),
            &["file_path", "old_string", "new_string"],
        ),
        descriptor(
            "list_directory",
            "List a workspace directory.",
            json!({"path":{"type":"string"}}),
            &[],
        ),
        descriptor(
            "skill",
            "Read a skill's instructions by name.",
            json!({"name":{"type":"string"}}),
            &["name"],
        ),
    ]
}
pub fn cap_descriptors(descriptors: Vec<Value>) -> Vec<Value> {
    let mut names = std::collections::HashSet::new();
    let mut bytes = 0;
    descriptors
        .into_iter()
        .filter(|d| {
            let Some(name) = d["function"]["name"].as_str() else {
                return false;
            };
            let size = d.to_string().len();
            if names.len() >= 128 || bytes + size > 2 * 1024 * 1024 || names.contains(name) {
                return false;
            }
            names.insert(name.to_owned());
            bytes += size;
            true
        })
        .collect()
}
pub struct ToolOutput {
    pub content: String,
    pub is_error: bool,
}
impl ToolOutput {
    fn from_result(result: Result<String, String>) -> Self {
        match result {
            Ok(content) => Self {
                content: bounded(&content),
                is_error: false,
            },
            Err(content) => Self {
                content: bounded(&content),
                is_error: true,
            },
        }
    }
}
pub fn bounded(text: &str) -> String {
    if text.len() <= MAX_TOOL_BYTES {
        return text.into();
    }
    let suffix = "\n[output truncated at 128 KiB]";
    let mut end = MAX_TOOL_BYTES - suffix.len();
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{suffix}", &text[..end])
}
fn string<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{key} must be a string."))
}
fn validate(name: &str, args: &Value) -> Result<(), String> {
    let desc = descriptors()
        .into_iter()
        .find(|d| d["function"]["name"] == name)
        .ok_or("Unknown tool.")?;
    let object = args
        .as_object()
        .ok_or("Tool arguments must be an object.")?;
    let params = &desc["function"]["parameters"];
    for key in object.keys() {
        if params["properties"].get(key).is_none() {
            let accepted = params["properties"]
                .as_object()
                .map(|known| {
                    known
                        .keys()
                        .map(String::as_str)
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_default();
            let shown: String = key.chars().take(64).collect();
            return Err(format!(
                "Unknown tool argument {shown:?} for {name}; accepted arguments: {accepted}."
            ));
        }
    }
    for key in params["required"].as_array().expect("schema") {
        if !object.contains_key(key.as_str().expect("schema")) {
            return Err("A required tool argument is missing.".into());
        }
    }
    for (key, value) in object {
        match params["properties"][key]["type"].as_str() {
            Some("string") if value.is_string() => {}
            Some("integer") if value.as_u64().is_some() => {}
            Some("array")
                if value
                    .as_array()
                    .is_some_and(|v| v.len() <= 128 && v.iter().all(Value::is_string)) => {}
            _ => return Err("Invalid tool argument type.".into()),
        }
    }
    Ok(())
}
/// Existing ancestors are resolved before any write; symlinks cannot redirect outside root.
fn resolve(root: &Path, relative: &str) -> Result<PathBuf, String> {
    if relative.contains('\0') {
        return Err("Invalid workspace path.".into());
    }
    let rel = Path::new(relative);
    if rel
        .components()
        .any(|c| matches!(c, Component::ParentDir | Component::Prefix(_)))
    {
        return Err("Path must stay inside the workspace.".into());
    }
    let root = root
        .canonicalize()
        .map_err(|_| "Workspace is unavailable.")?;
    let target = root.join(rel);
    let mut ancestor = target.as_path();
    loop {
        match fs::symlink_metadata(ancestor) {
            Ok(_) => {
                let actual = ancestor
                    .canonicalize()
                    .map_err(|_| "Invalid workspace path.")?;
                if !actual.starts_with(&root) {
                    return Err("Path escapes the workspace.".into());
                }
                let remaining = target
                    .strip_prefix(ancestor)
                    .map_err(|_| "Invalid workspace path.")?;
                return Ok(if remaining.as_os_str().is_empty() {
                    actual
                } else {
                    actual.join(remaining)
                });
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                ancestor = ancestor.parent().ok_or("Invalid workspace path.")?;
            }
            Err(_) => return Err("Workspace path cannot be resolved.".into()),
        }
    }
}
fn read(root: &Path, path: &str) -> Result<String, String> {
    let target = resolve(root, path)?;
    if !fs::metadata(&target).is_ok_and(|m| m.is_file()) {
        return Err("Path must be a file.".into());
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let file = options.open(target).map_err(|_| "File cannot be opened.")?;
    if !file.metadata().is_ok_and(|m| m.is_file()) {
        return Err("Path must be a file.".into());
    }
    let mut bytes = Vec::new();
    file.take((MAX_TOOL_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "File cannot be read.")?;
    if bytes.len() > MAX_TOOL_BYTES {
        return Err("File exceeds 128 KiB.".into());
    }
    String::from_utf8(bytes).map_err(|_| "File must contain UTF-8 text.".into())
}
fn write(root: &Path, path: &str, content: &str) -> Result<String, String> {
    if content.len() > MAX_TOOL_BYTES {
        return Err("File content exceeds 128 KiB.".into());
    }
    let target = resolve(root, path)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|_| "Cannot create parent directory.")?;
    }
    // Recheck after creating parents, before following a possible existing symlink.
    let target = resolve(root, path)?;
    if fs::metadata(&target).is_ok_and(|m| !m.is_file()) {
        return Err("Path must be a regular file.".into());
    }
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let mut file = options
        .open(target)
        .map_err(|_| "File cannot be written.")?;
    if !file.metadata().is_ok_and(|m| m.is_file()) {
        return Err("Path must be a regular file.".into());
    }
    file.set_len(0).map_err(|_| "File cannot be truncated.")?;
    file.write_all(content.as_bytes())
        .map_err(|_| "File cannot be written.")?;
    Ok("File written.".into())
}
fn list(root: &Path, path: &str) -> Result<String, String> {
    let target = resolve(root, path)?;
    let entries = fs::read_dir(target).map_err(|_| "Directory cannot be listed.")?;
    let mut lines = Vec::new();
    for entry in entries.take(4097) {
        let entry = entry.map_err(|_| "Directory cannot be listed.")?;
        let kind = entry
            .file_type()
            .map_err(|_| "Directory entry is unavailable.")?;
        lines.push(format!(
            "{}{}",
            entry.file_name().to_string_lossy(),
            if kind.is_dir() {
                "/"
            } else if kind.is_symlink() {
                "@"
            } else {
                ""
            }
        ));
    }
    lines.sort();
    Ok(bounded(&lines.join("\n")))
}
fn search(root: &Path, path: &str, pattern: &str) -> Result<String, String> {
    if pattern.is_empty() {
        return Err("pattern must not be empty.".into());
    }
    let target = resolve(root, path)?;
    let root = root
        .canonicalize()
        .map_err(|_| "Workspace is unavailable.")?;
    let mut queue = vec![(target, 0)];
    let mut output = String::new();
    let mut visited = 0;
    while let Some((path, depth)) = queue.pop() {
        visited += 1;
        if visited > 4096 || output.len() >= MAX_TOOL_BYTES {
            output.push_str("\n[search truncated]");
            break;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() && depth < 16 {
            let Ok(entries) = fs::read_dir(&path) else {
                continue;
            };
            for entry in entries.take(4096).flatten() {
                queue.push((entry.path(), depth + 1));
            }
        } else if meta.is_file() && meta.len() <= MAX_TOOL_BYTES as u64 {
            let Ok(relative) = path.strip_prefix(&root) else {
                continue;
            };
            if let Ok(text) = read(&root, &relative.to_string_lossy()) {
                for (line_number, line) in text.lines().enumerate() {
                    if line.contains(pattern) {
                        output.push_str(&format!(
                            "{}:{}:{}\n",
                            relative.display(),
                            line_number + 1,
                            line
                        ));
                        if output.len() >= MAX_TOOL_BYTES {
                            break;
                        }
                    }
                }
            }
        }
    }
    Ok(bounded(&output))
}
#[cfg(unix)]
struct ProcessGroup(Option<u32>);
#[cfg(unix)]
impl ProcessGroup {
    fn kill(&mut self) {
        if let Some(pid) = self.0.take() {
            unsafe {
                libc::kill(-(pid as i32), libc::SIGKILL);
            }
        }
    }
}
#[cfg(unix)]
impl Drop for ProcessGroup {
    fn drop(&mut self) {
        self.kill();
    }
}
async fn shell(root: &Path, command: &str, cancel: &CancellationToken) -> Result<String, String> {
    if command.is_empty() || command.len() > MAX_TOOL_BYTES || command.contains('\0') {
        return Err("Invalid shell command.".into());
    }
    #[cfg(unix)]
    let (program, args) = ("/bin/sh", vec!["-c", command]);
    #[cfg(not(unix))]
    let (program, args) = ("cmd", vec!["/C", command]);
    run_process(
        root,
        Command::new(program).args(args),
        None,
        30,
        "Shell",
        cancel,
    )
    .await
}
/// Interpreter for `run_python`: `CHATENGINE_PYTHON`, else `python3` (`python` on Windows).
fn python_program() -> std::ffi::OsString {
    std::env::var_os("CHATENGINE_PYTHON")
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| if cfg!(windows) { "python" } else { "python3" }.into())
}
async fn python(
    root: &Path,
    code: &str,
    timeout_seconds: u64,
    cancel: &CancellationToken,
) -> Result<String, String> {
    if code.trim().is_empty() || code.len() > MAX_TOOL_BYTES || code.contains('\0') {
        return Err("Invalid Python code.".into());
    }
    let mut command = Command::new(python_program());
    // `-` reads the program from stdin, so source text never touches the workspace.
    command
        .args(["-X", "utf8", "-"])
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("PYTHONUNBUFFERED", "1");
    run_process(
        root,
        &mut command,
        Some(code.as_bytes().to_vec()),
        timeout_seconds,
        "Python",
        cancel,
    )
    .await
}
async fn run_process(
    root: &Path,
    process: &mut Command,
    input: Option<Vec<u8>>,
    timeout_seconds: u64,
    label: &str,
    cancel: &CancellationToken,
) -> Result<String, String> {
    #[cfg(unix)]
    process.process_group(0);
    process
        .current_dir(root)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // Command::env_clear also drops vars added by env(); keep those explicitly.
    let extra = process
        .as_std()
        .get_envs()
        .filter_map(|(k, v)| v.map(|v| (k.to_owned(), v.to_owned())))
        .collect::<Vec<_>>();
    process.env_clear();
    for key in [
        "PATH",
        "TMPDIR",
        "TMP",
        "TEMP",
        "LANG",
        "LC_ALL",
        "SYSTEMROOT",
    ] {
        if let Some(v) = std::env::var_os(key) {
            process.env(key, v);
        }
    }
    process.envs(extra);
    let mut child = process
        .spawn()
        .map_err(|_| format!("{label} could not be started."))?;
    #[cfg(unix)]
    let mut group = ProcessGroup(Some(
        child
            .id()
            .ok_or_else(|| format!("{label} process unavailable."))?,
    ));
    if let Some(input) = input {
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| format!("{label} stdin unavailable."))?;
        // Written concurrently so a program that prints before reading cannot deadlock the pipe.
        tokio::spawn(async move {
            use tokio::io::AsyncWriteExt;
            let _ = stdin.write_all(&input).await;
        });
    }
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| format!("{label} stdout unavailable."))?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or_else(|| format!("{label} stderr unavailable."))?;
    let cancelled = || format!("{label} cancelled.");
    let timed_out = || format!("{label} exceeded the {timeout_seconds} second timeout.");
    let wait_failed = || format!("{label} wait failed.");
    let output_failed = || format!("{label} output failed.");
    let mut output = Vec::new();
    let mut out_buf = [0u8; 8192];
    let mut err_buf = [0u8; 8192];
    let mut out_done = false;
    let mut err_done = false;
    let mut exit_status = None;
    let limit = tokio::time::sleep(std::time::Duration::from_secs(timeout_seconds));
    tokio::pin!(limit);
    while !out_done || !err_done {
        let bytes = tokio::select! {
            _=cancel.cancelled()=>return Err(cancelled()),
            _=&mut limit=>return Err(timed_out()),
            status=child.wait(),if exit_status.is_none()=>{exit_status=Some(status.map_err(|_|wait_failed())?);#[cfg(unix)] group.kill();Vec::new()},
            n=stdout.read(&mut out_buf),if !out_done=>{let n=n.map_err(|_|output_failed())?; if n==0 {out_done=true;} out_buf[..n].to_vec()},
            n=stderr.read(&mut err_buf),if !err_done=>{let n=n.map_err(|_|output_failed())?; if n==0 {err_done=true;} err_buf[..n].to_vec()},
        };
        if output.len() + bytes.len() > MAX_TOOL_BYTES {
            return Err(format!("{label} output exceeded 128 KiB."));
        }
        output.extend_from_slice(&bytes);
    }
    let status = if let Some(status) = exit_status {
        status
    } else {
        tokio::select! {_=cancel.cancelled()=>return Err(cancelled()),_=&mut limit=>return Err(timed_out()),s=child.wait()=>s.map_err(|_|wait_failed())?}
    };
    let output = String::from_utf8_lossy(&output).into_owned();
    if status.success() {
        Ok(output)
    } else {
        Err(format!(
            "{label} exited with code {}.\n{}",
            status
                .code()
                .map(|v| v.to_string())
                .unwrap_or_else(|| "signal".into()),
            output
        ))
    }
}
fn wildcard(pattern: &[u8], text: &[u8]) -> bool {
    let (mut p, mut t, mut star, mut checkpoint) = (0, 0, None, 0);
    while t < text.len() {
        if p < pattern.len() && (pattern[p] == b'?' || pattern[p] == text[t]) {
            p += 1;
            t += 1;
        } else if p < pattern.len() && pattern[p] == b'*' {
            star = Some(p);
            p += 1;
            checkpoint = t;
        } else if let Some(index) = star {
            checkpoint += 1;
            t = checkpoint;
            p = index + 1;
        } else {
            return false;
        }
    }
    while p < pattern.len() && pattern[p] == b'*' {
        p += 1;
    }
    p == pattern.len()
}
/// Walks breadth-first under one shared entry budget so large subtrees cannot hide shallow
/// files. Any skipped entry or directory level is reported instead of looking like "no match".
fn glob(root: &Path, base: &str, pattern: &str) -> Result<String, String> {
    if pattern.is_empty() || pattern.len() > 1024 || pattern.contains('\0') {
        return Err("Invalid wildcard pattern.".into());
    }
    let base = resolve(root, base)?;
    let root = root
        .canonicalize()
        .map_err(|_| "Workspace is unavailable")?;
    // Every match starts with the pattern's literal prefix; other directories are not entered.
    let literal = pattern.split(['*', '?']).next().unwrap_or_default();
    let mut queue = VecDeque::from([(base, 0)]);
    let mut paths = vec![];
    let mut queued = 1;
    let mut truncated = false;
    while let Some((path, depth)) = queue.pop_front() {
        let meta = fs::symlink_metadata(&path).map_err(|_| "Path is unavailable")?;
        if meta.file_type().is_symlink() {
            continue;
        }
        let rel = path
            .strip_prefix(&root)
            .map_err(|_| "Path escapes workspace")?
            .to_string_lossy();
        if meta.is_dir() {
            let prefix = format!("{rel}{}", std::path::MAIN_SEPARATOR);
            if !rel.is_empty() && !prefix.starts_with(literal) && !literal.starts_with(&prefix) {
                continue;
            }
            if depth >= 16 {
                truncated = true;
                continue;
            }
            for entry in fs::read_dir(&path)
                .map_err(|_| "Directory is unavailable")?
                .flatten()
            {
                if queued >= GLOB_ENTRY_LIMIT {
                    truncated = true;
                    break;
                }
                queued += 1;
                queue.push_back((entry.path(), depth + 1));
            }
        } else if meta.is_file()
            && (wildcard(pattern.as_bytes(), rel.as_bytes())
                || pattern.starts_with("**/") && wildcard(pattern[3..].as_bytes(), rel.as_bytes()))
        {
            paths.push(rel.into_owned());
        }
    }
    paths.sort();
    let mut output = paths.join("\n");
    if truncated {
        output.push_str("\n[glob truncated]");
    }
    Ok(bounded(&output))
}
/// Converts the single bundled executable JS asset to its native palette service request.
/// Other resources are readable but cannot select an arbitrary interpreter or executable.
pub fn skill_script_request(catalog: &[Skill], args: &Value) -> Result<Value, String> {
    let name = string(args, "name")?;
    let path = string(args, "path")?;
    let _ = crate::skills::read_resource(catalog, name, path, 0, 1)?;
    if name != "dataviz" || path != "scripts/validate_palette.js" {
        return Err("No native runner is registered for this packaged script.".into());
    }
    let arguments = args
        .get("args")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut colors = None;
    let mut mode = "light".to_owned();
    let mut index = 0;
    while index < arguments.len() {
        let arg = arguments[index]
            .as_str()
            .ok_or("Script arguments must be strings")?;
        if arg == "--mode" {
            index += 1;
            mode = arguments
                .get(index)
                .and_then(Value::as_str)
                .ok_or("--mode needs a value")?
                .into();
        } else if let Some(value) = arg.strip_prefix("--mode=") {
            mode = value.into();
        } else if colors.is_none() {
            colors = Some(
                arg.split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .collect::<Vec<_>>(),
            );
        } else {
            return Err("Unexpected packaged script argument.".into());
        }
        index += 1;
    }
    Ok(json!({"colors":colors.ok_or("A comma-separated palette is required")?,"mode":mode}))
}
pub async fn execute(
    root: &Path,
    catalog: &[Skill],
    mode: &str,
    name: &str,
    args: &Value,
    cancel: &CancellationToken,
) -> ToolOutput {
    let result = async {
        validate(name, args)?;
        if matches!(name, "write_file" | "edit_file" | "edit")
            && !matches!(mode, "auto-edit" | "yolo")
        {
            return Err("Tool denied by approvalMode; writes require auto-edit or yolo.".into());
        }
        if matches!(
            name,
            "run_shell_command" | "run_skill_script" | "run_python"
        ) && mode != "yolo"
        {
            return Err("Tool denied by approvalMode; shell execution requires yolo.".into());
        }
        if cancel.is_cancelled() {
            return Err("Tool cancelled.".into());
        }
        match name {
            "list_files" | "list_directory" => list(
                root,
                args.get("path").and_then(Value::as_str).unwrap_or("."),
            ),
            "read_file" => read(root, string(args, "file_path")?),
            "write_file" => write(root, string(args, "file_path")?, string(args, "content")?),
            "edit_file" | "edit" => {
                let path = string(args, "file_path")?;
                let old = string(
                    args,
                    if name == "edit" {
                        "old_string"
                    } else {
                        "old_text"
                    },
                )?;
                let new = string(
                    args,
                    if name == "edit" {
                        "new_string"
                    } else {
                        "new_text"
                    },
                )?;
                let contents = read(root, path)?;
                if old.is_empty()
                    || contents.find(old).is_none()
                    || contents.find(old) != contents.rfind(old)
                {
                    return Err("old_text must match exactly one occurrence.".into());
                }
                write(root, path, &contents.replacen(old, new, 1))
            }
            "search_files" | "grep_search" => search(
                root,
                args.get("path").and_then(Value::as_str).unwrap_or("."),
                string(args, "pattern")?,
            ),
            "glob" => glob(
                root,
                args["path"].as_str().unwrap_or("."),
                string(args, "pattern")?,
            ),
            "read_many_files" => {
                let paths = args["paths"].as_array().ok_or("paths must be an array")?;
                if paths.is_empty() || paths.len() > 16 {
                    return Err("Read between 1 and 16 files.".into());
                }
                let mut output = String::new();
                for path in paths {
                    let path = path.as_str().ok_or("paths must be strings")?;
                    output.push_str(&format!("File: {path}\n{}\n", read(root, path)?));
                    if output.len() > MAX_TOOL_BYTES {
                        break;
                    }
                }
                Ok(bounded(&output))
            }
            "read_skill_file" => crate::skills::read_resource(
                catalog,
                string(args, "name")?,
                string(args, "path")?,
                args["offset"].as_u64().unwrap_or(0) as usize,
                args["limit"].as_u64().unwrap_or(24000) as usize,
            ),
            "read_skill" | "skill" => catalog
                .iter()
                .find(|s| Some(s.name.as_str()) == args["name"].as_str())
                .ok_or("Unknown skill.")?
                .read(),
            "run_shell_command" => shell(root, string(args, "command")?, cancel).await,
            "run_python" => {
                python(
                    root,
                    string(args, "code")?,
                    args["timeout_seconds"].as_u64().unwrap_or(60).clamp(1, 300),
                    cancel,
                )
                .await
            }
            _ => Err("Unknown tool.".into()),
        }
    }
    .await;
    ToolOutput::from_result(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn tools_enforce_modes_paths_exact_edits_and_bounds() {
        let dir = tempfile::tempdir().unwrap();
        let out = tempfile::tempdir().unwrap();
        let cancel = CancellationToken::new();
        macro_rules! run {
            ($mode:expr,$name:expr,$args:expr) => {
                execute(dir.path(), &[], $mode, $name, $args, &cancel)
            };
        }
        assert!(
            run!(
                "default",
                "write_file",
                &json!({"file_path":"x","content":"hello"})
            )
            .await
            .is_error
        );
        assert!(
            !run!(
                "auto-edit",
                "write_file",
                &json!({"file_path":"x","content":"hello hello"})
            )
            .await
            .is_error
        );
        // A wrong argument name is reported with the name and the accepted ones, so a model
        // can correct the call instead of repeating it.
        let wrong = run!("default", "read_file", &json!({"path":"x"})).await;
        assert!(wrong.is_error);
        assert_eq!(
            wrong.content,
            "Unknown tool argument \"path\" for read_file; accepted arguments: file_path."
        );
        assert!(
            run!(
                "auto-edit",
                "edit_file",
                &json!({"file_path":"x","old_text":"hello","new_text":"bye"})
            )
            .await
            .is_error
        );
        assert!(
            run!("yolo", "read_file", &json!({"file_path":"../outside"}))
                .await
                .is_error
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(out.path(), dir.path().join("escape")).unwrap();
            assert!(
                run!(
                    "yolo",
                    "write_file",
                    &json!({"file_path":"escape/leak","content":"bad"})
                )
                .await
                .is_error
            );
            assert!(!out.path().join("leak").exists());
        }
        assert!(
            run!(
                "auto-edit",
                "run_shell_command",
                &json!({"command":"touch forbidden"})
            )
            .await
            .is_error
        );
        assert!(!dir.path().join("forbidden").exists());
        let found = run!("plan", "search_files", &json!({"pattern":"hello"})).await;
        assert!(found.content.contains("x:1:hello hello"));
        assert!(bounded(&"한".repeat(MAX_TOOL_BYTES)).len() <= MAX_TOOL_BYTES);
        fs::write(dir.path().join("x"), "aaa").unwrap();
        assert!(
            run!(
                "auto-edit",
                "edit_file",
                &json!({"file_path":"x","old_text":"aa","new_text":"b"})
            )
            .await
            .is_error
        );
        #[cfg(unix)]
        {
            let pipe = dir.path().join("pipe");
            let cpath = std::ffi::CString::new(pipe.to_string_lossy().as_bytes()).unwrap();
            assert_eq!(unsafe { libc::mkfifo(cpath.as_ptr(), 0o600) }, 0);
            assert!(
                run!("yolo", "read_file", &json!({"file_path":"pipe"}))
                    .await
                    .is_error
            );
            assert!(
                run!(
                    "yolo",
                    "write_file",
                    &json!({"file_path":"pipe","content":"no"})
                )
                .await
                .is_error
            );
            std::os::unix::fs::symlink(out.path().join("missing"), dir.path().join("dangling"))
                .unwrap();
            assert!(
                run!(
                    "yolo",
                    "write_file",
                    &json!({"file_path":"dangling","content":"no"})
                )
                .await
                .is_error
            );
            assert!(!out.path().join("missing").exists());
        }
    }
    #[tokio::test]
    async fn aliases_and_skill_resource_pages_preserve_scope_and_types() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("x.txt"), "old token").unwrap();
        fs::create_dir_all(root.join("nested")).unwrap();
        fs::write(root.join("nested/y.txt"), "other token").unwrap();
        let configured = root.join("skills");
        fs::create_dir_all(configured.join("custom/references")).unwrap();
        fs::write(
            configured.join("custom/SKILL.md"),
            "---\nname: custom\ndescription: Custom\n---\nBody",
        )
        .unwrap();
        fs::write(configured.join("custom/references/guide.md"), "가나다라마").unwrap();
        let catalog = crate::skills::discover(&configured, root);
        let cancel = CancellationToken::new();
        for (name, args, expected) in [
            ("glob", json!({"pattern":"**/*.txt"}), "nested/y.txt"),
            (
                "grep_search",
                json!({"pattern":"token"}),
                "x.txt:1:old token",
            ),
            (
                "read_many_files",
                json!({"paths":["x.txt","nested/y.txt"]}),
                "other token",
            ),
            ("list_directory", json!({}), "nested/"),
            ("skill", json!({"name":"custom"}), "Body"),
            (
                "read_skill_file",
                json!({"name":"custom","path":"references/guide.md","offset":1,"limit":2}),
                "나다",
            ),
        ] {
            let output = execute(root, &catalog, "plan", name, &args, &cancel).await;
            assert!(!output.is_error, "{name}: {}", output.content);
            assert!(output.content.contains(expected), "{name}");
        }
        let args = json!({"file_path":"x.txt","old_string":"old","new_string":"new"});
        assert!(
            execute(root, &catalog, "plan", "edit", &args, &cancel)
                .await
                .is_error
        );
        assert!(
            !execute(root, &catalog, "auto-edit", "edit", &args, &cancel)
                .await
                .is_error
        );
        assert_eq!(fs::read_to_string(root.join("x.txt")).unwrap(), "new token");
        assert!(
            execute(
                root,
                &catalog,
                "yolo",
                "read_skill_file",
                &json!({"name":"custom","path":"references/guide.md","offset":"wrong"}),
                &cancel
            )
            .await
            .is_error
        );
        assert!(
            execute(
                root,
                &catalog,
                "yolo",
                "read_many_files",
                &json!({"paths":["../outside"]}),
                &cancel
            )
            .await
            .is_error
        );
    }
    /// F45: a traversal that stops early must say so; it must never look like "no such file".
    #[tokio::test]
    async fn glob_marks_incomplete_traversal_and_keeps_shallow_and_prefixed_files() {
        const MARK: &str = "[glob truncated]";
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for big in ["a", "b"] {
            fs::create_dir(root.join(big)).unwrap();
            for index in 0..4100 {
                fs::write(root.join(format!("{big}/j{index}.bin")), "").unwrap();
            }
            fs::write(root.join(format!("{big}/needle_{big}.txt")), "").unwrap();
        }
        fs::write(root.join("top.txt"), "").unwrap();
        fs::create_dir_all(root.join("src/deep")).unwrap();
        fs::write(root.join("src/x.rs"), "").unwrap();
        fs::write(root.join("src/deep/y.rs"), "").unwrap();
        let cancel = CancellationToken::new();
        let run = async |args: Value| {
            let output = execute(root, &[], "plan", "glob", &args, &cancel).await;
            assert!(!output.is_error, "{args}: {}", output.content);
            output.content
        };
        // More entries than the budget: a partial listing carries the marker.
        let all = run(json!({"pattern":"**/*.txt"})).await;
        assert!(all.ends_with(MARK), "{all:?}");
        assert!(all.lines().any(|line| line == "top.txt"), "{all:?}");
        let bins = run(json!({"pattern":"**/*.bin"})).await;
        assert!(bins.lines().count() < 8200 && bins.ends_with(MARK));
        for pattern in ["b/*.txt", "b/needle_b.txt", "?/needle_a.txt"] {
            let partial = run(json!({"pattern":pattern})).await;
            assert!(partial.ends_with(MARK), "{pattern}: {partial:?}");
        }
        // Large siblings cannot hide shallow files or files under the pattern's literal prefix.
        assert_eq!(run(json!({"pattern":"top.txt"})).await, "top.txt");
        assert_eq!(run(json!({"pattern":"top.*"})).await, "top.txt");
        assert_eq!(
            run(json!({"pattern":"src/*.rs"})).await,
            "src/deep/y.rs\nsrc/x.rs"
        );
        assert_eq!(run(json!({"pattern":"src/d*"})).await, "src/deep/y.rs");
        assert_eq!(
            run(json!({"pattern":"*.rs","path":"src"})).await,
            "src/deep/y.rs\nsrc/x.rs"
        );
        assert_eq!(run(json!({"pattern":"missing/*.rs"})).await, "");
        // The depth limit is reported the same way.
        let deep = tempfile::tempdir().unwrap();
        let nested = deep.path().join("d/".repeat(17));
        fs::create_dir_all(&nested).unwrap();
        fs::write(nested.join("deep.txt"), "").unwrap();
        fs::write(deep.path().join("d/near.txt"), "").unwrap();
        let output = execute(
            deep.path(),
            &[],
            "plan",
            "glob",
            &json!({"pattern":"**/*.txt"}),
            &cancel,
        )
        .await;
        assert!(!output.is_error);
        assert_eq!(output.content, format!("d/near.txt\n{MARK}"));
        // A complete traversal stays unmarked.
        let small = tempfile::tempdir().unwrap();
        fs::create_dir(small.path().join("nested")).unwrap();
        fs::write(small.path().join("x.txt"), "").unwrap();
        fs::write(small.path().join("nested/y.txt"), "").unwrap();
        let output = execute(
            small.path(),
            &[],
            "plan",
            "glob",
            &json!({"pattern":"**/*.txt"}),
            &cancel,
        )
        .await;
        assert_eq!(output.content, "nested/y.txt\nx.txt");
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn explicit_shell_is_cancellable_and_has_clean_environment() {
        let dir = tempfile::tempdir().unwrap();
        let c = CancellationToken::new();
        let output = execute(
            dir.path(),
            &[],
            "yolo",
            "run_shell_command",
            &json!({"command":"printf '%s' \"$OPENAI_API_KEY\""}),
            &c,
        )
        .await;
        assert!(!output.is_error);
        assert_eq!(output.content, "");
        let background = json!({"command":"sleep 60 & printf finished"});
        let output = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            execute(
                dir.path(),
                &[],
                "yolo",
                "run_shell_command",
                &background,
                &c,
            ),
        )
        .await
        .unwrap();
        assert!(!output.is_error);
        assert_eq!(output.content, "finished");
        let command = json!({"command":"sleep 60 & wait"});
        let future = execute(dir.path(), &[], "yolo", "run_shell_command", &command, &c);
        tokio::pin!(future);
        tokio::select! {_= &mut future=>panic!("sleep finished"),_=tokio::time::sleep(std::time::Duration::from_millis(50))=>c.cancel()};
        assert!(future.await.is_error);
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn python_runs_stdin_code_in_workspace_with_clean_environment_and_limits() {
        let dir = tempfile::tempdir().unwrap();
        let c = CancellationToken::new();
        let denied = execute(
            dir.path(),
            &[],
            "auto-edit",
            "run_python",
            &json!({"code":"print(1)"}),
            &c,
        )
        .await;
        assert!(denied.is_error && denied.content.contains("requires yolo"));
        if std::process::Command::new(python_program())
            .arg("--version")
            .output()
            .is_err()
        {
            eprintln!("python3 unavailable; skipping execution checks");
            return;
        }
        std::fs::write(dir.path().join("data.csv"), "a,b\n1,2\n3,4\n").unwrap();
        let code = "import csv, os\nrows = list(csv.DictReader(open('data.csv')))\nprint(sum(int(r['b']) for r in rows), os.environ.get('OPENAI_API_KEY', ''), '한글')";
        let output = execute(
            dir.path(),
            &[],
            "yolo",
            "run_python",
            &json!({"code":code}),
            &c,
        )
        .await;
        assert!(!output.is_error, "{}", output.content);
        assert_eq!(output.content.trim(), "6  한글");
        let failed = execute(
            dir.path(),
            &[],
            "yolo",
            "run_python",
            &json!({"code":"import sys\nprint('partial')\nsys.exit(3)"}),
            &c,
        )
        .await;
        assert!(
            failed.is_error
                && failed.content.contains("code 3")
                && failed.content.contains("partial")
        );
        let slow = execute(
            dir.path(),
            &[],
            "yolo",
            "run_python",
            &json!({"code":"import time\ntime.sleep(30)","timeout_seconds":1}),
            &c,
        )
        .await;
        assert!(slow.is_error && slow.content.contains("1 second timeout"));
        let bad = execute(
            dir.path(),
            &[],
            "yolo",
            "run_python",
            &json!({"code":"print(1)","timeout_seconds":"5"}),
            &c,
        )
        .await;
        assert!(bad.is_error);
    }
}
