#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use crate::i18n::tr;

#[cfg(target_os = "macos")]
mod cli;
mod download;
mod git;
mod go;
mod i18n;
mod java;
mod java_settings;
mod job;
mod libraries;
mod lsp;
mod maven;
#[cfg(target_os = "macos")]
mod menu;
mod project;
mod python;
mod reading;

use project::{search, watch, Entry, Root, Snapshot};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{DragDropEvent, Emitter, Manager, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;

// Store paths supplied by the OS or the launch command until the window is ready.
struct PendingPath(Mutex<Option<PathBuf>>);

#[derive(Default)]
struct ActiveProject(Mutex<Option<Root>>);

impl ActiveProject {
    fn get(&self, id: u64) -> Result<Root, String> {
        self.0
            .lock()
            .unwrap()
            .as_ref()
            .filter(|p| p.id == id)
            .cloned()
            .ok_or_else(|| tr("project.changed").into())
    }
}

#[tauri::command]
fn set_language(_app: tauri::AppHandle, locale: String) -> Result<(), String> {
    if i18n::select(&locale) {
        #[cfg(target_os = "macos")]
        _app.set_menu(menu::build(&_app).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn choose_project(
    app: tauri::AppHandle,
    state: State<'_, ActiveProject>,
    maven: State<'_, maven::Service>,
    go: State<'_, go::Service>,
    python: State<'_, python::Service>,
    single: bool,
    external: bool,
) -> Result<Option<Snapshot>, String> {
    let handle = app.clone();
    let supplied = if external {
        app.state::<PendingPath>().0.lock().unwrap().take()
    } else {
        None
    };
    let next = tauri::async_runtime::spawn_blocking(move || {
        let choice = if external {
            supplied
        } else {
            let mut dialog = app.dialog().file().set_title(if single {
                tr("file.open")
            } else {
                tr("project.choose")
            });
            if let Some(window) = app.get_webview_window("main") {
                dialog = dialog.set_parent(&window);
            }
            let picked = if single {
                dialog.blocking_pick_file()
            } else {
                dialog.blocking_pick_folder()
            };
            picked
                .map(|path| path.into_path().map_err(|e| e.to_string()))
                .transpose()?
        };
        choice
            .map(|path| {
                let single = if external { path.is_file() } else { single };
                let root = Root::new(path, single)?;
                watch::snapshot(&root).map(|(snapshot, live)| (root, snapshot, live))
            })
            .transpose()
    })
    .await
    .map_err(|e| e.to_string())??;
    if let Some((root, snapshot, live)) = next {
        handle.state::<reading::Service>().reset(root.id);
        handle.state::<search::Service>().reset(root.id);
        handle.state::<watch::Service>().install(root.id, live);
        maven.reset(root.id);
        go.reset(root.id);
        python.reset(root.id);
        *state.0.lock().unwrap() = Some(root);
        return Ok(Some(snapshot));
    }
    Ok(None)
}

#[tauri::command]
async fn open_example(
    app: tauri::AppHandle,
    state: State<'_, ActiveProject>,
    maven: State<'_, maven::Service>,
    go: State<'_, go::Service>,
    python: State<'_, python::Service>,
    files: Vec<(String, Option<String>)>,
) -> Result<Snapshot, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let (root, snapshot, live) = tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
        let path = Root::new(base, false)?.resolve("nimbus")?;
        std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
        let root = Root::new(path, false)?;
        root.seed_example(files)?;
        watch::snapshot(&root).map(|(snapshot, live)| (root, snapshot, live))
    })
    .await
    .map_err(|e| e.to_string())??;
    app.state::<reading::Service>().reset(root.id);
    app.state::<search::Service>().reset(root.id);
    app.state::<watch::Service>().install(root.id, live);
    maven.reset(root.id);
    go.reset(root.id);
    python.reset(root.id);
    *state.0.lock().unwrap() = Some(root);
    Ok(snapshot)
}

#[tauri::command]
async fn list_project(state: State<'_, ActiveProject>, id: u64) -> Result<Snapshot, String> {
    let root = state.get(id)?;
    tauri::async_runtime::spawn_blocking(move || root.list())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn project_changes(
    app: tauri::AppHandle,
    state: State<'_, ActiveProject>,
    id: u64,
) -> Result<watch::Changes, String> {
    let root = state.get(id)?;
    tauri::async_runtime::spawn_blocking(move || app.state::<watch::Service>().next(&root))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn project_entries(
    state: State<'_, ActiveProject>,
    id: u64,
    paths: Vec<String>,
) -> Result<Vec<Entry>, String> {
    let root = state.get(id)?;
    tauri::async_runtime::spawn_blocking(move || root.entries(paths))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn search_project(
    app: tauri::AppHandle,
    state: State<'_, ActiveProject>,
    id: u64,
    token: u64,
    request: Option<search::Request>,
) -> Result<search::Batch, String> {
    let root = state.get(id)?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<search::Service>().next(root, token, request)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
fn cancel_search(service: State<'_, search::Service>, id: u64, token: u64) {
    service.cancel(id, token);
}

#[tauri::command]
async fn script_types(
    state: State<'_, ActiveProject>,
    id: u64,
    paths: Vec<String>,
) -> Result<std::collections::BTreeMap<String, String>, String> {
    let project = state.get(id)?;
    tauri::async_runtime::spawn_blocking(move || project.script_types(paths))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_file(
    state: State<'_, ActiveProject>,
    id: u64,
    path: String,
) -> Result<String, String> {
    state.get(id)?.read(&path)
}

#[tauri::command]
async fn read_image(
    state: State<'_, ActiveProject>,
    id: u64,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    state
        .get(id)?
        .read_image(&path)
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
async fn write_file(
    state: State<'_, ActiveProject>,
    id: u64,
    path: String,
    original: Option<String>,
    text: String,
) -> Result<(), String> {
    state.get(id)?.save(&path, original.as_deref(), &text)
}

#[tauri::command]
async fn create_folder(
    state: State<'_, ActiveProject>,
    id: u64,
    path: String,
) -> Result<Entry, String> {
    state.get(id)?.mkdir(&path)
}

#[tauri::command]
async fn export_file(app: tauri::AppHandle, name: String, text: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(target) = app.dialog().file().set_file_name(name).blocking_save_file() else {
            return Ok(false);
        };
        let path = target.into_path().map_err(|e| e.to_string())?;
        std::fs::write(path, text).map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn java_jdk(
    app: tauri::AppHandle,
    request: java_settings::Request,
) -> Result<java_settings::Settings, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let selected = if matches!(request, java_settings::Request::Add) {
            let mut picker = app.dialog().file().set_title(tr("java.chooseHome"));
            if let Some(window) = app.get_webview_window("main") {
                picker = picker.set_parent(&window);
            }
            picker
                .blocking_pick_folder()
                .map(|folder| folder.into_path())
                .transpose()
                .map_err(|e| e.to_string())?
        } else {
            None
        };
        // A dialog may be closed and reopened while a compiler is starting.
        static SETTINGS: Mutex<()> = Mutex::new(());
        let _guard = SETTINGS.lock().unwrap();
        java_settings::configure(&dir, request, selected.as_deref(), |home| {
            app.state::<java::Service>().releases(home)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn java_analyze(
    app: tauri::AppHandle,
    state: State<'_, ActiveProject>,
    id: Option<u64>,
    query: libraries::Query,
) -> Result<Option<java::Report>, String> {
    let config = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let project = id.map(|id| state.get(id)).transpose()?;
    let model = app
        .state::<maven::Service>()
        .classpath(id.unwrap_or_default(), &query);
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<java::Service>()
            .query(&config, project.as_ref(), &model, query, || {
                app.dialog()
                    .message(tr("java.allowCfr"))
                    .title("CFR")
                    .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel)
                    .blocking_show()
            })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn reading_action(
    app: tauri::AppHandle,
    state: State<'_, ActiveProject>,
    id: u64,
    request: reading::Request,
) -> Result<serde_json::Value, String> {
    let root = state.get(id)?;
    let config = app.path().app_config_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<reading::Service>()
            .action(&root, &config, request, |details| {
                let Some(window) = app.get_webview_window("main") else {
                    return false;
                };
                app.dialog()
                    .message(details)
                    .title(tr("reading.tools"))
                    .parent(&window)
                    .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel)
                    .blocking_show()
            })
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn python_action(
    app: tauri::AppHandle,
    state: State<'_, ActiveProject>,
    id: u64,
    request: python::Request,
) -> Result<serde_json::Value, String> {
    let root = state.get(id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (sub, operation) = match &request {
            python::Request::Scope { module, request } => (root.resolve(module)?, request.as_ref()),
            _ => (root.directory()?.to_owned(), &request),
        };
        let (title, hint) = match operation {
            python::Request::Create { .. } => ("py.create", "py.createHint"),
            python::Request::BootstrapPip => ("py.bootstrapPip", "py.bootstrapPipHint"),
            python::Request::Install => ("py.install", "py.installHint"),
            _ => ("py.activate", "py.trustHint"),
        };
        app.state::<python::Service>()
            .action(&root, request, |exe| {
                let Some(window) = app.get_webview_window("main") else {
                    return false;
                };
                app.dialog()
                    .message(
                        tr(hint)
                            .replace("{name}", &sub.display().to_string())
                            .replace("{exe}", &exe.display().to_string()),
                    )
                    .title(tr(title))
                    .parent(&window)
                    .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel)
                    .blocking_show()
            })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn go_action(
    app: tauri::AppHandle,
    state: State<'_, ActiveProject>,
    id: u64,
    request: go::Request,
) -> Result<serde_json::Value, String> {
    let config = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let root = state.get(id)?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<go::Service>()
            .action(&root, &config, request, || {
                let Some(window) = app.get_webview_window("main") else {
                    return false;
                };
                app.dialog()
                    .message(
                        tr("go.ui.trustHint")
                            .replace("{name}", &root.directory().unwrap().display().to_string()),
                    )
                    .title(tr("go.ui.trust"))
                    .parent(&window)
                    .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel)
                    .blocking_show()
            })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn maven_action(
    app: tauri::AppHandle,
    state: State<'_, ActiveProject>,
    id: Option<u64>,
    request: maven::Request,
) -> Result<serde_json::Value, String> {
    let config = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let project = id.map(|id| state.get(id)).transpose()?;
    tauri::async_runtime::spawn_blocking(move || {
        if matches!(
            request,
            maven::Request::Settings | maven::Request::Detect | maven::Request::Configure { .. }
        ) {
            return maven::preferences(&config, request);
        }
        let root = project.ok_or(tr("project.required"))?;
        let (title, description) = if let maven::Request::Gradle { options } = &request {
            let command = if options.wrapper {
                "Gradle Wrapper"
            } else if options.executable.is_empty() {
                "Gradle"
            } else {
                &options.executable
            };
            (
                tr("gradle.import"),
                format!(
                    "{}\n{} · {}\n{}\n{}",
                    tr("gradle.confirm"),
                    command,
                    options.file,
                    root.directory()?.display(),
                    tr(if options.online {
                        "gradle.online"
                    } else {
                        "gradle.offline"
                    })
                ),
            )
        } else {
            (
                tr("maven.trust"),
                tr("maven.trustHint").replace("{path}", &root.directory()?.display().to_string()),
            )
        };
        app.state::<maven::Service>()
            .action(&root, &config, request, || {
                app.dialog()
                    .message(description)
                    .title(title)
                    .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel)
                    .blocking_show()
            })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_action(
    state: State<'_, ActiveProject>,
    id: u64,
    request: git::Request,
) -> Result<git::Reply, String> {
    let root = state.get(id)?;
    tauri::async_runtime::spawn_blocking(move || git::run(&root, request))
        .await
        .map_err(|e| e.to_string())?
}

// Overlay title bars use native controls. AppKit changes their frames after
// entering fullscreen, resizing and changing display scale.
#[tauri::command]
fn titlebar_metrics(window: tauri::WebviewWindow) -> Option<(f64, f64)> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSWindow, NSWindowButton};
        let _main = objc2::MainThreadMarker::new()?;
        let ptr = window.ns_window().ok()?;
        // SAFETY: Tauri owns the live NSWindow for this synchronous invocation.
        // The borrow stays on the main thread and never escapes the command.
        let ns = unsafe { ptr.cast::<NSWindow>().as_ref()? };
        let close = ns.standardWindowButton(NSWindowButton::CloseButton)?;
        let zoom = ns.standardWindowButton(NSWindowButton::ZoomButton)?;
        let r = close.convertRect_toView(close.bounds(), None);
        let end = zoom.convertRect_toView(zoom.bounds(), None);
        let center = ns.frame().size.height - r.origin.y - r.size.height / 2.0;
        let right = end.origin.x + end.size.width;

        Some((center, right))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        None
    }
}

fn main() {
    let initial = std::env::args_os()
        .skip(1)
        .find(|arg| !arg.to_string_lossy().starts_with('-'))
        .map(PathBuf::from);
    let builder = tauri::Builder::default()
        .manage(PendingPath(Mutex::new(initial)))
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                window.state::<python::Service>().reset(0);
                window.state::<reading::Service>().reset(0);
                window.state::<search::Service>().reset(0);
                window.state::<watch::Service>().reset(0);
                window.state::<go::Service>().reset(0);
                window.state::<maven::Service>().reset(0);
            }
            if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                if let Some(path) = paths.first() {
                    *window.state::<PendingPath>().0.lock().unwrap() = Some(path.clone());
                    let _ = window.app_handle().emit("feather-action", "drop");
                }
            }
        });
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu::build).on_menu_event(|app, event| {
        if event.id().as_ref() == "cli" {
            cli::register_from_menu(app);
        } else if event.id().as_ref() == "quit" {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.close();
            }
        } else {
            let _ = app.emit("feather-action", event.id().as_ref());
        }
    });
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(ActiveProject::default())
        .manage(search::Service::default())
        .manage(watch::Service::default())
        .manage(java::Service::default())
        .manage(maven::Service::default())
        .manage(go::Service::default())
        .manage(python::Service::default())
        .manage(reading::Service::default())
        .invoke_handler(tauri::generate_handler![
            set_language,
            titlebar_metrics,
            java_jdk,
            java_analyze,
            maven_action,
            go_action,
            python_action,
            reading_action,
            git_action,
            choose_project,
            open_example,
            export_file,
            list_project,
            project_changes,
            project_entries,
            search_project,
            cancel_search,
            read_file,
            script_types,
            read_image,
            write_file,
            create_folder
        ])
        .run(tauri::generate_context!())
        .expect("Feather could not start");
}
