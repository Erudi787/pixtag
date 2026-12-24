//! Reading a single photo: content hash, metadata and thumbnail.

use anyhow::{Context, Result, anyhow};
use image::codecs::{jpeg::JpegEncoder, webp::WebPEncoder};
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageEncoder, ImageReader};
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;

const EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "bmp"];
const THUMB_SIZE: u32 = 320;
const HASH_CHUNK: u64 = 64 * 1024;

pub struct Details {
    pub thumb: String,
    pub width: u32,
    pub height: u32,
}

pub fn is_supported(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| EXTENSIONS.iter().any(|x| x.eq_ignore_ascii_case(e)))
}

/// Identifies a photo's content without reading all of it: the size plus the
/// first and last 64 KB.
pub fn quick_hash(path: &Path) -> Result<String> {
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let mut hasher = blake3::Hasher::new();
    hasher.update(&size.to_le_bytes());
    let mut buffer = Vec::new();
    (&file).take(HASH_CHUNK).read_to_end(&mut buffer)?;
    if size > HASH_CHUNK {
        file.seek(SeekFrom::Start(HASH_CHUNK.max(size - HASH_CHUNK)))?;
        file.take(HASH_CHUNK).read_to_end(&mut buffer)?;
    }
    hasher.update(&buffer);
    Ok(hasher.finalize().to_hex()[..32].to_string())
}

/// Reads metadata and writes `<stem>.jpg` (or `.webp` when the photo has
/// transparency) into `thumbs_dir`.
pub fn process(path: &Path, thumbs_dir: &Path, stem: &str) -> Result<Details> {
    // Decoders can panic on malformed files; one bad photo must not stop a scan.
    catch_unwind(AssertUnwindSafe(|| process_inner(path, thumbs_dir, stem)))
        .unwrap_or_else(|_| Err(anyhow!("The image decoder crashed on this file")))
}

fn process_inner(path: &Path, thumbs_dir: &Path, stem: &str) -> Result<Details> {
    let mut decoder = ImageReader::open(path)?
        .with_guessed_format()?
        .into_decoder()?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let icc = decoder.icc_profile().ok().flatten();
    let full = DynamicImage::from_decoder(decoder)?;

    let (mut width, mut height) = (full.width(), full.height());
    let mut thumb = if width.max(height) > THUMB_SIZE {
        full.thumbnail(THUMB_SIZE, THUMB_SIZE)
    } else {
        full
    };
    thumb.apply_orientation(orientation);
    if matches!(
        orientation,
        Orientation::Rotate90
            | Orientation::Rotate270
            | Orientation::Rotate90FlipH
            | Orientation::Rotate270FlipH
    ) {
        (width, height) = (height, width);
    }

    Ok(Details {
        thumb: write_thumb(&thumb, icc, thumbs_dir, stem).context("Could not save thumbnail")?,
        width,
        height,
    })
}

fn write_thumb(
    thumb: &DynamicImage,
    icc: Option<Vec<u8>>,
    dir: &Path,
    stem: &str,
) -> Result<String> {
    let transparent =
        thumb.color().has_alpha() && thumb.to_rgba8().pixels().any(|pixel| pixel.0[3] < 255);
    let name = format!("{stem}.{}", if transparent { "webp" } else { "jpg" });
    // Write under a temporary name so an interrupted scan leaves no torn file.
    let partial = dir.join(format!("{name}.tmp"));
    let mut out = BufWriter::new(File::create(&partial)?);
    if transparent {
        thumb
            .to_rgba8()
            .write_with_encoder(WebPEncoder::new_lossless(&mut out))?;
    } else {
        let mut encoder = JpegEncoder::new_with_quality(&mut out, 82);
        // Keep wide-gamut photos (e.g. from iPhones) from looking washed out.
        // Grayscale and CMYK profiles do not describe the RGB pixels saved here.
        if let Some(icc) = icc.filter(|icc| icc.get(16..20) == Some(b"RGB ")) {
            let _ = encoder.set_icc_profile(icc);
        }
        thumb.to_rgb8().write_with_encoder(encoder)?;
    }
    out.flush()?;
    drop(out);
    fs::rename(&partial, dir.join(&name))?;
    Ok(name)
}

/// When the camera says the photo was taken, as `YYYY-MM-DDTHH:MM:SS`.
pub fn taken_at(path: &Path) -> Option<String> {
    catch_unwind(|| taken_at_inner(path)).ok().flatten()
}

fn taken_at_inner(path: &Path) -> Option<String> {
    let mut file = BufReader::new(File::open(path).ok()?);
    let exif = exif::Reader::new().read_from_container(&mut file).ok()?;
    let field = exif.get_field(exif::Tag::DateTimeOriginal, exif::In::PRIMARY)?;
    let exif::Value::Ascii(ref values) = field.value else {
        return None;
    };
    let d = exif::DateTime::from_ascii(values.first()?).ok()?;
    // Cameras without a set clock write zeros.
    let valid = d.year > 0 && (1..=12).contains(&d.month) && (1..=31).contains(&d.day);
    valid.then(|| {
        format!(
            "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}",
            d.year, d.month, d.day, d.hour, d.minute, d.second
        )
    })
}
