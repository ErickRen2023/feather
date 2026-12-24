//! A persistent, module-aware gopls client. Queries run on the desktop
//! worker pool. Each request sees one complete set of unsaved documents.
use super::{
    library::{self, Source},
    model::{Model, Module},
    sdk,
};
use crate::{i18n::tr, project::Root};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io::{self, BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use url::Url;

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Query {
    pub operation: String,
    pub path: String,
    pub context: String,
    pub text: String,
    pub pos: usize,
    pub buffers: BTreeMap<String, String>,
}

#[derive(Default)]
pub struct Lsp {
    session: Mutex<Option<Session>>,
    revision: Arc<AtomicU64>,
}

impl Lsp {
    pub fn reset(&self) {
        // Never hold up a workspace switch behind an expensive references
        // request. An in-flight worker will drop the old process on wakeup.
        self.revision.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut guard) = self.session.try_lock() {
            guard.take();
        }
    }

    pub fn query(
        &self,
        root: &Root,
        dir: &Path,
        model: &Model,
        query: Query,
    ) -> Result<Value, String> {
        let revision = self.revision.load(Ordering::SeqCst);
        let path = if query.operation == "children" || query.path.starts_with("go:/") {
            &query.context
        } else {
            &query.path
        };
        let module = model.owner(path).ok_or(tr("file.invalidPath"))?;
        if query.operation == "children" {
            return library::children(module, &query.path);
        }
        let source = Source::open(root, module, &query.path)?;
        if query.operation == "open" {
            return Ok(json!({"targets":[source.target(Some(&source.read(root)?), 0, 0)]}));
        }
        if !matches!(
            query.operation.as_str(),
            "diagnostics"
                | "definition"
                | "implementation"
                | "references"
                | "organize"
                | "hover"
                | "completion"
                | "signatureHelp"
                | "documentHighlight"
        ) {
            return Err(tr("file.invalidPath").into());
        }
        if !module.runtime.go.is_absolute() {
            return Err(tr("go.sdkUnavailable").into());
        }
        let server = module
            .runtime
            .tool(dir, "gopls")
            .ok_or(tr("go.lspMissing"))?;
        // gopls discovers independent modules and workspace views on didOpen.
        // One trusted root can reuse a process for all files with the same
        // effective SDK and environment, including nested go.mod files.
        let cwd = root.directory()?.to_owned();
        let mut guard = self.session.lock().unwrap();
        if self.revision.load(Ordering::SeqCst) != revision {
            return Err(tr("go.stale").into());
        }
        if guard.as_mut().is_none_or(|s| {
            s.obsolete()
                || s.cwd != cwd
                || s.server != server
                || s.env != module.runtime.env
                || s.tags != module.runtime.tags
                || !matches!(s.child.try_wait(), Ok(None))
        }) {
            guard.take();
            *guard = Some(Session::start(
                module,
                server,
                cwd,
                self.revision.clone(),
                revision,
            )?);
        }
        let session = guard.as_mut().unwrap();
        let result = session.query(root, module, source, query);
        if session.obsolete() {
            guard.take();
            return Err(tr("go.stale").into());
        }
        if session.disconnected {
            guard.take();
        }
        result
    }
}

fn uri(path: &Path) -> Result<String, String> {
    Url::from_file_path(path)
        .map(|u| u.into())
        .map_err(|_| tr("file.invalidPath").into())
}

fn read_message(reader: &mut impl BufRead) -> io::Result<Value> {
    let mut length = None;
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        if line.trim().is_empty() {
            break;
        }
        if let Some((key, value)) = line.split_once(':') {
            if key.eq_ignore_ascii_case("Content-Length") {
                length = value.trim().parse::<usize>().ok();
            }
        }
    }
    let size = length
        .filter(|&n| n <= 32 * 1024 * 1024)
        .ok_or(io::ErrorKind::InvalidData)?;
    let mut message = vec![0u8; size];
    reader.read_exact(&mut message)?;
    Ok(serde_json::from_slice(&message)?)
}

struct Session {
    revision: Arc<AtomicU64>,
    started: u64,
    child: Child,
    server: PathBuf,
    cwd: PathBuf,
    env: BTreeMap<String, String>,
    tags: String,
    replies: mpsc::Receiver<Value>,
    disconnected: bool,
    next: u64,
    documents: HashMap<String, String>,
    pull_diagnostics: bool,
    published: HashMap<String, Value>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.child.stdin.take();
        if matches!(self.child.try_wait(), Ok(None)) {
            crate::job::terminate(&mut self.child);
        }
    }
}

impl Session {
    fn obsolete(&self) -> bool {
        self.revision.load(Ordering::SeqCst) != self.started
    }

    fn start(
        module: &Module,
        server: PathBuf,
        cwd: PathBuf,
        revision: Arc<AtomicU64>,
        started: u64,
    ) -> Result<Self, String> {
        let runtime = &module.runtime;
        let root = uri(&cwd)?;
        let mut cmd = Command::new(&server);
        cmd.arg("serve")
            .current_dir(&cwd)
            .envs(&runtime.env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        // Go treats "auto" as discovery. gopls interprets any explicit
        // non-"off" value as a literal workspace path, including "auto".
        if runtime
            .env
            .get("GOWORK")
            .cloned()
            .or_else(|| std::env::var("GOWORK").ok())
            .as_deref()
            == Some("auto")
        {
            cmd.env_remove("GOWORK");
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut child = cmd.spawn().map_err(|_| tr("go.lspFailed"))?;
        let mut reader = BufReader::new(child.stdout.take().unwrap());
        let (tx, replies) = mpsc::sync_channel(32);
        let mut session = Self {
            revision,
            started,
            child,
            server,
            cwd,
            env: runtime.env.clone(),
            tags: runtime.tags.clone(),
            replies,
            disconnected: false,
            next: 0,
            documents: HashMap::new(),
            pull_diagnostics: false,
            published: HashMap::new(),
        };
        // Older gopls versions publish results before replying to diagnose_files.
        // Current servers support a direct, version-specific diagnostic request.
        thread::Builder::new()
            .name("gopls".into())
            .spawn(move || {
                while let Ok(message) = read_message(&mut reader) {
                    if (message.get("id").is_some()
                        || message["method"] == "textDocument/publishDiagnostics")
                        && tx.send(message).is_err()
                    {
                        break;
                    }
                }
            })
            .map_err(|_| tr("go.lspFailed"))?;
        let mut options = json!({"pullDiagnostics":true});
        if !runtime.tags.is_empty() {
            options["buildFlags"] = json!([format!("-tags={}", runtime.tags)]);
        }
        let init = session.request(
            "initialize",
            json!({
                "processId":std::process::id(),
                "clientInfo":{"name":"Feather"},
                "rootUri":root,
                "capabilities":{
                    "general":{"positionEncodings":["utf-16"]},
                    "workspace":{"workspaceEdit":{"documentChanges":true}},
                    "textDocument":{"diagnostic":{},
                        "hover":{"contentFormat":["plaintext"]},
                        "completion":{"completionItem":{"snippetSupport":false,"documentationFormat":["plaintext"]}},
                        "signatureHelp":{"signatureInformation":{"parameterInformation":{"labelOffsetSupport":true}}},
                        "codeAction":{"codeActionLiteralSupport":{
                        "codeActionKind":{"valueSet":["source.organizeImports"]}
                    }}}
                },
                "initializationOptions":options
            }),
        )?;
        session.pull_diagnostics = !init["capabilities"]["diagnosticProvider"].is_null();
        session.notify("initialized", json!({}))?;
        Ok(session)
    }

    fn send(&mut self, payload: Value) -> Result<(), String> {
        if self.obsolete() {
            return Err(tr("go.stale").into());
        }
        let writer = self.child.stdin.as_mut().unwrap();
        let body = payload.to_string();
        write!(writer, "Content-Length: {}\r\n\r\n{body}", body.len())
            .and_then(|_| writer.flush())
            .map_err(|_| {
                self.disconnected = true;
                tr("go.lspFailed").to_owned()
            })
    }

    fn notify(&mut self, method: &str, params: Value) -> Result<(), String> {
        self.send(json!({"jsonrpc":"2.0", "method":method, "params":params}))
    }

    fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.next += 1;
        self.send(json!({"jsonrpc":"2.0","id":self.next,"method":method,"params":params}))?;
        let deadline = Instant::now() + Duration::from_secs(45);
        loop {
            if self.obsolete() {
                return Err(tr("go.stale").into());
            }
            let response = match self.replies.recv_timeout(Duration::from_millis(200)) {
                Ok(message) => message,
                Err(mpsc::RecvTimeoutError::Timeout) if Instant::now() < deadline => continue,
                Err(_) => {
                    self.disconnected = true;
                    return Err(tr("go.lspFailed").into());
                }
            };
            if response["method"] == "textDocument/publishDiagnostics" {
                let params = &response["params"];
                if let Some(uri) = params["uri"]
                    .as_str()
                    .filter(|uri| !self.pull_diagnostics && self.documents.contains_key(*uri))
                {
                    self.published
                        .insert(uri.to_owned(), params["diagnostics"].clone());
                }
            } else if response.get("method").is_some() {
                // No workspace edits or commands initiated by the server.
                self.send(json!({"jsonrpc":"2.0", "id":response["id"], "result":null}))?;
            } else if response["id"] == self.next {
                if let Some(err) = response["error"]["message"].as_str() {
                    return Err(sdk::clean(err));
                }
                return Ok(response["result"].clone());
            }
        }
    }

    fn update(&mut self, uri: &str, text: &str) -> Result<(), String> {
        if self.documents.get(uri).is_some_and(|old| old == text) {
            return Ok(());
        }
        self.next += 1;
        if self.documents.contains_key(uri) {
            self.notify(
                "textDocument/didChange",
                json!({
                    "textDocument":{"uri":uri, "version":self.next},"contentChanges":[{"text":text}]
                }),
            )?;
        } else {
            self.notify(
                "textDocument/didOpen",
                json!({
                    "textDocument":{"uri":uri, "version":self.next,"languageId":"go","text":text}
                }),
            )?;
        }
        self.documents.insert(uri.to_owned(), text.to_owned());
        Ok(())
    }

    fn query(
        &mut self,
        root: &Root,
        module: &Module,
        source: Source,
        mut query: Query,
    ) -> Result<Value, String> {
        let active = uri(&source.file)?;
        if query.path.starts_with("go:/") {
            query.text = source.read(root)?;
        }
        let mut open = HashSet::from([active.clone()]);
        for (path, text) in query.buffers {
            if path.ends_with(".go") && !path.starts_with("go:/") {
                let other = uri(&root.resolve(&path)?)?;
                if open.insert(other.clone()) {
                    self.update(&other, &text)?;
                }
            }
        }
        for closed in self
            .documents
            .keys()
            .filter(|uri| !open.contains(*uri))
            .cloned()
            .collect::<Vec<_>>()
        {
            self.notify(
                "textDocument/didClose",
                json!({"textDocument":{"uri":closed}}),
            )?;
            self.documents.remove(&closed);
            self.published.remove(&closed);
        }
        self.update(&active, &query.text)?;
        let doc = json!({"uri":active});
        let lines = Lines::new(&query.text);
        match query.operation.as_str() {
            "diagnostics" => {
                let report = if self.pull_diagnostics {
                    self.request("textDocument/diagnostic", json!({"textDocument":doc}))?
                } else {
                    self.request(
                        "workspace/executeCommand",
                        json!({"command":"gopls.diagnose_files","arguments":[{"Files":[active]}]}),
                    )?;
                    json!({"items": self.published.get(&active)})
                };
                let mut issues = vec![];
                let mut seen = HashSet::new();
                for item in report["items"].as_array().into_iter().flatten() {
                    let (from, to) = lines.range(&item["range"]);
                    let message = sdk::clean(item["message"].as_str().unwrap_or_default());
                    let severity = match item["severity"].as_u64() {
                        Some(1) | None => "error",
                        Some(2) => "warning",
                        _ => continue,
                    };
                    if seen.insert((from, to, message.clone())) {
                        issues.push(
                            json!({"from":from,"to":to,"message":message,"severity":severity}),
                        );
                    }
                }
                Ok(json!({"issues":issues}))
            }
            "organize" => {
                let formatted = self.organize(&active, &query.text)?;
                Ok(json!({"formatted":formatted}))
            }
            operation => {
                let mut params = json!({"textDocument":doc,"position":lines.position(query.pos)});
                if operation == "references" {
                    params["context"] = json!({"includeDeclaration":false});
                }
                let results = self.request(&format!("textDocument/{operation}"), params)?;
                match operation {
                    "completion" | "hover" | "signatureHelp" | "documentHighlight" => {
                        Ok(json!({"result":results}))
                    }
                    _ => self.targets(root, module, results),
                }
            }
        }
    }

    fn targets(&self, root: &Root, module: &Module, results: Value) -> Result<Value, String> {
        // Group by URI so references in the same file share a single read
        // and line index. Multi-choice navigation loads full source lazily
        // via "open" after selection.
        let mut files = BTreeMap::new();
        for location in results
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(std::slice::from_ref(&results))
        {
            let (uri_field, range) = if location.get("uri").is_some() {
                (&location["uri"], &location["range"])
            } else {
                (&location["targetUri"], &location["targetSelectionRange"])
            };
            if let Some(name) = uri_field.as_str() {
                files.entry(name).or_insert_with(Vec::new).push(range);
            }
        }
        let one_file = files.len() == 1;
        let mut targets = vec![];
        for (name, ranges) in files {
            let Some(file) = Url::parse(name).ok().and_then(|u| u.to_file_path().ok()) else {
                continue;
            };
            let Ok(source) = Source::location(root, module, &file) else {
                continue;
            };
            let disk;
            let text = match self.documents.get(&uri(&source.file)?) {
                Some(text) => text.as_str(),
                None => {
                    disk = source.read(root)?;
                    &disk
                }
            };
            let lines = Lines::new(text);
            let previews = text.split('\n').collect::<Vec<_>>();
            let mut seen = HashSet::new();
            let single = one_file && ranges.len() == 1;
            for range in ranges {
                let (from, to) = lines.range(range);
                if !seen.insert((from, to)) {
                    continue;
                }
                let line = range["start"]["line"].as_u64().unwrap_or_default() as usize + 1;
                let column = range["start"]["character"].as_u64().unwrap_or_default() + 1;
                let preview = previews
                    .get(line - 1)
                    .copied()
                    .unwrap_or_default()
                    .chars()
                    .take(160)
                    .collect::<String>();
                let mut target = source.target(single.then_some(text), from, to);
                target["label"] = json!(format!("{}:{line}:{column}", source.label));
                target["line"] = json!(line);
                target["column"] = json!(column);
                target["preview"] = json!(preview);
                targets.push(target);
            }
        }
        Ok(json!({"targets":targets}))
    }

    fn organize(&mut self, uri: &str, text: &str) -> Result<String, String> {
        let start = json!({"line":0, "character":0});
        let actions = self.request(
            "textDocument/codeAction",
            json!({
                "textDocument":{"uri":uri},
                "range":{"start":start,"end":start},
                "context":{"diagnostics":[], "only":["source.organizeImports"]}
            }),
        )?;
        let mut result = text.to_owned();
        for action in actions.as_array().into_iter().flatten() {
            if action["kind"] != "source.organizeImports" {
                continue;
            }
            let edit = &action["edit"];
            let edits = edit["documentChanges"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|change| change["textDocument"]["uri"] == uri)
                .map(|change| &change["edits"])
                .unwrap_or(&edit["changes"][uri]);
            result = apply_edits(text, edits)?;
            break;
        }
        // OrganizeImports edits only the imports. Ask gopls for the
        // corresponding gofmt edits on the modified in-memory document.
        self.update(uri, &result)?;
        let edits = self.request(
            "textDocument/formatting",
            json!({
                "textDocument":{"uri":uri},
                "options":{"tabSize":8,"insertSpaces":false}
            }),
        );
        self.update(uri, text)?;
        apply_edits(&result, &edits?)
    }
}

// CodeMirror and LSP both use UTF-16. Keep byte offsets out of their boundary.
struct Lines {
    starts: Vec<usize>,
    len: usize,
}

impl Lines {
    fn new(text: &str) -> Self {
        let mut starts = vec![0];
        let mut len = 0;
        for unit in text.encode_utf16() {
            len += 1;
            if unit == 10 {
                starts.push(len);
            }
        }
        Self { starts, len }
    }

    fn position(&self, pos: usize) -> Value {
        let pos = pos.min(self.len);
        let line = self.starts.partition_point(|&start| start <= pos) - 1;
        json!({"line":line, "character":pos-self.starts[line]})
    }

    fn offset(&self, pos: &Value) -> usize {
        let line = pos["line"].as_u64().unwrap_or_default() as usize;
        let column = pos["character"].as_u64().unwrap_or_default() as usize;
        let end = self.starts.get(line + 1).map_or(self.len, |n| n - 1);
        self.starts
            .get(line)
            .copied()
            .unwrap_or(self.len)
            .saturating_add(column)
            .min(end)
    }

    fn range(&self, range: &Value) -> (usize, usize) {
        let start = self.offset(&range["start"]);
        (start, self.offset(&range["end"]).max(start))
    }
}

fn apply_edits(text: &str, edits: &Value) -> Result<String, String> {
    let Some(edits) = edits.as_array().filter(|e| !e.is_empty()) else {
        return Ok(text.to_owned());
    };
    let lines = Lines::new(text);
    let mut edits = edits
        .iter()
        .map(|e| {
            let (from, to) = lines.range(&e["range"]);
            (from, to, e["newText"].as_str().unwrap_or_default())
        })
        .collect::<Vec<_>>();
    edits.sort_by_key(|&(from, to, _)| (from, to));
    let input = text.encode_utf16().collect::<Vec<_>>();
    let mut output = Vec::with_capacity(input.len());
    let mut cursor = 0;
    for (from, to, replacement) in edits {
        if from < cursor {
            return Err(tr("go.lspFailed").into());
        }
        output.extend_from_slice(&input[cursor..from]);
        output.extend(replacement.encode_utf16());
        cursor = to;
    }
    output.extend_from_slice(&input[cursor..]);
    String::from_utf16(&output).map_err(|_| tr("go.lspFailed").into())
}
