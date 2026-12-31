//! Updates pixtag itself, from its releases on GitHub. Every installer is signed, and
//! the updater refuses one that was not signed with the key belonging to `pubkey` in
//! `tauri.conf.json`.

use crate::CommandResult;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

/// How long to wait for an answer about the newest version.
const PATIENCE: Duration = Duration::from_secs(20);

#[derive(Default)]
pub struct Updates(Mutex<Found>);

#[derive(Default)]
struct Found {
    update: Option<Update>,
    /// The downloaded and verified installer of `update`.
    installer: Option<Vec<u8>>,
}

impl Updates {
    fn found(&self) -> MutexGuard<'_, Found> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Returns the newest version if it is newer than this one.
#[tauri::command]
pub async fn check_update(
    app: AppHandle,
    updates: State<'_, Updates>,
) -> CommandResult<Option<String>> {
    let updater = app.updater_builder().timeout(PATIENCE).build();
    let update = updater.map_err(text)?.check().await.map_err(text)?;
    let version = update.as_ref().map(|update| update.version.clone());
    *updates.found() = Found {
        update,
        installer: None,
    };
    Ok(version)
}

/// Downloads the version that was found, telling how many percent are done.
#[tauri::command]
pub async fn download_update(
    updates: State<'_, Updates>,
    on_progress: Channel<u64>,
) -> CommandResult<()> {
    let update = updates.found().update.clone();
    let update = update.ok_or("There is no update to download")?;
    let (mut done, mut told) = (0, 0);
    let on_chunk = |length: usize, total: Option<u64>| {
        done += length as u64;
        let percent = total.map_or(0, |total| done * 100 / total.max(1));
        if percent > told {
            told = percent;
            let _ = on_progress.send(percent);
        }
    };
    let installer = update.download(on_chunk, || {}).await.map_err(text)?;
    updates.found().installer = Some(installer);
    Ok(())
}

/// Closes pixtag and runs the downloaded installer, which opens it again.
#[tauri::command]
pub async fn install_update(updates: State<'_, Updates>) -> CommandResult<()> {
    let (update, installer) = {
        let mut found = updates.found();
        (found.update.clone(), found.installer.take())
    };
    let (Some(update), Some(installer)) = (update, installer) else {
        return Err("The update was not downloaded".into());
    };
    update.install(installer).map_err(text)
}

fn text(error: tauri_plugin_updater::Error) -> String {
    error.to_string()
}
