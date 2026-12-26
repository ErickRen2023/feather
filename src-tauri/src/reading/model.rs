//! Only directories discovered from the approved toolchain, resolved model
//! or explicitly selected includes are addressable as library URIs.
use super::{Config, Tools};
use crate::{download::hash, i18n::tr, job::Job, project::Root};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

pub struct Model {
    pub directory: PathBuf,
    pub language: String,
    pub tools: Tools,
    pub options: Value,
    pub arguments: Vec<String>,
    pub dependencies: Vec<Value>,
    roots: Vec<(PathBuf, String)>,
    pub(super) virtual_root: Option<String>,
    pub(super) virtual_files:
        std::sync::Mutex<std::collections::BTreeMap<String, (String, String)>>,
}
pub fn relative(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}
fn invalid() -> String {
    tr("file.invalidPath").into()
}
pub fn source_file(language: &str, file: &Path) -> bool {
    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default();
    match language {
        "rust" => ext == "rs",
        "c" | "cpp" => {
            matches!(
                ext,
                "h" | "hh"
                    | "hxx"
                    | "hpp"
                    | "inc"
                    | "ipp"
                    | "inl"
                    | "tcc"
                    | "c"
                    | "cc"
                    | "c++"
                    | "cxx"
                    | "cpp"
                    | "ino"
                    | "H"
                    | "C"
            ) || file.extension().is_none()
        }
        "swift" => matches!(ext, "swift" | "swiftinterface" | "h"),
        "csharp" => ext == "cs",
        "kotlin" => matches!(ext, "kt" | "kts" | "java"),
        "php" => matches!(ext, "php" | "phtml"),
        "ruby" => ext == "rb",
        "lua" => ext == "lua",
        "shellscript" => matches!(ext, "bash" | "sh" | "ksh" | "zsh") || file.extension().is_none(),
        _ => false,
    }
}
impl Model {
    pub fn new(
        directory: PathBuf,
        language: String,
        tools: Tools,
        config: &Config,
        job: &Job,
        root: &Root,
    ) -> Result<Self, String> {
        let mut model = Self {
            directory,
            language,
            tools,
            options: json!({}),
            arguments: vec![],
            dependencies: vec![],
            roots: vec![],
            virtual_root: None,
            virtual_files: Default::default(),
        };
        match model.language.as_str() {
            "rust" => model.cargo(config, job, root)?,
            "c" | "cpp" => model.clang(config, job),
            _ => model.local_models(job),
        }
        Ok(model)
    }
    pub(super) fn add(&mut self, name: &str, kind: &str, dir: PathBuf, mut fields: Value) {
        let Ok(dir) = dir.canonicalize() else { return };
        if !dir.is_dir() || dir.parent().is_none() || self.roots.iter().any(|(d, _)| d == &dir) {
            return;
        }
        let key = format!(
            "external:/{}/{}",
            self.language,
            hash(format!("{}\n{}", self.directory.display(), dir.display()).as_bytes())
        );
        fields["name"] = json!(name);
        fields["kind"] = json!(kind);
        fields["status"] = json!("resolved");
        fields["directory"] = json!(dir);
        fields["root"] = json!(key);
        self.dependencies.push(fields);
        self.roots.push((dir, key));
    }
    fn cargo(&mut self, config: &Config, job: &Job, root: &Root) -> Result<(), String> {
        let cargo = self.tools.sdk.clone().ok_or(tr("reading.sdk"))?;
        let rustc = cargo.with_file_name(format!("rustc{}", env::consts::EXE_SUFFIX));
        if let Ok(report) = job.output(self.command(&rustc).args(["--print", "sysroot"]), Some(&[]))
        {
            if report.status.success() {
                let dir = PathBuf::from(String::from_utf8_lossy(&report.stdout).trim())
                    .join("lib/rustlib/src/rust/library");
                if dir.is_dir() {
                    self.add("Rust", "stdlib", dir, json!({}))
                } else {
                    self.dependencies
                        .push(json!({"kind":"stdlib","name":"rust-src","status":"missing"}))
                }
            }
        }
        self.options = json!({"checkOnSave":false,"cargo":{"buildScripts":{"enable":false},"features":config.features,"extraArgs":["--offline"]},"procMacro":{"enable":false},"diagnostics":{"enable":true},"notifications":{"cargoTomlNotFound":false}});
        if !self.directory.join("Cargo.toml").is_file() {
            return Ok(());
        }
        let mut cmd = self.command(&cargo);
        cmd.args(["metadata", "--offline", "--format-version", "1"]);
        if !config.features.is_empty() {
            cmd.args(["--features", &config.features.join(",")]);
        }
        let output = job.output(&mut cmd, Some(&[]))?;
        if !output.status.success() {
            self.dependencies.push(json!({"name":"Cargo","kind":"package","status":"missing","reason":crate::job::Redactor::default().clean(&String::from_utf8_lossy(&output.stderr))}));
            return Ok(());
        }
        let meta: Value =
            serde_json::from_slice(&output.stdout).map_err(|_| tr("reading.failed"))?;
        let members: HashSet<_> = meta["workspace_members"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let direct: HashSet<_> = meta["resolve"]["nodes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|n| members.contains(n["id"].as_str().unwrap_or("")))
            .flat_map(|n| {
                n["dependencies"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
            })
            .collect();
        for pkg in meta["packages"].as_array().into_iter().flatten() {
            let Some(dir) = pkg["manifest_path"]
                .as_str()
                .and_then(|p| Path::new(p).parent())
            else {
                continue;
            };
            let id = pkg["id"].as_str().unwrap_or("");
            let name = pkg["name"].as_str().unwrap_or("");
            let fields = json!({"version":pkg["version"],"direct":direct.contains(id),"source":dir.join("src"),"manifest":pkg["manifest_path"]});
            if dir.starts_with(root.directory()?) && pkg["source"].is_null() {
                if dir != self.directory {
                    let mut entry = fields;
                    entry["kind"] = json!("workspace");
                    entry["name"] = json!(name);
                    entry["directory"] = json!(dir);
                    entry["status"] = json!("resolved");
                    self.dependencies.push(entry);
                }
            } else {
                self.add(name, "package", dir.to_owned(), fields);
            }
        }
        Ok(())
    }
    fn clang(&mut self, config: &Config, job: &Job) {
        let mut flags = vec![];
        let mut includes = Vec::new();
        if let Some(compiler) = self.tools.sdk.as_ref() {
            let mut cmd = self.command(compiler);
            cmd.args([
                "-v",
                "-E",
                "-x",
                if self.language == "cpp" { "c++" } else { "c" },
                "-",
            ]);
            if let Ok(output) = job.output(&mut cmd, Some(&[])) {
                let log = String::from_utf8_lossy(&output.stderr);
                let list = log
                    .split("#include <...> search starts here:")
                    .nth(1)
                    .unwrap_or("")
                    .split("End of search list.")
                    .next()
                    .unwrap_or("");
                includes.extend(
                    list.lines()
                        .map(|s| PathBuf::from(s.trim().trim_end_matches(" (framework directory)")))
                        .filter(|p| p.is_absolute()),
                );
            }
        }
        for dir in includes {
            self.add("System Headers", "header", dir, json!({}));
        }
        let mut paths = config.includes.clone();
        let include =
            regex::Regex::new(r"(?im)(?:target_)?include_directories\s*\(([^)]+)\)").unwrap();
        let args = regex::Regex::new(r#"(?:^|\s)(?:-I|-isystem)\s*("[^"]+"|[^\s]+)"#).unwrap();
        // Static flags only. Never run a generator just to open a source file.
        for name in [
            "CMakeLists.txt",
            "Makefile",
            "compile_flags.txt",
            "conanbuildinfo.txt",
        ] {
            let file = self.directory.join(name);
            if !file
                .symlink_metadata()
                .is_ok_and(|m| m.is_file() && m.len() <= 512000)
            {
                continue;
            }
            let Ok(contents) = fs::read_to_string(file) else {
                continue;
            };
            let src = contents
                .lines()
                .map(|line| line.split('#').next().unwrap_or_default())
                .collect::<Vec<_>>()
                .join("\n");
            let mut dirs = Vec::new();
            for m in include.captures_iter(&src) {
                let off = usize::from(m[0].to_ascii_lowercase().starts_with("target_"));
                dirs.extend(m.get(1).unwrap().as_str().split_whitespace().skip(off));
            }
            dirs.extend(args.captures_iter(&src).map(|m| m.get(1).unwrap().as_str()));
            if name == "conanbuildinfo.txt" {
                dirs.extend(
                    src.split("[includedirs]")
                        .nth(1)
                        .unwrap_or("")
                        .split('[')
                        .next()
                        .unwrap_or("")
                        .lines(),
                );
            }
            for item in dirs {
                let p = item
                    .trim()
                    .trim_matches('"')
                    .replace("${CMAKE_CURRENT_SOURCE_DIR}/", "")
                    .replace("${CMAKE_SOURCE_DIR}/", "")
                    .replace("${PROJECT_SOURCE_DIR}/", "");
                if p.is_empty()
                    || p.contains('$')
                    || matches!(
                        p.as_str(),
                        "PUBLIC" | "PRIVATE" | "INTERFACE" | "SYSTEM" | "BEFORE" | "AFTER"
                    )
                {
                    continue;
                }
                let dir = self.directory.join(&p);
                // Additional external roots require the user's include setting.
                if dir
                    .canonicalize()
                    .is_ok_and(|d| d.starts_with(&self.directory))
                {
                    paths.push(p);
                }
            }
        }
        for dir in [
            "include",
            "inc",
            "third_party",
            "vendor",
            "build/include",
            "conan/include",
        ] {
            paths.push(dir.into());
        }
        if let Ok(children) = self.directory.join("vcpkg_installed").read_dir() {
            paths.extend(
                children
                    .flatten()
                    .take(20)
                    .map(|p| p.path().join("include").to_string_lossy().to_string()),
            );
        }
        let mut visited = HashSet::new();
        for dir in paths {
            let path = self.directory.join(&dir);
            if !config.includes.contains(&dir)
                && !path
                    .canonicalize()
                    .is_ok_and(|d| d.starts_with(&self.directory))
            {
                continue;
            }
            if path.is_dir() && visited.insert(path.clone()) {
                flags.push(format!("-I{}", path.display()));
                self.add("Project Headers", "header", path, json!({}));
            }
        }
        self.arguments = vec![
            "--background-index".into(),
            "--header-insertion=never".into(),
            "--log=error".into(),
        ];
        // Older clangd versions reject this flag at startup.
        if let Some(server) = &self.tools.server {
            let flag = "--use-dirty-headers";
            if job
                .output(self.command(server).arg("--help-hidden"), Some(&[]))
                .is_ok_and(|out| {
                    out.status.success() && String::from_utf8_lossy(&out.stdout).contains(flag)
                })
            {
                self.arguments.push(flag.into());
            }
        }
        if !config.sdk.is_empty() {
            if let Some(sdk) = &self.tools.sdk {
                self.arguments
                    .push(format!("--query-driver={}", sdk.display()));
            }
        }
        for build in ["build", "out", "cmake-build-debug", "cmake-build-release"] {
            let dir = self.directory.join(build);
            if dir.join("compile_commands.json").is_file()
                && !self.directory.join("compile_commands.json").is_file()
            {
                self.arguments
                    .push(format!("--compile-commands-dir={}", dir.display()));
                break;
            }
        }
        self.options = json!({"fallbackFlags":flags});
    }
    pub fn command(&self, exe: &Path) -> Command {
        let mut cmd = Command::new(exe);
        cmd.current_dir(&self.directory);
        if let Some(bin) = self.tools.sdk.as_ref().and_then(|p| p.parent()) {
            if bin.ends_with("Library/Caches/feather-tools/cargo/bin") {
                if let Some(home) = bin.parent() {
                    cmd.env("CARGO_HOME", home)
                        .env("RUSTUP_HOME", home.with_file_name("rustup"));
                }
            }
            if self.language == "csharp" {
                if let Some(dotnet) = self.tools.sdk.as_ref().and_then(|x| x.canonicalize().ok()) {
                    if let Some(dir) = dotnet.parent() {
                        cmd.env("DOTNET_ROOT", dir);
                    }
                }
            }
            let mut paths = vec![bin.to_owned()];
            paths.extend(
                env::split_paths(&env::var_os("PATH").unwrap_or_default())
                    .filter(|p| p.is_absolute()),
            );
            if let Ok(path) = env::join_paths(paths) {
                cmd.env("PATH", path);
            }
        }
        cmd.env("CARGO_NET_OFFLINE", "true")
            .env("RUSTUP_AUTO_INSTALL", "0")
            .env("RUSTUP_NO_UPDATE_CHECK", "1")
            .env("BUNDLE_FROZEN", "true")
            .env("DOTNET_CLI_TELEMETRY_OPTOUT", "1");
        cmd
    }
    pub fn file(&self, root: &Root, path: &str) -> Result<PathBuf, String> {
        if !source_file(&self.language, Path::new(path)) {
            return Err(invalid());
        }
        if !path.starts_with("external:/") {
            return root.resolve(path);
        }
        let (base, rel) = self.lookup(path)?;
        base.resolve(&rel)
    }
    fn lookup(&self, path: &str) -> Result<(Root, String), String> {
        for (base, key) in &self.roots {
            if let Some(rel) = path
                .strip_prefix(key)
                .filter(|p| p.is_empty() || p.starts_with('/'))
            {
                let checked = Root::new(base.clone(), false)?;
                if checked.directory()? != base {
                    return Err(invalid());
                }
                return Ok((checked, rel.strip_prefix('/').unwrap_or(rel).to_owned()));
            }
        }
        Err(invalid())
    }
    pub fn read(&self, root: &Root, path: &str) -> Result<String, String> {
        if !source_file(&self.language, Path::new(path)) {
            return Err(invalid());
        }
        if let Some((_, text)) = self.virtual_files.lock().unwrap().get(path) {
            return Ok(text.clone());
        }
        let text = if path.starts_with("external:/") {
            let (base, rel) = self.lookup(path)?;
            base.read(&rel)?
        } else {
            root.read(path)?
        };
        Ok(text
            .trim_start_matches('\u{feff}')
            .replace("\r\n", "\n")
            .replace('\r', "\n"))
    }
    pub fn location(&self, root: &Root, path: &Path) -> Option<String> {
        let file = path.canonicalize().ok()?;
        if !source_file(&self.language, &file) {
            return None;
        }
        if let Ok(rel) = file.strip_prefix(root.directory().ok()?) {
            let rel = relative(rel);
            if !rel.split('/').any(|s| {
                matches!(
                    s,
                    "vendor"
                        | ".build"
                        | "vcpkg_installed"
                        | "node_modules"
                        | "target"
                        | "build"
                        | "third_party"
                )
            }) {
                return root.resolve(&rel).ok().map(|_| rel);
            }
        }
        let (dir, key) = self
            .roots
            .iter()
            .filter(|(d, _)| file.starts_with(d))
            .max_by_key(|(d, _)| d.as_os_str().len())?;
        let path = format!("{key}/{}", relative(file.strip_prefix(dir).ok()?));
        self.file(root, &path).ok().map(|_| path)
    }
    pub fn children(&self, path: &str) -> Result<Value, String> {
        if self.virtual_root.as_deref() == Some(path) {
            return Ok(Value::Array(
                self.virtual_files
                    .lock()
                    .unwrap()
                    .keys()
                    .map(|path| json!({"path":path,"name":path.rsplit('/').next(),"folder":false}))
                    .collect(),
            ));
        }
        let (root, rel) = self.lookup(path)?;
        let dir = if rel.is_empty() {
            root.directory()?.to_owned()
        } else {
            root.resolve(&rel)?
        };
        let mut entries = vec![];
        for child in fs::read_dir(dir)
            .map_err(|_| invalid())?
            .flatten()
            .take(3000)
        {
            let Ok(kind) = child.file_type() else {
                continue;
            };
            let Ok(name) = child.file_name().into_string() else {
                continue;
            };
            if name.starts_with('.')
                || (!kind.is_dir()
                    && (!kind.is_file() || !source_file(&self.language, &child.path())))
            {
                continue;
            }
            entries.push((!kind.is_dir(), name))
        }
        entries.sort();
        Ok(json!(entries
            .into_iter()
            .map(|(file, name)| json!({"path":format!("{path}/{name}"),"folder":!file,"name":name}))
            .collect::<Vec<_>>()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dependency_roots_are_scoped_and_paths_are_rechecked() {
        let folder = tempfile::tempdir().unwrap();
        let root = Root::new(folder.path().to_owned(), false).unwrap();
        let dir = root.directory().unwrap().to_owned();
        let vendor = dir.join("vendor/sky/api");
        fs::create_dir_all(&vendor).unwrap();
        fs::write(vendor.join("read.php"), "\u{feff}<?php\r\n").unwrap();
        fs::write(vendor.join("data.txt"), "hidden").unwrap();
        fs::write(dir.join("composer.lock"),r#"{"packages":[{"name":"sky/api","version":"1.2.3"},{"name":"../x","version":"0.1"}]}"#).unwrap();
        let model = Model::new(
            dir,
            "php".to_owned(),
            Tools {
                sdk: None,
                server: None,
            },
            &Config::default(),
            &Job::default(),
            &root,
        )
        .unwrap();
        assert_eq!(model.dependencies[0]["version"], "1.2.3");
        assert_eq!(model.dependencies[1]["status"], "missing");
        let key = model.dependencies[0]["root"].as_str().unwrap();
        let path = format!("{key}/read.php");
        assert_eq!(
            model.location(&root, &vendor.join("read.php")).as_deref(),
            Some(path.as_str())
        );
        assert_eq!(model.read(&root, &path).unwrap(), "<?php\n");
        assert_eq!(model.children(key).unwrap().as_array().unwrap().len(), 1);
        for name in [
            "../read.php",
            "data.txt",
            "../../../../secret.php",
            "/tmp/file.php",
        ] {
            assert!(model.read(&root, &format!("{key}/{name}")).is_err())
        }
        #[cfg(unix)]
        {
            let outside = tempfile::tempdir().unwrap();
            fs::write(outside.path().join("read.php"), "outside").unwrap();
            fs::remove_dir_all(&vendor).unwrap();
            std::os::unix::fs::symlink(outside.path(), &vendor).unwrap();
            assert!(model.read(&root, &path).is_err());
        }
    }
}
