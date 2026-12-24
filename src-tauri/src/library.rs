//! The photo library: folders the user added, and the queries the UI needs.

use crate::db;
use crate::image_file::{self, Camera};
use crate::tags::tag_ids;
use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, TryLockError};

/// Ids of folder `?1` and everything below it.
pub const SUBTREE: &str = "WITH RECURSIVE sub(id) AS (
    SELECT ?1 UNION ALL SELECT f.id FROM folders f JOIN sub ON f.parent_id = sub.id)";

/// When a photo was taken, or last modified if it does not say.
const DATE: &str = "coalesce(taken_at, strftime('%Y-%m-%dT%H:%M:%S',
    modified_ms / 1000, 'unixepoch', 'localtime'))";

/// The order photos are shown in: by name, one folder after another.
pub const DISPLAY_ORDER: &str = "ORDER BY
    (SELECT path FROM folders WHERE id = folder_id) COLLATE NATURAL_ORDER, name COLLATE NATURAL_ORDER, id";

/// Ids of folders in the library, as `active`. Removed folders keep their rows,
/// without a root above them, so that adding them again brings back their tags.
pub const ACTIVE_FOLDERS: &str = "WITH RECURSIVE active(id) AS (
    SELECT id FROM folders WHERE is_root = 1
    UNION SELECT f.id FROM folders f JOIN active ON f.parent_id = active.id)";

pub struct Library {
    conn: Mutex<Connection>,
    /// Held for a whole scan or removal, so those never overlap. `conn` is only
    /// held briefly, which keeps the UI responsive meanwhile.
    busy: Mutex<()>,
    pub data_dir: PathBuf,
    pub thumbs_dir: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: i64,
    pub parent_id: Option<i64>,
    pub path: String,
    pub is_root: bool,
    /// Photos directly inside, not counting subfolders.
    pub photo_count: i64,
    /// Thumbnail of the first photo directly inside.
    pub cover: Option<PathBuf>,
    pub tag_ids: Vec<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Photo {
    pub id: i64,
    pub name: String,
    pub path: String,
    pub width: Option<i64>,
    pub height: Option<i64>,
    /// When it was taken, or last modified if the photo does not say.
    pub date: String,
    pub thumb: Option<PathBuf>,
    pub thumb_error: Option<String>,
    /// Changes when the file's content does.
    pub hash: String,
    pub tag_ids: Vec<i64>,
}

/// Read from the file itself when asked for, rather than stored.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoDetails {
    pub size: u64,
    pub modified_ms: i64,
    #[serde(flatten)]
    pub camera: Camera,
}

impl Library {
    pub fn open(data_dir: &Path) -> Result<Self> {
        let thumbs_dir = data_dir.join("thumbs");
        fs::create_dir_all(&thumbs_dir)
            .with_context(|| format!("Could not use data folder {}", data_dir.display()))?;
        Ok(Self {
            conn: Mutex::new(db::open(&data_dir.join("library.db"))?),
            busy: Mutex::new(()),
            data_dir: data_dir.to_path_buf(),
            thumbs_dir,
        })
    }

    pub fn conn(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn begin_exclusive(&self) -> Result<MutexGuard<'_, ()>> {
        match self.busy.try_lock() {
            Ok(guard) => Ok(guard),
            Err(TryLockError::Poisoned(e)) => Ok(e.into_inner()),
            Err(TryLockError::WouldBlock) => bail!("Wait for the current scan to finish"),
        }
    }

    pub fn add_root(&self, path: &Path) -> Result<i64> {
        let _busy = self.begin_exclusive()?;
        if !path.is_absolute() || !path.is_dir() {
            bail!("{} is not a folder", path.display());
        }
        // Rebuilding from components drops trailing and doubled separators.
        let path: PathBuf = path.components().collect();
        let text = to_text(&path)?;
        let mut conn = self.conn();
        let tx = conn.transaction()?;

        let roots = roots(&tx)?;
        if let Some((_, root)) = roots.iter().find(|(_, root)| is_within(&path, root)) {
            bail!("Already in your library, through {}", root.display());
        }
        // The row may exist already, from when this folder was here before.
        let id = tx.query_row(
            "INSERT INTO folders(path, is_root) VALUES (?1, 1)
             ON CONFLICT(path) DO UPDATE SET path = ?1, is_root = 1, parent_id = NULL
             RETURNING id",
            [&text],
            |r| r.get(0),
        )?;
        // Roots inside the new one become ordinary subfolders of it.
        for (_, nested) in roots.iter().filter(|(_, root)| is_within(root, &path)) {
            ensure_folder(&tx, nested, &path, id)?;
        }
        tx.commit()?;
        Ok(id)
    }

    /// Takes a folder and its photos out of the library. Never touches the photo
    /// files. Their rows stay, marked missing, so that adding the folder again is
    /// quick and brings back all tags.
    pub fn remove_root(&self, id: i64) -> Result<()> {
        let _busy = self.begin_exclusive()?;
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if tx.execute(
            "UPDATE folders SET is_root = 0 WHERE id = ?1 AND is_root = 1",
            [id],
        )? == 0
        {
            bail!("That folder is not in your library");
        }
        tx.execute(
            &format!(
                "{SUBTREE} UPDATE photos SET missing = 1 WHERE folder_id IN (SELECT id FROM sub)"
            ),
            [id],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Deletes thumbnails no photo uses. Best effort: a leftover only wastes a
    /// few kilobytes.
    pub fn delete_unused_thumbs(&self, names: &[String]) -> Result<()> {
        let conn = self.conn();
        let mut in_use = conn.prepare("SELECT 1 FROM photos WHERE thumb = ?1")?;
        for name in names {
            if !in_use.exists([name])? {
                let _ = fs::remove_file(self.thumbs_dir.join(name));
            }
        }
        Ok(())
    }

    /// Names of the saved thumbnails, by the content hash they start with.
    pub fn cached_thumbs(&self) -> Result<HashMap<String, String>> {
        let mut thumbs = HashMap::new();
        for entry in fs::read_dir(&self.thumbs_dir)? {
            let Ok(name) = entry?.file_name().into_string() else {
                continue;
            };
            // Older versions added the photo's id: `<hash>-<id>.jpg`.
            if let Some((hash, _)) = name.split_once(['-', '.'])
                && !name.ends_with(".tmp")
            {
                thumbs.insert(hash.to_string(), name);
            }
        }
        Ok(thumbs)
    }

    pub fn folders(&self) -> Result<Vec<Folder>> {
        let conn = self.conn();
        let mut tag_ids = tag_ids(&conn, "folder_tags", "folder_id")?;
        let folders = conn
            .prepare(&format!(
                "{ACTIVE_FOLDERS}
                 SELECT f.id, f.parent_id, f.path, f.is_root, count(p.id),
                     (SELECT thumb FROM photos
                      WHERE folder_id = f.id AND missing = 0 AND thumb IS NOT NULL
                      ORDER BY name COLLATE NATURAL_ORDER LIMIT 1)
                 FROM folders f LEFT JOIN photos p ON p.folder_id = f.id AND p.missing = 0
                 WHERE f.id IN (SELECT id FROM active)
                 GROUP BY f.id ORDER BY f.path COLLATE NATURAL_ORDER"
            ))?
            .query_map([], |r| {
                let id = r.get(0)?;
                Ok(Folder {
                    id,
                    tag_ids: tag_ids.remove(&id).unwrap_or_default(),
                    parent_id: r.get(1)?,
                    path: r.get(2)?,
                    is_root: r.get(3)?,
                    photo_count: r.get(4)?,
                    cover: r
                        .get::<_, Option<String>>(5)?
                        .map(|name| self.thumbs_dir.join(name)),
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(folders)
    }

    pub fn photo_path(&self, id: i64) -> Result<PathBuf> {
        let path: String = self
            .conn()
            .query_row(
                "SELECT path FROM photos WHERE id = ?1 AND missing = 0",
                [id],
                |r| r.get(0),
            )
            .optional()?
            .context("That photo is not in your library")?;
        Ok(path.into())
    }

    pub fn photo_details(&self, id: i64) -> Result<PhotoDetails> {
        let path = self.photo_path(id)?;
        let metadata =
            fs::metadata(&path).with_context(|| format!("Could not read {}", path.display()))?;
        Ok(PhotoDetails {
            size: metadata.len(),
            modified_ms: image_file::modified_ms(&metadata),
            camera: image_file::camera(&path),
        })
    }

    /// Photos directly inside a folder, or every photo for `None`.
    pub fn photos(&self, folder_id: Option<i64>) -> Result<Vec<Photo>> {
        let conn = self.conn();
        let mut tag_ids = tag_ids(&conn, "photo_tags", "photo_id")?;
        let photos = conn
            .prepare(&format!(
                "SELECT id, name, path, width, height, {DATE}, thumb, thumb_error, file_hash
                 FROM photos
                 WHERE missing = 0 AND (?1 IS NULL OR folder_id = ?1)
                 {DISPLAY_ORDER}"
            ))?
            .query_map([folder_id], |r| {
                let id = r.get(0)?;
                Ok(Photo {
                    id,
                    tag_ids: tag_ids.remove(&id).unwrap_or_default(),
                    name: r.get(1)?,
                    path: r.get(2)?,
                    width: r.get(3)?,
                    height: r.get(4)?,
                    date: r.get::<_, Option<String>>(5)?.unwrap_or_default(),
                    thumb: r
                        .get::<_, Option<String>>(6)?
                        .map(|name| self.thumbs_dir.join(name)),
                    thumb_error: r.get(7)?,
                    hash: r.get(8)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(photos)
    }
}

fn roots(conn: &Connection) -> Result<Vec<(i64, PathBuf)>> {
    let roots = conn
        .prepare("SELECT id, path FROM folders WHERE is_root = 1")?
        .query_map([], |r| {
            Ok((r.get(0)?, PathBuf::from(r.get::<_, String>(1)?)))
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(roots)
}

/// Returns the id of `path`, creating it and any folders between it and `root`.
pub fn ensure_folder(conn: &Connection, path: &Path, root: &Path, root_id: i64) -> Result<i64> {
    if path_key(path) == path_key(root) {
        return Ok(root_id);
    }
    let parent = path
        .parent()
        .context("Folder is outside its library root")?;
    let parent_id = ensure_folder(conn, parent, root, root_id)?;
    let text = to_text(path)?;
    let existing: Option<i64> = conn
        .query_row("SELECT id FROM folders WHERE path = ?1", [&text], |r| {
            r.get(0)
        })
        .optional()?;
    if let Some(id) = existing {
        conn.execute(
            "UPDATE folders SET path = ?2, parent_id = ?3, is_root = 0 WHERE id = ?1",
            params![id, text, parent_id],
        )?;
        return Ok(id);
    }
    conn.execute(
        "INSERT INTO folders(path, parent_id) VALUES (?1, ?2)",
        params![text, parent_id],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn to_text(path: &Path) -> Result<String> {
    Ok(path
        .to_str()
        .with_context(|| format!("Unsupported characters in {}", path.display()))?
        .to_string())
}

/// Windows paths ignore case, so compare them that way.
pub fn path_key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}

pub fn is_within(path: &Path, ancestor: &Path) -> bool {
    Path::new(&path_key(path)).starts_with(path_key(ancestor))
}
