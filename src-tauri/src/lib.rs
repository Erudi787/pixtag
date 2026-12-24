mod config;
mod db;
mod image_file;
mod library;
mod natural;
mod rename;
mod scan;
mod tags;

use library::{Filter, Folder, Library, Photo, PhotoDetails, Query};
use rename::{Problem, Rename, Renamed};
use scan::{Progress, Summary};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tags::{Tag, Targets};
use tauri::http::{Request, Response, StatusCode, header};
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
async fn list_folders(
    state: State<'_, LibraryState>,
    filter: Filter,
) -> CommandResult<Vec<Folder>> {
    run_on_library(state, move |library| library.folders(&filter)).await
}

#[tauri::command]
async fn list_photos(state: State<'_, LibraryState>, query: Query) -> CommandResult<Vec<Photo>> {
    run_on_library(state, move |library| library.photos(&query)).await
}

#[tauri::command]
async fn photo_details(state: State<'_, LibraryState>, id: i64) -> CommandResult<PhotoDetails> {
    run_on_library(state, move |library| library.photo_details(id)).await
}

#[tauri::command]
async fn list_tags(state: State<'_, LibraryState>) -> CommandResult<Vec<Tag>> {
    run_on_library(state, |library| library.tags()).await
}

#[tauri::command]
async fn add_tag(
    state: State<'_, LibraryState>,
    targets: Targets,
    name: String,
) -> CommandResult<()> {
    run_on_library(state, move |library| library.add_tag(&targets, &name)).await
}

#[tauri::command]
async fn remove_tag(
    state: State<'_, LibraryState>,
    targets: Targets,
    tag_id: i64,
) -> CommandResult<()> {
    run_on_library(state, move |library| library.remove_tag(&targets, tag_id)).await
}

#[tauri::command]
async fn check_rename(
    state: State<'_, LibraryState>,
    renames: Vec<Rename>,
) -> CommandResult<Vec<Problem>> {
    run_on_library(state, move |library| library.check_rename(&renames)).await
}

#[tauri::command]
async fn rename_photos(
    state: State<'_, LibraryState>,
    renames: Vec<Rename>,
) -> CommandResult<Renamed> {
    run_on_library(state, move |library| library.rename_photos(&renames)).await
}

#[tauri::command]
async fn last_rename(
    state: State<'_, LibraryState>,
    folder_id: i64,
) -> CommandResult<Option<Renamed>> {
    run_on_library(state, move |library| library.last_rename(folder_id)).await
}

#[tauri::command]
async fn undo_rename(state: State<'_, LibraryState>, batch: i64) -> CommandResult<i64> {
    run_on_library(state, move |library| library.undo_rename(batch)).await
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

/// Answers `photo://localhost/<id>` with the full photo. Going through the id
/// means the window can only ever read files that are in the library.
fn serve_photo(app: &AppHandle, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let read = || -> anyhow::Result<Vec<u8>> {
        let id = request.uri().path().trim_start_matches('/').parse()?;
        let state = app.state::<LibraryState>();
        let library = state.0.as_ref().map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(std::fs::read(library.photo_path(id)?)?)
    };
    let mut response = Response::new(Vec::new());
    match read() {
        Ok(bytes) => {
            let mime = image::guess_format(&bytes)
                .map_or("application/octet-stream", |format| format.to_mime_type());
            let headers = response.headers_mut();
            headers.insert(header::CONTENT_TYPE, header::HeaderValue::from_static(mime));
            // Do not fill the disk with second copies of the user's photos.
            headers.insert(
                header::CACHE_CONTROL,
                header::HeaderValue::from_static("no-store"),
            );
            *response.body_mut() = bytes;
        }
        Err(_) => *response.status_mut() = StatusCode::NOT_FOUND,
    }
    response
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
        .register_asynchronous_uri_scheme_protocol("photo", |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(serve_photo(&app, &request));
            });
        })
        .invoke_handler(tauri::generate_handler![
            list_folders,
            list_photos,
            photo_details,
            list_tags,
            add_tag,
            remove_tag,
            check_rename,
            rename_photos,
            last_rename,
            undo_rename,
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
