// Gradle produces the same per-module classpath consumed by javac. Gradle
// grants are single-use and never implied by Maven's trust file.
use super::*;
use crate::reading::find;
use std::process::Command;

#[derive(Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Options {
    pub file: String,
    pub wrapper: bool,
    pub online: bool,
    pub executable: String,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            file: "settings.gradle".into(),
            wrapper: false,
            online: false,
            executable: String::new(),
        }
    }
}

impl Service {
    pub fn classpath(&self, id: u64, query: &crate::libraries::Query) -> Arc<Model> {
        let Ok(state) = self.current(id) else {
            return Arc::default();
        };
        let path = query.context.as_ref().unwrap_or(&query.path);
        if state.gradle.owner(path).is_some() {
            state.gradle.clone()
        } else {
            state.model.clone()
        }
    }
    pub(super) fn import_gradle(
        &self,
        root: &Root,
        dir: &Path,
        options: Options,
        confirm: impl FnOnce() -> bool,
    ) -> Result<Value, String> {
        let base = root.directory()?;
        let build = root.resolve(&options.file)?;
        if !matches!(
            build.file_name().and_then(|s| s.to_str()),
            Some("build.gradle" | "build.gradle.kts" | "settings.gradle" | "settings.gradle.kts")
        ) || !build.is_file()
        {
            return Err(tr("file.invalidPath").into());
        }
        let folder = build.parent().unwrap();
        let program = if options.wrapper {
            let file = folder.join(if cfg!(windows) {
                "gradlew.bat"
            } else {
                "gradlew"
            });
            let relative = relative(base, file.to_str().ok_or(tr("file.invalidPath"))?)
                .ok_or(tr("file.invalidPath"))?;
            root.resolve(&relative)?
        } else {
            find(
                base,
                if cfg!(windows) {
                    "gradle.bat"
                } else {
                    "gradle"
                },
                &options.executable,
            )
            .ok_or(tr("gradle.missing"))?
        };
        if !program.is_file() {
            return Err(tr("gradle.missing").into());
        }
        let home = java_settings::runner(dir, None)?;
        let job = Arc::new(Job::default());
        if !confirm() {
            return Ok(Value::Null);
        }
        {
            let mut state = self.current(root.id)?;
            if state.job.is_some() {
                return Err(tr("maven.busy").into());
            }
            state.job = Some(job.clone());
        }
        let result = (|| -> Result<Build, String> {
            let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
            let script = temp.path().join("feather.init.gradle");
            fs::write(&script, include_str!("feather.init.gradle")).map_err(|e| e.to_string())?;
            let output = temp.path().join("model.json");
            let mut cmd = Command::new(program);
            cmd.current_dir(folder)
                .env("JAVA_HOME", home)
                .args([
                    "--no-daemon",
                    "--no-configuration-cache",
                    "--console=plain",
                    "-q",
                    "-I",
                ])
                .arg(script)
                .arg(format!("-Dfeather.model={}", output.display()));
            if !options.online {
                cmd.arg("--offline");
            }
            let (ok, log) = job.run(cmd.arg(":featherReadModel"), Some(&Redactor::default()))?;
            if !ok || !output.metadata().is_ok_and(|m| m.len() < 16 * 1024 * 1024) {
                return Err(format!(
                    "{}\n{}",
                    tr("gradle.failed"),
                    log.chars().take(1200).collect::<String>()
                ));
            }
            let mut model: Build =
                serde_json::from_slice(&fs::read(output).map_err(|e| e.to_string())?)
                    .map_err(|_| tr("gradle.failed"))?;
            model.root = options.file;
            model.modules.retain_mut(|m| {
                let Some(key) = relative(base, &m.pom).filter(|p| root.resolve(p).is_ok()) else {
                    return false;
                };
                m.pom = key;
                for dirs in [&mut m.sources, &mut m.tests] {
                    dirs.retain(|dir| dir.canonicalize().is_ok_and(|p| p.starts_with(base)));
                }
                for d in &mut m.dependencies {
                    d.module = d.module.as_deref().and_then(|p| relative(base, p));
                    for jar in [&mut d.binary, &mut d.source] {
                        *jar = jar
                            .as_ref()
                            .and_then(|p| p.canonicalize().ok())
                            .filter(|p| p.is_file() && p.extension().is_some_and(|x| x == "jar"));
                    }
                }
                true
            });
            Ok(model)
        })();
        let mut state = self.current(root.id)?;
        if !state.job.as_ref().is_some_and(|j| Arc::ptr_eq(j, &job)) {
            return Err(tr("project.changed").into());
        }
        state.job = None;
        if job.stopped() {
            return Ok(Value::Null);
        }
        let model = result?;
        let models = Arc::make_mut(&mut state.gradle);
        models.projects.retain(|b| b.root != model.root);
        models.projects.push(model);
        Ok(json!(models))
    }
}
