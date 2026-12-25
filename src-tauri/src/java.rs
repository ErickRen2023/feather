//! Lazy, bounded javac process. The native registry supplies the JDK and release.
use crate::i18n::tr;
use crate::java_settings::{Profile, JAVA};
use crate::libraries::{ClassPath, Operation, Query};
use serde::Serialize;
use std::{
    fs,
    io::{self, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Mutex, Weak},
    time::Duration,
};
use tempfile::TempDir;

#[derive(Debug, Serialize)]
pub struct Issue {
    from: u32,
    to: u32,
    message: String,
    severity: &'static str,
}

#[derive(Debug, Serialize)]
pub struct Target {
    path: String,
    text: String,
    from: u32,
    to: u32,
}

#[derive(Debug, Serialize)]
struct Completion {
    label: String,
    detail: String,
    #[serde(rename = "type")]
    kind: String,
}
#[derive(Debug, Serialize)]
struct Location {
    path: String,
    from: u32,
    to: u32,
}
#[derive(Debug, Serialize)]
pub struct Report {
    locations: Vec<Location>,
    issues: Vec<Issue>,
    target: Option<Target>,
    entries: Vec<LibraryEntry>,
    related: Option<[u32; 2]>,
    resolved: bool,
    completions: Vec<Completion>,
    hover: String,
    signature: String,
    active: u32,
}

#[derive(Debug, Serialize)]
struct LibraryEntry {
    path: String,
    name: String,
    folder: bool,
    sources: bool,
}

// Big-endian, length-prefixed UTF-8. javac and CodeMirror both use UTF-16 offsets.
fn number(reader: &mut impl Read) -> io::Result<u32> {
    let mut bytes = [0; 4];
    reader.read_exact(&mut bytes)?;
    Ok(u32::from_be_bytes(bytes))
}
fn string(reader: &mut impl Read) -> io::Result<String> {
    let len = number(reader)? as usize;
    if len > 5 * 1024 * 1024 {
        return Err(io::Error::other(tr("java.response")));
    }
    let mut bytes = vec![0; len];
    reader.read_exact(&mut bytes)?;
    String::from_utf8(bytes).map_err(io::Error::other)
}
fn report(reader: &mut impl Read) -> io::Result<Report> {
    let count = number(reader)?;
    if count == u32::MAX {
        return Err(io::Error::other(string(reader)?));
    }
    if count > 100 {
        return Err(io::Error::other(tr("java.badDiagnostic")));
    }
    let mut issues = Vec::new();
    for _ in 0..count {
        issues.push(Issue {
            from: number(reader)?,
            to: number(reader)?,
            message: string(reader)?,
            severity: "error",
        });
    }
    let path = string(reader)?;
    let target = if path.is_empty() {
        None
    } else {
        Some(Target {
            path,
            text: string(reader)?,
            from: number(reader)?,
            to: number(reader)?,
        })
    };
    let count = number(reader)?;
    if count > 100_000 {
        return Err(io::Error::other(tr("java.response")));
    }
    let mut entries = Vec::with_capacity(count as usize);
    for _ in 0..count {
        entries.push(LibraryEntry {
            path: string(reader)?,
            name: string(reader)?,
            folder: number(reader)? != 0,
            sources: number(reader)? != 0,
        });
    }
    let start = number(reader)?;
    let related = if start == u32::MAX {
        None
    } else {
        Some([start, number(reader)?])
    };
    let resolved = number(reader)? != 0;
    let count = number(reader)?;
    if count > 500 {
        return Err(io::Error::other(tr("java.response")));
    }
    let mut completions = Vec::new();
    for _ in 0..count {
        completions.push(Completion {
            label: string(reader)?,
            detail: string(reader)?,
            kind: string(reader)?,
        })
    }
    Ok(Report {
        completions,
        hover: string(reader)?,
        signature: string(reader)?,
        active: number(reader)?,
        locations: {
            let n = number(reader)?;
            if n > 10000 {
                return Err(io::Error::other(tr("java.response")));
            }
            (0..n)
                .map(|_| {
                    Ok(Location {
                        path: string(reader)?,
                        from: number(reader)?,
                        to: number(reader)?,
                    })
                })
                .collect::<io::Result<_>>()?
        },
        issues,
        target,
        entries,
        related,
        resolved,
    })
}

fn read_releases(reader: &mut impl Read) -> io::Result<Vec<u16>> {
    let count = number(reader)?;
    if !(1..=128).contains(&count) {
        return Err(io::Error::other(tr("java.unknown")));
    }
    (0..count)
        .map(|_| u16::try_from(number(reader)?).map_err(io::Error::other))
        .collect()
}

struct Process {
    home: PathBuf,
    releases: Vec<u16>,
    child: Child,
    request: mpsc::Sender<Vec<u8>>,
    reply: mpsc::Receiver<io::Result<Report>>,
    _dir: TempDir,
}

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Process {
    fn launch(home: &Path, owner: Weak<Mutex<Option<Self>>>) -> io::Result<Self> {
        let dir = tempfile::tempdir()?;
        let helper = dir.path().join("FeatherJava.java");
        fs::write(&helper, include_str!("FeatherJava.java"))?;
        fs::write(
            dir.path().join("FeatherLombok.java"),
            include_str!("FeatherLombok.java"),
        )?;
        fs::write(
            dir.path().join("FeatherLibraries.java"),
            include_str!("FeatherLibraries.java"),
        )?;
        let compiled = Command::new(home.join("bin").join(crate::java_settings::JAVAC))
            .current_dir(dir.path())
            .args([
                "-J-XX:TieredStopAtLevel=1",
                "-proc:none",
                "-encoding",
                "UTF-8",
                "-classpath",
                ".",
                "FeatherJava.java",
                "FeatherLombok.java",
                "FeatherLibraries.java",
            ])
            .env_remove("JAVA_TOOL_OPTIONS")
            .env_remove("_JAVA_OPTIONS")
            .env_remove("JDK_JAVAC_OPTIONS")
            .output()?;
        if !compiled.status.success() {
            return Err(io::Error::other(
                String::from_utf8_lossy(&compiled.stderr).into_owned(),
            ));
        }
        let mut cmd = Command::new(home.join("bin").join(JAVA));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut child = cmd
            .current_dir(dir.path())
            .args([
                "-Xms16m",
                "-Xmx384m",
                "-XX:TieredStopAtLevel=1",
                "-Djava.awt.headless=true",
                "-Dfile.encoding=UTF-8",
            ])
            .args(["-cp", ".", "FeatherJava"])
            .env_remove("CLASSPATH")
            .env_remove("JAVA_TOOL_OPTIONS")
            .env_remove("_JAVA_OPTIONS")
            .env_remove("JDK_JAVA_OPTIONS")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let mut input = child.stdin.take().unwrap();
        let mut output = BufReader::new(child.stdout.take().unwrap());
        let (request, rx) = mpsc::channel::<Vec<u8>>();
        let (tx, reply) = mpsc::channel();
        let pid = child.id();
        let (ready, startup) = mpsc::channel();
        std::thread::spawn(move || {
            if ready.send(read_releases(&mut output)).is_err() {
                return;
            }
            loop {
                let data = match rx.recv_timeout(Duration::from_secs(120)) {
                    Ok(data) => data,
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        // Release the JVM after two idle minutes. A request waiting
                        // for its reply holds this lock, so never block acquiring it.
                        let Some(owner) = owner.upgrade() else { break };
                        let Ok(mut slot) = owner.try_lock() else {
                            continue;
                        };
                        if slot.as_ref().is_some_and(|p| p.child.id() == pid) {
                            *slot = None;
                        }
                        break;
                    }
                };
                let result = input.write_all(&data).and_then(|_| report(&mut output));
                let failed = result.is_err();
                if tx.send(result).is_err() || failed {
                    break;
                }
            }
        });
        let mut process = Self {
            home: home.to_owned(),
            releases: Vec::new(),
            child,
            request,
            reply,
            _dir: dir,
        };
        // Own the child before waiting so Drop cleans it up on timeout or malformed output.
        process.releases = startup
            .recv_timeout(Duration::from_secs(15))
            .map_err(io::Error::other)??;
        Ok(process)
    }
}

#[derive(Default)]
pub struct Service(Arc<Mutex<Option<Process>>>);

impl Service {
    #[cfg(test)]
    pub fn analyze(
        &self,
        jdk: &Profile,
        project: Option<&Path>,
        path: &str,
        text: &str,
        pos: Option<u32>,
    ) -> Result<Report, String> {
        self.request(
            jdk,
            project,
            &Query {
                path: path.into(),
                text: text.into(),
                pos,
                ..Query::default()
            },
            &ClassPath {
                context: path.into(),
                ..ClassPath::default()
            },
            None,
        )
    }
    pub fn query(
        &self,
        dir: &Path,
        root: Option<&crate::project::Root>,
        model: &crate::maven::Model,
        query: Query,
        confirm: impl FnOnce() -> bool,
    ) -> Result<Option<Report>, String> {
        let Some((jdk, cp)) = ClassPath::resolve(dir, root, model, &query)? else {
            return Ok(None);
        };
        let project = root.and_then(|r| r.directory().ok());
        let result = self.request(&jdk, project, &query, &cp, None)?;
        if result
            .target
            .as_ref()
            .is_some_and(|t| t.path.starts_with("api:/"))
        {
            if let Ok(cfr) = crate::download::cfr(&cp.tools, confirm) {
                return self
                    .request(&jdk, project, &query, &cp, Some(&cfr))
                    .map(Some);
            }
        }
        Ok(Some(result))
    }
    fn request(
        &self,
        jdk: &Profile,
        project: Option<&Path>,
        query: &Query,
        cp: &ClassPath,
        cfr: Option<&Path>,
    ) -> Result<Report, String> {
        let Query {
            path,
            text,
            pos,
            operation,
            ..
        } = query;
        if (matches!(
            operation,
            Operation::Analyze
                | Operation::Complete
                | Operation::Hover
                | Operation::Signature
                | Operation::References
                | Operation::Implementation
        ) && !path.to_ascii_lowercase().ends_with(".java"))
            || path.len() > 4096
            || text.len() > 5 * 1024 * 1024
            || pos.is_some_and(|n| n > text.len() as u32)
        {
            return Err(tr("java.invalid").into());
        }
        let mut data = Vec::new();
        let position = match operation {
            Operation::Analyze
            | Operation::Complete
            | Operation::Hover
            | Operation::Signature
            | Operation::References
            | Operation::Implementation => pos.unwrap_or(u32::MAX),
            Operation::Roots => (-2i32) as u32,
            Operation::Children => (-3i32) as u32,
            Operation::Open => (-4i32) as u32,
            Operation::KotlinSources => (-5i32) as u32,
        };
        data.extend_from_slice(&position.to_be_bytes());
        data.push(match operation {
            Operation::Complete => 1,
            Operation::Hover => 2,
            Operation::Signature => 3,
            Operation::References => 4,
            Operation::Implementation => 5,
            _ => 0,
        });
        data.extend_from_slice(&u32::from(jdk.release.unwrap_or(0)).to_be_bytes());
        fn put(data: &mut Vec<u8>, part: &str) {
            data.extend_from_slice(&(part.len() as u32).to_be_bytes());
            data.extend_from_slice(part.as_bytes());
        }
        for part in [
            crate::i18n::locale(),
            project.and_then(Path::to_str).unwrap_or(""),
            path,
            text,
            &cp.context,
            cfr.and_then(Path::to_str).unwrap_or(""),
            cp.lombok.as_deref().and_then(Path::to_str).unwrap_or(""),
        ] {
            put(&mut data, part);
        }
        data.push(cp.managed.into());
        data.extend_from_slice(&(cp.sources.len() as u32).to_be_bytes());
        for path in &cp.sources {
            put(&mut data, &path.to_string_lossy());
        }
        data.extend_from_slice(&(cp.archives.len() as u32).to_be_bytes());
        for lib in &cp.archives {
            put(&mut data, &lib.binary.to_string_lossy());
            put(
                &mut data,
                lib.source.as_deref().and_then(Path::to_str).unwrap_or(""),
            );
            put(&mut data, &lib.name);
        }
        // Explicit navigation snapshots include dirty editors. Keep each
        // attribution run inside the module's source set and memory budget.
        let mut snapshots = Vec::new();
        let mut bytes = 0;
        if let Some(base) = project {
            for (name, source) in &query.snapshots {
                if name == path
                    || !name.ends_with(".java")
                    || name.ends_with("module-info.java")
                    || name.len() > 4096
                    || name.contains([':', '\\'])
                    || Path::new(name)
                        .components()
                        .any(|c| !matches!(c, std::path::Component::Normal(_)))
                {
                    continue;
                }
                if cp.managed
                    && !cp
                        .sources
                        .iter()
                        .chain(&cp.callers)
                        .any(|dir| base.join(name).starts_with(dir))
                {
                    continue;
                }
                bytes += source.len();
                if bytes > 10 * 1024 * 1024 || snapshots.len() == 800 {
                    break;
                }
                snapshots.push((name, source));
            }
        }
        data.extend_from_slice(&(snapshots.len() as u32).to_be_bytes());
        for (name, source) in snapshots {
            put(&mut data, name);
            put(&mut data, source)
        }
        self.with_process(&jdk.home, |process| {
            if jdk
                .release
                .is_some_and(|release| !process.releases.contains(&release))
            {
                return Err(tr("java.unsupported").into());
            }
            process
                .request
                .send(data)
                .map_err(|_| tr("java.exited").to_string())?;
            process
                .reply
                .recv_timeout(Duration::from_secs(15))
                .map_err(|e| tr("java.timeout").replace("{e}", &e.to_string()))?
                .map_err(|e| tr("java.failed").replace("{e}", &e.to_string()))
        })
    }

    pub fn releases(&self, home: &Path) -> Result<Vec<u16>, String> {
        self.with_process(home, |p| Ok(p.releases.clone()))
    }

    fn with_process<T>(
        &self,
        home: &Path,
        run: impl FnOnce(&Process) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut slot = self.0.lock().unwrap();
        if slot.as_ref().is_none_or(|p| p.home != home) {
            *slot = Some(
                Process::launch(home, Arc::downgrade(&self.0))
                    .map_err(|e| tr("java.start").replace("{e}", &e.to_string()))?,
            );
        }
        let result = run(slot.as_ref().unwrap());
        if result.is_err() {
            *slot = None;
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::java_settings::{self, JAVAC};

    fn detect() -> Option<Profile> {
        java_settings::configured(tempfile::tempdir().unwrap().path()).unwrap()
    }

    #[test]
    fn resolves_local_maven_properties_and_gradle_sources_offline() {
        let Some(jdk) = detect() else { return };
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let src = Path::new(env!("CARGO_MANIFEST_DIR"));
        assert!(Command::new(jdk.home.join("bin").join(JAVAC))
            .current_dir(&root)
            .args(["-proc:none", "-encoding", "UTF-8", "-d", "."])
            .arg(src.join("src/FeatherJava.java"))
            .arg(src.join("src/FeatherLombok.java"))
            .arg(src.join("src/FeatherLibraries.java"))
            .arg(src.join("../tests/JavaProjectTest.java"))
            .status()
            .unwrap()
            .success());
        assert!(Command::new(jdk.home.join("bin").join(JAVA))
            .current_dir(&root)
            .env("GRADLE_USER_HOME", root.join("gradle"))
            .arg(format!("-Duser.home={}", root.display()))
            .args(["-ea", "-cp", ".", "JavaProjectTest"])
            .status()
            .unwrap()
            .success());
    }

    #[test]
    fn standards_change_apis_and_syntax_without_breaking_source_lookup() {
        let Some(mut jdk) = detect() else { return };
        let service = Service::default();
        let releases = service.releases(&jdk.home).unwrap();
        assert!(releases.len() > 1);
        let code = r#"class Test { String s = "ab".repeat(2); }"#;
        let check = |jdk: &Profile, code: &str| {
            service
                .analyze(
                    jdk,
                    None,
                    "Test.java",
                    code,
                    code.find("String").map(|i| i as u32),
                )
                .unwrap()
        };
        assert!(check(&jdk, code).issues.is_empty());
        if releases.contains(&8) {
            jdk.release = Some(8);
            let result = check(&jdk, code);
            assert_eq!(result.issues.len(), 1);
            assert!(result.issues[0].message.contains("repeat"));
            assert!(result
                .target
                .unwrap()
                .path
                .ends_with("java.base/java/lang/String.java"));
        }
        if releases.contains(&11) && releases.contains(&17) {
            let record = "record Test(int number) {}";
            jdk.release = Some(11);
            assert!(!check(&jdk, record).issues.is_empty());
            jdk.release = Some(17);
            assert!(check(&jdk, record).issues.is_empty());
        }
        jdk.release = None;
        assert!(check(&jdk, code).issues.is_empty());
    }

    #[test]
    fn javac_checks_live_utf16_ranges_and_resolves_the_real_library() {
        let Some(jdk) = detect() else {
            eprintln!("No JDK 11+ installed");
            return;
        };
        let service = Service::default();
        let good = include_str!("../../examples/nimbus/tools/Station.java");
        let bad = good.trim_end().strip_suffix('}').unwrap().to_string()
            + "    /* 🌏 */ String a = 1;\n}\n";
        let scan = |text: &str, pos: Option<usize>| {
            service
                .analyze(
                    &jdk,
                    None,
                    "tools/Station.java",
                    text,
                    pos.map(|n| text[..n].encode_utf16().count() as u32),
                )
                .unwrap()
        };
        let result = scan(&bad, bad.rfind("String"));
        assert_eq!(result.issues.len(), 1);
        let offset = bad[..bad.rfind('1').unwrap()].encode_utf16().count() as u32;
        assert_eq!(
            (result.issues[0].from, result.issues[0].to),
            (offset, offset + 1)
        );
        let string = result.target.unwrap();
        assert!(string.path.ends_with("java.base/java/lang/String.java"));
        let chars: Vec<_> = string.text.encode_utf16().collect();
        assert_eq!(
            String::from_utf16(&chars[string.from as usize..string.to as usize]).unwrap(),
            "String"
        );
        if jdk.home.join("lib/src.zip").is_file() || jdk.home.join("src.zip").is_file() {
            assert!(string.path.starts_with("jdk:/"));
            assert!(string.text.contains("class String"));
        }
        let fixed = scan(good, good.find("println"));
        assert!(fixed.issues.is_empty());
        assert!(fixed
            .target
            .unwrap()
            .path
            .ends_with("/java/io/PrintStream.java"));
        let local = scan(good, good.rfind("describe")).target.unwrap();
        let declaration = good.find("describe(double").unwrap() as u32;
        assert_eq!(local.path, "tools/Station.java");
        assert_eq!((local.from, local.to), (declaration, declaration + 8));
        assert!(!scan("class Station { String broken = ; }", None)
            .issues
            .is_empty());
        assert!(!scan("class Station { String bad(){return 1;} }", None)
            .issues
            .is_empty());
    }
}
