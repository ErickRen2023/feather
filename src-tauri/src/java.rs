//! Local JDK discovery and a lazy, bounded javac process. No project command,
//! executable path, compiler flags or classpath are accepted from the webview.
use serde::Serialize;
use std::{
    env, fs,
    io::{self, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Mutex, Weak},
    time::Duration,
};
use tempfile::TempDir;

const JAVA: &str = if cfg!(windows) { "java.exe" } else { "java" };
const JAVAC: &str = if cfg!(windows) { "javac.exe" } else { "javac" };

#[derive(Serialize, Clone, Debug)]
pub struct Jdk {
    pub home: PathBuf,
    version: String,
    sources: bool,
    custom: bool,
}

fn locate(path: &Path, custom: bool) -> Option<Jdk> {
    let home = if path.join("Contents/Home").is_dir() {
        path.join("Contents/Home")
    } else if path.ends_with("bin") {
        path.parent()?.to_owned()
    } else {
        path.to_owned()
    };
    if !home.is_absolute()
        || !home.join("bin").join(JAVA).is_file()
        || !home.join("bin").join(JAVAC).is_file()
    {
        return None;
    }
    let release = fs::read_to_string(home.join("release")).ok()?;
    let version = release
        .lines()
        .find_map(|l| l.strip_prefix("JAVA_VERSION="))?
        .trim_matches('"');
    if version.split(['.', '-', '+']).next()?.parse::<u32>().ok()? < 11 {
        return None;
    }
    Some(Jdk {
        sources: home.join("lib/src.zip").is_file() || home.join("src.zip").is_file(),
        home,
        version: version.into(),
        custom,
    })
}

fn detect() -> Option<Jdk> {
    if let Some(jdk) = env::var_os("JAVA_HOME").and_then(|p| locate(Path::new(&p), false)) {
        return Some(jdk);
    }
    if let Some(paths) = env::var_os("PATH") {
        for dir in env::split_paths(&paths).filter(|dir| dir.is_absolute()) {
            if let Ok(bin) = dir.join(JAVAC).canonicalize() {
                if let Some(jdk) = bin.parent().and_then(|p| locate(p, false)) {
                    return Some(jdk);
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = Command::new("/usr/libexec/java_home")
            .args(["-v", "11+"])
            .output()
        {
            if output.status.success() {
                if let Some(jdk) = locate(
                    Path::new(String::from_utf8_lossy(&output.stdout).trim()),
                    false,
                ) {
                    return Some(jdk);
                }
            }
        }
        for prefix in ["/opt/homebrew/opt", "/usr/local/opt"] {
            for name in [
                "openjdk",
                "openjdk@25",
                "openjdk@21",
                "openjdk@17",
                "openjdk@11",
            ] {
                if let Some(jdk) = locate(
                    &Path::new(prefix).join(name).join("libexec/openjdk.jdk"),
                    false,
                ) {
                    return Some(jdk);
                }
            }
        }
    }
    None
}

pub fn configured(config: &Path) -> Result<Option<Jdk>, String> {
    match fs::read_to_string(config) {
        Ok(home) => locate(Path::new(&home), true)
            .map(Some)
            .ok_or_else(|| "已选的 JDK 不可用，请重新选取或恢复自动检测".into()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(detect()),
        Err(e) => Err(e.to_string()),
    }
}

// Only called with an OS folder picker result, or None for automatic detection.
pub fn configure(config: &Path, selected: Option<&Path>) -> Result<Option<Jdk>, String> {
    if let Some(path) = selected {
        let jdk = locate(path, true)
            .ok_or("请选择 JDK 11 或更高版本的主目录，需包含 bin/java 和 bin/javac")?;
        let parent = config.parent().ok_or("无法确定配置目录")?;
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
        temp.write_all(jdk.home.to_str().ok_or("JDK 路径无效")?.as_bytes())
            .map_err(|e| e.to_string())?;
        temp.persist(config).map_err(|e| e.to_string())?;
        return Ok(Some(jdk));
    }
    if config.is_file() {
        fs::remove_file(config).map_err(|e| e.to_string())?;
    }
    Ok(detect())
}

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
pub struct Report {
    issues: Vec<Issue>,
    target: Option<Target>,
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
        return Err(io::Error::other("Java 响应过大"));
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
        return Err(io::Error::other("Java 诊断格式错误"));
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
    Ok(Report { issues, target })
}

struct Process {
    home: PathBuf,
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
                "-Xmx192m",
                "-XX:TieredStopAtLevel=1",
                "-Djava.awt.headless=true",
                "-Dfile.encoding=UTF-8",
            ])
            .arg(&helper)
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
        std::thread::spawn(move || {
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
        Ok(Self {
            home: home.to_owned(),
            child,
            request,
            reply,
            _dir: dir,
        })
    }
}

#[derive(Default)]
pub struct Service(Arc<Mutex<Option<Process>>>);

impl Service {
    pub fn stop(&self) {
        *self.0.lock().unwrap() = None;
    }

    pub fn analyze(
        &self,
        home: &Path,
        project: Option<&Path>,
        path: &str,
        text: &str,
        pos: Option<u32>,
    ) -> Result<Report, String> {
        if !path.to_ascii_lowercase().ends_with(".java")
            || path.len() > 4096
            || text.len() > 2_000_000
            || pos.is_some_and(|n| n > text.len() as u32)
        {
            return Err("Java 请求无效".into());
        }
        let mut data = Vec::new();
        data.extend_from_slice(&pos.unwrap_or(u32::MAX).to_be_bytes());
        for part in [project.and_then(Path::to_str).unwrap_or(""), path, text] {
            data.extend_from_slice(&(part.len() as u32).to_be_bytes());
            data.extend_from_slice(part.as_bytes());
        }
        let mut slot = self.0.lock().unwrap();
        if slot.as_ref().is_none_or(|p| p.home != home) {
            *slot = Some(
                Process::launch(home, Arc::downgrade(&self.0))
                    .map_err(|e| format!("无法启动 JDK：{e}"))?,
            );
        }
        let process = slot.as_ref().unwrap();
        let result = process
            .request
            .send(data)
            .map_err(|_| "Java 解析器已退出".to_string())
            .and_then(|_| {
                process
                    .reply
                    .recv_timeout(Duration::from_secs(15))
                    .map_err(|e| format!("Java 解析器未响应：{e}"))
            })
            .and_then(|r| r.map_err(|e| format!("Java 解析失败：{e}")));
        if result.is_err() {
            *slot = None;
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_valid_jdk_selections_replace_the_saved_home() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("Test.jdk/Contents/Home");
        let bin = home.join("bin");
        let config = dir.path().join("config/jdk-home");
        fs::create_dir_all(&bin).unwrap();
        fs::write(bin.join(JAVA), "").unwrap();
        assert!(configure(&config, Some(&home)).is_err());
        fs::write(bin.join(JAVAC), "").unwrap();
        fs::write(home.join("release"), "JAVA_VERSION=\"1.8.0\"").unwrap();
        assert!(configure(&config, Some(&home)).is_err());
        fs::write(home.join("release"), "JAVA_VERSION=\"17.0.10\"").unwrap();
        configure(&config, Some(&dir.path().join("Test.jdk"))).unwrap();
        assert!(configure(&config, Some(dir.path())).is_err());
        let saved = configured(&config).unwrap().unwrap();
        assert_eq!(saved.home, home);
        assert!(saved.custom);
        assert!(!saved.sources);
        configure(&config, None).unwrap();
        assert!(!config.exists());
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
                    &jdk.home,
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
        if jdk.sources {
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
        assert!(scan(good, good.rfind("describe")).target.is_none());
        assert!(!scan("class Station { String broken = ; }", None)
            .issues
            .is_empty());
        assert!(!scan("class Station { String bad(){return 1;} }", None)
            .issues
            .is_empty());
        service.stop();
    }
}
