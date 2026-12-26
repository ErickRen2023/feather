//! Fixed recipes only. The renderer cannot pass a command, package, download
//! URL or installation directory. Installation never grants project trust.
use super::{find, invalid, Request, Tools};
use crate::{
    i18n::tr,
    job::{Job, Redactor},
};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

struct Package {
    name: &'static str,
    manager: &'static str,
    executable: &'static str,
}
fn package(language: &str) -> Option<Package> {
    Some(match language {
        "shellscript" if !cfg!(windows) => Package {
            name: "bash-language-server@5.8.1",
            manager: "npm",
            executable: "node_modules/.bin/bash-language-server",
        },
        "csharp" => Package {
            name: "csharp-ls@0.24.0",
            manager: "dotnet",
            executable: "csharp-ls",
        },
        "rust" => Package {
            name: "rust-stable",
            manager: "rustup",
            executable: "rust-analyzer",
        },
        _ => return None,
    })
}
fn binary(dir: &Path, name: &str) -> PathBuf {
    dir.join(format!("{name}{}", env::consts::EXE_SUFFIX))
}
fn directory(config: &Path, p: &Package) -> PathBuf {
    config.join("tools").join("reading").join(p.name)
}
pub(super) fn cached(config: &Path, project: &Path, r: &Request, mut tools: Tools) -> Tools {
    let Some(p) = package(&r.language) else {
        return tools;
    };
    // macOS commonly exposes temporary and application directories through
    // aliases such as /var. Compare canonical parents on both sides.
    let Ok(base) = config.canonicalize() else {
        return tools;
    };
    let dir = directory(&base, &p);
    if !dir.canonicalize().is_ok_and(|actual| actual == dir) {
        return tools;
    }
    let bin = if r.language == "rust" {
        let Some(bin) = dir.join("toolchains").read_dir().ok().and_then(|rows| {
            rows.flatten()
                .map(|row| row.path().join("bin"))
                .find(|bin| binary(bin, p.executable).is_file())
        }) else {
            return tools;
        };
        bin
    } else {
        dir.clone()
    };
    let safe = |name: &str| {
        let path = binary(&bin, name);
        if !path.canonicalize().is_ok_and(|p| p.starts_with(&dir)) {
            return None;
        }
        find(project, name, path.to_str()?)
    };
    if r.config.server.is_empty() {
        if let Some(path) = safe(p.executable) {
            tools.server = Some(path);
            if r.language == "rust" && r.config.sdk.is_empty() {
                tools.sdk = safe("cargo")
            }
        }
    }
    tools
}
pub(super) fn install(
    config: &Path,
    project: &Path,
    r: &Request,
    job: &Job,
    confirm: impl FnOnce(&str) -> bool,
) -> Result<bool, String> {
    let p = package(&r.language).ok_or_else(invalid)?;
    let manager = find(project, p.manager, "")
        .ok_or_else(|| format!("{} · {}", p.manager, tr("reading.sdk")))?;
    let dest = directory(config, &p);
    let parent = dest.parent().ok_or_else(invalid)?;
    let prompt = format!(
        "{}\n{}\n{}\n{}",
        tr("reading.installConfirm"),
        p.name,
        manager.display(),
        dest.display()
    );
    if !confirm(&prompt) || job.stopped() {
        return Ok(false);
    }
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let home = parent.canonicalize().map_err(|e| e.to_string())?;
    if home.starts_with(project)
        || home
            != config
                .canonicalize()
                .map_err(|e| e.to_string())?
                .join("tools/reading")
    {
        return Err(invalid());
    }
    if dest.exists() {
        return Ok(true);
    }
    let stage = tempfile::tempdir_in(&home).map_err(|e| e.to_string())?;
    let location = stage.path();
    let mut cmd = Command::new(&manager);
    let mut dirs = vec![manager.parent().ok_or_else(invalid)?.to_owned()];
    dirs.extend(
        env::split_paths(&env::var_os("PATH").unwrap_or_default())
            .filter(|p| p.is_absolute() && !p.starts_with(project)),
    );
    cmd.current_dir(location)
        .env("PATH", env::join_paths(dirs).map_err(|_| invalid())?);
    match r.language.as_str() {
        "shellscript" => {
            cmd.args([
                "install",
                "--no-audit",
                "--no-fund",
                "--ignore-scripts",
                "--prefer-offline",
                "--fetch-retry-mintimeout=1500",
                "--fetch-retry-maxtimeout=8000",
                "--fetch-timeout=20000",
                "--registry=https://registry.npmjs.org",
                "--cache",
            ])
            .arg(home.join("npm"))
            .arg("--prefix")
            .arg(location)
            .arg(p.name);
        }
        "csharp" => {
            let source = location.join("nuget.config");
            fs::write(&source,r#"<configuration><packageSources><clear/><add key="nuget" value="https://api.nuget.org/v3/index.json"/></packageSources></configuration>"#).map_err(|e|e.to_string())?;
            cmd.env("DOTNET_CLI_TELEMETRY_OPTOUT", "1")
                .env("DOTNET_CLI_HOME", home.join("cli"))
                .env("NUGET_PACKAGES", home.join("nuget"))
                .args([
                    "tool",
                    "install",
                    "csharp-ls",
                    "--version",
                    "0.24.0",
                    "--configfile",
                ])
                .arg(source)
                .arg("--tool-path")
                .arg(location);
        }
        "rust" => {
            cmd.env("RUSTUP_HOME", location)
                .env("CARGO_HOME", home.join("cargo"))
                .env("RUSTUP_DIST_SERVER", "https://static.rust-lang.org")
                .args([
                    "toolchain",
                    "install",
                    "stable",
                    "--profile",
                    "minimal",
                    "--no-self-update",
                    "--component",
                    "rust-src,rust-analyzer",
                ]);
        }
        _ => return Err(invalid()),
    }
    let (ok, log) = job.stream(
        &mut cmd,
        Some(&Redactor::default()),
        "reading.installFailed",
    )?;
    if !ok.success() || job.stopped() {
        return Err(format!(
            "{} {}",
            tr("reading.installFailed"),
            log.lines()
                .filter(|s| s.to_lowercase().contains("error") && !s.contains("complete log"))
                .take(4)
                .collect::<Vec<_>>()
                .join(" ")
        ));
    }
    fs::rename(location, dest).map_err(|e| e.to_string())?;
    Ok(true)
}
