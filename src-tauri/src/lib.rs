mod config;
mod db;
mod image_file;
mod library;
mod natural;
mod scan;

use library::{Folder, Library, Photo};
use scan::{Progress, Summary};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindowBuilder};

/// Holds the startup error if the library could not be opened, so the window
/// can still open and explain the problem.
struct LibraryState(Result<Arc<Library>, String>);

type CommandResult<T> = Result<T, String>;

fn text(error: anyhow::Error) -> String {
    format!("{error:#}")
}

/// Runs library work off the UI thread.
async fn run_on_library<T: Send + 'static>(
    state: State<'_, LibraryState>,
    work: impl FnOnce(&Library) -> anyhow::Result<T> + Send + 'static,
) -> CommandResult<T> {
    let library = state.0.clone()?;
    tauri::async_runtime::spawn_blocking(move || work(&library).map_err(text))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_folders(state: State<'_, LibraryState>) -> CommandResult<Vec<Folder>> {
    run_on_library(state, |library| library.folders()).await
}

#[tauri::command]
async fn list_photos(
    state: State<'_, LibraryState>,
    folder_id: Option<i64>,
) -> CommandResult<Vec<Photo>> {
    run_on_library(state, move |library| library.photos(folder_id)).await
}

#[tauri::command]
async fn add_folder(state: State<'_, LibraryState>, path: PathBuf) -> CommandResult<i64> {
    run_on_library(state, move |library| library.add_root(&path)).await
}

#[tauri::command]
async fn remove_folder(state: State<'_, LibraryState>, id: i64) -> CommandResult<()> {
    run_on_library(state, move |library| library.remove_root(id)).await
}

#[tauri::command]
async fn scan_folder(
    app: AppHandle,
    state: State<'_, LibraryState>,
    id: i64,
) -> CommandResult<Summary> {
    run_on_library(state, move |library| {
        let last = Mutex::new(None::<Instant>);
        let on_progress = |progress: Progress| {
            let mut last = last.lock().unwrap_or_else(|e| e.into_inner());
            let due = last.is_none_or(|at| at.elapsed() >= Duration::from_millis(100));
            if due || progress.done == progress.total {
                *last = Some(Instant::now());
                let _ = app.emit("scan-progress", progress);
            }
        };
        scan::scan(library, id, &on_progress)
    })
    .await
}

fn open_library(app: &tauri::App) -> anyhow::Result<Library> {
    let paths = app.path();
    let data_dir = config::data_dir(
        &paths.home_dir()?.join(".pixtag"),
        paths.app_local_data_dir()?,
    )?;
    let library = Library::open(&data_dir)?;
    app.asset_protocol_scope()
        .allow_directory(&library.thumbs_dir, false)?;
    Ok(library)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            list_folders,
            list_photos,
            add_folder,
            remove_folder,
            scan_folder
        ])
        .setup(|app| {
            let library = open_library(app);
            let mut window =
                WebviewWindowBuilder::from_config(app.handle(), &app.config().app.windows[0])?;
            if let Ok(library) = &library {
                // Keeps the browser cache off the system drive too.
                window = window.data_directory(library.data_dir.join("webview"));
            }
            app.manage(LibraryState(library.map(Arc::new).map_err(text)));
            window.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
