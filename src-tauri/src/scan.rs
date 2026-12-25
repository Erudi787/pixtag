//! Brings the database in line with a library folder on disk.
//!
//! Stage 1 reads new files and matches them to known photos, in one transaction.
//! Stage 2 makes the thumbnails that are lacking, in display order, saving each
//! as it finishes, so an interrupted scan simply continues next time.
//!
//! Photos are matched by content before path. Rows are never deleted here,
//! because tags hang off them: a photo that disappears is only marked missing.

use crate::image_file::{self, Details};
use crate::library::{
    DISPLAY_ORDER, Library, SUBTREE, ensure_folder, is_within, path_key, to_text,
};
use crate::video::is_video;
use anyhow::{Context, Result, anyhow};
use rayon::prelude::*;
use rusqlite::{Transaction, params};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::{self, Metadata};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use walkdir::{DirEntry, WalkDir};

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    Reading,
    Thumbnails,
    /// Not part of a scan, but of moving the library.
    Copying,
}

#[derive(Serialize, Clone, Copy, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub stage: Stage,
    pub done: usize,
    pub total: usize,
}

#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub added: usize,
    /// Known from before, and back after being missing or removed.
    pub returned: usize,
    pub changed: usize,
    pub moved: usize,
    pub missing: usize,
    /// Could not be read at all, or could not be decoded into a thumbnail.
    pub failed: usize,
    /// Skipped because reading them would download them (OneDrive and similar).
    pub cloud_only: usize,
}

struct Found {
    path: PathBuf,
    size: i64,
    modified_ms: i64,
}

struct Content {
    hash: String,
    taken_at: Option<String>,
}

struct Known {
    id: i64,
    path: String,
    size: i64,
    modified_ms: i64,
    hash: String,
    missing: bool,
}

#[derive(Default)]
struct Walk {
    files: Vec<Found>,
    /// Everything that exists on disk, including files we could not use.
    seen: HashSet<String>,
    /// Folders that could not be listed; nothing under them may be called missing.
    unreadable: Vec<PathBuf>,
    cloud_only: usize,
    failed: usize,
}

/// With `retry_failed`, tries again to make thumbnails that failed before.
pub fn scan(
    library: &Library,
    root_id: i64,
    retry_failed: bool,
    on_progress: &(dyn Fn(Progress) + Sync),
) -> Result<Summary> {
    let _busy = library.begin_exclusive()?;
    let root: String = library
        .conn()
        .query_row(
            "SELECT path FROM folders WHERE id = ?1 AND is_root = 1",
            [root_id],
            |r| r.get(0),
        )
        .context("That folder is not in your library")?;
    let root = PathBuf::from(root);
    // Without this check an unplugged drive would mark every photo missing.
    fs::read_dir(&root).with_context(|| format!("Could not open {}", root.display()))?;
    library.recover_renames(Some(&root))?;

    let workers =
        std::thread::available_parallelism().map_or(2, |n| (n.get() * 3 / 4).clamp(1, 12));
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(workers)
        .build()?;

    let walk = walk(&root, &library.data_dir);
    let mut summary = Summary {
        cloud_only: walk.cloud_only,
        failed: walk.failed,
        ..Summary::default()
    };
    match_files(
        library,
        &pool,
        root_id,
        &root,
        walk,
        &mut summary,
        on_progress,
    )?;
    make_thumbnails(
        library,
        &pool,
        root_id,
        retry_failed,
        &mut summary,
        on_progress,
    )?;
    Ok(summary)
}

/// Whether to leave out a folder below the root: hidden ones, those of Windows,
/// and pixtag's own.
pub fn is_skipped(folder: &Path, data_dir: &Path) -> bool {
    let name = folder.file_name().unwrap_or_default().to_string_lossy();
    name.starts_with('.')
        || name.eq_ignore_ascii_case("$RECYCLE.BIN")
        || name.eq_ignore_ascii_case("System Volume Information")
        || path_key(folder) == path_key(data_dir)
        // Left behind when the library was moved out of here.
        || (name.eq_ignore_ascii_case("thumbs")
            && folder.parent().is_some_and(crate::storage::is_library))
}

fn walk(root: &Path, data_dir: &Path) -> Walk {
    let mut out = Walk::default();
    let enter = |entry: &DirEntry| {
        entry.depth() == 0 || !entry.file_type().is_dir() || !is_skipped(entry.path(), data_dir)
    };
    for entry in WalkDir::new(root).into_iter().filter_entry(enter) {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                let path = error.path().unwrap_or(root);
                out.unreadable.push(path.to_path_buf());
                continue;
            }
        };
        if !entry.file_type().is_file() || !image_file::is_supported(entry.path()) {
            continue;
        }
        out.seen.insert(path_key(entry.path()));
        let Ok(metadata) = entry.metadata() else {
            out.failed += 1;
            continue;
        };
        if is_cloud_only(&metadata) {
            out.cloud_only += 1;
        } else if to_text(entry.path()).is_err() {
            out.failed += 1;
        } else {
            out.files.push(Found {
                size: metadata.len() as i64,
                modified_ms: image_file::modified_ms(&metadata),
                path: entry.into_path(),
            });
        }
    }
    out
}

fn match_files(
    library: &Library,
    pool: &rayon::ThreadPool,
    root_id: i64,
    root: &Path,
    walk: Walk,
    summary: &mut Summary,
    on_progress: &(dyn Fn(Progress) + Sync),
) -> Result<()> {
    let known = load_known(library)?;
    let by_path: HashMap<String, usize> = known
        .iter()
        .enumerate()
        .map(|(i, k)| (path_key(Path::new(&k.path)), i))
        .collect();
    let at_path = |found: &Found| by_path.get(&path_key(&found.path)).map(|&i| &known[i]);

    let (unchanged, to_read): (Vec<_>, Vec<_>) = walk.files.into_iter().partition(|found| {
        at_path(found).is_some_and(|k| k.size == found.size && k.modified_ms == found.modified_ms)
    });

    let done = AtomicUsize::new(0);
    let total = to_read.len();
    let results: Vec<(Found, Option<Content>)> = pool.install(|| {
        to_read
            .into_par_iter()
            .map(|found| {
                let content = image_file::quick_hash(&found.path)
                    .ok()
                    .map(|hash| Content {
                        hash,
                        taken_at: image_file::taken_at(&found.path),
                    });
                on_progress(Progress {
                    stage: Stage::Reading,
                    done: done.fetch_add(1, Ordering::Relaxed) + 1,
                    total,
                });
                (found, content)
            })
            .collect()
    });
    summary.failed += results.iter().filter(|(_, c)| c.is_none()).count();
    let read: Vec<(Found, Content)> = results
        .into_iter()
        .filter_map(|(found, content)| Some((found, content?)))
        .collect();
    let new_hashes: HashMap<String, &str> = read
        .iter()
        .map(|(found, content)| (path_key(&found.path), content.hash.as_str()))
        .collect();

    // Known photos whose content is no longer at their path, by content.
    let mut displaced: HashMap<&str, Vec<&Known>> = HashMap::new();
    let wanted: HashSet<&str> = new_hashes.values().copied().collect();
    for photo in known.iter().filter(|k| wanted.contains(k.hash.as_str())) {
        let key = path_key(Path::new(&photo.path));
        let gone = match new_hashes.get(&key) {
            Some(now) => *now != photo.hash,
            // Already missing, and another photo has taken over its old path.
            None if walk.seen.contains(&key) => {
                photo.missing && by_path.get(&key).is_some_and(|&i| known[i].id != photo.id)
            }
            None => is_gone(Path::new(&photo.path)),
        };
        if gone {
            displaced.entry(&photo.hash).or_default().push(photo);
        }
    }

    // Decide which row each file belongs to. Content wins over path, so files
    // that swapped names keep their own tags.
    let mut assigned: Vec<Option<&Known>> = read
        .iter()
        .map(|(found, content)| at_path(found).filter(|k| k.hash == content.hash))
        .collect();
    // Among identical copies, pair up those whose names match before the rest.
    for same_name in [true, false] {
        for (slot, (found, content)) in assigned.iter_mut().zip(&read) {
            if slot.is_none()
                && let Some(copies) = displaced.get_mut(content.hash.as_str())
                && let Some((alike, i)) = copies
                    .iter()
                    .enumerate()
                    .map(|(i, k)| (shared_ending(Path::new(&k.path), &found.path), i))
                    .max()
                && (alike > 0 || !same_name)
            {
                *slot = Some(copies.remove(i));
            }
        }
    }
    let mut claimed: HashSet<i64> = assigned.iter().flatten().map(|k| k.id).collect();
    for (slot, (found, _)) in assigned.iter_mut().zip(&read) {
        if slot.is_none() {
            // Edited in place: same photo, new content.
            *slot = at_path(found).filter(|k| !k.missing && claimed.insert(k.id));
        }
    }

    let mut conn = library.conn();
    let tx = conn.transaction()?;
    let mut old_thumbs = Vec::new();

    // Free every path that is about to be reused before assigning new ones.
    for (found, _) in &read {
        if let Some(photo) = at_path(found) {
            set_missing(&tx, photo.id, true)?;
        }
    }
    for photo in assigned.iter().flatten() {
        set_missing(&tx, photo.id, true)?;
    }

    let mut folder_ids = HashMap::new();
    let mut folder_id = |tx: &Transaction, path: &Path| -> Result<i64> {
        let parent = path.parent().context("Photo has no folder")?;
        if let Some(&id) = folder_ids.get(parent) {
            return Ok(id);
        }
        let id = ensure_folder(tx, parent, root, root_id)?;
        folder_ids.insert(parent.to_path_buf(), id);
        Ok(id)
    };

    for found in &unchanged {
        let photo = at_path(found).context("Photo vanished from the index")?;
        let path = to_text(&found.path)?;
        // Back after being missing, or only the letter case changed.
        summary.returned += usize::from(photo.missing);
        if photo.missing || photo.path != path {
            tx.execute(
                "UPDATE photos SET folder_id = ?2, path = ?3, name = ?4, missing = 0 WHERE id = ?1",
                params![photo.id, folder_id(&tx, &found.path)?, path, name(found)],
            )?;
        }
    }

    let mut moves = Vec::new();
    for ((found, content), photo) in read.iter().zip(&assigned) {
        let folder = folder_id(&tx, &found.path)?;
        let path = to_text(&found.path)?;
        let Some(photo) = photo else {
            tx.execute(
                "INSERT INTO photos(folder_id, path, name, size, modified_ms, file_hash, taken_at,
                     video)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    folder,
                    path,
                    name(found),
                    found.size,
                    found.modified_ms,
                    content.hash,
                    content.taken_at,
                    is_video(&found.path)
                ],
            )?;
            summary.added += 1;
            continue;
        };
        tx.execute(
            "UPDATE photos SET folder_id = ?2, path = ?3, name = ?4, size = ?5,
                 modified_ms = ?6, missing = 0 WHERE id = ?1",
            params![
                photo.id,
                folder,
                path,
                name(found),
                found.size,
                found.modified_ms
            ],
        )?;
        if path_key(Path::new(&photo.path)) != path_key(&found.path) {
            summary.moved += 1;
            moves.push((PathBuf::from(&photo.path), found.path.clone()));
        }
        if photo.hash != content.hash {
            summary.changed += 1;
            let old: Option<String> =
                tx.query_row("SELECT thumb FROM photos WHERE id = ?1", [photo.id], |r| {
                    r.get(0)
                })?;
            old_thumbs.extend(old);
            tx.execute(
                "UPDATE photos SET file_hash = ?2, thumb = NULL, thumb_error = NULL,
                     width = NULL, height = NULL, taken_at = ?3 WHERE id = ?1",
                params![photo.id, content.hash, content.taken_at],
            )?;
        }
    }

    move_folder_tags(&tx, &known, &moves)?;
    summary.missing = mark_missing(&tx, root_id, &walk.seen, &walk.unreadable)?;
    tx.commit()?;
    drop(conn);
    library.delete_unused_thumbs(&old_thumbs)
}

/// How many names two paths have in common, counting from the file name up.
fn shared_ending(a: &Path, b: &Path) -> usize {
    a.iter()
        .rev()
        .zip(b.iter().rev())
        .take_while(|(a, b)| a == b)
        .count()
}

/// Works out which folders were renamed or moved from where their photos went,
/// and moves the folders' tags along. Folders that already had photos keep just
/// their own tags, as photos were only added to them.
fn move_folder_tags(tx: &Transaction, known: &[Known], moves: &[(PathBuf, PathBuf)]) -> Result<()> {
    if moves.is_empty() {
        return Ok(());
    }
    let existing: HashSet<&Path> = known
        .iter()
        .filter(|photo| !photo.missing)
        .flat_map(|photo| Path::new(&photo.path).ancestors().skip(1))
        .collect();
    let mut destinations: HashMap<&Path, HashSet<&Path>> = HashMap::new();
    for (from, to) in moves {
        let (mut from, mut to) = (from.parent(), to.parent());
        while let (Some(old), Some(new)) = (from, to)
            && old != new
        {
            destinations.entry(old).or_default().insert(new);
            // With the same name, the change was in a folder further up.
            if old.file_name() != new.file_name() {
                break;
            }
            (from, to) = (old.parent(), new.parent());
        }
    }
    for (old, new) in destinations {
        // If the photos were spread out, no folder is the obvious successor.
        let (1, Some(new)) = (new.len(), new.iter().next()) else {
            continue;
        };
        if existing.contains(new) || !is_gone(old) {
            continue;
        }
        let paths = [to_text(old)?, to_text(new)?];
        tx.execute(
            "INSERT INTO folder_tags(folder_id, tag_id)
             SELECT n.id, t.tag_id FROM folder_tags t
             JOIN folders o ON o.id = t.folder_id JOIN folders n
             WHERE o.path = ?1 AND n.path = ?2
             ON CONFLICT DO NOTHING",
            paths.clone(),
        )?;
        tx.execute(
            "DELETE FROM folder_tags
             WHERE folder_id = (SELECT id FROM folders WHERE path = ?1)
                 AND EXISTS (SELECT 1 FROM folders WHERE path = ?2)",
            paths,
        )?;
    }
    Ok(())
}

/// Missing photos come first, so a present one at the same path wins lookups.
fn load_known(library: &Library) -> Result<Vec<Known>> {
    let known = library
        .conn()
        .prepare(
            "SELECT id, path, size, modified_ms, file_hash, missing
             FROM photos ORDER BY missing DESC, id",
        )?
        .query_map([], |r| {
            Ok(Known {
                id: r.get(0)?,
                path: r.get(1)?,
                size: r.get(2)?,
                modified_ms: r.get(3)?,
                hash: r.get(4)?,
                missing: r.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(known)
}

fn mark_missing(
    tx: &Transaction,
    root_id: i64,
    seen: &HashSet<String>,
    unreadable: &[PathBuf],
) -> Result<usize> {
    let present: Vec<(i64, String)> = tx
        .prepare(&format!(
            "{SUBTREE} SELECT id, path FROM photos
             WHERE missing = 0 AND folder_id IN (SELECT id FROM sub)"
        ))?
        .query_map([root_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut count = 0;
    for (id, path) in present {
        let path = Path::new(&path);
        if !seen.contains(&path_key(path)) && !unreadable.iter().any(|dir| is_within(path, dir)) {
            set_missing(tx, id, true)?;
            count += 1;
        }
    }
    Ok(count)
}

fn set_missing(tx: &Transaction, id: i64, missing: bool) -> Result<()> {
    tx.execute(
        "UPDATE photos SET missing = ?2 WHERE id = ?1",
        params![id, missing],
    )?;
    Ok(())
}

fn make_thumbnails(
    library: &Library,
    pool: &rayon::ThreadPool,
    root_id: i64,
    retry_failed: bool,
    summary: &mut Summary,
    on_progress: &(dyn Fn(Progress) + Sync),
) -> Result<()> {
    let rows: Vec<(i64, String, String, Option<String>)> = library
        .conn()
        .prepare(&format!(
            "{SUBTREE} SELECT id, path, file_hash, thumb FROM photos
             WHERE missing = 0 AND folder_id IN (SELECT id FROM sub)
                 AND (?2 OR thumb_error IS NULL) {DISPLAY_ORDER}"
        ))?
        .query_map(params![root_id, retry_failed], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let todo: Vec<_> = rows
        .into_iter()
        .filter(|(.., thumb)| {
            !thumb
                .as_ref()
                .is_some_and(|name| library.thumbs_dir.join(name).exists())
        })
        .collect();

    let cached = library.cached_thumbs()?;
    let cached = &cached;

    let total = todo.len();
    let (sender, results) = mpsc::channel::<(i64, Result<Details>)>();
    std::thread::scope(|scope| {
        scope.spawn(move || {
            pool.install(|| {
                // Unlike a parallel slice, a bridge hands items out in order.
                todo.iter()
                    .par_bridge()
                    .for_each_with(sender, |sender, (id, path, hash, _)| {
                        let path = Path::new(path);
                        let result = match fs::metadata(path) {
                            Ok(m) if is_cloud_only(&m) => Err(anyhow!("Stored in the cloud only")),
                            _ => image_file::process(
                                path,
                                &library.thumbs_dir,
                                hash,
                                cached.get(hash).map(String::as_str),
                            ),
                        };
                        let _ = sender.send((*id, result));
                    })
            })
        });
        for (done, (id, result)) in results.iter().enumerate() {
            match result {
                Ok(d) => library.conn().execute(
                    "UPDATE photos SET thumb = ?2, thumb_error = ?3, width = ?4, height = ?5,
                         duration_ms = ?6 WHERE id = ?1",
                    params![id, d.thumb, d.thumb_error, d.width, d.height, d.duration_ms],
                )?,
                Err(error) => {
                    summary.failed += 1;
                    library.conn().execute(
                        "UPDATE photos SET thumb = NULL, thumb_error = ?2 WHERE id = ?1",
                        params![id, format!("{error:#}")],
                    )?
                }
            };
            on_progress(Progress {
                stage: Stage::Thumbnails,
                done: done + 1,
                total,
            });
        }
        Ok(())
    })
}

fn name(found: &Found) -> String {
    found
        .path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

/// True only when the file is really gone, not when its drive is unplugged.
pub fn is_gone(path: &Path) -> bool {
    let drive_available = path.ancestors().last().is_some_and(Path::exists);
    drive_available && matches!(path.try_exists(), Ok(false))
}

#[cfg(windows)]
fn is_cloud_only(metadata: &Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const OFFLINE: u32 = 0x1000;
    const RECALL_ON_OPEN: u32 = 0x4_0000;
    const RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
    metadata.file_attributes() & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) != 0
}

#[cfg(not(windows))]
fn is_cloud_only(_: &Metadata) -> bool {
    false
}

#[cfg(test)]
#[path = "scan_tests.rs"]
mod tests;
