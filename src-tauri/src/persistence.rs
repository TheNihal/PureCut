use crate::runner::ConvertJobInput;
use crate::settings::app_data_root;
use crate::tools::CoverInput;
use crate::trim::TrimSegmentInput;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const CURRENT_SCHEMA_VERSION: u32 = 1;
pub const MAX_FINISHED_JOBS: usize = 50;
pub const INTERRUPTED_ERROR_MESSAGE: &str = "Interrupted before completion — ready to resume";

static WRITE_LOCK: Mutex<()> = Mutex::new(());

fn default_schema_version() -> u32 {
    CURRENT_SCHEMA_VERSION
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedCoverConfig {
    pub image_path: String,
    pub mode: String,
    pub duration_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedTrimSegment {
    pub id: String,
    pub start: f64,
    pub end: f64,
    pub keep: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedTrimSession {
    pub original_path: Option<String>,
    pub current_time: f64,
    pub start_time: f64,
    pub end_time: f64,
    pub multi_cut: bool,
    #[serde(default)]
    pub segments: Vec<PersistedTrimSegment>,
    pub active_segment_id: Option<String>,
    pub export_mode: String,
    pub skip_cut_parts: bool,
    pub format: String,
    pub exact: bool,
    pub output_stem: String,
    pub cover: Option<PersistedCoverConfig>,
    pub show_waveform: bool,
    pub playback_speed: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedConvertItem {
    pub id: String,
    pub input_path: String,
    pub output_stem: String,
    pub selected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedConvertSession {
    pub mode: String,
    #[serde(default)]
    pub items: Vec<PersistedConvertItem>,
    pub focused_id: Option<String>,
    pub format: String,
    pub image_format: String,
    pub image_quality: String,
    pub keep_metadata: bool,
    pub reencode: bool,
    pub pattern: String,
    pub cover: Option<PersistedCoverConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedJoinClip {
    pub id: String,
    pub input_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedJoinSession {
    #[serde(default)]
    pub clips: Vec<PersistedJoinClip>,
    pub preset_mode: String,
    pub format: String,
    pub output_stem: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedToolsSession {
    pub input_path: Option<String>,
    pub sub_mode: String,
    pub compress_preset: String,
    pub target_size_mb: f64,
    pub max_height: u32,
    pub allow_upscale: bool,
    pub compress_format: String,
    pub gif_start: f64,
    pub gif_end: f64,
    pub gif_fps: u32,
    pub gif_width: u32,
    pub audio_action: String,
    pub audio_extract_format: String,
    pub cover: Option<PersistedCoverConfig>,
    pub output_stem: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PersistedMetadataSession {
    #[serde(default)]
    pub item_paths: Vec<String>,
    pub mode: String,
    pub output_dir: String,
    pub preserve_orientation: bool,
    pub preserve_icc: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionSnapshot {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub saved_at_ms: u64,
    pub active_tab: String,
    pub output_dir: String,
    pub trim: PersistedTrimSession,
    pub convert: PersistedConvertSession,
    pub join: PersistedJoinSession,
    pub tools: PersistedToolsSession,
    pub metadata: PersistedMetadataSession,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionPathReport {
    pub session: Option<SessionSnapshot>,
    #[serde(default)]
    pub missing_paths: Vec<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum QueueJobStatus {
    Pending,
    Running,
    Completed,
    Failed,
    Cancelled,
}

impl QueueJobStatus {
    pub fn is_finished(self) -> bool {
        matches!(self, Self::Completed | Self::Failed | Self::Cancelled)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum QueueJobKind {
    TrimSegments,
    ConvertMedia,
    ConvertImages,
    Join,
    Compress,
    Gif,
    CoverTool,
    AudioTool,
    TransformVideo,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum QueueItemStatus {
    Completed,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QueueItemResult {
    pub input_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_path: Option<String>,
    pub status: QueueItemStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum QueuedJobPayload {
    #[serde(rename_all = "camelCase")]
    TrimSegments {
        original_path: String,
        segments: Vec<TrimSegmentInput>,
        merge: bool,
        ext: String,
        exact: bool,
        output_stem: String,
        output_dir: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cover: Option<CoverInput>,
    },
    #[serde(rename_all = "camelCase")]
    ConvertMedia {
        items: Vec<ConvertJobInput>,
        ext: String,
        reencode: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cover: Option<CoverInput>,
    },
    #[serde(rename_all = "camelCase")]
    ConvertImages {
        items: Vec<ConvertJobInput>,
        ext: String,
        quality: String,
        keep_metadata: bool,
    },
    #[serde(rename_all = "camelCase")]
    Join {
        input_paths: Vec<String>,
        ext: String,
        allow_reencode: bool,
        output_stem: String,
        output_dir: String,
    },
    #[serde(rename_all = "camelCase")]
    Compress {
        input_path: String,
        preset: String,
        target_size_mb: f64,
        max_height: u32,
        allow_upscale: bool,
        ext: String,
        output_stem: String,
        output_dir: String,
    },
    #[serde(rename_all = "camelCase")]
    Gif {
        input_path: String,
        start: f64,
        end: f64,
        fps: u32,
        width: u32,
        output_stem: String,
        output_dir: String,
    },
    #[serde(rename_all = "camelCase")]
    CoverTool {
        input_path: String,
        cover: CoverInput,
        output_stem: String,
        output_dir: String,
    },
    #[serde(rename_all = "camelCase")]
    AudioTool {
        input_path: String,
        action: String,
        extract_format: String,
        output_stem: String,
        output_dir: String,
    },
    #[serde(rename_all = "camelCase")]
    TransformVideo {
        input_path: String,
        rotation: u32,
        flip_h: bool,
        flip_v: bool,
        crop_x: f64,
        crop_y: f64,
        crop_w: f64,
        crop_h: f64,
        ext: String,
        #[serde(default)]
        hw_accel_mode: String,
        output_stem: String,
        output_dir: String,
    },
}

impl QueuedJobPayload {
    pub fn kind(&self) -> QueueJobKind {
        match self {
            Self::TrimSegments { .. } => QueueJobKind::TrimSegments,
            Self::ConvertMedia { .. } => QueueJobKind::ConvertMedia,
            Self::ConvertImages { .. } => QueueJobKind::ConvertImages,
            Self::Join { .. } => QueueJobKind::Join,
            Self::Compress { .. } => QueueJobKind::Compress,
            Self::Gif { .. } => QueueJobKind::Gif,
            Self::CoverTool { .. } => QueueJobKind::CoverTool,
            Self::AudioTool { .. } => QueueJobKind::AudioTool,
            Self::TransformVideo { .. } => QueueJobKind::TransformVideo,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QueuedJobRecord {
    pub id: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at_ms: Option<u64>,
    pub status: QueueJobStatus,
    pub kind: QueueJobKind,
    pub title: String,
    pub subtitle: String,
    #[serde(default)]
    pub source_paths: Vec<String>,
    #[serde(default)]
    pub missing_sources: Vec<String>,
    pub payload: QueuedJobPayload,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_results: Option<Vec<QueueItemResult>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QueueSnapshot {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub updated_at_ms: u64,
    #[serde(default)]
    pub jobs: Vec<QueuedJobRecord>,
}

impl Default for QueueSnapshot {
    fn default() -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            updated_at_ms: 0,
            jobs: Vec::new(),
        }
    }
}

pub fn session_file_path() -> Option<PathBuf> {
    app_data_root().map(|r| r.join("session.json"))
}

pub fn queue_file_path() -> Option<PathBuf> {
    app_data_root().map(|r| r.join("queue.json"))
}

/// Serializes `value` as pretty JSON to `<path>.tmp`, flushes and syncs to disk,
/// then atomically renames over `path`.
pub fn write_atomic_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let _guard = WRITE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let json = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    let tmp_path = PathBuf::from(format!("{}.tmp", path.display()));

    let write_res = (|| -> Result<(), String> {
        let mut file = fs::File::create(&tmp_path).map_err(|e| e.to_string())?;
        file.write_all(json.as_bytes()).map_err(|e| e.to_string())?;
        file.flush().map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.to_string());
    }

    Ok(())
}

/// Reads and deserializes JSON from `path`, falling back to `T::default()` on missing
/// or unreadable/corrupt files. Existing corrupt files are renamed to `<path>.corrupt.bak`.
pub fn read_json_with_backup<T: DeserializeOwned + Default>(path: &Path) -> T {
    if !path.exists() {
        return T::default();
    }

    if let Ok(raw) = fs::read_to_string(path) {
        if let Ok(parsed) = serde_json::from_str::<T>(&raw) {
            return parsed;
        }
    }

    let backup_path = PathBuf::from(format!("{}.corrupt.bak", path.display()));
    if backup_path.exists() {
        let _ = fs::remove_file(&backup_path);
    }
    let _ = fs::rename(path, &backup_path);

    T::default()
}

/// Returns deduplicated paths from `paths` that do not currently point to a regular file.
pub fn collect_missing_sources(paths: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut missing = Vec::new();
    for raw in paths {
        if raw.trim().is_empty() {
            continue;
        }
        if !seen.insert(raw.clone()) {
            continue;
        }
        if !Path::new(raw).is_file() {
            missing.push(raw.clone());
        }
    }
    missing
}

fn collect_session_source_paths(session: &SessionSnapshot) -> Vec<String> {
    let mut paths = Vec::new();
    if let Some(ref p) = session.trim.original_path {
        paths.push(p.clone());
    }
    if let Some(ref cover) = session.trim.cover {
        paths.push(cover.image_path.clone());
    }
    for item in &session.convert.items {
        paths.push(item.input_path.clone());
    }
    if let Some(ref cover) = session.convert.cover {
        paths.push(cover.image_path.clone());
    }
    for clip in &session.join.clips {
        paths.push(clip.input_path.clone());
    }
    if let Some(ref p) = session.tools.input_path {
        paths.push(p.clone());
    }
    if let Some(ref cover) = session.tools.cover {
        paths.push(cover.image_path.clone());
    }
    for p in &session.metadata.item_paths {
        paths.push(p.clone());
    }
    paths
}

pub fn load_session_from(path: &Path) -> SessionPathReport {
    let session: Option<SessionSnapshot> = read_json_with_backup(path);
    let missing_paths = match session.as_ref() {
        Some(s) => collect_missing_sources(&collect_session_source_paths(s)),
        None => Vec::new(),
    };
    SessionPathReport {
        session,
        missing_paths,
    }
}

/// Loads `queue.json`, resets any stale `Running` entries back to `Pending` with an
/// interruption notice, refreshes `missing_sources` via disk checks, and caps finished history.
pub fn load_and_sanitize_queue_from(path: &Path) -> QueueSnapshot {
    let mut snapshot: QueueSnapshot = read_json_with_backup(path);
    for job in &mut snapshot.jobs {
        if job.status == QueueJobStatus::Running {
            job.status = QueueJobStatus::Pending;
            job.error_message = Some(INTERRUPTED_ERROR_MESSAGE.to_string());
        }
        job.missing_sources = collect_missing_sources(&job.source_paths);
    }
    prune_finished_jobs(&mut snapshot.jobs, MAX_FINISHED_JOBS);
    snapshot
}

/// Keeps all non-finished (`Pending` / `Running`) jobs and trims finished
/// (`Completed` / `Failed` / `Cancelled`) history down to `max_finished` newest entries.
pub fn prune_finished_jobs(jobs: &mut Vec<QueuedJobRecord>, max_finished: usize) {
    let mut finished: Vec<(usize, u64)> = jobs
        .iter()
        .enumerate()
        .filter(|(_, job)| job.status.is_finished())
        .map(|(idx, job)| (idx, job.finished_at_ms.unwrap_or(job.updated_at_ms)))
        .collect();

    if finished.len() <= max_finished {
        return;
    }

    finished.sort_by_key(|&(idx, ts)| (ts, idx));
    let remove_count = finished.len() - max_finished;
    let to_remove: HashSet<usize> = finished
        .into_iter()
        .take(remove_count)
        .map(|(idx, _)| idx)
        .collect();

    let mut idx = 0usize;
    jobs.retain(|_| {
        let keep = !to_remove.contains(&idx);
        idx += 1;
        keep
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runner::ConvertJobInput;
    use crate::tools::CoverInput;
    use crate::trim::TrimSegmentInput;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_test_dir(prefix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("purecut_{prefix}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn atomic_write_and_roundtrip_session_and_queue() {
        let dir = unique_test_dir("atomic_roundtrip");
        let existing_video = dir.join("clip.mp4");
        fs::write(&existing_video, b"dummy").unwrap();
        let existing_str = existing_video.to_string_lossy().into_owned();

        let session_path = dir.join("session.json");
        let session = SessionSnapshot {
            schema_version: CURRENT_SCHEMA_VERSION,
            saved_at_ms: 1_765_000_000_123,
            active_tab: "trim".into(),
            output_dir: r"D:\Exports".into(),
            trim: PersistedTrimSession {
                original_path: Some(existing_str.clone()),
                current_time: 12.5,
                start_time: 2.0,
                end_time: 25.0,
                multi_cut: true,
                segments: vec![PersistedTrimSegment {
                    id: "seg-1".into(),
                    start: 2.0,
                    end: 25.0,
                    keep: true,
                }],
                active_segment_id: Some("seg-1".into()),
                export_mode: "merge".into(),
                skip_cut_parts: false,
                format: "mp4".into(),
                exact: true,
                output_stem: "clip_trimmed".into(),
                cover: Some(PersistedCoverConfig {
                    image_path: existing_str.clone(),
                    mode: "attach".into(),
                    duration_sec: 1.5,
                }),
                show_waveform: true,
                playback_speed: 1.25,
            },
            convert: PersistedConvertSession {
                mode: "media".into(),
                items: vec![PersistedConvertItem {
                    id: "conv-1".into(),
                    input_path: existing_str.clone(),
                    output_stem: "clip".into(),
                    selected: true,
                }],
                focused_id: Some("conv-1".into()),
                format: "mkv".into(),
                image_format: "png".into(),
                image_quality: "high".into(),
                keep_metadata: true,
                reencode: false,
                pattern: "{name}_converted".into(),
                cover: None,
            },
            join: PersistedJoinSession {
                clips: vec![PersistedJoinClip {
                    id: "join-1".into(),
                    input_path: existing_str.clone(),
                }],
                preset_mode: "matching".into(),
                format: "mkv".into(),
                output_stem: "joined".into(),
            },
            tools: PersistedToolsSession {
                input_path: Some(existing_str.clone()),
                sub_mode: "compress".into(),
                compress_preset: "balanced".into(),
                target_size_mb: 25.0,
                max_height: 1080,
                allow_upscale: false,
                compress_format: "mp4".into(),
                gif_start: 0.0,
                gif_end: 5.0,
                gif_fps: 15,
                gif_width: 640,
                audio_action: "extract".into(),
                audio_extract_format: "mp3".into(),
                cover: None,
                output_stem: "clip_compressed".into(),
            },
            metadata: PersistedMetadataSession {
                item_paths: vec![existing_str.clone()],
                mode: "light".into(),
                output_dir: String::new(),
                preserve_orientation: true,
                preserve_icc: true,
            },
        };

        write_atomic_json(&session_path, &session).unwrap();
        assert!(!dir.join("session.json.tmp").exists());
        let report = load_session_from(&session_path);
        assert_eq!(report.session.as_ref(), Some(&session));
        assert!(report.missing_paths.is_empty());

        let queue_path = dir.join("queue.json");
        let queue = QueueSnapshot {
            schema_version: CURRENT_SCHEMA_VERSION,
            updated_at_ms: 1_765_000_000_456,
            jobs: vec![QueuedJobRecord {
                id: "job-1".into(),
                created_at_ms: 1_765_000_000_100,
                updated_at_ms: 1_765_000_000_200,
                started_at_ms: None,
                finished_at_ms: None,
                status: QueueJobStatus::Pending,
                kind: QueueJobKind::TrimSegments,
                title: "Trim clip.mp4".into(),
                subtitle: "1 segment · MP4".into(),
                source_paths: vec![existing_str.clone()],
                missing_sources: vec![],
                payload: QueuedJobPayload::TrimSegments {
                    original_path: existing_str.clone(),
                    segments: vec![TrimSegmentInput { start: 2.0, end: 25.0 }],
                    merge: true,
                    ext: "mp4".into(),
                    exact: true,
                    output_stem: "clip_trimmed".into(),
                    output_dir: r"D:\Exports".into(),
                    cover: Some(CoverInput {
                        image_path: existing_str,
                        mode: "attach".into(),
                        duration_sec: 1.5,
                    }),
                },
                output_path: None,
                output_count: None,
                error_message: None,
                item_results: None,
            }],
        };

        write_atomic_json(&queue_path, &queue).unwrap();
        assert!(!dir.join("queue.json.tmp").exists());
        let loaded_queue = load_and_sanitize_queue_from(&queue_path);
        assert_eq!(loaded_queue, queue);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_json_creates_backup_and_falls_back() {
        let dir = unique_test_dir("corrupt_json");
        let queue_path = dir.join("queue.json");
        fs::write(&queue_path, "{bad").unwrap();

        let loaded: QueueSnapshot = read_json_with_backup(&queue_path);
        assert_eq!(loaded, QueueSnapshot::default());
        assert!(!queue_path.exists());
        assert!(dir.join("queue.json.corrupt.bak").is_file());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_queue_recovers_running_to_pending_and_checks_missing_files() {
        let dir = unique_test_dir("recover_running");
        let existing = dir.join("present.mp4");
        fs::write(&existing, b"video").unwrap();
        let existing_str = existing.to_string_lossy().into_owned();
        let missing_str = dir.join("missing.mp4").to_string_lossy().into_owned();

        let queue_path = dir.join("queue.json");
        let snapshot = QueueSnapshot {
            schema_version: CURRENT_SCHEMA_VERSION,
            updated_at_ms: 100,
            jobs: vec![
                QueuedJobRecord {
                    id: "j-running".into(),
                    created_at_ms: 10,
                    updated_at_ms: 20,
                    started_at_ms: Some(15),
                    finished_at_ms: None,
                    status: QueueJobStatus::Running,
                    kind: QueueJobKind::Compress,
                    title: "Compress present.mp4".into(),
                    subtitle: "Balanced".into(),
                    source_paths: vec![existing_str.clone()],
                    missing_sources: vec![],
                    payload: QueuedJobPayload::Compress {
                        input_path: existing_str,
                        preset: "balanced".into(),
                        target_size_mb: 20.0,
                        max_height: 1080,
                        allow_upscale: false,
                        ext: "mp4".into(),
                        output_stem: "present_compressed".into(),
                        output_dir: String::new(),
                    },
                    output_path: None,
                    output_count: None,
                    error_message: None,
                    item_results: None,
                },
                QueuedJobRecord {
                    id: "j-pending".into(),
                    created_at_ms: 30,
                    updated_at_ms: 30,
                    started_at_ms: None,
                    finished_at_ms: None,
                    status: QueueJobStatus::Pending,
                    kind: QueueJobKind::ConvertMedia,
                    title: "Convert missing.mp4".into(),
                    subtitle: "MKV".into(),
                    source_paths: vec![missing_str.clone()],
                    missing_sources: vec![],
                    payload: QueuedJobPayload::ConvertMedia {
                        items: vec![ConvertJobInput {
                            input_path: missing_str.clone(),
                            output_stem: "missing".into(),
                            output_dir: String::new(),
                        }],
                        ext: "mkv".into(),
                        reencode: false,
                        cover: None,
                    },
                    output_path: None,
                    output_count: None,
                    error_message: None,
                    item_results: None,
                },
            ],
        };
        write_atomic_json(&queue_path, &snapshot).unwrap();

        let loaded = load_and_sanitize_queue_from(&queue_path);
        assert_eq!(loaded.jobs.len(), 2);
        assert_eq!(loaded.jobs[0].status, QueueJobStatus::Pending);
        assert_eq!(
            loaded.jobs[0].error_message.as_deref(),
            Some("Interrupted before completion — ready to resume")
        );
        assert!(loaded.jobs[0].missing_sources.is_empty());
        assert_eq!(loaded.jobs[1].status, QueueJobStatus::Pending);
        assert_eq!(loaded.jobs[1].missing_sources, vec![missing_str]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn prune_finished_jobs_keeps_all_pending_and_caps_finished_at_50() {
        let mut jobs = Vec::new();
        let make_job = |id: String, status: QueueJobStatus, ts: u64| QueuedJobRecord {
            id,
            created_at_ms: ts,
            updated_at_ms: ts,
            started_at_ms: None,
            finished_at_ms: matches!(
                status,
                QueueJobStatus::Completed | QueueJobStatus::Failed | QueueJobStatus::Cancelled
            )
            .then_some(ts),
            status,
            kind: QueueJobKind::AudioTool,
            title: "Audio".into(),
            subtitle: "MP3".into(),
            source_paths: vec![],
            missing_sources: vec![],
            payload: QueuedJobPayload::AudioTool {
                input_path: "a.mp4".into(),
                action: "extract".into(),
                extract_format: "mp3".into(),
                output_stem: "a".into(),
                output_dir: String::new(),
            },
            output_path: None,
            output_count: None,
            error_message: None,
            item_results: None,
        };

        let mut pending_added = 0;
        for i in 0..60u64 {
            if i % 12 == 0 && pending_added < 5 {
                jobs.push(make_job(
                    format!("pending-{pending_added}"),
                    QueueJobStatus::Pending,
                    1000 + i,
                ));
                pending_added += 1;
            }
            let status = match i % 3 {
                0 => QueueJobStatus::Completed,
                1 => QueueJobStatus::Failed,
                _ => QueueJobStatus::Cancelled,
            };
            jobs.push(make_job(format!("finished-{i}"), status, 1000 + i));
        }

        prune_finished_jobs(&mut jobs, 50);

        let pending_count = jobs
            .iter()
            .filter(|j| j.status == QueueJobStatus::Pending)
            .count();
        let finished_count = jobs
            .iter()
            .filter(|j| {
                matches!(
                    j.status,
                    QueueJobStatus::Completed | QueueJobStatus::Failed | QueueJobStatus::Cancelled
                )
            })
            .count();

        assert_eq!(pending_count, 5);
        assert_eq!(finished_count, 50);
        // Oldest 10 finished jobs (0..10) should be pruned; finished-10..finished-59 kept
        assert!(!jobs.iter().any(|j| j.id == "finished-0"));
        assert!(!jobs.iter().any(|j| j.id == "finished-9"));
        assert!(jobs.iter().any(|j| j.id == "finished-10"));
        assert!(jobs.iter().any(|j| j.id == "finished-59"));
    }
}
