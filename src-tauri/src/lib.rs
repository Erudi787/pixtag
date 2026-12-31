mod config;
mod db;
mod heic;
mod image_file;
mod library;
mod missing;
mod natural;
mod playlists;
mod rename;
mod scan;
mod storage;
mod tags;
mod update;
mod video;
mod watch;

use library::{Filter, Folder, Library, Photo, PhotoDetails, Query};
use missing::{Forgotten, MissingFile};
use playlists::{Item, Playlist};
use rename::{Problem, Rename, Renamed};
use scan::{Progress, Summary};
use serde::Serialize;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use storage::Destination;
use tags::{Tag, Targets};
use tauri::http::{Request, Response, StatusCode, header};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindowBuilder};
use watch::FolderWatch;

/// Holds the startup error if the library could not be opened, so the window
/// can still open and explain the problem.
struct LibraryState(RwLock<Result<Opened, String>>);

#[derive(Clone)]
struct Opened {
    library: Arc<Library>,
    /// Missing if the system cannot tell about changes. Rescanning still works.
    watch: Option<Arc<FolderWatch>>,
}

impl Opened {
    fn new(library: Library, app: &AppHandle) -> Self {
        let library = Arc::new(library);
        let app = app.clone();
        let watch = FolderWatch::start(library.clone(), move |ids| {
            let _ = app.emit("folders-changed", ids);
        });
        Self {
            library,
            watch: watch.ok().map(Arc::new),
        }
    }

    /// To call when folders were added or removed, or can be reached again.
    fn update_watch(&self) {
        if let Some(watch) = &self.watch {
            let _ = watch.update();
        }
    }
}

impl LibraryState {
    fn opened(&self) -> CommandResult<Opened> {
        self.0.read().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

type CommandResult<T> = Result<T, String>;

fn text(error: anyhow::Error) -> String {
    format!("{error:#}")
}

/// Runs library work off the UI thread.
async fn run_on_library<T: Send + 'static>(
    state: State<'_, LibraryState>,
    work: impl FnOnce(&Library) -> anyhow::Result<T> + Send + 'static,
) -> CommandResult<T> {
    let opened = state.opened()?;
    in_background(move || work(&opened.library)).await
}

async fn in_background<T: Send + 'static>(
    work: impl FnOnce() -> anyhow::Result<T> + Send + 'static,
) -> CommandResult<T> {
    tauri::async_runtime::spawn_blocking(move || work().map_err(text))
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

/// Opens the page of the newest version in the browser, to read about or download it.
#[tauri::command]
async fn open_downloads() -> CommandResult<()> {
    open::that_detached("https://github.com/Erudi787/pixtag/releases/latest")
        .map_err(|e| e.to_string())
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
async fn list_tags(
    state: State<'_, LibraryState>,
    folder_id: Option<i64>,
) -> CommandResult<Vec<Tag>> {
    run_on_library(state, move |library| library.tags(folder_id)).await
}

#[tauri::command]
async fn create_tags(state: State<'_, LibraryState>, names: Vec<String>) -> CommandResult<()> {
    run_on_library(state, move |library| library.create_tags(&names)).await
}

#[tauri::command]
async fn add_tags(
    state: State<'_, LibraryState>,
    targets: Targets,
    names: Vec<String>,
) -> CommandResult<()> {
    run_on_library(state, move |library| library.add_tags(&targets, &names)).await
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
async fn rename_tag(state: State<'_, LibraryState>, id: i64, name: String) -> CommandResult<()> {
    run_on_library(state, move |library| library.rename_tag(id, &name)).await
}

#[tauri::command]
async fn merge_tags(state: State<'_, LibraryState>, from: i64, into: i64) -> CommandResult<()> {
    run_on_library(state, move |library| library.merge_tags(from, into)).await
}

#[tauri::command]
async fn delete_tag(state: State<'_, LibraryState>, id: i64) -> CommandResult<()> {
    run_on_library(state, move |library| library.delete_tag(id)).await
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
async fn count_missing(state: State<'_, LibraryState>) -> CommandResult<i64> {
    run_on_library(state, |library| library.count_missing()).await
}

#[tauri::command]
async fn missing_files(state: State<'_, LibraryState>) -> CommandResult<Vec<MissingFile>> {
    run_on_library(state, |library| library.missing_files()).await
}

#[tauri::command]
async fn forget_missing(state: State<'_, LibraryState>, ids: Vec<i64>) -> CommandResult<Forgotten> {
    run_on_library(state, move |library| library.forget_missing(&ids)).await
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
    let opened = state.opened()?;
    in_background(move || {
        let id = opened.library.add_root(&path)?;
        opened.update_watch();
        Ok(id)
    })
    .await
}

#[tauri::command]
async fn remove_folder(state: State<'_, LibraryState>, id: i64) -> CommandResult<()> {
    let opened = state.opened()?;
    in_background(move || {
        opened.library.remove_root(id)?;
        opened.update_watch();
        Ok(())
    })
    .await
}

/// Tells the window about progress, but not too often.
fn throttled(app: &AppHandle) -> impl Fn(Progress) + Sync {
    let last = Mutex::new(None::<Instant>);
    move |progress| {
        let mut last = last.lock().unwrap_or_else(|e| e.into_inner());
        let due = last.is_none_or(|at| at.elapsed() >= Duration::from_millis(100));
        if due || progress.done == progress.total {
            *last = Some(Instant::now());
            let _ = app.emit("scan-progress", progress);
        }
    }
}

#[tauri::command]
async fn scan_folder(
    app: AppHandle,
    state: State<'_, LibraryState>,
    id: i64,
    retry_failed: bool,
) -> CommandResult<Summary> {
    let opened = state.opened()?;
    in_background(move || {
        let summary = scan::scan(&opened.library, id, retry_failed, &throttled(&app))?;
        opened.update_watch();
        Ok(summary)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DataLocation {
    path: PathBuf,
    /// Set by `PIXTAG_DATA_DIR`, so it cannot be changed here.
    is_fixed: bool,
    /// Whether the library there is open. If not, there is nothing to copy.
    is_open: bool,
    /// How much there is to copy.
    bytes: u64,
}

#[tauri::command]
async fn data_location(
    app: AppHandle,
    state: State<'_, LibraryState>,
) -> CommandResult<DataLocation> {
    let opened = state.opened().ok();
    in_background(move || {
        let path = match &opened {
            Some(opened) => opened.library.data_dir.clone(),
            None => data_dir(&app)?,
        };
        Ok(DataLocation {
            is_fixed: config::data_dir_override().is_some(),
            is_open: opened.is_some(),
            bytes: storage::size(&path),
            path,
        })
    })
    .await
}

/// Tells which folder would be used, before anything is done.
#[tauri::command]
async fn check_data_location(
    state: State<'_, LibraryState>,
    path: PathBuf,
) -> CommandResult<Destination> {
    let opened = state.opened().ok();
    in_background(move || {
        let current = opened.as_ref().map(|opened| &*opened.library.data_dir);
        storage::destination(&path, current)
    })
    .await
}

/// Keeps pixtag's data in another folder from now on. The open library is copied
/// there, unless that folder has one already, which is opened instead.
#[tauri::command]
async fn set_data_location(
    app: AppHandle,
    state: State<'_, LibraryState>,
    path: PathBuf,
    existing: bool,
    preferences: HashMap<String, String>,
) -> CommandResult<()> {
    let opened = state.opened().ok();
    in_background(move || {
        anyhow::ensure!(
            config::data_dir_override().is_none(),
            "PIXTAG_DATA_DIR decides where the data is"
        );
        let switch = |library: Library| {
            allow_thumbs(&app, &library)?;
            config::set_data_dir(&config_dir(&app)?, &library.data_dir)?;
            let state = app.state::<LibraryState>();
            let opened = Opened::new(library, &app);
            *state.0.write().unwrap_or_else(|e| e.into_inner()) = Ok(opened);
            Ok(())
        };
        let current = opened.as_ref().map(|opened| &*opened.library);
        let found = storage::destination(&path, current.map(|library| &*library.data_dir))?;
        anyhow::ensure!(
            found.path == path && found.existing == existing,
            "{} has changed. Choose the folder again",
            path.display()
        );
        match current {
            Some(library) if !existing => {
                let on_progress = throttled(&app);
                storage::copy_library(library, &path, &preferences, &on_progress, switch)
            }
            Some(library) => {
                // Not while a scan or rename is running.
                let _busy = library.begin_exclusive()?;
                switch(Library::open(&path)?)
            }
            None => switch(Library::open(&path)?),
        }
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
    let opened = state.opened().map_err(anyhow::Error::msg)?;
    let path = opened.library.photo_path(id)?;
    // Do not fill the disk with second copies of the user's files.
    let response = Response::builder().header(header::CACHE_CONTROL, "no-store");
    if !video::is_video(&path) {
        let bytes = std::fs::read(path)?;
        if heic::is_heic(&bytes) {
            let (mime, bytes) = heic::for_window(&bytes)?;
            return Ok(response.header(header::CONTENT_TYPE, mime).body(bytes)?);
        }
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

/// `PIXTAG_CONFIG_DIR` is for testing.
fn config_dir(app: &AppHandle) -> anyhow::Result<PathBuf> {
    match std::env::var_os("PIXTAG_CONFIG_DIR") {
        Some(dir) => Ok(dir.into()),
        None => Ok(app.path().home_dir()?.join(".pixtag")),
    }
}

fn data_dir(app: &AppHandle) -> anyhow::Result<PathBuf> {
    config::data_dir(&config_dir(app)?, app.path().app_local_data_dir()?)
}

fn open_library(app: &AppHandle) -> anyhow::Result<Library> {
    let library = Library::open(&data_dir(app)?)?;
    allow_thumbs(app, &library)?;
    Ok(library)
}

/// Lets the window show the library's thumbnails.
fn allow_thumbs(app: &AppHandle, library: &Library) -> anyhow::Result<()> {
    let scope = app.asset_protocol_scope();
    Ok(scope.allow_directory(&library.thumbs_dir, false)?)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::Updates::default())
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
            open_downloads,
            update::check_update,
            update::download_update,
            update::install_update,
            open_in_default_app,
            list_tags,
            create_tags,
            add_tags,
            remove_tag,
            rename_tag,
            merge_tags,
            delete_tag,
            list_playlists,
            playlist_items,
            create_playlist,
            rename_playlist,
            delete_playlist,
            add_to_playlist,
            remove_from_playlist,
            reorder_playlist,
            set_resume,
            count_missing,
            missing_files,
            forget_missing,
            check_rename,
            rename_photos,
            last_rename,
            undo_rename,
            add_folder,
            remove_folder,
            scan_folder,
            data_location,
            check_data_location,
            set_data_location
        ])
        .setup(|app| {
            let library = open_library(app.handle());
            let mut window =
                WebviewWindowBuilder::from_config(app.handle(), &app.config().app.windows[0])?;
            if let Ok(library) = &library {
                // Keeps the browser cache off the system drive too.
                window = window.data_directory(library.data_dir.join("webview"));
                if let Some(script) = storage::take_preferences(&library.data_dir) {
                    window = window.initialization_script(script);
                }
            }
            let opened = library.map(|library| Opened::new(library, app.handle()));
            app.manage(LibraryState(RwLock::new(opened.map_err(text))));
            window.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
