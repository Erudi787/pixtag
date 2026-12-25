use super::*;
use crate::library::{Filter, Query};
use crate::scan::scan;
use crate::tags::Targets;
use std::collections::BTreeMap;
use tempfile::TempDir;

struct Fixture {
    dir: TempDir,
    folder: PathBuf,
    root: i64,
    library: Library,
}

impl Fixture {
    /// A scanned folder of photos whose contents are their original names.
    fn new(names: &[&str]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Photos");
        fs::create_dir(&folder).unwrap();
        for name in names {
            fs::write(folder.join(name), name).unwrap();
        }
        let library = Library::open(&dir.path().join("data")).unwrap();
        let root = library.add_root(&folder).unwrap();
        scan(&library, root, true, &|_| {}).unwrap();
        Self {
            dir,
            folder,
            root,
            library,
        }
    }

    /// Closes the library as a crash would, and opens it again.
    fn restart(self) -> Self {
        drop(self.library);
        let library = Library::open(&self.dir.path().join("data")).unwrap();
        Self { library, ..self }
    }

    fn renames(&self, pairs: &[(&str, &str)]) -> Vec<Rename> {
        let photos = self.library.photos(&Query::default()).unwrap();
        let id = |old: &str| photos.iter().find(|p| p.name == old).unwrap().id;
        pairs
            .iter()
            .map(|(old, new)| Rename {
                id: id(old),
                name: new.to_string(),
            })
            .collect()
    }

    fn rename(&self, pairs: &[(&str, &str)]) -> Result<Renamed> {
        self.library.rename_photos(&self.renames(pairs))
    }

    fn problems(&self, pairs: &[(&str, &str)]) -> Vec<String> {
        let problems = self.library.check_rename(&self.renames(pairs)).unwrap();
        problems.into_iter().map(|p| p.message).collect()
    }

    /// Every file in the folder, with its contents.
    fn disk(&self) -> BTreeMap<String, String> {
        fs::read_dir(&self.folder)
            .unwrap()
            .map(|entry| {
                let path = entry.unwrap().path();
                (file_name(&path), fs::read_to_string(&path).unwrap())
            })
            .collect()
    }

    /// Checks the files on disk, and that the library lists the same.
    fn expect(&self, files: &[(&str, &str)]) {
        let expected = files.iter().map(|(n, c)| (n.to_string(), c.to_string()));
        assert_eq!(self.disk(), expected.collect());
        let photos = self.library.photos(&Query::default()).unwrap();
        let mut listed: Vec<_> = photos.iter().map(|p| p.name.as_str()).collect();
        let mut names: Vec<_> = files.iter().map(|(name, _)| *name).collect();
        listed.sort();
        names.sort();
        assert_eq!(listed, names);
        for photo in &photos {
            assert_eq!(photo.path, to_text(&self.folder.join(&photo.name)).unwrap());
        }
    }

    fn begin(&self, pairs: &[(&str, &str)]) -> Batch {
        let ids = self.renames(pairs);
        let ops = pairs.iter().zip(ids).map(|((old, new), rename)| Op {
            photo_id: rename.id,
            old: old.to_string(),
            new: new.to_string(),
        });
        let ops = ops.collect();
        self.library.record(self.folder.clone(), ops, None).unwrap()
    }
}

const SWAP: [(&str, &str); 3] = [("a.jpg", "b.jpg"), ("b.jpg", "c.jpg"), ("c.jpg", "a.jpg")];
const BEFORE: [(&str, &str); 3] = [("a.jpg", "a.jpg"), ("b.jpg", "b.jpg"), ("c.jpg", "c.jpg")];
const AFTER: [(&str, &str); 3] = [("a.jpg", "c.jpg"), ("b.jpg", "a.jpg"), ("c.jpg", "b.jpg")];

#[test]
fn photos_can_trade_names_and_keep_their_tags() {
    let f = Fixture::new(&["a.jpg", "b.jpg", "c.jpg"]);
    let a = f.renames(&[("a.jpg", "")])[0].id;
    let target = Targets {
        photo_ids: vec![a],
        ..Targets::default()
    };
    f.library.add_tag(&target, "beach").unwrap();
    assert_eq!(f.rename(&SWAP).unwrap().count, 3);
    f.expect(&AFTER);
    let tagged = |f: &Fixture| {
        let photos = f.library.photos(&Query::default()).unwrap();
        let photo = photos.into_iter().find(|p| !p.tag_ids.is_empty());
        photo.unwrap().name
    };
    assert_eq!(tagged(&f), "b.jpg");

    // The next scan has nothing left to find out.
    let summary = scan(&f.library, f.root, true, &|_| {}).unwrap();
    assert_eq!((summary.moved, summary.added, summary.missing), (0, 0, 0));
    assert_eq!(tagged(&f), "b.jpg");
}

#[test]
fn undo_goes_back_one_rename_at_a_time_even_after_a_restart() {
    let f = Fixture::new(&["a.jpg", "b.jpg", "c.jpg"]);
    let first = f.rename(&SWAP).unwrap();
    let second = f.rename(&[("a.jpg", "Z.jpg")]).unwrap();
    let f = f.restart();
    assert_eq!(f.library.last_rename(f.root).unwrap(), Some(second));
    let last = f.library.last_rename(f.root).unwrap().unwrap().batch;
    assert_eq!(f.library.undo_rename(last).unwrap(), 1);
    f.expect(&AFTER);
    assert!(f.library.undo_rename(last).is_err());
    assert_eq!(f.library.last_rename(f.root).unwrap().unwrap(), first);
    f.library.undo_rename(first.batch).unwrap();
    f.expect(&BEFORE);
    assert_eq!(f.library.last_rename(f.root).unwrap(), None);
}

#[test]
fn undo_refuses_when_something_is_in_the_way() {
    let f = Fixture::new(&["a.jpg", "b.jpg"]);
    let batch = f.rename(&[("a.jpg", "1.jpg"), ("b.jpg", "2.jpg")]).unwrap();
    fs::write(f.folder.join("a.jpg"), "someone else's").unwrap();
    let error = f.library.undo_rename(batch.batch).unwrap_err().to_string();
    assert!(error.contains("already exists"), "{error}");
    fs::remove_file(f.folder.join("a.jpg")).unwrap();
    fs::rename(f.folder.join("2.jpg"), f.folder.join("3.jpg")).unwrap();
    scan(&f.library, f.root, true, &|_| {}).unwrap();
    assert!(f.library.undo_rename(batch.batch).is_err());
    f.expect(&[("1.jpg", "a.jpg"), ("3.jpg", "b.jpg")]);
}

#[test]
fn reports_every_kind_of_conflict() {
    let f = Fixture::new(&["a.jpg", "b.jpg", "c.jpg"]);
    fs::write(f.folder.join("Notes.jpg.txt"), "").unwrap();
    let one = |old: &str, new: &str| f.problems(&[(old, new)]).join("");
    assert!(one("a.jpg", "B.jpg").contains("already exists"));
    assert!(one("a.jpg", "a.png").contains("file type"));
    assert!(one("a.jpg", "a?.jpg").contains("can't contain"));
    assert!(one("a.jpg", "../a.jpg").contains("can't contain"));
    assert!(one("a.jpg", " .jpg").contains("empty"));
    assert!(one("a.jpg", "con.jpg").contains("Windows"));
    assert!(one("a.jpg", "COM1.x.jpg").contains("Windows"));
    assert!(one("a.jpg", &format!("{}.jpg", "x".repeat(250))).contains("too long"));
    assert_eq!(
        f.problems(&[("a.jpg", "x.jpg"), ("b.jpg", "X.jpg")]).len(),
        2
    );
    for fine in ["A.jpg", "a.jpg", "com10.jpg", "été 1.jpg"] {
        assert_eq!(one("a.jpg", fine), "", "{fine}");
    }
    assert!(f.rename(&[("a.jpg", "b.jpg")]).is_err());
    assert!(f.rename(&[("a.jpg", "a.jpg")]).is_err(), "nothing to do");
    fs::remove_file(f.folder.join("a.jpg")).unwrap();
    assert!(one("a.jpg", "z.jpg").contains("gone"));
    // Its name is free on disk, though the library still lists it.
    f.rename(&[("b.jpg", "a.jpg")]).unwrap();
    let photos = f.library.photos(&Query::default()).unwrap();
    assert_eq!(photos.len(), 2);
}

#[test]
fn changes_only_letter_case() {
    let f = Fixture::new(&["a.jpg", "b.jpg"]);
    f.rename(&[("a.jpg", "A.jpg")]).unwrap();
    f.expect(&[("A.jpg", "a.jpg"), ("b.jpg", "b.jpg")]);
}

#[test]
fn photos_from_different_folders_are_refused() {
    let f = Fixture::new(&["a.jpg"]);
    fs::create_dir(f.folder.join("Sub")).unwrap();
    fs::write(f.folder.join("Sub/b.jpg"), "b").unwrap();
    scan(&f.library, f.root, true, &|_| {}).unwrap();
    assert!(f.rename(&[("a.jpg", "1.jpg"), ("b.jpg", "2.jpg")]).is_err());
    assert_eq!(f.library.folders(&Filter::default()).unwrap().len(), 2);
}

#[cfg(windows)]
#[test]
fn a_file_in_use_stops_the_whole_batch() {
    use std::os::windows::fs::OpenOptionsExt;
    let f = Fixture::new(&["a.jpg", "b.jpg", "c.jpg"]);
    let in_use = fs::File::options()
        .read(true)
        .share_mode(1) // reading only, as many programs do
        .open(f.folder.join("b.jpg"))
        .unwrap();
    let error = format!("{:#}", f.rename(&SWAP).unwrap_err());
    assert!(error.contains("Nothing was renamed"), "{error}");
    f.expect(&BEFORE);
    drop(in_use);
    f.rename(&SWAP).unwrap();
    f.expect(&AFTER);
}

#[test]
fn never_replaces_a_file_that_appears_midway() {
    let f = Fixture::new(&["a.jpg", "b.jpg", "c.jpg"]);
    let renames = f.renames(&[("a.jpg", "1.jpg"), ("b.jpg", "2.jpg")]);
    let (folder, ops, problems) = f.library.plan(&renames).unwrap();
    assert!(problems.is_empty());
    fs::write(f.folder.join("2.jpg"), "new arrival").unwrap();
    let error = f.library.execute(folder, ops, None).unwrap_err();
    assert!(format!("{error:#}").contains("Nothing was renamed"));
    let mut disk = f.disk();
    assert_eq!(disk.remove("2.jpg").unwrap(), "new arrival");
    assert_eq!(disk.len(), 3);
    assert!(disk.iter().all(|(name, contents)| name == contents));
    assert_eq!(f.library.last_rename(f.root).unwrap(), None);
}

/// Cuts a rename short after every possible step, then starts pixtag again.
#[test]
fn recovers_from_a_crash_at_any_point() {
    for step in 0..=7 {
        let f = Fixture::new(&["a.jpg", "b.jpg", "c.jpg"]);
        let batch = f.begin(&SWAP);
        for (i, op) in batch.ops.iter().enumerate().take(step) {
            fs::rename(f.folder.join(&op.old), batch.temporary(i)).unwrap();
        }
        if step > 3 {
            f.library.set_state(&batch, "in").unwrap();
            for (i, op) in batch.ops.iter().enumerate().take(step - 4) {
                fs::rename(batch.temporary(i), f.folder.join(&op.new)).unwrap();
            }
        }
        let f = f.restart();
        f.expect(if step > 3 { &AFTER } else { &BEFORE });
        assert_eq!(f.library.last_rename(f.root).unwrap().is_some(), step > 3);
        let summary = scan(&f.library, f.root, true, &|_| {}).unwrap();
        assert_eq!((summary.moved, summary.added, summary.missing), (0, 0, 0));
    }
}

#[test]
fn recovery_waits_for_an_unavailable_folder() {
    let f = Fixture::new(&["a.jpg", "b.jpg", "c.jpg"]);
    let batch = f.begin(&SWAP);
    batch.move_out().unwrap();
    let away = f.folder.with_file_name("Away");
    fs::rename(&f.folder, &away).unwrap();
    let f = f.restart();
    fs::rename(&away, &f.folder).unwrap();
    scan(&f.library, f.root, true, &|_| {}).unwrap();
    f.expect(&BEFORE);
}
