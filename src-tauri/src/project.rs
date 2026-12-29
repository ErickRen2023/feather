#[path = "project/search.rs"]
pub mod search;
#[path = "project/watch.rs"]
pub mod watch;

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
    #[serde(rename = "readOnly", skip_serializing_if = "std::ops::Not::not")]
    read_only: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    stamp: Option<String>,
}

impl Entry {
    fn new(path: String, folder: bool, meta: Option<&fs::Metadata>) -> Self {
        // Never round nanoseconds or file IDs through a JavaScript number.
        let nanos = |time: std::time::SystemTime| {
            time.duration_since(std::time::UNIX_EPOCH)
                .ok()
                .map(|d| d.as_nanos())
        };
        // The suffix is only needed when paths appear/disappear. Keep a
        // single compact stamp on the wire for the initial project tree.
        let stamp = meta.and_then(|m| {
            let modified = nanos(m.modified().ok()?)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if let (1, Some(birth)) = (m.nlink(), m.created().ok().and_then(nanos)) {
                    return Some(format!(
                        "{modified:x}:{:x}-{:x}-{birth:x}",
                        m.dev(),
                        m.ino()
                    ));
                }
            }
            Some(format!("{modified:x}"))
        });
        Self {
            path,
            folder,
            size: meta.map_or(0, fs::Metadata::len),
            read_only: meta.is_some_and(|m| m.permissions().readonly()),
            stamp,
        }
    }
}

fn message(e: io::Error) -> String {
    match e.kind() {
        io::ErrorKind::AlreadyExists => tr("file.existsAny").into(),
        io::ErrorKind::NotFound => tr("file.missing").into(),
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
        if self.path.symlink_metadata().is_ok_and(|m| m.is_symlink()) {
            return Err(tr("file.symlink").into());
        }
        let mut path = self.path.clone();
        for part in relative.split('/') {
            let mut parts = Path::new(part).components();
            if !matches!(parts.next(), Some(Component::Normal(_)))
                || parts.next().is_some()
                || part.eq_ignore_ascii_case(".git")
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

    // Project discovery skips bundled tools and dependencies without hiding
    // them from the file tree. Keep in sync with projectFile in demand.ts.
    pub(crate) fn walk_projects(
        &self,
        mut descend: impl FnMut(&Path) -> bool,
        visit: impl FnMut(&str, bool, &fs::DirEntry),
    ) -> Result<bool, String> {
        self.walk_filtered(
            |path| {
                let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
                !name.starts_with('.')
                    && !matches!(
                        name,
                        "vendor" | "third_party" | "vcpkg_installed" | "lua_modules" | "testdata"
                    )
                    && descend(path)
            },
            visit,
        )
    }

    fn walk_filtered(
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
                // Only another listable entry proves that the tree is incomplete.
                if count >= MAX_ENTRIES {
                    return Ok(true);
                }
                count += 1;
                visit(relative, meta.is_dir(), &child);
                if meta.is_dir() && descend(&path) {
                    pending.push(path);
                }
            }
        }
        Ok(false)
    }

    /// Probe only filenames requested by the TypeScript resolver. Links may
    /// enter another package in the same selected workspace (including pnpm's
    /// hidden store). This exception never applies to ordinary reads or writes.
    pub fn script_types(
        &self,
        paths: Vec<String>,
    ) -> Result<std::collections::BTreeMap<String, String>, String> {
        let base = self.directory()?;
        let mut files = std::collections::BTreeMap::new();
        let mut bytes = 0;
        for path in paths.into_iter().take(512) {
            if !path.split('/').any(|s| s == "node_modules")
                || path.contains(['\\', ':', '\0'])
                || path.len() > 2048
                || path
                    .split('/')
                    .any(|s| matches!(s, "" | "." | ".." | ".git"))
                || !matches!(
                    path.rsplit('.').next(),
                    Some(
                        "ts" | "tsx"
                            | "mts"
                            | "cts"
                            | "js"
                            | "jsx"
                            | "mjs"
                            | "cjs"
                            | "json"
                            | "vue"
                            | "map"
                    )
                )
            {
                continue;
            }
            // pnpm stores a package's dependencies alongside its real directory.
            // Retain the logical node_modules chain in the language service.
            let Ok(real) = base.join(&path).canonicalize().or_else(|err| {
                let Some((prefix, tail)) = path.rsplit_once("/node_modules/") else {
                    return Err(err);
                };
                if !prefix.split('/').any(|s| s == "node_modules") {
                    return Err(err);
                }
                let pkg = base.join(prefix).canonicalize()?;
                let Some(mut siblings) = pkg.parent() else {
                    return Err(err);
                };
                if siblings
                    .file_name()
                    .is_some_and(|n| n.to_string_lossy().starts_with('@'))
                {
                    let Some(parent) = siblings.parent() else {
                        return Err(err);
                    };
                    siblings = parent;
                }
                if !siblings.ends_with("node_modules")
                    || !siblings.starts_with(base)
                    || !siblings.components().any(|p| p.as_os_str() == ".pnpm")
                {
                    return Err(err);
                }
                siblings.join(tail).canonicalize()
            }) else {
                continue;
            };
            let Ok(relative) = real.strip_prefix(base) else {
                continue;
            };
            let Some(name) = relative.to_str() else {
                continue;
            };
            let name = name.replace('\\', "/");
            if name
                .split('/')
                .any(|p| matches!(p, ".git" | ".ssh" | ".env"))
                || Path::new(&name).extension() != Path::new(&path).extension()
                || !real
                    .metadata()
                    .is_ok_and(|m| m.is_file() && m.len() + bytes <= 8_000_000)
            {
                continue;
            }
            if let Ok(text) = self.read(&name) {
                bytes += text.len() as u64;
                files.insert(path, text);
            }
        }
        Ok(files)
    }

    pub fn poms(&self) -> Result<Vec<String>, String> {
        self.directory()?;
        let mut poms = vec![];
        self.walk_projects(
            |_| true,
            |relative, folder, child| {
                if !folder && child.file_name() == "pom.xml" {
                    poms.push(relative.replace('\\', "/"));
                }
            },
        )?;
        poms.sort_by_cached_key(|p| (p.matches('/').count(), p.clone()));
        Ok(poms)
    }

    fn entry(&self, relative: &str) -> Result<Option<Entry>, String> {
        let path = self.resolve(relative)?;
        match path.symlink_metadata() {
            Ok(m) if m.is_file() || m.is_dir() => Ok(Some(Entry::new(
                relative.to_owned(),
                m.is_dir(),
                m.is_file().then_some(&m),
            ))),
            Ok(_) => Ok(None),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(message(e)),
        }
    }

    pub fn entries(&self, paths: Vec<String>) -> Result<Vec<Entry>, String> {
        paths
            .iter()
            .filter_map(|p| self.entry(p).transpose())
            .collect()
    }

    pub fn list(&self) -> Result<Snapshot, String> {
        let mut entries = vec![];
        let mut truncated = false;
        let mut branch = None;
        if let Some(file) = &self.single {
            if let Some(entry) = self.entry(file)? {
                entries.push(entry);
            }
        } else {
            truncated = self.walk_filtered(
                |_| true,
                |relative, folder, child| {
                    let meta = (!folder).then(|| child.metadata().ok()).flatten();
                    entries.push(Entry::new(
                        relative.replace('\\', "/"),
                        folder,
                        meta.as_ref(),
                    ));
                },
            )?;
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
        let meta = path.metadata().map_err(message)?;
        if !meta.is_file() {
            return Err(tr("file.missing").into());
        }
        if meta.len() > MAX_FILE {
            return Err(tr("file.maxSize").into());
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
        Ok(Entry::new(relative.to_owned(), true, None))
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
            ".tools/examples/pom.xml",
            "app/vendor/example/pom.xml",
            "app/third_party/demo/pom.xml",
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
        assert!(root
            .list()
            .unwrap()
            .entries
            .iter()
            .any(|entry| entry.path == ".tools/examples/pom.xml"));
    }

    #[test]
    #[cfg(unix)]
    fn script_probes_allow_only_in_tree_linked_sources() {
        use std::os::unix::fs::symlink;
        let d = tempfile::tempdir().unwrap();
        let root = Root::new(d.path().into(), false).unwrap();
        let modules = d.path().join("node_modules");
        let store = modules.join(".pnpm/p@1/node_modules/p");
        fs::create_dir_all(&store).unwrap();
        fs::write(store.join("index.d.ts"), "export type Rain = boolean").unwrap();
        symlink(&store, modules.join("p")).unwrap();
        let other = tempfile::tempdir().unwrap();
        fs::write(other.path().join("index.d.ts"), "private").unwrap();
        symlink(other.path(), modules.join("outside")).unwrap();
        let nested = "node_modules/p/node_modules/q/index.d.ts";
        let sibling = store.parent().unwrap().join("q");
        fs::create_dir(&sibling).unwrap();
        fs::write(sibling.join("index.d.ts"), "export type Temp=number").unwrap();
        assert_eq!(
            root.script_types(vec![nested.into()]).unwrap()[nested],
            "export type Temp=number"
        );
        let good = "node_modules/p/index.d.ts";
        let result = root
            .script_types(vec![
                good.into(),
                "node_modules/outside/index.d.ts".into(),
                "node_modules/../index.d.ts".into(),
            ])
            .unwrap();
        assert_eq!(result.len(), 1);
        assert!(result.contains_key(good));
        assert!(root.read(good).is_err());
        assert!(root.save(good, None, "").is_err());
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
