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

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Request {
    Probe,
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
    job: Option<Arc<Job>>,
}
#[derive(Default)]
pub struct Service(Mutex<State>);

fn discover(base: &Path) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    let mut add = |path: PathBuf| {
        // Keep the original venv symlink. Canonicalizing it loses pyvenv.cfg.
        if path.is_absolute() && path.is_file() && !paths.contains(&path) {
            paths.push(path)
        }
    };
    for name in [".venv", "venv", ".conda", "env"] {
        let dir = base.join(name);
        for suffix in [
            "bin/python",
            "bin/python3",
            "Scripts/python.exe",
            "python.exe",
        ] {
            add(dir.join(suffix))
        }
    }
    for dir in ["VIRTUAL_ENV", "CONDA_PREFIX"]
        .into_iter()
        .filter_map(env::var_os)
        .map(PathBuf::from)
    {
        for suffix in ["bin/python", "Scripts/python.exe", "python.exe"] {
            add(dir.join(suffix))
        }
    }
    if let Some(home) = env::var_os("HOME").or_else(|| env::var_os("USERPROFILE")) {
        for name in ["miniconda3", "anaconda3", "miniforge3", ".conda"] {
            let dir = PathBuf::from(&home).join(name);
            let exe = if cfg!(windows) {
                "python.exe"
            } else {
                "bin/python"
            };
            add(dir.join(exe));
            if let Ok(entries) = fs::read_dir(dir.join("envs")) {
                for entry in entries.flatten().take(128) {
                    add(entry.path().join(exe))
                }
            }
        }
    }
    let path = env::var_os("PATH").unwrap_or_default();
    for dir in env::split_paths(&path)
        .chain(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from))
    {
        for exe in ["python3", "python", "python.exe"] {
            add(dir.join(exe))
        }
    }
    paths
}

const PROBE: &str = r#"
import json, sys, sysconfig, os
from importlib import metadata
stdlib = sysconfig.get_path("stdlib")
sites = [p for p in sys.path if p and os.path.isdir(p) and p.endswith(("site-packages","dist-packages"))]
packages = sorted({(d.metadata.get("Name") or "?", d.version or "?") for d in metadata.distributions()})
print(json.dumps({"version":"%d.%d" % sys.version_info[:2],"stdlib":stdlib,"sites":sites,"packages":packages}))
"#;
#[derive(Deserialize)]
struct Info {
    version: String,
    stdlib: PathBuf,
    sites: Vec<PathBuf>,
    packages: Vec<(String, String)>,
}
struct Runtime {
    exe: PathBuf,
    roots: Vec<PathBuf>,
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
    fn start(exe: PathBuf, job: &Job) -> Result<(Self, Value), String> {
        let result = job
            .output(
                Command::new(&exe)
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
        let mut roots = vec![info
            .stdlib
            .canonicalize()
            .map_err(|_| tr("py.probeFailed"))?];
        let mut modules = BTreeSet::new();
        for site in info.sites {
            let Ok(site) = site.canonicalize() else {
                continue;
            };
            if roots.contains(&site) {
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
        let data = json!({"interpreter":exe,"version":info.version,"roots":roots,"modules":modules,"packages":info.packages});
        Ok((Self { exe, roots }, data))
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
        'outer: for name in modules {
            if name.is_empty() || !name.chars().all(|c| c.is_alphanumeric() || c == '_') {
                continue;
            }
            for dir in self.roots.iter().skip(1) {
                let root = Self::library(dir)?;
                let mut pending = vec![name.clone(), format!("{name}.py"), format!("{name}.pyi")];
                let before = files.len();
                while let Some(rel) = pending.pop() {
                    visited += 1;
                    if visited > 7500 || files.len() >= 2500 || bytes >= 12_000_000 {
                        partial = true;
                        break 'outer;
                    }
                    let Ok(path) = root.resolve(&rel) else {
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
                                bytes += text.len();
                                files.insert(rel, text);
                            }
                            Err(_) => partial = true,
                        }
                    }
                }
                if files.len() != before {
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
        let mut cmd = Command::new(&self.exe);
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
        let base = root.directory()?;
        let mut state = self.0.lock().unwrap();
        if state.id != root.id {
            return Err(tr("project.changed").into());
        }
        match request {
            Request::Probe => return Ok(json!(discover(base))),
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
        let runtime = state.runtime.clone();
        if let Request::Activate { interpreter } = request {
            let exe = PathBuf::from(interpreter);
            if !exe.is_absolute() || !exe.is_file() {
                return Err(tr("py.probeFailed").into());
            }
            if state.job.is_some() {
                return Err(tr("py.busy").into());
            }
            let job = Arc::new(Job::default());
            state.job = Some(job.clone());
            drop(state);
            let result = if confirm(&exe) && !job.stopped() {
                Runtime::start(exe, &job)
            } else {
                Err(tr("py.untrusted").into())
            };
            let mut state = self.0.lock().unwrap();
            if state.id != root.id {
                return Err(tr("project.changed").into());
            }
            state.job = None;
            if job.stopped() {
                return Err(tr("py.untrusted").into());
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
            let bin = base.join(name).join("bin");
            fs::create_dir_all(&bin).unwrap();
            fs::write(bin.join("python"), "not executable").unwrap();
        }
        let service = Service::default();
        service.reset(root.id);
        let paths = service.action(&root, Request::Probe, |_| panic!()).unwrap();
        assert_eq!(paths[0], json!(base.join(".venv/bin/python")));
        assert_eq!(paths[1], json!(base.join("venv/bin/python")));
        assert_eq!(paths[2], json!(base.join(".conda/bin/python")));
        let activate = || Request::Activate {
            interpreter: paths[0].as_str().unwrap().to_owned(),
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
        assert!(service.action(&root, Request::Probe, |_| panic!()).is_err());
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
            exe: PathBuf::from("python"),
            roots: vec![base, site],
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
            exe: "python".into(),
            roots: vec![],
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
