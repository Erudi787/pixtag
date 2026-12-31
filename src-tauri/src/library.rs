//! The photo library: folders the user added, and the queries the UI needs.

use crate::db;
use crate::image_file::{self, Camera};
use crate::tags::tag_ids;
use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, Row, named_params, params};
use serde::{Deserialize, Serialize};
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

/// Ids of photos that have at least `:needed` of the tags in `:tags`.
const MATCHING: &str = "SELECT photo_id FROM photo_tags
    WHERE tag_id IN (SELECT value FROM json_each(:tags))
    GROUP BY photo_id HAVING count(*) >= :needed";

/// Shows only one kind of file, and only what has these tags if there are any.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Filter {
    pub tag_ids: Vec<i64>,
    /// Whether every tag is needed, rather than any of them.
    pub match_all: bool,
    pub kind: Kind,
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    #[default]
    All,
    Photos,
    Videos,
}

impl Filter {
    /// Whether to list videos or photos, or `None` for both.
    fn video(&self) -> Option<bool> {
        match self.kind {
            Kind::All => None,
            Kind::Photos => Some(false),
            Kind::Videos => Some(true),
        }
    }

    /// How many of the tags a photo needs. Zero without a filter.
    fn needed(&self) -> i64 {
        let count = self.tag_ids.len() as i64;
        if self.match_all { count } else { count.min(1) }
    }
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum Sort {
    #[default]
    Name,
    NameDescending,
    Newest,
    Oldest,
}

impl Sort {
    fn order(self) -> String {
        match self {
            Sort::Name => DISPLAY_ORDER.to_string(),
            Sort::NameDescending => "ORDER BY
                (SELECT path FROM folders WHERE id = folder_id) COLLATE NATURAL_ORDER DESC,
                name COLLATE NATURAL_ORDER DESC, id DESC"
                .to_string(),
            Sort::Newest => format!("ORDER BY {DATE} DESC, name COLLATE NATURAL_ORDER, id"),
            Sort::Oldest => format!("ORDER BY {DATE}, name COLLATE NATURAL_ORDER, id"),
        }
    }
}

/// Which photos to list.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    /// The open folder, or `None` for the whole library.
    pub folder_id: Option<i64>,
    pub filter: Filter,
    pub sort: Sort,
    /// Photos to list even if they no longer match the filter.
    pub keep: Vec<i64>,
    /// Whether to list what is in subfolders too, even without a filter.
    #[serde(default)]
    pub deep: bool,
}

/// Ids of folders to show, as `shown`: the ones added to the library, and those
/// with photos somewhere inside. Folders that were removed or deleted keep their
/// rows, so that their tags are back if they return.
pub const SHOWN_FOLDERS: &str = "WITH RECURSIVE shown(id) AS (
    SELECT id FROM folders WHERE is_root = 1
    UNION SELECT folder_id FROM photos WHERE missing = 0
    UNION SELECT f.parent_id FROM folders f JOIN shown ON f.id = shown.id
        WHERE f.parent_id IS NOT NULL)";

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
    /// How many of those match the filter.
    pub match_count: i64,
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
    pub video: bool,
    pub duration_ms: Option<i64>,
    /// Where to continue a video that was left partway.
    pub resume_ms: Option<i64>,
    pub tag_ids: Vec<i64>,
}

/// What [`Library::read_photo`] needs from a query on `photos`.
pub fn photo_columns() -> String {
    format!(
        "photos.id, name, path, width, height, {DATE} AS date, thumb, thumb_error, file_hash,
         video, duration_ms, resume_ms"
    )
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
        let library = Self {
            conn: Mutex::new(db::open(&data_dir.join("library.db"))?),
            busy: Mutex::new(()),
            data_dir: data_dir.to_path_buf(),
            thumbs_dir,
        };
        // If this fails, scanning that folder tries again and reports it.
        let _ = library.recover_renames(None);
        Ok(library)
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

    /// The folders that were added to the library, with their ids.
    pub fn roots(&self) -> Result<Vec<(i64, PathBuf)>> {
        roots(&self.conn())
    }

    /// Whether this is, or was, a folder with photos.
    pub fn has_folder(&self, path: &Path) -> bool {
        let known = |conn: &Connection| -> Result<bool> {
            Ok(conn
                .prepare("SELECT 1 FROM folders WHERE path = ?1")?
                .exists([to_text(path)?])?)
        };
        known(&self.conn()).unwrap_or(false)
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

    pub fn folders(&self, filter: &Filter) -> Result<Vec<Folder>> {
        let conn = self.conn();
        let mut tag_ids = tag_ids(&conn, "folder_tags", "folder_id")?;
        let folders = conn
            .prepare(&format!(
                "{SHOWN_FOLDERS}
                 SELECT f.id, f.parent_id, f.path, f.is_root, count(p.id),
                     (SELECT thumb FROM photos
                      WHERE folder_id = f.id AND missing = 0 AND thumb IS NOT NULL
                          AND (:video IS NULL OR video = :video)
                      ORDER BY name COLLATE NATURAL_ORDER LIMIT 1),
                     count(p.id) FILTER (WHERE p.id IN ({MATCHING}))
                 FROM folders f LEFT JOIN photos p ON p.folder_id = f.id AND p.missing = 0
                     AND (:video IS NULL OR p.video = :video)
                 WHERE f.id IN (SELECT id FROM shown)
                 GROUP BY f.id ORDER BY f.path COLLATE NATURAL_ORDER"
            ))?
            .query_map(
                named_params! {
                    ":tags": json(&filter.tag_ids)?,
                    ":needed": filter.needed(),
                    ":video": filter.video(),
                },
                |r| {
                    let id = r.get(0)?;
                    Ok(Folder {
                        id,
                        tag_ids: tag_ids.remove(&id).unwrap_or_default(),
                        parent_id: r.get(1)?,
                        path: r.get(2)?,
                        is_root: r.get(3)?,
                        photo_count: r.get(4)?,
                        match_count: r.get(6)?,
                        cover: r
                            .get::<_, Option<String>>(5)?
                            .map(|name| self.thumbs_dir.join(name)),
                    })
                },
            )?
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

    /// Photos directly inside the open folder. With a filter, also those in its
    /// subfolders.
    pub fn photos(&self, query: &Query) -> Result<Vec<Photo>> {
        let conn = self.conn();
        let tag_ids = tag_ids(&conn, "photo_tags", "photo_id")?;
        let photos = conn
            .prepare(&format!(
                "{SUBTREE}
                 SELECT {}
                 FROM photos
                 WHERE missing = 0 AND (:video IS NULL OR video = :video) AND CASE WHEN :needed = 0
                     THEN ?1 IS NULL OR folder_id = ?1
                         OR (:deep AND folder_id IN (SELECT id FROM sub))
                     ELSE (?1 IS NULL OR folder_id IN (SELECT id FROM sub))
                         AND (id IN ({MATCHING}) OR id IN (SELECT value FROM json_each(:keep)))
                     END
                 {}",
                photo_columns(),
                query.sort.order()
            ))?
            .query_map(
                named_params! {
                    "?1": query.folder_id,
                    ":deep": query.deep,
                    ":needed": query.filter.needed(),
                    ":video": query.filter.video(),
                    ":tags": json(&query.filter.tag_ids)?,
                    ":keep": json(&query.keep)?,
                },
                |r| self.read_photo(r, &tag_ids),
            )?
            .collect::<rusqlite::Result<_>>()?;
        Ok(photos)
    }

    /// Reads a row with [`photo_columns`], given the tags of all photos.
    pub fn read_photo(&self, r: &Row, tag_ids: &HashMap<i64, Vec<i64>>) -> rusqlite::Result<Photo> {
        let id = r.get(0)?;
        Ok(Photo {
            id,
            tag_ids: tag_ids.get(&id).cloned().unwrap_or_default(),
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
            video: r.get(9)?,
            duration_ms: r.get(10)?,
            resume_ms: r.get(11)?,
        })
    }
}

fn json(ids: &[i64]) -> Result<String> {
    Ok(serde_json::to_string(ids)?)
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
