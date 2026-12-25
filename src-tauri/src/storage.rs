//! Moves pixtag's own data to another folder, or switches to data that is
//! already there. The old folder is only read, so nothing can get lost.

use crate::library::{Library, is_within, path_key};
use crate::scan::{Progress, Stage};
use anyhow::{Context, Result, bail};
use rayon::prelude::*;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, DirEntry};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

/// Made inside the chosen folder if that has other things in it.
const SUBFOLDER: &str = "pixtag-data";
const PREFERENCES: &str = "preferences.json";

#[derive(Serialize, Debug, PartialEq)]
pub struct Destination {
    pub path: PathBuf,
    /// Whether a pixtag library is there already.
    pub existing: bool,
}

/// Works out which folder to use when the user picks this one. `current` is the
/// folder of the open library.
pub fn destination(chosen: &Path, current: Option<&Path>) -> Result<Destination> {
    if !chosen.is_absolute() {
        bail!("{} is not a folder", chosen.display());
    }
    let chosen: PathBuf = chosen.components().collect();
    for path in [chosen.clone(), chosen.join(SUBFOLDER)] {
        if let Some(current) = current {
            if path_key(&path) == path_key(current) {
                bail!("pixtag already keeps its data in {}", path.display());
            }
            if is_within(&path, current) {
                bail!("Choose a folder outside of {}", current.display());
            }
        }
        let existing = is_library(&path);
        if existing || is_free(&path)? {
            return Ok(Destination { path, existing });
        }
    }
    bail!(
        "{} has other files in it. Choose another folder",
        chosen.join(SUBFOLDER).display()
    )
}

/// Whether nothing is in the way of using this folder.
fn is_free(path: &Path) -> Result<bool> {
    if !path.try_exists()? {
        return Ok(true);
    }
    let mut entries =
        fs::read_dir(path).with_context(|| format!("Could not open {}", path.display()))?;
    Ok(entries.next().is_none())
}

/// Looks inside, as other programs may have a `library.db` too.
pub fn is_library(folder: &Path) -> bool {
    let check = || -> rusqlite::Result<bool> {
        let conn = Connection::open_with_flags(
            folder.join("library.db"),
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.query_row(
            "SELECT count(*) = 3 FROM sqlite_master WHERE type = 'table'
                 AND name IN ('folders', 'photos', 'photo_tags')",
            [],
            |r| r.get(0),
        )
    };
    check().unwrap_or(false)
}

/// Copies the library to a free folder, checks the copy, and hands it to
/// `switch`. If anything fails, the copy is deleted and all stays as it was.
pub fn copy_library(
    library: &Library,
    target: &Path,
    preferences: &HashMap<String, String>,
    on_progress: &(dyn Fn(Progress) + Sync),
    switch: impl FnOnce(Library) -> Result<()>,
) -> Result<()> {
    let _busy = library.begin_exclusive()?;
    if !is_free(target)? {
        bail!("{} is not empty", target.display());
    }
    let is_new = !target.exists();
    let copy = || -> Result<()> {
        let thumbs = target.join("thumbs");
        fs::create_dir_all(&thumbs)?;
        copy_files(&library.thumbs_dir, &thumbs, on_progress)?;
        fs::write(target.join(PREFERENCES), serde_json::to_vec(preferences)?)?;
        // Held until after the switch, so no change is made to the old one only.
        let conn = library.conn();
        let file = target.join("library.db");
        conn.execute("VACUUM INTO ?1", [file.to_string_lossy()])?;
        let copy = Library::open(target)?;
        compare(&conn, &copy.conn())?;
        switch(copy)
    };
    copy()
        .inspect_err(|_| {
            // All of this was made above, as the folder was empty.
            let _ = fs::remove_dir_all(target.join("thumbs"));
            for name in [
                PREFERENCES,
                "library.db",
                "library.db-wal",
                "library.db-shm",
            ] {
                let _ = fs::remove_file(target.join(name));
            }
            if is_new {
                let _ = fs::remove_dir(target);
            }
        })
        .with_context(|| {
            format!(
                "Could not copy to {}. Nothing was changed",
                target.display()
            )
        })
}

fn copy_files(from: &Path, to: &Path, on_progress: &(dyn Fn(Progress) + Sync)) -> Result<()> {
    let files: Vec<DirEntry> = fs::read_dir(from)?.collect::<std::io::Result<_>>()?;
    let done = AtomicUsize::new(0);
    files.par_iter().try_for_each(|file| {
        if file.file_type()?.is_file() {
            fs::copy(file.path(), to.join(file.file_name()))?;
        }
        on_progress(Progress {
            stage: Stage::Copying,
            done: done.fetch_add(1, Ordering::Relaxed) + 1,
            total: files.len(),
        });
        Ok(())
    })
}

/// Fails unless both have the same number of everything.
fn compare(old: &Connection, new: &Connection) -> Result<()> {
    let check: String = new.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    let count = |conn: &Connection, table: &str| -> rusqlite::Result<i64> {
        conn.query_row(&format!("SELECT count(*) FROM \"{table}\""), [], |r| {
            r.get(0)
        })
    };
    let tables: Vec<String> = old
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for table in &tables {
        if check != "ok" || count(old, table)? != count(new, table)? {
            bail!("The copy is not complete");
        }
    }
    Ok(())
}

/// Settings of the window that were brought along by a move, as a script that
/// puts them back. The window's own storage cannot be copied while it is open.
pub fn take_preferences(data_dir: &Path) -> Option<String> {
    let file = data_dir.join(PREFERENCES);
    let text = fs::read_to_string(&file).ok()?;
    let _ = fs::remove_file(file);
    let saved: HashMap<String, String> = serde_json::from_str(&text).ok()?;
    let json = serde_json::to_string(&saved).ok()?;
    Some(format!(
        "try {{ for (const [key, value] of Object.entries({json}))
            if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
        }} catch {{}}"
    ))
}

/// How much there is to copy, in bytes.
pub fn size(data_dir: &Path) -> u64 {
    let files = |folder: &Path| fs::read_dir(folder).into_iter().flatten().flatten();
    files(data_dir)
        .chain(files(&data_dir.join("thumbs")))
        .filter_map(|file| file.metadata().ok())
        .filter(|metadata| metadata.is_file())
        .map(|metadata| metadata.len())
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::Query;
    use tempfile::TempDir;

    fn fixture() -> (TempDir, Library) {
        let dir = tempfile::tempdir().unwrap();
        let photos = dir.path().join("Photos");
        fs::create_dir(&photos).unwrap();
        image::RgbImage::new(8, 8)
            .save(photos.join("a.png"))
            .unwrap();
        let library = Library::open(&dir.path().join("old")).unwrap();
        let id = library.add_root(&photos).unwrap();
        crate::scan::scan(&library, id, true, &|_| {}).unwrap();
        library.create_playlist("Trip").unwrap();
        (dir, library)
    }

    fn names(folder: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(folder)
            .unwrap()
            .map(|file| file.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn picks_a_folder_without_touching_what_is_there() {
        let (dir, library) = fixture();
        let current = Some(library.data_dir.as_path());
        let pick = |name: &str| destination(&dir.path().join(name), current);

        fs::create_dir(dir.path().join("empty")).unwrap();
        let free = |path: PathBuf| Destination {
            path,
            existing: false,
        };
        assert_eq!(pick("empty").unwrap(), free(dir.path().join("empty")));
        assert_eq!(
            pick("Photos").unwrap(),
            free(dir.path().join("Photos").join(SUBFOLDER))
        );
        assert!(pick("old").is_err());
        assert!(pick("old/thumbs").is_err());

        // Its own library is found again, also through the folder above.
        let other = dir.path().join("other");
        drop(Library::open(&other.join(SUBFOLDER)).unwrap());
        fs::write(other.join("notes.txt"), "x").unwrap();
        let found = pick("other").unwrap();
        assert_eq!((found.path, found.existing), (other.join(SUBFOLDER), true));

        // Another program's file of the same name is not a library.
        let foreign = dir.path().join("foreign");
        fs::create_dir(&foreign).unwrap();
        Connection::open(foreign.join("library.db"))
            .unwrap()
            .execute_batch("CREATE TABLE songs(id)")
            .unwrap();
        assert_eq!(pick("foreign").unwrap(), free(foreign.join(SUBFOLDER)));

        let full = dir.path().join("full").join(SUBFOLDER);
        fs::create_dir_all(&full).unwrap();
        fs::write(full.join("x.txt"), "x").unwrap();
        assert!(pick("full").is_err());
    }

    #[test]
    fn copies_everything_and_leaves_the_old_library_alone() {
        let (dir, library) = fixture();
        let before = names(&library.thumbs_dir);
        let target = dir.path().join("new");
        let preferences = HashMap::from([("sort".to_string(), "</script>'\"".to_string())]);
        let mut copy = None;
        copy_library(&library, &target, &preferences, &|_| {}, |new| {
            copy = Some(new);
            Ok(())
        })
        .unwrap();
        let copy = copy.unwrap();
        assert_eq!(names(&copy.thumbs_dir), before);
        assert_eq!(copy.playlists().unwrap().len(), 1);
        let photos = copy.photos(&Query::default()).unwrap();
        let thumb = photos[0].thumb.as_ref().unwrap();
        assert!(thumb.starts_with(&target) && thumb.exists());
        assert_eq!(names(&library.thumbs_dir), before);
        assert_eq!(library.photos(&Query::default()).unwrap().len(), 1);

        assert!(take_preferences(&target).unwrap().contains("sort"));
        assert!(take_preferences(&target).is_none());
    }

    #[test]
    fn a_failed_copy_leaves_nothing_behind() {
        let (dir, library) = fixture();
        let none = HashMap::new();
        let fail = |target: &Path| {
            copy_library(&library, target, &none, &|_| {}, |_| bail!("no")).unwrap_err()
        };
        let target = dir.path().join("new");
        fail(&target);
        assert!(!target.exists());
        fs::create_dir(&target).unwrap();
        fail(&target);
        assert!(names(&target).is_empty());

        // Never writes into a folder that is in use.
        fs::write(target.join("mine.txt"), "x").unwrap();
        fail(&target);
        assert_eq!(names(&target), ["mine.txt"]);
        assert_eq!(library.photos(&Query::default()).unwrap().len(), 1);
    }
}
