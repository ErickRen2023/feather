// Test-only stdin adapter for the browser integration suite. Uses the same
// commands as the desktop webview with a temporary folder supplied by the test.
#[path = "../src/git.rs"]
mod git;
#[path = "../src/project.rs"]
mod project;
use serde_json::{json, Value};

fn handle(input: Value) -> Result<Value, String> {
    let dir = std::env::args_os().nth(1).expect("test repository");
    let root = project::Root::new(dir.into(), false)?;
    let path = input["path"].as_str().unwrap_or_default();
    let output = match input["cmd"].as_str().unwrap_or_default() {
        "list_project" | "choose_project" => json!(root.list()?),
        "git_action" => json!(git::run(
            &root,
            serde_json::from_value(input["request"].clone()).map_err(|e| e.to_string())?
        )?),
        "read_file" => json!(root.read(path)?),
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
