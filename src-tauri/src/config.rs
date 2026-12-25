use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::{Map, Value};
use std::fs;
use std::path::{Path, PathBuf};

const FILE: &str = "config.json";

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
    if let Some(dir) = data_dir_override() {
        return Ok(dir);
    }
    let config = Config::deserialize(Value::Object(read(config_dir)?))
        .with_context(|| format!("{} is not valid", config_dir.join(FILE).display()))?;
    Ok(config.data_dir.unwrap_or(default))
}

pub fn data_dir_override() -> Option<PathBuf> {
    std::env::var_os("PIXTAG_DATA_DIR").map(PathBuf::from)
}

/// Uses this data folder from the next start on. Other settings are kept.
pub fn set_data_dir(config_dir: &Path, data_dir: &Path) -> Result<()> {
    let mut config = read(config_dir)?;
    config.insert("dataDir".into(), serde_json::to_value(data_dir)?);
    fs::create_dir_all(config_dir)?;
    // Replaced in one go, so that it is never half written.
    let new = config_dir.join("config.json.new");
    fs::write(&new, serde_json::to_vec_pretty(&config)?)?;
    fs::rename(&new, config_dir.join(FILE))?;
    Ok(())
}

fn read(config_dir: &Path) -> Result<Map<String, Value>> {
    let file = config_dir.join(FILE);
    if !file.try_exists()? {
        return Ok(Map::new());
    }
    let text = fs::read_to_string(&file)?;
    serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .with_context(|| format!("{} is not valid", file.display()))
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
        assert!(set_data_dir(dir.path(), Path::new("D:\\x")).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{ nope");
    }

    #[test]
    fn saves_the_data_folder_and_keeps_other_settings() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("made");
        let saved = |config: &Path| data_dir(config, PathBuf::from("default")).unwrap();
        set_data_dir(&config, Path::new("D:\\a")).unwrap();
        assert_eq!(saved(&config), PathBuf::from("D:\\a"));
        std::fs::write(config.join(FILE), r#"{"dataDir": "x", "other": 1}"#).unwrap();
        set_data_dir(&config, Path::new("D:\\b")).unwrap();
        assert_eq!(saved(&config), PathBuf::from("D:\\b"));
        let text = std::fs::read_to_string(config.join(FILE)).unwrap();
        assert!(text.contains("other"));
    }
}
