//! Shared stdio transport. All offsets exposed to the editor count UTF-16 units.
use crate::i18n::tr;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Arc,
    },
    thread,
    time::{Duration, Instant},
};
use url::Url;

pub fn uri(path: &Path) -> Result<String, String> {
    Url::from_file_path(path)
        .map(|u| u.into())
        .map_err(|_| tr("file.invalidPath").into())
}

fn read_message(reader: &mut impl BufRead) -> io::Result<Value> {
    let mut length = None;
    let mut line = String::new();
    loop {
        line.clear();
        if std::io::Read::take(&mut *reader, 8193).read_line(&mut line)? == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        if line.len() > 8192 {
            return Err(io::ErrorKind::InvalidData.into());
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

pub struct Connection {
    revision: Arc<AtomicU64>,
    started: u64,
    failure: &'static str,
    pub child: Child,
    pub capabilities: Value,
    pub initialized: Instant,
    settings: Value,
    language: String,
    replies: mpsc::Receiver<Value>,
    pub disconnected: bool,
    next: u64,
    pub last_active: String,
    pub documents: HashMap<String, String>,
    pub pull_diagnostics: bool,
    pub published: HashMap<String, Value>,
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.child.stdin.take();
        if matches!(self.child.try_wait(), Ok(None)) {
            crate::job::terminate(&mut self.child);
        }
    }
}

impl Connection {
    pub fn obsolete(&self) -> bool {
        self.revision.load(Ordering::SeqCst) != self.started
    }

    pub fn start(
        mut cmd: Command,
        revision: Arc<AtomicU64>,
        started: u64,
        language: &str,
        root: &str,
        options: Value,
    ) -> Result<Self, String> {
        let failure = if language == "go" {
            "go.lspFailed"
        } else {
            "reading.failed"
        };
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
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
        let mut child = cmd.spawn().map_err(|_| tr(failure))?;
        let mut reader = BufReader::new(child.stdout.take().unwrap());
        let (tx, replies) = mpsc::sync_channel(32);
        let mut session = Self {
            revision,
            started,
            child,
            failure,
            settings: options.clone(),
            language: language.into(),
            capabilities: Value::Null,
            initialized: Instant::now(),
            replies,
            disconnected: false,
            next: 0,
            last_active: String::new(),
            documents: HashMap::new(),
            pull_diagnostics: false,
            published: HashMap::new(),
        };
        // Older gopls versions publish results before replying to diagnose_files.
        // Current servers support a direct, version-specific diagnostic request.
        thread::Builder::new()
            .name(format!("lsp-{language}"))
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
            .map_err(|_| tr(failure))?;
        let init = session.request(
            "initialize",
            json!({
                "processId":std::process::id(),
                "clientInfo":{"name":"Feather"},
                "rootUri":root,"workspaceFolders":[{"name":"project","uri":root}],
                "capabilities":{
                    "general":{"positionEncodings":["utf-16"]},
                    "experimental":{"csharp":{"metadataUris":language=="csharp"},"kotlin":{"jarClassContents":language=="kotlin"}},
                    "workspace":{"configuration":language!="go","textDocumentContent":{"dynamicRegistration":false},"workspaceEdit":{"documentChanges":true}},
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
        session.initialized = Instant::now();
        session.capabilities = init["capabilities"].clone();
        session.notify("initialized", json!({}))?;
        Ok(session)
    }

    fn send(&mut self, payload: Value) -> Result<(), String> {
        if self.obsolete() {
            return Err(tr("project.changed").into());
        }
        let writer = self.child.stdin.as_mut().unwrap();
        let body = payload.to_string();
        write!(writer, "Content-Length: {}\r\n\r\n{body}", body.len())
            .and_then(|_| writer.flush())
            .map_err(|_| {
                self.disconnected = true;
                tr(self.failure).to_owned()
            })
    }

    pub fn notify(&mut self, method: &str, params: Value) -> Result<(), String> {
        self.send(json!({"jsonrpc":"2.0", "method":method, "params":params}))
    }

    pub fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.next += 1;
        self.send(json!({"jsonrpc":"2.0","id":self.next,"method":method,"params":params}))?;
        let deadline = Instant::now() + Duration::from_secs(45);
        loop {
            if self.obsolete() {
                return Err(tr("project.changed").into());
            }
            if Instant::now() >= deadline {
                self.disconnected = true;
                return Err(tr(self.failure).into());
            }
            let response = match self.replies.recv_timeout(Duration::from_millis(200)) {
                Ok(message) => message,
                Err(mpsc::RecvTimeoutError::Timeout) if Instant::now() < deadline => continue,
                Err(_) => {
                    self.disconnected = true;
                    return Err(tr(self.failure).into());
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
                let result = match response["method"].as_str() {
                    Some("workspace/configuration") => Value::Array(
                        response["params"]["items"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(|item| {
                                let section = item["section"].as_str().unwrap_or("");
                                let section =
                                    section.strip_prefix("rust-analyzer.").unwrap_or(section);
                                if section.is_empty() || section == "rust-analyzer" {
                                    return self.settings.clone();
                                }
                                section
                                    .split('.')
                                    .fold(&self.settings, |config, key| &config[key])
                                    .clone()
                            })
                            .collect(),
                    ),
                    Some("workspace/applyEdit") => json!({"applied":false}),
                    _ => Value::Null,
                };
                self.send(json!({"jsonrpc":"2.0", "id":response["id"], "result":result}))?;
            } else if response["id"] == self.next {
                if let Some(err) = response["error"]["message"].as_str() {
                    return Err(crate::job::Redactor::default().clean(err));
                }
                return Ok(response["result"].clone());
            }
        }
    }

    pub fn update(&mut self, uri: &str, text: &str) -> Result<(), String> {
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
                    "textDocument":{"uri":uri, "version":self.next,"languageId":self.language,"text":text}
                }),
            )?;
        }
        self.documents.insert(uri.to_owned(), text.to_owned());
        Ok(())
    }
}

// CodeMirror and LSP both use UTF-16. Keep byte offsets out of their boundary.
pub struct Lines {
    starts: Vec<usize>,
    len: usize,
}

impl Lines {
    pub fn new(text: &str) -> Self {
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

    pub fn position(&self, pos: usize) -> Value {
        let pos = pos.min(self.len);
        let line = self.starts.partition_point(|&start| start <= pos) - 1;
        json!({"line":line, "character":pos-self.starts[line]})
    }

    pub fn offset(&self, pos: &Value) -> usize {
        let line = pos["line"].as_u64().unwrap_or_default() as usize;
        let column = pos["character"].as_u64().unwrap_or_default() as usize;
        let end = self
            .starts
            .get(line.saturating_add(1))
            .map_or(self.len, |n| n - 1);
        self.starts
            .get(line)
            .copied()
            .unwrap_or(self.len)
            .saturating_add(column)
            .min(end)
    }

    pub fn range(&self, range: &Value) -> (usize, usize) {
        let start = self.offset(&range["start"]);
        (start, self.offset(&range["end"]).max(start))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offsets_follow_utf16_and_clamp_invalid_ranges() {
        let lines = Lines::new("α🌧\n调用()\n");
        for n in 0..=9 {
            assert_eq!(lines.offset(&lines.position(n)), n);
        }
        assert_eq!(lines.position(4), json!({"line":1,"character":0}));
        assert_eq!(lines.offset(&json!({"line":0,"character":90})), 3);
        assert_eq!(
            lines.range(&json!({"start":{"line":1,"character":1},"end":{"line":0,"character":1}})),
            (5, 5)
        );
        assert_eq!(lines.offset(&json!({"line":u64::MAX})), 9);
    }

    #[test]
    fn frames_have_bounded_lengths_and_case_insensitive_headers() {
        let mut frame = &b"content-length: 7\r\n\r\n{\"x\":1}"[..];
        assert_eq!(read_message(&mut frame).unwrap(), json!({"x":1}));
        for message in [
            "Content-Length: 999999999\r\n\r\n",
            "X: 2\r\n\r\n{}",
            "Content-Length: 10\r\n\r\n{}",
        ] {
            assert!(read_message(&mut message.as_bytes()).is_err())
        }
    }
}
