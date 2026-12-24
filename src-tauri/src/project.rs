use crate::i18n::tr;
use serde::Serialize;
use std::{
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};
use tempfile::NamedTempFile;

const MAX_ENTRIES: usize = 30_000;
const MAX_FILE: u64 = 5 * 1024 * 1024;
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
const IGNORED: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    "target",
    ".next",
    ".venv",
    ".conda",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".ruff_cache",
    ".mypy_cache",
    ".gradle",
    ".idea",
    "dist",
    "build",
    ".DS_Store",
];

#[derive(Clone)]
pub struct Root {
    pub id: u64,
    path: PathBuf,
    single: Option<String>,
}

#[derive(Serialize)]
pub struct Snapshot {
    id: u64,
    bookmark_id: String,
    root: Option<String>,
    name: String,
    entries: Vec<Entry>,
    single: bool,
    branch: Option<String>,
    truncated: bool,
}

#[derive(Serialize)]
pub struct Entry {
    path: String,
    folder: bool,
    size: u64,
    #[serde(rename = "readOnly")]
    read_only: bool,
}

fn message(e: io::Error) -> String {
    match e.kind() {
        io::ErrorKind::AlreadyExists => tr("file.existsAny").into(),
        io::ErrorKind::PermissionDenied => tr("file.denied").into(),
        _ => e.to_string(),
    }
}

impl Root {
    pub fn new(path: PathBuf, single: bool) -> Result<Self, String> {
        let path = path.canonicalize().map_err(message)?;
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        if single {
            let name = path
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or(tr("file.invalidName"))?;
            let root = Self {
                id,
                path: path.parent().ok_or(tr("file.invalidPath"))?.into(),
                single: Some(name.to_owned()),
            };
            root.read(name)?;
            Ok(root)
        } else {
            Ok(Self {
                id,
                path,
                single: None,
            })
        }
    }

    // Only paths under the user-selected root are accepted, including for new files.
    pub(crate) fn directory(&self) -> Result<&Path, String> {
        if self.single.is_some() {
            return Err(tr("git.rootRequired").into());
        }
        Ok(&self.path)
    }
    pub(crate) fn resolve(&self, relative: &str) -> Result<PathBuf, String> {
        if relative.is_empty()
            || relative.contains('\\')
            || self.single.as_ref().is_some_and(|s| s != relative)
        {
            return Err(tr("file.invalidPath").into());
        }
        let mut path = self.path.clone();
        for part in relative.split('/') {
            let mut parts = Path::new(part).components();
            if !matches!(parts.next(), Some(Component::Normal(_)))
                || parts.next().is_some()
                || part == ".git"
                || part.contains(':')
            {
                return Err(tr("file.invalidPath").into());
            }
            path.push(part);
            match path.symlink_metadata() {
                Ok(meta) if meta.is_symlink() => return Err(tr("file.symlink").into()),
                Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(message(e)),
                _ => (),
            }
        }
        Ok(path)
    }

    /// Install missing samples, preserving both earlier local edits and changes made by other tools.
    pub fn seed_example(&self, files: Vec<(String, Option<String>)>) -> Result<(), String> {
        for (relative, text) in files {
            let path = self.resolve(&relative)?;
            if path.exists() {
                continue;
            }
            if let Some(contents) = text {
                std::fs::create_dir_all(path.parent().ok_or(tr("file.badPath"))?)
                    .map_err(message)?;
                self.save(&relative, None, &contents)?;
            } else {
                std::fs::create_dir_all(path).map_err(message)?;
            }
        }
        Ok(())
    }

    // Keep the same limits, ignores and symlink rules for the tree and Maven.
    // A periodic POM probe does not need sizes or a snapshot of all source files.
    pub(crate) fn walk(
        &self,
        visit: impl FnMut(&str, bool, &fs::DirEntry),
    ) -> Result<bool, String> {
        self.walk_filtered(|_| true, visit)
    }

    pub(crate) fn walk_filtered(
        &self,
        mut descend: impl FnMut(&Path) -> bool,
        mut visit: impl FnMut(&str, bool, &fs::DirEntry),
    ) -> Result<bool, String> {
        let mut count = 0;
        let mut pending = vec![self.path.clone()];
        while let Some(dir) = pending.pop() {
            let children = match fs::read_dir(&dir) {
                Ok(files) => files,
                Err(e) if dir == self.path => return Err(message(e)),
                _ => continue,
            };
            for child in children.flatten() {
                if count >= MAX_ENTRIES {
                    return Ok(true);
                }
                let Ok(meta) = child.file_type() else {
                    continue;
                };
                if (!meta.is_file() && !meta.is_dir())
                    || IGNORED.contains(&child.file_name().to_str().unwrap_or(""))
                {
                    continue;
                }
                let path = child.path();
                if meta.is_dir()
                    && child.file_name() == "env"
                    && (path.join("pyvenv.cfg").is_file() || path.join("conda-meta").is_dir())
                {
                    continue;
                }
                let Some(relative) = path.strip_prefix(&self.path).ok().and_then(|p| p.to_str())
                else {
                    continue;
                };
                count += 1;
                visit(relative, meta.is_dir(), &child);
                if meta.is_dir() && descend(&path) {
                    pending.push(path);
                }
            }
        }
        Ok(false)
    }

    // Only walk declaration trees of packages imported by project sources.
    // Never invoke npm or execute a module to discover its types.
    pub fn script_types(
        &self,
        packages: Vec<String>,
    ) -> Result<std::collections::BTreeMap<String, String>, String> {
        self.directory()?;
        let mut files = std::collections::BTreeMap::new();
        let mut count = 0;
        let mut bytes = 0;
        for package in packages.into_iter().take(120) {
            let mut pending = vec![format!("node_modules/{package}")];
            while let Some(dir) = pending.pop() {
                let Ok(base) = self.resolve(&dir) else {
                    continue;
                };
                let Ok(entries) = fs::read_dir(base) else {
                    continue;
                };
                for entry in entries.flatten() {
                    count += 1;
                    if count > 5000 || bytes > 8_000_000 {
                        return Ok(files);
                    }
                    let Ok(kind) = entry.file_type() else {
                        continue;
                    };
                    let Ok(name) = entry.file_name().into_string() else {
                        continue;
                    };
                    if name.starts_with('.') || name == "node_modules" {
                        continue;
                    }
                    let path = format!("{dir}/{name}");
                    if kind.is_dir() && path.matches('/').count() < 15 {
                        pending.push(path)
                    } else if kind.is_file()
                        && (name == "package.json"
                            || [".d.ts", ".d.cts", ".d.mts"]
                                .iter()
                                .any(|ext| name.ends_with(ext)))
                        && entry.metadata().is_ok_and(|m| m.len() <= 2_000_000)
                    {
                        if let Ok(text) = self.read(&path) {
                            bytes += text.len();
                            files.insert(path, text);
                        }
                    }
                }
            }
        }
        Ok(files)
    }

    pub fn poms(&self) -> Result<Vec<String>, String> {
        self.directory()?;
        let mut poms = vec![];
        self.walk(|relative, folder, child| {
            if !folder && child.file_name() == "pom.xml" {
                poms.push(relative.replace('\\', "/"));
            }
        })?;
        poms.sort_by_cached_key(|p| (p.matches('/').count(), p.clone()));
        Ok(poms)
    }

    pub fn list(&self) -> Result<Snapshot, String> {
        let mut entries = vec![];
        let mut truncated = false;
        let mut branch = None;
        if let Some(file) = &self.single {
            let meta = self.resolve(file)?.metadata().map_err(message)?;
            entries.push(Entry {
                path: file.clone(),
                folder: false,
                size: meta.len(),
                read_only: meta.permissions().readonly(),
            });
        } else {
            truncated = self.walk(|relative, folder, child| {
                let meta = (!folder).then(|| child.metadata().ok()).flatten();
                entries.push(Entry {
                    path: relative.replace('\\', "/"),
                    folder,
                    size: meta.as_ref().map_or(0, fs::Metadata::len),
                    read_only: meta.is_some_and(|m| m.permissions().readonly()),
                });
            })?;
            let git = self.path.join(".git");
            let head = git.join("HEAD");
            if git.symlink_metadata().is_ok_and(|m| m.is_dir())
                && head
                    .symlink_metadata()
                    .is_ok_and(|m| m.is_file() && m.len() < 4096)
            {
                branch = fs::read_to_string(head)
                    .ok()
                    .and_then(|s| s.trim().strip_prefix("ref: refs/heads/").map(String::from));
            }
        }
        let mut key = DefaultHasher::new();
        self.path.hash(&mut key);
        self.single.hash(&mut key);
        Ok(Snapshot {
            id: self.id,
            root: self.path.to_str().map(str::to_owned),
            bookmark_id: format!("local-{:016x}", key.finish()),
            name: self.single.clone().unwrap_or_else(|| {
                self.path
                    .file_name()
                    .unwrap_or(self.path.as_os_str())
                    .to_string_lossy()
                    .into_owned()
            }),
            single: self.single.is_some(),
            entries,
            branch,
            truncated,
        })
    }

    fn read_bytes(&self, relative: &str) -> Result<Vec<u8>, String> {
        let path = self.resolve(relative)?;
        if !path.is_file() {
            return Err(tr("file.missing").into());
        }
        let mut bytes = Vec::new();
        fs::File::open(path)
            .map_err(message)?
            .take(MAX_FILE + 1)
            .read_to_end(&mut bytes)
            .map_err(message)?;
        if bytes.len() as u64 > MAX_FILE {
            return Err(tr("file.maxSize").into());
        }
        Ok(bytes)
    }

    pub fn read_image(&self, relative: &str) -> Result<Vec<u8>, String> {
        let bytes = self.read_bytes(relative)?;
        if bytes.starts_with(b"\x89PNG\r\n\x1a\n")
            || bytes.starts_with(b"\xff\xd8\xff")
            || bytes.starts_with(b"GIF87a")
            || bytes.starts_with(b"GIF89a")
            || (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"))
        {
            Ok(bytes)
        } else {
            Err(tr("file.invalidImage").into())
        }
    }

    pub fn read(&self, relative: &str) -> Result<String, String> {
        let bytes = self.read_bytes(relative)?;
        if bytes.contains(&0) {
            return Err(tr("file.binary").into());
        }
        String::from_utf8(bytes).map_err(|_| tr("file.encoding").into())
    }

    pub fn save(&self, relative: &str, original: Option<&str>, text: &str) -> Result<(), String> {
        if text.len() as u64 > MAX_FILE {
            return Err(tr("file.overLimit").into());
        }
        let path = self.resolve(relative)?;
        let mut tmp =
            NamedTempFile::new_in(path.parent().ok_or(tr("file.badPath"))?).map_err(message)?;
        tmp.write_all(text.as_bytes()).map_err(message)?;
        tmp.as_file().sync_all().map_err(message)?;
        if let Some(before) = original {
            // Different Feather processes may save the same file. Keep the Unix
            // advisory lock through the rename and re-read the path under it:
            // a handle opened before a competing rename can point at the old inode.
            #[cfg(unix)]
            let _guard = {
                if !path.is_file() {
                    return Err(tr("file.missing").into());
                }
                let file = fs::File::open(&path).map_err(message)?;
                file.try_lock().map_err(|e| match e {
                    fs::TryLockError::WouldBlock => tr("file.busy").into(),
                    fs::TryLockError::Error(err) => message(err),
                })?;
                file
            };
            if self.read(relative)? != before {
                return Err(tr("file.diskConflict").into());
            }
            let permissions = path.metadata().map_err(message)?.permissions();
            if permissions.readonly() {
                return Err(tr("file.readOnly").into());
            }
            tmp.as_file()
                .set_permissions(permissions)
                .map_err(message)?;
            tmp.persist(path).map_err(|e| message(e.error))?;
        } else {
            tmp.persist_noclobber(path).map_err(|e| message(e.error))?;
        }
        Ok(())
    }

    pub fn mkdir(&self, relative: &str) -> Result<Entry, String> {
        let path = self.resolve(relative)?;
        fs::create_dir(path).map_err(message)?;
        Ok(Entry {
            path: relative.to_owned(),
            folder: true,
            size: 0,
            read_only: false,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bookmarks_follow_the_canonical_project_not_its_display_name() {
        let dir = tempfile::tempdir().unwrap();
        let left = dir.path().join("one/demo");
        let right = dir.path().join("two/demo");
        fs::create_dir_all(&left).unwrap();
        fs::create_dir_all(&right).unwrap();
        let key = |path| Root::new(path, false).unwrap().list().unwrap().bookmark_id;
        assert_eq!(key(left.clone()), key(left.join(".")));
        assert_ne!(key(left), key(right));
    }
    #[test]
    fn create_list_and_save_without_clobbering_conflicts() {
        let dir = tempfile::tempdir().unwrap();
        let root = Root::new(dir.path().into(), false).unwrap();
        root.mkdir("src").unwrap();
        let file = "src/你好.py";
        root.save(file, None, "value = 1\r\n").unwrap();
        assert!(root.save(file, None, "bad").is_err());
        let before = root.read(file).unwrap();
        assert_eq!(before, "value = 1\r\n");
        root.save(file, Some(&before), "value = 2").unwrap();
        assert!(root.save(file, Some(&before), "bad").is_err());
        assert_eq!(root.read(file).unwrap(), "value = 2");
        assert_eq!(root.list().unwrap().entries.len(), 2);
    }

    #[test]
    #[cfg(unix)]
    fn a_concurrent_save_cannot_replace_a_locked_original() {
        let dir = tempfile::tempdir().unwrap();
        let root = Root::new(dir.path().into(), false).unwrap();
        root.save("notes.txt", None, "original").unwrap();
        let file = fs::File::open(dir.path().join("notes.txt")).unwrap();
        file.try_lock().unwrap();
        assert!(root.save("notes.txt", Some("original"), "other").is_err());
        assert_eq!(root.read("notes.txt").unwrap(), "original");
        // Release explicitly even if another test is spawning a child and
        // its inherited descriptor has not closed yet.
        file.unlock().unwrap();
        drop(file);
        root.save("notes.txt", Some("original"), "latest").unwrap();
        assert!(root.save("notes.txt", Some("original"), "stale").is_err());
        assert_eq!(root.read("notes.txt").unwrap(), "latest");
        assert_eq!(root.list().unwrap().entries.len(), 1);
    }

    #[test]
    fn examples_only_seed_missing_files_under_their_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = Root::new(dir.path().into(), false).unwrap();
        let file = "src/main.ts";
        let files = vec![(file.into(), Some("local".into())), ("tools".into(), None)];
        root.seed_example(files.clone()).unwrap();
        assert!(dir.path().join("tools").is_dir());
        assert_eq!(root.read(file).unwrap(), "local");
        root.save(file, Some("local"), "edited").unwrap();
        root.seed_example(files).unwrap();
        assert_eq!(root.read(file).unwrap(), "edited");
        assert!(root.seed_example(vec![("../out".into(), None)]).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.path(), dir.path().join("link")).unwrap();
            assert!(root.seed_example(vec![("link/out".into(), None)]).is_err());
        }
    }

    #[test]
    fn restricts_paths_to_selection() {
        let dir = tempfile::tempdir().unwrap();
        let root = Root::new(dir.path().into(), false).unwrap();
        for path in ["../out", "/tmp/x", "a/../b", "src\\x", ".git/config", ""] {
            assert!(root.resolve(path).is_err());
        }
        root.save("a.ts", None, "").unwrap();
        let one = Root::new(dir.path().join("a.ts"), true).unwrap();
        assert!(one.read("a.ts").is_ok());
        assert!(one.save("b.ts", None, "").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.path(), dir.path().join("link")).unwrap();
            assert!(root.save("link/x", None, "").is_err());
        }
    }

    #[test]
    fn finds_reactor_roots_first_and_skips_generated_or_linked_poms() {
        let dir = tempfile::tempdir().unwrap();
        let root = Root::new(dir.path().into(), false).unwrap();
        for file in [
            "app/src/Main.java",
            "app/pom.xml",
            "app/target/pom.xml",
            "pom.xml",
            "apps/pom.xml/empty",
        ] {
            let path = dir.path().join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "").unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.path().join("app"), dir.path().join("link")).unwrap();
        assert_eq!(root.poms().unwrap(), ["pom.xml", "app/pom.xml"]);
    }

    #[test]
    fn excludes_binary_files_and_generated_trees() {
        let dir = tempfile::tempdir().unwrap();
        let root = Root::new(dir.path().into(), false).unwrap();
        fs::write(dir.path().join("foo.bin"), [0, 1]).unwrap();
        root.mkdir("node_modules").unwrap();
        assert!(root.read("foo.bin").is_err());
        assert!(root.read_image("foo.bin").is_err());
        assert!(root.read_image("../outside.png").is_err());
        assert_eq!(root.list().unwrap().entries.len(), 1);
    }
}
