//! Reading HEIC photos, as iPhones take them. Windows only reads these with a
//! decoder that many PCs do not have, and the window not at all, so pixtag does it.

use anyhow::{Context, Result, anyhow, bail};
use image::codecs::jpeg::JpegEncoder;
use image::{DynamicImage, GrayImage, ImageBuffer, ImageEncoder, ImageFormat, RgbImage, RgbaImage};
use std::fs::File;
use std::io::{BufReader, Cursor, Read, Seek};
use std::path::Path;
use zune_heic::zune_core::bytestream::{ZByteReaderTrait, ZCursor};
use zune_heic::zune_core::colorspace::ColorSpace;
use zune_heic::zune_core::options::DecoderOptions;
use zune_heic::{HeicErrors, HeifDecoder};

/// Hardly any loss, as this is what the viewer shows.
const VIEW_QUALITY: u8 = 95;

/// Tells by content, as names can be wrong.
pub fn is_heic(start: &[u8]) -> bool {
    start.get(4..8) == Some(b"ftyp")
        && matches!(
            start.get(8..12),
            Some(b"heic" | b"heix" | b"heim" | b"heis" | b"mif1")
        )
}

/// The size of a photo as it is shown, or `None` if it is not a HEIC file.
pub fn size(path: &Path) -> Result<Option<(u32, u32)>> {
    let mut file = BufReader::new(File::open(path)?);
    let mut start = Vec::new();
    file.by_ref().take(12).read_to_end(&mut start)?;
    if !is_heic(&start) {
        return Ok(None);
    }
    file.rewind()?;
    let mut decoder = HeifDecoder::new(file);
    decoder.decode_headers().map_err(explain)?;
    dimensions(&decoder).map(Some)
}

/// Decodes a photo, turned the right way, along with its colour profile.
pub fn decode(bytes: &[u8], threads: u8) -> Result<(DynamicImage, Option<Vec<u8>>)> {
    let options = DecoderOptions::default().set_num_threads(threads);
    let mut decoder = HeifDecoder::new_with_options(ZCursor::new(bytes), options);
    let pixels = decoder.decode().map_err(explain)?;
    let (width, height) = dimensions(&decoder)?;
    let image = match decoder.colorspace() {
        Some(ColorSpace::RGB) => RgbImage::from_raw(width, height, pixels).map(Into::into),
        Some(ColorSpace::RGBA) => RgbaImage::from_raw(width, height, pixels).map(Into::into),
        Some(ColorSpace::Luma) => GrayImage::from_raw(width, height, pixels).map(Into::into),
        Some(ColorSpace::LumaA) => {
            ImageBuffer::from_raw(width, height, pixels).map(DynamicImage::ImageLumaA8)
        }
        other => bail!("This kind of HEIC photo is not supported: {other:?}"),
    };
    let image = image.context("The photo is not as large as it says")?;
    Ok((image, decoder.icc_data().cloned()))
}

/// Converts a photo to one that the window can show. Returns its type too.
pub fn for_window(bytes: &[u8]) -> Result<(&'static str, Vec<u8>)> {
    let threads = std::thread::available_parallelism().map_or(1, |count| count.get().min(16));
    let (image, icc) = decode(bytes, threads as u8)?;
    let mut out = Vec::new();
    if image.color().has_alpha() {
        image.write_to(&mut Cursor::new(&mut out), ImageFormat::Png)?;
        return Ok(("image/png", out));
    }
    let mut encoder = JpegEncoder::new_with_quality(&mut out, VIEW_QUALITY);
    if let Some(icc) = icc.filter(|icc| icc.get(16..20) == Some(b"RGB ")) {
        let _ = encoder.set_icc_profile(icc);
    }
    image.into_rgb8().write_with_encoder(encoder)?;
    Ok(("image/jpeg", out))
}

fn dimensions<T: ZByteReaderTrait>(decoder: &HeifDecoder<T>) -> Result<(u32, u32)> {
    let size = decoder.width().zip(decoder.height());
    let (width, height) = size.context("The photo does not say how large it is")?;
    Ok((width.try_into()?, height.try_into()?))
}

fn explain(error: HeicErrors) -> anyhow::Error {
    anyhow!("Can't read this HEIC photo: {error:?}")
}
