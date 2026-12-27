//! Small, local skill catalog. Only metadata is loaded until a skill is selected/read.
use serde::Serialize;
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

#[derive(Clone, Serialize, Debug)]
pub struct Skill {
    pub name: String,
    pub description: String,
    pub bytes: u64,
    pub disable_model_invocation: bool,
    /// Set only on a request's own catalog copy, for skills its user selected.
    #[serde(skip)]
    selected: bool,
    #[serde(skip)]
    path: PathBuf,
    #[serde(skip)]
    root: PathBuf,
}
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .enumerate()
            .all(|(i, c)| c.is_ascii_alphanumeric() || (i > 0 && b"_-".contains(&c)))
}
fn unquote(value: &str) -> &str {
    let v = value.trim();
    if v.len() >= 2
        && ((v.starts_with('"') && v.ends_with('"')) || (v.starts_with('\'') && v.ends_with('\'')))
    {
        &v[1..v.len() - 1]
    } else {
        v
    }
}
fn metadata(text: &str, fallback: &str) -> (String, String) {
    let mut name = fallback.to_owned();
    let mut description = String::new();
    let mut lines = text.lines();
    if lines.next() == Some("---") {
        for line in lines.take_while(|l| *l != "---") {
            if let Some((key, value)) = line.split_once(':') {
                let value = unquote(value);
                match key.trim() {
                    "name" if valid_name(value) => name = value.into(),
                    "description" => description = value.chars().take(2000).collect(),
                    _ => {}
                }
            }
        }
    }
    (name, description)
}
pub fn discover(configured: &Path, workspace: &Path) -> Vec<Skill> {
    discover_extra(configured, workspace, &[])
}
pub fn discover_extra(configured: &Path, workspace: &Path, extra: &[PathBuf]) -> Vec<Skill> {
    let mut catalog = BTreeMap::new();
    let local = workspace.join(".chatengine/skills");
    let roots = std::iter::once(configured.to_path_buf())
        .chain(extra.iter().take(128).cloned())
        .chain(std::iter::once(local.clone()));
    for directory in roots {
        let Ok(root) = directory.canonicalize() else {
            continue;
        };
        if directory == local
            && !workspace
                .canonicalize()
                .is_ok_and(|workspace| root.starts_with(workspace))
        {
            continue;
        }
        if root.join("SKILL.md").is_file() {
            if let Some(skill) = load_skill(&root, &root) {
                catalog.insert(skill.name.clone(), skill);
            }
            continue;
        }
        let Ok(entries) = fs::read_dir(&root) else {
            continue;
        };
        for entry in entries.take(1024).flatten() {
            if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                continue;
            }
            if let Some(skill) = load_skill(&entry.path(), &root) {
                catalog.insert(skill.name.clone(), skill);
            }
        }
    }
    catalog.into_values().collect()
}
fn load_skill(directory: &Path, catalog_root: &Path) -> Option<Skill> {
    let fallback = directory.file_name()?.to_str()?;
    if !valid_name(fallback) {
        return None;
    }
    let path = directory.join("SKILL.md").canonicalize().ok()?;
    if !path.starts_with(catalog_root) {
        return None;
    }
    let content = read_bounded(&path).ok()?;
    let (name, description) = metadata(&content, fallback);
    let front = content
        .strip_prefix("---\n")
        .and_then(|body| body.split_once("\n---").map(|(front, _)| front))
        .unwrap_or("");
    Some(Skill {
        name,
        description,
        bytes: fs::metadata(&path).ok()?.len(),
        disable_model_invocation: front
            .lines()
            .any(|line| line.trim() == "disable-model-invocation: true"),
        selected: false,
        root: path.parent()?.to_path_buf(),
        path,
    })
}
fn read_bounded(path: &Path) -> Result<String, String> {
    use std::io::Read;
    if !fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() <= 2 * 1024 * 1024) {
        return Err("Skill must be a regular file of at most 2 MiB.".into());
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let file = options.open(path).map_err(|_| "Skill is unavailable.")?;
    if !file.metadata().is_ok_and(|m| m.is_file()) {
        return Err("Skill must be a regular file.".into());
    }
    let mut bytes = Vec::new();
    file.take((2 * 1024 * 1024 + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "Skill cannot be read.")?;
    if bytes.len() > 2 * 1024 * 1024 {
        return Err("Skill exceeds 2 MiB.".into());
    }
    String::from_utf8(bytes).map_err(|_| "Skill must be UTF-8.".into())
}
impl Skill {
    pub fn read(&self) -> Result<String, String> {
        if self.disable_model_invocation {
            return Err("This skill requires explicit user selection.".into());
        }
        self.read_selected()
    }
    pub fn read_selected(&self) -> Result<String, String> {
        let path = self
            .path
            .canonicalize()
            .map_err(|_| "Skill is unavailable.")?;
        if !path.starts_with(&self.root) {
            return Err("Skill path escapes its catalog.".into());
        }
        let adapter = read_bounded(&self.root.join("CHATENGINE.md")).unwrap_or_default();
        Ok(format!(
            "{}\nSkill: {}\n{}",
            adapter,
            self.name,
            self.read_file("SKILL.md", 0, 24000)?
        ))
    }
    pub fn read_file(&self, relative: &str, offset: usize, limit: usize) -> Result<String, String> {
        if offset > 2 * 1024 * 1024
            || limit == 0
            || limit > 32768
            || relative.contains('\0')
            || Path::new(relative).is_absolute()
        {
            return Err("Invalid skill resource page.".into());
        }
        let path = self
            .root
            .join(relative)
            .canonicalize()
            .map_err(|_| "Skill resource is unavailable.")?;
        if !path.starts_with(&self.root) {
            return Err("Skill resource escapes its package.".into());
        }
        if path.is_dir() {
            let mut entries = fs::read_dir(path)
                .map_err(|_| "Skill directory is unavailable.")?
                .take(1000)
                .filter_map(Result::ok)
                .filter(|entry| entry.file_type().is_ok_and(|kind| !kind.is_symlink()))
                .map(|entry| entry.file_name().to_string_lossy().into_owned())
                .collect::<Vec<_>>();
            entries.sort();
            return Ok(serde_json::json!({"entries":entries}).to_string());
        }
        let text = read_bounded(&path)?;
        let total = text.chars().count();
        let result = text.chars().skip(offset).take(limit).collect::<String>();
        let end = total.min(offset.saturating_add(limit));
        Ok(format!(
            "{}\n\n[skill-resource {}/{}: characters {}-{} of {}{}]",
            result,
            self.name,
            relative,
            offset,
            end,
            total,
            if end < total {
                format!("; continue with read_skill_file offset={end}")
            } else {
                "; end".into()
            }
        ))
    }
}
pub fn read_resource(
    catalog: &[Skill],
    name: &str,
    path: &str,
    offset: usize,
    limit: usize,
) -> Result<String, String> {
    let skill = catalog
        .iter()
        .find(|skill| skill.name == name)
        .ok_or("Unknown skill.")?;
    // Same gate as `Skill::read`: SKILL.md, the adapter and every packaged resource
    // of an explicit-only skill stay closed until this request's user selected it.
    if skill.disable_model_invocation && !skill.selected {
        return Err("This skill requires explicit user selection.".into());
    }
    skill.read_file(path, offset, limit)
}
/// Opens resource reads for the skills this request's user explicitly selected.
pub fn mark_selected(catalog: &mut [Skill], selected: &[Skill]) {
    for skill in catalog {
        skill.selected = selected
            .iter()
            .any(|chosen| chosen.name == skill.name && chosen.path == skill.path);
    }
}
pub fn select(
    prompt: &str,
    requested: Option<&serde_json::Value>,
    catalog: &[Skill],
) -> Result<(String, Vec<Skill>), &'static str> {
    let mut names = Vec::new();
    if let Some(value) = requested {
        let array = value
            .as_array()
            .filter(|a| a.len() <= 8)
            .ok_or("skills must be an array of at most eight known skill names.")?;
        for name in array {
            let name = name
                .as_str()
                .ok_or("skills must contain known skill names.")?;
            if !names.iter().any(|n| n == name) {
                names.push(name.to_owned());
            }
        }
    }
    let mut text = prompt.to_owned();
    if let Some(rest) = prompt.trim_start().strip_prefix('/') {
        let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
        let name = &rest[..end];
        if catalog.iter().any(|s| s.name == name) {
            if !names.iter().any(|n| n == name) {
                names.push(name.to_owned());
            }
            text = rest[end..].trim_start().to_owned();
            if text.trim().is_empty() {
                text = format!("Use the {name} skill.");
            }
        }
    }
    if names.len() > 8 {
        return Err("Select at most eight skills.");
    }
    let mut selected = Vec::new();
    for name in names {
        selected.push(
            catalog
                .iter()
                .find(|s| s.name == name)
                .cloned()
                .ok_or("Unknown skill name.")?,
        );
    }
    Ok((text, selected))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_catalog_prefix_selection_and_escape() {
        let d = tempfile::tempdir().unwrap();
        let built = d.path().join("skills");
        let ws = d.path().join("workspace");
        fs::create_dir_all(built.join("inspect")).unwrap();
        fs::write(
            built.join("inspect/SKILL.md"),
            "---\nname: inspection\ndescription: 'Inspect files'\n---\nSafe instructions",
        )
        .unwrap();
        fs::create_dir_all(ws.join(".chatengine/skills/override")).unwrap();
        fs::write(
            ws.join(".chatengine/skills/override/SKILL.md"),
            "---\nname: inspection\ndescription: Local override\n---\nLocal body",
        )
        .unwrap();
        let all = discover(&built, &ws);
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].description, "Local override");
        let (p, s) = select("/inspection inspect now", None, &all).unwrap();
        assert_eq!(p, "inspect now");
        assert_eq!(s.len(), 1);
        assert!(s[0].read().unwrap().contains("Local body"));
        assert!(select("test", Some(&serde_json::json!(["unknown"])), &all).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(d.path(), built.join("outside")).unwrap();
            assert_eq!(discover(&built, &ws).len(), 1);
        }
    }
    #[test]
    fn all_eighteen_bundled_skills_preserve_manifest_hashes_and_load_native_resources() {
        use sha2::{Digest, Sha256};
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("skills");
        let workspace = tempfile::tempdir().unwrap();
        let catalog = discover(&root, workspace.path());
        let manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join("upstream-manifest.json")).unwrap())
                .unwrap();
        let entries = manifest["skills"].as_array().unwrap();
        assert_eq!(entries.len(), 18);
        let commit = manifest["source"]["commit"].as_str().unwrap();
        assert_eq!(commit.len(), 40);
        assert!(commit.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(
            format!(
                "{:x}",
                Sha256::digest(fs::read(root.join("UPSTREAM-LICENSE")).unwrap())
            ),
            manifest["licenseSha256"].as_str().unwrap()
        );
        let mut names = std::collections::HashSet::new();
        for entry in entries {
            let name = entry["name"].as_str().unwrap();
            assert!(names.insert(name));
            let skill = catalog
                .iter()
                .find(|skill| skill.name == name)
                .unwrap_or_else(|| panic!("Missing bundled skill {name}"));
            assert_eq!(
                skill.disable_model_invocation,
                entry["frontmatter"]["disableModelInvocation"]
                    .as_bool()
                    .unwrap()
            );
            assert!(
                entry["source"]
                    .as_str()
                    .unwrap()
                    .ends_with(&format!("bundled/{name}"))
            );
            assert_eq!(entry["sourceCommit"], commit);
            let body = skill.read_selected().unwrap();
            assert!(body.contains("skill-resource"));
            assert!(
                body.contains("ChatEngine"),
                "Missing native adapter for {name}"
            );
            if skill.disable_model_invocation {
                assert!(skill.read().is_err());
                for resource in ["SKILL.md", "CHATENGINE.md", "."] {
                    assert_eq!(
                        read_resource(&catalog, name, resource, 0, 64).unwrap_err(),
                        "This skill requires explicit user selection.",
                        "Unselected {name}/{resource} is readable"
                    );
                }
                let (_, selected) = select(&format!("/{name} run"), None, &catalog).unwrap();
                assert_eq!(selected.len(), 1);
                assert!(selected[0].read_selected().is_ok());
                let mut request_catalog = catalog.clone();
                mark_selected(&mut request_catalog, &selected);
                assert!(
                    read_resource(&request_catalog, name, "SKILL.md", 0, 64)
                        .unwrap()
                        .contains(&format!("skill-resource {name}/SKILL.md"))
                );
                assert!(read_resource(&request_catalog, name, ".", 0, 64).is_ok());
                // Selecting one skill opens no other explicit-only skill.
                for other in catalog
                    .iter()
                    .filter(|other| other.disable_model_invocation && other.name != name)
                {
                    assert!(
                        read_resource(&request_catalog, &other.name, "SKILL.md", 0, 64).is_err()
                    );
                }
            } else {
                assert!(skill.read().is_ok());
            }
            let files = entry["files"].as_array().unwrap();
            assert_eq!(files.len() as u64, entry["fileCount"].as_u64().unwrap());
            let mut total = 0u64;
            let mut tree = String::new();
            for file in files {
                let relative = file["path"].as_str().unwrap();
                assert!(!Path::new(relative).components().any(|part| matches!(
                    part,
                    std::path::Component::ParentDir | std::path::Component::Prefix(_)
                )));
                let bytes = fs::read(root.join(name).join(relative)).unwrap();
                total += bytes.len() as u64;
                assert_eq!(bytes.len() as u64, file["bytes"].as_u64().unwrap());
                let digest = format!("{:x}", Sha256::digest(&bytes));
                assert_eq!(
                    digest,
                    file["sha256"].as_str().unwrap(),
                    "Modified upstream asset {name}/{relative}"
                );
                tree.push_str(&format!("{relative}\0{digest}\n"));
                let page = skill.read_file(relative, 0, 64).unwrap();
                let source = String::from_utf8(bytes).unwrap();
                assert!(page.starts_with(&source.chars().take(64).collect::<String>()));
            }
            assert_eq!(total, entry["totalBytes"].as_u64().unwrap());
            assert_eq!(
                format!("{:x}", Sha256::digest(tree.as_bytes())),
                entry["treeSha256"].as_str().unwrap()
            );
            let main = fs::read(root.join(name).join("SKILL.md")).unwrap();
            assert_eq!(
                format!("{:x}", Sha256::digest(main)),
                entry["skillSha256"].as_str().unwrap()
            );
        }
    }
    #[test]
    fn project_guides_register_select_and_read_shared_packaged_resources() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("skills");
        let workspace = tempfile::tempdir().unwrap();
        let catalog = discover(&root, workspace.path());
        let names = [
            "project-guides",
            "comprehensive-test",
            "feature-design",
            "frontend-navigation-diagram",
            "frontend-prototype",
            "frontend-state-diagram",
            "frontend-user-design",
            "jobflow-walkthrough",
            "multi-agent-task",
            "site-design",
            "system-design-as-is",
            "system-design-to-be",
            "ux-ui-improvement",
            "verify-first-implementation",
        ];
        let mut descriptions = std::collections::HashSet::new();
        for name in names {
            let matches = catalog
                .iter()
                .filter(|skill| skill.name == name)
                .collect::<Vec<_>>();
            assert_eq!(matches.len(), 1, "Missing or duplicate guide skill {name}");
            let skill = matches[0];
            assert!(
                !skill.description.trim().is_empty(),
                "No description for {name}"
            );
            assert!(
                descriptions.insert(&skill.description),
                "Duplicate description for {name}"
            );
            assert!(
                !skill.disable_model_invocation,
                "Guide skill {name} must allow model selection"
            );
            assert!(
                skill
                    .read()
                    .unwrap()
                    .contains(&format!("skill-resource {name}/SKILL.md"))
            );

            let (prompt, selected) =
                select(&format!("/{name} 현재 요구사항을 적용해줘"), None, &catalog).unwrap();
            assert_eq!(prompt, "현재 요구사항을 적용해줘");
            assert_eq!(
                selected
                    .iter()
                    .map(|skill| skill.name.as_str())
                    .collect::<Vec<_>>(),
                vec![name]
            );
            let (prompt, selected) = select(
                "현재 요구사항을 적용해줘",
                Some(&serde_json::json!([name, "project-guides"])),
                &catalog,
            )
            .unwrap();
            assert_eq!(prompt, "현재 요구사항을 적용해줘");
            assert_eq!(selected[0].name, name);
            assert_eq!(selected.last().unwrap().name, "project-guides");
            assert_eq!(selected.len(), if name == "project-guides" { 1 } else { 2 });

            if name != "project-guides" {
                let relative = format!("prompts/{name}-prompt.md");
                let source =
                    fs::read_to_string(root.join("project-guides").join(&relative)).unwrap();
                assert!(source.starts_with("# "), "Missing prompt title for {name}");
                let page = read_resource(&catalog, "project-guides", &relative, 0, 1024).unwrap();
                assert!(page.starts_with(&source.chars().take(1024).collect::<String>()));
            }
        }
        assert_eq!(descriptions.len(), 14);

        for relative in [
            "README.md",
            "install.md",
            "guides/module-boundary-guide.md",
            "guides/job-flow-diagram-guide.md",
            "guides/navigation-diagram-guide.md",
            "guides/state-diagram-guide.md",
            "guides/screen-layout-guide.md",
            "examples/diagram/README.md",
            "examples/diagram/navigation/README.md",
            "examples/diagram/navigation/document-template.md",
            "examples/diagram/navigation/document-sample/details/screens/resource-list.html",
            "guides/tools/design-doc-check.mjs",
            "guides/tools/create-editor-link.py",
        ] {
            let source = fs::read_to_string(root.join("project-guides").join(relative)).unwrap();
            assert!(
                !source.trim().is_empty(),
                "Empty packaged resource {relative}"
            );
            let page = read_resource(&catalog, "project-guides", relative, 0, 1024).unwrap();
            assert!(page.starts_with(&source.chars().take(1024).collect::<String>()));
        }

        let relative = "examples/as-is/navigation.md";
        let source = fs::read_to_string(root.join("project-guides").join(relative)).unwrap();
        let length = source.chars().count();
        let limit = 32768;
        assert!(
            length > limit,
            "The packaged navigation example must exercise pagination"
        );
        assert!(
            source
                .chars()
                .any(|character| ('가'..='힣').contains(&character))
        );
        let mut reconstructed = String::new();
        for offset in (0..length).step_by(limit) {
            let page = read_resource(&catalog, "project-guides", relative, offset, limit).unwrap();
            let (content, marker) = page.rsplit_once("\n\n[skill-resource ").unwrap();
            let end = (offset + limit).min(length);
            assert_eq!(content.chars().count(), end - offset);
            assert!(marker.contains(&format!("characters {offset}-{end} of {length}")));
            if end < length {
                assert!(marker.contains(&format!("read_skill_file offset={end}")));
            } else {
                assert!(marker.ends_with("; end]"));
            }
            reconstructed.push_str(content);
        }
        assert_eq!(reconstructed, source);
        assert_eq!(
            read_resource(
                &catalog,
                "project-guides",
                "../system-design-as-is/SKILL.md",
                0,
                64
            )
            .unwrap_err(),
            "Skill resource escapes its package."
        );
        assert_eq!(
            read_resource(
                &catalog,
                "system-design-as-is",
                "../project-guides/prompts/system-design-as-is-prompt.md",
                0,
                64
            )
            .unwrap_err(),
            "Skill resource escapes its package."
        );
    }
    #[test]
    fn resources_page_unicode_reject_escapes_and_discover_approved_extra_roots() {
        let dir = tempfile::tempdir().unwrap();
        let configured = dir.path().join("bundled");
        let workspace = dir.path().join("workspace");
        let extension = dir.path().join("approved-extension/skills/custom");
        fs::create_dir_all(&configured).unwrap();
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(extension.join("references")).unwrap();
        fs::write(
            extension.join("SKILL.md"),
            "---\nname: extension-skill\ndescription: Custom extension\n---\nBody",
        )
        .unwrap();
        fs::write(extension.join("references/guide.md"), "가나다라마바사").unwrap();
        let catalog = discover_extra(&configured, &workspace, &[extension.clone()]);
        assert_eq!(catalog.len(), 1);
        let skill = &catalog[0];
        assert!(
            skill
                .read_file("references/guide.md", 2, 3)
                .unwrap()
                .starts_with("다라마\n")
        );
        assert!(
            skill
                .read_file("references/guide.md", 2, 3)
                .unwrap()
                .contains("offset=5")
        );
        assert!(
            skill
                .read_file("references/guide.md", 7, 3)
                .unwrap()
                .contains("; end")
        );
        assert!(
            skill
                .read_file("references", 0, 16)
                .unwrap()
                .contains("guide.md")
        );
        assert!(skill.read_file("SKILL.md", 0, 0).is_err());
        assert!(skill.read_file("SKILL.md", 0, 32769).is_err());
        assert!(skill.read_file("/etc/passwd", 0, 16).is_err());
        assert!(skill.read_file("../../../outside", 0, 16).is_err());
        #[cfg(unix)]
        {
            let outside = dir.path().join("outside.md");
            fs::write(&outside, "secret").unwrap();
            std::os::unix::fs::symlink(&outside, extension.join("references/escape.md")).unwrap();
            assert!(skill.read_file("references/escape.md", 0, 16).is_err());
            assert!(
                !skill
                    .read_file("references", 0, 16)
                    .unwrap()
                    .contains("escape.md")
            );
            let bad = dir.path().join("bundled/bad");
            fs::create_dir_all(&bad).unwrap();
            std::os::unix::fs::symlink(&outside, bad.join("SKILL.md")).unwrap();
            assert!(discover(&configured, &workspace).is_empty());
        }
    }
}
