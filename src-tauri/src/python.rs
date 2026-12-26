//! Discover paths without starting an interpreter. Activation is scoped to one
//! project and executable, with native confirmation before executing any code.
use crate::{
    i18n::tr,
    job::{Job, Redactor},
    project::Root,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs,
    io::Read,
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex},
};

#[path = "python/environment.rs"]
mod environment;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Request {
    Scope {
        module: String,
        request: Box<Request>,
    },
    Probe {
        #[serde(default)]
        folders: Vec<String>,
        preferred: Option<String>,
    },
    Create {
        interpreter: String,
    },
    Refresh,
    Install,
    BootstrapPip,
    Activate {
        interpreter: String,
    },
    Sources {
        modules: Vec<String>,
    },
    Children {
        path: String,
    },
    Read {
        path: String,
    },
    Run {
        action: String,
        path: String,
        args: String,
        env: String,
        cwd: String,
    },
    Logs,
    Stop,
    Close,
}

#[derive(Default)]
struct State {
    id: u64,
    runtime: Option<Arc<Runtime>>,
    scopes: BTreeMap<String, Arc<Service>>,
    job: Option<Arc<Job>>,
}
#[derive(Default)]
pub struct Service(Mutex<State>);

const PROBE: &str = r#"
import json, sys, sysconfig, os
from importlib import metadata
stdlib = sysconfig.get_path("stdlib")
sites = [p for p in sys.path if p and os.path.isdir(p) and p.endswith(("site-packages","dist-packages"))]
# In isolated mode sys.path has no project cwd/PYTHONPATH. Entries added by
# the approved environment's .pth files are editable roots, not stdlib.
base = {os.path.realpath(p) for p in (stdlib,sysconfig.get_path("platstdlib"),sysconfig.get_config_var("DESTSHARED")) if p}
sites += [p for p in sys.path if p and p not in sites and os.path.isdir(p) and os.path.realpath(p) not in base and os.path.basename(p) != 'lib-dynload']
editable = {}
for finder in sys.meta_path:
    module = sys.modules.get(getattr(finder, "__module__", ""))
    if module and module.__name__.startswith("__editable__"):
        for name, path in vars(module).get("MAPPING",{}).items():
            if name.isidentifier() and isinstance(path,str) and os.path.isdir(path): editable[name] = path
packages = sorted({(d.metadata.get("Name") or "?", d.version or "?") for d in metadata.distributions()})
print(json.dumps({"version":"%d.%d" % sys.version_info[:2],"prefix":sys.prefix, "venv":sys.prefix!=sys.base_prefix or hasattr(sys,"real_prefix"),"stdlib":stdlib,"sites":sites,"editable":editable,"packages":packages}))
"#;
#[derive(Deserialize)]
struct Info {
    prefix: PathBuf,
    venv: bool,
    version: String,
    stdlib: PathBuf,
    sites: Vec<PathBuf>,
    #[serde(default)]
    editable: BTreeMap<String, PathBuf>,
    packages: Vec<(String, String)>,
}
struct Runtime {
    identity: environment::Identity,
    venv: Option<PathBuf>,
    exe: PathBuf,
    roots: Vec<PathBuf>,
    editable: BTreeMap<String, PathBuf>,
}

fn entries(dir: &Path) -> Vec<(String, bool)> {
    let mut result = Vec::new();
    if let Ok(children) = fs::read_dir(dir) {
        for child in children.flatten().take(20000) {
            let Ok(kind) = child.file_type() else {
                continue;
            };
            let Ok(name) = child.file_name().into_string() else {
                continue;
            };
            if name.starts_with('.')
                || name == "__pycache__"
                || name.ends_with(".dist-info")
                || name.ends_with(".egg-info")
            {
                continue;
            }
            if kind.is_dir()
                || (kind.is_file() && (name.ends_with(".py") || name.ends_with(".pyi")))
            {
                result.push((name, kind.is_dir()))
            }
        }
    }
    result.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    result
}

fn read(path: &Path) -> Result<String, String> {
    if !path.is_file()
        || !matches!(
            path.extension().and_then(|p| p.to_str()),
            Some("py" | "pyi")
        )
    {
        return Err(tr("file.invalidPath").into());
    }
    let mut source = String::new();
    fs::File::open(path)
        .and_then(|f| f.take(2_000_001).read_to_string(&mut source))
        .map_err(|_| tr("file.encoding"))?;
    if source.len() > 2_000_000 {
        return Err(tr("file.maxSize").into());
    }
    Ok(source
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n"))
}
impl Runtime {
    fn start(
        exe: PathBuf,
        identity: environment::Identity,
        job: &Job,
    ) -> Result<(Self, Value), String> {
        if environment::Identity::read(&exe).as_ref() != Some(&identity) {
            return Err(tr("py.stale").into());
        }
        let result = job
            .output(
                environment::command(&exe, None)?
                    .current_dir(env::temp_dir())
                    .args(["-I", "-B", "-c", PROBE]),
                Some(&[]),
            )
            .map_err(|_| tr("py.probeFailed"))?;
        if !result.status.success() {
            return Err(tr("py.probeFailed").into());
        }
        let info: Info =
            serde_json::from_slice(&result.stdout).map_err(|_| tr("py.probeFailed"))?;
        if environment::Identity::read(&exe).as_ref() != Some(&identity) {
            return Err(tr("py.stale").into());
        }
        if let Some(dir) =
            environment::prefix(&exe).filter(|p| p.join(environment::CONFIG).is_file())
        {
            if !info.venv || dir.canonicalize().ok() != info.prefix.canonicalize().ok() {
                return Err(tr("py.invalidVenv").into());
            }
        }
        let mut roots = vec![info
            .stdlib
            .canonicalize()
            .map_err(|_| tr("py.probeFailed"))?];
        let mut modules = BTreeSet::new();
        for site in info.sites {
            let Ok(site) = site.canonicalize() else {
                continue;
            };
            if site.parent().is_none() || roots.contains(&site) {
                continue;
            }
            for (name, _) in entries(&site) {
                let stem = name.split('.').next().unwrap_or_default();
                if stem.chars().all(|c| c.is_alphanumeric() || c == '_') {
                    modules.insert(stem.to_owned());
                }
            }
            roots.push(site);
        }
        let editable: BTreeMap<_, _> = info
            .editable
            .into_iter()
            .filter_map(|(name, p)| {
                let p = p.canonicalize().ok()?;
                p.parent()?;
                modules.insert(name.clone());
                Some((name, p))
            })
            .collect();
        let data = json!({
            "interpreter":exe, "version":info.version, "prefix":info.prefix, "venv":info.venv,
            "roots":roots,"modules":modules,"packages":info.packages
        });
        let venv = info.venv.then_some(info.prefix);
        Ok((
            Self {
                exe,
                roots,
                editable,
                identity,
                venv,
            },
            data,
        ))
    }

    // The frontend can only address Python files under roots reported by the
    // approved interpreter. Reuse project path and symlink checks for each root.
    fn library(dir: &Path) -> Result<Root, String> {
        let root = Root::new(dir.to_path_buf(), false)?;
        if root.directory()? != dir {
            return Err(tr("file.invalidPath").into());
        }
        Ok(root)
    }
    fn path(&self, path: &str) -> Result<PathBuf, String> {
        let mut parts = path.splitn(2, '/');
        let dir = parts
            .next()
            .and_then(|p| p.parse::<usize>().ok())
            .and_then(|i| self.roots.get(i))
            .ok_or(tr("file.invalidPath"))?;
        let root = Self::library(dir)?;
        match parts.next() {
            None => Ok(dir.clone()),
            Some(p) => root.resolve(p),
        }
    }
    fn sources(&self, modules: Vec<String>) -> Result<Value, String> {
        let mut files = BTreeMap::new();
        let mut bytes = 0;
        let mut partial = false;
        // Bound both file count and total transfer. Only load requested top-level
        // packages and their submodules, not an entire scientific installation.
        let mut visited = 0;
        // All explicitly requested entry points precede transitive imports.
        // Never import user packages in the probe or evaluate Python text.
        static IMPORT: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            regex::Regex::new(r"(?m)(?:^|;)[ \t]*(?:from[ \t]+(\w+)|import[ \t]+([^;#\n]+))")
                .unwrap()
        });
        let mut queue = std::collections::VecDeque::from(modules);
        let mut seen = BTreeSet::new();
        'outer: while let Some(name) = queue.pop_front() {
            if !seen.insert(name.clone()) {
                continue;
            }
            if seen.len() > 512 {
                partial = true;
                break;
            }
            if name.is_empty() || !name.chars().all(|c| c.is_alphanumeric() || c == '_') {
                continue;
            }
            for (dir, editable) in self
                .roots
                .iter()
                .skip(1)
                .map(|p| (p, false))
                .chain(self.editable.get(&name).map(|p| (p, true)))
            {
                let root = Self::library(dir)?;
                let mut pending = vec![name.clone(), format!("{name}.py"), format!("{name}.pyi")];
                if editable {
                    pending = entries(dir)
                        .into_iter()
                        .map(|(entry, _)| format!("{name}/{entry}"))
                        .collect();
                }
                let regular = editable
                    || [".py", ".pyi", "/__init__.py", "/__init__.pyi"]
                        .iter()
                        .any(|s| {
                            root.resolve(&format!("{name}{s}"))
                                .is_ok_and(|p| p.is_file())
                        });
                while let Some(rel) = pending.pop() {
                    visited += 1;
                    if visited > 7500 || files.len() >= 2500 || bytes >= 12_000_000 {
                        partial = true;
                        break 'outer;
                    }
                    let Ok(path) = root.resolve(if editable {
                        &rel[name.len() + 1..]
                    } else {
                        &rel
                    }) else {
                        continue;
                    };
                    if path.is_dir() {
                        for (entry, _) in entries(&path).into_iter().rev() {
                            if !matches!(entry.as_str(), "test" | "tests" | "__tests__") {
                                pending.push(format!("{rel}/{entry}"))
                            }
                        }
                    } else if path.is_file() {
                        match read(&path) {
                            Ok(text) => {
                                if files.contains_key(&rel) {
                                    continue;
                                }
                                if bytes + text.len() > 12_000_000 {
                                    partial = true;
                                    continue;
                                }
                                bytes += text.len();
                                for caps in IMPORT.captures_iter(&text) {
                                    if queue.len() >= 4096 {
                                        partial = true;
                                        break;
                                    }
                                    for item in caps
                                        .get(1)
                                        .or_else(|| caps.get(2))
                                        .unwrap()
                                        .as_str()
                                        .split(',')
                                    {
                                        if let Some(key) = item
                                            .trim()
                                            .split(['.', ' ', '\t'])
                                            .next()
                                            .filter(|s| !s.is_empty() && !seen.contains(*s))
                                        {
                                            queue.push_back(key.to_string())
                                        }
                                    }
                                }
                                files.insert(rel, text);
                            }
                            Err(_) => partial = true,
                        }
                    }
                }
                if regular {
                    break;
                }
            }
        }
        Ok(json!({"files":files,"partial":partial}))
    }
    fn command(
        &self,
        root: &Root,
        action: &str,
        path: &str,
        args: &str,
        vars: &str,
        cwd: &str,
    ) -> Result<(Command, Redactor), String> {
        let dir = if cwd.is_empty() || cwd == "." {
            root.directory()?.to_owned()
        } else {
            root.resolve(cwd)?
        };
        if !dir.is_dir() {
            return Err(tr("file.invalidPath").into());
        }
        let mut cmd = environment::command(&self.exe, self.venv.as_deref())?;
        cmd.current_dir(dir).args(["-B", "-u"]);
        match action {
            "file" if path.ends_with(".py") || path.ends_with(".pyw") => {
                cmd.arg(root.resolve(path)?);
            }
            "pytest" => {
                cmd.args(["-m", "pytest"]);
            }
            "unittest" => {
                cmd.args(["-m", "unittest", "discover"]);
            }
            _ => return Err(tr("file.invalidPath").into()),
        }
        cmd.args(shlex::split(args).ok_or(tr("py.argumentsInvalid"))?);
        let mut filter = Redactor::default();
        for pair in vars.lines().filter(|s| !s.trim().is_empty()) {
            let (key, value) = pair.split_once('=').ok_or(tr("py.argumentsInvalid"))?;
            if key.trim().is_empty() {
                return Err(tr("py.argumentsInvalid").into());
            }
            cmd.env(key.trim(), value);
            if key.to_lowercase().contains("key")
                || key.to_lowercase().contains("token")
                || key.to_lowercase().contains("pass")
                || key.to_lowercase().contains("secret")
            {
                filter.add(value)
            }
        }
        Ok((cmd, filter))
    }
}

impl Service {
    pub fn reset(&self, id: u64) {
        let mut state = self.0.lock().unwrap();
        if let Some(job) = state.job.take() {
            job.stop()
        }
        for child in state.scopes.values() {
            child.reset(0)
        }
        *state = State {
            id,
            ..State::default()
        };
    }
    pub fn action(
        &self,
        root: &Root,
        request: Request,
        confirm: impl FnOnce(&Path) -> bool,
    ) -> Result<Value, String> {
        root.directory()?;
        let mut state = self.0.lock().unwrap();
        if state.id != root.id {
            return Err(tr("project.changed").into());
        }
        if let Request::Scope { module, request } = request {
            if matches!(*request, Request::Scope { .. })
                || (!state.scopes.contains_key(&module) && state.scopes.len() >= 64)
            {
                return Err(tr("file.invalidPath").into());
            }
            let path = root.resolve(&module)?;
            if !path.is_dir() {
                return Err(tr("file.invalidPath").into());
            }
            let mut child = Root::new(path, false)?;
            if !child.directory()?.starts_with(root.directory()?) {
                return Err(tr("file.invalidPath").into());
            }
            child.id = root.id;
            let session = state
                .scopes
                .entry(module)
                .or_insert_with(|| {
                    let session = Arc::new(Self::default());
                    session.reset(root.id);
                    session
                })
                .clone();
            drop(state);
            return session.action(&child, *request, confirm);
        }
        match request {
            Request::Logs => {
                return Ok(json!(state
                    .job
                    .as_ref()
                    .map(|j| j.drain())
                    .unwrap_or_default()))
            }
            Request::Close | Request::Stop => {
                if let Some(job) = &state.job {
                    job.stop()
                }
                if matches!(request, Request::Close) {
                    state.runtime = None
                }
                return Ok(Value::Null);
            }
            _ => (),
        }
        let stale = state
            .runtime
            .as_ref()
            .is_some_and(|r| environment::Identity::read(&r.exe).as_ref() != Some(&r.identity));
        if stale {
            state.runtime = None;
        }
        if let Request::Probe { folders, preferred } = request {
            let active = state.runtime.as_ref().map(|r| r.exe.clone());
            drop(state);
            let mut result = environment::discover(root, folders, preferred)?;
            result["active"] = json!(active);
            return Ok(result);
        }
        let runtime = state.runtime.clone();
        if stale && !matches!(request, Request::Activate { .. } | Request::Create { .. }) {
            return Err(tr("py.stale").into());
        }
        let target = match &request {
            Request::Activate { interpreter } | Request::Create { interpreter } => {
                if matches!(request, Request::Create { .. })
                    && root.directory()?.join(".venv").symlink_metadata().is_ok()
                {
                    return Err(tr("py.venvExists").into());
                }
                Some(environment::interpreter(interpreter.into())?)
            }
            Request::Refresh | Request::Install | Request::BootstrapPip => {
                Some(runtime.as_ref().ok_or(tr("py.untrusted"))?.exe.clone())
            }
            _ => None,
        };
        if let Some(exe) = target {
            if state.job.is_some() {
                return Err(tr("py.busy").into());
            }
            let job = Arc::new(Job::default());
            state.job = Some(job.clone());
            drop(state);
            let result = (|| {
                let mut identity = environment::Identity::read(&exe).ok_or(tr("py.stale"))?;
                let mut exe = exe;
                let previous = runtime.as_deref();
                if matches!(
                    request,
                    Request::Refresh | Request::Install | Request::BootstrapPip
                ) && previous.map(|r| &r.identity) != Some(&identity)
                {
                    return Err(tr("py.stale").into());
                }
                if !matches!(request, Request::Refresh) && !confirm(&exe) {
                    return Err(tr("py.untrusted").into());
                }
                if job.stopped() {
                    return Err(tr("maven.cancelled").into());
                }
                if environment::Identity::read(&exe).as_ref() != Some(&identity) {
                    return Err(tr("py.stale").into());
                }
                match request {
                    Request::Create { .. } => {
                        exe = environment::create(root, &exe, &job)?;
                        identity = environment::Identity::read(&exe).ok_or(tr("py.stale"))?;
                    }
                    Request::Install | Request::BootstrapPip => {
                        let venv =
                            environment::project_venv(root, previous.ok_or(tr("py.untrusted"))?)?;
                        if matches!(request, Request::Install) {
                            environment::install(root, &exe, &venv, &job)?;
                        } else if !environment::ensure_pip(&exe, &venv, &job)? {
                            return Err(tr("py.pipFailed").into());
                        }
                    }
                    _ => (),
                }
                Runtime::start(exe, identity, &job)
            })();
            let mut state = self.0.lock().unwrap();
            if state.id != root.id {
                return Err(tr("project.changed").into());
            }
            state.job = None;
            if job.stopped() {
                return Err(tr("maven.cancelled").into());
            }
            let (runtime, data) = result?;
            state.runtime = Some(Arc::new(runtime));
            return Ok(data);
        }
        let runtime = runtime.ok_or(tr("py.untrusted"))?;
        match request {
            Request::Read { path } => {
                drop(state);
                Ok(json!(read(&runtime.path(&path)?)?))
            }
            Request::Children { path } => {
                drop(state);
                Ok(json!(entries(&runtime.path(&path)?).into_iter().map(|(name,folder)|json!({"path":format!("{path}/{name}"),"name":name,"folder":folder})).collect::<Vec<_>>()))
            }
            Request::Sources { modules } => {
                drop(state);
                runtime.sources(modules)
            }
            Request::Run {
                action,
                path,
                args,
                env,
                cwd,
            } => {
                if state.job.is_some() {
                    return Err(tr("py.busy").into());
                }
                let (mut cmd, filter) = runtime.command(root, &action, &path, &args, &env, &cwd)?;
                let job = Arc::new(Job::default());
                state.job = Some(job.clone());
                drop(state);
                let result = job.stream(&mut cmd, Some(&filter), "py.start");
                let mut state = self.0.lock().unwrap();
                if state.id != root.id {
                    return Err(tr("project.changed").into());
                }
                state.job = None;
                if job.stopped() {
                    return Ok(json!({"status":"cancelled","log":job.drain()}));
                }
                let (status, _) = result?;
                Ok(
                    json!({"status":if status.success(){"success"}else{"failed"},"code":status.code(),"log":job.drain()}),
                )
            }
            _ => Err(tr("file.invalidPath").into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_never_runs_code_and_rejects_cancelled_or_stale_activation() {
        let folder = tempfile::tempdir().unwrap();
        let root = Root::new(folder.path().into(), false).unwrap();
        let base = root.directory().unwrap();
        for name in [".venv", "venv", ".conda"] {
            let bin = base
                .join(name)
                .join(if cfg!(windows) { "Scripts" } else { "bin" });
            fs::create_dir_all(&bin).unwrap();
            fs::write(
                bin.join(if cfg!(windows) {
                    "python.exe"
                } else {
                    "python"
                }),
                "not executable",
            )
            .unwrap();
            fs::write(bin.join("python3"), "not executable").unwrap();
            if name != ".conda" {
                fs::write(
                    base.join(name).join("pyvenv.cfg"),
                    "home = /usr/bin\ninclude-system-site-packages = false\nversion = 3.12.1",
                )
                .unwrap();
            }
        }
        let service = Service::default();
        service.reset(root.id);
        let probe = || Request::Probe {
            folders: vec![],
            preferred: None,
        };
        let data = service.action(&root, probe(), |_| panic!()).unwrap();
        let paths = &data["candidates"];
        let bin = if cfg!(windows) {
            "Scripts/python.exe"
        } else {
            "bin/python"
        };
        assert_eq!(paths[0]["path"], json!(base.join(".venv").join(bin)));
        assert_eq!(paths[0]["version"], "3.12.1");
        assert_eq!(paths[1]["path"], json!(base.join("venv").join(bin)));
        assert_eq!(paths[2]["kind"], "conda");
        let activate = || Request::Activate {
            interpreter: paths[0]["path"].as_str().unwrap().to_owned(),
        };
        assert_eq!(
            service.action(&root, activate(), |_| false).unwrap_err(),
            tr("py.untrusted")
        );
        assert!(service
            .action(&root, Request::Children { path: "0".into() }, |_| panic!())
            .is_err());
        assert!(service
            .action(&root, activate(), |_| {
                service.reset(0);
                true
            })
            .is_err());
        assert!(service.action(&root, probe(), |_| panic!()).is_err());
    }

    #[test]
    fn library_paths_stay_read_only_and_bounded_to_interpreter_roots() {
        let folder = tempfile::tempdir().unwrap();
        let base = folder.path().canonicalize().unwrap();
        let site = base.join("site-packages");
        let package = site.join("station");
        fs::create_dir_all(&package).unwrap();
        fs::write(package.join("data.py"), "x=1\r\n").unwrap();
        fs::write(package.join("data.pyi"), "x:int").unwrap();
        fs::write(package.join("secret.txt"), "credential").unwrap();
        fs::write(base.join("other.py"), "different root").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(base.join("other.py"), package.join("linked.py")).unwrap();
        let runtime = Runtime {
            exe: env::current_exe().unwrap(),
            identity: environment::Identity::read(&env::current_exe().unwrap()).unwrap(),
            venv: None,
            roots: vec![base, site],
            editable: BTreeMap::new(),
        };
        for bad in [
            "2/a.py",
            "1/../other.py",
            "1/.git/test.py",
            "1//a.py",
            "1/./a.py",
        ] {
            assert!(runtime.path(bad).is_err());
        }
        assert!(read(&runtime.path("1/station/secret.txt").unwrap()).is_err());
        let data = runtime
            .sources(vec!["station".into(), "../other".into()])
            .unwrap();
        assert_eq!(
            data["files"],
            json!({"station/data.py":"x=1\n","station/data.pyi":"x:int"})
        );
    }

    #[test]
    fn run_arguments_are_literal_and_working_directory_is_project_relative() {
        let folder = tempfile::tempdir().unwrap();
        let root = Root::new(folder.path().into(), false).unwrap();
        root.mkdir("sub").unwrap();
        root.save("main.py", None, "print('hello')").unwrap();
        let runtime = Runtime {
            exe: env::current_exe().unwrap(),
            identity: environment::Identity::read(&env::current_exe().unwrap()).unwrap(),
            venv: None,
            roots: vec![],
            editable: BTreeMap::new(),
        };
        let (cmd, filter) = runtime
            .command(
                &root,
                "file",
                "main.py",
                r#""two words" '$HOME'"#,
                "API_KEY=privatevalue",
                "sub",
            )
            .unwrap();
        assert_eq!(
            cmd.get_current_dir(),
            Some(root.resolve("sub").unwrap().as_path())
        );
        let args = cmd
            .get_args()
            .map(|s| s.to_string_lossy())
            .collect::<Vec<_>>();
        assert_eq!(&args[3..], ["two words", "$HOME"]);
        assert!(!filter.clean("privatevalue").contains("privatevalue"));
        for (file, cwd) in [("main.py", "../"), ("../outside.py", ""), ("main.txt", "")] {
            assert!(runtime.command(&root, "file", file, "", "", cwd).is_err());
        }
        assert!(runtime
            .command(&root, "other", "main.py", "", "", "")
            .is_err());
        assert!(runtime
            .command(&root, "pytest", "main.py", "'", "", "")
            .is_err());
    }
}
