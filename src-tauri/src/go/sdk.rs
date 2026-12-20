// Only process-local overrides are applied. The selected SDK boots the Go
// command, which resolves the active workspace and effective toolchain itself.
use super::Config;
use crate::{
    download,
    i18n::tr,
    job::{Job, Redactor},
};
use regex::Regex;
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashSet},
    env, fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::LazyLock,
};

type Environment = BTreeMap<String, String>;
const KEYS: &[&str] = &[
    "GOPROXY",
    "GOPRIVATE",
    "GONOPROXY",
    "GOSUMDB",
    "GONOSUMDB",
    "GOPATH",
    "GOMODCACHE",
    "GOTOOLCHAIN",
    "GOWORK",
    "GOOS",
    "GOARCH",
    "CGO_ENABLED",
];

#[derive(Serialize, Clone)]
pub struct Sdk {
    pub home: PathBuf,
    pub version: String,
}
#[derive(Serialize)]
pub struct Status {
    pub sdks: Vec<Sdk>,
    pub gopls: Option<PathBuf>,
    pub goimports: Option<PathBuf>,
    pub env: Environment,
    pub targets: Vec<String>,
}

#[derive(Clone, Debug, Default)]
pub struct Runtime {
    pub go: PathBuf,
    pub goroot: PathBuf,
    pub env: Environment,
    pub tags: String,
    pub version: String,
    pub effective: Environment,
}

impl Runtime {
    pub fn command(&self, cwd: &Path) -> Command {
        let mut cmd = Command::new(&self.go);
        cmd.current_dir(cwd).envs(&self.env);
        cmd
    }

    pub fn tool(&self, dir: &Path, name: &str) -> Option<PathBuf> {
        find_tool(dir, name, &self.effective)
    }
}

pub fn validate(cfg: &Config) -> Result<(), String> {
    if !cfg.sdk.is_empty() && !Path::new(&cfg.sdk).is_absolute()
        || cfg
            .env
            .iter()
            .any(|(k, v)| !KEYS.contains(&k.as_str()) || v.contains(['\r', '\n', '\0']))
        || !cfg
            .tags
            .chars()
            .all(|c| c.is_alphanumeric() || c.is_whitespace() || "_., ".contains(c))
    {
        return Err(tr("go.badEnvironment").into());
    }
    Ok(())
}

// Environment queries keep the configured proxy order and fallback operator.
// Strip userinfo and query strings before a value is sent to the webview.
pub fn clean(text: &str) -> String {
    static URL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"(?i)\b[a-z][a-z0-9+.-]*://[^\s,|"'<>]+"#).unwrap());
    URL.replace_all(text, |c: &regex::Captures<'_>| {
        let raw = c[0].split(['?', '#']).next().unwrap_or_default();
        let (scheme, rest) = raw.split_once("://").unwrap();
        let authority = rest.split('/').next().unwrap_or_default();
        if let Some((_, host)) = authority.rsplit_once('@') {
            format!("{scheme}://{host}{}", &rest[authority.len()..])
        } else {
            raw.to_owned()
        }
    })
    .into_owned()
}

fn executable(dir: &Path, name: &str) -> PathBuf {
    dir.join(format!("{name}{}", env::consts::EXE_SUFFIX))
}

fn path_dirs() -> impl Iterator<Item = PathBuf> {
    let mut paths: Vec<_> = env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|p| p.is_absolute())
        .collect();
    if !cfg!(windows) {
        paths.extend(
            [
                "/opt/homebrew/bin",
                "/usr/local/bin",
                "/usr/local/go/bin",
                "/usr/bin",
            ]
            .map(PathBuf::from),
        );
    }
    paths.into_iter()
}

fn runnable(p: &Path) -> bool {
    let Ok(meta) = p.metadata() else { return false };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    meta.is_file()
}

fn find_tool(dir: &Path, name: &str, effective: &Environment) -> Option<PathBuf> {
    let mut paths = vec![dir.join("tools/go/bin")];
    paths.extend(path_dirs());
    if let Some(bin) = effective.get("GOBIN") {
        paths.push(bin.into());
    }
    if let Some(gopath) = effective.get("GOPATH") {
        paths.extend(env::split_paths(gopath).map(|p| p.join("bin")));
    }
    if let Some(bin) = env::var_os("GOBIN") {
        paths.push(bin.into());
    }
    if let Some(gopath) = env::var_os("GOPATH") {
        paths.extend(env::split_paths(&gopath).map(|p| p.join("bin")));
    }
    if let Some(home) = env::home_dir() {
        paths.push(home.join("go/bin"));
    }
    paths
        .into_iter()
        .filter(|p| p.is_absolute())
        .map(|p| executable(&p, name))
        .find(|p| runnable(p))
}

fn go_in(p: &Path) -> PathBuf {
    if p.is_file() {
        p.to_owned()
    } else {
        executable(&p.join("bin"), "go")
    }
}

fn local_go(path: &Path) -> Command {
    let mut command = Command::new(path);
    command
        .env_remove("GOROOT")
        .env("GOTOOLCHAIN", "local")
        .env("GOWORK", "off")
        .current_dir(env::temp_dir())
        .stdin(Stdio::null());
    command
}

fn inspect(path: &Path) -> Option<Sdk> {
    if !runnable(path) {
        return None;
    }
    let output = local_go(path)
        .args(["env", "-json", "GOROOT", "GOVERSION"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let data: Environment = serde_json::from_slice(&output.stdout).ok()?;
    let home = PathBuf::from(data.get("GOROOT")?).canonicalize().ok()?;
    if !runnable(&go_in(&home)) || !home.join("src").is_dir() {
        return None;
    }
    Some(Sdk {
        home,
        version: data.get("GOVERSION")?.clone(),
    })
}

fn children(dir: &Path) -> Vec<PathBuf> {
    let mut paths: Vec<_> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    paths.sort_by_cached_key(|p| {
        std::cmp::Reverse(p.join("VERSION").is_file().then(|| {
            fs::read_to_string(p.join("VERSION"))
                .unwrap_or_default()
                .lines()
                .next()
                .unwrap_or_default()
                .trim_start_matches("go")
                .split('.')
                .map(|v| v.parse::<u32>().unwrap_or(0))
                .collect::<Vec<_>>()
        }))
    });
    paths
}

fn discover(dir: &Path, cfg: &Config) -> impl Iterator<Item = Sdk> {
    let mut paths = Vec::new();
    if !cfg.sdk.is_empty() {
        paths.push(go_in(Path::new(&cfg.sdk)));
    }
    if let Some(root) = env::var_os("GOROOT") {
        paths.push(go_in(Path::new(&root)));
    }
    paths.extend(path_dirs().map(|p| executable(&p, "go")));
    if let Some(home) = env::home_dir() {
        let roots = children(&home.join("sdk")).into_iter().filter(|p| {
            p.file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with("go"))
        });
        paths.extend(roots.map(|p| go_in(&p)));
    }
    if cfg!(windows) {
        paths.extend([r"C:\Program Files\Go", r"C:\Go"].map(|p| go_in(Path::new(p))));
    }
    paths.extend(
        children(&dir.join("tools/go/sdks"))
            .into_iter()
            .map(|p| go_in(&p)),
    );
    let mut paths_seen = HashSet::new();
    let mut homes_seen = HashSet::new();
    paths
        .into_iter()
        .filter(|p| p.is_absolute())
        .filter(move |p| p.canonicalize().is_ok_and(|k| paths_seen.insert(k)))
        .filter_map(|p| inspect(&p))
        .filter(move |s| homes_seen.insert(s.home.clone()))
}

pub(super) fn selected(dir: &Path, cfg: &Config) -> Result<Sdk, String> {
    if cfg.sdk.is_empty() {
        discover(dir, cfg).next()
    } else {
        inspect(&go_in(Path::new(&cfg.sdk)))
    }
    .ok_or_else(|| tr("go.sdkUnavailable").into())
}

fn read_env(cmd: &mut Command, job: &Job) -> Result<Environment, String> {
    cmd.args(["env", "-json"]).args(KEYS).args([
        "GOVERSION",
        "GOROOT",
        "GOMOD",
        "GOFLAGS",
        "GOBIN",
    ]);
    let output = job.output(cmd, None)?;
    if !output.status.success() {
        return Err(clean(&String::from_utf8_lossy(&output.stderr))
            .trim()
            .to_owned());
    }
    let mut env: Environment =
        serde_json::from_slice(&output.stdout).map_err(|_| tr("go.badEnvironment"))?;
    // GOFLAGS can contain linker secrets. It is passed to the process only.
    for (key, value) in &mut env {
        if key != "GOFLAGS" {
            *value = clean(value);
        }
    }
    Ok(env)
}

pub fn status(dir: &Path, cfg: &Config) -> Result<Status, String> {
    validate(cfg)?;
    let mut status = Status {
        sdks: discover(dir, cfg).collect(),
        gopls: None,
        goimports: None,
        env: Environment::new(),
        targets: vec![],
    };
    if let Some(sdk) = status.sdks.first() {
        let go = go_in(&sdk.home);
        let mut cmd = Command::new(&go);
        cmd.current_dir(env::temp_dir())
            .env_remove("GOROOT")
            .env("GO111MODULE", "off");
        if let Ok(mut data) = read_env(&mut cmd, &Job::default()) {
            data.remove("GOFLAGS");
            status.env = data;
        }
        if let Ok(output) = local_go(&go).args(["tool", "dist", "list"]).output() {
            status.targets = String::from_utf8_lossy(&output.stdout)
                .lines()
                .map(str::to_owned)
                .collect();
        }
    }
    let mut effective = status.env.clone();
    if let Some(path) = cfg.env.get("GOPATH").filter(|s| !s.is_empty()) {
        effective.insert("GOPATH".into(), path.clone());
    }
    status.gopls = find_tool(dir, "gopls", &effective);
    status.goimports = find_tool(dir, "goimports", &effective);
    Ok(status)
}

fn process_env(dir: &Path, sdk: &Sdk, cfg: &Config) -> Result<Environment, String> {
    let mut env: Environment = cfg
        .env
        .iter()
        .filter(|(_, v)| !v.is_empty())
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let path = env::join_paths(
        [sdk.home.join("bin"), dir.join("tools/go/bin")]
            .into_iter()
            .chain(path_dirs())
            .chain(
                children(&dir.join("tools/go/sdks"))
                    .into_iter()
                    .map(|p| p.join("bin")),
            ),
    )
    .map_err(|_| tr("go.badEnvironment"))?;
    env.insert("PATH".into(), path.to_string_lossy().into_owned());
    if !cfg.auto_download {
        env.insert("GOPROXY".into(), "off".into());
        env.insert("GONOPROXY".into(), "none".into());
    }
    Ok(env)
}

pub fn runtime(dir: &Path, cfg: &Config, cwd: &Path) -> Result<Runtime, String> {
    validate(cfg)?;
    let sdk = selected(dir, cfg)?;
    resolve_runtime(dir, cfg, cwd, &sdk, &Job::default())
}

pub(super) fn resolve_runtime(
    dir: &Path,
    cfg: &Config,
    cwd: &Path,
    sdk: &Sdk,
    job: &Job,
) -> Result<Runtime, String> {
    let mut env = process_env(dir, sdk, cfg)?;
    let mut command = Command::new(go_in(&sdk.home));
    command.env_remove("GOROOT").envs(&env).current_dir(cwd);
    let mut effective = read_env(&mut command, job)?;
    let goroot = PathBuf::from(effective.get("GOROOT").ok_or(tr("go.sdkUnavailable"))?);
    let go = go_in(&goroot);
    let version = effective.get("GOVERSION").cloned().unwrap_or_default();
    if !runnable(&go) {
        return Err(tr("go.sdkUnavailable").into());
    }
    if sdk.home != goroot {
        let selected = Sdk {
            home: goroot.clone(),
            version: version.clone(),
        };
        env = process_env(dir, &selected, cfg)?;
    }
    env.insert("GOROOT".into(), goroot.to_string_lossy().into_owned());
    let tags = cfg
        .tags
        .split([',', ' ', '\t', '\n', '\r'])
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(",");
    let flags = effective.remove("GOFLAGS").unwrap_or_default();
    if !tags.is_empty() {
        env.insert(
            "GOFLAGS".into(),
            format!("{flags} -tags={tags}").trim().into(),
        );
    }
    Ok(Runtime {
        go,
        goroot,
        env,
        tags,
        version,
        effective,
    })
}

fn metadata(url: &str, job: &Job) -> Result<String, String> {
    let mut cmd = Command::new("curl");
    cmd.args([
        "-q",
        "-fsSL",
        "--proto",
        "=https",
        "--connect-timeout",
        "6",
        "--max-time",
        "15",
        url,
    ]);
    let output = job.output(&mut cmd, None)?;
    if !output.status.success() {
        return Err(tr("tools.download").into());
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

fn host() -> (&'static str, &'static str) {
    let os = if cfg!(target_os = "macos") {
        "darwin"
    } else {
        env::consts::OS
    };
    let arch = match env::consts::ARCH {
        "x86_64" => "amd64",
        "x86" => "386",
        "aarch64" => "arm64",
        other => other,
    };
    (os, arch)
}

// GOTOOLCHAIN=auto/path looks up versioned names on PATH. Keep the alias
// beside Go itself so it discovers the right GOROOT, even on Windows.
fn version_alias(home: &Path, version: &str) -> Result<(), String> {
    let alias = executable(&home.join("bin"), version);
    if !alias.is_file() {
        fs::hard_link(go_in(home), &alias)
            .or_else(|_| fs::copy(go_in(home), &alias).map(|_| ()))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn install_sdk(dir: &Path, version: &str, job: &Job) -> Result<(), String> {
    let requested = version.trim().trim_start_matches("go");
    let latest = requested.is_empty() || requested == "latest";
    let version = if latest {
        let data = metadata("https://go.dev/VERSION?m=text", job)
            .or_else(|_| metadata("https://golang.google.cn/VERSION?m=text", job))?;
        data.lines()
            .next()
            .unwrap_or_default()
            .trim_start_matches("go")
            .to_string()
    } else {
        requested.to_string()
    };
    static VERSION: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^1\.[0-9]{1,3}(\.[0-9]{1,3})?$").unwrap());
    if !VERSION.is_match(&version) {
        return Err(tr("go.badSdkVersion").into());
    }
    let (os, arch) = host();
    let extension = if cfg!(windows) { "zip" } else { "tar.gz" };
    let target = dir.join("tools/go/sdks");
    let version = format!("go{version}");
    if let Some(home) = children(&target)
        .into_iter()
        .find(|home| inspect(&go_in(home)).is_some_and(|sdk| sdk.version == version))
    {
        return version_alias(&home, &version);
    }
    let url = format!("https://dl.google.com/go/{version}.{os}-{arch}.{extension}");
    let sha = metadata(&format!("{url}.sha256"), job)?;
    if sha.len() != 64 || !sha.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(tr("tools.checksum").into());
    }
    job.append(format!("↓ {version} · {os}/{arch}"));
    let home = download::distribution_with_job(&target, &url, Some(&sha), Some(job))?;
    if !inspect(&go_in(&home)).is_some_and(|sdk| sdk.version == version) {
        return Err(tr("go.sdkUnavailable").into());
    }
    version_alias(&home, &version)
}

pub fn install(
    dir: &Path,
    cfg: &Config,
    tool: &str,
    version: &str,
    job: &Job,
) -> Result<(), String> {
    validate(cfg)?;
    if tool == "sdk" {
        return install_sdk(dir, version, job);
    }
    let sdk = selected(dir, cfg)?;
    let minor = sdk
        .version
        .strip_prefix("go1.")
        .and_then(|rest| rest.split('.').next()?.parse::<u32>().ok())
        .unwrap_or_default();
    let (pkg, pin) = match tool {
        "goimports" => (
            "golang.org/x/tools/cmd/goimports",
            match minor {
                22 => "v0.29.0",
                23 => "v0.35.0",
                24 => "v0.40.0",
                25 => "v0.49.0",
                26 => "v0.54.0",
                _ => "latest",
            },
        ),
        "gopls" => (
            "golang.org/x/tools/gopls",
            match minor {
                22 => "v0.16.2",
                23 => "v0.18.1",
                24 => "v0.20.0",
                25 => "v0.21.1",
                26 => "v0.23.0",
                _ => "latest",
            },
        ),
        _ => return Err(tr("go.badEnvironment").into()),
    };
    let bin = dir.join("tools/go/bin");
    fs::create_dir_all(&bin).map_err(|e| e.to_string())?;
    let mut cmd = local_go(&go_in(&sdk.home));
    // Always build editor services for the host, even on a cross-compiled project.
    for (k, v) in &cfg.env {
        if !v.is_empty()
            && !matches!(
                k.as_str(),
                "GOOS" | "GOARCH" | "CGO_ENABLED" | "GOWORK" | "GOTOOLCHAIN"
            )
        {
            cmd.env(k, v);
        }
    }
    let (os, arch) = host();
    cmd.env("GOOS", os)
        .env("GOARCH", arch)
        .env_remove("CGO_ENABLED")
        .env("GOBIN", &bin)
        .env("GOFLAGS", "")
        .arg("install");
    // Newer macOS loaders require LC_UUID, which older Go internal linkers
    // omitted. The system linker emits that command for host tools.
    if cfg!(target_os = "macos") && minor < 24 {
        cmd.arg("-ldflags=-linkmode=external");
    }
    cmd.arg(format!("{pkg}@{pin}"));
    job.append(format!("go install {pkg}@{pin}"));
    let (success, _) = job.run(&mut cmd, Some(&Redactor::default()))?;
    if !success || !runnable(&executable(&bin, tool)) {
        return Err(tr("go.installFailed").into());
    }
    Ok(())
}
