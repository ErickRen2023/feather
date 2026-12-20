//! Only native discovery and the OS directory picker can register executables.
//! Webview requests can select an existing home and a supported release number.
use crate::i18n::tr;
use serde::{Deserialize, Serialize};
use std::{
    env, fs, io,
    path::{Path, PathBuf},
};

pub const JAVA: &str = if cfg!(windows) { "java.exe" } else { "java" };
pub const JAVAC: &str = if cfg!(windows) { "javac.exe" } else { "javac" };
const FILE: &str = "java-settings.json";

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Request {
    Status,
    Add,
    Scan,
    Download { version: u16 },
    Use { home: Option<PathBuf> },
    Standard { home: PathBuf, release: Option<u16> },
    Rename { home: PathBuf, name: String },
    Remove { home: PathBuf },
}

#[derive(Serialize, Deserialize, Default)]
struct Registry {
    active: Option<PathBuf>,
    entries: Vec<Profile>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Profile {
    pub home: PathBuf,
    name: String,
    pub release: Option<u16>,
}

#[derive(Serialize)]
struct Info {
    version: String,
    major: u16,
    vendor: String,
    sources: bool,
}

#[derive(Serialize)]
struct Entry {
    #[serde(flatten)]
    profile: Profile,
    display: PathBuf,
    info: Option<Info>,
}

#[derive(Serialize)]
pub struct Settings {
    active: Option<PathBuf>,
    current: Option<PathBuf>,
    entries: Vec<Entry>,
    releases: Vec<u16>,
    error: Option<String>,
}

fn inspect(home: &Path) -> Option<Info> {
    if !home.is_absolute()
        || !home.join("bin").join(JAVA).is_file()
        || !home.join("bin").join(JAVAC).is_file()
    {
        return None;
    }
    let release = fs::read_to_string(home.join("release")).ok()?;
    let field = |key| {
        release
            .lines()
            .find_map(|line| line.strip_prefix(key))
            .map(|s| s.trim_matches('"'))
    };
    let version = field("JAVA_VERSION=")?;
    let major = version.split(['.', '-', '+']).next()?.parse::<u16>().ok()?;
    if major < 11 {
        return None;
    }
    Some(Info {
        version: version.into(),
        major,
        vendor: field("IMPLEMENTOR=").unwrap_or_default().into(),
        sources: home.join("lib/src.zip").is_file() || home.join("src.zip").is_file(),
    })
}

fn locate(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() {
        return None;
    }
    let path = if path.ends_with("bin") {
        path.parent()?
    } else {
        path
    };
    ["", "Contents/Home", "libexec/openjdk.jdk/Contents/Home"]
        .iter()
        .map(|suffix| path.join(suffix))
        .find(|home| inspect(home).is_some())?
        .canonicalize()
        .ok()
}

fn children(root: &Path) -> impl Iterator<Item = PathBuf> {
    fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
}

fn discover() -> impl Iterator<Item = PathBuf> {
    let path = env::var_os("PATH").unwrap_or_default();
    let bins = env::split_paths(&path)
        .filter(|p| p.is_absolute())
        .collect::<Vec<_>>();
    let bins = bins.into_iter().filter_map(|dir| {
        dir.join(JAVAC)
            .canonicalize()
            .ok()?
            .parent()
            .map(Path::to_owned)
    });
    let mut roots = Vec::new();
    if let Some(user) = env::home_dir() {
        roots.extend([user.join(".jdks"), user.join(".sdkman/candidates/java")]);
        #[cfg(target_os = "macos")]
        roots.push(user.join("Library/Java/JavaVirtualMachines"));
    }
    #[cfg(target_os = "macos")]
    roots.push("/Library/Java/JavaVirtualMachines".into());
    #[cfg(target_os = "linux")]
    roots.push("/usr/lib/jvm".into());
    #[cfg(windows)]
    if let Some(base) = env::var_os("ProgramFiles") {
        for vendor in ["Java", "Eclipse Adoptium", "Microsoft", "Amazon Corretto"] {
            roots.push(Path::new(&base).join(vendor));
        }
    }
    let installed = roots.into_iter().flat_map(|root| children(&root));
    #[cfg(target_os = "macos")]
    let installed = installed.chain(
        ["/opt/homebrew/opt", "/usr/local/opt"]
            .into_iter()
            .flat_map(|dir| children(Path::new(dir)))
            .filter(|path| {
                path.file_name()
                    .is_some_and(|n| n.to_string_lossy().starts_with("openjdk"))
            }),
    );
    env::var_os("JAVA_HOME")
        .map(PathBuf::from)
        .into_iter()
        .chain(bins)
        .chain(installed)
        .filter_map(|p| locate(&p))
}

impl Registry {
    fn register(&mut self, home: PathBuf) {
        if !self.entries.iter().any(|p| p.home == home) {
            self.entries.push(Profile {
                home,
                name: String::new(),
                release: None,
            });
        }
    }

    fn scan(&mut self) {
        for home in discover() {
            self.register(home);
        }
    }

    fn load(dir: &Path, full_list: bool) -> Result<Self, String> {
        match fs::read(dir.join(FILE)) {
            Ok(bytes) => return serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.to_string()),
        }
        let mut registry = Self::default();
        // Preserve even a disconnected installation from the old single-home setting.
        match fs::read_to_string(dir.join("jdk-home")) {
            Ok(value) => {
                let path = PathBuf::from(value);
                let home = locate(&path).unwrap_or(path);
                registry.register(home.clone());
                registry.active = Some(home);
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.to_string()),
        }
        if full_list {
            registry.scan();
        } else if registry.active.is_none() {
            if let Some(home) = discover().next() {
                registry.register(home);
            }
        }
        Ok(registry)
    }

    fn save(&self, dir: &Path) -> Result<(), String> {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        serde_json::to_writer(&temp, self).map_err(|e| e.to_string())?;
        temp.persist(dir.join(FILE)).map_err(|e| e.to_string())?;
        Ok(())
    }

    fn current(&self) -> Option<&Profile> {
        self.entries.iter().find(|p| {
            self.active.as_ref().is_none_or(|home| *home == p.home) && inspect(&p.home).is_some()
        })
    }

    fn profile(&mut self, home: &Path) -> Result<&mut Profile, String> {
        self.entries
            .iter_mut()
            .find(|p| p.home == home)
            .ok_or_else(|| tr("java.notListed").into())
    }
}

pub fn configured(dir: &Path) -> Result<Option<Profile>, String> {
    let registry = Registry::load(dir, false)?;
    let profile = registry.current().cloned();
    if profile.is_none() && registry.active.is_some() {
        return Err(tr("java.reselect").into());
    }
    Ok(profile)
}

pub fn runner(dir: &Path, home: Option<&Path>) -> Result<PathBuf, String> {
    if let Some(home) = home {
        return Registry::load(dir, true)?
            .entries
            .into_iter()
            .find(|p| p.home == home && inspect(&p.home).is_some())
            .map(|p| p.home)
            .ok_or_else(|| tr("java.notListed").into());
    }
    Ok(configured(dir)?.ok_or(tr("java.reselect"))?.home)
}

pub fn project(dir: &Path, level: Option<&str>) -> Result<Option<Profile>, String> {
    let Some(major) = level.and_then(|v| v.trim_start_matches("1.").parse::<u16>().ok()) else {
        return configured(dir);
    };
    let registry = Registry::load(dir, true)?;
    if registry.active.is_some() {
        return configured(dir);
    }
    if let Some(p) = registry
        .entries
        .iter()
        .find(|p| inspect(&p.home).is_some_and(|i| i.major == major))
    {
        return Ok(Some(p.clone()));
    }
    let mut selected = configured(dir)?;
    if let Some(p) = &mut selected {
        if p.release.is_none() && major >= 8 && inspect(&p.home).is_some_and(|i| i.major > major) {
            p.release = Some(major);
        }
    }
    Ok(selected)
}

pub fn configure(
    dir: &Path,
    request: Request,
    selected: Option<&Path>,
    probe: impl FnOnce(&Path) -> Result<Vec<u16>, String>,
) -> Result<Settings, String> {
    let downloaded;
    let (request, selected) = if let Request::Download { version } = request {
        downloaded = crate::download::jdk(dir, version)?;
        (Request::Add, Some(downloaded.as_path()))
    } else {
        (request, selected)
    };
    let request = match request {
        Request::Add if selected.is_none() => Request::Status,
        other => other,
    };
    let choosing = matches!(request, Request::Use { home: Some(_) } | Request::Add);
    let mut registry = Registry::load(dir, true)?;
    let save = !matches!(request, Request::Status);
    let mut standard = None;
    match request {
        Request::Status => (),
        Request::Download { .. } => unreachable!(),
        Request::Scan => registry.scan(),
        Request::Add => {
            if let Some(path) = selected {
                let home = locate(path).ok_or(tr("java.invalidHome"))?;
                registry.register(home.clone());
                registry.active = Some(home);
            }
        }
        Request::Use { home } => {
            if let Some(path) = &home {
                if inspect(&registry.profile(path)?.home).is_none() {
                    return Err(tr("java.badPath").into());
                }
            }
            registry.active = home;
        }
        Request::Standard { home, release } => {
            if registry.current().is_none_or(|p| p.home != home) {
                return Err(tr("java.changed").into());
            }
            standard = Some((home, release));
        }
        Request::Rename { home, name } => {
            if name.chars().count() > 64 || name.chars().any(char::is_control) {
                return Err(tr("java.badName").into());
            }
            registry.profile(&home)?.name = name.trim().into();
        }
        Request::Remove { home } => {
            registry.entries.retain(|p| p.home != home);
            if registry.active.as_ref() == Some(&home) {
                registry.active = None;
            }
        }
    }
    let current = registry.current().map(|p| p.home.clone());
    let (releases, error) = match current.as_deref().map(probe).transpose() {
        Ok(releases) => (releases.unwrap_or_default(), None),
        Err(e) if choosing => return Err(e),
        Err(e) => (Vec::new(), Some(e)),
    };
    if let Some((home, release)) = standard {
        if release.is_some_and(|r| !releases.contains(&r)) {
            return Err(tr("java.badLevel").into());
        }
        registry.profile(&home)?.release = release;
    }
    if save {
        registry.save(dir)?;
    }
    let user = env::home_dir();
    Ok(Settings {
        active: registry.active,
        current,
        releases,
        error,
        entries: registry
            .entries
            .into_iter()
            .map(|profile| Entry {
                display: user
                    .as_ref()
                    .and_then(|dir| profile.home.strip_prefix(dir).ok())
                    .map(|relative| Path::new("~").join(relative))
                    .unwrap_or_else(|| profile.home.clone()),
                info: inspect(&profile.home),
                profile,
            })
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn configure(
        dir: &Path,
        request: Request,
        selected: Option<&Path>,
    ) -> Result<Settings, String> {
        super::configure(dir, request, selected, |home| {
            Ok(vec![inspect(home).unwrap().major])
        })
    }

    fn fake_jdk(dir: &Path, major: u16) -> PathBuf {
        let home = dir.join(format!("Test {major}.jdk/Contents/Home"));
        let bin = home.join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::write(bin.join(JAVA), "").unwrap();
        fs::write(bin.join(JAVAC), "").unwrap();
        fs::write(
            home.join("release"),
            format!("JAVA_VERSION=\"{major}.0.1\""),
        )
        .unwrap();
        home.canonicalize().unwrap()
    }

    #[test]
    fn migrates_legacy_home_and_rejects_unregistered_paths() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let old = fake_jdk(dir, 17);
        fs::write(dir.join("jdk-home"), old.to_str().unwrap()).unwrap();
        let new = fake_jdk(dir, 21);
        assert_eq!(configured(dir).unwrap().unwrap().home, old);
        let request = Request::Use {
            home: Some(new.clone()),
        };
        assert!(configure(dir, request, None).is_err());
        assert!(configure(dir, Request::Add, Some(dir)).is_err());
        assert!(configure(dir, Request::Add, Some(&fake_jdk(dir, 8))).is_err());
        assert!(!dir.join(FILE).exists());
        let registry = Registry::load(dir, false).unwrap();
        assert_eq!(registry.active, Some(old.clone()));
        registry.save(dir).unwrap();
        let bundle = new.parent().unwrap().parent().unwrap();
        configure(dir, Request::Add, Some(bundle)).unwrap();
        configure(dir, Request::Add, Some(&new.join("bin"))).unwrap();
        let request = Request::Rename {
            home: new.clone(),
            name: " Work ".into(),
        };
        let saved = configure(dir, request, None).unwrap();
        assert_eq!(saved.current.as_ref(), Some(&new));
        assert_eq!(saved.entries.len(), 2);
        assert_eq!(configured(dir).unwrap().unwrap().name, "Work");
        fs::remove_file(new.join("bin").join(JAVAC)).unwrap();
        assert!(configured(dir).is_err());
        let unavailable = configure(dir, Request::Status, None).unwrap();
        assert!(unavailable.current.is_none());
        assert!(unavailable.entries[1].info.is_none());
        configure(dir, Request::Remove { home: new.clone() }, None).unwrap();
        assert!(new.join("bin").join(JAVA).exists());
        let registry = Registry::load(dir, true).unwrap();
        assert_eq!(registry.entries.len(), 1);
        assert!(registry.active.is_none());
        assert_eq!(configured(dir).unwrap().unwrap().home, old);
        configure(dir, Request::Remove { home: old }, None).unwrap();
        assert!(configured(dir).unwrap().is_none());
    }

    #[test]
    fn switching_preserves_each_release_and_rejects_invalid_changes() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        Registry::default().save(dir).unwrap();
        let a = fake_jdk(dir, 17);
        let b = fake_jdk(dir, 21);
        let standard = |home: &Path, release| {
            configure(
                dir,
                Request::Standard {
                    home: home.to_owned(),
                    release,
                },
                None,
            )
        };
        configure(dir, Request::Add, Some(&a)).unwrap();
        standard(&a, Some(17)).unwrap();
        assert!(standard(&a, Some(21)).is_err());
        configure(dir, Request::Add, Some(&b)).unwrap();
        assert!(standard(&a, None).is_err());
        assert!(configured(dir).unwrap().unwrap().release.is_none());
        standard(&b, Some(21)).unwrap();
        configure(
            dir,
            Request::Use {
                home: Some(a.clone()),
            },
            None,
        )
        .unwrap();
        assert_eq!(configured(dir).unwrap().unwrap().release, Some(17));
        standard(&a, None).unwrap();
        assert!(configured(dir).unwrap().unwrap().release.is_none());
        configure(dir, Request::Use { home: Some(b) }, None).unwrap();
        assert_eq!(configured(dir).unwrap().unwrap().release, Some(21));
    }
}
