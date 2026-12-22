//! External Libraries is a view of the selected module's resolved sources.
//! A webview path can only descend from one of those roots. Revalidate the
//! association on every request, including locations returned by gopls.
use super::model::{Dependency, Module};
use crate::{download, i18n::tr, project::Root};
use serde_json::{json, Value};
use std::{
    borrow::Cow,
    fs,
    path::{Path, PathBuf},
};

const MODULES: &str = "go:/modules";

struct Library<'a> {
    dir: Cow<'a, Path>,
    dependency: Option<&'a Dependency>,
}

impl Library<'_> {
    fn key(&self) -> String {
        let base = if self.dependency.is_none() {
            "go:/sdk"
        } else {
            MODULES
        };
        let digest = download::hash(self.dir.as_os_str().as_encoded_bytes());
        format!("{base}/{digest}")
    }

    fn name(&self, module: &Module) -> String {
        let Some(d) = self.dependency else {
            return format!("Go SDK {}", module.version).trim_end().to_owned();
        };
        let mut name = d.path.clone();
        if !d.version.is_empty() {
            name.push('@');
            name.push_str(&d.version);
        }
        if !d.replace.is_empty() {
            name.push_str(" → ");
            name.push_str(&d.replace);
        }
        if d.vendor {
            name.push_str(" (vendor)");
        }
        name
    }
}

fn libraries(module: &Module) -> impl Iterator<Item = Library<'_>> {
    let sdk = &module.runtime.goroot;
    let standard = sdk.is_absolute().then(|| Library {
        dir: Cow::Owned(sdk.join("src")),
        dependency: None,
    });
    standard.into_iter().chain(
        module
            .dependencies
            .iter()
            .filter(|d| d.dir.is_absolute())
            .map(|d| Library {
                dir: Cow::Borrowed(&d.dir),
                dependency: Some(d),
            }),
    )
}

fn lookup<'a>(module: &'a Module, path: &str) -> Result<(Library<'a>, String), String> {
    for lib in libraries(module) {
        let key = lib.key();
        if path == key {
            return Ok((lib, String::new()));
        }
        if let Some(relative) = path.strip_prefix(&key).and_then(|s| s.strip_prefix('/')) {
            return Ok((lib, relative.to_owned()));
        }
    }
    Err(tr("file.invalidPath").into())
}

pub(super) fn children(module: &Module, path: &str) -> Result<Value, String> {
    let mut entries = vec![];
    if path.is_empty() || path == MODULES {
        for lib in libraries(module).filter(|lib| path.is_empty() == lib.dependency.is_none()) {
            entries.push(
                json!({"name":lib.name(module), "path":lib.key(), "folder":true, "detail":lib.dir}),
            );
        }
        if path.is_empty() {
            entries.push(json!({"name":"Go Modules", "path":MODULES, "folder":true}));
        }
    } else {
        let (lib, relative) = lookup(module, path)?;
        let base = Root::new(lib.dir.into_owned(), false)?;
        let dir = if relative.is_empty() {
            base.directory()?.to_owned()
        } else {
            base.resolve(&relative)?
        };
        let mut files = vec![];
        for entry in fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if name.starts_with('.') || name.contains([':', '\\']) {
                continue;
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() || (kind.is_file() && name.ends_with(".go")) {
                files.push((!kind.is_dir(), name));
            }
        }
        files.sort_unstable();
        for (file, name) in files {
            entries.push(json!({"name":name, "path":format!("{path}/{name}"), "folder":!file}));
        }
    }
    Ok(json!({"entries":entries}))
}

/// Only SDK, cache, vendor and out-of-project sources need virtual buffers.
/// In-project use/replace modules stay in their usual writable editor tabs.
pub(super) struct Source {
    pub path: String,
    pub file: PathBuf,
    pub label: String,
    library: Option<(Root, String)>,
}

fn relative_path(path: &Path) -> Result<String, String> {
    Ok(path
        .to_str()
        .ok_or(tr("file.invalidPath"))?
        .replace('\\', "/"))
}

impl Source {
    fn local(root: &Root, path: &str) -> Result<Self, String> {
        if !path.ends_with(".go") {
            return Err(tr("file.invalidPath").into());
        }
        Ok(Self {
            path: path.to_owned(),
            file: root.resolve(path)?,
            label: path.to_owned(),
            library: None,
        })
    }

    fn external(root: &Root, lib: Library, relative: String) -> Result<Self, String> {
        if !relative.ends_with(".go") {
            return Err(tr("file.invalidPath").into());
        }
        let path = format!("{}/{relative}", lib.key());
        // Keep the spelling reported by go list for gopls. Its package graph
        // indexes the original path even when GOMODCACHE contains symlinks.
        // Disk access still uses Root's canonical, checked path.
        let file = lib.dir.join(&relative);
        let base = Root::new(lib.dir.into_owned(), false)?;
        let checked = base.resolve(&relative)?;
        if lib.dependency.is_some_and(|d| d.local && !d.vendor) {
            if let Ok(local) = checked.strip_prefix(root.directory()?) {
                return Self::local(root, &relative_path(local)?);
            }
        }
        Ok(Self {
            path,
            file,
            label: lib.dependency.map_or_else(
                || relative.clone(),
                |dep| format!("{}/{relative}", dep.path),
            ),
            library: Some((base, relative)),
        })
    }

    pub fn open(root: &Root, module: &Module, path: &str) -> Result<Self, String> {
        if path.starts_with("go:/") {
            let (lib, relative) = lookup(module, path)?;
            Self::external(root, lib, relative)
        } else {
            Self::local(root, path)
        }
    }

    pub fn location(root: &Root, module: &Module, file: &Path) -> Result<Self, String> {
        let candidate = libraries(module)
            .filter(|l| file.starts_with(&l.dir))
            .max_by_key(|l| l.dir.as_os_str().len());
        if let Some(lib) = candidate {
            let relative = relative_path(file.strip_prefix(&lib.dir).unwrap())?;
            return Self::external(root, lib, relative);
        }
        let local = file
            .strip_prefix(root.directory()?)
            .map_err(|_| tr("file.invalidPath"))?;
        Self::local(root, &relative_path(local)?)
    }

    pub fn read(&self, root: &Root) -> Result<String, String> {
        let text = match &self.library {
            Some((base, relative)) => base.read(relative)?,
            None => root.read(&self.path)?,
        };
        Ok(text
            .strip_prefix('\u{feff}')
            .unwrap_or(&text)
            .replace("\r\n", "\n"))
    }

    pub fn target(&self, text: Option<&str>, from: usize, to: usize) -> Value {
        let mut target = json!({"path":self.path, "from":from, "to":to});
        if self.library.is_some() && text.is_some() {
            target["text"] = json!(text);
        }
        target
    }
}
