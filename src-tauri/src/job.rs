use crate::i18n::tr;
use regex::Regex;
use std::{
    collections::VecDeque,
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, Command, ExitStatus, Output, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        LazyLock, Mutex,
    },
    thread,
    time::Duration,
};

static ANSI: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\x1b\[[0-9;]*[a-zA-Z]").unwrap());
static SECRET: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?i)(password|passwd|passphrase|authorization|private.?key|access.?key|token|secret|credential|username|<servers?\b|<proxy\b|<httpHeaders?\b)").unwrap()
});
static URL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\b[a-z][a-z0-9+.-]*://\S+").unwrap());

#[derive(Default)]
pub struct Redactor(Vec<String>);
impl Redactor {
    pub fn settings(&mut self, path: &Path) {
        use quick_xml::{events::Event, Reader};
        let Ok(bytes) = fs::read(path) else { return };
        let mut xml = Reader::from_reader(bytes.as_slice());
        let mut sensitive: usize = 0;
        loop {
            match xml.read_event() {
                Ok(Event::Start(tag)) => {
                    if sensitive > 0
                        || matches!(
                            tag.local_name().as_ref(),
                            "server" | "proxy" | "httpHeaders"
                        )
                    {
                        sensitive += 1;
                    }
                }
                Ok(Event::End(_)) => sensitive = sensitive.saturating_sub(1),
                Ok(Event::Text(ref t)) if sensitive > 0 => self.add(t),
                Ok(Event::CData(ref t)) if sensitive > 0 => self.add(t),
                Err(_) | Ok(Event::Eof) => break,
                _ => (),
            }
        }
    }
    pub(crate) fn add(&mut self, text: &str) {
        let value = text.trim();
        if value.is_empty() {
            return;
        }
        if let Some(key) = value
            .strip_prefix("${env.")
            .and_then(|s| s.strip_suffix('}'))
        {
            if let Ok(val) = std::env::var(key) {
                if !val.is_empty() {
                    self.0.push(val);
                }
            }
        }
        self.0.push(value.to_owned());
    }
    pub(crate) fn clean(&self, line: &str) -> String {
        if SECRET.is_match(line) {
            return "[…]".into();
        }
        let mut text = URL.replace_all(line, "[…]").into_owned();
        for secret in &self.0 {
            text = text.replace(secret, "[…]");
        }
        text.chars().take(4096).collect()
    }
}

// Each child is spawned into its own process group. Stop go run, generators,
// language servers and their descendants, even if a descendant holds a pipe.
pub(crate) fn terminate(child: &mut Child) {
    #[cfg(unix)]
    // SAFETY: the spawned child is the leader of a private process group.
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    #[cfg(windows)]
    let _ = Command::new("taskkill")
        .args(["/F", "/T", "/PID", &child.id().to_string()])
        .output();
    let _ = child.kill();
    let _ = child.wait();
}

#[derive(Default)]
pub struct Job {
    stopped: AtomicBool,
    log: Mutex<VecDeque<String>>,
}

impl Job {
    pub fn stop(&self) {
        self.stopped.store(true, Ordering::Release);
    }
    pub fn stopped(&self) -> bool {
        self.stopped.load(Ordering::Acquire)
    }
    pub fn drain(&self) -> Vec<String> {
        self.log.lock().unwrap().drain(..).collect()
    }
    pub fn append(&self, line: String) {
        let mut q = self.log.lock().unwrap();
        if q.len() >= 2000 {
            q.pop_front();
        }
        q.push_back(line);
    }

    // Only explicit runs are streamed. Import output is private and only used
    // for Maven home discovery and locating XML diagnostics.
    fn read(&self, pipe: impl Read, log: Option<&Redactor>) -> String {
        let mut output = String::new();
        let mut reader = BufReader::new(pipe);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            if reader
                .by_ref()
                .take(1024 * 1024)
                .read_until(b'\n', &mut buf)
                .unwrap_or_default()
                == 0
            {
                break;
            }
            let line = String::from_utf8_lossy(&buf);
            let line = ANSI.replace_all(line.trim_end(), "");
            if let Some(filter) = log {
                let clean = filter.clean(&line);
                if output.len() < 1024 * 1024 {
                    output.push_str(&clean);
                    output.push('\n');
                }
                self.append(clean);
            } else if output.len() < 1024 * 1024 {
                output.push_str(&line);
                output.push('\n');
            }
        }
        output
    }
    pub fn capture(&self, cmd: &mut Command) -> Result<String, String> {
        self.run(cmd, None).map(|(_, out)| out)
    }
    pub fn run(&self, cmd: &mut Command, log: Option<&Redactor>) -> Result<(bool, String), String> {
        self.stream(cmd, log, "maven.start")
            .map(|(status, out)| (status.success(), out))
    }

    pub fn stream(
        &self,
        cmd: &mut Command,
        log: Option<&Redactor>,
        start: &'static str,
    ) -> Result<(ExitStatus, String), String> {
        let mut child = self.spawn(cmd, start, false)?;
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        thread::scope(|s| {
            let a = s.spawn(move || self.read(stdout, log));
            let b = s.spawn(move || self.read(stderr, log));
            let status = self.wait(&mut child, None, || a.is_finished() && b.is_finished())?;
            Ok((status, a.join().unwrap() + &b.join().unwrap()))
        })
    }

    // Read both pipes concurrently. A stopped command must not hang on a full pipe.
    pub fn output(&self, cmd: &mut Command, input: Option<&[u8]>) -> Result<Output, String> {
        fn collect(pipe: impl Read) -> Result<Vec<u8>, String> {
            const LIMIT: u64 = 64 * 1024 * 1024;
            let mut data = Vec::new();
            let mut reader = pipe.take(LIMIT + 1);
            reader.read_to_end(&mut data).map_err(|e| e.to_string())?;
            if data.len() as u64 > LIMIT {
                return Err(tr("go.long").into());
            }
            Ok(data)
        }
        let mut child = self.spawn(cmd, "go.start", input.is_some())?;
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        thread::scope(|s| {
            if let (Some(mut stdin), Some(bytes)) = (child.stdin.take(), input) {
                s.spawn(move || {
                    let _ = stdin.write_all(bytes);
                });
            }
            let a = s.spawn(move || collect(stdout));
            let b = s.spawn(move || collect(stderr));
            let status = self.wait(&mut child, input.map(|_| Duration::from_secs(12)), || {
                a.is_finished() && b.is_finished()
            })?;
            Ok(Output {
                status,
                stdout: a.join().unwrap()?,
                stderr: b.join().unwrap()?,
            })
        })
    }

    fn spawn(&self, cmd: &mut Command, start: &'static str, input: bool) -> Result<Child, String> {
        if self.stopped() {
            return Err(tr("maven.cancelled").into());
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
        cmd.stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .stdin(if input { Stdio::piped() } else { Stdio::null() })
            .spawn()
            .map_err(|_| tr(start).into())
    }

    fn wait(
        &self,
        child: &mut Child,
        timeout: Option<Duration>,
        finished: impl Fn() -> bool,
    ) -> Result<ExitStatus, String> {
        let since = std::time::Instant::now();
        loop {
            if finished() {
                if let Some(result) = child.try_wait().map_err(|e| e.to_string())? {
                    return Ok(result);
                }
            }
            if self.stopped() || timeout.is_some_and(|t| since.elapsed() >= t) {
                terminate(child);
                return Err(tr(if self.stopped() {
                    "maven.cancelled"
                } else {
                    "go.timeout"
                })
                .into());
            }
            thread::sleep(Duration::from_millis(
                if since.elapsed().as_millis() < 200 {
                    8
                } else {
                    45
                },
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn masks_credentials_before_publishing_a_line() {
        let file = tempfile::NamedTempFile::new().unwrap();
        fs::write(file.path(),r#"<settings><servers><server><username>buildbot</username>
            <password>never-visible</password><configuration><httpHeaders><property>
            <value><![CDATA[custom-header]]></value></property></httpHeaders></configuration></server></servers>
            <proxies><proxy><password>proxy-pass</password></proxy></proxies></settings>"#).unwrap();
        let mut redactor = Redactor::default();
        redactor.settings(file.path());
        let text = redactor.clean(
            "buildbot never-visible proxy-pass custom-header https://user:other@example.org/x?q=x",
        );
        assert_eq!(text, "[…] […] […] […] […]");
        for line in [
            "-DapiToken=private",
            "Authorization: Basic Zm9v",
            "server.password = value",
        ] {
            assert_eq!(redactor.clean(line), "[…]");
        }
        assert_eq!(
            redactor.clean("[INFO] BUILD SUCCESS"),
            "[INFO] BUILD SUCCESS"
        );
    }
}
