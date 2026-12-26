// Trusted local models. Project manifests can select installed versions, but
// cannot nominate arbitrary host directories for read access.
use super::model::{relative, Model};
use crate::{download::hash, job::Job, lsp::Connection, project::Root};
use serde_json::{json, Value};
use std::{env, fs, path::Path};
use url::Url;

fn manifest(path: &Path) -> Value {
    if path
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() <= 8 * 1024 * 1024)
    {
        if let Ok(bytes) = fs::read(path) {
            return serde_json::from_slice(&bytes).unwrap_or_default();
        }
    }
    Value::Null
}
impl Model {
    fn package(&mut self, base: &Path, key: &str, name: &str, fields: Value) {
        let Ok(root) = Root::new(base.to_owned(), false) else {
            return;
        };
        if root.directory().ok() != Some(base) {
            return;
        }
        if let Ok(dir) = root.resolve(key) {
            if dir.is_dir() {
                self.add(name, "package", dir, fields);
                return;
            }
        }
        let mut data = fields;
        data["name"] = json!(name);
        data["status"] = json!("missing");
        data["kind"] = json!("package");
        self.dependencies.push(data)
    }
    pub(super) fn local_models(&mut self, job: &Job) {
        let base = self.directory.clone();
        let program = self
            .tools
            .server
            .as_ref()
            .and_then(|s| s.canonicalize().ok());
        match self.language.as_str() {
            "swift" => {
                let data = manifest(&base.join("Package.resolved"));
                let pins = data["pins"]
                    .as_array()
                    .or_else(|| data["object"]["pins"].as_array());
                for pin in pins.into_iter().flatten() {
                    let Some(name) = pin["identity"].as_str().or_else(|| pin["package"].as_str())
                    else {
                        continue;
                    };
                    let state = &pin["state"];
                    let folder = pin["location"]
                        .as_str()
                        .and_then(|s| s.rsplit('/').next())
                        .unwrap_or(name)
                        .trim_end_matches(".git");
                    self.package(&base,&format!(".build/checkouts/{folder}"),name,json!({"version":state["version"].as_str().or_else(||state["revision"].as_str())}))
                }
                self.add_local(".build/checkouts", "SwiftPM", "package");
                self.virtual_root("Swift", "stdlib");
            }
            "php" => {
                self.arguments.push("language-server".into());
                let data = manifest(&base.join("composer.lock"));
                let direct = manifest(&base.join("composer.json"));
                for name in ["packages", "packages-dev"] {
                    for pkg in data[name].as_array().into_iter().flatten() {
                        let Some(key) = pkg["name"].as_str() else {
                            continue;
                        };
                        let is_direct = direct["require"].get(key).is_some()
                            || direct["require-dev"].get(key).is_some();
                        self.package(
                            &base,
                            &format!("vendor/{key}"),
                            key,
                            json!({"version":pkg["version"],"direct":is_direct}),
                        )
                    }
                }
                self.add_local("vendor", "Composer", "package");
            }
            "ruby" => {
                self.add_local("vendor/bundle", "Bundler", "package");
                let Some(exe) = &self.tools.sdk else { return };
                let code = r#"puts RbConfig::CONFIG['rubylibdir'];Gem::Specification.each{|g|puts [g.name,g.version,g.full_gem_path].join("\t")}"#;
                let result = job.output(
                    self.command(exe)
                        .env_remove("RUBYOPT")
                        .env_remove("RUBYLIB")
                        .args(["-rrbconfig", "-rrubygems", "-e", code]),
                    Some(&[]),
                );
                if let Ok(out) = result {
                    let body = String::from_utf8_lossy(&out.stdout);
                    let mut rows = body.lines();
                    if let Some(std) = rows.next() {
                        self.add("Ruby", "stdlib", std.into(), json!({}))
                    }
                    let lock = Root::new(base, false)
                        .ok()
                        .and_then(|r| r.read("Gemfile.lock").ok())
                        .unwrap_or_default();
                    let names: std::collections::HashSet<_> = lock
                        .lines()
                        .filter(|s| s.starts_with("    ") && !s.starts_with("     "))
                        .map(str::trim)
                        .collect();
                    for row in rows.take(2000) {
                        let parts: Vec<_> = row.split('\t').collect();
                        if let [name, version, path] = parts.as_slice() {
                            if names.contains(format!("{name} ({version})").as_str())
                                || lock.is_empty()
                            {
                                self.add(name, "package", path.into(), json!({"version":version}))
                            }
                        }
                    }
                }
            }
            "lua" => {
                self.options = json!({"Lua":{"telemetry":{"enable":false},"workspace":{"checkThirdParty":false}}});
                if let Some(dir) = program
                    .as_deref()
                    .and_then(Path::parent)
                    .and_then(Path::parent)
                {
                    self.add("Lua", "stdlib", dir.join("meta"), json!({}))
                }
                for dir in ["vendor", "lua_modules", "third_party"] {
                    self.add_local(dir, dir, "package")
                }
            }
            "csharp" => {
                self.options = json!({"csharp":{"useMetadataUris":true}});
                self.arguments
                    .extend(["--features".into(), "metadata-uris".into()]);
                self.virtual_root(".NET", "stdlib");
                self.dotnet_projects(&base);
            }
            "kotlin" => {
                if !self
                    .tools
                    .server
                    .as_deref()
                    .and_then(Path::file_name)
                    .is_some_and(|f| f.to_string_lossy().starts_with("kotlin-language-server"))
                {
                    self.arguments.push("--stdio".into());
                }
                self.virtual_root("Kotlin", "stdlib");
            }
            "shellscript" => self.arguments.push("start".into()),
            _ => (),
        }
    }
    // Consume restored MSBuild assets, not the dependency declarations in the
    // project file (which may use floating versions or central management).
    fn dotnet_projects(&mut self, base: &Path) {
        let Ok(root) = Root::new(base.to_owned(), false) else {
            return;
        };
        let packages = env::var_os("NUGET_PACKAGES")
            .map(std::path::PathBuf::from)
            .or_else(|| env::home_dir().map(|p| p.join(".nuget/packages")))
            .and_then(|p| p.canonicalize().ok());
        let mut modules = Vec::new();
        let _ = root.walk_projects(
            |path| {
                !matches!(
                    path.file_name().and_then(|s| s.to_str()),
                    Some("obj" | "bin")
                )
            },
            |file, folder, _| {
                if !folder && file.ends_with(".csproj") && modules.len() < 128 {
                    modules.push(file.to_owned())
                }
            },
        );
        for module in modules {
            let Ok(project) = root.resolve(&module) else {
                continue;
            };
            let Some(dir) = project.parent() else {
                continue;
            };
            let name = project.file_stem().unwrap_or_default().to_string_lossy();
            let assets = dir.join("obj/project.assets.json");
            let data = if assets.canonicalize().is_ok_and(|p| p.starts_with(base)) {
                manifest(&assets)
            } else {
                Value::Null
            };
            let status = if data.is_null() {
                "partial"
            } else {
                "resolved"
            };
            self.dependencies.push(json!({"kind":"workspace","name":name,"source":dir,"directory":dir,"status":status,"module":module}));
            for (key, lib) in data["libraries"].as_object().into_iter().flatten() {
                if lib["type"] != "package" {
                    continue;
                }
                let (Some(path), Some((name, version))) =
                    (lib["path"].as_str(), key.split_once('/'))
                else {
                    continue;
                };
                if !path.eq_ignore_ascii_case(key) {
                    continue;
                }
                let direct = data["project"]["frameworks"]
                    .as_object()
                    .into_iter()
                    .flatten()
                    .any(|(_, v)| v["dependencies"].get(name).is_some());
                let fields = json!({"version":version,"direct":direct,"module":module});
                if let Some(base) = packages.as_deref() {
                    self.package(base, path, name, fields)
                } else {
                    self.dependencies.push(json!({"name":name,"version":version,"direct":direct,"module":module,"status":"missing","kind":"package"}));
                }
            }
        }
    }
    fn add_local(&mut self, name: &str, label: &str, kind: &str) {
        if let Some(dir) = Root::new(self.directory.clone(), false)
            .ok()
            .and_then(|r| r.resolve(name).ok())
        {
            if dir.is_dir() {
                self.add(label, kind, dir, json!({}))
            }
        }
    }
    fn virtual_root(&mut self, name: &str, kind: &str) {
        let key = format!(
            "external:/{}/{}",
            self.language,
            hash(relative(&self.directory).as_bytes())
        );
        self.dependencies
            .push(json!({"name":name,"root":key,"kind":kind,"status":"resolved"}));
        self.virtual_root = Some(key);
    }
    // Only cache identifiers actually returned by this language server.
    // The renderer never supplies a URI, local path or protocol method.
    pub(super) fn generated(&self, conn: &mut Connection, uri: &str) -> Option<(String, String)> {
        let key = self.virtual_root.as_ref()?;
        let url = Url::parse(uri).ok()?;
        let mut name = url.path_segments()?.next_back()?.to_string();
        let text = match (self.language.as_str(), url.scheme()) {
            ("csharp", "csharp") => {
                let value = conn
                    .request("workspace/textDocumentContent", json!({"uri":uri}))
                    .ok()
                    .or_else(|| {
                        conn.request(
                            "csharp/metadata",
                            json!({"textDocument":{"uri":url.as_str()}}),
                        )
                        .ok()
                    })?;
                value["text"]
                    .as_str()
                    .or_else(|| value["source"].as_str())?
                    .to_owned()
            }
            ("kotlin", "kls") => {
                let response = conn
                    .request("kotlin/jarClassContents", json!({"uri":uri}))
                    .ok()?;
                if name.ends_with(".class") {
                    name = name.trim_end_matches(".class").to_owned() + ".kt"
                }
                response.as_str()?.to_string()
            }
            ("swift", "file") => {
                let dir = Root::new(env::temp_dir(), false).ok()?;
                let file = url.to_file_path().ok()?.canonicalize().ok()?;
                let path = relative(file.strip_prefix(dir.directory().ok()?).ok()?);
                if !path.starts_with("sourcekit-lsp/GeneratedInterfaces/")
                    || !path.ends_with(".swiftinterface")
                {
                    return None;
                }
                dir.read(&path).ok()?
            }
            _ => return None,
        }
        .replace("\r\n", "\n");
        if text.len() > 5 * 1024 * 1024 {
            return None;
        }
        let path = format!("{key}/{}/{name}", hash(uri.as_bytes()));
        let mut docs = self.virtual_files.lock().ok()?;
        if !docs.contains_key(&path)
            && docs.values().map(|(_, t)| t.len()).sum::<usize>() + text.len() > 24 * 1024 * 1024
        {
            return None;
        }
        docs.insert(path.clone(), (uri.to_owned(), text.clone()));
        Some((path, text))
    }
}
