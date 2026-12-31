//! Playlists of videos and photos, in an order the user chooses. The same one can
//! be in a playlist more than once.

use crate::library::{Library, Photo, photo_columns};
use crate::tags::tag_ids;
use anyhow::{Result, bail};
use rusqlite::{Connection, params};
use serde::Serialize;
use std::collections::HashSet;

const MAX_LENGTH: usize = 80;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    pub id: i64,
    pub name: String,
    /// How many of its files can be shown now.
    pub count: i64,
    /// How many are not in the library at the moment.
    pub missing: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    /// Tells apart two of the same file.
    pub item_id: i64,
    pub modified_ms: i64,
    #[serde(flatten)]
    pub photo: Photo,
}

impl Library {
    pub fn playlists(&self) -> Result<Vec<Playlist>> {
        let conn = self.conn();
        let playlists = conn
            .prepare(
                "SELECT l.id, l.name, count(p.id) FILTER (WHERE p.missing = 0),
                     count(p.id) FILTER (WHERE p.missing = 1)
                 FROM playlists l
                 LEFT JOIN playlist_items i ON i.playlist_id = l.id
                 LEFT JOIN photos p ON p.id = i.photo_id
                 GROUP BY l.id ORDER BY l.name COLLATE NATURAL_ORDER",
            )?
            .query_map([], |r| {
                Ok(Playlist {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    count: r.get(2)?,
                    missing: r.get(3)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(playlists)
    }

    /// What is in a playlist in order, without those that are missing.
    pub fn playlist_items(&self, id: i64) -> Result<Vec<Item>> {
        let conn = self.conn();
        let tag_ids = tag_ids(&conn, "photo_tags", "photo_id")?;
        let items = conn
            .prepare(&format!(
                "SELECT {}, i.id AS item_id, modified_ms
                 FROM playlist_items i JOIN photos ON photos.id = i.photo_id
                 WHERE i.playlist_id = ?1 AND missing = 0 ORDER BY i.position, i.id",
                photo_columns()
            ))?
            .query_map([id], |r| {
                Ok(Item {
                    item_id: r.get("item_id")?,
                    modified_ms: r.get("modified_ms")?,
                    photo: self.read_photo(r, &tag_ids)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(items)
    }

    pub fn create_playlist(&self, name: &str) -> Result<i64> {
        let conn = self.conn();
        let name = usable_name(&conn, name, None)?;
        conn.execute("INSERT INTO playlists(name) VALUES (?1)", [name])?;
        Ok(conn.last_insert_rowid())
    }

    pub fn rename_playlist(&self, id: i64, name: &str) -> Result<()> {
        let conn = self.conn();
        let name = usable_name(&conn, name, Some(id))?;
        conn.execute(
            "UPDATE playlists SET name = ?2 WHERE id = ?1",
            params![id, name],
        )?;
        Ok(())
    }

    /// Deletes a playlist. Its files stay in the library.
    pub fn delete_playlist(&self, id: i64) -> Result<()> {
        self.conn()
            .execute("DELETE FROM playlists WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Adds photos and videos to the end, in the given order. Returns how many were
    /// added.
    pub fn add_to_playlist(&self, id: i64, photo_ids: &[i64]) -> Result<usize> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if !tx
            .prepare("SELECT 1 FROM playlists WHERE id = ?1")?
            .exists([id])?
        {
            bail!("That playlist no longer exists");
        }
        let mut added = 0;
        {
            let mut insert = tx.prepare(
                "INSERT INTO playlist_items(playlist_id, photo_id, position)
                 SELECT ?1, id, (SELECT coalesce(max(position), 0) + 1 FROM playlist_items
                                 WHERE playlist_id = ?1)
                 FROM photos WHERE id = ?2",
            )?;
            for photo_id in photo_ids {
                added += insert.execute([id, *photo_id])?;
            }
        }
        tx.commit()?;
        Ok(added)
    }

    pub fn remove_from_playlist(&self, item_id: i64) -> Result<()> {
        self.conn()
            .execute("DELETE FROM playlist_items WHERE id = ?1", [item_id])?;
        Ok(())
    }

    /// Puts the given items in this order. Others, such as missing files, stay
    /// where they are in between.
    pub fn reorder_playlist(&self, id: i64, item_ids: &[i64]) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let old: Vec<i64> = tx
            .prepare("SELECT id FROM playlist_items WHERE playlist_id = ?1 ORDER BY position, id")?
            .query_map([id], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let present: HashSet<_> = old.iter().collect();
        let mut seen = HashSet::new();
        // Something may have been removed in the meantime.
        let wanted: Vec<i64> = item_ids
            .iter()
            .filter(|item| present.contains(item) && seen.insert(**item))
            .copied()
            .collect();
        let mut next = wanted.iter();
        {
            let mut update = tx.prepare("UPDATE playlist_items SET position = ?2 WHERE id = ?1")?;
            for (index, item) in old.iter().enumerate() {
                let item = if seen.contains(item) {
                    next.next().unwrap_or(item)
                } else {
                    item
                };
                update.execute(params![item, index as i64 + 1])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Remembers where a video was left, or forgets it.
    pub fn set_resume(&self, photo_id: i64, ms: Option<i64>) -> Result<()> {
        self.conn().execute(
            "UPDATE photos SET resume_ms = ?2 WHERE id = ?1 AND video = 1",
            params![photo_id, ms],
        )?;
        Ok(())
    }
}

/// Tidies a name, and refuses one that another playlist has.
fn usable_name(conn: &Connection, name: &str, own: Option<i64>) -> Result<String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        bail!("Type a name for the playlist");
    }
    if name.chars().count() > MAX_LENGTH {
        bail!("Playlist names can have up to {MAX_LENGTH} characters");
    }
    // SQLite only ignores the case of unaccented letters, so compare here.
    let mut all = conn.prepare("SELECT id, name FROM playlists")?;
    let mut rows = all.query([])?;
    while let Some(row) = rows.next()? {
        let other: String = row.get(1)?;
        if Some(row.get(0)?) != own && other.to_lowercase() == name.to_lowercase() {
            bail!("You already have a playlist called {other}");
        }
    }
    Ok(name)
}
