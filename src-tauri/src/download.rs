// Tool distributions are installed privately and atomically. Never source a shell
// profile, modify the user's PATH, or put credentials/URLs in a diagnostic.
use crate::{i18n::tr, job::Job};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
};

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut s = String::new();
    for b in bytes {
        write!(s, "{b:02x}").unwrap();
    }
    s
}

pub fn hash(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

fn curl(url: &str) -> Result<Command, String> {
    if !url.starts_with("https://") || url.contains('@') || url.contains(['\r', '\n']) {
        return Err(tr("tools.download").into());
    }
    let mut cmd = Command::new("curl");
    cmd.args([
        "-q",
        "--proto",
        "=https",
        "-fsSL",
        "--connect-timeout",
        "15",
        "--max-time",
        "300",
        "--retry",
        "1",
        url,
    ])
    .stderr(Stdio::null());
    Ok(cmd)
}

fn success(cmd: &mut Command, job: Option<&Job>) -> bool {
    match job {
        Some(job) => job.output(cmd, None).is_ok_and(|r| r.status.success()),
        None => cmd.output().is_ok_and(|r| r.status.success()),
    }
}

fn fetch(url: &str, sha: Option<&str>, dest: &Path, job: Option<&Job>) -> Result<(), String> {
    if !success(curl(url)?.arg("-o").arg(dest), job) {
        return Err(tr("tools.download").into());
    }
    if let Some(expected) = sha {
        let mut digest = Sha256::new();
        let mut file = fs::File::open(dest).map_err(|e| e.to_string())?;
        let mut buf = [0; 65536];
        loop {
            let n = file.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            digest.update(&buf[..n]);
        }
        if !expected.eq_ignore_ascii_case(&hex(&digest.finalize())) {
            return Err(tr("tools.checksum").into());
        }
    }
    Ok(())
}

pub fn distribution_path(dir: &Path, url: &str, sha: Option<&str>) -> PathBuf {
    dir.join(hash(
        format!("{url}|{}", sha.unwrap_or_default()).as_bytes(),
    ))
}

pub fn distribution(dir: &Path, url: &str, sha: Option<&str>) -> Result<PathBuf, String> {
    distribution_with_job(dir, url, sha, None)
}

pub fn distribution_with_job(
    dir: &Path,
    url: &str,
    sha: Option<&str>,
    job: Option<&Job>,
) -> Result<PathBuf, String> {
    static INSTALL: Mutex<()> = Mutex::new(());
    let _guard = INSTALL.lock().unwrap();
    let dest = distribution_path(dir, url, sha);
    if dest.is_dir() {
        return Ok(dest);
    }
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = tempfile::tempdir_in(dir).map_err(|e| e.to_string())?;
    let file = tmp.path().join("distribution");
    let unpack = tmp.path().join("unpack");
    fs::create_dir(&unpack).map_err(|e| e.to_string())?;
    fetch(url, sha, &file, job)?;
    // BSD tar (macOS and Windows) also handles zip. Linux uses unzip for Wrapper zips.
    let mut cmd = if cfg!(target_os = "linux") && url.split('?').next().unwrap().ends_with(".zip") {
        let mut cmd = Command::new("unzip");
        cmd.arg("-q").arg(&file).arg("-d").arg(&unpack);
        cmd
    } else {
        let mut cmd = Command::new("tar");
        cmd.arg("-xf").arg(&file).arg("-C").arg(&unpack);
        cmd
    };
    if !success(&mut cmd, job) {
        return Err(tr("tools.unpack").into());
    }
    let folder = fs::read_dir(unpack)
        .map_err(|e| e.to_string())?
        .flatten()
        .find(|p| p.file_type().is_ok_and(|t| t.is_dir()))
        .ok_or(tr("tools.unpack"))?;
    fs::rename(folder.path(), &dest).map_err(|e| e.to_string())?;
    Ok(dest)
}

pub fn jdk(dir: &Path, version: u16) -> Result<PathBuf, String> {
    if !matches!(version, 11 | 17 | 21 | 25) {
        return Err(tr("java.unsupported").into());
    }
    let os = if cfg!(target_os = "macos") {
        "mac"
    } else {
        std::env::consts::OS
    };
    let arch = if cfg!(target_arch = "x86_64") {
        "x64"
    } else {
        std::env::consts::ARCH
    };
    let api = format!("https://api.adoptium.net/v3/assets/latest/{version}/hotspot?architecture={arch}&image_type=jdk&os={os}");
    let output = curl(&api)?.output().map_err(|_| tr("tools.download"))?;
    let result: serde_json::Value =
        serde_json::from_slice(&output.stdout).map_err(|_| tr("tools.download"))?;
    let pkg = &result[0]["binary"]["package"];
    distribution(
        &dir.join("jdks"),
        pkg["link"].as_str().ok_or(tr("tools.download"))?,
        Some(pkg["checksum"].as_str().ok_or(tr("tools.download"))?),
    )
}

pub fn cfr(dir: &Path, confirm: impl FnOnce() -> bool) -> Result<PathBuf, String> {
    const SHA: &str = "f686e8f3ded377d7bc87d216a90e9e9512df4156e75b06c655a16648ae8765b2";
    let jar = dir.join("cfr-0.152.jar");
    if fs::read(&jar).is_ok_and(|bytes| hash(&bytes) == SHA) {
        return Ok(jar);
    }
    if !confirm() {
        return Err(tr("maven.cancelled").into());
    }
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    fetch(
        "https://repo.maven.apache.org/maven2/org/benf/cfr/0.152/cfr-0.152.jar",
        Some(SHA),
        tmp.path(),
        None,
    )?;
    tmp.persist(&jar).map_err(|e| e.to_string())?;
    Ok(jar)
}
