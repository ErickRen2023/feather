// Test-only stdin adapter for the browser integration suite. Uses the same
// commands as the desktop webview with a temporary folder supplied by the test.
#[path = "../src/download.rs"]
mod download;
#[path = "../src/git.rs"]
mod git;
#[path = "../src/go/mod.rs"]
mod go;
#[path = "../src/i18n.rs"]
mod i18n;
#[path = "../src/java.rs"]
mod java;
#[path = "../src/java_settings.rs"]
mod java_settings;
#[path = "../src/job.rs"]
mod job;
#[path = "../src/libraries.rs"]
mod libraries;
#[path = "../src/lsp.rs"]
mod lsp;
#[path = "../src/maven/mod.rs"]
mod maven;
#[path = "../src/project.rs"]
mod project;
#[path = "../src/python.rs"]
mod python;
#[path = "../src/reading/mod.rs"]
mod reading;
use serde_json::{json, Value};

struct Desktop {
    root: project::Root,
    watch: project::watch::Service,
    search: project::search::Service,
    java: java::Service,
    maven: maven::Service,
    go: go::Service,
    python: python::Service,
    reading: reading::Service,
    config: std::path::PathBuf,
}

fn handle(desktop: &Desktop, input: Value) -> Result<Value, String> {
    i18n::select(input["locale"].as_str().unwrap_or("en"));
    let root = &desktop.root;
    let config = &desktop.config;
    let path = input["path"].as_str().unwrap_or_default();
    let output = match input["cmd"].as_str().unwrap_or_default() {
        "set_language" => Value::Null,
        "list_project" => json!(root.list()?),
        "choose_project" | "open_example" => {
            if input["cmd"] == "open_example" {
                root.seed_example(
                    serde_json::from_value(input["files"].clone()).map_err(|e| e.to_string())?,
                )?;
            }
            let (snapshot, live) = project::watch::snapshot(root)?;
            desktop.watch.install(root.id, live);
            desktop.search.reset(root.id);
            json!(snapshot)
        }
        "java_jdk" => {
            let request =
                serde_json::from_value(input["request"].clone()).map_err(|e| e.to_string())?;
            // Simulate picking the first installed JDK, regardless of the managed list.
            let selected = if matches!(request, java_settings::Request::Add) {
                java_settings::configured(tempfile::tempdir().map_err(|e| e.to_string())?.path())?
                    .map(|p| p.home)
            } else {
                None
            };
            json!(java_settings::configure(
                config,
                request,
                selected.as_deref(),
                |home| java::Service::default().releases(home)
            )?)
        }
        "reading_action" => desktop.reading.action(
            root,
            config,
            serde_json::from_value(input["request"].clone()).map_err(|e| e.to_string())?,
            |_| input["readingTrust"].as_bool().unwrap_or(true),
        )?,
        "python_action" => desktop.python.action(
            root,
            serde_json::from_value(input["request"].clone()).map_err(|e| e.to_string())?,
            |_| input["pythonTrust"].as_bool().unwrap_or(true),
        )?,
        "go_action" => desktop.go.action(
            root,
            config,
            serde_json::from_value(input["request"].clone()).map_err(|e| e.to_string())?,
            || input["goTrust"].as_bool().unwrap_or(true),
        )?,
        "maven_action" => desktop.maven.action(
            root,
            config,
            serde_json::from_value(input["request"].clone()).map_err(|e| e.to_string())?,
            || input["buildTrust"].as_bool().unwrap_or(true),
        )?,
        "java_analyze" => {
            let query =
                serde_json::from_value(input["query"].clone()).map_err(|e| e.to_string())?;
            json!(desktop.java.query(
                config,
                Some(root),
                &desktop.maven.classpath(root.id, &query),
                query,
                || input["cfrTrust"].as_bool().unwrap_or(true)
            )?)
        }
        "git_action" => json!(git::run(
            root,
            serde_json::from_value(input["request"].clone()).map_err(|e| e.to_string())?
        )?),
        "script_types" => json!(root.script_types(
            serde_json::from_value(input["paths"].clone()).map_err(|e| e.to_string())?
        )?),
        "project_changes" => json!(desktop.watch.next(root)?),
        "project_entries" => json!(root
            .entries(serde_json::from_value(input["paths"].clone()).map_err(|e| e.to_string())?)?),
        "search_project" => json!(desktop.search.next(
            root.clone(),
            input["token"].as_u64().unwrap(),
            serde_json::from_value(input["request"].clone()).map_err(|e| e.to_string())?
        )?),
        "cancel_search" => {
            desktop
                .search
                .cancel(root.id, input["token"].as_u64().unwrap());
            Value::Null
        }
        "read_file" => json!(root.read(path)?),
        "read_image" => json!(root.read_image(path)?),
        "write_file" => {
            root.save(
                path,
                input["original"].as_str(),
                input["text"].as_str().unwrap(),
            )?;
            Value::Null
        }
        "create_folder" => json!(root.mkdir(path)?),
        _ => return Err("unknown test command".into()),
    };
    Ok(output)
}
fn main() {
    use std::io::{BufRead, Write};
    let dir = std::env::args_os().nth(1).expect("test repository");
    let root = project::Root::new(dir.into(), false).unwrap();
    // Like Tauri's application data directory, tool downloads and preferences
    // must live outside the watched source tree.
    let defaults = tempfile::tempdir().expect("temporary app data");
    let config = std::env::args_os()
        .nth(2)
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| defaults.path().to_owned());
    let maven = maven::Service::default();
    maven.reset(root.id);
    let go = go::Service::default();
    go.reset(root.id);
    let python = python::Service::default();
    python.reset(root.id);
    let reading = reading::Service::default();
    reading.reset(root.id);
    let watch = project::watch::Service::default();
    let search = project::search::Service::default();
    watch.reset(root.id);
    search.reset(root.id);
    let desktop = Desktop {
        search,
        watch,
        reading,
        python,
        root,
        config,
        java: java::Service::default(),
        maven,
        go,
    };
    // Newline-delimited multiplexing allows tests to cancel and poll a running task.
    std::thread::scope(|scope| {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            let input: Value = serde_json::from_str(&line).unwrap();
            let desktop = &desktop;
            scope.spawn(move || {
                let ticket = input["ticket"].clone();
                let response = match handle(desktop, input) {
                    Ok(data) => json!({"ticket":ticket,"data":data}),
                    Err(error) => json!({"ticket":ticket,"error":error}),
                };
                // The webview may close while a language request is completing.
                let _ = writeln!(std::io::stdout().lock(), "{response}");
            });
        }
        desktop.watch.reset(0);
        desktop.search.reset(0);
    });
}
