//! Files that are gone from folders in the library. Their tags and places in
//! playlists are kept until the user gives up on them here.
//!
//! Photos of folders that were taken out of the library are marked missing too,
//! but do not count: those are kept for when the folder is added again.

use crate::library::{DISPLAY_ORDER, Library, Photo, photo_columns};
use crate::scan::is_gone;
use crate::tags::{delete_if_unused, tag_ids};
use anyhow::Result;
use rusqlite::OptionalExtension;
use serde::Serialize;
use std::path::Path;

/// Ids of the folders in the library and all below them, as `inside`.
const INSIDE_ROOTS: &str = "WITH RECURSIVE inside(id) AS (
    SELECT id FROM folders WHERE is_root = 1
    UNION SELECT f.id FROM folders f JOIN inside ON f.parent_id = inside.id)";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingFile {
    #[serde(flatten)]
    pub photo: Photo,
    pub in_playlist: bool,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Forgotten {
    pub forgotten: usize,
    /// Left alone, as the file is back or its drive is not connected.
    pub kept: usize,
}

impl Library {
    pub fn count_missing(&self) -> Result<i64> {
        Ok(self.conn().query_row(
            &format!(
                "{INSIDE_ROOTS} SELECT count(*) FROM photos
                 WHERE missing = 1 AND folder_id IN (SELECT id FROM inside)"
            ),
            [],
            |r| r.get(0),
        )?)
    }

    pub fn missing_files(&self) -> Result<Vec<MissingFile>> {
        let conn = self.conn();
        let tag_ids = tag_ids(&conn, "photo_tags", "photo_id")?;
        let files = conn
            .prepare(&format!(
                "{INSIDE_ROOTS} SELECT {},
                     EXISTS (SELECT 1 FROM playlist_items WHERE photo_id = photos.id) AS listed
                 FROM photos WHERE missing = 1 AND folder_id IN (SELECT id FROM inside)
                 {DISPLAY_ORDER}",
                photo_columns()
            ))?
            .query_map([], |r| {
                Ok(MissingFile {
                    in_playlist: r.get("listed")?,
                    photo: self.read_photo(r, &tag_ids)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(files)
    }

    /// Deletes what pixtag knows about missing files, with their tags and places
    /// in playlists. Never touches a file, and keeps any that may still exist.
    pub fn forget_missing(&self, ids: &[i64]) -> Result<Forgotten> {
        let _busy = self.begin_exclusive()?;
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let mut result = Forgotten {
            forgotten: 0,
            kept: 0,
        };
        let mut thumbs = Vec::new();
        for id in ids {
            let found: Option<(String, Option<String>, bool)> = tx
                .query_row(
                    &format!(
                        "{INSIDE_ROOTS} SELECT path, thumb,
                             EXISTS (SELECT 1 FROM photos o
                                     WHERE o.path = photos.path AND o.missing = 0)
                         FROM photos
                         WHERE id = ?1 AND missing = 1 AND folder_id IN (SELECT id FROM inside)"
                    ),
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let Some((path, thumb, replaced)) = found else {
                continue;
            };
            // Another file may have taken over the path.
            if !replaced && !is_gone(Path::new(&path)) {
                result.kept += 1;
                continue;
            }
            let tags: Vec<i64> = tx
                .prepare("SELECT tag_id FROM photo_tags WHERE photo_id = ?1")?
                .query_map([id], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            tx.execute("DELETE FROM photos WHERE id = ?1", [id])?;
            for tag in tags {
                delete_if_unused(&tx, tag)?;
            }
            thumbs.extend(thumb);
            result.forgotten += 1;
        }
        tx.commit()?;
        drop(conn);
        self.delete_unused_thumbs(&thumbs)?;
        Ok(result)
    }
}
