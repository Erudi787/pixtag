//! Reading videos. Their previews come from Windows, as in File Explorer, so
//! that pixtag needs no video decoders of its own.

use anyhow::Result;
use image::DynamicImage;
use std::path::Path;

const EXTENSIONS: &[&str] = &[
    "mp4", "m4v", "mov", "webm", "mkv", "avi", "wmv", "mpg", "mpeg", "mts", "m2ts", "3gp", "flv",
];

/// What Windows knows about a video. Any of it can be missing.
#[derive(Default, Debug, PartialEq)]
pub struct Info {
    pub size: Option<(u32, u32)>,
    pub duration_ms: Option<i64>,
}

pub fn is_video(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| EXTENSIONS.iter().any(|x| x.eq_ignore_ascii_case(e)))
}

pub fn mime_type(path: &Path) -> &'static str {
    let extension = path.extension().unwrap_or_default().to_string_lossy();
    match extension.to_lowercase().as_str() {
        "mp4" | "m4v" | "mov" | "3gp" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        _ => "application/octet-stream",
    }
}

/// The first and last byte to send for a `Range` header, for a file of `size`
/// bytes. Long ranges are cut short: the player then asks for the rest.
pub fn byte_range(header: Option<&str>, size: u64, longest: u64) -> Option<(u64, u64)> {
    let last = size.checked_sub(1)?;
    let (start, end) = match header {
        None => (0, last),
        Some(header) => {
            let (start, end) = header.strip_prefix("bytes=")?.split_once('-')?;
            match (start.parse(), end.parse()) {
                (Ok(start), Ok(end)) => (start, last.min(end)),
                (Ok(start), Err(_)) if end.is_empty() => (start, last),
                // The last so many bytes.
                (Err(_), Ok(count)) if start.is_empty() => (size.saturating_sub(count), last),
                _ => return None,
            }
        }
    };
    (start <= end).then(|| (start, end.min(start + longest - 1)))
}

#[cfg(not(windows))]
pub fn info(_: &Path) -> Info {
    Info::default()
}

#[cfg(not(windows))]
pub fn preview(_: &Path, _: u32) -> Result<DynamicImage> {
    anyhow::bail!("Video previews are only available on Windows")
}

#[cfg(windows)]
pub use shell::{info, preview};

#[cfg(windows)]
mod shell {
    use super::*;
    use anyhow::{Context, bail};
    use image::RgbImage;
    use std::ffi::c_void;
    use windows::Win32::Foundation::PROPERTYKEY;
    use windows::Win32::Graphics::Gdi::{
        BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC,
        GetDIBits, GetObjectW, HBITMAP,
    };
    use windows::Win32::Storage::EnhancedStorage::{
        PKEY_Media_Duration, PKEY_Video_FrameHeight, PKEY_Video_FrameWidth, PKEY_Video_Orientation,
    };
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
        CoUninitialize,
    };
    use windows::Win32::UI::Shell::PropertiesSystem::{
        GPS_DEFAULT, IPropertyStore, SHGetPropertyStoreFromParsingName,
    };
    use windows::Win32::UI::Shell::{
        IShellItem, IThumbnailCache, LocalThumbnailCache, SHCreateItemFromParsingName, WTS_EXTRACT,
        WTS_EXTRACTDONOTCACHE,
    };
    use windows::core::HSTRING;

    /// Keeps COM, which the Windows shell is built on, ready on this thread.
    struct Com;

    impl Com {
        fn start() -> Result<Self> {
            // SAFETY: matched by the call in `drop`, on the same thread, as the
            // functions below never hand this value out.
            unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.ok()?;
            Ok(Self)
        }
    }

    impl Drop for Com {
        fn drop(&mut self) {
            // SAFETY: `start` succeeded on this thread.
            unsafe { CoUninitialize() };
        }
    }

    pub fn info(path: &Path) -> Info {
        read_info(path).unwrap_or_default()
    }

    fn read_info(path: &Path) -> Result<Info> {
        let _com = Com::start()?;
        // SAFETY: plain COM calls; the string outlives the call.
        let store: IPropertyStore = unsafe {
            SHGetPropertyStoreFromParsingName(&HSTRING::from(path.as_os_str()), None, GPS_DEFAULT)?
        };
        let number = |key: PROPERTYKEY| -> Option<u64> {
            // SAFETY: the key outlives the call.
            let value = unsafe { store.GetValue(&key) }.ok()?;
            u64::try_from(&value).ok().filter(|n| *n > 0)
        };
        let pixels = |key| number(key).and_then(|n| u32::try_from(n).ok());
        let mut size = pixels(PKEY_Video_FrameWidth).zip(pixels(PKEY_Video_FrameHeight));
        // Phones store portrait videos sideways, along with how to turn them.
        if matches!(number(PKEY_Video_Orientation), Some(90 | 270)) {
            size = size.map(|(width, height)| (height, width));
        }
        Ok(Info {
            size,
            // Counted in units of 100 nanoseconds.
            duration_ms: number(PKEY_Media_Duration).map(|n| (n / 10_000) as i64),
        })
    }

    /// A frame that represents the video, at most `size` pixels on each side.
    pub fn preview(path: &Path, size: u32) -> Result<DynamicImage> {
        let _com = Com::start()?;
        // SAFETY: plain COM calls. The bitmap belongs to `shared`, which lives
        // until its pixels are copied.
        let shared = unsafe {
            let item: IShellItem =
                SHCreateItemFromParsingName(&HSTRING::from(path.as_os_str()), None)?;
            let cache: IThumbnailCache =
                CoCreateInstance(&LocalThumbnailCache, None, CLSCTX_INPROC_SERVER)?;
            let mut shared = None;
            // Do not fill the system drive with copies in Windows' own cache.
            let flags = WTS_EXTRACT | WTS_EXTRACTDONOTCACHE;
            cache.GetThumbnail(&item, size, flags, Some(&mut shared), None, None)?;
            shared.context("Windows returned no picture")?
        };
        let image = pixels(unsafe { shared.GetSharedBitmap()? })?;
        Ok(DynamicImage::ImageRgb8(image))
    }

    fn pixels(bitmap: HBITMAP) -> Result<RgbImage> {
        let mut shape = BITMAP::default();
        // SAFETY: `shape` is as large as we say it is.
        let read = unsafe {
            GetObjectW(
                bitmap.into(),
                size_of::<BITMAP>() as i32,
                Some((&raw mut shape).cast::<c_void>()),
            )
        };
        let (width, height) = (shape.bmWidth, shape.bmHeight.abs());
        if read == 0 || width <= 0 || height <= 0 || width > 4096 || height > 4096 {
            bail!("Windows returned an unusable picture");
        }
        let mut format = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                // Negative means the top row comes first.
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bytes = vec![0u8; width as usize * height as usize * 4];
        // SAFETY: `bytes` holds `height` rows of `width` pixels of 4 bytes, which
        // is what `format` asks for.
        let rows = unsafe {
            let context = CreateCompatibleDC(None);
            let rows = GetDIBits(
                context,
                bitmap,
                0,
                height as u32,
                Some(bytes.as_mut_ptr().cast::<c_void>()),
                &mut format,
                DIB_RGB_COLORS,
            );
            let _ = DeleteDC(context);
            rows
        };
        if rows != height {
            bail!("Could not copy the picture from Windows");
        }
        let rgb = bytes
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|p| [p[2], p[1], p[0]]);
        RgbImage::from_raw(width as u32, height as u32, rgb.collect())
            .context("Could not copy the picture from Windows")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_ranges_like_a_web_server() {
        let range = |header| byte_range(header, 1000, 400);
        assert_eq!(range(None), Some((0, 399)));
        assert_eq!(range(Some("bytes=0-")), Some((0, 399)));
        assert_eq!(range(Some("bytes=900-")), Some((900, 999)));
        assert_eq!(range(Some("bytes=10-19")), Some((10, 19)));
        assert_eq!(range(Some("bytes=990-5000")), Some((990, 999)));
        assert_eq!(range(Some("bytes=-100")), Some((900, 999)));
        for bad in ["bytes=1000-", "bytes=5-4", "bytes=-", "bytes=a-b", "x", ""] {
            assert_eq!(range(Some(bad)), None, "{bad}");
        }
        assert_eq!(byte_range(None, 0, 400), None);
    }
}
