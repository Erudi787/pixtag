use super::*;
use crate::library::{Filter, Kind, Query, Sort};
use crate::tags::Targets;
use image::{Rgb, RgbImage, Rgba, RgbaImage};
use std::time::{Duration, SystemTime};
use tempfile::TempDir;

struct Fixture {
    _dir: TempDir,
    root: PathBuf,
    library: Library,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Photos");
        fs::create_dir(&root).unwrap();
        let library = Library::open(&dir.path().join("data")).unwrap();
        Self {
            _dir: dir,
            root,
            library,
        }
    }

    /// Adds the root and scans it.
    fn start(&self) -> (i64, Summary) {
        let id = self.library.add_root(&self.root).unwrap();
        (id, self.scan(id))
    }

    fn scan(&self, id: i64) -> Summary {
        scan(&self.library, id, true, &|_| {}).unwrap()
    }

    fn photo(&self, name: &str, shade: u8) -> PathBuf {
        let path = self.root.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        RgbImage::from_pixel(640, 400, Rgb([shade, 90, 40]))
            .save(&path)
            .unwrap();
        path
    }

    fn id_of(&self, name: &str) -> i64 {
        let photos = self.library.photos(&Query::default()).unwrap();
        let mut found = photos.iter().filter(|p| p.name == name);
        let id = found.next().unwrap_or_else(|| panic!("no {name}")).id;
        assert!(found.next().is_none(), "duplicate {name}");
        id
    }

    fn names(&self) -> Vec<String> {
        let mut names: Vec<_> = self
            .library
            .photos(&Query::default())
            .unwrap()
            .into_iter()
            .map(|p| p.name)
            .collect();
        names.sort();
        names
    }
}

/// Edits made within one clock tick could otherwise share a modified time.
fn touch(path: &Path, seconds: u64) {
    fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000 + seconds))
        .unwrap();
}

/// A JPEG with EXIF: rotated 90 degrees, taken 2024-05-06 07:08:09.
fn write_exif_jpeg(path: &Path) {
    use exif::{Field, In, Rational, Tag, Value, experimental::Writer};
    let fields = [
        Field {
            tag: Tag::Orientation,
            ifd_num: In::PRIMARY,
            value: Value::Short(vec![6]),
        },
        Field {
            tag: Tag::DateTimeOriginal,
            ifd_num: In::PRIMARY,
            value: Value::Ascii(vec![b"2024:05:06 07:08:09".to_vec()]),
        },
        Field {
            tag: Tag::Make,
            ifd_num: In::PRIMARY,
            value: Value::Ascii(vec![b"Canon".to_vec()]),
        },
        Field {
            tag: Tag::Model,
            ifd_num: In::PRIMARY,
            value: Value::Ascii(vec![b"Canon EOS R6 ".to_vec()]),
        },
        Field {
            tag: Tag::FNumber,
            ifd_num: In::PRIMARY,
            value: Value::Rational(vec![Rational { num: 28, denom: 10 }]),
        },
        Field {
            tag: Tag::ExposureTime,
            ifd_num: In::PRIMARY,
            value: Value::Rational(vec![Rational {
                num: 10,
                denom: 1250,
            }]),
        },
        Field {
            tag: Tag::PhotographicSensitivity,
            ifd_num: In::PRIMARY,
            value: Value::Short(vec![400]),
        },
        Field {
            tag: Tag::FocalLength,
            ifd_num: In::PRIMARY,
            value: Value::Rational(vec![Rational { num: 0, denom: 1 }]),
        },
    ];
    let mut writer = Writer::new();
    fields.iter().for_each(|f| writer.push_field(f));
    let mut tiff = std::io::Cursor::new(Vec::new());
    writer.write(&mut tiff, false).unwrap();
    let mut segment = b"Exif\0\0".to_vec();
    segment.extend(tiff.into_inner());

    let mut jpeg = std::io::Cursor::new(Vec::new());
    RgbImage::from_pixel(640, 400, Rgb([1, 2, 3]))
        .write_to(&mut jpeg, image::ImageFormat::Jpeg)
        .unwrap();
    let jpeg = jpeg.into_inner();
    let mut out = jpeg[..2].to_vec();
    out.extend([0xFF, 0xE1]);
    out.extend(((segment.len() + 2) as u16).to_be_bytes());
    out.extend(segment);
    out.extend(&jpeg[2..]);
    fs::write(path, out).unwrap();
}

#[test]
fn indexes_photos_and_skips_the_rest() {
    let f = Fixture::new();
    f.photo("a.jpg", 1);
    f.photo("Trip/b.PNG", 2);
    f.photo(".hidden/c.jpg", 3);
    fs::write(f.root.join("notes.txt"), "hi").unwrap();

    let (id, summary) = f.start();
    assert_eq!(summary.added, 2);
    assert_eq!(f.names(), ["a.jpg", "b.PNG"]);
    let photo = &f.library.photos(&Query::default()).unwrap()[0];
    assert_eq!((photo.width, photo.height), (Some(640), Some(400)));
    let thumb = image::open(photo.thumb.as_ref().unwrap()).unwrap();
    assert_eq!((thumb.width(), thumb.height()), (320, 200));

    let folders = f.library.folders(&Filter::default()).unwrap();
    assert_eq!(folders.len(), 2);
    assert_eq!(folders[1].parent_id, Some(id));
    assert_eq!(
        f.library
            .photos(&Query {
                folder_id: Some(folders[1].id),
                ..Query::default()
            })
            .unwrap()
            .len(),
        1
    );
    // A folder lists only its own photos; subfolders are opened separately.
    let direct = f
        .library
        .photos(&Query {
            folder_id: Some(id),
            ..Query::default()
        })
        .unwrap();
    assert_eq!(direct.len(), 1);
    assert_eq!(direct[0].name, "a.jpg");
    assert_eq!(folders[0].cover, direct[0].thumb);

    assert_eq!(f.scan(id), Summary::default(), "a rescan finds nothing new");
}

#[test]
fn reads_exif_date_and_orientation() {
    let f = Fixture::new();
    write_exif_jpeg(&f.root.join("phone.jpg"));
    f.start();
    let photo = &f.library.photos(&Query::default()).unwrap()[0];
    assert_eq!(photo.date, "2024-05-06T07:08:09");
    assert_eq!((photo.width, photo.height), (Some(400), Some(640)));
    let thumb = image::open(photo.thumb.as_ref().unwrap()).unwrap();
    assert_eq!((thumb.width(), thumb.height()), (200, 320));
}

#[test]
fn keeps_transparency_and_small_sizes() {
    let f = Fixture::new();
    RgbaImage::from_pixel(50, 40, Rgba([9, 9, 9, 100]))
        .save(f.root.join("icon.png"))
        .unwrap();
    f.start();
    let photo = &f.library.photos(&Query::default()).unwrap()[0];
    let thumb = image::open(photo.thumb.as_ref().unwrap()).unwrap();
    assert_eq!((thumb.width(), thumb.height()), (50, 40));
    assert_eq!(thumb.to_rgba8().get_pixel(0, 0).0[3], 100);
}

#[test]
fn moved_and_renamed_photos_keep_their_identity() {
    let f = Fixture::new();
    let a = f.photo("a.jpg", 1);
    let b = f.photo("b.jpg", 2);
    let (root, _) = f.start();
    let (id_a, id_b) = (f.id_of("a.jpg"), f.id_of("b.jpg"));

    fs::create_dir(f.root.join("Sub")).unwrap();
    fs::rename(&a, f.root.join("Sub/renamed.jpg")).unwrap();
    fs::rename(&b, f.root.join("B.JPG")).unwrap();
    let summary = f.scan(root);
    assert_eq!((summary.moved, summary.added, summary.missing), (1, 0, 0));
    assert_eq!(f.id_of("renamed.jpg"), id_a);
    assert_eq!(f.id_of("B.JPG"), id_b);
}

#[test]
fn photos_that_swap_names_keep_their_identity() {
    let f = Fixture::new();
    let a = f.photo("a.jpg", 1);
    let b = f.photo("b.jpg", 200);
    touch(&a, 1);
    touch(&b, 2);
    let (root, _) = f.start();
    let (id_a, id_b) = (f.id_of("a.jpg"), f.id_of("b.jpg"));

    let temp = f.root.join("temp");
    fs::rename(&a, &temp).unwrap();
    fs::rename(&b, &a).unwrap();
    fs::rename(&temp, &b).unwrap();
    let summary = f.scan(root);
    assert_eq!((summary.moved, summary.added), (2, 0));
    assert_eq!((f.id_of("b.jpg"), f.id_of("a.jpg")), (id_a, id_b));
}

#[test]
fn editing_in_place_keeps_identity_and_refreshes_the_thumbnail() {
    let f = Fixture::new();
    let a = f.photo("a.jpg", 1);
    touch(&a, 1);
    let (root, _) = f.start();
    let before = f.library.photos(&Query::default()).unwrap().remove(0);
    f.photo("a.jpg", 250);
    touch(&a, 2);
    let summary = f.scan(root);
    assert_eq!((summary.changed, summary.added), (1, 0));
    let after = f.library.photos(&Query::default()).unwrap().remove(0);
    assert_eq!(before.id, after.id);
    assert_ne!(before.thumb, after.thumb);
    assert!(!before.thumb.unwrap().exists());
    assert!(after.thumb.unwrap().exists());
}

#[test]
fn overwritten_photo_is_kept_as_missing_and_can_return() {
    let f = Fixture::new();
    let a = f.photo("a.jpg", 1);
    let b = f.photo("b.jpg", 200);
    touch(&a, 1);
    touch(&b, 2);
    let saved = fs::read(&b).unwrap();
    let (root, _) = f.start();
    let (id_a, id_b) = (f.id_of("a.jpg"), f.id_of("b.jpg"));

    fs::rename(&a, &b).unwrap(); // a replaces b
    f.scan(root);
    assert_eq!(f.names(), ["b.jpg"]);
    assert_eq!(f.id_of("b.jpg"), id_a);

    fs::write(f.root.join("restored.jpg"), saved).unwrap();
    f.scan(root);
    assert_eq!(f.id_of("restored.jpg"), id_b);
    assert_eq!(f.id_of("b.jpg"), id_a);
}

#[test]
fn copies_are_separate_photos() {
    let f = Fixture::new();
    let a = f.photo("a.jpg", 1);
    let (root, _) = f.start();
    let id = f.id_of("a.jpg");
    fs::copy(&a, f.root.join("copy.jpg")).unwrap();
    assert_eq!(f.scan(root).added, 1);
    assert_eq!(f.id_of("a.jpg"), id);
    assert_eq!(f.names().len(), 2);
}

#[test]
fn deleted_photos_go_missing_and_come_back() {
    let f = Fixture::new();
    let a = f.photo("a.jpg", 1);
    f.photo("b.jpg", 2);
    let (root, _) = f.start();
    let id = f.id_of("a.jpg");
    let bytes = fs::read(&a).unwrap();
    fs::remove_file(&a).unwrap();
    assert_eq!(f.scan(root).missing, 1);
    assert_eq!(f.names(), ["b.jpg"]);
    assert_eq!(f.scan(root).missing, 0, "reported once");
    fs::write(&a, bytes).unwrap();
    assert_eq!(f.scan(root).added, 0);
    assert_eq!(f.id_of("a.jpg"), id);
}

#[test]
fn unavailable_root_marks_nothing_missing() {
    let f = Fixture::new();
    f.photo("a.jpg", 1);
    let (root, _) = f.start();
    let away = f.root.with_file_name("Away");
    fs::rename(&f.root, &away).unwrap();
    assert!(scan(&f.library, root, true, &|_| {}).is_err());
    assert_eq!(f.names(), ["a.jpg"]);
}

#[test]
fn corrupt_photo_is_reported_and_does_not_stop_the_scan() {
    let f = Fixture::new();
    f.photo("good.jpg", 1);
    fs::write(f.root.join("bad.jpg"), b"not an image").unwrap();
    let (_, summary) = f.start();
    assert_eq!((summary.added, summary.failed), (2, 1));
    let photos = f.library.photos(&Query::default()).unwrap();
    let bad = photos.iter().find(|p| p.name == "bad.jpg").unwrap();
    assert!(bad.thumb.is_none() && bad.thumb_error.is_some());
}

#[test]
fn deleted_thumbnail_cache_is_rebuilt() {
    let f = Fixture::new();
    f.photo("a.jpg", 1);
    let (root, _) = f.start();
    let thumb = f
        .library
        .photos(&Query::default())
        .unwrap()
        .remove(0)
        .thumb
        .unwrap();
    fs::remove_file(&thumb).unwrap();
    f.scan(root);
    assert!(thumb.exists());
}

#[test]
fn overlapping_roots_do_not_duplicate_photos() {
    let f = Fixture::new();
    f.photo("Sub/a.jpg", 1);
    fs::create_dir_all(f.root.join("Empty")).unwrap();
    let sub = f.library.add_root(&f.root.join("Sub")).unwrap();
    f.library.add_root(&f.root.join("Empty")).unwrap();
    f.scan(sub);
    let id = f.id_of("a.jpg");

    let (root, summary) = f.start();
    assert_eq!(summary.added, 0);
    assert_eq!(f.id_of("a.jpg"), id);
    let folders = f.library.folders(&Filter::default()).unwrap();
    assert_eq!(folders.iter().filter(|x| x.is_root).count(), 1);
    assert!(
        folders
            .iter()
            .any(|x| x.parent_id == Some(root) && x.photo_count == 1)
    );
    assert!(f.library.add_root(&f.root.join("Sub")).is_err());
}

#[test]
fn a_similarly_named_folder_is_not_nested() {
    let f = Fixture::new();
    let other = f.root.with_file_name("Photos 2");
    fs::create_dir(&other).unwrap();
    f.start();
    f.library.add_root(&other).unwrap();
}

#[test]
fn removing_a_root_leaves_photo_files_alone() {
    let f = Fixture::new();
    let a = f.photo("Sub/a.jpg", 1);
    let (root, _) = f.start();
    f.library.remove_root(root).unwrap();
    assert!(a.exists());
    assert!(f.library.photos(&Query::default()).unwrap().is_empty());
    assert!(f.library.folders(&Filter::default()).unwrap().is_empty());
}

#[test]
fn does_not_index_its_own_thumbnails() {
    let f = Fixture::new();
    f.photo("a.jpg", 1);
    let library = Library::open(&f.root.join("data")).unwrap();
    let id = library.add_root(&f.root).unwrap();
    scan(&library, id, true, &|_| {}).unwrap();
    assert_eq!(
        scan(&library, id, true, &|_| {}).unwrap(),
        Summary::default()
    );
    assert_eq!(library.photos(&Query::default()).unwrap().len(), 1);
}

#[test]
fn only_one_scan_runs_at_a_time() {
    let f = Fixture::new();
    f.photo("a.jpg", 1);
    let id = f.library.add_root(&f.root).unwrap();
    let nested = AtomicUsize::new(0);
    scan(&f.library, id, true, &|_| {
        assert!(scan(&f.library, id, true, &|_| {}).is_err());
        nested.fetch_add(1, Ordering::Relaxed);
    })
    .unwrap();
    assert!(nested.into_inner() > 0);
    f.scan(id);
}

#[test]
fn dates_are_known_before_thumbnails_appear() {
    let f = Fixture::new();
    write_exif_jpeg(&f.root.join("phone.jpg"));
    f.photo("plain.jpg", 1);
    let id = f.library.add_root(&f.root).unwrap();
    let checked = AtomicUsize::new(0);
    scan(&f.library, id, true, &|progress| {
        if progress.stage == Stage::Thumbnails {
            let photos = f.library.photos(&Query::default()).unwrap();
            assert_eq!(photos[0].date, "2024-05-06T07:08:09");
            checked.fetch_add(1, Ordering::Relaxed);
        }
    })
    .unwrap();
    assert_eq!(checked.into_inner(), 2);
}

#[test]
fn photos_are_sorted_by_folder_then_name() {
    let f = Fixture::new();
    for (shade, name) in ["Day 10/a.jpg", "Day 2/b.jpg", "img_10.jpg", "IMG_9.jpg"]
        .iter()
        .enumerate()
    {
        f.photo(name, shade as u8);
    }
    f.start();
    let photos = f.library.photos(&Query::default()).unwrap();
    let names: Vec<_> = photos.iter().map(|p| p.name.as_str()).collect();
    assert_eq!(names, ["IMG_9.jpg", "img_10.jpg", "b.jpg", "a.jpg"]);
}

#[test]
fn describes_how_a_photo_was_taken() {
    let f = Fixture::new();
    write_exif_jpeg(&f.root.join("phone.jpg"));
    f.photo("plain.png", 1);
    f.start();
    let details = f.library.photo_details(f.id_of("phone.jpg")).unwrap();
    assert!(details.size > 0 && details.modified_ms > 0);
    let expected = image_file::Camera {
        taken_at: Some("2024-05-06T07:08:09".into()),
        camera: Some("Canon EOS R6".into()),
        aperture: Some("f/2.8".into()),
        shutter: Some("1/125 s".into()),
        iso: Some("ISO 400".into()),
        lens: None,
        focal_length: None, // recorded as zero, meaning unknown
    };
    assert_eq!(details.camera, expected);
    let plain = f.library.photo_details(f.id_of("plain.png")).unwrap();
    assert_eq!(plain.camera, image_file::Camera::default());
}

#[test]
fn only_present_library_photos_can_be_opened() {
    let f = Fixture::new();
    let a = f.photo("a.jpg", 1);
    let (root, _) = f.start();
    let id = f.id_of("a.jpg");
    assert_eq!(f.library.photo_path(id).unwrap(), a);
    assert!(f.library.photo_path(id + 1).is_err());
    fs::remove_file(&a).unwrap();
    assert!(f.library.photo_details(id).is_err());
    f.scan(root);
    assert!(f.library.photo_path(id).is_err());
}

#[test]
fn adding_a_folder_again_reuses_its_thumbnails() {
    let f = Fixture::new();
    write_exif_jpeg(&f.root.join("phone.jpg"));
    let (root, _) = f.start();
    let before = f.library.photos(&Query::default()).unwrap().remove(0);
    let thumb = before.thumb.unwrap();
    // A name from an older version, with contents only this test would write.
    let hash = thumb.file_stem().unwrap().to_str().unwrap();
    let old_name = thumb.with_file_name(format!("{hash}-7.jpg"));
    fs::rename(&thumb, &old_name).unwrap();
    fs::write(&old_name, "kept").unwrap();

    f.library.remove_root(root).unwrap();
    f.start();
    let after = f.library.photos(&Query::default()).unwrap().remove(0);
    assert_eq!(after.thumb.unwrap(), old_name);
    assert_eq!(fs::read_to_string(&old_name).unwrap(), "kept");
    assert_eq!((after.width, after.height), (Some(400), Some(640)));
}

#[test]
fn editing_one_copy_keeps_the_thumbnail_the_other_still_uses() {
    let f = Fixture::new();
    let a = f.photo("a.jpg", 1);
    let b = f.root.join("b.jpg");
    fs::copy(&a, &b).unwrap();
    let (root, _) = f.start();
    f.photo("a.jpg", 250);
    touch(&a, 5);
    f.scan(root);
    let photos = f.library.photos(&Query::default()).unwrap();
    assert_ne!(photos[0].thumb, photos[1].thumb);
    assert!(photos.iter().all(|p| p.thumb.as_ref().unwrap().exists()));
}

#[test]
fn reads_webp_with_and_without_transparency() {
    let f = Fixture::new();
    f.photo("solid.webp", 200);
    RgbaImage::from_pixel(640, 400, Rgba([200, 90, 40, 100]))
        .save(f.root.join("clear.webp"))
        .unwrap();
    assert_eq!(f.start().1.failed, 0);
    let pixel = |name: &str| {
        let photos = f.library.photos(&Query::default()).unwrap();
        let photo = photos.iter().find(|p| p.name == name).unwrap();
        assert_eq!((photo.width, photo.height), (Some(640), Some(400)));
        let thumb = image::open(photo.thumb.as_ref().unwrap()).unwrap();
        assert_eq!((thumb.width(), thumb.height()), (320, 200));
        thumb.to_rgba8().get_pixel(9, 9).0
    };
    assert!(pixel("solid.webp")[0].abs_diff(200) < 4);
    assert!(pixel("clear.webp")[3].abs_diff(100) < 2);
}

/// Tag names on a photo, found by its file name, or on a folder, by its path.
fn tags_on(f: &Fixture, name: &str) -> Vec<String> {
    let photos = f.library.photos(&Query::default()).unwrap();
    let folders = f.library.folders(&Filter::default()).unwrap();
    let ids = photos
        .iter()
        .find(|p| p.name == name)
        .map(|p| p.tag_ids.clone())
        .or_else(|| {
            let path = f.root.join(name);
            let folder = folders.iter().find(|x| Path::new(&x.path) == path)?;
            Some(folder.tag_ids.clone())
        })
        .unwrap_or_else(|| panic!("no {name}"));
    let tags = f.library.tags(None).unwrap();
    let on = |id: &i64| tags.iter().find(|t| t.id == *id).unwrap().name.clone();
    let mut names: Vec<_> = ids.iter().map(on).collect();
    names.sort();
    names
}

fn photo_target(f: &Fixture, names: &[&str]) -> Targets {
    Targets {
        photo_ids: names.iter().map(|name| f.id_of(name)).collect(),
        ..Targets::default()
    }
}

fn folder_target(f: &Fixture, name: &str) -> Targets {
    let path = f.root.join(name);
    let folders = f.library.folders(&Filter::default()).unwrap();
    let folder = folders.iter().find(|x| Path::new(&x.path) == path).unwrap();
    Targets {
        folder_ids: vec![folder.id],
        ..Targets::default()
    }
}

#[test]
fn tags_are_shared_reused_and_cleaned_up() {
    let f = Fixture::new();
    f.photo("a.jpg", 1);
    f.photo("b.jpg", 2);
    f.photo("Trip/c.jpg", 3);
    f.start();
    let (a, both) = (
        photo_target(&f, &["a.jpg"]),
        photo_target(&f, &["a.jpg", "b.jpg"]),
    );
    f.library.add_tag(&a, "  Summer   Trip ").unwrap();
    f.library.add_tag(&both, "summer trip").unwrap();
    f.library
        .add_tag(&folder_target(&f, "Trip"), "SUMMER TRIP")
        .unwrap();
    let tags = f.library.tags(None).unwrap();
    assert_eq!(tags.len(), 1);
    assert_eq!((tags[0].name.as_str(), tags[0].uses), ("Summer Trip", 3));
    assert!(
        tags_on(&f, "c.jpg").is_empty(),
        "folder tags stay on the folder"
    );

    f.library.add_tag(&a, "Été").unwrap();
    f.library.add_tag(&a, "été").unwrap();
    assert_eq!(tags_on(&f, "a.jpg"), ["Summer Trip", "Été"]);

    f.library.remove_tag(&both, tags[0].id).unwrap();
    assert_eq!(tags_on(&f, "Trip"), ["Summer Trip"]);
    f.library
        .remove_tag(&folder_target(&f, "Trip"), tags[0].id)
        .unwrap();
    assert_eq!(f.library.tags(None).unwrap().len(), 1, "unused tag is gone");

    assert!(f.library.add_tag(&a, "  ").is_err());
    assert!(f.library.add_tag(&a, &"x".repeat(61)).is_err());
    let nothing = Targets {
        photo_ids: vec![9999],
        folder_ids: vec![9999],
    };
    f.library.add_tag(&nothing, "ghost").unwrap();
    assert_eq!(f.library.tags(None).unwrap().len(), 1);
}

#[test]
fn renaming_a_tag_keeps_what_has_it() {
    let f = Fixture::new();
    f.photo("a.jpg", 1);
    f.start();
    let a = photo_target(&f, &["a.jpg"]);
    f.library.add_tag(&a, "beech").unwrap();
    f.library.add_tag(&a, "Été").unwrap();
    let id = |name: &str| {
        let tags = f.library.tags(None).unwrap();
        tags.iter().find(|tag| tag.name == name).unwrap().id
    };
    f.library.rename_tag(id("beech"), "  beach  day ").unwrap();
    f.library.rename_tag(id("beach day"), "Beach day").unwrap();
    assert_eq!(tags_on(&f, "a.jpg"), ["Beach day", "Été"]);
    for bad in ["été", "", &"x".repeat(61)] {
        assert!(f.library.rename_tag(id("Beach day"), bad).is_err());
    }
    assert!(f.library.rename_tag(9999, "new").is_err());
    assert_eq!(tags_on(&f, "a.jpg"), ["Beach day", "Été"]);
}

#[test]
fn merging_and_deleting_tags_reaches_everything_that_has_them() {
    let f = Fixture::new();
    f.photo("a.jpg", 1);
    f.photo("b.jpg", 2);
    f.photo("Trip/c.jpg", 3);
    f.start();
    let one = |name| photo_target(&f, &[name]);
    f.library.add_tag(&one("a.jpg"), "sea").unwrap();
    f.library.add_tag(&one("b.jpg"), "sea").unwrap();
    f.library.add_tag(&one("b.jpg"), "ocean").unwrap();
    f.library
        .add_tag(&folder_target(&f, "Trip"), "sea")
        .unwrap();
    let id = |name: &str| {
        let tags = f.library.tags(None).unwrap();
        tags.iter().find(|tag| tag.name == name).unwrap().id
    };
    let (sea, ocean) = (id("sea"), id("ocean"));
    // Neither of these may lose the tag.
    assert!(f.library.merge_tags(sea, sea).is_err());
    assert!(f.library.merge_tags(sea, 9999).is_err());
    assert_eq!(f.library.tags(None).unwrap().len(), 2);

    f.library.merge_tags(sea, ocean).unwrap();
    let tags = f.library.tags(None).unwrap();
    assert_eq!((tags.len(), tags[0].id, tags[0].uses), (1, ocean, 3));
    assert_eq!(tags_on(&f, "Trip"), ["ocean"]);
    assert_eq!(tags_on(&f, "b.jpg"), ["ocean"]);

    f.library.delete_tag(ocean).unwrap();
    assert!(f.library.tags(None).unwrap().is_empty());
    assert!(tags_on(&f, "a.jpg").is_empty() && tags_on(&f, "Trip").is_empty());
    assert_eq!(f.names().len(), 3);
}

/// Red on top and blue below once turned, though stored on its side.
const HEIC: &[u8] = include_bytes!("test_files/phone.heic");

#[test]
fn reads_heic_photos() {
    let f = Fixture::new();
    fs::write(f.root.join("phone.HEIC"), HEIC).unwrap();
    fs::write(f.root.join("renamed.jpg"), HEIC).unwrap();
    fs::write(f.root.join("cut.heic"), &HEIC[..HEIC.len() / 2]).unwrap();
    let (root, summary) = f.start();
    assert_eq!((summary.added, summary.failed), (3, 1));

    let check = || {
        let photos = f.library.photos(&Query::default()).unwrap();
        assert!(photos[0].thumb.is_none() && photos[0].thumb_error.is_some());
        for photo in &photos[1..] {
            assert_eq!((photo.width, photo.height), (Some(64), Some(96)));
            assert_eq!(photo.date, "2024-05-06T07:08:09");
            let thumb = image::open(photo.thumb.as_ref().unwrap()).unwrap();
            assert_turned(&thumb.to_rgb8());
        }
    };
    check();
    let id = f.id_of("phone.HEIC");
    let details = f.library.photo_details(id).unwrap();
    assert_eq!(details.camera.camera.as_deref(), Some("Apple iPhone 15"));

    // Again with the thumbnails that are there already, which only reads the size.
    f.library
        .conn()
        .execute("UPDATE photos SET width = NULL, thumb = NULL", [])
        .unwrap();
    f.scan(root);
    check();

    let (mime, bytes) = crate::heic::for_window(HEIC).unwrap();
    assert_eq!(mime, "image/jpeg");
    let shown = image::load_from_memory(&bytes).unwrap().to_rgb8();
    assert_eq!(shown.dimensions(), (64, 96));
    assert_turned(&shown);
    for length in 0..HEIC.len().min(400) {
        assert!(crate::heic::for_window(&HEIC[..length]).is_err());
    }
}

fn assert_turned(image: &RgbImage) {
    let (top, bottom) = (image.get_pixel(32, 10), image.get_pixel(32, 86));
    assert!(top[0] > 150 && top[2] < 90, "red on top, not {top:?}");
    assert!(bottom[2] > 150 && bottom[0] < 90, "blue below: {bottom:?}");
}

#[test]
fn tags_survive_removing_and_adding_a_folder_again() {
    let f = Fixture::new();
    f.photo("Trip/a.jpg", 1);
    f.photo("b.jpg", 2);
    let (root, _) = f.start();
    f.library
        .add_tag(&photo_target(&f, &["a.jpg"]), "beach")
        .unwrap();
    f.library
        .add_tag(&folder_target(&f, "Trip"), "2024")
        .unwrap();

    f.library.remove_root(root).unwrap();
    assert!(f.library.folders(&Filter::default()).unwrap().is_empty());
    assert!(f.library.photos(&Query::default()).unwrap().is_empty());
    assert!(f.library.tags(None).unwrap().iter().all(|t| t.uses == 0));

    // Even when only the subfolder comes back, and the rest later.
    let trip = f.library.add_root(&f.root.join("Trip")).unwrap();
    assert_eq!(f.scan(trip).returned, 1);
    assert_eq!(tags_on(&f, "a.jpg"), ["beach"]);
    assert_eq!(tags_on(&f, "Trip"), ["2024"]);
    let (_, summary) = f.start();
    assert_eq!((summary.returned, summary.added), (1, 0));
    assert_eq!(f.names(), ["a.jpg", "b.jpg"]);
    assert_eq!(tags_on(&f, "Trip"), ["2024"]);
    assert_eq!(f.library.folders(&Filter::default()).unwrap().len(), 2);
}

#[test]
fn tags_follow_photos_out_of_a_removed_folder() {
    let f = Fixture::new();
    let a = f.photo("a.jpg", 1);
    let (root, _) = f.start();
    f.library
        .add_tag(&photo_target(&f, &["a.jpg"]), "beach")
        .unwrap();
    f.library.remove_root(root).unwrap();
    let other = f.root.with_file_name("Other");
    fs::create_dir(&other).unwrap();
    fs::rename(&a, other.join("z.jpg")).unwrap();
    let id = f.library.add_root(&other).unwrap();
    f.scan(id);
    assert_eq!(tags_on(&f, "z.jpg"), ["beach"]);
}

#[test]
fn tags_follow_renamed_photos_and_folders() {
    let f = Fixture::new();
    f.photo("Trip/Day 1/a.jpg", 1);
    f.photo("Trip/Day 2/b.jpg", 2);
    f.photo("Stay/c.jpg", 3);
    f.photo("Stay/d.jpg", 4);
    let (root, _) = f.start();
    f.library
        .add_tag(&photo_target(&f, &["a.jpg"]), "beach")
        .unwrap();
    for (folder, tag) in [("Trip", "japan"), ("Trip/Day 1", "tokyo"), ("Stay", "home")] {
        f.library.add_tag(&folder_target(&f, folder), tag).unwrap();
    }
    fs::rename(f.root.join("Trip"), f.root.join("Kyoto 2024")).unwrap();
    fs::rename(f.root.join("Stay/c.jpg"), f.root.join("Kyoto 2024/c.jpg")).unwrap();
    f.scan(root);
    assert_eq!(tags_on(&f, "a.jpg"), ["beach"]);
    assert_eq!(tags_on(&f, "Kyoto 2024"), ["japan"]);
    assert_eq!(tags_on(&f, "Kyoto 2024/Day 1"), ["tokyo"]);
    assert!(tags_on(&f, "Kyoto 2024/Day 2").is_empty());
    assert_eq!(tags_on(&f, "Stay"), ["home"], "it still exists");
    assert!(f.library.tags(None).unwrap().iter().all(|t| t.uses == 1));
}

#[test]
fn identical_copies_keep_their_own_tags_when_their_folder_is_renamed() {
    let f = Fixture::new();
    let first = f.photo("Trip/One/a.jpg", 1);
    for copy in ["Trip/One/b.jpg", "Trip/Two/c.jpg", "Trip/Two/d.jpg"] {
        fs::create_dir_all(f.root.join(copy).parent().unwrap()).unwrap();
        fs::copy(&first, f.root.join(copy)).unwrap();
    }
    let (root, _) = f.start();
    let names = ["a.jpg", "b.jpg", "c.jpg", "d.jpg"];
    for name in names {
        f.library.add_tag(&photo_target(&f, &[name]), name).unwrap();
    }
    fs::rename(f.root.join("Trip"), f.root.join("Kyoto")).unwrap();
    fs::rename(
        f.root.join("Kyoto/One/a.jpg"),
        f.root.join("Kyoto/One/0.jpg"),
    )
    .unwrap();
    f.scan(root);
    assert_eq!(tags_on(&f, "0.jpg"), ["a.jpg"]);
    for name in &names[1..] {
        assert_eq!(tags_on(&f, name), [*name]);
    }
}

#[test]
fn moving_photos_into_an_existing_folder_leaves_its_tags_alone() {
    let f = Fixture::new();
    f.photo("Trip/a.jpg", 1);
    f.photo("All/b.jpg", 250);
    let (root, _) = f.start();
    f.library
        .add_tag(&folder_target(&f, "Trip"), "japan")
        .unwrap();
    f.library
        .add_tag(&photo_target(&f, &["a.jpg"]), "beach")
        .unwrap();
    fs::rename(f.root.join("Trip/a.jpg"), f.root.join("All/a.jpg")).unwrap();
    fs::remove_dir(f.root.join("Trip")).unwrap();
    f.scan(root);
    assert_eq!(tags_on(&f, "a.jpg"), ["beach"]);
    assert!(tags_on(&f, "All").is_empty());
}

fn found(f: &Fixture, query: &Query) -> Vec<String> {
    let photos = f.library.photos(query).unwrap();
    photos.into_iter().map(|p| p.name).collect()
}

#[test]
fn filters_by_any_or_all_tags_through_subfolders() {
    let f = Fixture::new();
    for (i, name) in ["a.jpg", "b.jpg", "Trip/c.jpg", "Trip/Day/d.jpg"]
        .iter()
        .enumerate()
    {
        f.photo(name, 60 * i as u8);
    }
    let (root, _) = f.start();
    f.library
        .add_tag(&photo_target(&f, &["a.jpg", "c.jpg", "d.jpg"]), "beach")
        .unwrap();
    f.library
        .add_tag(&photo_target(&f, &["b.jpg", "d.jpg"]), "2024")
        .unwrap();
    let tag = |name: &str| {
        f.library
            .tags(None)
            .unwrap()
            .iter()
            .find(|t| t.name == name)
            .unwrap()
            .id
    };
    let (beach, year) = (tag("beach"), tag("2024"));
    let query = |folder_id, tag_ids: &[i64], match_all| Query {
        folder_id,
        filter: Filter {
            tag_ids: tag_ids.to_vec(),
            match_all,
            ..Filter::default()
        },
        ..Query::default()
    };
    let trip = folder_target(&f, "Trip").folder_ids[0];
    assert_eq!(
        found(&f, &query(None, &[beach], true)),
        ["a.jpg", "c.jpg", "d.jpg"]
    );
    assert_eq!(found(&f, &query(None, &[beach, year], true)), ["d.jpg"]);
    assert_eq!(
        found(&f, &query(Some(root), &[beach, year], false)).len(),
        4
    );
    assert_eq!(
        found(&f, &query(Some(trip), &[beach], true)),
        ["c.jpg", "d.jpg"]
    );
    assert_eq!(
        found(&f, &query(Some(trip), &[], true)),
        ["c.jpg"],
        "no filter, no subfolders"
    );
    assert!(found(&f, &query(None, &[beach, 999], true)).is_empty());
    let kept = Query {
        keep: vec![f.id_of("b.jpg")],
        ..query(None, &[beach], true)
    };
    assert_eq!(found(&f, &kept), ["a.jpg", "b.jpg", "c.jpg", "d.jpg"]);

    let filter = Filter {
        tag_ids: vec![beach],
        match_all: true,
        ..Filter::default()
    };
    let folders = f.library.folders(&filter).unwrap();
    let counts: Vec<_> = folders
        .iter()
        .map(|x| (x.photo_count, x.match_count))
        .collect();
    assert_eq!(counts, [(2, 1), (1, 1), (1, 1)]);
    let folders = f.library.folders(&Filter::default()).unwrap();
    assert!(folders.iter().all(|x| x.match_count == 0));
}

#[test]
fn sorts_by_name_or_date_both_ways() {
    let f = Fixture::new();
    for (name, seconds) in [("2.jpg", 30), ("10.jpg", 10), ("1.jpg", 20)] {
        touch(&f.photo(name, 100 + seconds as u8 * 4), seconds);
    }
    f.start();
    let sorted = |sort| {
        found(
            &f,
            &Query {
                sort,
                ..Query::default()
            },
        )
    };
    assert_eq!(sorted(Sort::Name), ["1.jpg", "2.jpg", "10.jpg"]);
    assert_eq!(sorted(Sort::NameDescending), ["10.jpg", "2.jpg", "1.jpg"]);
    assert_eq!(sorted(Sort::Newest), ["2.jpg", "1.jpg", "10.jpg"]);
    assert_eq!(sorted(Sort::Oldest), ["10.jpg", "1.jpg", "2.jpg"]);
}

#[test]
fn tags_only_count_what_is_still_there() {
    let f = Fixture::new();
    let a = f.photo("Trip/a.jpg", 1);
    f.photo("b.jpg", 200);
    let (root, _) = f.start();
    f.library
        .add_tag(&photo_target(&f, &["a.jpg"]), "beach")
        .unwrap();
    f.library
        .add_tag(&folder_target(&f, "Trip"), "japan")
        .unwrap();
    let uses = || -> Vec<_> {
        let tags = f.library.tags(None).unwrap();
        tags.into_iter().map(|t| (t.name, t.uses)).collect()
    };
    let counts = |n| [("beach".to_string(), n), ("japan".to_string(), n)];
    assert_eq!(uses(), counts(1));

    // Gone from disk: the tags are kept, but there is nothing to show.
    let away = f.root.with_file_name("a.jpg");
    fs::rename(&a, &away).unwrap();
    fs::remove_dir(f.root.join("Trip")).unwrap();
    f.scan(root);
    assert_eq!(uses(), counts(0));
    assert_eq!(f.library.folders(&Filter::default()).unwrap().len(), 1);

    fs::create_dir(f.root.join("Trip")).unwrap();
    fs::rename(&away, &a).unwrap();
    f.scan(root);
    assert_eq!(uses(), counts(1));
    assert_eq!(tags_on(&f, "a.jpg"), ["beach"]);
    assert_eq!(tags_on(&f, "Trip"), ["japan"]);
}

#[test]
fn videos_join_the_library_and_can_be_listed_alone() {
    let f = Fixture::new();
    f.photo("a.jpg", 1);
    fs::write(f.root.join("b.MP4"), include_bytes!("testdata/clip.mp4")).unwrap();
    // Unreadable, but another program may still know how to play it.
    fs::write(f.root.join("c.mkv"), "not a video").unwrap();
    let (root, summary) = f.start();
    assert_eq!((summary.added, summary.failed), (3, 0));
    let list = |kind, tag_ids: &[i64]| {
        found(
            &f,
            &Query {
                folder_id: Some(root),
                filter: Filter {
                    kind,
                    tag_ids: tag_ids.to_vec(),
                    match_all: true,
                },
                ..Query::default()
            },
        )
    };
    assert_eq!(list(Kind::All, &[]), ["a.jpg", "b.MP4", "c.mkv"]);
    assert_eq!(list(Kind::Photos, &[]), ["a.jpg"]);
    assert_eq!(list(Kind::Videos, &[]), ["b.MP4", "c.mkv"]);

    f.library
        .add_tag(&photo_target(&f, &["a.jpg", "b.MP4"]), "beach")
        .unwrap();
    let beach = f.library.tags(None).unwrap()[0].id;
    assert_eq!(list(Kind::Videos, &[beach]), ["b.MP4"]);
    let filter = Filter {
        kind: Kind::Videos,
        tag_ids: vec![beach],
        match_all: true,
    };
    let folder = &f.library.folders(&filter).unwrap()[0];
    assert_eq!((folder.photo_count, folder.match_count), (2, 1));

    let photos = f.library.photos(&Query::default()).unwrap();
    assert!(!photos[0].video && photos[1].video && photos[2].video);
    assert!(photos[2].thumb.is_none() && photos[2].thumb_error.is_some());
    if cfg!(windows) {
        assert_eq!((photos[1].width, photos[1].height), (Some(128), Some(72)));
        assert_eq!(photos[1].duration_ms, Some(1500));
        let thumb = image::open(photos[1].thumb.as_ref().unwrap())
            .unwrap()
            .to_rgb8();
        let [red, green, blue] = thumb.get_pixel(thumb.width() / 2, thumb.height() / 2).0;
        assert!(red > 200 && green < 50 && blue < 50, "{red} {green} {blue}");
    }
}

/// Three files marked as videos, as their content does not matter here.
fn with_videos() -> (Fixture, i64, [i64; 3]) {
    let f = Fixture::new();
    for (name, shade) in [
        ("a.png", 10),
        ("b.png", 20),
        ("c.png", 30),
        ("photo.png", 40),
    ] {
        f.photo(name, shade);
    }
    let (root, _) = f.start();
    f.library
        .conn()
        .execute("UPDATE photos SET video = 1 WHERE name <> 'photo.png'", [])
        .unwrap();
    let ids = ["a.png", "b.png", "c.png"].map(|name| f.id_of(name));
    (f, root, ids)
}

fn playing(f: &Fixture, playlist: i64) -> String {
    let items = f.library.playlist_items(playlist).unwrap();
    items.iter().map(|item| &item.photo.name[..1]).collect()
}

#[test]
fn playlists_keep_an_order_and_allow_repeats() {
    let (f, _, [a, b, c]) = with_videos();
    let list = f.library.create_playlist("  Road   trip ").unwrap();
    assert_eq!(f.library.add_to_playlist(list, &[c, a, 9999]).unwrap(), 2);
    assert_eq!(f.library.add_to_playlist(list, &[a, b, a]).unwrap(), 3);
    assert_eq!(playing(&f, list), "caaba");
    assert_eq!(
        f.library.playlists().unwrap(),
        [crate::playlists::Playlist {
            id: list,
            name: "Road trip".into(),
            count: 5,
            missing: 0
        }]
    );

    let ids = |list| -> Vec<i64> {
        let items = f.library.playlist_items(list).unwrap();
        items.iter().map(|item| item.item_id).collect()
    };
    // Only one of the same videos goes.
    f.library.remove_from_playlist(ids(list)[1]).unwrap();
    assert_eq!(playing(&f, list), "caba");
    let mut reversed = ids(list);
    reversed.reverse();
    f.library.reorder_playlist(list, &reversed).unwrap();
    assert_eq!(playing(&f, list), "abac");
    // Items that are unknown, repeated or left out cause no harm.
    let now = ids(list);
    let order = [now[3], 9999, now[3], now[0]];
    f.library.reorder_playlist(list, &order).unwrap();
    assert_eq!(playing(&f, list), "cbaa");

    f.library.delete_playlist(list).unwrap();
    assert!(f.library.playlists().unwrap().is_empty());
    assert!(f.library.playlist_items(list).unwrap().is_empty());
    assert!(f.library.add_to_playlist(list, &[a]).is_err());
    assert_eq!(f.names().len(), 4);
}

#[test]
fn playlists_can_mix_photos_and_videos() {
    let (f, _, [a, b, _]) = with_videos();
    let list = f.library.create_playlist("Trip").unwrap();
    let photo = f.id_of("photo.png");
    let added = f.library.add_to_playlist(list, &[a, photo, b, photo]);
    assert_eq!(added.unwrap(), 4);
    assert_eq!(playing(&f, list), "apbp");
    let items = f.library.playlist_items(list).unwrap();
    assert!(items[0].photo.video && !items[1].photo.video);
    assert!(items.iter().all(|item| item.modified_ms > 0));
}

#[test]
fn everything_in_a_folder_can_be_added_in_order() {
    let f = Fixture::new();
    for (i, name) in ["Trip/b.jpg", "Trip/a.jpg", "Trip/Day/c.jpg", "other.jpg"]
        .iter()
        .enumerate()
    {
        f.photo(name, 60 * i as u8);
    }
    f.start();
    let folders = f.library.folders(&Filter::default()).unwrap();
    let trip = folders.iter().find(|x| x.path.ends_with("Trip")).unwrap();
    let names = |deep| -> Vec<String> {
        let query = Query {
            folder_id: Some(trip.id),
            deep,
            ..Default::default()
        };
        let photos = f.library.photos(&query).unwrap();
        photos.into_iter().map(|p| p.name).collect()
    };
    assert_eq!(names(false), ["a.jpg", "b.jpg"]);
    assert_eq!(names(true), ["a.jpg", "b.jpg", "c.jpg"]);
}

#[test]
fn playlist_names_are_unique_whatever_their_case() {
    let (f, _, _) = with_videos();
    let list = f.library.create_playlist("Été").unwrap();
    f.library.create_playlist("Other").unwrap();
    assert!(f.library.create_playlist("été").is_err());
    assert!(f.library.create_playlist("  ").is_err());
    assert!(f.library.create_playlist(&"x".repeat(81)).is_err());
    assert!(f.library.rename_playlist(list, "OTHER").is_err());
    f.library.rename_playlist(list, "ÉTÉ").unwrap();
    assert_eq!(f.library.playlists().unwrap()[1].name, "ÉTÉ");
}

#[test]
fn playlists_survive_renames_and_keep_the_place_of_missing_videos() {
    let (f, root, [a, b, c]) = with_videos();
    let list = f.library.create_playlist("Trip").unwrap();
    f.library.add_to_playlist(list, &[a, b, c]).unwrap();

    fs::rename(f.root.join("a.png"), f.root.join("z.png")).unwrap();
    let away = f.root.parent().unwrap().join("b.png");
    fs::rename(f.root.join("b.png"), &away).unwrap();
    f.scan(root);
    assert_eq!(playing(&f, list), "zc");
    let playlists = f.library.playlists().unwrap();
    assert_eq!((playlists[0].count, playlists[0].missing), (2, 1));

    // The missing one stays in the middle while the others trade places.
    let items = f.library.playlist_items(list).unwrap();
    f.library
        .reorder_playlist(list, &[items[1].item_id, items[0].item_id])
        .unwrap();
    fs::rename(&away, f.root.join("b.png")).unwrap();
    f.scan(root);
    assert_eq!(playing(&f, list), "cbz");

    f.library.remove_root(root).unwrap();
    assert_eq!(playing(&f, list), "");
    let root = f.library.add_root(&f.root).unwrap();
    f.scan(root);
    assert_eq!(playing(&f, list), "cbz");
}

#[test]
fn videos_remember_where_they_were_left() {
    let (f, _, [a, _, _]) = with_videos();
    let photo = f.id_of("photo.png");
    let left = |id| {
        let photos = f.library.photos(&Query::default()).unwrap();
        photos.iter().find(|p| p.id == id).unwrap().resume_ms
    };
    f.library.set_resume(a, Some(61_500)).unwrap();
    f.library.set_resume(photo, Some(5)).unwrap();
    assert_eq!((left(a), left(photo)), (Some(61_500), None));
    f.library.set_resume(a, None).unwrap();
    assert_eq!(left(a), None);
}

fn missing(f: &Fixture) -> Vec<String> {
    let files = f.library.missing_files().unwrap();
    assert_eq!(files.len() as i64, f.library.count_missing().unwrap());
    files.into_iter().map(|file| file.photo.name).collect()
}

fn missing_ids(f: &Fixture) -> Vec<i64> {
    let files = f.library.missing_files().unwrap();
    files.into_iter().map(|file| file.photo.id).collect()
}

#[test]
fn only_files_gone_from_library_folders_count_as_missing() {
    let f = Fixture::new();
    let gone = f.photo("sub/gone.png", 10);
    f.photo("sub/here.png", 20);
    let (root, _) = f.start();
    assert!(missing(&f).is_empty());
    fs::remove_file(&gone).unwrap();
    f.scan(root);
    assert_eq!(missing(&f), ["gone.png"]);

    // A removed folder keeps its photos for later, so they must be safe here.
    let ids = missing_ids(&f);
    f.library.remove_root(root).unwrap();
    assert!(missing(&f).is_empty());
    assert_eq!(f.library.forget_missing(&ids).unwrap().forgotten, 0);
    let root = f.library.add_root(&f.root).unwrap();
    f.scan(root);
    assert_eq!(missing(&f), ["gone.png"]);
}

#[test]
fn forgetting_missing_files_drops_their_tags_and_places_in_playlists() {
    let (f, root, [a, b, c]) = with_videos();
    let list = f.library.create_playlist("Trip").unwrap();
    f.library.add_to_playlist(list, &[a, b, a, c]).unwrap();
    f.library
        .add_tag(&photo_target(&f, &["a.png"]), "only here")
        .unwrap();
    f.library
        .add_tag(&photo_target(&f, &["a.png", "c.png"]), "shared")
        .unwrap();
    fs::remove_file(f.root.join("a.png")).unwrap();
    fs::remove_file(f.root.join("b.png")).unwrap();
    f.scan(root);
    let files = f.library.missing_files().unwrap();
    assert!(files.iter().all(|file| file.in_playlist));
    let thumb = files[0].photo.thumb.clone().unwrap();
    assert!(thumb.exists());

    // Back since the scan, so it is not given up.
    f.photo("b.png", 20);
    let result = f.library.forget_missing(&[a, b, c]).unwrap();
    assert_eq!((result.forgotten, result.kept), (1, 1));
    assert!(!thumb.exists());
    let tags = f.library.tags(None).unwrap();
    assert_eq!(
        tags.iter().map(|t| &t.name[..]).collect::<Vec<_>>(),
        ["shared"]
    );
    f.scan(root);
    assert_eq!(playing(&f, list), "bc");
    assert!(missing(&f).is_empty());
}

#[test]
fn a_replaced_photo_can_be_forgotten_without_harming_its_successor() {
    let f = Fixture::new();
    f.photo("a.png", 10);
    let kept = f.photo("b.png", 20);
    let (root, _) = f.start();
    // b moves over a, so the old a is gone while its path is in use.
    fs::rename(&kept, f.root.join("a.png")).unwrap();
    f.scan(root);
    assert_eq!(missing(&f), ["a.png"]);
    let result = f.library.forget_missing(&missing_ids(&f)).unwrap();
    assert_eq!((result.forgotten, result.kept), (1, 0));
    assert_eq!(f.names(), ["a.png"]);
    assert_eq!(f.scan(root), Summary::default());
}

#[test]
fn only_a_full_scan_tries_failed_thumbnails_again() {
    let f = Fixture::new();
    fs::write(f.root.join("bad.jpg"), "not a photo").unwrap();
    let (root, first) = f.start();
    assert_eq!((first.added, first.failed), (1, 1));
    let quick = scan(&f.library, root, false, &|_| {}).unwrap();
    assert_eq!(quick, Summary::default());
    assert_eq!(f.scan(root).failed, 1);
}

#[test]
fn thumbnails_of_a_library_that_moved_away_are_not_photos() {
    let f = Fixture::new();
    f.photo("a.png", 10);
    f.photo("thumbs/b.png", 20);
    let old = Library::open(&f.root.join("old")).unwrap();
    fs::copy(f.root.join("a.png"), old.thumbs_dir.join("t.png")).unwrap();
    f.start();
    assert_eq!(f.names(), ["a.png", "b.png"]);
}

#[test]
fn tags_are_counted_in_the_open_folder() {
    let f = Fixture::new();
    f.photo("top.png", 10);
    f.photo("trip/a.png", 20);
    f.photo("trip/day/b.png", 30);
    f.photo("home/c.png", 40);
    let (root, _) = f.start();
    let tag = |target: Targets, name: &str| f.library.add_tag(&target, name).unwrap();
    tag(photo_target(&f, &["a.png", "b.png", "c.png"]), "sun");
    tag(photo_target(&f, &["c.png"]), "cat");
    tag(folder_target(&f, "trip"), "2024");
    tag(folder_target(&f, "trip/day"), "best");
    let here = |folder: Option<i64>| {
        let tags = f.library.tags(folder).unwrap();
        let used = tags.into_iter().filter(|tag| tag.uses_here > 0);
        used.map(|tag| format!("{} {}", tag.name, tag.uses_here))
            .collect::<Vec<_>>()
    };
    let id = |name: &str| Some(folder_target(&f, name).folder_ids[0]);
    let all = ["2024 1", "best 1", "cat 1", "sun 3"];
    assert_eq!(here(None), all);
    assert_eq!(here(Some(root)), all);
    // Its own tag is not on anything inside.
    assert_eq!(here(id("trip")), ["best 1", "sun 2"]);
    assert_eq!(here(id("home")), ["cat 1", "sun 1"]);
    fs::remove_file(f.root.join("home/c.png")).unwrap();
    f.scan(root);
    assert_eq!(here(Some(root)), ["2024 1", "best 1", "sun 2"]);
}

#[test]
fn adds_several_tags_at_once_or_none() {
    let f = Fixture::new();
    f.photo("a.jpg", 1);
    f.start();
    let a = photo_target(&f, &["a.jpg"]);
    let names = |list: &[&str]| list.iter().map(|name| name.to_string()).collect::<Vec<_>>();
    let tags = || -> Vec<String> {
        let tags = f.library.tags(None).unwrap();
        tags.into_iter().map(|tag| tag.name).collect()
    };

    // The same one twice, by case, is one tag.
    let several = names(&["beach", " Paris,  France ", "Beach"]);
    f.library.add_tags(&a, &several).unwrap();
    assert_eq!(tags(), ["beach", "Paris, France"]);

    // One name that cannot be used leaves out the others too.
    let long = "x".repeat(61);
    assert!(f.library.add_tags(&a, &names(&["new", &long])).is_err());
    assert_eq!(tags(), ["beach", "Paris, France"]);
}

#[test]
fn tags_made_on_their_own_stay_when_nothing_has_them() {
    let f = Fixture::new();
    f.photo("a.jpg", 1);
    f.start();
    let a = photo_target(&f, &["a.jpg"]);
    let names = |list: &[&str]| list.iter().map(|name| name.to_string()).collect::<Vec<_>>();
    let find = |name: &str| {
        let tags = f.library.tags(None).unwrap();
        tags.into_iter().find(|tag| tag.name == name)
    };

    f.library
        .create_tags(&names(&["trip", " Paris,  France ", "Trip"]))
        .unwrap();
    let trip = find("trip").unwrap();
    assert_eq!((trip.uses, trip.unused, trip.kept), (0, true, true));
    assert!(find("Paris, France").is_some());
    assert_eq!(f.library.tags(None).unwrap().len(), 2);

    // Unlike one that was typed for a photo, it survives being taken off.
    f.library
        .add_tags(&a, &names(&["TRIP", "typo", "sea"]))
        .unwrap();
    let on_photo = find("trip").unwrap();
    assert_eq!(
        (on_photo.id, on_photo.uses, on_photo.unused),
        (trip.id, 1, false)
    );
    for name in ["trip", "typo"] {
        f.library.remove_tag(&a, find(name).unwrap().id).unwrap();
    }
    assert!(find("trip").is_some() && find("typo").is_none());

    // Nothing new, or one that cannot be used, changes nothing.
    assert!(f.library.create_tags(&names(&["Sea"])).is_err());
    assert!(!find("sea").unwrap().kept);
    assert!(f.library.create_tags(&names(&["new", " "])).is_err());
    assert!(f.library.create_tags(&[]).is_err());
    assert!(find("new").is_none());

    // Merging keeps it too.
    let sea = find("sea").unwrap().id;
    f.library.merge_tags(trip.id, sea).unwrap();
    f.library.remove_tag(&a, sea).unwrap();
    assert!(find("sea").unwrap().kept);
    f.library.delete_tag(sea).unwrap();
    assert!(find("sea").is_none());
}
