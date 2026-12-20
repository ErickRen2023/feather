//! Commands are constructed as argv. No shell, global go env writes or cwd changes.
use super::{
    model::{Model, Module},
    relative_dir, sdk, vendor, Config, Problem,
};
use crate::{
    i18n::tr,
    job::{Job, Redactor},
    project::Root,
};
use regex::Regex;
use serde_json::{json, Value};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
    sync::LazyLock,
};

fn directory(root: &Root, path: &str) -> Result<PathBuf, String> {
    if path.is_empty() {
        Ok(root.directory()?.to_path_buf())
    } else {
        root.resolve(path)
    }
}

fn writable(root: &Root, path: &str, rt: Option<&sdk::Runtime>) -> Result<PathBuf, String> {
    let file = root.resolve(path)?;
    if !path.ends_with(".go")
        || vendor(path)
        || !file
            .metadata()
            .is_ok_and(|m| m.is_file() && !m.permissions().readonly())
        || rt.is_some_and(|r| {
            ["GOROOT", "GOMODCACHE"]
                .iter()
                .filter_map(|k| r.effective.get(*k))
                .any(|d| !d.is_empty() && file.starts_with(d))
        })
    {
        return Err(tr("file.denied").into());
    }
    Ok(file)
}

pub(super) fn format(
    root: &Root,
    dir: &Path,
    cfg: &Config,
    model: &Model,
    (path, text): (&str, &str),
    imports: bool,
    job: &Job,
) -> Result<Value, String> {
    let rt = model
        .owner(path)
        .map(|m| &m.runtime)
        .filter(|r| r.go.is_absolute());
    let file = writable(root, path, rt)?;
    let import_tool = if imports {
        rt.and_then(|runtime| runtime.tool(dir, "goimports"))
    } else {
        None
    };
    let (mut cmd, name) = if let (Some(tool), Some(rt)) = (import_tool, rt) {
        let mut cmd = Command::new(tool);
        cmd.current_dir(file.parent().unwrap())
            .envs(&rt.env)
            .arg("-srcdir")
            .arg(file);
        (cmd, "goimports")
    } else {
        let home = match rt {
            Some(rt) => rt.goroot.clone(),
            None => sdk::selected(dir, cfg)?.home,
        };
        let mut cmd = Command::new(
            home.join("bin")
                .join(format!("gofmt{}", env::consts::EXE_SUFFIX)),
        );
        cmd.current_dir(env::temp_dir());
        (cmd, "gofmt")
    };
    let result = job.output(&mut cmd, Some(text.as_bytes()))?;
    if !result.status.success() {
        return Err(sdk::clean(&String::from_utf8_lossy(&result.stderr))
            .trim()
            .to_owned());
    }
    let formatted = String::from_utf8(result.stdout).map_err(|_| tr("go.formatFailed"))?;
    Ok(json!({"formatted":formatted,"tool":name}))
}

// go fmt writes in place. Stage only the active files from go list so it cannot
// touch a separate module, follow a symlink or overwrite an editor's dirty tab.
// The workbench checks the originals again when applying the result.
fn format_scope(root: &Root, m: &Module, job: &Job, scope: Option<&str>) -> Result<Value, String> {
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mut files = Vec::new();
    for (index, pkg) in m.packages.iter().enumerate() {
        if scope.is_some_and(|p| p != pkg.dir) {
            continue;
        }
        let folder = temp.path().join(format!("pkg{index}"));
        fs::create_dir(&folder).map_err(|e| e.to_string())?;
        for path in &pkg.files {
            if job.stopped() {
                return Err(tr("maven.cancelled").into());
            }
            if writable(root, path, Some(&m.runtime)).is_err() {
                continue;
            }
            let original = root.read(path)?;
            let staged = folder.join(path.rsplit('/').next().unwrap());
            fs::write(&staged, &original).map_err(|e| e.to_string())?;
            files.push((path, original, staged));
        }
    }
    if files.is_empty() {
        return Err(tr("go.invalid").into());
    }
    // Keep package boundaries and test file suffixes. go fmt checks package
    // names even in an explicit file list. No vendor or nested module is staged.
    let mut cmd = m.runtime.command(temp.path());
    let tags = if m.runtime.tags.is_empty() {
        String::new()
    } else {
        format!("-tags={}", m.runtime.tags)
    };
    cmd.env("GOWORK", "off")
        .env("GOTOOLCHAIN", "local")
        .env("GO111MODULE", "off")
        .env("GOFLAGS", tags)
        .args(["fmt", "./..."]);
    job.append(format!(
        "go fmt ./... · {}",
        directory(root, scope.unwrap_or(&m.dir))?.display()
    ));
    let output = job.output(&mut cmd, None)?;
    if !output.status.success() {
        let mut error = String::from_utf8_lossy(&output.stderr).to_string();
        for (path, _, staged) in &files {
            let name = staged.strip_prefix(temp.path()).unwrap().to_string_lossy();
            error = error.replace(&*name, path);
        }
        return Err(sdk::clean(&error));
    }
    let mut edits = vec![];
    for (path, original, file) in files {
        let text = fs::read_to_string(file).map_err(|e| e.to_string())?;
        if text != original {
            edits.push(json!({"path":path,"original":original,"text":text}));
            job.append(path.to_string());
        }
    }
    Ok(json!({"status":"success","code":0,"edits":edits}))
}

fn problems(root: &Root, cwd: &Path, output: &str) -> Vec<Problem> {
    static LOCATION: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(.+?\.go):(\d+)(?::(\d+))?:\s*(.+)$").unwrap());
    let mut problems = Vec::new();
    for line in output.lines() {
        let Some(c) = LOCATION.captures(line.trim()) else {
            continue;
        };
        let Ok(path) = cwd.join(&c[1]).canonicalize() else {
            continue;
        };
        let Ok(path) = path.strip_prefix(root.directory().unwrap()) else {
            continue;
        };
        let path = path.to_string_lossy().replace('\\', "/");
        if root.resolve(&path).is_err() {
            continue;
        }
        problems.push(Problem {
            path,
            line: c[2].parse().unwrap_or(1),
            column: c.get(3).and_then(|r| r.as_str().parse().ok()).unwrap_or(1),
            message: c[4].to_owned(),
        });
    }
    problems
}

fn args(s: &str) -> Result<Vec<String>, String> {
    shlex::split(s).ok_or_else(|| tr("go.invalid").into())
}
fn custom(s: &str) -> Result<Vec<String>, String> {
    let mut parts = args(s)?;
    if parts.first().is_some_and(|p| p == "go") {
        parts.remove(0);
    }
    // No implicit switching to another project or editing user-wide settings.
    if parts.is_empty()
        || parts[0].starts_with('-')
        || matches!(parts[0].as_str(), "telemetry" | "bug")
        || parts[0] == "env"
            && parts[1..]
                .iter()
                .any(|s| s.starts_with('-') && !matches!(s.as_str(), "-json" | "-changed"))
    {
        return Err(tr("go.invalid").into());
    }
    Ok(parts)
}

fn execute(
    job: &Job,
    cmd: &mut Command,
    mask: &Redactor,
) -> Result<(std::process::ExitStatus, String), String> {
    let args = cmd
        .get_args()
        .map(|s| s.to_string_lossy())
        .collect::<Vec<_>>();
    let args = shlex::try_join(args.iter().map(|s| s.as_ref())).map_err(|_| tr("go.invalid"))?;
    job.append(mask.clean(&format!(
        "{} $ {} {}",
        cmd.get_current_dir().unwrap().display(),
        Path::new(cmd.get_program()).display(),
        args
    )));
    job.stream(cmd, Some(mask), "go.start")
}

#[allow(clippy::too_many_arguments)]
pub(super) fn run(
    root: &Root,
    dir: &Path,
    cfg: &Config,
    model: &Model,
    job: &Job,
    action: &str,
    path: &str,
    extra: &str,
) -> Result<Value, String> {
    let m = model.owner(path).ok_or(tr("go.stale"))?;
    let base = directory(root, &m.dir)?;
    let package = if path.ends_with(".go") {
        relative_dir(path)
    } else {
        path
    };
    let pkg = m.packages.iter().find(|p| p.dir == package);
    if vendor(path)
        || matches!(
            action,
            "download"
                | "verify"
                | "vendor"
                | "tidy"
                | "fmtModule"
                | "vetModule"
                | "generateModule"
        ) && !m.has_mod
        || matches!(
            action,
            "fmtPackage" | "vetPackage" | "generatePackage" | "run"
        ) && pkg.is_none()
    {
        return Err(tr("go.invalid").into());
    }
    if matches!(action, "fmtModule" | "fmtPackage") {
        return format_scope(root, m, job, (action == "fmtPackage").then_some(package));
    }
    let manual;
    let rt = if !cfg.auto_download
        && matches!(
            action,
            "download" | "tidy" | "syncWork" | "vendor" | "custom"
        ) {
        let mut online = Config {
            auto_download: true,
            ..cfg.clone()
        };
        if m.env.get("GOWORK").is_some_and(|v| v == "off") {
            online.env.insert("GOWORK".to_owned(), "off".to_owned());
        }
        manual = sdk::runtime(dir, &online, &base)?;
        &manual
    } else {
        &m.runtime
    };
    if !rt.go.is_absolute() {
        return Err(tr("go.sdkUnavailable").into());
    }
    let mut cwd = base.clone();
    let mut mask = Redactor::default();
    let mut argv = vec![];
    let mut run_env = vec![];
    let mut run_binary = None;
    let mut env_view = false;
    match action {
        "download" => argv.extend(["mod".into(), "download".into(), "all".into()]),
        "verify" | "vendor" | "tidy" => argv.extend(["mod".into(), action.into()]),
        "syncWork" => {
            if m.work.is_empty() {
                return Err(tr("go.noWork").into());
            }
            argv.extend(["work".into(), "sync".into()]);
        }
        "version" => argv.push("version".into()),
        "env" => {
            env_view = true;
            argv.extend(["env".into(), "-json".into()]);
            argv.extend(rt.effective.keys().cloned());
        }
        "custom" => argv = custom(extra)?,
        "vetModule" | "vetPackage" | "generateFile" | "generatePackage" | "generateModule" => {
            if !action.ends_with("Module") {
                cwd = directory(root, package)?
            }
            argv.push(
                if action.starts_with("vet") {
                    "vet"
                } else {
                    "generate"
                }
                .into(),
            );
            argv.push(if action == "generateFile" {
                writable(root, path, Some(rt))?;
                format!("./{}", path.rsplit('/').next().unwrap())
            } else if action.ends_with("Module") {
                "./...".into()
            } else {
                ".".into()
            });
        }
        "run" | "build" => {
            let run = action == "run";
            if run && !pkg.is_some_and(|p| p.main) {
                return Err(tr("go.invalid").into());
            }
            if pkg.is_some() {
                cwd = directory(root, package)?
            } else if path != m.dir {
                return Err(tr("go.invalid").into());
            }
            let program_cwd = if cfg.run.cwd.is_empty() {
                cwd.clone()
            } else {
                root.directory()?
                    .join(&cfg.run.cwd)
                    .canonicalize()
                    .map_err(|e| e.to_string())?
            };
            for line in cfg.run.env.lines().filter(|l| !l.trim().is_empty()) {
                let (key, value) = line.split_once('=').ok_or(tr("go.invalid"))?;
                if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                    return Err(tr("go.invalid").into());
                }
                if mask.clean(key) != key {
                    mask.add(value)
                }
                run_env.push((key, value));
            }
            let direct = run && program_cwd == cwd;
            argv.push(if direct { "run" } else { "build" }.into());
            argv.extend(args(&cfg.run.tool_args)?);
            if run && !direct {
                // A program's cwd need not be in the module. Build in the
                // package and launch the binary in that cwd under the same job.
                let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
                let bin = temp.path().join(format!("main{}", env::consts::EXE_SUFFIX));
                argv.extend(["-o".into(), bin.to_string_lossy().into_owned()]);
                run_binary = Some((temp, bin, program_cwd));
            } else if !run && !cfg.run.output.is_empty() {
                let dest = root.directory()?.join(&cfg.run.output);
                argv.extend(["-o".into(), dest.to_string_lossy().into_owned()]);
            }
            argv.push(if pkg.is_some() { "." } else { "./..." }.into());
            if direct {
                argv.extend(args(&cfg.run.args)?)
            }
        }
        _ => return Err(tr("go.invalid").into()),
    }
    let mut cmd = rt.command(&cwd);
    cmd.args(&argv).envs(run_env.iter().copied());
    if action == "vendor" && !m.work.is_empty() {
        cmd.env("GOWORK", "off");
    }
    let (mut status, mut output) = if env_view {
        job.append(format!("go {}", argv.join(" ")));
        let result = job.output(&mut cmd, None)?;
        let text = if result.status.success() {
            &result.stdout
        } else {
            &result.stderr
        };
        for line in sdk::clean(&String::from_utf8_lossy(text)).lines() {
            job.append(line.to_owned())
        }
        (result.status, String::new())
    } else {
        execute(job, &mut cmd, &mask)?
    };
    if status.success() {
        if let Some((_temp, bin, program_cwd)) = run_binary {
            let mut cmd = Command::new(bin);
            cmd.envs(&rt.env)
                .envs(run_env)
                .args(args(&cfg.run.args)?)
                .current_dir(program_cwd);
            (status, output) = execute(job, &mut cmd, &mask)?;
        }
    }
    Ok(
        json!({"status":if status.success(){"success"}else{"failed"},"code":status.code(),"problems":problems(root,&cwd,&output)}),
    )
}
