use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecentFileEntry {
    pub path: String,
    pub file_name: String,
    pub tool: String,
    #[serde(default)]
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedAppSettings {
    pub ffmpeg_path: Option<String>,
    pub ffmpeg_source: Option<String>,
    #[serde(default)]
    pub exiftool_path: Option<String>,
    #[serde(default)]
    pub exiftool_source: Option<String>,
    #[serde(default)]
    pub default_output_dir: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default)]
    pub reduce_motion: bool,
    #[serde(default = "default_inspector_open")]
    pub inspector_open: bool,
    #[serde(default = "default_mkv")]
    pub last_trim_format: String,
    #[serde(default = "default_mkv")]
    pub last_convert_format: String,
    #[serde(default = "default_mkv")]
    pub last_join_format: String,
    #[serde(default = "default_mp4")]
    pub last_tools_format: String,
    #[serde(default)]
    pub window_width: Option<u32>,
    #[serde(default)]
    pub window_height: Option<u32>,
    #[serde(default)]
    pub window_maximized: bool,
    #[serde(default)]
    pub recent_files: Vec<RecentFileEntry>,
    #[serde(default = "default_auto_check_updates")]
    pub auto_check_updates: bool,
    #[serde(default)]
    pub auto_download_updates: bool,
    #[serde(default)]
    pub last_update_check_ms: u64,
    #[serde(default = "default_hw_accel_mode")]
    pub hw_accel_mode: String,
    #[serde(default = "default_notify_on_queue_complete")]
    pub notify_on_queue_complete: bool,
}

fn default_theme() -> String {
    "light".to_string()
}

fn default_inspector_open() -> bool {
    true
}

fn default_mkv() -> String {
    "mkv".to_string()
}

fn default_mp4() -> String {
    "mp4".to_string()
}

fn default_auto_check_updates() -> bool {
    true
}

fn default_hw_accel_mode() -> String {
    "auto".to_string()
}

fn default_notify_on_queue_complete() -> bool {
    true
}

impl Default for PersistedAppSettings {
    fn default() -> Self {
        Self {
            ffmpeg_path: None,
            ffmpeg_source: None,
            exiftool_path: None,
            exiftool_source: None,
            default_output_dir: String::new(),
            theme: default_theme(),
            reduce_motion: false,
            inspector_open: default_inspector_open(),
            last_trim_format: default_mkv(),
            last_convert_format: default_mkv(),
            last_join_format: default_mkv(),
            last_tools_format: default_mp4(),
            window_width: None,
            window_height: None,
            window_maximized: false,
            recent_files: Vec::new(),
            auto_check_updates: default_auto_check_updates(),
            auto_download_updates: false,
            last_update_check_ms: 0,
            hw_accel_mode: default_hw_accel_mode(),
            notify_on_queue_complete: default_notify_on_queue_complete(),
        }
    }
}

pub fn app_data_root() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(not(target_os = "windows"))]
    let base = std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share"));
    base.map(|b| b.join("PureCut"))
}

fn legacy_app_data_root() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(not(target_os = "windows"))]
    let base = std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share"));
    base.map(|b| b.join("VideoTool"))
}

pub fn settings_file_path() -> Option<PathBuf> {
    app_data_root().map(|r| r.join("settings.json"))
}

pub fn load_settings_from(path: &PathBuf) -> PersistedAppSettings {
    let Ok(raw) = fs::read_to_string(path) else {
        return PersistedAppSettings::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_settings_to(path: &PathBuf, settings: &PersistedAppSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

pub fn load_settings() -> PersistedAppSettings {
    if let Some(path) = settings_file_path() {
        if path.is_file() {
            return load_settings_from(&path);
        }
    }
    if let Some(legacy) = legacy_app_data_root().map(|r| r.join("settings.json")) {
        if legacy.is_file() {
            return load_settings_from(&legacy);
        }
    }
    PersistedAppSettings::default()
}

pub fn save_settings(settings: &PersistedAppSettings) -> Result<(), String> {
    let Some(path) = settings_file_path() else {
        return Err("LOCALAPPDATA is not available".to_string());
    };
    save_settings_to(&path, settings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn settings_roundtrip_preserves_all_fields() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("vt_settings_{nanos}"));
        let file = dir.join("settings.json");

        let s = PersistedAppSettings {
            ffmpeg_path: Some(r"C:\ffmpeg\bin\ffmpeg.exe".into()),
            ffmpeg_source: Some("Chosen manually".into()),
            exiftool_path: Some(r"C:\exiftool\exiftool.exe".into()),
            exiftool_source: Some("Chosen manually".into()),
            default_output_dir: r"D:\Exports".into(),
            theme: "dark".into(),
            reduce_motion: true,
            inspector_open: false,
            last_trim_format: "mp4".into(),
            last_convert_format: "mov".into(),
            last_join_format: "mkv".into(),
            last_tools_format: "mp4".into(),
            window_width: Some(1280),
            window_height: Some(800),
            window_maximized: true,
            recent_files: vec![RecentFileEntry {
                path: r"D:\Clips\demo.mp4".into(),
                file_name: "demo.mp4".into(),
                tool: "trim".into(),
                timestamp_ms: 123456,
            }],
            auto_check_updates: false,
            auto_download_updates: true,
            last_update_check_ms: 1_765_000_000_000,
            hw_accel_mode: "nvenc".into(),
            notify_on_queue_complete: false,
        };
        save_settings_to(&file, &s).unwrap();
        let loaded = load_settings_from(&file);
        assert_eq!(loaded.ffmpeg_path, s.ffmpeg_path);
        assert_eq!(loaded.ffmpeg_source, s.ffmpeg_source);
        assert_eq!(loaded.default_output_dir, s.default_output_dir);
        assert_eq!(loaded.theme, "dark");
        assert!(loaded.reduce_motion);
        assert!(!loaded.inspector_open);
        assert_eq!(loaded.last_trim_format, "mp4");
        assert_eq!(loaded.window_width, Some(1280));
        assert!(loaded.window_maximized);
        assert_eq!(loaded.recent_files.len(), 1);
        assert!(!loaded.auto_check_updates);
        assert!(loaded.auto_download_updates);
        assert_eq!(loaded.last_update_check_ms, 1_765_000_000_000);
        assert_eq!(loaded.hw_accel_mode, "nvenc");
        assert!(!loaded.notify_on_queue_complete);

        let _ = fs::remove_dir_all(&dir);
    }
}
