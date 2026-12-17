// Test-only stdin adapter for the browser integration suite. Uses the same
// commands as the desktop webview with a temporary folder supplied by the test.
#[path = "../src/git.rs"]
mod git;
#[path = "../src/i18n.rs"]
mod i18n;
#[path = "../src/java.rs"]
mod java;
#[path = "../src/java_settings.rs"]
mod java_settings;
#[path = "../src/project.rs"]
mod project;
use serde_json::{json, Value};

fn handle(input: Value) -> Result<Value, String> {
    i18n::select(input["locale"].as_str().unwrap_or("en"));
    let dir = std::env::args_os().nth(1).expect("test repository");
    let root = project::Root::new(dir.into(), false)?;
    let config = root.directory()?.join(".test-jdk");
    let path = input["path"].as_str().unwrap_or_default();
    let output = match input["cmd"].as_str().unwrap_or_default() {
        "set_language" => Value::Null,
        "list_project" | "choose_project" => json!(root.list()?),
        "open_example" => {
            root.seed_example(
                serde_json::from_value(input["files"].clone()).map_err(|e| e.to_string())?,
            )?;
            json!(root.list()?)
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
                &config,
                request,
                selected.as_deref(),
                |home| java::Service::default().releases(home)
            )?)
        }
        "java_analyze" => {
            let Some(jdk) = java_settings::configured(&config)? else {
                return Ok(Value::Null);
            };
            root.resolve(path)?;
            let service = java::Service::default();
            let result = service.analyze(
                &jdk,
                Some(root.directory()?),
                path,
                input["text"].as_str().unwrap(),
                input["pos"].as_u64().map(|n| n as u32),
            )?;
            json!(result)
        }
        "git_action" => json!(git::run(
            &root,
            serde_json::from_value(input["request"].clone()).map_err(|e| e.to_string())?
        )?),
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
    let input: Value = serde_json::from_reader(std::io::stdin()).unwrap();
    println!(
        "{}",
        match handle(input) {
            Ok(data) => json!({"data":data}),
            Err(error) => json!({"error":error}),
        }
    );
}
