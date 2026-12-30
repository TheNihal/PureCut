use crate::settings::{app_data_root, load_settings, save_settings};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::Emitter;
use zip::ZipArchive;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const GYAN_ESSENTIALS_ZIP_URL: &str =
    "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";
pub const GYAN_ESSENTIALS_SHA256_URL: &str =
    "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip.sha256";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegInfo {
    pub ffmpeg_path: String,
    pub ffprobe_path: String,
    pub version: String,
    pub source: String,
    pub encoders: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallProgressPayload {
    pub phase: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbedStream {
    pub codec_type: String,
    pub codec_name: String,
    pub profile: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub pix_fmt: Option<String>,
    pub sample_rate: Option<u32>,
    pub channels: Option<u32>,
    pub fps: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbedMedia {
    pub path: String,
    pub file_name: String,
    pub stem: String,
    pub ext: String,
    pub folder: String,
    pub duration: Option<f64>,
    pub start_time: f64,
    pub size_bytes: u64,
    pub needs_remux: bool,
    pub streams: Vec<ProbedStream>,
}

#[derive(Debug)]
pub enum SetupError {
    NotHttps(String),
    Network(String),
    ChecksumMismatch { expected: String, actual: String },
    DiskFull(String),
    Cancelled,
    ValidationFailed(String),
    Io(String),
}

impl std::fmt::Display for SetupError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SetupError::NotHttps(u) => write!(f, "Refused non-HTTPS URL: {u}"),
            SetupError::Network(msg) => write!(f, "Network error: {msg}"),
            SetupError::ChecksumMismatch { expected, actual } => write!(
                f,
                "SHA-256 checksum mismatch (expected {expected}, got {actual}). Downloaded file deleted."
            ),
            SetupError::DiskFull(msg) => write!(f, "Not enough disk space: {msg}"),
            SetupError::Cancelled => write!(f, "Download cancelled by user"),
            SetupError::ValidationFailed(msg) => write!(f, "Validation failed: {msg}"),
            SetupError::Io(msg) => write!(f, "Filesystem error: {msg}"),
        }
    }
}

pub fn app_ffmpeg_bin_dir() -> Option<PathBuf> {
    app_data_root().map(|r| r.join("ffmpeg").join("bin"))
}

pub fn load_saved_ffmpeg_path() -> Option<(String, Option<String>)> {
    let s = load_settings();
    s.ffmpeg_path.map(|p| (p, s.ffmpeg_source))
}

pub fn save_ffmpeg_path(ffmpeg_path: &str, source: &str) -> Result<(), String> {
    let mut s = load_settings();
    s.ffmpeg_path = Some(ffmpeg_path.to_string());
    s.ffmpeg_source = Some(source.to_string());
    save_settings(&s)
}

pub fn clear_saved_ffmpeg_path() -> Result<(), String> {
    let mut s = load_settings();
    s.ffmpeg_path = None;
    s.ffmpeg_source = None;
    save_settings(&s)
}

fn exe_names() -> (&'static str, &'static str) {
    if cfg!(target_os = "windows") {
        ("ffmpeg.exe", "ffprobe.exe")
    } else {
        ("ffmpeg", "ffprobe")
    }
}

pub fn run_hidden(program: &Path, args: &[&str]) -> io::Result<std::process::Output> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.output()
}

pub fn parse_version_output(stdout: &str) -> Option<String> {
    let first_line = stdout.lines().next()?.trim();
    let rest = first_line.strip_prefix("ffmpeg version ")?;
    let ver = rest.split_whitespace().next()?.trim();
    if ver.is_empty() {
        None
    } else {
        Some(ver.to_string())
    }
}

pub fn parse_encoders_output(stdout: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut in_table = false;
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed == "------" {
            in_table = true;
            continue;
        }
        if !in_table {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let _flags = parts.next();
        if let Some(name) = parts.next() {
            if seen.insert(name.to_string()) {
                out.push(name.to_string());
            }
        }
    }
    out
}

pub fn validate_candidate(ffmpeg_path: &Path, source: &str) -> Option<FfmpegInfo> {
    let (ff_name, fp_name) = exe_names();
    let file_name = ffmpeg_path.file_name()?.to_string_lossy();
    if !file_name.eq_ignore_ascii_case(ff_name) || !ffmpeg_path.is_file() {
        return None;
    }
    let ffprobe_path = ffmpeg_path.with_file_name(fp_name);
    if !ffprobe_path.is_file() {
        return None;
    }

    let ff_out = run_hidden(ffmpeg_path, &["-version"]).ok()?;
    if !ff_out.status.success() {
        return None;
    }
    let fp_out = run_hidden(&ffprobe_path, &["-version"]).ok()?;
    if !fp_out.status.success() {
        return None;
    }

    let version_text = String::from_utf8_lossy(&ff_out.stdout);
    let version = parse_version_output(&version_text).unwrap_or_else(|| "unknown".into());

    let encoders_out = run_hidden(ffmpeg_path, &["-hide_banner", "-encoders"]).ok();
    let encoders = encoders_out
        .filter(|o| o.status.success())
        .map(|o| parse_encoders_output(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or_default();

    Some(FfmpegInfo {
        ffmpeg_path: ffmpeg_path.to_string_lossy().into_owned(),
        ffprobe_path: ffprobe_path.to_string_lossy().into_owned(),
        version,
        source: source.to_string(),
        encoders,
    })
}

#[derive(Debug, Clone)]
pub struct CandidateLocation {
    pub ffmpeg_path: PathBuf,
    pub source: String,
}

pub fn collect_candidates(
    saved: Option<(String, Option<String>)>,
    app_data_dir: Option<PathBuf>,
    exe_dir: Option<PathBuf>,
    path_env: Option<String>,
    local_app_data: Option<PathBuf>,
    user_profile: Option<PathBuf>,
    program_data: Option<PathBuf>,
) -> Vec<CandidateLocation> {
    let (ff_name, _) = exe_names();
    let mut list = Vec::new();

    // 1. Saved path from Settings
    if let Some((saved_path, saved_src)) = saved {
        list.push(CandidateLocation {
            ffmpeg_path: PathBuf::from(saved_path),
            source: saved_src.unwrap_or_else(|| "Saved in Settings".into()),
        });
    }

    // 2. App's own folder in %LOCALAPPDATA%
    if let Some(app_dir) = app_data_dir {
        list.push(CandidateLocation {
            ffmpeg_path: app_dir.join("ffmpeg").join("bin").join(ff_name),
            source: "App data (%LOCALAPPDATA%)".into(),
        });
        list.push(CandidateLocation {
            ffmpeg_path: app_dir.join("ffmpeg").join(ff_name),
            source: "App data (%LOCALAPPDATA%)".into(),
        });
    }

    // 3. Next to the app .exe
    if let Some(dir) = exe_dir {
        list.push(CandidateLocation {
            ffmpeg_path: dir.join(ff_name),
            source: "Next to app .exe".into(),
        });
    }

    // 4. System PATH
    if let Some(paths) = path_env {
        for dir in std::env::split_paths(&paths) {
            list.push(CandidateLocation {
                ffmpeg_path: dir.join(ff_name),
                source: "System PATH".into(),
            });
        }
    }

    // 5. Common locations: winget, Scoop, Chocolatey, C:\ffmpeg\bin
    if let Some(local) = local_app_data {
        let winget_pkgs = local.join("Microsoft").join("WinGet").join("Packages");
        if let Ok(entries) = fs::read_dir(&winget_pkgs) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if name.starts_with("gyan.ffmpeg") || name.contains("ffmpeg") {
                    if let Ok(sub_entries) = fs::read_dir(entry.path()) {
                        for sub in sub_entries.flatten() {
                            let sub_path = sub.path();
                            list.push(CandidateLocation {
                                ffmpeg_path: sub_path.join("bin").join(ff_name),
                                source: "winget".into(),
                            });
                            list.push(CandidateLocation {
                                ffmpeg_path: sub_path.join(ff_name),
                                source: "winget".into(),
                            });
                        }
                    }
                }
            }
        }
        list.push(CandidateLocation {
            ffmpeg_path: local
                .join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join(ff_name),
            source: "winget".into(),
        });
    }

    let scoop_roots: Vec<PathBuf> = [
        std::env::var_os("SCOOP").map(PathBuf::from),
        user_profile.map(|u| u.join("scoop")),
    ]
    .into_iter()
    .flatten()
    .collect();

    for root in scoop_roots {
        for pkg in ["ffmpeg", "ffmpeg-essentials", "ffmpeg-gyan-nightly"] {
            list.push(CandidateLocation {
                ffmpeg_path: root
                    .join("apps")
                    .join(pkg)
                    .join("current")
                    .join("bin")
                    .join(ff_name),
                source: "Scoop".into(),
            });
        }
        list.push(CandidateLocation {
            ffmpeg_path: root.join("shims").join(ff_name),
            source: "Scoop".into(),
        });
    }

    if let Some(pd) = program_data {
        let choco_lib = pd.join("chocolatey").join("lib");
        for pkg in ["ffmpeg", "ffmpeg-full"] {
            list.push(CandidateLocation {
                ffmpeg_path: choco_lib
                    .join(pkg)
                    .join("tools")
                    .join("ffmpeg")
                    .join("bin")
                    .join(ff_name),
                source: "Chocolatey".into(),
            });
        }
        list.push(CandidateLocation {
            ffmpeg_path: pd.join("chocolatey").join("bin").join(ff_name),
            source: "Chocolatey".into(),
        });
    }

    list.push(CandidateLocation {
        ffmpeg_path: PathBuf::from(r"C:\ffmpeg\bin").join(ff_name),
        source: r"C:\ffmpeg\bin".into(),
    });

    list
}

pub fn detect_ffmpeg_with_candidates(candidates: &[CandidateLocation]) -> Option<FfmpegInfo> {
    let mut seen = HashSet::new();
    for cand in candidates {
        let key = cand.ffmpeg_path.to_string_lossy().to_ascii_lowercase();
        if !seen.insert(key) {
            continue;
        }
        if let Some(info) = validate_candidate(&cand.ffmpeg_path, &cand.source) {
            return Some(info);
        }
    }
    None
}

pub fn detect_ffmpeg(ignore_saved: bool) -> Option<FfmpegInfo> {
    let saved = if ignore_saved {
        None
    } else {
        load_saved_ffmpeg_path()
    };
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));
    let candidates = collect_candidates(
        saved,
        app_data_root(),
        exe_dir,
        std::env::var("PATH").ok(),
        std::env::var_os("LOCALAPPDATA").map(PathBuf::from),
        std::env::var_os("USERPROFILE").map(PathBuf::from),
        std::env::var_os("ProgramData").map(PathBuf::from),
    );
    match detect_ffmpeg_with_candidates(&candidates) {
        Some(found) => {
            let _ = save_ffmpeg_path(&found.ffmpeg_path, &found.source);
            Some(found)
        }
        None => {
            // If saved path stopped working and nothing else was found, clear stale saved path
            let _ = clear_saved_ffmpeg_path();
            None
        }
    }
}

pub fn detect_losslesscut(ffmpeg_path: Option<&str>) -> Option<String> {
    let ff = ffmpeg_path?;
    let exe = Path::new(ff).parent()?.parent()?.join("LosslessCut.exe");
    if exe.is_file() {
        Some(exe.to_string_lossy().into_owned())
    } else {
        None
    }
}

// ---------------------------------------------------------------- Media Probing & Args

pub fn parse_ffprobe_json(raw: &str, file_path: &Path) -> Result<ProbedMedia, String> {
    let v: serde_json::Value =
        serde_json::from_str(raw).map_err(|e| format!("Invalid ffprobe JSON: {e}"))?;
    let format = v.get("format").cloned().unwrap_or(serde_json::Value::Null);
    let raw_streams = v
        .get("streams")
        .and_then(|s| s.as_array())
        .cloned()
        .unwrap_or_default();

    // Ignore cover-art streams (attached_pic)
    let mut streams = Vec::new();
    for s in raw_streams {
        let attached_pic = s
            .get("disposition")
            .and_then(|d| d.get("attached_pic"))
            .and_then(|a| a.as_i64())
            .unwrap_or(0);
        if attached_pic != 0 {
            continue;
        }
        let codec_type = s
            .get("codec_type")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        if codec_type != "video" && codec_type != "audio" && codec_type != "subtitle" {
            continue;
        }
        let codec_name = s
            .get("codec_name")
            .and_then(|x| x.as_str())
            .unwrap_or("unknown")
            .to_string();
        let profile = s.get("profile").and_then(|x| x.as_str()).map(str::to_string);
        let width = s.get("width").and_then(|x| x.as_u64()).map(|n| n as u32);
        let height = s.get("height").and_then(|x| x.as_u64()).map(|n| n as u32);
        let pix_fmt = s.get("pix_fmt").and_then(|x| x.as_str()).map(str::to_string);
        let sample_rate = s
            .get("sample_rate")
            .and_then(|x| x.as_str())
            .and_then(|r| r.parse::<u32>().ok());
        let channels = s.get("channels").and_then(|x| x.as_u64()).map(|n| n as u32);
        let fps = s
            .get("avg_frame_rate")
            .and_then(|x| x.as_str())
            .map(str::to_string);

        streams.push(ProbedStream {
            codec_type,
            codec_name,
            profile,
            width,
            height,
            pix_fmt,
            sample_rate,
            channels,
            fps,
        });
    }

    if !streams
        .iter()
        .any(|s| s.codec_type == "video" || s.codec_type == "audio")
    {
        return Err("No video or audio found in this file".to_string());
    }

    let duration = format
        .get("duration")
        .and_then(|d| d.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|d| d.is_finite() && *d > 0.0);

    let start_time = format
        .get("start_time")
        .and_then(|d| d.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|d| d.is_finite())
        .unwrap_or(0.0);

    let size_bytes = fs::metadata(file_path)
        .map(|m| m.len())
        .ok()
        .or_else(|| {
            format
                .get("size")
                .and_then(|s| s.as_str())
                .and_then(|s| s.parse::<u64>().ok())
        })
        .unwrap_or(0);

    let path_str = file_path.to_string_lossy().into_owned();
    let file_name = file_path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| path_str.clone());
    let stem = file_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| file_name.clone());
    let ext = file_path
        .extension()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let folder = file_path
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();

    let needs_remux = path_str.to_ascii_lowercase().ends_with(".webm") || duration.is_none();

    Ok(ProbedMedia {
        path: path_str,
        file_name,
        stem,
        ext,
        folder,
        duration,
        start_time,
        size_bytes,
        needs_remux,
        streams,
    })
}

pub fn probe_media(ffprobe_path: &Path, file_path: &Path) -> Result<ProbedMedia, String> {
    if !file_path.is_file() {
        return Err(format!("File does not exist: {}", file_path.display()));
    }
    let path_str = file_path.to_string_lossy().into_owned();
    let out = run_hidden(
        ffprobe_path,
        &[
            "-v",
            "error",
            "-show_format",
            "-show_streams",
            "-of",
            "json",
            &path_str,
        ],
    )
    .map_err(|e| format!("Failed to run ffprobe: {e}"))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            "Not a readable media file".to_string()
        } else {
            err
        });
    }

    let stdout = String::from_utf8_lossy(&out.stdout);
    parse_ffprobe_json(&stdout, file_path)
}

pub fn copy_problems(info: &ProbedMedia, ext: &str) -> Vec<String> {
    if ext == "mkv" {
        return Vec::new();
    }
    let mut bad = Vec::new();
    let is_video_ok = |c: &str| -> bool {
        match ext {
            "mp4" => matches!(c, "h264" | "hevc" | "av1" | "vp9" | "mpeg4"),
            "mov" => matches!(c, "h264" | "hevc" | "mpeg4" | "prores" | "mjpeg"),
            "webm" => matches!(c, "vp8" | "vp9" | "av1"),
            _ => false,
        }
    };
    let is_audio_ok = |c: &str| -> bool {
        match ext {
            "mp4" => matches!(c, "aac" | "mp3" | "opus" | "ac3" | "eac3" | "flac" | "alac"),
            "mov" => matches!(c, "aac" | "mp3" | "alac" | "ac3" | "pcm_s16le" | "pcm_s24le"),
            "webm" => matches!(c, "opus" | "vorbis"),
            "mp3" => c == "mp3",
            _ => false,
        }
    };

    for s in &info.streams {
        if s.codec_type == "video" && ext != "mp3" && !is_video_ok(&s.codec_name) {
            bad.push(format!("video codec '{}'", s.codec_name));
        } else if s.codec_type == "audio" && !is_audio_ok(&s.codec_name) {
            bad.push(format!("audio codec '{}'", s.codec_name));
        }
    }

    if ext == "mp3" && !info.streams.iter().any(|s| s.codec_name == "mp3") {
        return vec!["audio is not already MP3".to_string()];
    }
    bad
}

pub fn copy_args(info: &ProbedMedia, ext: &str) -> Vec<String> {
    if ext == "mkv" {
        let mut args: Vec<String> = ["-map", "0", "-map", "-0:d", "-c", "copy"]
            .into_iter()
            .map(str::to_string)
            .collect();
        if info.streams.iter().any(|s| s.codec_name == "mov_text") {
            args.extend(["-c:s".into(), "srt".into()]);
        }
        return args;
    }
    if ext == "mp3" {
        return ["-map", "0:a:0", "-c", "copy"]
            .into_iter()
            .map(str::to_string)
            .collect();
    }
    let mut args: Vec<String> = ["-map", "0:V?", "-map", "0:a?", "-c", "copy"]
        .into_iter()
        .map(str::to_string)
        .collect();
    if ext == "mp4" || ext == "mov" {
        args.extend(["-movflags".into(), "+faststart".into()]);
    }
    args
}

fn pick_encoder<'a>(encoders: &HashSet<String>, names: &[&'a str]) -> &'a str {
    for &n in names {
        if encoders.contains(n) {
            return n;
        }
    }
    names[names.len() - 1]
}

static VERIFIED_HW_ENCODER: std::sync::OnceLock<
    std::sync::Mutex<Option<(String, Option<&'static str>)>>,
> = std::sync::OnceLock::new();

/// Probes `h264_nvenc`, `h264_qsv`, and `h264_amf` once per session using a tiny
/// null-frame encode so `"auto"` mode picks the GPU encoder that actually works
/// on Intel, AMD, or NVIDIA PCs (or falls back straight to CPU `libx264`).
pub fn get_or_probe_working_hw_encoder(ffmpeg_exe: &Path) -> Option<&'static str> {
    let key = ffmpeg_exe.to_string_lossy().into_owned();
    let cache = VERIFIED_HW_ENCODER.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((cached_key, cached_val)) = guard.as_ref() {
            if cached_key == &key {
                return *cached_val;
            }
        }
    }

    let mut found: Option<&'static str> = None;
    for candidate in ["h264_nvenc", "h264_qsv", "h264_amf"] {
        let pix_fmt = if candidate == "h264_qsv" {
            "nv12"
        } else {
            "yuv420p"
        };
        let ok = run_hidden(
            ffmpeg_exe,
            &[
                "-hide_banner",
                "-nostdin",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "nullsrc=s=128x128:d=0.1",
                "-frames:v",
                "1",
                "-c:v",
                candidate,
                "-pix_fmt",
                pix_fmt,
                "-f",
                "null",
                "-",
            ],
        )
        .map(|o| o.status.success())
        .unwrap_or(false);
        if ok {
            found = Some(candidate);
            break;
        }
    }

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((key, found));
    }
    found
}

/// Resolves the preferred H.264 video encoder respecting `hw_accel_mode`
/// (`"auto" | "nvenc" | "qsv" | "amf" | "cpu"`), falling back to CPU when unavailable.
pub fn resolve_h264_encoder(encoders: &HashSet<String>, hw_accel_mode: &str) -> (&'static str, bool) {
    let mode = hw_accel_mode.trim().to_ascii_lowercase();
    if mode == "auto" {
        if let Some(cache) = VERIFIED_HW_ENCODER.get() {
            if let Ok(guard) = cache.lock() {
                if let Some((_k, verified)) = guard.as_ref() {
                    if let Some(enc) = verified {
                        if encoders.contains(*enc) {
                            return (*enc, true);
                        }
                    } else {
                        return (
                            pick_encoder(encoders, &["libx264", "libopenh264", "h264_mf", "mpeg4"]),
                            false,
                        );
                    }
                }
            }
        }
    }
    let candidates: &[(&str, bool)] = match mode.as_str() {
        "nvenc" => &[("h264_nvenc", true)],
        "qsv" => &[("h264_qsv", true)],
        "amf" => &[("h264_amf", true)],
        "cpu" => &[],
        _ => &[("h264_nvenc", true), ("h264_qsv", true), ("h264_amf", true)],
    };
    for &(enc, is_hw) in candidates {
        if encoders.contains(enc) {
            return (enc, is_hw);
        }
    }
    (
        pick_encoder(encoders, &["libx264", "libopenh264", "h264_mf", "mpeg4"]),
        false,
    )
}

/// Returns FFmpeg encoder quality arguments tuned for the selected backend.
pub fn hw_encoder_args(encoder: &str, crf: u32) -> Vec<String> {
    let q = crf.clamp(14, 38).to_string();
    match encoder {
        "h264_nvenc" => vec![
            "-c:v".into(),
            "h264_nvenc".into(),
            "-preset".into(),
            "p4".into(),
            "-rc".into(),
            "vbr".into(),
            "-cq".into(),
            q,
            "-b:v".into(),
            "0".into(),
        ],
        "h264_qsv" => vec![
            "-c:v".into(),
            "h264_qsv".into(),
            "-preset".into(),
            "medium".into(),
            "-global_quality".into(),
            q,
        ],
        "h264_amf" => vec![
            "-c:v".into(),
            "h264_amf".into(),
            "-quality".into(),
            "balanced".into(),
            "-rc".into(),
            "cqp".into(),
            "-qp_i".into(),
            q.clone(),
            "-qp_p".into(),
            q,
        ],
        "libx264" => vec![
            "-c:v".into(),
            "libx264".into(),
            "-preset".into(),
            "veryfast".into(),
            "-crf".into(),
            q,
        ],
        other => vec!["-c:v".into(), other.into()],
    }
}

pub fn codec_args_with_hw(
    ext: &str,
    encoders: &HashSet<String>,
    hw_accel_mode: &str,
) -> Vec<String> {
    if ext == "mp3" {
        let a = pick_encoder(encoders, &["libmp3lame", "mp3_mf"]);
        return vec!["-c:a".into(), a.into(), "-b:a".into(), "192k".into()];
    }
    if ext == "webm" {
        let v = pick_encoder(encoders, &["libvpx-vp9", "libvpx"]);
        let a = pick_encoder(encoders, &["libopus", "libvorbis"]);
        let bv = if v == "libvpx-vp9" { "0" } else { "4M" };
        return vec![
            "-c:v".into(),
            v.into(),
            "-crf".into(),
            "30".into(),
            "-b:v".into(),
            bv.into(),
            "-c:a".into(),
            a.into(),
            "-b:a".into(),
            "128k".into(),
        ];
    }

    let (v, _is_hw) = resolve_h264_encoder(encoders, hw_accel_mode);
    let mut args = hw_encoder_args(v, 18);
    if v == "mpeg4" {
        args.extend(["-q:v".into(), "3".into()]);
    } else if !matches!(v, "h264_nvenc" | "h264_qsv" | "h264_amf" | "libx264") {
        args.extend(["-b:v".into(), "8M".into()]);
    }
    let pix_fmt = if v == "h264_qsv" { "nv12" } else { "yuv420p" };
    args.extend([
        "-pix_fmt".into(),
        pix_fmt.into(),
        "-c:a".into(),
        "aac".into(),
        "-b:a".into(),
        "192k".into(),
    ]);
    if ext == "mp4" || ext == "mov" {
        args.extend(["-movflags".into(), "+faststart".into()]);
    }
    args
}

pub fn codec_args(ext: &str, encoders: &HashSet<String>) -> Vec<String> {
    codec_args_with_hw(ext, encoders, &load_settings().hw_accel_mode)
}

pub fn encode_args_with_hw(
    ext: &str,
    encoders: &HashSet<String>,
    hw_accel_mode: &str,
) -> Vec<String> {
    if ext == "mp3" {
        let mut args = vec!["-map".into(), "0:a:0".into()];
        args.extend(codec_args_with_hw(ext, encoders, hw_accel_mode));
        return args;
    }
    let mut args: Vec<String> = [
        "-map",
        "0:V:0?",
        "-map",
        "0:a?",
        "-vf",
        "scale=trunc(iw/2)*2:trunc(ih/2)*2",
        "-fps_mode",
        "vfr",
    ]
    .into_iter()
    .map(str::to_string)
    .collect();
    args.extend(codec_args_with_hw(ext, encoders, hw_accel_mode));
    args
}

pub fn encode_args(ext: &str, encoders: &HashSet<String>) -> Vec<String> {
    encode_args_with_hw(ext, encoders, &load_settings().hw_accel_mode)
}

pub fn concat_list_text(paths: &[String]) -> String {
    let mut out = String::new();
    for p in paths {
        let escaped = p.replace('\\', "/").replace('\'', "'\\''");
        out.push_str(&format!("file '{escaped}'\n"));
    }
    out
}

pub fn concat_copy_args(ext: &str, has_mov_text_sub: bool) -> Vec<String> {
    if ext == "mkv" {
        let mut args: Vec<String> = ["-map", "0", "-map", "-0:d", "-c", "copy"]
            .into_iter()
            .map(str::to_string)
            .collect();
        if has_mov_text_sub {
            args.extend(["-c:s".into(), "srt".into()]);
        }
        return args;
    }
    let mut args: Vec<String> = ["-map", "0:V?", "-map", "0:a?", "-c", "copy"]
        .into_iter()
        .map(str::to_string)
        .collect();
    if ext == "mp4" || ext == "mov" {
        args.extend(["-movflags".into(), "+faststart".into()]);
    }
    args
}

pub fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = if chunk.len() > 1 { chunk[1] as usize } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as usize } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(n >> 18) & 0x3f] as char);
        out.push(TABLE[(n >> 12) & 0x3f] as char);
        out.push(if chunk.len() > 1 { TABLE[(n >> 6) & 0x3f] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[n & 0x3f] as char } else { '=' });
    }
    out
}

pub fn extract_thumbnail_data_url(
    ffmpeg_exe: &Path,
    media_path: &str,
    timestamp: f64,
) -> Option<String> {
    let t_str = format!("{:.3}", timestamp.max(0.0));
    let res = run_hidden(
        ffmpeg_exe,
        &[
            "-hide_banner",
            "-nostdin",
            "-loglevel",
            "error",
            "-ss",
            &t_str,
            "-i",
            media_path,
            "-frames:v",
            "1",
            "-vf",
            "scale=160:-1",
            "-q:v",
            "6",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "pipe:1",
        ],
    )
    .ok()?;
    if res.status.success() && !res.stdout.is_empty() {
        Some(format!("data:image/jpeg;base64,{}", base64_encode(&res.stdout)))
    } else {
        None
    }
}

/// Extracts a crisp JPEG preview frame as a data URL (clamped 160..=1280px wide)
/// for interactive previews such as Video Utility → Rotate & Crop.
pub fn extract_preview_frame_data_url(
    ffmpeg_exe: &Path,
    media_path: &str,
    timestamp: f64,
    max_width: u32,
) -> Result<String, String> {
    if !timestamp.is_finite() {
        return Err("Invalid preview timestamp.".to_string());
    }
    let path = Path::new(media_path);
    if !path.is_absolute() || !path.is_file() {
        return Err("Video file could not be found.".to_string());
    }
    let safe_w = max_width.clamp(160, 1280);
    let t_str = format!("{:.3}", timestamp.max(0.0));
    let scale_filter = format!("scale='min({safe_w},iw)':-2");
    let res = run_hidden(
        ffmpeg_exe,
        &[
            "-hide_banner",
            "-nostdin",
            "-loglevel",
            "error",
            "-ss",
            &t_str,
            "-i",
            media_path,
            "-frames:v",
            "1",
            "-vf",
            &scale_filter,
            "-q:v",
            "3",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "pipe:1",
        ],
    )
    .map_err(|e| format!("Failed to extract preview frame: {e}"))?;
    if !res.status.success() || res.stdout.is_empty() {
        if timestamp > 0.05 {
            return extract_preview_frame_data_url(ffmpeg_exe, media_path, 0.0, max_width);
        }
        return Err("Could not decode a preview frame from this video.".to_string());
    }
    Ok(format!("data:image/jpeg;base64,{}", base64_encode(&res.stdout)))
}

pub fn resolve_target_folder(first_input_path: &str, output_dir: &str) -> Result<PathBuf, String> {
    let orig_parent = Path::new(first_input_path)
        .parent()
        .unwrap_or_else(|| Path::new("."));
    let target_folder = if output_dir.trim().is_empty() {
        orig_parent.to_path_buf()
    } else {
        PathBuf::from(output_dir)
    };
    fs::create_dir_all(&target_folder)
        .map_err(|e| format!("Cannot access output folder: {e}"))?;
    Ok(target_folder)
}

pub fn validate_windows_stem(stem: &str) -> Result<(), String> {
    if stem.trim().is_empty() {
        return Err("Filename cannot be empty.".into());
    }
    for ch in stem.chars() {
        if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control() {
            return Err(format!("Character '{ch}' is not allowed in Windows filenames."));
        }
    }
    if stem.ends_with(' ') || stem.ends_with('.') {
        return Err("Windows filenames cannot end with a space or period.".into());
    }
    let base = stem.split('.').next().unwrap_or("").to_ascii_uppercase();
    const RESERVED: &[&str] = &[
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
        "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if RESERVED.contains(&base.as_str()) {
        return Err(format!("'{base}' is a reserved Windows device name."));
    }
    Ok(())
}

pub fn unique_path(folder: &Path, stem: &str, ext: &str, taken: &HashSet<String>) -> PathBuf {
    let mut cand = folder.join(format!("{stem}.{ext}"));
    let mut n = 2usize;
    while cand.exists() || taken.contains(&cand.to_string_lossy().to_ascii_lowercase()) {
        cand = folder.join(format!("{stem}_{n}.{ext}"));
        n += 1;
    }
    cand
}

// ---------------------------------------------------------------- HTTPS Download & Extract

pub fn ensure_https_url(raw: &str) -> Result<url::Url, SetupError> {
    let parsed = url::Url::parse(raw).map_err(|_| SetupError::NotHttps(raw.to_string()))?;
    if parsed.scheme() != "https" {
        return Err(SetupError::NotHttps(raw.to_string()));
    }
    Ok(parsed)
}

pub fn parse_sha256_text(text: &str) -> Option<String> {
    let token = text.split_whitespace().next()?.trim();
    if token.len() == 64 && token.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(token.to_ascii_lowercase())
    } else {
        None
    }
}

pub fn sha256_file(path: &Path) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

pub fn verify_zip_sha256_or_delete(zip_path: &Path, expected_hex: &str) -> Result<(), SetupError> {
    let actual = sha256_file(zip_path).map_err(|e| SetupError::Io(e.to_string()))?;
    if !actual.eq_ignore_ascii_case(expected_hex) {
        let _ = fs::remove_file(zip_path);
        return Err(SetupError::ChecksumMismatch {
            expected: expected_hex.to_ascii_lowercase(),
            actual,
        });
    }
    Ok(())
}

pub fn safe_extract_ffmpeg_zip(zip_path: &Path, dest_bin_dir: &Path) -> Result<PathBuf, SetupError> {
    let file = File::open(zip_path).map_err(|e| SetupError::Io(e.to_string()))?;
    let mut archive = ZipArchive::new(file).map_err(|e| SetupError::Io(e.to_string()))?;
    let (ff_name, fp_name) = exe_names();

    let staging_dir = dest_bin_dir
        .parent()
        .unwrap_or(dest_bin_dir)
        .join("bin_staging");
    let _ = fs::remove_dir_all(&staging_dir);
    fs::create_dir_all(&staging_dir).map_err(|e| map_write_err(e, &staging_dir))?;

    let mut found_ffmpeg = false;
    let mut found_ffprobe = false;

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| SetupError::Io(e.to_string()))?;
        let Some(rel_path) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            continue;
        };
        if entry.is_dir() {
            continue;
        }
        let Some(file_name) = rel_path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let target_name = if file_name.eq_ignore_ascii_case(ff_name) {
            found_ffmpeg = true;
            ff_name
        } else if file_name.eq_ignore_ascii_case(fp_name) {
            found_ffprobe = true;
            fp_name
        } else if file_name.eq_ignore_ascii_case("LICENSE")
            || file_name.eq_ignore_ascii_case("README.txt")
        {
            file_name
        } else {
            continue;
        };

        let out_path = staging_dir.join(target_name);
        let mut out_file = File::create(&out_path).map_err(|e| {
            let _ = fs::remove_dir_all(&staging_dir);
            map_write_err(e, &out_path)
        })?;
        if let Err(e) = io::copy(&mut entry, &mut out_file) {
            let _ = fs::remove_dir_all(&staging_dir);
            return Err(map_write_err(e, &out_path));
        }
    }

    if !found_ffmpeg || !found_ffprobe {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(SetupError::ValidationFailed(
            "Archive did not contain both ffmpeg.exe and ffprobe.exe".into(),
        ));
    }

    let _ = fs::remove_dir_all(dest_bin_dir);
    if let Some(parent) = dest_bin_dir.parent() {
        fs::create_dir_all(parent).map_err(|e| map_write_err(e, parent))?;
    }
    fs::rename(&staging_dir, dest_bin_dir).map_err(|e| {
        let _ = fs::remove_dir_all(&staging_dir);
        map_write_err(e, dest_bin_dir)
    })?;

    Ok(dest_bin_dir.join(ff_name))
}

fn map_write_err(err: io::Error, path: &Path) -> SetupError {
    let raw = err.raw_os_error();
    if err.kind() == io::ErrorKind::StorageFull || raw == Some(112) || raw == Some(39) {
        SetupError::DiskFull(format!("Disk full while writing {}", path.display()))
    } else {
        SetupError::Io(err.to_string())
    }
}

pub async fn install_ffmpeg_from_url(
    app: Option<&tauri::AppHandle>,
    zip_url: &str,
    sha256_url: &str,
    dest_root: Option<PathBuf>,
    cancel: Arc<AtomicBool>,
) -> Result<FfmpegInfo, SetupError> {
    let zip_parsed = ensure_https_url(zip_url)?;
    let sha_parsed = ensure_https_url(sha256_url)?;

    let client = reqwest::Client::builder()
        .user_agent("PureCut/0.1")
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.url().scheme() != "https" {
                attempt.error("Refused non-HTTPS redirect")
            } else if attempt.previous().len() > 5 {
                attempt.error("Too many redirects")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|e| SetupError::Network(e.to_string()))?;

    let emit_progress = |phase: &str, downloaded: u64, total: u64, percent: u8| {
        if let Some(handle) = app {
            let _ = handle.emit(
                "ffmpeg-install-progress",
                InstallProgressPayload {
                    phase: phase.to_string(),
                    downloaded_bytes: downloaded,
                    total_bytes: total,
                    percent,
                },
            );
        }
    };

    emit_progress("fetching_checksum", 0, 0, 2);
    let sha_resp = client
        .get(sha_parsed)
        .send()
        .await
        .map_err(|e| SetupError::Network(e.to_string()))?;
    if !sha_resp.status().is_success() {
        return Err(SetupError::Network(format!(
            "SHA-256 request failed with HTTP {}",
            sha_resp.status()
        )));
    }
    let sha_text = sha_resp
        .text()
        .await
        .map_err(|e| SetupError::Network(e.to_string()))?;
    let expected_sha = parse_sha256_text(&sha_text)
        .ok_or_else(|| SetupError::Network("Invalid SHA-256 response from gyan.dev".into()))?;

    if cancel.load(Ordering::Relaxed) {
        return Err(SetupError::Cancelled);
    }

    let root = dest_root
        .or_else(app_data_root)
        .ok_or_else(|| SetupError::Io("LOCALAPPDATA missing".into()))?;
    let tmp_dir = root.join("ffmpeg-tmp");
    fs::create_dir_all(&tmp_dir).map_err(|e| map_write_err(e, &tmp_dir))?;
    let part_path = tmp_dir.join("ffmpeg-release-essentials.zip.part");
    let _ = fs::remove_file(&part_path);

    let resp = client
        .get(zip_parsed)
        .send()
        .await
        .map_err(|e| SetupError::Network(e.to_string()))?;
    if !resp.status().is_success() {
        let _ = fs::remove_dir_all(&tmp_dir);
        return Err(SetupError::Network(format!(
            "Download failed with HTTP {}",
            resp.status()
        )));
    }
    let total_bytes = resp.content_length().unwrap_or(0);
    let mut part_file = File::create(&part_path).map_err(|e| map_write_err(e, &part_path))?;
    let mut downloaded: u64 = 0;
    let mut stream = resp.bytes_stream();

    while let Some(chunk_res) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            drop(part_file);
            let _ = fs::remove_dir_all(&tmp_dir);
            return Err(SetupError::Cancelled);
        }
        let chunk = match chunk_res {
            Ok(c) => c,
            Err(e) => {
                drop(part_file);
                let _ = fs::remove_dir_all(&tmp_dir);
                return Err(SetupError::Network(e.to_string()));
            }
        };
        if let Err(e) = part_file.write_all(&chunk) {
            drop(part_file);
            let _ = fs::remove_dir_all(&tmp_dir);
            return Err(map_write_err(e, &part_path));
        }
        downloaded += chunk.len() as u64;
        let pct = if total_bytes > 0 {
            ((downloaded as f64 / total_bytes as f64) * 80.0).min(80.0) as u8 + 5
        } else {
            40
        };
        emit_progress("downloading", downloaded, total_bytes, pct);
    }
    part_file
        .flush()
        .map_err(|e| map_write_err(e, &part_path))?;
    drop(part_file);

    emit_progress("verifying", downloaded, total_bytes, 88);
    if let Err(e) = verify_zip_sha256_or_delete(&part_path, &expected_sha) {
        let _ = fs::remove_dir_all(&tmp_dir);
        return Err(e);
    }

    emit_progress("extracting", downloaded, total_bytes, 94);
    let bin_dir = root.join("ffmpeg").join("bin");
    let ffmpeg_exe = match safe_extract_ffmpeg_zip(&part_path, &bin_dir) {
        Ok(p) => p,
        Err(e) => {
            let _ = fs::remove_dir_all(&tmp_dir);
            return Err(e);
        }
    };
    let _ = fs::remove_dir_all(&tmp_dir);

    emit_progress("validating", downloaded, total_bytes, 98);
    let info = validate_candidate(&ffmpeg_exe, "Downloaded by PureCut (gyan.dev)")
        .ok_or_else(|| {
            SetupError::ValidationFailed(
                "Extracted ffmpeg.exe or ffprobe.exe failed -version check".into(),
            )
        })?;
    if app.is_some() {
        save_ffmpeg_path(&info.ffmpeg_path, &info.source).map_err(SetupError::Io)?;
    }
    emit_progress("done", downloaded, total_bytes, 100);
    Ok(info)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use zip::write::SimpleFileOptions;

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("vt_test_{label}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn rejects_non_https_urls() {
        assert!(ensure_https_url("http://www.gyan.dev/ffmpeg/builds/a.zip").is_err());
        assert!(ensure_https_url("https://www.gyan.dev/ffmpeg/builds/a.zip").is_ok());
    }

    #[test]
    fn checksum_mismatch_deletes_archive() {
        let dir = temp_dir("sha");
        let file_path = dir.join("test.zip.part");
        fs::write(&file_path, b"corrupted payload").unwrap();
        let res = verify_zip_sha256_or_delete(
            &file_path,
            "0000000000000000000000000000000000000000000000000000000000000000",
        );
        assert!(matches!(res, Err(SetupError::ChecksumMismatch { .. })));
        assert!(!file_path.exists(), "Downloaded file must be deleted on mismatch");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_ffprobe_rejects_candidate() {
        let dir = temp_dir("missing_probe");
        let (ff_name, _) = exe_names();
        let ff_path = dir.join(ff_name);
        fs::write(&ff_path, b"not-a-real-binary").unwrap();
        assert!(validate_candidate(&ff_path, "test").is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn detect_order_puts_saved_first_and_skips_drive_scan() {
        let cands = collect_candidates(
            Some((r"C:\custom\ffmpeg.exe".into(), Some("Saved in Settings".into()))),
            Some(PathBuf::from(r"C:\Users\u\AppData\Local\VideoTool")),
            Some(PathBuf::from(r"C:\App")),
            Some(r"C:\Tools".into()),
            None,
            None,
            None,
        );
        assert_eq!(cands[0].source, "Saved in Settings");
        assert!(cands[1].source.contains("LOCALAPPDATA"));
        assert_eq!(cands[3].source, "Next to app .exe");
        assert_eq!(cands[4].source, "System PATH");
    }

    #[test]
    fn safe_extract_rejects_missing_ffprobe_and_extracts_valid_zip() {
        let dir = temp_dir("extract");
        let zip_path = dir.join("valid.zip");
        let dest_bin = dir.join("out").join("bin");
        let (ff_name, fp_name) = exe_names();

        {
            let f = File::create(&zip_path).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            zw.start_file(format!("ffmpeg-9.1-essentials_build/bin/{ff_name}"), opts)
                .unwrap();
            zw.write_all(b"ffmpeg-bin").unwrap();
            zw.start_file(format!("ffmpeg-9.1-essentials_build/bin/{fp_name}"), opts)
                .unwrap();
            zw.write_all(b"ffprobe-bin").unwrap();
            zw.finish().unwrap();
        }

        let extracted = safe_extract_ffmpeg_zip(&zip_path, &dest_bin).unwrap();
        assert!(extracted.is_file());
        assert!(dest_bin.join(fp_name).is_file());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_ffprobe_json_skips_cover_art_and_flags_webm() {
        let dir = temp_dir("probe_json");
        let file = dir.join("Bangla — পাঠ ১.webm");
        fs::write(&file, b"dummy").unwrap();
        let json = r#"{
            "format": { "start_time": "0.000000" },
            "streams": [
                { "codec_type": "video", "codec_name": "vp9", "width": 1921, "height": 1080, "avg_frame_rate": "30/1" },
                { "codec_type": "audio", "codec_name": "opus", "sample_rate": "48000", "channels": 2 },
                { "codec_type": "video", "codec_name": "mjpeg", "disposition": { "attached_pic": 1 } }
            ]
        }"#;
        let probed = parse_ffprobe_json(json, &file).unwrap();
        assert!(probed.needs_remux);
        assert_eq!(probed.duration, None);
        assert_eq!(probed.streams.len(), 2);
        assert_eq!(probed.streams[0].width, Some(1921));
        assert_eq!(probed.streams[1].sample_rate, Some(48000));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn unique_path_never_overwrites_existing_or_taken() {
        let dir = temp_dir("unique");
        fs::write(dir.join("clip_converted.mkv"), b"1").unwrap();
        let mut taken = HashSet::new();
        taken.insert(
            dir.join("clip_converted_2.mkv")
                .to_string_lossy()
                .to_ascii_lowercase(),
        );
        let out = unique_path(&dir, "clip_converted", "mkv", &taken);
        assert_eq!(
            out.file_name().unwrap().to_string_lossy(),
            "clip_converted_3.mkv"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn windows_stem_validation_blocks_reserved_and_forbidden_chars() {
        assert!(validate_windows_stem("CON").is_err());
        assert!(validate_windows_stem("aux.txt").is_err());
        assert!(validate_windows_stem("bad:name").is_err());
        assert!(validate_windows_stem("trailing ").is_err());
        assert!(validate_windows_stem("Bangla — পাঠ ১'s clip").is_ok());
    }

    #[test]
    fn no_ffmpeg_anywhere_returns_none() {
        let dir = temp_dir("empty_cands");
        let cands = vec![
            CandidateLocation {
                ffmpeg_path: dir.join("missing1").join("ffmpeg.exe"),
                source: "Saved in Settings".into(),
            },
            CandidateLocation {
                ffmpeg_path: dir.join("missing2").join("ffmpeg.exe"),
                source: "System PATH".into(),
            },
        ];
        assert!(detect_ffmpeg_with_candidates(&cands).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn offline_and_cancelled_download_clean_up_and_report_errors() {
        let dir = temp_dir("dl_cases");
        let cancel = Arc::new(AtomicBool::new(false));
        let offline_res = install_ffmpeg_from_url(
            None,
            "https://127.0.0.1:9/ffmpeg.zip",
            "https://127.0.0.1:9/ffmpeg.zip.sha256",
            Some(dir.clone()),
            cancel,
        )
        .await;
        assert!(matches!(offline_res, Err(SetupError::Network(_))));
        assert!(!dir.join("ffmpeg-tmp").exists());

        // Pre-cancelled download must abort cleanly
        let cancel_now = Arc::new(AtomicBool::new(true));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);
        let cancel_res = install_ffmpeg_from_url(
            None,
            &format!("https://{addr}/ffmpeg.zip"),
            &format!("https://{addr}/ffmpeg.zip.sha256"),
            Some(dir.clone()),
            cancel_now,
        )
        .await;
        assert!(matches!(cancel_res, Err(SetupError::Network(_)) | Err(SetupError::Cancelled)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn real_ffmpeg_detection_fallback_and_convert_odd_bangla_and_silent() {
        let Some(detected) = detect_ffmpeg(true) else {
            return;
        };
        let real_ff = PathBuf::from(&detected.ffmpeg_path);
        let dir = temp_dir("real_ff");

        // 1. Saved path valid
        let valid_only = vec![CandidateLocation {
            ffmpeg_path: real_ff.clone(),
            source: "Saved in Settings".into(),
        }];
        let info = detect_ffmpeg_with_candidates(&valid_only).expect("valid saved ffmpeg");
        assert_eq!(info.source, "Saved in Settings");
        assert!(!info.encoders.is_empty());

        // 2. Saved path broken -> falls back to next valid candidate
        let broken_then_valid = vec![
            CandidateLocation {
                ffmpeg_path: dir.join("broken").join("ffmpeg.exe"),
                source: "Saved in Settings".into(),
            },
            CandidateLocation {
                ffmpeg_path: real_ff.clone(),
                source: "System PATH".into(),
            },
        ];
        let fallback = detect_ffmpeg_with_candidates(&broken_then_valid).expect("fallback ffmpeg");
        assert_eq!(fallback.source, "System PATH");

        // 3. Create odd-dimension WebM with spaces, apostrophe, and Bangla characters
        let odd_webm = dir.join("Bangla — পাঠ ১'s clip.webm");
        let gen = run_hidden(
            &real_ff,
            &[
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=321x240:rate=15:duration=1",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1",
                "-c:v",
                "libvpx",
                "-c:a",
                "libvorbis",
                odd_webm.to_str().unwrap(),
            ],
        )
        .unwrap();
        assert!(gen.status.success(), "failed to generate sample webm");

        let fp = PathBuf::from(&info.ffprobe_path);
        let probed_webm = probe_media(&fp, &odd_webm).unwrap();
        assert!(probed_webm.needs_remux);
        assert!(!copy_problems(&probed_webm, "mp4").is_empty());

        // Re-encode odd-dim Bangla WebM -> MP4 (must scale to even 320x240)
        let out_mp4 = dir.join("Bangla — পাঠ ১'s clip_converted.mp4");
        let enc_set: HashSet<String> = info.encoders.iter().cloned().collect();
        let mut args = vec!["-y".to_string(), "-i".to_string(), odd_webm.to_string_lossy().into_owned()];
        args.extend(encode_args_with_hw("mp4", &enc_set, "cpu"));
        args.push(out_mp4.to_string_lossy().into_owned());
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let conv = run_hidden(&real_ff, &arg_refs).unwrap();
        assert!(conv.status.success(), "failed to convert odd-dim bangla webm to mp4");

        let probed_mp4 = probe_media(&fp, &out_mp4).unwrap();
        assert_eq!(probed_mp4.streams[0].width, Some(320));
        assert_eq!(probed_mp4.streams[0].height, Some(240));

        // 4. Silent video check: copy to MKV succeeds, copy to MP3 flagged as no audio
        let silent_mkv = dir.join("silent.mkv");
        let gen_silent = run_hidden(
            &real_ff,
            &[
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=320x240:rate=15:duration=1",
                "-c:v",
                "libx264",
                silent_mkv.to_str().unwrap(),
            ],
        )
        .unwrap();
        assert!(gen_silent.status.success());
        let probed_silent = probe_media(&fp, &silent_mkv).unwrap();
        assert!(!copy_problems(&probed_silent, "mp3").is_empty());
        assert!(copy_problems(&probed_silent, "mkv").is_empty());

        // 5. Preview frame extraction rejects bad inputs and decodes valid JPEG data URL
        assert!(extract_preview_frame_data_url(&real_ff, &silent_mkv.to_string_lossy(), f64::NAN, 960).is_err());
        assert!(extract_preview_frame_data_url(&real_ff, "relative.mkv", 0.0, 960).is_err());
        let data_url = extract_preview_frame_data_url(&real_ff, silent_mkv.to_str().unwrap(), 0.2, 640).unwrap();
        assert!(data_url.starts_with("data:image/jpeg;base64,"));
        assert!(data_url.len() > 200);

        let _ = fs::remove_dir_all(&dir);
    }
}
