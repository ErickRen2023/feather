// Generic Java analysis inputs. The Maven adapter is the only part concerned
// with scopes, reactor edges and coordinates. No IPC caller supplies jar paths.
use crate::{
    java_settings::{self, Profile},
    maven::Model,
    project::Root,
};
use serde::Deserialize;
use std::path::{Path, PathBuf};

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Operation {
    #[default]
    Analyze,
    Complete,
    Hover,
    Signature,
    References,
    Implementation,
    Roots,
    Children,
    KotlinSources,
    Open,
}
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Query {
    pub path: String,
    pub text: String,
    pub pos: Option<u32>,
    pub context: Option<String>,
    pub operation: Operation,
    pub snapshots: std::collections::BTreeMap<String, String>,
}

pub struct Archive {
    pub binary: PathBuf,
    pub source: Option<PathBuf>,
    pub name: String,
}

#[derive(Default)]
pub struct ClassPath {
    pub managed: bool,
    pub sources: Vec<PathBuf>,
    pub callers: Vec<PathBuf>,
    pub archives: Vec<Archive>,
    pub lombok: Option<PathBuf>,
    pub context: String,
    pub tools: PathBuf,
}

impl ClassPath {
    pub fn resolve(
        dir: &Path,
        root: Option<&Root>,
        model: &Model,
        query: &Query,
    ) -> Result<Option<(Profile, Self)>, String> {
        let file = query.context.as_ref().unwrap_or(&query.path);
        if let Some(root) = root {
            if !file.is_empty() {
                root.resolve(file)?;
            }
        }
        let module = model.owner(file);
        let Some(jdk) = java_settings::project(dir, module.and_then(|m| m.release.as_deref()))?
        else {
            return Ok(None);
        };
        let mut cp = Self {
            tools: dir.join("tools"),
            context: file.clone(),
            ..Self::default()
        };
        let (Some(module), Some(base)) = (module, root.and_then(|r| r.directory().ok())) else {
            return Ok(Some((jdk, cp)));
        };
        cp.managed = true;
        if matches!(
            query.operation,
            Operation::References | Operation::Implementation
        ) {
            for other in model.modules().filter(|m| {
                m.dependencies
                    .iter()
                    .any(|d| d.module.as_ref() == Some(&module.pom))
            }) {
                cp.callers
                    .extend(other.sources.iter().chain(&other.tests).cloned());
            }
        }
        let test = module
            .tests
            .iter()
            .any(|path| base.join(file).starts_with(path))
            || matches!(
                query.operation,
                Operation::Roots | Operation::Children | Operation::Open
            )
            || file == &module.pom;
        cp.sources.extend(module.sources.iter().cloned());
        if test {
            cp.sources.extend(module.tests.iter().cloned());
        }
        for d in &module.dependencies {
            if !test && matches!(d.scope.as_str(), "test" | "runtime") {
                continue;
            }
            if let Some(pom) = &d.module {
                if let Some(other) = model.modules().find(|m| &m.pom == pom) {
                    cp.sources.extend(other.sources.iter().cloned());
                    if d.classifier == "tests" {
                        cp.sources.extend(other.tests.iter().cloned());
                    }
                }
            } else if let Some(binary) = d.binary.as_ref().filter(|p| p.is_file()) {
                if d.id == "org.projectlombok:lombok" && d.classifier.is_empty() {
                    cp.lombok = Some(binary.clone());
                }
                cp.archives.push(Archive {
                    binary: binary.clone(),
                    source: d.source.clone(),
                    name: format!("{}:{}", d.id, d.version),
                });
            }
        }
        Ok(Some((jdk, cp)))
    }
}
