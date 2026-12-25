//! Discovery must not start a project interpreter or source activation scripts.
use super::*;
use serde::Serialize;
use std::time::SystemTime;

pub(super) const CONFIG: &str = "pyvenv.cfg";

fn executable(dir: &Path) -> Option<PathBuf> {
    let paths = if cfg!(windows) {
        &["Scripts/python.exe", "python.exe"][..]
    } else {
        &["bin/python", "bin/python3"][..]
    };
    paths.iter().map(|p| dir.join(p)).find(|p| p.is_file())
}

pub(super) fn prefix(exe: &Path) -> Option<&Path> {
    let parent = exe.parent()?;
    if parent.ends_with("bin") || parent.ends_with("Scripts") {
        parent.parent()
    } else {
        Some(parent)
    }
}

pub(super) fn interpreter(path: PathBuf) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err(tr("py.probeFailed").into());
    }
    let exe = if path.is_dir() {
        executable(&path).ok_or(tr("py.probeFailed"))?
    } else {
        path
    };
    if prefix(&exe).is_some_and(|dir| config(dir).is_err()) {
        return Err(tr("py.invalidVenv").into());
    }
    if !exe.is_file() {
        return Err(tr("py.probeFailed").into());
    }
    Ok(exe)
}

// A missing marker can silently run the base Python through a venv symlink.
// A malformed one can expose global packages even when sys.prefix looks local.
// Keep ordinary installations and Conda prefixes named env or venv usable.
fn config(dir: &Path) -> Result<Option<String>, ()> {
    let path = dir.join(CONFIG);
    if !path.is_file() {
        let orphan = (dir.ends_with("venv") || dir.ends_with("env"))
            && !dir.join("conda-meta").is_dir()
            && (dir.join("bin/activate").is_file() || dir.join("Scripts/activate.bat").is_file());
        if dir.ends_with(".venv") || orphan || path.symlink_metadata().is_ok() {
            return Err(());
        }
        return Ok(None);
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|file| file.take(16384).read_to_end(&mut bytes))
        .map_err(|_| ())?;
    let text = String::from_utf8_lossy(&bytes);
    // CPython includes global packages if a truncated file contains just home.
    let mut home = false;
    let mut site_policy = false;
    for (key, value) in text.lines().filter_map(|line| line.split_once('=')) {
        if key.trim().eq_ignore_ascii_case("home") {
            home = !value.trim().is_empty();
        }
        if key
            .trim()
            .eq_ignore_ascii_case("include-system-site-packages")
        {
            site_policy = value.trim().eq_ignore_ascii_case("true")
                || value.trim().eq_ignore_ascii_case("false");
        }
    }
    if !home || !site_policy {
        return Err(());
    }
    Ok(Some(text.into_owned()))
}

fn version(config: &str) -> Option<String> {
    config.lines().find_map(|line| {
        let (key, value) = line.split_once('=')?;
        let value = value.trim();
        (matches!(key.trim(), "version" | "version_info") && !value.is_empty() && value.len() <= 32)
            .then(|| value.to_owned())
    })
}

#[derive(Serialize)]
struct Candidate {
    path: PathBuf,
    kind: &'static str,
    version: Option<String>,
}

pub(super) fn discover(
    root: &Root,
    folders: Vec<String>,
    preferred: Option<String>,
) -> Result<Value, String> {
    let base = root.directory()?;
    let project = base.join(".venv");
    let exists = project.symlink_metadata().is_ok();
    let linked = project.is_symlink();
    let local = executable(&project).filter(|_| matches!(config(&project), Ok(Some(_))));
    let mut paths: Vec<Candidate> = Vec::new();
    let mut seen = BTreeSet::new();
    let mut add = |exe: PathBuf| {
        if !exe.is_absolute() || !exe.is_file() {
            return;
        }
        let Some(dir) = prefix(&exe) else { return };
        let Ok(marker) = config(dir) else { return };
        let venv = marker.is_some();
        let conda = dir.join("conda-meta").is_dir() || dir.ends_with(".conda");
        // Deduplicate bin/python, bin/python3 and versioned aliases within
        // one environment. Different venvs often share a single binary.
        let key = if venv || conda { dir } else { &exe };
        if !seen.insert(key.canonicalize().unwrap_or_else(|_| key.to_owned())) {
            return;
        }
        paths.push(Candidate {
            kind: if venv {
                "venv"
            } else if conda {
                "conda"
            } else {
                "python"
            },
            version: marker.as_deref().and_then(version),
            path: exe,
        })
    };
    for name in [".venv", "venv", ".conda", "env"] {
        if let Some(exe) = executable(&base.join(name)) {
            add(exe)
        }
    }
    for folder in folders.into_iter().take(128) {
        if let Ok(dir) = root.resolve(&folder) {
            if let Some(exe) = executable(&dir.join(".venv")) {
                add(exe)
            }
        }
    }
    for dir in ["VIRTUAL_ENV", "CONDA_PREFIX"]
        .into_iter()
        .filter_map(env::var_os)
        .map(PathBuf::from)
    {
        if let Some(exe) = executable(&dir) {
            add(exe)
        }
    }
    if let Some(home) = env::var_os("HOME").or_else(|| env::var_os("USERPROFILE")) {
        for name in ["miniconda3", "anaconda3", "miniforge3", ".conda"] {
            let dir = PathBuf::from(&home).join(name);
            if let Some(exe) = executable(&dir) {
                add(exe)
            }
            if let Ok(entries) = fs::read_dir(dir.join("envs")) {
                for entry in entries.flatten().take(128) {
                    if let Some(exe) = executable(&entry.path()) {
                        add(exe)
                    }
                }
            }
        }
    }
    let path = env::var_os("PATH").unwrap_or_default();
    for dir in env::split_paths(&path)
        .chain(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from))
    {
        for name in if cfg!(windows) {
            &["python.exe"][..]
        } else {
            &["python3", "python"][..]
        } {
            add(dir.join(name))
        }
    }
    let mut missing = false;
    if let Some(saved) = preferred.filter(|s| !s.is_empty()) {
        match interpreter(saved.into()) {
            Ok(exe) => add(exe),
            Err(_) => missing = true,
        }
    }
    Ok(json!({
        "candidates":paths,
        "project":{"path":project,"exists":exists,"linked":linked,"interpreter":local},
        "missing":missing
    }))
}

#[derive(PartialEq)]
struct Stamp {
    file: PathBuf,
    modified: SystemTime,
    size: u64,
    #[cfg(unix)]
    inode: u64,
}
impl Stamp {
    fn read(path: &Path) -> Option<Self> {
        let meta = fs::metadata(path).ok()?;
        if !meta.is_file() {
            return None;
        }
        Some(Self {
            file: path.canonicalize().ok()?,
            modified: meta.modified().ok()?,
            size: meta.len(),
            #[cfg(unix)]
            inode: std::os::unix::fs::MetadataExt::ino(&meta),
        })
    }
}

// Recheck both the symlink target and the venv marker before reusing a
// session. A newly created .venv at the same path must be trusted again.
#[derive(PartialEq)]
pub(super) struct Identity {
    exe: Stamp,
    config: Option<Stamp>,
}
impl Identity {
    pub(super) fn read(exe: &Path) -> Option<Self> {
        let dir = prefix(exe)?;
        let config = match config(dir).ok()? {
            Some(_) => Some(Stamp::read(&dir.join(CONFIG))?),
            None => None,
        };
        Some(Self {
            exe: Stamp::read(exe)?,
            config,
        })
    }
}

// The script and any children it starts should use the same Python, even
// when Feather was itself launched from a different active environment.
pub(super) fn command(exe: &Path, venv: Option<&Path>) -> Result<Command, String> {
    let mut cmd = Command::new(exe);
    for key in [
        "PYTHONHOME",
        "PYTHONPATH",
        "__PYVENV_LAUNCHER__",
        "VIRTUAL_ENV",
        "VIRTUAL_ENV_PROMPT",
        "CONDA_PREFIX",
        "CONDA_DEFAULT_ENV",
    ] {
        cmd.env_remove(key);
    }
    let mut paths = vec![exe.parent().ok_or(tr("py.probeFailed"))?.to_owned()];
    if let Some(dir) = venv {
        cmd.env("VIRTUAL_ENV", dir);
    } else if let Some(conda) = prefix(exe).filter(|p| p.join("conda-meta").is_dir()) {
        cmd.env("CONDA_PREFIX", conda);
        if cfg!(windows) {
            paths.extend([conda.join("Scripts"), conda.join("Library/bin")]);
        }
    }
    let parent_envs: Vec<PathBuf> = ["VIRTUAL_ENV", "CONDA_PREFIX"]
        .iter()
        .filter_map(env::var_os)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .collect();
    for p in env::split_paths(&env::var_os("PATH").unwrap_or_default()) {
        if !p.as_os_str().is_empty()
            && p != paths[0]
            && !parent_envs.iter().any(|env| p.starts_with(env))
        {
            paths.push(p)
        }
    }
    cmd.env(
        "PATH",
        env::join_paths(paths).map_err(|_| tr("py.probeFailed"))?,
    );
    Ok(cmd)
}

pub(super) fn create(root: &Root, base: &Path, job: &Job) -> Result<PathBuf, String> {
    let dest = root.resolve(".venv")?;
    // Validate the base before reserving a path. A missing venv module must
    // not leave an empty .venv that prevents the user trying another Python.
    let mut builder = command(base, None)?;
    let check = job
        .output(
            builder.current_dir(env::temp_dir()).args([
                "-I",
                "-B",
                "-c",
                "import venv, importlib.metadata",
            ]),
            Some(&[]),
        )
        .map_err(|_| tr("py.createFailed"))?;
    if !check.status.success() {
        return Err(tr("py.createFailed").into());
    }
    // Reserve the final path exclusively. Moving a completed venv from a
    // staging folder breaks the absolute paths in pip and console scripts.
    fs::create_dir(&dest).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            tr("py.venvExists").to_owned()
        } else {
            e.to_string()
        }
    })?;
    // Older versions of Python do not create a .gitignore in the venv.
    if let Ok(mut ignore) = fs::File::create_new(dest.join(".gitignore")) {
        use std::io::Write;
        let _ = ignore.write_all(b"*\n");
    }
    let mut builder = command(base, None)?;
    builder
        .current_dir(env::temp_dir())
        .args(["-I", "-B", "-m", "venv", "--without-pip"])
        .arg(&dest);
    let (status, output) = job.stream(&mut builder, None, "py.createFailed")?;
    if !status.success() || !dest.join(CONFIG).is_file() {
        return Err(format!(
            "{} {}",
            tr("py.createFailed"),
            output.trim().chars().take(500).collect::<String>()
        ));
    }
    let exe = executable(&dest).ok_or(tr("py.createFailed"))?;
    // ensurepip uses Python's bundled wheels offline. Some distributions
    // omit it, in which case the environment is still usable without pip.
    ensure_pip(&exe, &dest, job)?;
    Ok(exe)
}

pub(super) fn ensure_pip(exe: &Path, venv: &Path, job: &Job) -> Result<bool, String> {
    // Even if the venv marker changes between discovery and this process,
    // never bootstrap pip into the base installation.
    let mut pip = command(exe, Some(venv))?;
    pip.current_dir(env::temp_dir())
        .args([
            "-I",
            "-B",
            "-c",
            r#"
import os, sys
if sys.prefix == sys.base_prefix or not os.path.samefile(sys.prefix, sys.argv[1]):
    sys.exit(1)
import ensurepip
ensurepip.bootstrap(default_pip=True)
"#,
        ])
        .arg(venv);
    let (status, _) = job.stream(&mut pip, None, "py.pipFailed")?;
    Ok(status.success())
}

pub(super) fn project_venv(root: &Root, runtime: &Runtime) -> Result<PathBuf, String> {
    let venv = root.resolve(".venv")?;
    if runtime.venv.as_deref() != Some(&venv)
        || prefix(&runtime.exe) != Some(&venv)
        || !venv.join(CONFIG).is_file()
    {
        return Err(tr("py.installUnavailable").into());
    }
    Ok(venv)
}

pub(super) fn install(root: &Root, exe: &Path, venv: &Path, job: &Job) -> Result<(), String> {
    let requirements = root.resolve("requirements.txt")?;
    if !requirements.is_file() {
        return Err(tr("py.installUnavailable").into());
    }
    let mut pip = command(exe, Some(venv))?;
    pip.current_dir(root.directory()?)
        .env(
            "PIP_CONFIG_FILE",
            if cfg!(windows) { "nul" } else { "/dev/null" },
        )
        .args([
            "-I",
            "-B",
            "-m",
            "pip",
            "--isolated",
            "--require-virtualenv",
            "--disable-pip-version-check",
            "install",
            "--no-input",
            "-r",
        ])
        .arg(requirements);
    let (status, output) = job.stream(&mut pip, Some(&Redactor::default()), "py.installFailed")?;
    if !status.success() {
        let reason = output
            .lines()
            .rev()
            .find(|s| !s.trim().is_empty())
            .unwrap_or("");
        return Err(format!("{} {}", tr("py.installFailed"), reason));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(dir: &Path) -> PathBuf {
        let exe = dir.join(if cfg!(windows) {
            "Scripts/python.exe"
        } else {
            "bin/python"
        });
        fs::create_dir_all(exe.parent().unwrap()).unwrap();
        fs::write(&exe, b"test interpreter").unwrap();
        fs::write(
            dir.join(CONFIG),
            "home = /usr/bin\ninclude-system-site-packages = false\nversion = 3.12.1",
        )
        .unwrap();
        exe
    }

    #[test]
    fn root_environment_has_priority_and_subprojects_keep_distinct_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let root = Root::new(tmp.path().into(), false).unwrap();
        let base = root.directory().unwrap();
        let project = base.join(".venv");
        let exe = fixture(&project);
        let nested = fixture(&base.join("backend/.venv"));
        #[cfg(unix)]
        {
            fs::remove_file(&nested).unwrap();
            std::os::unix::fs::symlink(&exe, &nested).unwrap();
            std::os::unix::fs::symlink(&exe, project.join("bin/python3")).unwrap();
        }
        let data = discover(
            &root,
            vec!["backend".into(), "../".into()],
            Some(nested.to_string_lossy().into()),
        )
        .unwrap();
        assert_eq!(data["project"]["interpreter"], json!(exe));
        assert_eq!(data["candidates"][0]["path"], json!(exe));
        assert_eq!(data["candidates"][1]["path"], json!(nested));
        assert_eq!(data["missing"], false);
        assert_eq!(interpreter(project).unwrap(), exe);
        assert!(interpreter(".venv".into()).is_err());
        let listing = json!(root.list().unwrap());
        assert_eq!(listing["entries"].as_array().unwrap().len(), 1);
        assert_eq!(listing["entries"][0]["path"], "backend");
    }

    #[test]
    fn broken_dot_venv_cannot_fall_back_to_global_python_or_be_overwritten() {
        let tmp = tempfile::tempdir().unwrap();
        let root = Root::new(tmp.path().into(), false).unwrap();
        let dir = root.directory().unwrap().join(".venv");
        let exe = fixture(&dir);
        fs::remove_file(dir.join(CONFIG)).unwrap();
        assert!(interpreter(exe.clone()).is_err());
        assert!(Identity::read(&exe).is_none());
        let data = discover(&root, vec![], Some(exe.to_string_lossy().into())).unwrap();
        assert_eq!(data["missing"], true);
        assert_eq!(data["project"]["exists"], true);
        assert!(data["project"]["interpreter"].is_null());
        let service = Service::default();
        service.reset(root.id);
        let create = Request::Create {
            interpreter: env::current_exe().unwrap().to_string_lossy().into(),
        };
        assert!(service.action(&root, create, |_| panic!()).is_err());
        assert_eq!(fs::read_to_string(exe).unwrap(), "test interpreter");
    }

    #[test]
    fn invalid_marker_and_orphaned_virtual_environments_are_never_system_candidates() {
        let temp = tempfile::tempdir().unwrap();
        let root = Root::new(temp.path().into(), false).unwrap();
        let base = root.directory().unwrap();
        let activation = if cfg!(windows) {
            "Scripts/activate.bat"
        } else {
            "bin/activate"
        };
        for name in [".venv", "venv", "env"] {
            let dir = base.join(name);
            let exe = fixture(&dir);
            let cfg = dir.join(CONFIG);
            fs::write(dir.join(activation), "fixture").unwrap();
            for contents in [
                "",
                "malformed\n",
                "home = \ninclude-system-site-packages = true",
                "home = /tmp",
                "home = /tmp\ninclude-system-site-packages = invalid",
            ] {
                fs::write(&cfg, contents).unwrap();
                assert!(interpreter(dir.clone()).is_err());
                assert!(Identity::read(&exe).is_none());
            }
            fs::write(&cfg, "home = /usr/bin\ninclude-system-site-packages = true").unwrap();
            assert_eq!(interpreter(dir.clone()).unwrap(), exe);
            fs::remove_file(&cfg).unwrap();
            let data = discover(&root, vec![], Some(exe.to_string_lossy().into())).unwrap();
            assert_eq!(data["missing"], true);
            assert!(data["project"]["interpreter"].is_null());
            assert!(data["candidates"]
                .as_array()
                .unwrap()
                .iter()
                .all(|c| c["path"] != json!(exe)));
            assert!(interpreter(exe.clone()).is_err());
            assert!(Identity::read(&exe).is_none());
        }
        // A standalone installation or a genuine Conda prefix may also be named env.
        let dir = base.join("env");
        let exe = executable(&dir).unwrap();
        fs::create_dir(dir.join("conda-meta")).unwrap();
        assert_eq!(interpreter(dir.clone()).unwrap(), exe);
        fs::remove_dir(dir.join("conda-meta")).unwrap();
        fs::remove_file(dir.join(activation)).unwrap();
        assert_eq!(interpreter(dir).unwrap(), exe);
    }

    #[test]
    fn changing_the_config_during_confirmation_cancels_activation() {
        let tmp = tempfile::tempdir().unwrap();
        let root = Root::new(tmp.path().into(), false).unwrap();
        let dir = root.directory().unwrap().join(".venv");
        let exe = fixture(&dir);
        let service = Service::default();
        service.reset(root.id);
        let activate = Request::Activate {
            interpreter: dir.to_string_lossy().into(),
        };
        let error = service
            .action(&root, activate, |selected| {
                assert_eq!(selected, exe);
                fs::write(
                    dir.join(CONFIG),
                    "home = /usr/bin\ninclude-system-site-packages = false\nversion = 3.13",
                )
                .unwrap();
                true
            })
            .unwrap_err();
        assert_eq!(error, tr("py.stale"));
        assert!(service
            .action(&root, Request::Refresh, |_| panic!())
            .is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_environment_cannot_be_a_package_install_target() {
        let tmp = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = Root::new(tmp.path().into(), false).unwrap();
        let dir = root.directory().unwrap().join(".venv");
        fixture(outside.path());
        std::os::unix::fs::symlink(outside.path(), &dir).unwrap();
        let exe = interpreter(dir.clone()).unwrap();
        let runtime = Runtime {
            identity: Identity::read(&exe).unwrap(),
            exe,
            venv: Some(dir),
            roots: vec![],
            editable: BTreeMap::new(),
        };
        assert!(project_venv(&root, &runtime).is_err());
    }
}
