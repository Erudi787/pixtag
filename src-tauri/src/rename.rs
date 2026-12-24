//! Renames photos in batches, all or nothing.
//!
//! Every file first moves to a temporary name and then to its new one, so that
//! photos can swap names. No step ever replaces an existing file. The batch is
//! written to the database before any file is touched, so one that is cut short
//! is completed or reverted the next time pixtag starts or scans the folder.

use crate::library::{Library, is_within, path_key, to_text};
use anyhow::{Context, Result, anyhow, bail};
use renamore::rename_exclusive;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

/// The longest path many Windows programs can open.
const MAX_PATH: usize = 259;

/// A new file name for a photo.
#[derive(Deserialize, Debug, Clone)]
pub struct Rename {
    pub id: i64,
    pub name: String,
}

/// Why a photo cannot have its new name.
#[derive(Serialize, Debug, PartialEq)]
pub struct Problem {
    pub id: i64,
    pub message: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Renamed {
    /// Identifies the batch, to undo it.
    pub batch: i64,
    pub count: i64,
}

struct Op {
    photo_id: i64,
    old: String,
    new: String,
}

struct Batch {
    id: i64,
    folder: PathBuf,
    ops: Vec<Op>,
    /// The batch this one reverts.
    undoes: Option<i64>,
}

impl Batch {
    fn temporary(&self, index: usize) -> PathBuf {
        self.folder.join(format!(".pixtag-{}-{index}.tmp", self.id))
    }

    fn move_out(&self) -> Result<()> {
        for (i, op) in self.ops.iter().enumerate() {
            rename_exclusive(self.folder.join(&op.old), self.temporary(i))
                .with_context(|| format!("Could not rename {}", op.old))?;
        }
        Ok(())
    }

    fn move_in(&self) -> Result<()> {
        for (i, op) in self.ops.iter().enumerate() {
            let temporary = self.temporary(i);
            // When resuming, some files already have their new name.
            if temporary.try_exists()? {
                rename_exclusive(temporary, self.folder.join(&op.new))
                    .with_context(|| format!("Could not rename {} to {}", op.old, op.new))?;
            }
        }
        Ok(())
    }

    /// Takes back what `move_in` did.
    fn move_out_again(&self) -> Result<()> {
        for (i, op) in self.ops.iter().enumerate() {
            let temporary = self.temporary(i);
            if !temporary.try_exists()? {
                rename_exclusive(self.folder.join(&op.new), temporary)
                    .with_context(|| format!("Could not restore {}", op.old))?;
            }
        }
        Ok(())
    }

    /// Gives files their old names back, as many as possible.
    fn put_back(&self) -> Result<()> {
        let mut result = Ok(());
        for (i, op) in self.ops.iter().enumerate() {
            let temporary = self.temporary(i);
            if temporary.try_exists()?
                && let Err(error) = rename_exclusive(temporary, self.folder.join(&op.old))
            {
                result = Err(anyhow!(error).context(format!("Could not restore {}", op.old)));
            }
        }
        result
    }
}

impl Library {
    /// Finds everything that would stop these renames, without changing anything.
    pub fn check_rename(&self, renames: &[Rename]) -> Result<Vec<Problem>> {
        Ok(self.plan(renames)?.2)
    }

    pub fn rename_photos(&self, renames: &[Rename]) -> Result<Renamed> {
        let _busy = self.begin_exclusive()?;
        self.rename(renames, None)
    }

    /// The latest rename in a folder, if it can still be undone.
    pub fn last_rename(&self, folder_id: i64) -> Result<Option<Renamed>> {
        let last = self
            .conn()
            .query_row(
                "SELECT b.id, (SELECT count(*) FROM rename_ops WHERE batch_id = b.id)
                 FROM rename_batches b JOIN folders f ON f.path = b.folder
                 WHERE f.id = ?1 AND b.state = 'done' ORDER BY b.id DESC LIMIT 1",
                [folder_id],
                |r| {
                    Ok(Renamed {
                        batch: r.get(0)?,
                        count: r.get(1)?,
                    })
                },
            )
            .optional()?;
        Ok(last)
    }

    /// Gives the photos of a finished batch their old names back.
    pub fn undo_rename(&self, batch: i64) -> Result<i64> {
        let _busy = self.begin_exclusive()?;
        let batch = self
            .batches("done")?
            .into_iter()
            .find(|b| b.id == batch)
            .context("That rename was already undone")?;
        let mut back = Vec::new();
        for op in &batch.ops {
            let expected = batch.folder.join(&op.new);
            if self.photo_path(op.photo_id).ok().as_ref() != Some(&expected) {
                bail!("Can't undo: {} was renamed, moved or deleted since", op.new);
            }
            back.push(Rename {
                id: op.photo_id,
                name: op.old.clone(),
            });
        }
        Ok(self.rename(&back, Some(batch.id))?.count)
    }

    /// Finishes or reverts batches that were cut short, in the given folder or
    /// anywhere. Those in folders that are not available now are left for later.
    pub fn recover_renames(&self, within: Option<&Path>) -> Result<()> {
        for batch in self.batches("out")? {
            if applies(&batch, within) {
                self.revert(&batch)
                    .context("Could not revert an interrupted rename")?;
            }
        }
        for batch in self.batches("in")? {
            if applies(&batch, within) {
                batch
                    .move_in()
                    .and_then(|()| self.finish(&batch))
                    .context("Could not finish an interrupted rename")?;
            }
        }
        Ok(())
    }

    fn rename(&self, renames: &[Rename], undoes: Option<i64>) -> Result<Renamed> {
        if let Some(first) = renames.first() {
            let path = self.photo_path(first.id)?;
            self.recover_renames(path.parent())?;
        }
        let (folder, ops, problems) = self.plan(renames)?;
        if let Some(problem) = problems.first() {
            let name = renames.iter().find(|r| r.id == problem.id);
            let name = name.map_or("", |r| &r.name);
            bail!("Nothing was renamed. {name}: {}", problem.message);
        }
        if ops.is_empty() {
            bail!("These photos already have those names");
        }
        self.execute(folder, ops, undoes)
    }

    /// Works out what to rename, and what is in the way.
    fn plan(&self, renames: &[Rename]) -> Result<(PathBuf, Vec<Op>, Vec<Problem>)> {
        let mut paths = Vec::new();
        for rename in renames {
            paths.push(self.photo_path(rename.id)?);
        }
        let folder = paths
            .first()
            .and_then(|path| path.parent())
            .context("Choose photos to rename")?
            .to_path_buf();
        if paths.iter().any(|path| path.parent() != Some(&folder)) {
            bail!("Only photos in the same folder can be renamed together");
        }
        let unique: HashSet<i64> = renames.iter().map(|rename| rename.id).collect();
        if unique.len() < renames.len() {
            bail!("A photo is in the list twice");
        }

        let mut on_disk = HashSet::new();
        for entry in
            fs::read_dir(&folder).with_context(|| format!("Could not open {}", folder.display()))?
        {
            on_disk.insert(key(&entry?.file_name().to_string_lossy()));
        }
        let olds: Vec<String> = paths.iter().map(|path| file_name(path)).collect();
        let leaving: HashSet<String> = olds.iter().map(|old| key(old)).collect();
        let mut wanted: HashMap<String, usize> = HashMap::new();
        for rename in renames {
            *wanted.entry(key(&rename.name)).or_default() += 1;
        }

        let mut ops = Vec::new();
        let mut problems = Vec::new();
        for (rename, old) in renames.iter().zip(olds) {
            let new = &rename.name;
            let message = if !on_disk.contains(&key(&old)) {
                Some("This file is gone. Rescan the folder.".to_string())
            } else if Path::new(new).extension() != Path::new(&old).extension() {
                Some("The file type can't be changed".to_string())
            } else if let Some(problem) = name_problem(new) {
                Some(problem)
            } else if wanted[&key(new)] > 1 {
                Some("Another photo here gets the same name".to_string())
            } else if on_disk.contains(&key(new)) && !leaving.contains(&key(new)) {
                Some("A file with this name already exists".to_string())
            } else if *new != old && length(&folder.join(new)) > MAX_PATH {
                Some("This name is too long".to_string())
            } else {
                None
            };
            if let Some(message) = message {
                problems.push(Problem {
                    id: rename.id,
                    message,
                });
            } else if *new != old {
                ops.push(Op {
                    photo_id: rename.id,
                    old,
                    new: new.clone(),
                });
            }
        }
        Ok((folder, ops, problems))
    }

    fn execute(&self, folder: PathBuf, ops: Vec<Op>, undoes: Option<i64>) -> Result<Renamed> {
        let batch = self.record(folder, ops, undoes)?;
        let renamed = batch
            .move_out()
            .and_then(|()| self.set_state(&batch, "in"))
            .and_then(|()| batch.move_in());
        if let Err(error) = renamed {
            let reverted = self
                .state(&batch)
                .and_then(|state| match state.as_str() {
                    "in" => batch.move_out_again(),
                    _ => Ok(()),
                })
                .and_then(|()| self.set_state(&batch, "out"))
                .and_then(|()| self.revert(&batch));
            return Err(match reverted {
                Ok(()) => error.context("Nothing was renamed"),
                Err(problem) => anyhow!(
                    "{error:#}. Some photos in {} still have temporary names ({problem:#}). \
                     Rescan the folder or restart pixtag to restore them.",
                    batch.folder.display()
                ),
            });
        }
        self.finish(&batch).context(
            "The photos were renamed, but the library was not updated. Rescan the folder",
        )?;
        Ok(Renamed {
            batch: batch.id,
            count: batch.ops.len() as i64,
        })
    }

    /// Writes the batch down before any file is touched.
    fn record(&self, folder: PathBuf, ops: Vec<Op>, undoes: Option<i64>) -> Result<Batch> {
        let mut conn = self.conn();
        // Make sure this survives a power cut.
        conn.pragma_update(None, "synchronous", "FULL")?;
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO rename_batches(folder, state, undoes) VALUES (?1, 'out', ?2)",
            params![to_text(&folder)?, undoes],
        )?;
        let id = tx.last_insert_rowid();
        for (seq, op) in ops.iter().enumerate() {
            tx.execute(
                "INSERT INTO rename_ops(batch_id, seq, photo_id, old_name, new_name)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, seq as i64, op.photo_id, op.old, op.new],
            )?;
        }
        tx.commit()?;
        Ok(Batch {
            id,
            folder,
            ops,
            undoes,
        })
    }

    fn state(&self, batch: &Batch) -> Result<String> {
        let state = self.conn().query_row(
            "SELECT state FROM rename_batches WHERE id = ?1",
            [batch.id],
            |r| r.get(0),
        )?;
        Ok(state)
    }

    fn set_state(&self, batch: &Batch, state: &str) -> Result<()> {
        self.conn().execute(
            "UPDATE rename_batches SET state = ?2 WHERE id = ?1",
            params![batch.id, state],
        )?;
        Ok(())
    }

    fn revert(&self, batch: &Batch) -> Result<()> {
        batch.put_back()?;
        let conn = self.conn();
        conn.execute("DELETE FROM rename_batches WHERE id = ?1", [batch.id])?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        Ok(())
    }

    /// Updates the library once every file has its new name.
    fn finish(&self, batch: &Batch) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        // Free the old paths first, as photos may have swapped them. Photos of a
        // folder that has left the library since stay out of it.
        let mut present = Vec::new();
        for op in &batch.ops {
            let sql = "UPDATE photos SET missing = 1 WHERE id = ?1 AND missing = 0";
            present.push(tx.execute(sql, [op.photo_id])? > 0);
        }
        for (op, present) in batch.ops.iter().zip(present) {
            let path = to_text(&batch.folder.join(&op.new))?;
            // A photo deleted since the last scan may still be listed there.
            tx.execute(
                "UPDATE photos SET missing = 1 WHERE path = ?1 AND missing = 0",
                [&path],
            )?;
            tx.execute(
                "UPDATE photos SET path = ?2, name = ?3, missing = ?4 WHERE id = ?1",
                params![op.photo_id, path, op.new, !present],
            )?;
        }
        if let Some(original) = batch.undoes {
            tx.execute(
                "DELETE FROM rename_batches WHERE id IN (?1, ?2)",
                [batch.id, original],
            )?;
        } else {
            tx.execute(
                "UPDATE rename_batches SET state = 'done' WHERE id = ?1",
                [batch.id],
            )?;
        }
        tx.commit()?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        Ok(())
    }

    fn batches(&self, state: &str) -> Result<Vec<Batch>> {
        let conn = self.conn();
        let mut batches: Vec<Batch> = conn
            .prepare("SELECT id, folder, undoes FROM rename_batches WHERE state = ?1 ORDER BY id")?
            .query_map([state], |r| {
                Ok(Batch {
                    id: r.get(0)?,
                    folder: PathBuf::from(r.get::<_, String>(1)?),
                    ops: Vec::new(),
                    undoes: r.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut ops = conn.prepare(
            "SELECT photo_id, old_name, new_name FROM rename_ops WHERE batch_id = ?1 ORDER BY seq",
        )?;
        for batch in &mut batches {
            batch.ops = ops
                .query_map([batch.id], |r| {
                    Ok(Op {
                        photo_id: r.get(0)?,
                        old: r.get(1)?,
                        new: r.get(2)?,
                    })
                })?
                .collect::<rusqlite::Result<_>>()?;
        }
        Ok(batches)
    }
}

fn applies(batch: &Batch, within: Option<&Path>) -> bool {
    within.is_none_or(|dir| is_within(&batch.folder, dir)) && batch.folder.is_dir()
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

/// Windows ignores case in names, so compare them that way.
fn key(name: &str) -> String {
    path_key(Path::new(name))
}

/// The length Windows counts, in UTF-16 units.
fn length(path: &Path) -> usize {
    path.to_string_lossy().encode_utf16().count()
}

/// Applies the rules of Windows everywhere, so photos can be moved there.
fn name_problem(name: &str) -> Option<String> {
    const RESERVED: [&str; 4] = ["CON", "PRN", "AUX", "NUL"];
    let stem = Path::new(name).file_stem()?.to_string_lossy();
    if name.contains(|c: char| c.is_control() || r#"<>:"/\|?*"#.contains(c)) {
        return Some(r#"Names can't contain < > : " / \ | ? *"#.to_string());
    }
    if stem.trim().is_empty() || name.starts_with('.') {
        return Some("The name is empty or starts with a dot".to_string());
    }
    let device = name.split('.').next()?.trim().to_uppercase();
    let numbered = |prefix| {
        let number = device.strip_prefix(prefix);
        number.is_some_and(|n: &str| n.len() == 1 && ("1"..="9").contains(&n))
    };
    if RESERVED.contains(&device.as_str()) || numbered("COM") || numbered("LPT") {
        return Some(format!("Windows doesn't allow the name {device}"));
    }
    None
}

#[cfg(test)]
#[path = "rename_tests.rs"]
mod tests;
