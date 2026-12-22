//! Trusted workspace entry point. Disk discovery never executes a project tool.
mod library;
mod lsp;
mod model;
mod sdk;
mod tools;

use crate::{download, i18n::tr, job::Job, project::Root};
use model::{Model, Module};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{hash_map::DefaultHasher, BTreeMap},
    fs,
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::SystemTime,
};

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct RunConfig {
    pub cwd: String,
    pub tool_args: String,
    pub args: String,
    pub env: String,
    pub output: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Config {
    pub sdk: String,
    pub env: BTreeMap<String, String>,
    pub tags: String,
    pub auto_download: bool,
    pub format_on_save: bool,
    pub imports_on_save: bool,
    pub run: RunConfig,
}
impl Default for Config {
    fn default() -> Self {
        Self {
            sdk: String::new(),
            env: BTreeMap::new(),
            tags: String::new(),
            auto_download: true,
            format_on_save: true,
            imports_on_save: true,
            run: RunConfig::default(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Default)]
pub struct Problem {
    pub path: String,
    pub line: usize,
    pub column: usize,
    pub message: String,
}

impl Model {
    pub fn owner(&self, path: &str) -> Option<&Module> {
        self.modules
            .iter()
            .filter(|m| {
                m.dir.is_empty()
                    || path == m.dir
                    || path
                        .strip_prefix(&m.dir)
                        .is_some_and(|s| s.starts_with('/'))
            })
            .max_by_key(|m| m.dir.len())
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Request {
    Probe,
    Trust,
    Revoke,
    Settings,
    Sdk,
    Configure {
        config: Config,
    },
    Install {
        tool: String,
        #[serde(default)]
        version: String,
    },
    Sync,
    Run {
        action: String,
        path: String,
        #[serde(default)]
        args: String,
    },
    Format {
        path: String,
        text: String,
        #[serde(default)]
        imports: bool,
        #[serde(default)]
        manual: bool,
    },
    Query {
        query: lsp::Query,
    },
    Logs,
    Stop,
    Close,
}

type Stamp = Option<(SystemTime, u64)>;
fn metadata(p: &Path) -> Stamp {
    let m = p.symlink_metadata().ok()?;
    Some((m.modified().ok()?, m.len()))
}

#[derive(Default)]
struct Watch {
    // Only enumerate the tree when a directory changes. Polling metadata never
    // reads dependency source trees or starts go list.
    config: Stamp,
    dirs: Vec<(PathBuf, Stamp)>,
    inputs: Vec<PathBuf>,
    modules: Vec<String>,
    works: Vec<String>,
    sources: Vec<String>,
}

fn relative_dir(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}
fn vendor(path: &str) -> bool {
    path.split('/').any(|s| s == "vendor")
}

impl Watch {
    fn probe(
        &mut self,
        root: &Root,
        config: &Path,
        trusted: bool,
        model: &Model,
    ) -> Result<Value, String> {
        let base = root.directory()?;
        if self.config != metadata(config)
            || self.dirs.is_empty()
            || self.dirs.iter().any(|(p, last)| *last != metadata(p))
        {
            let mut next = Self::default();
            next.dirs.push((base.to_owned(), metadata(base)));
            next.config = metadata(config);
            model::walk(root, &load(config)?, |path, folder, entry| {
                let path = path.replace('\\', "/");
                if vendor(&path) {
                    if folder {
                        next.inputs.push(entry.path().join("modules.txt"));
                    }
                    return;
                }
                if folder {
                    next.dirs.push((entry.path(), metadata(&entry.path())));
                } else if path.ends_with(".go") {
                    next.sources.push(path);
                } else {
                    match path.rsplit('/').next() {
                        Some("go.mod") => next.modules.push(relative_dir(&path).to_owned()),
                        Some("go.work") => next.works.push(path),
                        Some("go.sum" | "go.work.sum") => {}
                        _ => return,
                    }
                    next.inputs.push(entry.path());
                }
            })?;
            next.inputs.sort();
            next.modules.sort();
            next.works.sort();
            next.sources.sort();
            *self = next;
        }
        let mut hash = DefaultHasher::new();
        self.sources.hash(&mut hash);
        for module in &model.modules {
            if !module.work.is_empty() {
                metadata(Path::new(&module.work)).hash(&mut hash)
            }
        }
        for p in self.inputs.iter().map(PathBuf::as_path).chain([config]) {
            p.hash(&mut hash);
            metadata(p).hash(&mut hash);
        }
        Ok(
            json!({"stamp":format!("{:016x}",hash.finish()),"modules":self.modules,"works":self.works,"files":!self.sources.is_empty(),"trusted":trusted}),
        )
    }
}

#[derive(Default)]
struct State {
    id: u64,
    model: Arc<Model>,
    job: Option<Arc<Job>>,
    watch: Arc<Mutex<Watch>>,
    lsp: Arc<lsp::Lsp>,
}
#[derive(Default)]
pub struct Service(Mutex<State>);

fn load(path: &Path) -> Result<Config, String> {
    if !path.exists() {
        return Ok(Config::default());
    }
    let config: Config = serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    sdk::validate(&config)?;
    Ok(config)
}

impl Service {
    pub fn reset(&self, id: u64) {
        let old = std::mem::replace(
            &mut *self.0.lock().unwrap(),
            State {
                id,
                ..State::default()
            },
        );
        if let Some(job) = old.job {
            job.stop()
        }
        old.lsp.reset();
    }

    pub fn action(
        &self,
        root: &Root,
        dir: &Path,
        request: Request,
        confirm: impl FnOnce() -> bool,
    ) -> Result<Value, String> {
        let base = root.directory()?;
        let home = dir
            .join("go-projects")
            .join(download::hash(base.to_string_lossy().as_bytes()));
        let path = home.join("settings.json");
        let trust = home.join("trusted");
        let (model, lsp) = {
            let state = self.0.lock().unwrap();
            if state.id != root.id {
                return Err(tr("project.changed").into());
            }
            let model = state.model.clone();
            match request {
                Request::Probe => {
                    let watch = state.watch.clone();
                    drop(state);
                    return watch
                        .lock()
                        .unwrap()
                        .probe(root, &path, trust.is_file(), &model);
                }
                Request::Stop => {
                    if let Some(job) = &state.job {
                        job.stop()
                    }
                    return Ok(Value::Null);
                }
                Request::Logs => {
                    return Ok(json!(state
                        .job
                        .as_ref()
                        .map(|j| j.drain())
                        .unwrap_or_default()))
                }
                _ => (),
            }
            (model, state.lsp.clone())
        };
        match request {
            Request::Trust => {
                if !confirm() {
                    return Ok(json!(false));
                }
                // A project can be replaced while its confirmation sheet is open.
                if self.0.lock().unwrap().id != root.id {
                    return Err(tr("project.changed").into());
                }
                fs::create_dir_all(&home)
                    .and_then(|_| fs::write(&trust, []))
                    .map_err(|e| e.to_string())?;
                return Ok(json!(true));
            }
            Request::Revoke | Request::Close => {
                if matches!(request, Request::Revoke) && trust.exists() {
                    fs::remove_file(&trust).map_err(|e| e.to_string())?
                }
                let mut state = self.0.lock().unwrap();
                if state.id == root.id {
                    if let Some(job) = &state.job {
                        job.stop()
                    }
                    state.model = Arc::default();
                    state.lsp = Arc::default();
                }
                drop(state);
                lsp.reset();
                return Ok(Value::Null);
            }
            Request::Configure { config } => {
                sdk::validate(&config)?;
                fs::create_dir_all(&home).map_err(|e| e.to_string())?;
                let f = tempfile::NamedTempFile::new_in(&home).map_err(|e| e.to_string())?;
                serde_json::to_writer(&f, &config).map_err(|e| e.to_string())?;
                f.persist(&path).map_err(|e| e.to_string())?;
                return Ok(json!(config));
            }
            Request::Settings => return Ok(json!(load(&path)?)),
            Request::Sdk => return Ok(json!(sdk::status(dir, &load(&path)?)?)),
            Request::Format {
                path: ref file,
                ref text,
                imports,
                manual: false,
            } => {
                return tools::format(
                    root,
                    dir,
                    &load(&path)?,
                    &model,
                    (file, text),
                    imports && trust.is_file(),
                    &Job::default(),
                )
            }
            _ => (),
        }
        if !trust.is_file() && !matches!(request, Request::Install { .. }) {
            return Err(tr("go.untrusted").into());
        }
        if let Request::Query { query } = request {
            return lsp.query(root, dir, &model, query);
        }
        let config = load(&path)?;
        let job = Arc::new(Job::default());
        {
            let mut state = self.0.lock().unwrap();
            if state.id != root.id {
                return Err(tr("project.changed").into());
            }
            if state.job.is_some() {
                return Err(tr("go.busy").into());
            }
            state.job = Some(job.clone());
        }
        let result = (|| match request {
            Request::Sync => {
                let next = Arc::new(model::resolve(root, dir, &config, &job)?);
                if job.stopped() {
                    return Ok(Value::Null);
                }
                lsp.reset();
                let mut state = self.0.lock().unwrap();
                if !job.stopped() && state.id == root.id && Arc::ptr_eq(&state.lsp, &lsp) {
                    state.model = next.clone();
                }
                drop(state);
                Ok(
                    json!({"status":if next.problems.is_empty(){"success"}else{"failed"},"model":&*next}),
                )
            }
            Request::Install { tool, version } => {
                sdk::install(dir, &config, &tool, &version, &job)?;
                Ok(json!({"status":"success"}))
            }
            Request::Format {
                path,
                text,
                imports,
                ..
            } => tools::format(root, dir, &config, &model, (&path, &text), imports, &job),
            Request::Run { action, path, args } => {
                tools::run(root, dir, &config, &model, &job, &action, &path, &args)
            }
            _ => Err(tr("go.invalid").into()),
        })();
        let mut state = self.0.lock().unwrap();
        if state.job.as_ref().is_some_and(|j| Arc::ptr_eq(j, &job)) {
            state.job = None
        } else {
            return Err(tr("project.changed").into());
        }
        drop(state);
        let mut response = if job.stopped() {
            json!({"status":"cancelled"})
        } else {
            result?
        };
        response["log"] = json!(job.drain());
        Ok(response)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancelled_or_stale_confirmation_does_not_trust_a_project() {
        let workspace = tempfile::tempdir().unwrap();
        let config = tempfile::tempdir().unwrap();
        let root = Root::new(workspace.path().to_owned(), false).unwrap();
        let next = Root::new(config.path().to_owned(), false).unwrap();
        let service = Service::default();
        service.reset(root.id);

        let rejected = service.action(&root, config.path(), Request::Trust, || false);
        assert_eq!(rejected.unwrap(), json!(false));
        assert!(service
            .action(&root, config.path(), Request::Trust, || {
                service.reset(next.id);
                true
            })
            .is_err());
        assert_eq!(fs::read_dir(config.path()).unwrap().count(), 0);
    }
}
