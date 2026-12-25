mod config;
mod db;
mod image_file;
mod library;
mod natural;
mod playlists;
mod rename;
mod scan;
mod tags;
mod video;

use library::{Filter, Folder, Library, Photo, PhotoDetails, Query};
use playlists::{Item, Playlist};
use rename::{Problem, Rename, Renamed};
use scan::{Progress, Summary};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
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

/// Opens a file from the library in whichever program Windows uses for it.
#[tauri::command]
async fn open_in_default_app(state: State<'_, LibraryState>, id: i64) -> CommandResult<()> {
    run_on_library(state, move |library| {
        Ok(open::that_detached(library.photo_path(id)?)?)
    })
    .await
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
async fn list_playlists(state: State<'_, LibraryState>) -> CommandResult<Vec<Playlist>> {
    run_on_library(state, |library| library.playlists()).await
}

#[tauri::command]
async fn playlist_items(state: State<'_, LibraryState>, id: i64) -> CommandResult<Vec<Item>> {
    run_on_library(state, move |library| library.playlist_items(id)).await
}

#[tauri::command]
async fn create_playlist(state: State<'_, LibraryState>, name: String) -> CommandResult<i64> {
    run_on_library(state, move |library| library.create_playlist(&name)).await
}

#[tauri::command]
async fn rename_playlist(
    state: State<'_, LibraryState>,
    id: i64,
    name: String,
) -> CommandResult<()> {
    run_on_library(state, move |library| library.rename_playlist(id, &name)).await
}

#[tauri::command]
async fn delete_playlist(state: State<'_, LibraryState>, id: i64) -> CommandResult<()> {
    run_on_library(state, move |library| library.delete_playlist(id)).await
}

#[tauri::command]
async fn add_to_playlist(
    state: State<'_, LibraryState>,
    id: i64,
    photo_ids: Vec<i64>,
) -> CommandResult<usize> {
    run_on_library(state, move |library| {
        library.add_to_playlist(id, &photo_ids)
    })
    .await
}

#[tauri::command]
async fn remove_from_playlist(state: State<'_, LibraryState>, item_id: i64) -> CommandResult<()> {
    run_on_library(state, move |library| library.remove_from_playlist(item_id)).await
}

#[tauri::command]
async fn reorder_playlist(
    state: State<'_, LibraryState>,
    id: i64,
    item_ids: Vec<i64>,
) -> CommandResult<()> {
    run_on_library(state, move |library| {
        library.reorder_playlist(id, &item_ids)
    })
    .await
}

#[tauri::command]
async fn set_resume(
    state: State<'_, LibraryState>,
    photo_id: i64,
    ms: Option<i64>,
) -> CommandResult<()> {
    run_on_library(state, move |library| library.set_resume(photo_id, ms)).await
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

/// How much of a video to send at once.
const CHUNK: u64 = 2 * 1024 * 1024;

/// Answers `photo://localhost/<id>` with the full photo, or part of the video.
/// Going through the id means the window can only ever read files that are in
/// the library.
fn serve_file(app: &AppHandle, request: &Request<Vec<u8>>) -> anyhow::Result<Response<Vec<u8>>> {
    let id = request.uri().path().trim_start_matches('/').parse()?;
    let state = app.state::<LibraryState>();
    let library = state.0.as_ref().map_err(|e| anyhow::anyhow!("{e}"))?;
    let path = library.photo_path(id)?;
    // Do not fill the disk with second copies of the user's files.
    let response = Response::builder().header(header::CACHE_CONTROL, "no-store");
    if !video::is_video(&path) {
        let bytes = std::fs::read(path)?;
        let mime = image::guess_format(&bytes)
            .map_or("application/octet-stream", |format| format.to_mime_type());
        return Ok(response.header(header::CONTENT_TYPE, mime).body(bytes)?);
    }

    let mut file = File::open(&path)?;
    let size = file.metadata()?.len();
    let range = request.headers().get(header::RANGE);
    let range = range.map(|value| value.to_str()).transpose()?;
    let Some((start, end)) = video::byte_range(range, size, CHUNK) else {
        return Ok(response
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{size}"))
            .body(Vec::new())?);
    };
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.take(end - start + 1).read_to_end(&mut bytes)?;
    Ok(response
        .status(StatusCode::PARTIAL_CONTENT)
        .header(header::CONTENT_TYPE, video::mime_type(&path))
        .header(header::ACCEPT_RANGES, "bytes")
        // The VR view reads the picture, which browsers only allow with this. No
        // other site can use it, as this address only works in this window.
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"))
        .body(bytes)?)
}

fn not_found() -> Response<Vec<u8>> {
    let mut response = Response::new(Vec::new());
    *response.status_mut() = StatusCode::NOT_FOUND;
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
                responder.respond(serve_file(&app, &request).unwrap_or_else(|_| not_found()));
            });
        })
        .invoke_handler(tauri::generate_handler![
            list_folders,
            list_photos,
            photo_details,
            open_in_default_app,
            list_tags,
            add_tag,
            remove_tag,
            list_playlists,
            playlist_items,
            create_playlist,
            rename_playlist,
            delete_playlist,
            add_to_playlist,
            remove_from_playlist,
            reorder_playlist,
            set_resume,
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
