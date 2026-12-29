//! Session grants are issued by the desktop, keyed by project id, language
//! and module. No executable or option from a query can modify a grant.
mod ecosystems;
mod install;
mod model;
use crate::{
    i18n::tr,
    job::Job,
    lsp::{uri, Connection, Lines},
    project::Root,
};
use model::Model;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    env,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use url::Url;

#[derive(Default, Deserialize, Clone)]
#[serde(default)]
struct Config {
    server: String,
    sdk: String,
    includes: Vec<String>,
    features: Vec<String>,
}
#[derive(Serialize)]
struct Tools {
    server: Option<PathBuf>,
    sdk: Option<PathBuf>,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Request {
    kind: String,
    language: String,
    module: String,
    config: Config,
    path: String,
    text: String,
    pos: usize,
    operation: String,
    query: String,
    buffers: BTreeMap<String, String>,
    changes: BTreeMap<String, u8>,
}
fn invalid() -> String {
    tr("file.invalidPath").into()
}
pub(crate) fn find(root: &Path, name: &str, custom: &str) -> Option<PathBuf> {
    let mut dirs = env::split_paths(&env::var_os("PATH").unwrap_or_default()).collect::<Vec<_>>();
    if let Some(home) = env::var_os("HOME") {
        let dir = PathBuf::from(home);
        for bin in [
            ".cargo/bin",
            ".dotnet/tools",
            ".local/bin",
            "Library/Caches/feather-tools/cargo/bin",
        ] {
            dirs.push(dir.join(bin));
        }
    }
    if !cfg!(windows) {
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from))
    }
    let candidates = if custom.is_empty() {
        dirs.into_iter()
            .map(|d| {
                d.join(if name.ends_with(".bat") {
                    name.to_owned()
                } else {
                    format!("{name}{}", env::consts::EXE_SUFFIX)
                })
            })
            .collect()
    } else {
        vec![PathBuf::from(custom)]
    };
    candidates.into_iter().find(|p| {
        if !p.is_absolute() || !p.is_file() || !p.canonicalize().is_ok_and(|c| !c.starts_with(root))
        {
            return false;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if !p
                .metadata()
                .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
            {
                return false;
            }
        }
        true
    })
}
fn tools(root: &Path, r: &Request) -> Result<Tools, String> {
    let (server, sdk) = match r.language.as_str() {
        "rust" => ("rust-analyzer", "cargo"),
        "cpp" => ("clangd", "clang++"),
        "c" => ("clangd", "clang"),
        "swift" => ("sourcekit-lsp", "swift"),
        "kotlin" => ("kotlin-lsp", "java"),
        "csharp" => ("csharp-ls", "dotnet"),
        "php" => ("phpactor", "php"),
        "ruby" => ("ruby-lsp", "ruby"),
        "lua" => ("lua-language-server", "lua"),
        "shellscript" => ("bash-language-server", "bash"),
        _ => return Err(invalid()),
    };
    Ok(Tools {
        server: find(root, server, &r.config.server).or_else(|| {
            if r.language != "kotlin" || !r.config.server.is_empty() {
                return None;
            }
            ["kotlin-lsp.sh", "kotlin-language-server"]
                .into_iter()
                .find_map(|name| find(root, name, ""))
        }),
        sdk: find(root, sdk, &r.config.sdk),
    })
}
type Key = (String, String);
#[derive(Default)]
struct State {
    id: u64,
    grants: HashMap<Key, Arc<Session>>,
    pending: HashMap<Key, Arc<Job>>,
}
#[derive(Default)]
pub struct Service(Mutex<State>);
struct Session {
    model: Model,
    connection: Mutex<Option<Connection>>,
    revision: Arc<AtomicU64>,
}
impl Session {
    fn stop(&self) {
        self.revision.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut conn) = self.connection.try_lock() {
            conn.take();
        }
    }
    fn run(&self, root: &Root, r: Request) -> Result<Value, String> {
        let model = &self.model;
        match r.kind.as_str() {
            // Only inform an existing, trusted server. Disk changes must
            // never start a language server or extend a module's grant.
            "changes" => {
                let mut guard = self.connection.lock().unwrap();
                if let Some(conn) = guard.as_mut() {
                    let mut changes = Vec::new();
                    for (path, kind) in r.changes {
                        let Ok(file) = root.resolve(&path) else {
                            continue;
                        };
                        if !(1..=3).contains(&kind) || !file.starts_with(&model.directory) {
                            continue;
                        }
                        let name = uri(&file)?;
                        conn.published.remove(&name);
                        changes.push(json!({"uri": name, "type": kind}));
                    }
                    if !changes.is_empty() {
                        conn.notify(
                            "workspace/didChangeWatchedFiles",
                            json!({"changes": changes}),
                        )?;
                    }
                }
                return Ok(Value::Null);
            }
            "open" => return Ok(json!(model.read(root, &r.path)?)),
            "children" => return model.children(&r.path),
            "query" => (),
            _ => return Err(invalid()),
        }
        if !matches!(
            r.operation.as_str(),
            "definition"
                | "implementation"
                | "references"
                | "documentSymbol"
                | "workspace/symbol"
                | "completion"
                | "signatureHelp"
                | "hover"
                | "documentHighlight"
                | "diagnostics"
        ) {
            return Err(invalid());
        }
        let mut guard = self.connection.lock().unwrap();
        if self.revision.load(Ordering::SeqCst) != 0 {
            return Err(tr("project.changed").into());
        }
        if guard
            .as_mut()
            .is_none_or(|c| c.disconnected || !matches!(c.child.try_wait(), Ok(None)))
        {
            guard.take();
            let exe = model.tools.server.as_ref().ok_or(tr("reading.server"))?;
            let mut cmd = model.command(exe);
            cmd.args(&model.arguments);
            *guard = Some(Connection::start(
                cmd,
                self.revision.clone(),
                0,
                &model.language,
                &uri(&model.directory)?,
                model.options.clone(),
            )?);
        }
        let connection = guard.as_mut().unwrap();
        let result = query(connection, root, model, r);
        if connection.obsolete() || connection.disconnected {
            guard.take();
        }
        result
    }
}
impl Service {
    pub fn reset(&self, id: u64) {
        let previous = std::mem::replace(
            &mut *self.0.lock().unwrap(),
            State {
                id,
                ..State::default()
            },
        );
        for (_, job) in previous.pending {
            job.stop()
        }
        for (_, session) in previous.grants {
            session.stop()
        }
    }
    pub fn action(
        &self,
        root: &Root,
        config: &Path,
        r: Request,
        confirm: impl FnOnce(&str) -> bool,
    ) -> Result<Value, String> {
        let base = root.directory()?;
        let key = (r.language.clone(), r.module.clone());
        let mut state = self.0.lock().unwrap();
        if state.id != root.id {
            return Err(tr("project.changed").into());
        }
        if r.kind == "probe" {
            return Ok(json!(install::cached(config, base, &r, tools(base, &r)?)));
        }
        if r.kind == "stop" {
            if let Some(job) = state.pending.remove(&key) {
                job.stop()
            }
            if let Some(session) = state.grants.remove(&key) {
                session.stop()
            }
            return Ok(Value::Null);
        }
        if r.kind == "idle" {
            if let Some(session) = state.grants.get(&key) {
                if let Ok(mut conn) = session.connection.try_lock() {
                    conn.take();
                }
            }
            return Ok(Value::Null);
        }
        if !matches!(r.kind.as_str(), "trust" | "install") {
            let session = state.grants.get(&key).ok_or(tr("reading.trust"))?.clone();
            drop(state);
            return session.run(root, r);
        }
        if state.pending.contains_key(&key) {
            return Err(tr("reading.starting").into());
        }
        let dir = if r.module.is_empty() {
            base.to_owned()
        } else {
            root.resolve(&r.module)?
        };
        if !dir.is_dir() {
            return Err(invalid());
        }
        if r.kind == "install" {
            let job = Arc::new(Job::default());
            state.pending.insert(key.clone(), job.clone());
            drop(state);
            let result = install::install(config, base, &r, &job, confirm);
            let mut state = self.0.lock().unwrap();
            if state.id != root.id || job.stopped() {
                return Err(tr("project.changed").into());
            }
            state.pending.remove(&key);
            if !result? {
                return Ok(Value::Null);
            }
            return Ok(json!(install::cached(config, base, &r, tools(base, &r)?)));
        }
        let choice = install::cached(config, base, &r, tools(base, &r)?);
        let server = choice.server.as_ref().ok_or(tr("reading.server"))?;
        let prompt = format!(
            "{}\n{}\n{}\n{}\n{}",
            tr("reading.confirm"),
            dir.display(),
            server.display(),
            choice.sdk.as_deref().unwrap_or(Path::new("")).display(),
            r.config.includes.join("\n")
        );
        let job = Arc::new(Job::default());
        state.pending.insert(key.clone(), job.clone());
        drop(state);
        let result = if confirm(&prompt) && !job.stopped() {
            Model::new(dir, r.language, choice, &r.config, &job, root).map(Some)
        } else {
            Ok(None)
        };
        let mut state = self.0.lock().unwrap();
        if state.id != root.id || job.stopped() {
            return Err(tr("project.changed").into());
        }
        state.pending.remove(&key);
        let Some(model) = result? else {
            return Ok(Value::Null);
        };
        let status = json!({"dependencies":model.dependencies,"tools":model.tools});
        let grant = Session {
            model,
            connection: Mutex::default(),
            revision: Arc::default(),
        };
        if let Some(old) = state.grants.insert(key, Arc::new(grant)) {
            old.stop()
        }
        Ok(status)
    }
}

fn identifier(text: &str, pos: usize) -> String {
    let units = text.encode_utf16().collect::<Vec<_>>();
    let valid = |v: u16| v == 95 || v >= 128 || (v as u8).is_ascii_alphanumeric();
    let mut a = pos.min(units.len());
    let mut b = a;
    while a > 0 && valid(units[a - 1]) {
        a -= 1
    }
    while b < units.len() && valid(units[b]) {
        b += 1
    }
    String::from_utf16_lossy(&units[a..b])
}
fn query(conn: &mut Connection, root: &Root, model: &Model, r: Request) -> Result<Value, String> {
    let virtual_uri = model
        .virtual_files
        .lock()
        .unwrap()
        .get(&r.path)
        .map(|v| v.0.clone());
    let active = if let Some(name) = virtual_uri {
        name
    } else {
        uri(&model.file(root, &r.path)?)?
    };
    let text = if r.path.starts_with("external:/") {
        model.read(root, &r.path)?
    } else {
        r.text
    };
    let mut open = HashMap::new();
    open.insert(active.clone(), text);
    for (name, text) in r.buffers {
        if name != r.path
            && !name.starts_with("external:/")
            && (r.module.is_empty()
                || name
                    .strip_prefix(&r.module)
                    .is_some_and(|s| s.starts_with('/')))
            && model::source_file(&r.language, Path::new(&name))
        {
            open.insert(uri(&root.resolve(&name)?)?, text);
        }
    }
    // clangd caches preambles. A header edit can arrive while the header
    // itself is active, so also reparse when returning to an open caller.
    let reparse = matches!(model.language.as_str(), "c" | "cpp")
        && (conn.last_active != active
            || conn.documents.len() != open.len()
            || open
                .iter()
                .any(|(name, text)| name != &active && conn.documents.get(name) != Some(text)));
    for closed in conn
        .documents
        .keys()
        .filter(|uri| !open.contains_key(*uri) || (reparse && *uri == &active))
        .cloned()
        .collect::<Vec<_>>()
    {
        conn.notify(
            "textDocument/didClose",
            json!({"textDocument":{"uri":closed}}),
        )?;
        conn.documents.remove(&closed);
        conn.published.remove(&closed);
    }
    for (name, text) in &open {
        if name != &active {
            conn.update(name, text)?
        }
    }
    conn.update(&active, &open[&active])?;
    conn.last_active.clone_from(&active);
    let lines = Lines::new(&open[&active]);
    let doc = json!({"uri":active});
    let op = &r.operation;
    let mut params = json!({"textDocument":doc,"position":lines.position(r.pos)});
    let mut method = format!("textDocument/{op}");
    match op.as_str() {
        "references" => params["context"] = json!({"includeDeclaration":false}),
        "workspace/symbol" => {
            method = op.clone();
            params = json!({"query":r.query});
        }
        "documentSymbol" => params = json!({"textDocument":doc}),
        "diagnostics" => {
            if conn.pull_diagnostics {
                let value = conn.request("textDocument/diagnostic", json!({"textDocument":doc}))?;
                return Ok(value["items"].clone());
            }
            if !conn.capabilities["documentSymbolProvider"].is_null() {
                let _ = conn.request("textDocument/documentSymbol", json!({"textDocument":doc}));
            }
            return Ok(conn.published.get(&active).cloned().unwrap_or(Value::Null));
        }
        _ => (),
    }
    let provider = match op.as_str() {
        "workspace/symbol" => "workspaceSymbolProvider".to_owned(),
        _ => format!("{op}Provider"),
    };
    if conn.capabilities[&provider].is_null() || conn.capabilities[&provider] == false {
        return Ok(match op.as_str() {
            "workspace/symbol" | "definition" | "references" | "implementation"
            | "documentSymbol" | "documentHighlight" => json!([]),
            _ => Value::Null,
        });
    }
    let navigation = matches!(op.as_str(), "references" | "implementation" | "definition");
    let start = Instant::now();
    let mut result;
    loop {
        match conn.request(&method, params.clone()) {
            Ok(value) => result = value,
            Err(error)
                if !conn.disconnected
                    && model.language == "rust"
                    && start.elapsed() < Duration::from_secs(6)
                    && (error.to_ascii_lowercase().contains("content modified")
                        || error.contains("request was canceled")
                        || error.contains("not yet ready")) =>
            {
                std::thread::sleep(Duration::from_millis(80));
                continue;
            }
            Err(error) => return Err(error),
        }
        // Newly opened Cargo workspaces load their crate graph asynchronously.
        if !navigation
            || !matches!(
                model.language.as_str(),
                "rust" | "swift" | "ruby" | "php" | "kotlin" | "lua" | "shellscript" | "csharp"
            )
            || !(result.is_null() || result.as_array().is_some_and(Vec::is_empty))
            || conn.initialized.elapsed() > Duration::from_secs(4)
            || start.elapsed() > Duration::from_secs(3)
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(140))
    }
    if !navigation && op != "workspace/symbol" {
        return Ok(result);
    }
    let mut targets = Vec::new();
    let mut files = HashMap::new();
    for item in result
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(std::slice::from_ref(&result))
        .iter()
        .take(500)
    {
        let loc = item.get("location").unwrap_or(item);
        let (target, range) = if loc["uri"].is_string() {
            (&loc["uri"], &loc["range"])
        } else {
            (&loc["targetUri"], &loc["targetSelectionRange"])
        };
        let Some(name) = target.as_str() else {
            continue;
        };
        if !files.contains_key(name) {
            if let Some((path, text)) = model.generated(conn, name) {
                files.insert(name, (path, Lines::new(&text), text));
            } else {
                // Some file servers leave a literal '#' in an otherwise valid URI.
                // Resolve it only through the same checked project/library roots.
                let escaped = name.replace('#', "%23");
                let Some(file) = Url::parse(&escaped)
                    .ok()
                    .and_then(|u| u.to_file_path().ok())
                else {
                    continue;
                };
                let Some(path) = model.location(root, &file) else {
                    continue;
                };
                if op == "references" && path.starts_with("external:/") {
                    continue;
                }
                let text = match open.get(&uri(&file)?) {
                    Some(t) => t.to_owned(),
                    None => {
                        let Ok(t) = model.read(root, &path) else {
                            continue;
                        };
                        t
                    }
                };
                files.insert(name, (path, Lines::new(&text), text));
            }
        }
        let (path, lines, text) = &files[name];
        let (mut from, mut to) = lines.range(range);
        let original = from;
        // Some servers return the whole declaration or a zero-width point.
        // Narrow only when the server-selected range contains the identifier.
        if navigation
            && matches!(
                model.language.as_str(),
                "swift" | "shellscript" | "php" | "kotlin" | "ruby"
            )
        {
            let word = identifier(&open[&active], r.pos);
            if !word.is_empty()
                && (from == to || to.saturating_sub(from) > word.encode_utf16().count())
            {
                let width = word.encode_utf16().count();
                let span = String::from_utf16_lossy(
                    &text
                        .encode_utf16()
                        .skip(from)
                        .take(if to == from {
                            width
                        } else {
                            (to - from).min(200)
                        })
                        .collect::<Vec<_>>(),
                );
                if let Some(i) = span.find(&word) {
                    from += span[..i].encode_utf16().count();
                    to = from + width;
                }
            }
        }
        if targets
            .iter()
            .any(|h: &Value| h["path"] == *path && h["from"] == from)
        {
            continue;
        }
        let row = range["start"]["line"].as_u64().unwrap_or(0) as usize;
        let preview = text
            .lines()
            .nth(row)
            .unwrap_or("")
            .chars()
            .take(200)
            .collect::<String>();
        targets.push(json!({"path":path,"from":from,"to":to,"name":item["name"],"kind":item["kind"],"preview":preview,"line":row+1,"column":range["start"]["character"].as_u64().unwrap_or(0)+1+(from-original)as u64}));
    }
    Ok(Value::Array(targets))
}
