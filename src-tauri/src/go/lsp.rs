//! A persistent, module-aware gopls client. Queries run on the desktop
//! worker pool. Each request sees one complete set of unsaved documents.
use super::{
    library::{self, Source},
    model::{Model, Module},
    sdk,
};
use crate::{
    i18n::tr,
    lsp::{uri, Connection, Lines},
    project::Root,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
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

struct Session {
    server: PathBuf,
    cwd: PathBuf,
    env: BTreeMap<String, String>,
    tags: String,
    connection: Connection,
}

impl std::ops::Deref for Session {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        &self.connection
    }
}
impl std::ops::DerefMut for Session {
    fn deref_mut(&mut self) -> &mut Connection {
        &mut self.connection
    }
}

impl Session {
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
        cmd.arg("serve").current_dir(&cwd).envs(&runtime.env);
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
        let mut options = json!({"pullDiagnostics":true});
        if !runtime.tags.is_empty() {
            options["buildFlags"] = json!([format!("-tags={}", runtime.tags)]);
        }

        let connection = Connection::start(cmd, revision, started, "go", &root, options)?;
        Ok(Self {
            server,
            cwd,
            env: runtime.env.clone(),
            tags: runtime.tags.clone(),
            connection,
        })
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
