//! Notices changes in the library's folders, through the notifications that the
//! operating system sends. Nothing is checked while nothing happens.

use crate::image_file::is_supported;
use crate::library::{Library, is_within, path_key};
use crate::scan::is_skipped;
use anyhow::Result;
use notify::event::{EventKind, RemoveKind};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// Changes are reported once there were no more for this long, so that files
/// have been copied completely.
const QUIET: Duration = Duration::from_secs(2);

type Watched = Arc<Mutex<HashMap<PathBuf, i64>>>;

pub struct FolderWatch {
    watcher: Mutex<RecommendedWatcher>,
    /// The folders being watched, and their ids.
    watched: Watched,
    library: Arc<Library>,
}

impl FolderWatch {
    /// Calls `on_change` with the ids of library folders in which something
    /// changed, until this is dropped.
    pub fn start(
        library: Arc<Library>,
        on_change: impl Fn(Vec<i64>) + Send + 'static,
    ) -> Result<Self> {
        let (sender, events) = mpsc::channel();
        let watcher = notify::recommended_watcher(sender)?;
        let watched = Watched::default();
        let watch = Self {
            watcher: Mutex::new(watcher),
            watched: watched.clone(),
            library: library.clone(),
        };
        watch.update()?;
        std::thread::spawn(move || listen(&library, &watched, &events, on_change));
        Ok(watch)
    }

    /// Watches exactly the folders that are in the library now. One that cannot
    /// be reached is skipped, and tried again the next time.
    pub fn update(&self) -> Result<()> {
        let roots: HashMap<PathBuf, i64> = self
            .library
            .roots()?
            .into_iter()
            .map(|(id, path)| (path, id))
            .collect();
        let mut watcher = self.watcher.lock().unwrap_or_else(|e| e.into_inner());
        let old: Vec<PathBuf> = lock(&self.watched).keys().cloned().collect();
        for path in old.iter().filter(|path| !roots.contains_key(*path)) {
            let _ = watcher.unwatch(path);
            lock(&self.watched).remove(path);
        }
        for (path, id) in roots {
            if !lock(&self.watched).contains_key(&path)
                && watcher.watch(&path, RecursiveMode::Recursive).is_ok()
            {
                lock(&self.watched).insert(path, id);
            }
        }
        Ok(())
    }
}

fn lock(watched: &Watched) -> MutexGuard<'_, HashMap<PathBuf, i64>> {
    watched.lock().unwrap_or_else(|e| e.into_inner())
}

fn listen(
    library: &Library,
    watched: &Watched,
    events: &Receiver<notify::Result<Event>>,
    on_change: impl Fn(Vec<i64>),
) {
    while let Ok(first) = events.recv() {
        let mut changed = affected(library, watched, first);
        let mut due = Instant::now() + QUIET;
        while !changed.is_empty() {
            match events.recv_timeout(due.saturating_duration_since(Instant::now())) {
                Ok(event) => {
                    let more = affected(library, watched, event);
                    // Other files being written must not hold this up.
                    if !more.is_empty() {
                        due = Instant::now() + QUIET;
                        changed.extend(more);
                    }
                }
                Err(RecvTimeoutError::Timeout) => {
                    on_change(changed.drain().collect());
                }
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
    }
}

/// Ids of the library folders that an event matters to.
fn affected(library: &Library, watched: &Watched, event: notify::Result<Event>) -> HashSet<i64> {
    let mut watched = lock(watched);
    let Ok(event) = event else {
        // Something was lost, so anything may have changed.
        return watched.values().copied().collect();
    };
    if event.need_rescan() {
        return watched.values().copied().collect();
    }
    if matches!(event.kind, EventKind::Access(_)) {
        return HashSet::new();
    }
    let mut ids = HashSet::new();
    for path in &event.paths {
        let Some((root, id)) = watched
            .iter()
            .find(|(root, _)| is_within(path, root))
            .map(|(root, id)| (root.clone(), *id))
        else {
            continue;
        };
        if path_key(path) == path_key(&root) {
            if matches!(
                event.kind,
                EventKind::Remove(RemoveKind::Any | RemoveKind::Folder)
            ) {
                // Watching has ended, and has to start over if the folder returns.
                watched.remove(&root);
                ids.insert(id);
            }
        } else if matters(library, path, &root) {
            ids.insert(id);
        }
    }
    ids
}

fn matters(library: &Library, path: &Path, root: &Path) -> bool {
    let skipped = path
        .ancestors()
        .take_while(|folder| path_key(folder) != path_key(root))
        .any(|folder| is_skipped(folder, &library.data_dir));
    if skipped {
        return false;
    }
    if is_supported(path) || path.is_dir() {
        return true;
    }
    // What is gone may have been a folder, whose name can look like a file's.
    !path.exists() && library.has_folder(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    struct Fixture {
        dir: TempDir,
        root: PathBuf,
        id: i64,
        library: Arc<Library>,
        watch: FolderWatch,
        changes: Receiver<Vec<i64>>,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        // Temporary folders start with a dot, which only matters below the root.
        let root = dir.path().join("Photos");
        fs::create_dir_all(root.join("My.Trip")).unwrap();
        fs::write(root.join("My.Trip").join("old.jpg"), "x").unwrap();
        let library = Arc::new(Library::open(&root.join("data")).unwrap());
        let id = library.add_root(&root).unwrap();
        crate::scan::scan(&library, id, true, &|_| {}).unwrap();
        let (sender, changes) = mpsc::channel();
        let watch =
            FolderWatch::start(library.clone(), move |ids| sender.send(ids).unwrap()).unwrap();
        Fixture {
            dir,
            root,
            id,
            library,
            watch,
            changes,
        }
    }

    impl Fixture {
        fn reported(&self) -> bool {
            match self.changes.recv_timeout(QUIET + Duration::from_secs(1)) {
                Ok(ids) => {
                    assert_eq!(ids, [self.id]);
                    true
                }
                Err(_) => false,
            }
        }
    }

    #[test]
    fn reports_a_burst_of_changes_once() {
        let f = fixture();
        for i in 0..20 {
            fs::write(f.root.join(format!("{i}.jpg")), "x").unwrap();
        }
        assert!(f.reported());
        assert!(!f.reported());
        // Gone at once, and named like a file.
        fs::rename(f.root.join("My.Trip"), f.dir.path().join("away")).unwrap();
        assert!(f.reported());
    }

    #[test]
    fn ignores_what_the_library_does_not_list() {
        let f = fixture();
        fs::write(f.root.join("notes.txt"), "x").unwrap();
        fs::remove_file(f.root.join("notes.txt")).unwrap();
        fs::write(f.root.join("data").join("thumbs").join("t.jpg"), "x").unwrap();
        fs::create_dir(f.root.join(".hidden")).unwrap();
        fs::write(f.root.join(".hidden").join("a.jpg"), "x").unwrap();
        fs::read(f.root.join("My.Trip").join("old.jpg")).unwrap();
        assert!(!f.reported());
    }

    #[test]
    fn stops_for_removed_folders_and_starts_for_added_ones() {
        let f = fixture();
        f.library.remove_root(f.id).unwrap();
        f.watch.update().unwrap();
        fs::write(f.root.join("a.jpg"), "x").unwrap();
        assert!(!f.reported());
        f.library.add_root(&f.root).unwrap();
        f.watch.update().unwrap();
        fs::write(f.root.join("b.jpg"), "x").unwrap();
        assert!(f.reported());
    }
}
