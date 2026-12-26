// Workspace-scoped Maven integration. Never accept a classpath, wrapper command,
// project directory or a trust decision from a project file.
mod gradle;
mod runtime;

use crate::job::{Job, Redactor};
use crate::{download, i18n::tr, java_settings, project::Root};
use runtime::Runtime;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{hash_map::DefaultHasher, HashSet},
    fs,
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, MutexGuard},
};

#[derive(Deserialize, Serialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    home: PathBuf,
    settings: PathBuf,
    repository: PathBuf,
    profiles: String,
    jdk: Option<PathBuf>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Request {
    Probe,
    Gradle { options: gradle::Options },
    ClearGradle,
    Detect,
    Trust,
    Revoke,
    Sync,
    Sources,
    Run { pom: String, goals: String },
    Stop,
    Logs,
    Settings,
    Configure { config: Config },
}

#[derive(Deserialize, Serialize, Clone)]
pub struct Dependency {
    pub id: String,
    pub version: String,
    pub scope: String,
    pub binary: Option<PathBuf>,
    pub source: Option<PathBuf>,
    pub module: Option<String>,
    pub classifier: String,
    depth: usize,
}
#[derive(Deserialize, Serialize, Clone)]
pub struct Module {
    pub pom: String,
    pub sources: Vec<PathBuf>,
    pub tests: Vec<PathBuf>,
    pub release: Option<String>,
    pub dependencies: Vec<Dependency>,
    children: Vec<String>,
    #[serde(flatten)]
    metadata: serde_json::Map<String, Value>,
}
#[derive(Deserialize, Serialize, Clone)]
pub struct Build {
    #[serde(default)]
    root: String,
    pub modules: Vec<Module>,
    #[serde(skip_serializing)]
    watch: Vec<PathBuf>,
    problems: Vec<Value>,
    #[serde(flatten)]
    metadata: serde_json::Map<String, Value>,
}
#[derive(Default, Serialize, Clone)]
pub struct Model {
    pub projects: Vec<Build>,
}
impl Model {
    pub fn modules(&self) -> impl Iterator<Item = &Module> {
        self.projects.iter().flat_map(|b| &b.modules)
    }
    pub fn owner(&self, file: &str) -> Option<&Module> {
        self.modules()
            .filter(|m| {
                file.starts_with(
                    m.pom
                        .rsplit_once('/')
                        .map_or("", |(dir, _)| &m.pom[..dir.len() + 1]),
                )
            })
            .max_by_key(|m| m.pom.len())
    }
}

#[derive(Default)]
struct State {
    id: u64,
    model: Arc<Model>,
    gradle: Arc<Model>,
    job: Option<Arc<Job>>,
}
#[derive(Default)]
pub struct Service(Mutex<State>);

fn trust_file(dir: &Path, root: &Path) -> PathBuf {
    dir.join("trusted")
        .join(download::hash(root.to_string_lossy().as_bytes()))
}
fn config_file(dir: &Path) -> PathBuf {
    dir.join("maven.json")
}

pub fn preferences(dir: &Path, request: Request) -> Result<Value, String> {
    if matches!(request, Request::Detect) {
        return Ok(runtime::detect(dir, &Config::default()));
    }
    let path = config_file(dir);
    if let Request::Configure { config } = request {
        for p in [&config.home, &config.settings, &config.repository] {
            if !p.as_os_str().is_empty() && !p.is_absolute() {
                return Err(tr("maven.absolute").into());
            }
        }
        if config.profiles.contains(['\r', '\n']) {
            return Err(tr("maven.arguments").into());
        }
        java_settings::runner(dir, config.jdk.as_deref())?;
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        serde_json::to_writer(&temp, &config).map_err(|e| e.to_string())?;
        temp.persist(&path).map_err(|e| e.to_string())?;
    }
    Ok(json!(config(dir)?))
}
fn config(dir: &Path) -> Result<Config, String> {
    let path = config_file(dir);
    if !path.exists() {
        return Ok(Config::default());
    }
    serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

fn fingerprint(root: &Root, dir: &Path, model: &Model, poms: &[String]) -> Result<String, String> {
    let mut hash = DefaultHasher::new();
    let mut paths = vec![config_file(dir), dir.join("java-settings.json")];
    if let Some(home) = std::env::home_dir() {
        paths.push(home.join(".m2/settings.xml"));
    }
    paths.push(config(dir)?.settings);
    for pom in poms {
        let path = root.resolve(pom)?;
        let base = path.parent().unwrap();
        for name in [
            "pom.xml",
            ".mvn/maven.config",
            ".mvn/jvm.config",
            ".mvn/extensions.xml",
            ".mvn/wrapper/maven-wrapper.properties",
            "mvnw",
            "mvnw.cmd",
            "settings.xml",
        ] {
            paths.push(base.join(name));
        }
    }
    for b in &model.projects {
        paths.extend(b.watch.iter().cloned());
    }
    paths.sort();
    paths.dedup();
    for file in paths {
        file.hash(&mut hash);
        if let Ok(meta) = file.metadata() {
            meta.len().hash(&mut hash);
            meta.modified().ok().hash(&mut hash);
        }
    }
    Ok(format!("{:016x}", hash.finish()))
}

fn relative(root: &Path, f: &str) -> Option<String> {
    let path = Path::new(f);
    path.strip_prefix(root)
        .ok()?
        .to_str()
        .map(|p| p.replace('\\', "/"))
}

impl Build {
    fn import(
        root: &Root,
        pom: &str,
        cache: &Path,
        runtime: &Runtime,
        job: &Job,
        retry_sources: bool,
    ) -> Result<Self, String> {
        let base = root.directory()?;
        let tmp = tempfile::tempdir().map_err(|e| e.to_string())?;
        let output = tmp.path().join("model.json");
        let mut cmd = runtime.importer(cache, job, &output)?;
        if retry_sources {
            cmd.arg("-U");
        }
        let log = job.capture(&mut cmd)?;
        if !output.is_file() {
            let problems = xml_errors(base, pom, &log);
            return Ok(Self {
                root: pom.into(),
                modules: vec![],
                watch: vec![],
                problems,
                metadata: Default::default(),
            });
        }
        let bytes = fs::read(output).map_err(|e| e.to_string())?;
        let mut build: Build = serde_json::from_slice(&bytes).map_err(|_| tr("maven.extension"))?;
        build.root = pom.to_owned();
        build.modules.retain_mut(|m| {
            let Some(path) = relative(base, &m.pom) else {
                return false;
            };
            if root.resolve(&path).is_err() {
                return false;
            }
            m.pom = path;
            m.children = m
                .children
                .iter()
                .filter_map(|c| relative(base, c))
                .collect();
            for d in &mut m.dependencies {
                d.module = d.module.as_deref().and_then(|p| relative(base, p));
            }
            true
        });
        for issue in &mut build.problems {
            let path = issue["pom"]
                .as_str()
                .and_then(|p| relative(base, p))
                .unwrap_or_else(|| pom.to_string());
            issue["pom"] = json!(path);
        }
        Ok(build)
    }
}

// Fatal model errors happen before afterProjectsRead. Maven's CLI supplies the
// file/line/column even when it cannot produce a MavenProject (parent, BOM, syntax).
fn xml_errors(base: &Path, pom: &str, log: &str) -> Vec<Value> {
    static LOCATION: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"line (\d+), column (\d+)").unwrap());
    let mut path = pom.to_owned();
    let mut result = vec![];
    for line in log
        .lines()
        .filter(|s| s.contains("[ERROR]") || s.contains("[FATAL]"))
    {
        if let Some((_, s)) = line.split_once(&base.to_string_lossy()[..]) {
            if let Some((relative, _)) = s.split_once("pom.xml") {
                path = format!(
                    "{}pom.xml",
                    relative.trim_start_matches(['/', '\\']).replace('\\', "/")
                );
            }
        }
        if let Some(m) = LOCATION.captures(line) {
            let kind = if line.contains("parent POM") {
                "parent"
            } else if line.contains("import POM") {
                "BOM"
            } else {
                "pom.xml"
            };
            let line = m[1].parse::<usize>().unwrap_or(1);
            let column = m[2].parse::<usize>().unwrap_or(1);
            let issue = json!({"pom":path,"line":line,"column":column,"id":kind,"kind":kind});
            if !result.contains(&issue) {
                result.push(issue);
            }
        }
    }
    if result.is_empty() {
        result.push(json!({"pom":pom,"line":1,"column":1,"kind":"model","id":"Maven"}));
    }
    result
}

impl State {
    fn reset(&mut self, id: u64) {
        if let Some(job) = self.job.take() {
            job.stop();
        }
        *self = State {
            id,
            ..Default::default()
        };
    }
}

impl Service {
    pub fn reset(&self, id: u64) {
        self.0.lock().unwrap().reset(id);
    }
    fn current(&self, id: u64) -> Result<MutexGuard<'_, State>, String> {
        let state = self.0.lock().unwrap();
        if state.id != id {
            return Err(tr("project.changed").into());
        }
        Ok(state)
    }
    pub fn model(&self, id: u64) -> Arc<Model> {
        let state = self.0.lock().unwrap();
        if state.id == id {
            state.model.clone()
        } else {
            Arc::default()
        }
    }

    pub fn action(
        &self,
        root: &Root,
        dir: &Path,
        request: Request,
        confirm: impl FnOnce() -> bool,
    ) -> Result<Value, String> {
        let base = root.directory()?;
        let trusted = trust_file(dir, base);
        let model = self.model(root.id);
        match request {
            Request::Gradle { options } => return self.import_gradle(root, dir, options, confirm),
            Request::ClearGradle => {
                self.current(root.id)?.gradle = Arc::default();
                return Ok(Value::Null);
            }
            Request::Probe => {
                let poms = root.poms()?;
                let wrappers: Vec<_> = poms
                    .iter()
                    .filter(|pom| base.join(pom).parent().is_some_and(runtime::has_wrapper))
                    .collect();
                let installation = if poms.is_empty() {
                    None
                } else {
                    Some(runtime::detect(dir, &config(dir)?))
                };
                return Ok(json!({
                    "trusted": trusted.is_file(), "poms": poms, "wrappers": wrappers,
                    "installation": installation, "stamp": fingerprint(root,dir,&model,&poms)?
                }));
            }
            Request::Trust => {
                if confirm() {
                    // Never block a project switch on the native dialog. Recheck
                    // the project and keep it current through the trust write.
                    let _current = self.current(root.id)?;
                    fs::create_dir_all(trusted.parent().unwrap()).map_err(|e| e.to_string())?;
                    fs::write(&trusted, []).map_err(|e| e.to_string())?;
                }
                return Ok(json!(trusted.is_file()));
            }
            Request::Revoke => {
                let mut state = self.current(root.id)?;
                if trusted.exists() {
                    fs::remove_file(trusted).map_err(|e| e.to_string())?;
                }
                state.reset(root.id);
                return Ok(Value::Null);
            }
            Request::Stop | Request::Logs => {
                let state = self.0.lock().unwrap();
                if state.id == root.id {
                    if let Some(job) = &state.job {
                        if matches!(request, Request::Stop) {
                            job.stop();
                        } else {
                            return Ok(json!(job.drain()));
                        }
                    }
                }
                return Ok(json!([]));
            }
            Request::Settings | Request::Detect | Request::Configure { .. } => {
                return preferences(dir, request)
            }
            _ => (),
        }
        let job = Arc::new(Job::default());
        {
            let mut state = self.current(root.id)?;
            if !trusted.is_file() {
                return Err(tr("maven.untrusted").into());
            }
            if state.job.is_some() {
                return Err(tr("maven.busy").into());
            }
            state.job = Some(job.clone());
        }
        let sync = matches!(request, Request::Sync | Request::Sources);
        let stamp = || root.poms().and_then(|p| fingerprint(root, dir, &model, &p));
        let before = sync.then(stamp);
        let result = self.execute(root, dir, request, &model, &job);
        // Compare using the same watch list before/after the slow import. The
        // new parent/settings paths must not themselves cause a reimport loop.
        let changed = sync && before != Some(stamp());
        let mut state = self.0.lock().unwrap();
        if !state
            .job
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(&job, current))
        {
            return Err(tr("project.changed").into());
        }
        state.job = None;
        if job.stopped() {
            return Ok(json!({"status":"cancelled","log":job.drain()}));
        }
        let (ok, next) = result?;
        if let Some(next) = next {
            state.model = Arc::new(next);
            return Ok(
                json!({"status":if ok{"success"}else{"failed"},"log":job.drain(),"model":&*state.model,"changed":changed}),
            );
        }
        Ok(json!({"status":if ok{"success"}else{"failed"},"log":job.drain()}))
    }

    fn execute(
        &self,
        root: &Root,
        dir: &Path,
        request: Request,
        model: &Model,
        job: &Job,
    ) -> Result<(bool, Option<Model>), String> {
        let cfg = config(dir)?;
        let jdk = java_settings::runner(dir, cfg.jdk.as_deref())?;
        let cache = dir.join("tools");
        if let Request::Run { pom, goals } = request {
            let build = model
                .projects
                .iter()
                .find(|p| p.root == pom || p.modules.iter().any(|m| m.pom == pom))
                .ok_or(tr("maven.reload"))?;
            let path = root.resolve(&build.root)?;
            let base = path.parent().unwrap();
            let rt = Runtime::new(base, &cache, &jdk, &cfg)?;
            let args = shlex::split(&goals)
                .filter(|v| !v.is_empty() && v.len() <= 256)
                .ok_or(tr("maven.arguments"))?;
            if args.iter().any(|s| {
                s.contains(['\n', '\r', '\0'])
                    || s == "-X"
                    || s == "--debug"
                    || (cfg!(windows) && s.contains(['&', '|', '<', '>', '^', '%', '!', '"']))
            }) {
                return Err(tr("maven.arguments").into());
            }
            let mut cmd = rt.command();
            if build.root != pom {
                let child = root.resolve(&pom)?;
                let module = child.parent().unwrap();
                if let Ok(relative) = module.strip_prefix(base) {
                    cmd.arg("-pl").arg(relative);
                } else {
                    cmd.arg("-f").arg(child);
                }
            }
            let mut redact = Redactor::default();
            for key in ["settings", "globalSettings"] {
                if let Some(path) = build.metadata.get(key).and_then(|v| v.as_str()) {
                    redact.settings(Path::new(path));
                }
            }
            redact.settings(&cfg.settings);
            if let Some(home) = std::env::home_dir() {
                redact.settings(&home.join(".m2/settings.xml"));
            }
            for pair in args.windows(2) {
                if matches!(
                    pair[0].as_str(),
                    "-s" | "-gs" | "--settings" | "--global-settings"
                ) {
                    redact.settings(&base.join(&pair[1]));
                }
            }
            let (ok, _) = job.run(cmd.args(args), Some(&redact))?;
            return Ok((ok, None));
        }
        let retry_sources = matches!(request, Request::Sources);
        let mut next = Model::default();
        let mut covered = HashSet::new();
        for pom in root.poms()? {
            if covered.contains(&pom) {
                continue;
            }
            let path = root.resolve(&pom)?;
            if job.stopped() {
                return Err(tr("maven.cancelled").into());
            }
            job.append(format!("↻ {pom}"));
            let build = Runtime::new(path.parent().unwrap(), &cache, &jdk, &cfg)
                .and_then(|rt| Build::import(root, &pom, &cache, &rt, job, retry_sources))
                .unwrap_or_else(|error| {
                    job.append(error);
                    Build {
                        root: pom.clone(),
                        modules: vec![],
                        problems: xml_errors(root.directory().unwrap(), &pom, ""),
                        watch: vec![],
                        metadata: Default::default(),
                    }
                });
            covered.extend(build.modules.iter().map(|m| m.pom.clone()));
            next.projects.push(build);
        }
        Ok((
            next.projects.iter().all(|p| p.problems.is_empty()),
            Some(next),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trust_requires_confirmation_and_is_scoped_to_the_canonical_root() {
        let config = tempfile::tempdir().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let root = Root::new(folder.path().to_owned(), false).unwrap();
        let other = Root::new(config.path().to_owned(), false).unwrap();
        let service = Service::default();
        service.reset(root.id);
        let act = |r: &Root, req, allow| service.action(r, config.path(), req, || allow);
        assert_eq!(act(&root, Request::Trust, false).unwrap(), false);
        assert!(act(&root, Request::Sync, false).is_err());
        assert_eq!(act(&root, Request::Trust, true).unwrap(), true);
        let reopened = Root::new(folder.path().join("."), false).unwrap();
        assert_eq!(
            act(&reopened, Request::Probe, false).unwrap()["trusted"],
            true
        );
        assert_eq!(
            act(&other, Request::Probe, false).unwrap()["trusted"],
            false
        );
        act(&root, Request::Revoke, false).unwrap();
        assert_eq!(
            act(&reopened, Request::Probe, false).unwrap()["trusted"],
            false
        );
    }

    #[test]
    fn confirmation_cannot_trust_a_project_after_a_workspace_switch() {
        let config = tempfile::tempdir().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let root = Root::new(folder.path().to_owned(), false).unwrap();
        let other = Root::new(config.path().to_owned(), false).unwrap();
        let service = Service::default();
        service.reset(root.id);
        let result = service.action(&root, config.path(), Request::Trust, || {
            service.reset(other.id);
            true
        });
        assert!(!trust_file(config.path(), root.directory().unwrap()).exists());
        assert!(result.is_err());
    }

    #[test]
    fn stale_revoke_does_not_reset_the_current_maven_session() {
        let config = tempfile::tempdir().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let root = Root::new(folder.path().to_owned(), false).unwrap();
        let other = Root::new(config.path().to_owned(), false).unwrap();
        let service = Service::default();
        service.reset(root.id);
        service
            .action(&root, config.path(), Request::Trust, || true)
            .unwrap();
        service.reset(other.id);
        let result = service.action(&root, config.path(), Request::Revoke, || false);
        assert_eq!(service.0.lock().unwrap().id, other.id);
        assert!(trust_file(config.path(), root.directory().unwrap()).exists());
        assert!(result.is_err());
    }
}
