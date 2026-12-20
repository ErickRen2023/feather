use super::{Config, Job};
use crate::{download, i18n::tr, java_settings::JAVAC};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
};

const MVN: &str = if cfg!(windows) { "mvn.cmd" } else { "mvn" };
const WRAPPER: &str = if cfg!(windows) { "mvnw.cmd" } else { "mvnw" };
const PROPERTIES: &str = ".mvn/wrapper/maven-wrapper.properties";
const MODEL: &str = include_str!("FeatherModel.java");
const URL: &str = "https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/3.9.9/apache-maven-3.9.9-bin.tar.gz";
const SHA: &str = "7a9cdf674fc1703d6382f5f330b3d110ea1b512b51f1652846d9e4e8a588d766";

fn executable(home: &Path) -> Option<PathBuf> {
    let path = if home.is_file() {
        home.to_owned()
    } else {
        home.join("bin").join(MVN)
    };
    if !path.is_absolute() || !path.is_file() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if path.metadata().ok()?.permissions().mode() & 0o111 == 0 {
            return None;
        }
    }
    Some(path)
}

fn discover() -> Option<PathBuf> {
    let path = env::var_os("PATH").unwrap_or_default();
    ["MAVEN_HOME", "M2_HOME"]
        .iter()
        .filter_map(env::var_os)
        .map(PathBuf::from)
        .chain(
            env::split_paths(&path)
                .filter(|p| p.is_absolute())
                .map(|p| p.join(MVN)),
        )
        .chain(
            [
                "/opt/homebrew/opt/maven",
                "/usr/local/opt/maven",
                "/usr/share/maven",
            ]
            .map(PathBuf::from),
        )
        .chain(env::home_dir().map(|p| p.join(".sdkman/candidates/maven/current")))
        .chain(bundled_maven())
        .find_map(|p| executable(&p))
}

fn bundled_maven() -> impl Iterator<Item = PathBuf> {
    env::home_dir()
        .map(|p| p.join("Applications"))
        .into_iter()
        .chain([PathBuf::from("/Applications")])
        .filter(|_| cfg!(target_os = "macos"))
        .flat_map(|base| {
            ["IntelliJ IDEA.app", "IntelliJ IDEA CE.app"]
                .map(|app| base.join(app).join("Contents/plugins/maven/lib/maven3"))
        })
}

pub fn has_wrapper(dir: &Path) -> bool {
    dir.join(WRAPPER).is_file() || dir.join(PROPERTIES).is_file()
}

// Detection is safe before trust. Inspect filenames without invoking Maven,
// executing a project Wrapper or triggering a download.
pub fn detect(dir: &Path, config: &Config) -> serde_json::Value {
    use serde_json::json;
    let (source, launcher) = if !config.home.as_os_str().is_empty() {
        let Some(path) = executable(&config.home) else {
            return json!({"source":"invalid","path":config.home});
        };
        ("custom", path)
    } else if let Some(path) = discover() {
        ("local", path)
    } else {
        let cache = download::distribution_path(&dir.join("tools/maven"), URL, Some(SHA));
        let Some(path) = executable(&cache) else {
            return json!({"source":"download","version":"3.9.9"});
        };
        ("cached", path)
    };
    let path = launcher.canonicalize().unwrap_or(launcher);
    let home = path
        .parent()
        .filter(|p| p.ends_with("bin"))
        .and_then(Path::parent)
        .unwrap_or(&path);
    let version = fs::read_dir(home.join("lib"))
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .find_map(|entry| {
            let file = entry.file_name();
            let version = file
                .to_str()?
                .strip_prefix("maven-core-")?
                .strip_suffix(".jar")?;
            version
                .starts_with(|c: char| c.is_ascii_digit())
                .then(|| version.to_owned())
        });
    json!({"source":source,"path":home,"version":version})
}

fn select(dir: &Path, cache: &Path, config: &Config) -> Result<PathBuf, String> {
    let wrapper = dir.join(WRAPPER);
    if wrapper.is_file() {
        return Ok(wrapper);
    }
    let props = dir.join(PROPERTIES);
    let home = if props.is_file() {
        let text = fs::read_to_string(props).map_err(|e| e.to_string())?;
        let property = |name| {
            text.lines()
                .filter_map(|l| l.split_once('='))
                .find(|(k, _)| k.trim() == name)
                .map(|(_, v)| v.trim())
        };
        let url = property("distributionUrl")
            .ok_or(tr("maven.wrapper"))?
            .replace("\\:", ":");
        download::distribution(cache, &url, property("distributionSha256Sum"))?
    } else if !config.home.as_os_str().is_empty() {
        config.home.clone()
    } else if let Some(path) = discover() {
        return Ok(path);
    } else {
        download::distribution(cache, URL, Some(SHA))?
    };
    executable(&home).ok_or_else(|| tr("maven.homeError").into())
}

pub struct Runtime<'a> {
    dir: &'a Path,
    jdk: &'a Path,
    config: &'a Config,
    executable: PathBuf,
}

impl<'a> Runtime<'a> {
    pub fn new(
        dir: &'a Path,
        cache: &Path,
        jdk: &'a Path,
        config: &'a Config,
    ) -> Result<Self, String> {
        Ok(Self {
            dir,
            jdk,
            config,
            executable: select(dir, &cache.join("maven"), config)?,
        })
    }

    pub fn command(&self) -> Command {
        let mut cmd = if cfg!(unix) && self.executable == self.dir.join(WRAPPER) {
            let mut sh = Command::new("/bin/sh");
            // BSD /sbin/sha256sum on macOS does not accept the Wrapper's
            // "sha256sum -c" stdin format. Let it use /usr/bin/shasum instead.
            #[cfg(target_os = "macos")]
            if let Some(path) = env::var_os("PATH") {
                let dirs = env::split_paths(&path).filter(|p| p != Path::new("/sbin"));
                if let Ok(path) = env::join_paths(dirs) {
                    sh.env("PATH", path);
                }
            }
            sh.arg(&self.executable);
            sh
        } else {
            Command::new(&self.executable)
        };
        cmd.current_dir(self.dir)
            .env("JAVA_HOME", self.jdk)
            .args(["-B", "-Dstyle.color=never"]);
        if !self.config.settings.as_os_str().is_empty() {
            cmd.arg("-s").arg(&self.config.settings);
        }
        if !self.config.repository.as_os_str().is_empty() {
            cmd.arg(format!(
                "-Dmaven.repo.local={}",
                self.config.repository.display()
            ));
        }
        if !self.config.profiles.trim().is_empty() {
            cmd.arg(format!("-P{}", self.config.profiles.trim()));
        }
        cmd
    }

    pub fn importer(&self, cache: &Path, job: &Job, output: &Path) -> Result<Command, String> {
        let mut version = job.capture(self.command().arg("-v"))?;
        // Retry a failed Wrapper bootstrap once. Never retry a build, a
        // checksum mismatch or a project model error.
        if self.executable == self.dir.join(WRAPPER) {
            let fetch_failed = |text: &str| {
                text.lines().any(|line| {
                    line.starts_with("curl: Failed to fetch ")
                        || line.starts_with("wget: Failed to fetch ")
                })
            };
            if fetch_failed(&version) {
                version = job.capture(self.command().arg("-v"))?;
                if fetch_failed(&version) {
                    return Err(tr("tools.download").into());
                }
            }
            if version.contains("Failed to validate Maven distribution SHA-256") {
                return Err(tr("tools.checksum").into());
            }
        }
        let home = version
            .lines()
            .find_map(|s| s.strip_prefix("Maven home: "))
            .map(|v| PathBuf::from(v.trim()))
            .filter(|p| p.join("lib").is_dir())
            .ok_or(tr("maven.homeError"))?;
        let key =
            download::hash(format!("{MODEL}{}{}", home.display(), self.jdk.display()).as_bytes());
        let ext = cache.join(format!("model-{key}.jar"));
        static COMPILE: Mutex<()> = Mutex::new(());
        let _guard = COMPILE.lock().unwrap();
        if !ext.is_file() {
            fs::create_dir_all(cache).map_err(|e| e.to_string())?;
            let tmp = tempfile::tempdir_in(cache).map_err(|e| e.to_string())?;
            let dir = tmp.path();
            fs::create_dir_all(dir.join("classes/META-INF/sisu")).map_err(|e| e.to_string())?;
            fs::write(
                dir.join("classes/META-INF/sisu/javax.inject.Named"),
                "dev.feather.FeatherModel\n",
            )
            .map_err(|e| e.to_string())?;
            fs::write(dir.join("FeatherModel.java"), MODEL).map_err(|e| e.to_string())?;
            job.capture(
                Command::new(self.jdk.join("bin").join(JAVAC))
                    .current_dir(dir)
                    .args([
                        "-proc:none",
                        "--release",
                        "11",
                        "-encoding",
                        "UTF-8",
                        "-classpath",
                    ])
                    .arg(home.join("lib/*"))
                    .args(["-d", "classes", "FeatherModel.java"]),
            )?;
            if !dir.join("classes/dev/feather/FeatherModel.class").exists() {
                return Err(tr("maven.extension").into());
            }
            job.capture(
                Command::new(self.jdk.join("bin").join("jar"))
                    .current_dir(dir)
                    .args(["cf", "ext.jar", "-C", "classes", "."]),
            )?;
            fs::rename(dir.join("ext.jar"), &ext).map_err(|e| e.to_string())?;
        }
        let mut cmd = self.command();
        // An intentionally invalid phase also prevents a POM's defaultGoal running
        // if the installation cannot load our lifecycle participant.
        cmd.env("FEATHER_MODEL", output)
            .arg(format!("-Dmaven.ext.class.path={}", ext.display()))
            .arg("feather-import-only");
        Ok(cmd)
    }
}
