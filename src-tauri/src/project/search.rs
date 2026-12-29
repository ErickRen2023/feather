//! File search is independent of the project tree and language index. The first
//! window carries previews. Later windows re-read only their files and verify
//! the normalized snapshot, so dense matches don't allocate one object per hit.
use super::{Root, IGNORED};
use crate::i18n::tr;
use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
use ignore::gitignore::{Gitignore, GitignoreBuilder};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{sync_channel, Receiver, SyncSender},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

const PAGE: usize = 80;
type Reply = Result<Batch, String>;

#[derive(Deserialize)]
pub struct Request {
    query: String,
    sensitive: bool,
    word: bool,
    regex: bool,
    directory: String,
    include: String,
    exclude: String,
    ignored: bool,
    // Only dirty buffers are supplied in project mode. In open mode this
    // contains all open buffers. Every path is relative to the active grant.
    open: bool,
    buffers: BTreeMap<String, String>,
    targets: Option<Vec<Target>>,
}

#[derive(Deserialize)]
struct Target {
    path: String,
    skip: usize,
    hash: String,
}

#[derive(Default, Serialize)]
pub struct Batch {
    files: Vec<File>,
    scanned: usize,
    binary: usize,
    large: usize,
    failed: usize,
    errors: Vec<String>,
    done: bool,
}
#[derive(Serialize)]
struct File {
    path: String,
    hash: String,
    count: usize,
    hits: Vec<Hit>,
}
#[derive(Serialize)]
struct Hit {
    from: usize,
    to: usize,
    line: usize,
    column: usize,
    before: String,
    matched: String,
    after: String,
}

fn masks(patterns: &str) -> Result<GlobSet, String> {
    let mut set = GlobSetBuilder::new();
    for p in patterns.split(',').map(str::trim).filter(|p| !p.is_empty()) {
        let mut pattern = if p.contains('/') {
            p.trim_start_matches('/').to_string()
        } else {
            format!("**/{p}")
        };
        if pattern.ends_with('/') {
            pattern.push_str("**");
        }
        set.add(
            GlobBuilder::new(&pattern)
                .literal_separator(true)
                .build()
                .map_err(|e| e.to_string())?,
        );
    }
    set.build().map_err(|e| e.to_string())
}

struct Scanner<'a> {
    root: &'a Root,
    request: Request,
    pattern: Regex,
    include: GlobSet,
    exclude: GlobSet,
    batch: Batch,
    remaining: usize,
    sent: bool,
    last: Instant,
    cancel: &'a AtomicBool,
    tx: &'a SyncSender<Reply>,
}

impl Scanner<'_> {
    fn check(&mut self) -> Result<(), String> {
        if self.cancel.load(Ordering::Relaxed) {
            return Err(tr("project.changed").into());
        }
        if self.batch.files.len() >= 512
            || (!self.sent && !self.batch.files.is_empty())
            || self.last.elapsed() >= Duration::from_millis(60)
        {
            self.tx
                .send(Ok(std::mem::take(&mut self.batch)))
                .map_err(|_| tr("project.changed"))?;
            self.last = Instant::now();
            self.sent = true;
        }
        Ok(())
    }

    fn failed(&mut self, path: &str) {
        self.batch.failed += 1;
        if self.batch.errors.len() < 5 {
            self.batch.errors.push(path.to_owned());
        }
    }

    fn accepts(&self, path: &str) -> bool {
        let dir = &self.request.directory;
        (dir.is_empty()
            || path
                .strip_prefix(dir)
                .is_some_and(|tail| tail.starts_with('/')))
            && (self.include.is_empty() || self.include.is_match(path))
            && !self.exclude.is_match(path)
    }

    fn file(&mut self, path: &str, target: Option<&Target>) -> Result<(), String> {
        self.check()?;
        if !self.accepts(path) {
            return Ok(());
        }
        let text = if let Some(text) = self.request.buffers.get(path) {
            text.clone()
        } else {
            let bytes = match self.root.read_bytes(path) {
                Ok(bytes) => bytes,
                Err(e) if e == tr("file.maxSize") => {
                    self.batch.large += 1;
                    return Ok(());
                }
                Err(_) => {
                    self.failed(path);
                    return Ok(());
                }
            };
            if bytes.contains(&0) {
                self.batch.binary += 1;
                return Ok(());
            }
            let Ok(mut raw) = String::from_utf8(bytes) else {
                self.failed(path);
                return Ok(());
            };
            if raw.starts_with('\u{feff}') {
                raw.remove(0);
            }
            if raw.contains('\r') {
                raw.replace("\r\n", "\n").replace('\r', "\n")
            } else {
                raw
            }
        };
        self.batch.scanned += 1;
        let mut count = 0;
        let mut hits = vec![];
        let skip = target.map_or(0, |t| t.skip);
        let (mut byte, mut pos, mut line, mut line_start) = (0, 0, 1, 0);
        for m in self.pattern.find_iter(&text) {
            if self.cancel.load(Ordering::Relaxed) {
                return Err(tr("project.changed").into());
            }
            if self.request.word {
                let ident = |c: char| c == '_' || c.is_alphanumeric() || c == '$';
                if text[..m.start()].chars().next_back().is_some_and(ident)
                    || text[m.end()..].chars().next().is_some_and(ident)
                {
                    continue;
                }
            }
            count += 1;
            if count <= skip || self.remaining == 0 {
                continue;
            }
            for c in text[byte..m.start()].chars() {
                pos += c.len_utf16();
                if c == '\n' {
                    line += 1;
                    line_start = pos;
                }
            }
            byte = m.start();
            let before = text[..m.start()]
                .chars()
                .rev()
                .take_while(|c| *c != '\n')
                .take(14)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            let matched = m.as_str().chars().take(100).collect();
            let after = text[m.end()..]
                .chars()
                .take_while(|c| *c != '\n')
                .take(80)
                .collect();
            hits.push(Hit {
                from: pos,
                to: pos + m.as_str().encode_utf16().count(),
                line,
                column: pos - line_start + 1,
                before,
                matched,
                after,
            });
            self.remaining -= 1;
        }
        if count > 0 || target.is_some() {
            let hash = Sha256::digest(text.as_bytes()).iter().fold(
                String::with_capacity(64),
                |mut s, b| {
                    use std::fmt::Write;
                    write!(s, "{b:02x}").unwrap();
                    s
                },
            );
            if target.is_some_and(|t| t.hash != hash) {
                return Err(tr("search.stale").into());
            }
            self.batch.files.push(File {
                path: path.to_owned(),
                hash,
                count,
                hits,
            });
        }
        Ok(())
    }

    // Read ignore files through Root as well. WalkBuilder's implicit parent,
    // global Git and symlinked ignore-file reads would exceed the folder grant.
    fn walk(&mut self, dir: &Path, rules: &mut Vec<Gitignore>) -> Result<(), String> {
        let base = self.root.directory()?;
        let relative = dir
            .strip_prefix(base)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        if !dir.symlink_metadata().is_ok_and(|m| m.is_dir())
            || (!relative.is_empty() && self.root.resolve(&relative).as_deref() != Ok(dir))
        {
            self.failed(&relative);
            return Ok(());
        }
        let Ok(entries) = fs::read_dir(dir) else {
            self.failed(if relative.is_empty() { "." } else { &relative });
            return Ok(());
        };
        let depth = rules.len();
        if !self.request.ignored {
            for name in [".gitignore", ".ignore"] {
                let path = dir.join(name);
                match path.symlink_metadata() {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                    Ok(m) if !m.is_file() => continue,
                    _ => (),
                }
                let name = path
                    .strip_prefix(base)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                let mut builder = GitignoreBuilder::new(dir);
                let Ok(text) = self.root.read(&name) else {
                    self.failed(&name);
                    continue;
                };
                for line in text.lines() {
                    if builder.add_line(None, line).is_err() {
                        self.failed(&name);
                    }
                }
                match builder.build() {
                    Ok(g) => rules.push(g),
                    Err(_) => self.failed(&name),
                }
            }
        }
        for child in entries {
            self.check()?;
            let Ok(child) = child else {
                self.failed(&relative);
                continue;
            };
            let path = child.path();
            let Some(raw) = path.strip_prefix(base).unwrap().to_str() else {
                self.failed(&relative);
                continue;
            };
            let rel = if cfg!(windows) {
                raw.replace('\\', "/")
            } else {
                raw.to_owned()
            };
            let Ok(kind) = child.file_type() else {
                self.failed(&rel);
                continue;
            };
            let folder = kind.is_dir();
            let name = child.file_name();
            let name = name.to_str().unwrap_or_default();
            if (!folder && !kind.is_file())
                || IGNORED.contains(&name)
                || name.eq_ignore_ascii_case(".git")
                || (folder
                    && name == "env"
                    && (path.join("pyvenv.cfg").is_file() || path.join("conda-meta").is_dir()))
            {
                continue;
            }
            if folder && !self.request.directory.is_empty() {
                let scope = &self.request.directory;
                if scope != &rel
                    && !scope.starts_with(&format!("{rel}/"))
                    && !rel.starts_with(&format!("{scope}/"))
                {
                    continue;
                }
            }
            if rules
                .iter()
                .rev()
                .map(|g| g.matched(&path, folder))
                .find(|m| !m.is_none())
                .is_some_and(|m| m.is_ignore())
            {
                continue;
            }
            if folder {
                self.walk(&path, rules)?;
            } else if !self.request.buffers.contains_key(&rel) {
                self.file(&rel, None)?;
            }
        }
        rules.truncate(depth);
        Ok(())
    }
}

fn run(root: &Root, request: Request, cancel: &AtomicBool, tx: &SyncSender<Reply>) -> Reply {
    if request.query.is_empty() {
        return Err(tr("search.empty").into());
    }
    if !request.directory.is_empty() {
        root.resolve(&request.directory)?;
    }
    let source = if request.regex {
        request.query.clone()
    } else {
        regex::escape(&request.query)
    };
    let pattern = RegexBuilder::new(&source)
        .case_insensitive(!request.sensitive)
        .multi_line(true)
        .build()
        .map_err(|e| e.to_string())?;
    let mut scan = Scanner {
        root,
        pattern,
        include: masks(&request.include)?,
        exclude: masks(&request.exclude)?,
        request,
        batch: Batch::default(),
        remaining: PAGE,
        sent: false,
        last: Instant::now(),
        cancel,
        tx,
    };
    if let Some(targets) = scan.request.targets.take() {
        for t in targets {
            scan.file(&t.path, Some(&t))?;
        }
    } else {
        // Search drafts first (including deleted files) and suppress their disk
        // copies even if filters reject the draft or the copy changes mid-scan.
        let drafts: Vec<_> = scan.request.buffers.keys().cloned().collect();
        for p in &drafts {
            if root.resolve(p).is_err() {
                scan.failed(p);
                continue;
            }
            scan.file(p, None)?;
        }
        if !scan.request.open {
            if let Some(single) = &root.single {
                if drafts.is_empty() {
                    scan.file(single, None)?;
                }
            } else {
                scan.walk(root.directory()?, &mut vec![])?;
            }
        }
    }
    scan.batch.done = true;
    Ok(scan.batch)
}

struct Job {
    ticket: u64,
    cancel: Arc<AtomicBool>,
    rx: Arc<Mutex<Receiver<Reply>>>,
}
impl Drop for Job {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Relaxed);
    }
}

#[derive(Default)]
pub struct Service(Mutex<(u64, Option<Job>, u64)>);
impl Service {
    pub fn reset(&self, id: u64) {
        *self.0.lock().unwrap() = (id, None, 0);
    }
    pub fn cancel(&self, id: u64, ticket: u64) {
        let mut state = self.0.lock().unwrap();
        if state.0 == id {
            state.2 = state.2.max(ticket);
        }
        if state.0 == id && state.1.as_ref().is_some_and(|j| j.ticket == ticket) {
            state.1 = None;
        }
    }
    pub fn next(&self, root: Root, ticket: u64, request: Option<Request>) -> Reply {
        let id = root.id;
        let rx = {
            let mut state = self.0.lock().unwrap();
            if state.0 != id {
                return Err(tr("project.changed").into());
            }
            if let Some(request) = request {
                if ticket <= state.2 {
                    return Err(tr("project.changed").into());
                }
                state.2 = ticket;
                let (tx, rx) = sync_channel(2);
                let cancel = Arc::new(AtomicBool::new(false));
                let flag = cancel.clone();
                std::thread::Builder::new()
                    .name("file-search".into())
                    .spawn(move || {
                        let result = run(&root, request, &flag, &tx);
                        let _ = tx.send(result);
                    })
                    .map_err(|e| e.to_string())?;
                state.1 = Some(Job {
                    ticket,
                    cancel,
                    rx: Arc::new(Mutex::new(rx)),
                });
            }
            state
                .1
                .as_ref()
                .filter(|j| j.ticket == ticket)
                .ok_or(tr("project.changed"))?
                .rx
                .clone()
        };
        let batch = rx
            .lock()
            .unwrap()
            .recv()
            .map_err(|_| tr("project.changed"))?;
        if !matches!(&batch, Ok(b) if !b.done) {
            self.cancel(id, ticket);
        }
        batch
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn request(query: &str) -> Request {
        serde_json::from_value(json!({
            "query":query,"sensitive":false,"word":false,"regex":false,
            "directory":"","include":"","exclude":"","ignored":false,"open":false,"buffers":{}
        }))
        .unwrap()
    }
    fn search(root: &Root, q: Request) -> Reply {
        let service = Service::default();
        service.reset(root.id);
        let mut result = Batch::default();
        let mut request = Some(q);
        loop {
            let mut b = service.next(root.clone(), 1, request.take())?;
            result.scanned += b.scanned;
            result.files.append(&mut b.files);
            result.binary += b.binary;
            result.large += b.large;
            result.failed += b.failed;
            if b.done {
                return Ok(result);
            }
        }
    }
    #[test]
    fn count_and_retrieve_every_utf16_range_across_pages() {
        let dir = tempfile::tempdir().unwrap();
        let root = Root::new(dir.path().into(), false).unwrap();
        let path = "中文 🌐 [1].ts";
        for count in [149, 150, 151, 500, 10000] {
            let text = format!(
                "\u{feff}{}\r\n{}",
                "z".repeat(350001),
                "🙂 x爱\r\n".repeat(count)
            );
            fs::write(dir.path().join(path), text).unwrap();
            let mut offset = 0;
            let mut page = request("x爱");
            loop {
                let b = search(&root, page).unwrap();
                assert_eq!(b.files.len(), 1);
                let file = &b.files[0];
                assert_eq!(file.count, count);
                assert_eq!(file.hits.len(), PAGE.min(count - offset));
                for h in &file.hits {
                    let start = 350002 + offset * 6 + 3;
                    assert_eq!(
                        (h.from, h.to, h.line, h.column),
                        (start, start + 2, offset + 2, 4)
                    );
                    assert_eq!(h.matched, "x爱");
                    offset += 1;
                }
                if offset == count {
                    break;
                }
                page = request("x爱");
                page.targets = Some(vec![Target {
                    path: path.into(),
                    hash: file.hash.clone(),
                    skip: offset,
                }]);
            }
        }
    }

    #[test]
    fn respects_drafts_ignore_rules_filters_denials_and_single_file_grants() {
        let dir = tempfile::tempdir().unwrap();
        let root = Root::new(dir.path().into(), false).unwrap();
        root.mkdir("a b").unwrap();
        for path in [
            "a b/one.ts",
            "a b/gone.ts",
            "a b/other.go",
            "a b/test.ts",
            "skip.ts",
            "keep.ts",
        ] {
            root.save(path, None, "token TOKEN tokens 子token $token")
                .unwrap();
        }
        root.save(".gitignore", None, "skip.ts\n").unwrap();
        root.save("a b/.ignore", None, "gone.ts\n").unwrap();
        root.mkdir("node_modules").unwrap();
        root.save("node_modules/lib.ts", None, "token").unwrap();
        fs::write(dir.path().join("binary"), [1, 0, 5]).unwrap();
        fs::write(dir.path().join("bad"), [255]).unwrap();
        fs::File::create(dir.path().join("large"))
            .unwrap()
            .set_len(super::super::MAX_FILE + 1)
            .unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.path().join("keep.ts"), dir.path().join("alias.ts"))
            .unwrap();
        let b = search(&root, request("token")).unwrap();
        assert_eq!((b.files.len(), b.failed, b.binary, b.large), (4, 1, 1, 1));
        let mut q = request("to.en");
        q.directory = "a b".into();
        q.include = "*.ts, *.java".into();
        q.exclude = "**/test.*".into();
        q.word = true;
        q.regex = true;
        q.sensitive = true;
        let b = search(&root, q).unwrap();
        assert_eq!(b.files.len(), 1);
        assert_eq!(b.files[0].path, "a b/one.ts");
        assert_eq!(b.files[0].count, 1);
        let mut q = request("token");
        q.buffers.insert("keep.ts".into(), "deleted".into());
        q.buffers.insert("a b/other.go".into(), "token".into());
        q.buffers.insert("unsaved.ts".into(), "token".into());
        let b = search(&root, q).unwrap();
        assert_eq!(b.files.iter().map(|g| g.count).sum::<usize>(), 12);
        assert_eq!(b.files.len(), 4);
        let single = Root::new(dir.path().join("keep.ts"), true).unwrap();
        assert_eq!(search(&single, request("token")).unwrap().files.len(), 1);
        let mut q = request("token");
        q.targets = Some(vec![Target {
            path: "skip.ts".into(),
            skip: 0,
            hash: String::new(),
        }]);
        assert_eq!(search(&single, q).unwrap().failed, 1);
        let mut q = request("token");
        q.directory = "../".into();
        assert!(search(&root, q).is_err());
        let mut q = request("[");
        q.regex = true;
        assert!(search(&root, q).is_err());
    }
    #[test]
    fn page_snapshots_cancellation_and_old_project_ids() {
        let dir = tempfile::tempdir().unwrap();
        let root = Root::new(dir.path().into(), false).unwrap();
        for i in 0..30 {
            fs::write(dir.path().join(i.to_string()), "test".repeat(300)).unwrap();
        }
        let service = Service::default();
        service.reset(root.id);
        let b = service
            .next(root.clone(), 1, Some(request("test")))
            .unwrap();
        assert!(!b.done);
        let file = &b.files[0];
        fs::write(dir.path().join(&file.path), "new").unwrap();
        let mut q = request("test");
        q.targets = Some(vec![Target {
            path: file.path.clone(),
            skip: 80,
            hash: file.hash.clone(),
        }]);
        assert!(search(&root, q).is_err());
        service.cancel(root.id, 1);
        assert!(service.next(root.clone(), 1, None).is_err());
        service.cancel(root.id, 3);
        assert!(service
            .next(root.clone(), 2, Some(request("test")))
            .is_err());
        // Switch while the front end has consumed just the first batch.
        let next_dir = tempfile::tempdir().unwrap();
        let next = Root::new(next_dir.path().into(), false).unwrap();
        next.save("new.txt", None, "fresh").unwrap();
        let first = service
            .next(root.clone(), 4, Some(request("test")))
            .unwrap();
        assert!(!first.done);
        let cancelled = service.0.lock().unwrap().1.as_ref().unwrap().cancel.clone();
        service.reset(next.id);
        assert!(cancelled.load(Ordering::Relaxed));
        assert!(service.next(root.clone(), 4, None).is_err());
        let fresh = service
            .next(next.clone(), 1, Some(request("fresh")))
            .unwrap();
        assert_eq!(fresh.files[0].path, "new.txt");
        service.reset(0);
        assert!(service.next(next, 1, None).is_err());
        assert!(service.next(root, 4, Some(request("test"))).is_err());
    }
}
