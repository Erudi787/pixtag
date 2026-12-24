use anyhow::{Context, Result};
use serde::Deserialize;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    data_dir: Option<PathBuf>,
}

/// Where the database and thumbnails live: `PIXTAG_DATA_DIR`, then `dataDir`
/// in `~/.pixtag/config.json`, then the OS default.
///
/// The file is in the home folder, not AppData, because Windows gives programs
/// started from a packaged app (such as an editor) a private copy of AppData.
///
/// A configured folder that cannot be used is an error. Falling back to the
/// default would open an empty library and look like lost data.
pub fn data_dir(config_dir: &Path, default: PathBuf) -> Result<PathBuf> {
    if let Some(dir) = std::env::var_os("PIXTAG_DATA_DIR") {
        return Ok(dir.into());
    }
    let file = config_dir.join("config.json");
    if !file.try_exists()? {
        return Ok(default);
    }
    let text = std::fs::read_to_string(&file)?;
    let config: Config = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .with_context(|| format!("{} is not valid", file.display()))?;
    Ok(config.data_dir.unwrap_or(default))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_config_and_reports_bad_files() {
        let dir = tempfile::tempdir().unwrap();
        let default = PathBuf::from("default");
        assert_eq!(data_dir(dir.path(), default.clone()).unwrap(), default);
        let file = dir.path().join("config.json");
        std::fs::write(&file, r#"{"dataDir": "D:\\photos-data"}"#).unwrap();
        assert_eq!(
            data_dir(dir.path(), default.clone()).unwrap(),
            PathBuf::from("D:\\photos-data")
        );
        std::fs::write(&file, "{ nope").unwrap();
        assert!(data_dir(dir.path(), default).is_err());
    }
}
