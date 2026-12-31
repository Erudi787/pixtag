//! Tags on photos and folders. A folder's tags belong to the folder itself and
//! do not apply to the photos inside.

use crate::library::{Library, SHOWN_FOLDERS};
use anyhow::{Result, bail};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

const MAX_LENGTH: usize = 60;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub id: i64,
    pub name: String,
    /// How many photos and folders in the library have it.
    pub uses: i64,
    /// How many of those are inside the open folder.
    pub uses_here: i64,
    /// Whether nothing has it, not even files that are missing.
    pub unused: bool,
    /// Whether it was made on its own, and so stays when nothing has it.
    pub kept: bool,
}

/// What to tag.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Targets {
    pub photo_ids: Vec<i64>,
    pub folder_ids: Vec<i64>,
}

impl Library {
    /// All tags, with counts for the open folder, or `None` for the whole library.
    pub fn tags(&self, folder_id: Option<i64>) -> Result<Vec<Tag>> {
        let conn = self.conn();
        let tags = conn
            .prepare(&format!(
                "{SHOWN_FOLDERS},
                 sub(id) AS (SELECT ?1 UNION ALL
                     SELECT f.id FROM folders f JOIN sub ON f.parent_id = sub.id)
                 SELECT id, name,
                     (SELECT count(*) FROM photo_tags JOIN photos p ON p.id = photo_id
                      WHERE tag_id = tags.id AND p.missing = 0)
                     + (SELECT count(*) FROM folder_tags
                        WHERE tag_id = tags.id AND folder_id IN (SELECT id FROM shown)),
                     (SELECT count(*) FROM photo_tags JOIN photos p ON p.id = photo_id
                      WHERE tag_id = tags.id AND p.missing = 0
                          AND p.folder_id IN (SELECT id FROM sub))
                     + (SELECT count(*) FROM folder_tags
                        WHERE tag_id = tags.id AND folder_id <> ?1
                            AND folder_id IN (SELECT id FROM sub)
                            AND folder_id IN (SELECT id FROM shown)),
                     NOT EXISTS (SELECT 1 FROM photo_tags WHERE tag_id = tags.id)
                         AND NOT EXISTS (SELECT 1 FROM folder_tags WHERE tag_id = tags.id),
                     kept
                 FROM tags ORDER BY name COLLATE NATURAL_ORDER"
            ))?
            .query_map([folder_id], |r| {
                let uses = r.get(2)?;
                Ok(Tag {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    uses,
                    uses_here: if folder_id.is_some() { r.get(3)? } else { uses },
                    unused: r.get(4)?,
                    kept: r.get(5)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(tags)
    }

    /// Makes tags that nothing has yet. They stay until they are deleted. Makes
    /// all of them or none, and fails if there is no new one among them.
    pub fn create_tags(&self, names: &[String]) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let mut created = false;
        for name in names {
            let name = usable_name(name)?;
            if let Some(id) = find_tag(&tx, &name)? {
                tx.execute("UPDATE tags SET kept = 1 WHERE id = ?1", [id])?;
            } else {
                tx.execute("INSERT INTO tags(name, kept) VALUES (?1, 1)", [name])?;
                created = true;
            }
        }
        if !created {
            match names {
                [] => bail!("Type a name for the tag"),
                [_] => bail!("You already have that tag"),
                _ => bail!("You already have those tags"),
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Adds tags to every target, creating them if needed. A name that differs
    /// from an existing tag only by case means that tag. Adds all of them or none.
    pub fn add_tags(&self, targets: &Targets, names: &[String]) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        for name in names {
            add_tag(&tx, targets, &usable_name(name)?)?;
        }
        tx.commit()?;
        Ok(())
    }

    #[cfg(test)]
    pub fn add_tag(&self, targets: &Targets, name: &str) -> Result<()> {
        self.add_tags(targets, &[name.to_owned()])
    }

    /// Takes a tag off every target. A tag nothing uses any more is deleted, so
    /// typos do not linger in the suggestions, unless it was made on its own.
    pub fn remove_tag(&self, targets: &Targets, tag_id: i64) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        for (table, column, _, ids) in tables(targets) {
            let mut delete = tx.prepare(&format!(
                "DELETE FROM {table} WHERE {column} = ?1 AND tag_id = ?2"
            ))?;
            for id in ids {
                delete.execute(params![id, tag_id])?;
            }
        }
        delete_if_unused(&tx, tag_id)?;
        tx.commit()?;
        Ok(())
    }

    /// Refuses a name that another tag has. Those can be merged instead.
    pub fn rename_tag(&self, id: i64, name: &str) -> Result<()> {
        let name = usable_name(name)?;
        let conn = self.conn();
        if find_tag(&conn, &name)?.is_some_and(|other| other != id) {
            bail!("You already have a tag called {name}");
        }
        if conn.execute("UPDATE tags SET name = ?2 WHERE id = ?1", params![id, name])? == 0 {
            bail!("That tag no longer exists");
        }
        Ok(())
    }

    /// Gives everything tagged `from` the tag `into`, and deletes `from`.
    pub fn merge_tags(&self, from: i64, into: i64) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let found: i64 = tx.query_row(
            "SELECT count(*) FROM tags WHERE id IN (?1, ?2)",
            [from, into],
            |r| r.get(0),
        )?;
        if found != 2 {
            bail!("That tag no longer exists");
        }
        for (table, column) in [("photo_tags", "photo_id"), ("folder_tags", "folder_id")] {
            tx.execute(
                &format!(
                    "INSERT INTO {table}({column}, tag_id)
                     SELECT {column}, ?2 FROM {table} WHERE tag_id = ?1
                     ON CONFLICT DO NOTHING"
                ),
                [from, into],
            )?;
        }
        tx.execute(
            "UPDATE tags SET kept = 1
             WHERE id = ?2 AND (SELECT kept FROM tags WHERE id = ?1)",
            [from, into],
        )?;
        // Also takes it off everything.
        tx.execute("DELETE FROM tags WHERE id = ?1", [from])?;
        tx.commit()?;
        Ok(())
    }

    /// Deletes a tag, and so takes it off everything that has it.
    pub fn delete_tag(&self, id: i64) -> Result<()> {
        self.conn()
            .execute("DELETE FROM tags WHERE id = ?1", [id])?;
        Ok(())
    }
}

fn add_tag(conn: &Connection, targets: &Targets, name: &str) -> Result<()> {
    let tag_id = match find_tag(conn, name)? {
        Some(id) => id,
        None => {
            conn.execute("INSERT INTO tags(name) VALUES (?1)", [name])?;
            conn.last_insert_rowid()
        }
    };
    let mut added = 0;
    for (table, column, source, ids) in tables(targets) {
        // Selecting the id skips anything that was deleted in the meantime.
        let mut insert = conn.prepare(&format!(
            "INSERT INTO {table}({column}, tag_id) SELECT id, ?2 FROM {source} WHERE id = ?1
             ON CONFLICT DO NOTHING"
        ))?;
        for id in ids {
            added += insert.execute(params![id, tag_id])?;
        }
    }
    if added == 0 {
        delete_if_unused(conn, tag_id)?;
    }
    Ok(())
}

fn usable_name(name: &str) -> Result<String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        bail!("Type a name for the tag");
    }
    if name.chars().count() > MAX_LENGTH {
        bail!("Tag names can have up to {MAX_LENGTH} characters");
    }
    Ok(name)
}

fn tables(targets: &Targets) -> [(&str, &str, &str, &[i64]); 2] {
    [
        ("photo_tags", "photo_id", "photos", &targets.photo_ids),
        ("folder_tags", "folder_id", "folders", &targets.folder_ids),
    ]
}

/// SQLite only ignores the case of unaccented letters, so compare here.
fn find_tag(conn: &Connection, name: &str) -> Result<Option<i64>> {
    let wanted = name.to_lowercase();
    let exact = conn
        .query_row("SELECT id FROM tags WHERE name = ?1", [name], |r| r.get(0))
        .optional()?;
    if exact.is_some() || name.is_ascii() {
        return Ok(exact);
    }
    let mut all = conn.prepare("SELECT id, name FROM tags")?;
    let mut rows = all.query([])?;
    while let Some(row) = rows.next()? {
        if row.get::<_, String>(1)?.to_lowercase() == wanted {
            return Ok(Some(row.get(0)?));
        }
    }
    Ok(None)
}

pub fn delete_if_unused(conn: &Connection, tag_id: i64) -> Result<()> {
    conn.execute(
        "DELETE FROM tags WHERE id = ?1 AND NOT kept
             AND NOT EXISTS (SELECT 1 FROM photo_tags WHERE tag_id = ?1)
             AND NOT EXISTS (SELECT 1 FROM folder_tags WHERE tag_id = ?1)",
        [tag_id],
    )?;
    Ok(())
}

/// Tag ids by photo or folder id.
pub fn tag_ids(conn: &Connection, table: &str, column: &str) -> Result<HashMap<i64, Vec<i64>>> {
    let mut ids: HashMap<i64, Vec<i64>> = HashMap::new();
    let mut statement = conn.prepare(&format!("SELECT {column}, tag_id FROM {table}"))?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        ids.entry(row.get(0)?).or_default().push(row.get(1)?);
    }
    Ok(ids)
}
