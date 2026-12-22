//! The project tree, tools and language server consume one Go package graph.
//! Go owns build constraints, module selection, workspace and vendor semantics.
use super::{
    sdk::{self, Runtime},
    Config, Problem,
};
use crate::{
    i18n::tr,
    job::{Job, Redactor},
    project::Root,
};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Clone, Default, Serialize)]
pub struct Model {
    pub modules: Vec<Module>,
    pub problems: Vec<Problem>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Module {
    pub dir: String,
    pub path: String,
    pub version: String,
    pub work: String,
    pub has_mod: bool,
    pub vendor: bool,
    pub work_uses: Vec<String>,
    pub work_replacements: Vec<String>,
    pub go_version: String,
    pub toolchain: String,
    pub packages: Vec<Package>,
    pub dependencies: Vec<Dependency>,
    pub env: BTreeMap<String, String>,
    #[serde(skip)]
    pub runtime: Runtime,
}

#[derive(Clone, Default, Serialize)]
pub struct Package {
    pub dir: String,
    pub name: String,
    pub import: String,
    pub main: bool,
    pub files: Vec<String>,
    pub ignored: Vec<String>,
}

#[derive(Clone, Default, Serialize)]
pub struct Dependency {
    pub path: String,
    pub version: String,
    pub dir: PathBuf,
    pub replace: String,
    pub vendor: bool,
    pub local: bool,
}

// Shared with the lightweight change detector. Observe vendor/modules.txt via
// its parent, without traversing an entire vendored tree or Go module cache.
pub(super) fn walk(
    root: &Root,
    cfg: &Config,
    visit: impl FnMut(&str, bool, &fs::DirEntry),
) -> Result<bool, String> {
    let setting = |name: &str| {
        cfg.env
            .get(name)
            .filter(|s| !s.is_empty())
            .cloned()
            .or_else(|| env::var(name).ok())
    };
    let mut skip = Vec::new();
    if let Some(cache) = setting("GOMODCACHE") {
        skip.push(PathBuf::from(cache));
    }
    if let Some(path) = setting("GOPATH") {
        skip.extend(env::split_paths(&path).map(|p| p.join("pkg/mod")));
    } else if let Some(home) = env::home_dir() {
        skip.push(home.join("go/pkg/mod"));
    }
    if !cfg.sdk.is_empty() {
        skip.push(PathBuf::from(&cfg.sdk));
    }
    root.walk_filtered(
        |p| {
            !matches!(
                p.file_name().and_then(|n| n.to_str()),
                Some("vendor" | "testdata" | ".cache")
            ) && !skip.iter().any(|dir| dir == p)
        },
        visit,
    )
}

fn relative(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn joined(dir: &str, name: &str) -> String {
    if dir.is_empty() {
        name.to_owned()
    } else {
        format!("{dir}/{name}")
    }
}

fn string(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

fn items(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().into_iter().flatten()
}

fn versioned(v: &Value) -> String {
    let path = string(&v["Path"]);
    let version = string(&v["Version"]);
    if version.is_empty() {
        path.into()
    } else {
        format!("{path}@{version}")
    }
}

fn output(cmd: &mut Command, job: &Job) -> Result<Vec<u8>, String> {
    let out = job.output(cmd, None)?;
    if out.status.success() {
        return Ok(out.stdout);
    }
    let err = String::from_utf8_lossy(&out.stderr);
    Err(Redactor::default().clean(err.trim()))
}

fn directives(rt: &Runtime, cwd: &Path, kind: &str, job: &Job) -> Result<Value, String> {
    let bytes = output(rt.command(cwd).args([kind, "edit", "-json"]), job)?;
    serde_json::from_slice(&bytes).map_err(|_| tr("go.invalidMetadata").into())
}

// go list reports the selected source directory per package. In vendor mode
// Module.Dir may be absent and Replace.Dir may point to a non-vendored copy.
fn dependency(pkg: &Value, vendor_root: &Path) -> Option<Dependency> {
    let m = &pkg["Module"];
    let path = m["Path"].as_str()?;
    let dir = Path::new(pkg["Dir"].as_str()?);
    let import = pkg["ImportPath"].as_str()?;
    let vendor = dir.starts_with(vendor_root) && dir == vendor_root.join(import);
    let actual = if vendor {
        vendor_root.join(path)
    } else {
        PathBuf::from(string(&m["Dir"]))
    };
    if !actual.is_absolute() || !dir.starts_with(&actual) {
        return None;
    }
    let replace = &m["Replace"];
    let local =
        !vendor && (m["Main"] == true || (replace.is_object() && replace["Version"].is_null()));
    Some(Dependency {
        path: path.into(),
        version: string(&m["Version"]).into(),
        dir: actual,
        replace: versioned(replace),
        vendor,
        local,
    })
}

fn package(pkg: &Value, root: &Path) -> Option<Package> {
    let dir = relative(Path::new(pkg["Dir"].as_str()?).strip_prefix(root).ok()?);
    let files = |keys: &[&str]| {
        keys.iter()
            .flat_map(|k| items(&pkg[*k]))
            .filter_map(Value::as_str)
            .filter(|name| name.ends_with(".go") && !name.contains(['/', '\\']))
            .map(|name| joined(&dir, name))
            .collect::<Vec<_>>()
    };
    let name = string(&pkg["Name"]).to_owned();
    let mut active = files(&["GoFiles", "CgoFiles"]);
    let main = name == "main" && !active.is_empty();
    active.extend(files(&["TestGoFiles", "XTestGoFiles"]));
    let ignored = files(&["IgnoredGoFiles"]);
    if active.is_empty() && ignored.is_empty() {
        return None;
    }
    Some(Package {
        dir,
        name,
        main,
        files: active,
        ignored,
        import: string(&pkg["ImportPath"]).to_owned(),
    })
}

fn location(base: &Path, cwd: &Path, pos: &str) -> Option<(String, usize, usize)> {
    let mut parts = pos.rsplitn(3, ':');
    let column = parts.next()?.parse().ok()?;
    let line = parts.next()?.parse().ok()?;
    let file = cwd.join(parts.next()?).canonicalize().ok()?;
    Some((relative(file.strip_prefix(base).ok()?), line, column))
}

impl Module {
    fn problem(&self, base: &Path, pos: &str, message: &str) -> Problem {
        let cwd = base.join(&self.dir);
        let (path, line, column) = location(base, &cwd, pos).unwrap_or_else(|| {
            let path = if self.has_mod {
                joined(&self.dir, "go.mod")
            } else {
                self.packages
                    .iter()
                    .flat_map(|p| &p.files)
                    .next()
                    .cloned()
                    .unwrap_or_default()
            };
            // A failed download has no import position. Locate the module
            // path reported by Go in the corresponding require directive.
            let mut line = 1;
            let mut column = 1;
            if self.has_mod {
                if let Ok(text) = fs::read_to_string(cwd.join("go.mod")) {
                    for (i, row) in text.lines().enumerate() {
                        let mut fields = row.split_whitespace();
                        let Some(mut path) = fields.next() else {
                            continue;
                        };
                        if path == "require" {
                            path = fields.next().unwrap_or_default()
                        }
                        if !path.is_empty() && path != "//" && message.contains(&format!("{path}@"))
                        {
                            line = i + 1;
                            column = row.find(path).unwrap_or_default() + 1;
                            break;
                        }
                    }
                }
            }
            (path, line, column)
        });
        Problem {
            path,
            line,
            column,
            message: Redactor::default().clean(message.trim()),
        }
    }

    fn list(&mut self, base: &Path, dirs: &[String], job: &Job) -> Result<Vec<Problem>, String> {
        if dirs.is_empty() {
            return Ok(vec![]);
        }
        let cwd = base.join(&self.dir);
        let vendor_root = if self.work.is_empty() {
            cwd.as_path()
        } else {
            Path::new(&self.work).parent().unwrap_or(&cwd)
        }
        .join("vendor");
        let mut cmd = self.runtime.command(&cwd);
        cmd.args(["list", "-e", "-deps", "-test"]);
        // Go 1.19+ supports selecting fields. Exclude standard library imports
        // and embed assets from the buffer but include test-only dependencies.
        let minor = self
            .version
            .strip_prefix("go1.")
            .and_then(|s| s.split('.').next()?.parse::<u32>().ok());
        if minor.is_some_and(|m| m < 19) {
            cmd.arg("-json");
        } else {
            cmd.arg("-json=ImportPath,Name,Dir,Module,DepOnly,ForTest,GoFiles,CgoFiles,TestGoFiles,XTestGoFiles,IgnoredGoFiles,Error,DepsErrors");
        }
        // Explicit directories include packages with *only* inactive files.
        // Bound argv for very large projects and let Go expand ./... instead.
        if dirs.iter().map(|d| d.len() + 4).sum::<usize>() > 24_000 {
            cmd.arg("./...");
        } else {
            for d in dirs {
                let rel = Path::new(d)
                    .strip_prefix(&self.dir)
                    .map_err(|_| tr("file.invalidPath"))?;
                cmd.arg(Path::new(".").join(rel));
            }
        }
        let bytes = output(&mut cmd, job)?;
        let mut dependencies = BTreeMap::new();
        let mut packages = BTreeMap::new();
        let mut problems = vec![];
        for record in serde_json::Deserializer::from_slice(&bytes).into_iter::<Value>() {
            let pkg = record.map_err(|_| tr("go.invalidMetadata"))?;
            if pkg["ForTest"].is_string() {
                continue;
            }
            if pkg["DepOnly"] == true {
                if pkg["Module"]["Path"] != self.path {
                    if let Some(d) = dependency(&pkg, &vendor_root) {
                        self.vendor |= d.vendor;
                        dependencies.insert(d.path.clone(), d);
                    }
                }
                continue;
            }
            if let Some(p) = package(&pkg, base) {
                packages.insert(p.dir.clone(), p);
            }
            // Syntax/semantic errors in edited files belong to gopls. Take only
            // dependency errors, with positions as reported by the Go loader.
            for issue in items(&pkg["DepsErrors"]) {
                let message = string(&issue["Err"]);
                if !message.is_empty() && !message.contains("import cycle") {
                    problems.push(self.problem(base, string(&issue["Pos"]), message));
                }
            }
        }
        self.packages = packages.into_values().collect();
        self.dependencies = dependencies.into_values().collect();
        Ok(problems)
    }
}

struct Resolver<'a> {
    base: &'a Path,
    app: &'a Path,
    cfg: &'a Config,
    sdk: sdk::Sdk,
    job: &'a Job,
    workspaces: HashMap<String, Value>,
}

impl Resolver<'_> {
    fn resolve_module(&mut self, m: &mut Module, dirs: &[String]) -> Result<Vec<Problem>, String> {
        let cwd = self.base.join(&m.dir);
        let resolve = |cfg: &Config| sdk::resolve_runtime(self.app, cfg, &cwd, &self.sdk, self.job);
        let mut rt = resolve(self.cfg)?;
        if !m.has_mod {
            rt.env.insert("GO111MODULE".into(), "off".into());
            rt.env.insert("GOWORK".into(), "off".into());
            rt.effective.insert("GOWORK".into(), "off".into());
        } else if let Some(work) = rt
            .effective
            .get("GOWORK")
            .filter(|s| !s.is_empty() && *s != "off")
        {
            let document = if let Some(doc) = self.workspaces.get(work) {
                doc
            } else {
                let mut doc = directives(&rt, &cwd, "work", self.job)?;
                // Go 1.26 validates toolchain but omits it from work edit
                // -json. Read this display label only after validation. Go
                // env, never this label, determines the executable.
                if doc["Toolchain"].is_null() {
                    if let Ok(text) = fs::read_to_string(work) {
                        if let Some(version) = text.lines().find_map(|line| {
                            let mut fields = line.split_whitespace();
                            match (fields.next(), fields.next()) {
                                (Some("toolchain"), Some(name)) => Some(name),
                                _ => None,
                            }
                        }) {
                            doc["Toolchain"] = Value::String(version.into());
                        }
                    }
                }
                self.workspaces.entry(work.clone()).or_insert(doc)
            };
            let parent = Path::new(work).parent().ok_or(tr("file.invalidPath"))?;
            let uses = items(&document["Use"])
                .map(|u| {
                    let path = parent.join(string(&u["DiskPath"]));
                    path.canonicalize().unwrap_or(path)
                })
                .collect::<Vec<_>>();
            if uses.contains(&cwd) {
                m.work = work.clone();
                m.work_uses = uses
                    .iter()
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect();
                m.work_replacements = items(&document["Replace"])
                    .map(|r| format!("{} => {}", versioned(&r["Old"]), versioned(&r["New"])))
                    .collect();
                m.toolchain = string(&document["Toolchain"]).to_owned();
            } else {
                // A sibling module outside `use` must be queried independently.
                let mut config = self.cfg.clone();
                config.env.insert("GOWORK".into(), "off".into());
                rt = resolve(&config)?;
            }
        }
        m.version = rt.version.clone();
        m.env = rt.effective.clone();
        m.runtime = rt;
        let mut requires = vec![];
        if m.has_mod {
            let doc = directives(&m.runtime, &cwd, "mod", self.job)?;
            m.path = string(&doc["Module"]["Path"]).to_owned();
            m.go_version = string(&doc["Go"]).to_owned();
            if m.toolchain.is_empty() {
                m.toolchain = string(&doc["Toolchain"]).to_owned()
            }
            requires = items(&doc["Require"])
                .filter_map(|r| r["Path"].as_str().map(str::to_owned))
                .collect();
        }
        let mut problems = m.list(self.base, dirs, self.job)?;
        let resolved: BTreeSet<_> = m.dependencies.iter().map(|d| &d.path).collect();
        requires.retain(|req| !resolved.contains(req));
        if self.cfg.auto_download && !requires.is_empty() && !m.vendor {
            // Never fetch replacements from the network for vendored projects.
            // The Go command determines whether the vendor tree is active,
            // including GOFLAGS overrides and workspace-level vendor rules.
            let vendor = if m.work.is_empty() {
                cwd.as_path()
            } else {
                Path::new(&m.work).parent().unwrap_or(&cwd)
            }
            .join("vendor");
            if vendor.is_dir() {
                let probe = self.job.output(
                    m.runtime
                        .command(&cwd)
                        .args(["list", "-m", "-e", "all"])
                        .env("GOPROXY", "off")
                        .env("GONOPROXY", "none"),
                    None,
                )?;
                m.vendor = String::from_utf8_lossy(&probe.stderr).contains("vendor");
                if m.vendor {
                    return Ok(problems);
                }
            }
            // Unused require directives can refer to an already cached module,
            // a workspace member or a local replacement. Ask Go offline before
            // attempting a download. Missing checksums still need repair.
            let mut present = BTreeSet::new();
            for chunk in requires.chunks(100) {
                let mut cmd = m.runtime.command(&cwd);
                cmd.env("GOPROXY", "off")
                    .env("GONOPROXY", "none")
                    .args(["list", "-m", "-e", "-json", "--"])
                    .args(chunk);
                if let Ok(bytes) = output(&mut cmd, self.job) {
                    for v in serde_json::Deserializer::from_slice(&bytes)
                        .into_iter::<Value>()
                        .flatten()
                    {
                        let local = v["Main"] == true
                            || v["Replace"].is_object() && v["Replace"]["Version"].is_null();
                        let cached = problems.is_empty()
                            && v["Dir"].as_str().is_some_and(|dir| Path::new(dir).is_dir());
                        if local || cached {
                            present.insert(string(&v["Path"]).to_owned());
                        }
                    }
                }
            }
            requires.retain(|path| !present.contains(path));
            if requires.is_empty() {
                return Ok(problems);
            }
            self.job.append(format!("go mod download · {}", m.path));
            // With no arguments newer Go releases may write just go.mod
            // checksums. Named modules add the source zip sums used by
            // readonly go list without running go get or modifying versions.
            let result = requires.chunks(100).try_for_each(|chunk| {
                output(
                    m.runtime
                        .command(&cwd)
                        .args(["mod", "download", "--"])
                        .args(chunk),
                    self.job,
                )
                .map(|_| ())
            });
            match result {
                Ok(_) if !problems.is_empty() => problems = m.list(self.base, dirs, self.job)?,
                Ok(_) => (),
                Err(error) => {
                    self.job.append(error.clone());
                    if problems.is_empty() {
                        problems.push(m.problem(self.base, "", &error))
                    }
                }
            }
        }
        Ok(problems)
    }
}

pub fn resolve(root: &Root, dir: &Path, cfg: &Config, job: &Job) -> Result<Model, String> {
    sdk::validate(cfg)?;
    let base = root.directory()?;
    let mut mods = BTreeMap::<String, Vec<String>>::new();
    let mut sources = BTreeSet::new();
    walk(root, cfg, |path, folder, entry| {
        if folder {
            return;
        }
        let path = path.replace('\\', "/");
        let dir = super::relative_dir(&path);
        if entry.file_name() == "go.mod" {
            mods.entry(dir.to_owned()).or_default();
        } else if path.ends_with(".go") {
            sources.insert(dir.to_owned());
        }
    })?;
    let mut loose = Vec::new();
    for pkg in sources {
        let parent = Path::new(&pkg)
            .ancestors()
            .find_map(|p| mods.contains_key(p.to_str()?).then(|| relative(p)));
        if let Some(module) = parent {
            mods.get_mut(&module).unwrap().push(pkg);
        } else {
            loose.push(pkg);
        }
    }
    let mut model = Model::default();
    if mods.is_empty() && loose.is_empty() {
        return Ok(model);
    }
    let mut resolver = Resolver {
        base,
        app: dir,
        cfg,
        sdk: sdk::selected(dir, cfg)?,
        job,
        workspaces: HashMap::new(),
    };
    let targets = mods
        .into_iter()
        .map(|(dir, pkgs)| (dir, pkgs, true))
        .chain(loose.into_iter().map(|dir| (dir.clone(), vec![dir], false)));
    for (dir, pkgs, has_mod) in targets {
        if job.stopped() {
            break;
        }
        let mut module = Module {
            dir,
            has_mod,
            ..Module::default()
        };
        match resolver.resolve_module(&mut module, &pkgs) {
            Ok(errors) => model.problems.extend(errors),
            Err(error) => {
                let problem = module.problem(base, "", &error);
                job.append(problem.message.clone());
                model.problems.push(problem)
            }
        }
        model.modules.push(module);
    }
    model.problems.sort_by(|a, b| {
        (&a.path, a.line, a.column, &a.message).cmp(&(&b.path, b.line, b.column, &b.message))
    });
    model.problems.dedup_by(|a, b| {
        a.path == b.path && a.line == b.line && a.column == b.column && a.message == b.message
    });
    Ok(model)
}
