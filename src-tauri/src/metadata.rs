use crate::ffmpeg::{
    ensure_https_url, run_hidden, unique_path, verify_zip_sha256_or_delete,
    InstallProgressPayload, SetupError,
};
use crate::settings::{app_data_root, load_settings, save_settings};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::Emitter;
use zip::ZipArchive;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const EXIFTOOL_PINNED_VERSION: &str = "13.68";
pub const EXIFTOOL_MIN_VERSION: (u32, u32) = (13, 68);
// Official route: exiftool.org download links point to the SourceForge
// project. SHA-256 below is from https://exiftool.org/checksums-13.68.txt
// (verified 2026-12-17). The hash gate, not the host, is the trust anchor.
pub const EXIFTOOL_ZIP_URL: &str =
    "https://sourceforge.net/projects/exiftool/files/exiftool-13.68_64.zip/download";
pub const EXIFTOOL_ZIP_SHA256: &str =
    "5a8826d52ecbf52147ad97326b00b35e00168b83fa068931f11be3984295b7bf";
const EXIFTOOL_MAX_ZIP_BYTES: u64 = 64 * 1024 * 1024;
const MAX_BATCH_FILES: usize = 2000;
const MAX_FINDINGS_PER_FILE: usize = 120;

#[derive(Default)]
pub struct MetadataController {
    pub cancel: Mutex<Option<Arc<AtomicBool>>>,
    pub running: AtomicBool,
    pub active_child: Mutex<Option<Child>>,
}

impl MetadataController {
    pub fn new_cancel_flag(&self) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut guard) = self.cancel.lock() {
            if let Some(prev) = guard.take() {
                prev.store(true, Ordering::Relaxed);
            }
            *guard = Some(flag.clone());
        }
        flag
    }
    pub fn request_cancel(&self) {
        if let Ok(guard) = self.cancel.lock() {
            if let Some(flag) = guard.as_ref() {
                flag.store(true, Ordering::Relaxed);
            }
        }
        if let Ok(mut child) = self.active_child.lock() {
            if let Some(c) = child.as_mut() {
                let _ = c.kill();
            }
        }
    }
    pub fn clear_cancel(&self) {
        if let Ok(mut guard) = self.cancel.lock() {
            *guard = None;
        }
    }
    pub fn is_busy(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExifToolInfo {
    pub path: String,
    pub version: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataSetup {
    pub exiftool: Option<ExifToolInfo>,
    pub rejected: Vec<String>,
    pub limited_mode: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataFile {
    pub path: String,
    pub file_name: String,
    pub ext: String,
    pub size_bytes: u64,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataFinding {
    pub key: String,
    #[serde(default)]
    pub group: String,
    pub label: String,
    pub value: String,
    pub sensitive: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataInspect {
    pub path: String,
    pub findings: Vec<MetadataFinding>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataCleanItem {
    pub path: String,
    pub status: String,
    pub output_path: Option<String>,
    pub removed_count: usize,
    pub remaining: Vec<MetadataFinding>,
    pub limit_note: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MetadataProgress {
    done: usize,
    total: usize,
    current: String,
    phase: String,
}

pub fn parse_exiftool_version(text: &str) -> Option<(u32, u32)> {
    let token = text.trim().lines().next()?.trim();
    let mut parts = token.split('.');
    let major: u32 = parts.next()?.parse().ok()?;
    let minor: u32 = parts.next()?.parse().ok()?;
    Some((major, minor))
}

pub fn version_is_safe(v: (u32, u32)) -> bool {
    v >= EXIFTOOL_MIN_VERSION
}

pub fn is_exiftool_exe_name(name: &str) -> bool {
    name.eq_ignore_ascii_case("exiftool.exe")
        || name.eq_ignore_ascii_case("exiftool(-k).exe")
        || name.eq_ignore_ascii_case("exiftool")
}

pub fn kind_from_ext(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" | "png" | "webp" | "heic" | "heif" | "avif" | "tif"
        | "tiff" | "gif" | "bmp" | "dng" | "cr2" | "cr3" | "nef" | "arw"
        | "raf" | "orf" | "rw2" => "image",
        "mp4" | "mkv" | "mov" | "webm" | "avi" | "m4v" | "ts" | "mts"
        | "wmv" | "flv" | "mpg" | "mpeg" | "3gp" => "video",
        "mp3" | "m4a" | "flac" | "wav" | "ogg" | "opus" | "aac" | "wma"
        | "aiff" => "audio",
        "pdf" => "pdf",
        "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp" | "doc" | "xls"
        | "ppt" => "office",
        _ => "other",
    }
}

fn ext_of(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

pub fn limit_note(kind: &str, ext: &str) -> String {
    match (kind, ext) {
        ("pdf", _) => "Deep rebuild removes incremental-save leftovers best-effort; verify sensitive PDFs before sharing.".into(),
        (_, "tif") | (_, "tiff") => "TIFF cleaning can be partial; some IFD tags may remain. Check the after-report.".into(),
        (_, "avif") | (_, "heic") | (_, "heif") => "AVIF/HEIC metadata support is partial; check the after-report.".into(),
        (_, "raf") | (_, "cr2") | (_, "cr3") | (_, "nef") | (_, "arw") | (_, "dng") => "RAW maker notes may be refused or remain; cleaned copy only.".into(),
        ("office", _) => "Deep rebuild strips document properties and tracked-change metadata best-effort; visible content unchanged.".into(),
        ("video", _) => "Deep removes chapters, stream tags, subtitles and attachments by stream copy (no re-encode).".into(),
        _ => "Filename and filesystem timestamps can still identify a file; content itself is never changed.".into(),
    }
}

pub fn managed_exiftool_dir() -> Option<PathBuf> {
    app_data_root().map(|r| {
        r.join("tools")
            .join(format!("exiftool-{EXIFTOOL_PINNED_VERSION}"))
    })
}

fn save_exiftool_path(path: &str, source: &str) -> Result<(), String> {
    let mut s = load_settings();
    s.exiftool_path = Some(path.to_string());
    s.exiftool_source = Some(source.to_string());
    save_settings(&s)
}

/// Candidate (path, source) list. Pure given env roots; WinGet package
/// folders are scanned one level by the caller-side helper below.
pub fn collect_candidates(
    managed: Option<PathBuf>,
    saved: Option<String>,
    path_env: Option<String>,
    local_app_data: Option<PathBuf>,
    user_profile: Option<PathBuf>,
    program_files: Option<PathBuf>,
    program_data: Option<PathBuf>,
) -> Vec<(PathBuf, String)> {
    let mut out: Vec<(PathBuf, String)> = Vec::new();
    let push = |p: PathBuf, src: &str, out: &mut Vec<(PathBuf, String)>| {
        for name in ["exiftool.exe", "exiftool(-k).exe"] {
            out.push((p.join(name), src.to_string()));
        }
    };
    if let Some(m) = managed {
        push(m, "Downloaded by PureCut", &mut out);
    }
    if let Some(saved) = saved {
        if !saved.trim().is_empty() {
            out.push((PathBuf::from(saved), "Chosen manually".into()));
        }
    }
    if let Some(path_env) = path_env {
        for dir in std::env::split_paths(&path_env) {
            push(dir, "System PATH", &mut out);
        }
    }
    if let Some(local) = &local_app_data {
        push(local.join("Programs").join("ExifTool"), "Local Programs", &mut out);
        push(local.join("Programs").join("exiftool"), "Local Programs", &mut out);
        push(
            local.join("Microsoft").join("WinGet").join("Links"),
            "WinGet",
            &mut out,
        );
        // WinGet packages: one level, only folders mentioning exiftool.
        let pkgs = local.join("Microsoft").join("WinGet").join("Packages");
        if let Ok(entries) = fs::read_dir(&pkgs) {
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_ascii_lowercase();
                if name.contains("exiftool") {
                    push(e.path(), "WinGet", &mut out);
                    if let Ok(sub) = fs::read_dir(e.path()) {
                        for s in sub.flatten() {
                            if s.path().is_dir() {
                                push(s.path(), "WinGet", &mut out);
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(profile) = &user_profile {
        push(
            profile.join("scoop").join("apps").join("exiftool").join("current"),
            "Scoop",
            &mut out,
        );
        // Check Downloads & Downloads/exiftool* folders for manual zips extracted there.
        let dl = profile.join("Downloads");
        push(dl.clone(), "Downloads", &mut out);
        if let Ok(entries) = fs::read_dir(&dl) {
            for e in entries.flatten() {
                if e.path().is_dir()
                    && e.file_name()
                        .to_string_lossy()
                        .to_ascii_lowercase()
                        .contains("exiftool")
                {
                    push(e.path(), "Downloads", &mut out);
                }
            }
        }
    }
    if let Some(pd) = &program_data {
        push(
            pd.join("chocolatey").join("lib").join("exiftool").join("tools"),
            "Chocolatey",
            &mut out,
        );
        push(pd.join("chocolatey").join("bin"), "Chocolatey", &mut out);
    }
    if let Some(pf) = &program_files {
        push(pf.join("ExifTool"), "Program Files", &mut out);
        push(pf.join("exiftool"), "Program Files", &mut out);
    }
    push(PathBuf::from(r"C:\exiftool"), r"C:\exiftool", &mut out);
    push(PathBuf::from(r"C:\Tools\ExifTool"), r"C:\Tools\ExifTool", &mut out);
    push(PathBuf::from(r"C:\Windows"), r"C:\Windows", &mut out);

    let mut seen = HashSet::new();
    out.retain(|(p, _)| seen.insert(p.to_string_lossy().to_ascii_lowercase()));
    out
}

pub fn validate_exiftool_candidate(path: &Path, source: &str) -> Result<ExifToolInfo, String> {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    if !is_exiftool_exe_name(&name) {
        return Err(format!("{} is not exiftool.exe", path.display()));
    }
    if !path.is_file() {
        return Err(format!("{} not found", path.display()));
    }
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    if !parent.join("exiftool_files").is_dir() {
        return Err(format!(
            "{} is incomplete: exiftool_files folder missing beside it",
            path.display()
        ));
    }
    let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let out = run_hidden(&canonical, &["-ver"])
        .map_err(|e| format!("Could not run {}: {e}", canonical.display()))?;
    if !out.status.success() {
        return Err(format!("{} failed -ver check", canonical.display()));
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let version = parse_exiftool_version(&text)
        .ok_or_else(|| format!("Could not parse ExifTool version from {text:?}"))?;
    if !version_is_safe(version) {
        return Err(format!(
            "ExifTool {}.{} at {} is older than 13.68 and was rejected for security (CVE-2026-151084)",
            version.0,
            version.1,
            canonical.display()
        ));
    }
    Ok(ExifToolInfo {
        path: canonical.to_string_lossy().into_owned(),
        version: format!("{}.{}", version.0, version.1),
        source: source.to_string(),
    })
}

pub fn detect_exiftool() -> MetadataSetup {
    let settings = load_settings();
    let mut candidates = collect_candidates(
        managed_exiftool_dir(),
        settings.exiftool_path.clone(),
        std::env::var("PATH").ok(),
        std::env::var_os("LOCALAPPDATA").map(PathBuf::from),
        std::env::var_os("USERPROFILE").map(PathBuf::from),
        std::env::var_os("ProgramFiles").map(PathBuf::from),
        std::env::var_os("ProgramData").map(PathBuf::from),
    );
    if let Some(pf86) = std::env::var_os("ProgramFiles(x86)").map(PathBuf::from) {
        for sub in ["ExifTool", "exiftool"] {
            for exe in ["exiftool.exe", "exiftool(-k).exe"] {
                candidates.push((pf86.join(sub).join(exe), "Program Files (x86)".into()));
            }
        }
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(dir) = exe_path.parent() {
            for exe in ["exiftool.exe", "exiftool(-k).exe"] {
                candidates.push((dir.join(exe), "App folder".into()));
            }
        }
    }
    let mut rejected = Vec::new();
    for (path, source) in candidates {
        if !path.is_file() {
            continue;
        }
        match validate_exiftool_candidate(&path, &source) {
            Ok(info) => {
                return MetadataSetup {
                    exiftool: Some(info),
                    rejected,
                    limited_mode: false,
                }
            }
            Err(reason) => rejected.push(reason),
        }
    }
    MetadataSetup {
        exiftool: None,
        rejected,
        limited_mode: true,
    }
}

pub fn locate_exiftool(path: &str) -> Result<MetadataSetup, String> {
    let info = validate_exiftool_candidate(Path::new(path), "Chosen manually")?;
    save_exiftool_path(&info.path, &info.source)?;
    Ok(MetadataSetup {
        exiftool: Some(info),
        rejected: Vec::new(),
        limited_mode: false,
    })
}

// ------------------------------------------------------------------ install

fn emit_install(app: Option<&tauri::AppHandle>, phase: &str, done: u64, total: u64, pct: u8) {
    if let Some(handle) = app {
        let _ = handle.emit(
            "exiftool-install-progress",
            InstallProgressPayload {
                phase: phase.to_string(),
                downloaded_bytes: done,
                total_bytes: total,
                percent: pct,
            },
        );
    }
}

/// Extract only exiftool(-k).exe + exiftool_files/** from the official zip
/// into staging, rename exe to exiftool.exe, validate, then swap into the
/// managed dir keeping the previous install as rollback until success.
pub fn safe_extract_exiftool_zip(zip_path: &Path, staging: &Path) -> Result<PathBuf, SetupError> {
    let file = File::open(zip_path).map_err(|e| SetupError::Io(e.to_string()))?;
    let mut archive = ZipArchive::new(file).map_err(|e| SetupError::Io(e.to_string()))?;
    let _ = fs::remove_dir_all(staging);
    fs::create_dir_all(staging).map_err(|e| SetupError::Io(e.to_string()))?;
    let mut found_exe = false;
    let mut found_files = false;
    let mut total_written: u64 = 0;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| SetupError::Io(e.to_string()))?;
        let Some(rel) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            continue;
        };
        if entry.is_dir() {
            continue;
        }
        // Strip the single top folder (exiftool-13.68_64/) if present.
        let parts: Vec<String> = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect();
        let inner: Vec<String> = if parts.len() > 1
            && parts[0].to_ascii_lowercase().starts_with("exiftool-")
        {
            parts[1..].to_vec()
        } else {
            parts.clone()
        };
        if inner.is_empty() {
            continue;
        }
        let rel_inner = inner.iter().collect::<PathBuf>();
        let first = inner[0].to_ascii_lowercase();
        let target = if inner.len() == 1 && is_exiftool_exe_name(&inner[0]) {
            found_exe = true;
            staging.join("exiftool.exe")
        } else if first == "exiftool_files" {
            found_files = true;
            staging.join(&rel_inner)
        } else {
            continue;
        };
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| SetupError::Io(e.to_string()))?;
        }
        let mut out = File::create(&target).map_err(|e| SetupError::Io(e.to_string()))?;
        let copied = io::copy(&mut entry, &mut out).map_err(|e| SetupError::Io(e.to_string()))?;
        total_written += copied;
        if total_written > 256 * 1024 * 1024 {
            let _ = fs::remove_dir_all(staging);
            return Err(SetupError::ValidationFailed(
                "ExifTool archive expands beyond the size cap".into(),
            ));
        }
    }
    if !found_exe || !found_files {
        let _ = fs::remove_dir_all(staging);
        return Err(SetupError::ValidationFailed(
            "Archive did not contain exiftool.exe and exiftool_files".into(),
        ));
    }
    Ok(staging.join("exiftool.exe"))
}

pub async fn install_exiftool(
    app: Option<&tauri::AppHandle>,
    cancel: Arc<AtomicBool>,
) -> Result<MetadataSetup, String> {
    let url = ensure_https_url(EXIFTOOL_ZIP_URL).map_err(|e| e.to_string())?;
    let root = app_data_root().ok_or_else(|| "LOCALAPPDATA missing".to_string())?;
    let managed = managed_exiftool_dir().ok_or_else(|| "LOCALAPPDATA missing".to_string())?;
    let tmp_dir = root.join("tools").join("exiftool-tmp");
    fs::create_dir_all(&tmp_dir).map_err(|e| e.to_string())?;
    let part_path = tmp_dir.join("exiftool-13.68_64.zip.part");
    let _ = fs::remove_file(&part_path);

    let client = reqwest::Client::builder()
        .user_agent("PureCut/0.1")
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.url().scheme() != "https" {
                attempt.error("Refused non-HTTPS redirect")
            } else if attempt.previous().len() > 8 {
                attempt.error("Too many redirects")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|e| e.to_string())?;

    emit_install(app, "downloading", 0, 0, 2);
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Network error: {e}"))?;
    if !resp.status().is_success() {
        let _ = fs::remove_dir_all(&tmp_dir);
        return Err(format!("Download failed with HTTP {}", resp.status()));
    }
    let total = resp.content_length().unwrap_or(0);
    if total > EXIFTOOL_MAX_ZIP_BYTES {
        let _ = fs::remove_dir_all(&tmp_dir);
        return Err("ExifTool download exceeds the size cap".into());
    }
    let mut part = File::create(&part_path).map_err(|e| e.to_string())?;
    let mut downloaded: u64 = 0;
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            drop(part);
            let _ = fs::remove_dir_all(&tmp_dir);
            return Err("Download cancelled by user".into());
        }
        let chunk = chunk.map_err(|e| format!("Network error: {e}"))?;
        downloaded += chunk.len() as u64;
        if downloaded > EXIFTOOL_MAX_ZIP_BYTES {
            drop(part);
            let _ = fs::remove_dir_all(&tmp_dir);
            return Err("ExifTool download exceeds the size cap".into());
        }
        part.write_all(&chunk).map_err(|e| e.to_string())?;
        let pct = if total > 0 {
            ((downloaded as f64 / total as f64) * 80.0).min(80.0) as u8 + 5
        } else {
            40
        };
        emit_install(app, "downloading", downloaded, total, pct);
    }
    part.flush().map_err(|e| e.to_string())?;
    drop(part);

    emit_install(app, "verifying", downloaded, total, 88);
    verify_zip_sha256_or_delete(&part_path, EXIFTOOL_ZIP_SHA256).map_err(|e| {
        let _ = fs::remove_dir_all(&tmp_dir);
        e.to_string()
    })?;

    emit_install(app, "extracting", downloaded, total, 94);
    let staging = root.join("tools").join("exiftool-staging");
    let staged_exe = safe_extract_exiftool_zip(&part_path, &staging).map_err(|e| {
        let _ = fs::remove_dir_all(&tmp_dir);
        e.to_string()
    })?;
    // Validate before swap; previous managed install stays as rollback.
    let info = validate_exiftool_candidate(&staged_exe, "Downloaded by PureCut").map_err(|e| {
        let _ = fs::remove_dir_all(&staging);
        let _ = fs::remove_dir_all(&tmp_dir);
        e
    })?;
    let backup = root.join("tools").join("exiftool-backup");
    let _ = fs::remove_dir_all(&backup);
    if managed.exists() {
        fs::rename(&managed, &backup).map_err(|e| e.to_string())?;
    }
    if let Some(parent) = managed.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if let Err(e) = fs::rename(&staging, &managed) {
        // Roll back.
        if backup.exists() && !managed.exists() {
            let _ = fs::rename(&backup, &managed);
        }
        let _ = fs::remove_dir_all(&tmp_dir);
        return Err(format!("Could not install ExifTool: {e}"));
    }
    let _ = fs::remove_dir_all(&backup);
    let _ = fs::remove_dir_all(&tmp_dir);
    let final_path = managed.join("exiftool.exe");
    save_exiftool_path(
        &final_path.to_string_lossy(),
        "Downloaded by PureCut",
    )?;
    emit_install(app, "done", downloaded, total, 100);
    Ok(MetadataSetup {
        exiftool: Some(ExifToolInfo {
            path: final_path.to_string_lossy().into_owned(),
            version: info.version,
            source: "Downloaded by PureCut".into(),
        }),
        rejected: Vec::new(),
        limited_mode: false,
    })
}

// ------------------------------------------------------------------ expand

pub fn expand_paths(paths: &[String]) -> Vec<MetadataFile> {
    let mut out: Vec<MetadataFile> = Vec::new();
    let mut seen = HashSet::new();
    let mut stack: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
    while let Some(p) = stack.pop() {
        if out.len() >= MAX_BATCH_FILES {
            break;
        }
        if p.is_dir() {
            if let Ok(entries) = fs::read_dir(&p) {
                let mut dirs = Vec::new();
                for e in entries.flatten() {
                    let path = e.path();
                    if path.is_dir() {
                        dirs.push(path);
                    } else if path.is_file() {
                        stack.push(path);
                    }
                }
                stack.extend(dirs);
            }
        } else if p.is_file() {
            let key = p.to_string_lossy().to_ascii_lowercase();
            if !seen.insert(key) {
                continue;
            }
            let ext = ext_of(&p);
            out.push(MetadataFile {
                file_name: p
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                size_bytes: fs::metadata(&p).map(|m| m.len()).unwrap_or(0),
                kind: kind_from_ext(&ext).to_string(),
                path: p.to_string_lossy().into_owned(),
                ext,
            });
        }
    }
    out.sort_by(|a, b| a.path.to_ascii_lowercase().cmp(&b.path.to_ascii_lowercase()));
    out
}

// ----------------------------------------------------------------- inspect

const SKIP_KEYS: &[&str] = &[
    "SourceFile", "ExifToolVersion", "FileName", "Directory", "FileSize",
    "FileModifyDate", "FileAccessDate", "FileCreateDate", "FilePermissions",
    "FileType", "FileTypeExtension", "MIMEType", "ImageWidth", "ImageHeight",
    "ImageSize", "Megapixels", "EncodingProcess", "BitsPerSample",
    "ColorComponents", "YCbCrSubSampling", "Duration", "TrackDuration",
    "MediaDuration", "VideoFrameRate", "AudioSampleRate", "AudioChannels",
    "PageCount", "PDFVersion", "Linearized", "Encrypted",
];

pub fn is_sensitive_key(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    [
        "gps", "latitude", "longitude", "location", "serial", "author",
        "creator", "artist", "owner", "byline", "camera", "make", "model",
        "lens", "software", "history", "documentid", "instanceid",
        "comment", "description", "caption", "title", "subject", "keywords",
        "date", "time", "email", "phone", "address", "company", "manager",
        "thumbnail", "chapter", "attachment",
    ]
    .iter()
    .any(|p| k.contains(p))
}

fn value_to_string_limit(v: &serde_json::Value, max_chars: usize) -> String {
    match v {
        serde_json::Value::String(s) => s.chars().take(max_chars).collect(),
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::Bool(b) => b.to_string(),
        serde_json::Value::Array(a) => {
            if max_chars > 300 && a.len() <= 20 {
                let joined = a
                    .iter()
                    .filter_map(|x| match x {
                        serde_json::Value::String(s) => Some(s.clone()),
                        serde_json::Value::Number(n) => Some(n.to_string()),
                        serde_json::Value::Bool(b) => Some(b.to_string()),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .join(", ");
                if !joined.is_empty() {
                    return joined.chars().take(max_chars).collect();
                }
            }
            format!("[{} values]", a.len())
        }
        serde_json::Value::Object(_) => "[structured]".into(),
        serde_json::Value::Null => String::new(),
    }
}

pub fn findings_from_exiftool_map(
    obj: &serde_json::Map<String, serde_json::Value>,
    raw: bool,
) -> Vec<MetadataFinding> {
    let mut out = Vec::new();
    let mut seen_tags = HashSet::new();
    let max_chars = if raw { 2000 } else { 300 };

    for (raw_key, value) in obj {
        let (group, tag) = match raw_key.rsplit_once(':') {
            Some((g, t)) => (g.to_string(), t.to_string()),
            None => (String::new(), raw_key.clone()),
        };
        if !raw {
            if SKIP_KEYS.contains(&tag.as_str()) {
                continue;
            }
            if !seen_tags.insert(tag.clone()) {
                continue;
            }
        }
        let text = value_to_string_limit(value, max_chars);
        if text.is_empty() {
            continue;
        }
        out.push(MetadataFinding {
            sensitive: is_sensitive_key(&tag),
            key: if raw { raw_key.clone() } else { tag.clone() },
            group,
            label: tag,
            value: text,
        });
        if !raw && out.len() >= MAX_FINDINGS_PER_FILE {
            break;
        }
    }
    out.sort_by(|a, b| {
        b.sensitive
            .cmp(&a.sensitive)
            .then(a.label.cmp(&b.label))
            .then(a.group.cmp(&b.group))
    });
    out
}

pub fn findings_from_json(obj: &serde_json::Map<String, serde_json::Value>) -> Vec<MetadataFinding> {
    findings_from_exiftool_map(obj, false)
}

/// One ExifTool process in -stay_open mode for the whole batch.
/// Protocol: args each on a line, then -execute; output ends with {ready}.
struct StayOpen {
    child: Child,
    stdin: std::process::ChildStdin,
    stdout: BufReader<std::process::ChildStdout>,
}

impl StayOpen {
    fn spawn(exe: &Path) -> Result<Self, String> {
        let mut cmd = Command::new(exe);
        cmd.args(["-charset", "filename=utf8", "-stay_open", "True", "-@", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Could not start ExifTool: {e}"))?;
        let stdin = child.stdin.take().ok_or("ExifTool stdin unavailable")?;
        let stdout = child.stdout.take().ok_or("ExifTool stdout unavailable")?;
        Ok(Self {
            child,
            stdin,
            stdout: BufReader::new(stdout),
        })
    }
    fn execute(&mut self, args: &[String]) -> Result<String, String> {
        for a in args {
            // Newlines in a path would break the argfile protocol; reject.
            if a.contains('\n') || a.contains('\r') {
                return Err("Filename contains a newline and cannot be processed".into());
            }
            writeln!(self.stdin, "{a}").map_err(|e| e.to_string())?;
        }
        writeln!(self.stdin, "-execute").map_err(|e| e.to_string())?;
        self.stdin.flush().map_err(|e| e.to_string())?;
        let mut out = String::new();
        let mut line = String::new();
        loop {
            line.clear();
            let n = self
                .stdout
                .read_line(&mut line)
                .map_err(|e| e.to_string())?;
            if n == 0 {
                return Err("ExifTool exited unexpectedly".into());
            }
            if line.trim() == "{ready}" {
                break;
            }
            out.push_str(&line);
            if out.len() > 16 * 1024 * 1024 {
                return Err("ExifTool output too large".into());
            }
        }
        Ok(out)
    }
}

impl Drop for StayOpen {
    fn drop(&mut self) {
        let _ = writeln!(self.stdin, "-stay_open");
        let _ = writeln!(self.stdin, "False");
        let _ = self.stdin.flush();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn inspect_one(session: &mut StayOpen, path: &str, raw: bool) -> Result<Vec<MetadataFinding>, String> {
    let out = session.execute(&[
        "-json".into(),
        "-G1".into(),
        "-a".into(),
        path.to_string(),
    ])?;
    let parsed: serde_json::Value =
        serde_json::from_str(out.trim()).map_err(|e| format!("ExifTool read failed: {e}"))?;
    let obj = parsed
        .as_array()
        .and_then(|a| a.first())
        .and_then(|v| v.as_object())
        .ok_or_else(|| "ExifTool returned no metadata".to_string())?;
    Ok(findings_from_exiftool_map(obj, raw))
}

fn resolve_ffprobe_from_ffmpeg(ffmpeg_path: &str) -> Option<PathBuf> {
    let p = Path::new(ffmpeg_path);
    if ffmpeg_path.trim().is_empty() {
        return None;
    }
    let dir = p.parent()?;
    for name in ["ffprobe.exe", "ffprobe"] {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub fn ffprobe_findings_from_json(parsed: &serde_json::Value, raw: bool) -> Vec<MetadataFinding> {
    let mut out = Vec::new();
    let max_chars = if raw { 2000 } else { 300 };

    if let Some(fmt) = parsed.get("format").and_then(|v| v.as_object()) {
        if let Some(tags) = fmt.get("tags").and_then(|v| v.as_object()) {
            for (k, v) in tags {
                let text = value_to_string_limit(v, max_chars);
                if !text.is_empty() {
                    out.push(MetadataFinding {
                        key: format!("Format:{k}"),
                        group: "Format".into(),
                        label: k.clone(),
                        value: text,
                        sensitive: is_sensitive_key(k),
                    });
                }
            }
        }
        if raw {
            for field in ["format_name", "format_long_name", "duration", "size", "bit_rate", "nb_streams"] {
                if let Some(v) = fmt.get(field) {
                    let text = value_to_string_limit(v, max_chars);
                    if !text.is_empty() {
                        out.push(MetadataFinding {
                            key: format!("Format:{field}"),
                            group: "Format".into(),
                            label: field.to_string(),
                            value: text,
                            sensitive: false,
                        });
                    }
                }
            }
        }
    }

    if let Some(streams) = parsed.get("streams").and_then(|v| v.as_array()) {
        for (idx, stream) in streams.iter().enumerate() {
            let Some(obj) = stream.as_object() else { continue };
            let grp = format!("Stream {idx}");
            if let Some(tags) = obj.get("tags").and_then(|v| v.as_object()) {
                for (k, v) in tags {
                    let text = value_to_string_limit(v, max_chars);
                    if !text.is_empty() {
                        out.push(MetadataFinding {
                            key: format!("{grp}:{k}"),
                            group: grp.clone(),
                            label: k.clone(),
                            value: text,
                            sensitive: is_sensitive_key(k),
                        });
                    }
                }
            }
            if raw {
                for field in ["codec_type", "codec_name", "profile", "width", "height", "pix_fmt", "r_frame_rate", "sample_rate", "channels", "bit_rate"] {
                    if let Some(v) = obj.get(field) {
                        let text = value_to_string_limit(v, max_chars);
                        if !text.is_empty() {
                            out.push(MetadataFinding {
                                key: format!("{grp}:{field}"),
                                group: grp.clone(),
                                label: field.to_string(),
                                value: text,
                                sensitive: false,
                            });
                        }
                    }
                }
            }
        }
    }

    out.sort_by(|a, b| {
        b.sensitive
            .cmp(&a.sensitive)
            .then(a.label.cmp(&b.label))
            .then(a.group.cmp(&b.group))
    });
    if !raw && out.len() > MAX_FINDINGS_PER_FILE {
        out.truncate(MAX_FINDINGS_PER_FILE);
    }
    out
}

fn inspect_via_ffprobe(ffprobe: &Path, path: &str, raw: bool) -> Result<Vec<MetadataFinding>, String> {
    let out = run_hidden(
        ffprobe,
        &[
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            path,
        ],
    )
    .map_err(|e| format!("FFprobe failed: {e}"))?;
    if !out.status.success() {
        return Err("FFprobe could not read this file".into());
    }
    let parsed: serde_json::Value =
        serde_json::from_slice(&out.stdout).map_err(|e| format!("FFprobe JSON failed: {e}"))?;
    Ok(ffprobe_findings_from_json(&parsed, raw))
}

pub fn inspect_files(paths: &[String], raw: bool, ffmpeg_path: &str) -> Vec<MetadataInspect> {
    let setup = detect_exiftool();
    let Some(info) = setup.exiftool else {
        let ffprobe = resolve_ffprobe_from_ffmpeg(ffmpeg_path);
        return paths
            .iter()
            .map(|p| {
                let kind = kind_from_ext(&ext_of(Path::new(p)));
                if (kind == "video" || kind == "audio") && ffprobe.is_some() {
                    match inspect_via_ffprobe(ffprobe.as_ref().unwrap(), p, raw) {
                        Ok(findings) => MetadataInspect {
                            path: p.clone(),
                            findings,
                            error: None,
                        },
                        Err(e) => MetadataInspect {
                            path: p.clone(),
                            findings: Vec::new(),
                            error: Some(e),
                        },
                    }
                } else {
                    MetadataInspect {
                        path: p.clone(),
                        findings: Vec::new(),
                        error: Some(
                            "ExifTool 13.68+ not available; limited mode cannot inspect this file".into(),
                        ),
                    }
                }
            })
            .collect();
    };
    let mut session = match StayOpen::spawn(Path::new(&info.path)) {
        Ok(s) => s,
        Err(e) => {
            return paths
                .iter()
                .map(|p| MetadataInspect {
                    path: p.clone(),
                    findings: Vec::new(),
                    error: Some(e.clone()),
                })
                .collect()
        }
    };
    paths
        .iter()
        .map(|p| match inspect_one(&mut session, p, raw) {
            Ok(findings) => MetadataInspect {
                path: p.clone(),
                findings,
                error: None,
            },
            Err(e) => MetadataInspect {
                path: p.clone(),
                findings: Vec::new(),
                error: Some(e),
            },
        })
        .collect()
}

// ------------------------------------------------------------------- clean

pub fn exiftool_clean_args(
    kind: &str,
    ext: &str,
    deep: bool,
    preserve_orientation: bool,
    preserve_icc: bool,
    target: &str,
) -> Vec<String> {
    let mut args: Vec<String> = vec!["-overwrite_original".into()];
    if deep {
        args.push("-all=".into());
        args.push("-ThumbnailImage=".into());
        args.push("-PreviewImage=".into());
    } else if kind == "pdf" {
        for tag in [
            "-Author=", "-Creator=", "-Producer=", "-Title=", "-Subject=",
            "-Keywords=", "-CreateDate=", "-ModifyDate=", "-XMP:all=",
        ] {
            args.push(tag.into());
        }
    } else {
        for tag in [
            "-EXIF:all=", "-GPS:all=", "-IPTC:all=", "-XMP:all=",
            "-MakerNotes:all=", "-Photoshop:all=", "-Comment=",
        ] {
            args.push(tag.into());
        }
        if ext == "png" {
            args.push("-PNG:all=".into());
        }
        if kind == "audio" {
            args.push("-ID3:all=".into());
        }
    }
    if preserve_orientation || preserve_icc {
        args.push("-tagsFromFile".into());
        args.push("@".into());
        if preserve_orientation {
            args.push("-Orientation".into());
        }
        if preserve_icc {
            args.push("-ICC_Profile".into());
        }
    }
    args.push(target.to_string());
    args
}

pub fn ffmpeg_clean_args(deep: bool, kind: &str, input: &str) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-nostdin".into(),
        "-n".into(),
        "-loglevel".into(),
        "error".into(),
        "-i".into(),
        input.to_string(),
    ];
    if deep {
        if kind == "audio" {
            args.extend(["-map".into(), "0:a?".into()]);
        } else {
            args.extend(["-map".into(), "0:v?".into(), "-map".into(), "0:a?".into()]);
        }
        args.extend(["-map_chapters".into(), "-1".into()]);
    } else {
        args.extend(["-map".into(), "0".into()]);
    }
    args.extend([
        "-map_metadata".into(),
        "-1".into(),
        "-map_metadata:s".into(),
        "-1".into(),
        "-metadata".into(),
        "creation_time=".into(),
        "-c".into(),
        "copy".into(),
    ]);
    args
}

fn output_path_for(input: &Path, output_dir: &str, taken: &Mutex<HashSet<String>>) -> Result<PathBuf, String> {
    let folder = if output_dir.trim().is_empty() {
        input.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| PathBuf::from("."))
    } else {
        PathBuf::from(output_dir)
    };
    fs::create_dir_all(&folder).map_err(|e| format!("Cannot access output folder: {e}"))?;
    let stem = input
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    let ext = ext_of(input);
    let mut guard = taken.lock().map_err(|e| e.to_string())?;
    let out = if ext.is_empty() {
        let mut cand = folder.join(format!("{stem}_clean"));
        let mut n = 2usize;
        while cand.exists() || guard.contains(&cand.to_string_lossy().to_ascii_lowercase()) {
            cand = folder.join(format!("{stem}_clean_{n}"));
            n += 1;
        }
        cand
    } else {
        unique_path(&folder, &format!("{stem}_clean"), &ext, &guard)
    };
    guard.insert(out.to_string_lossy().to_ascii_lowercase());
    Ok(out)
}

/// Office (OOXML/ODF) rebuild: copy zip entries except document-property
/// parts; deep also drops custom XML and package thumbnail. Content-type
/// and relationship references to dropped parts are removed.
pub fn rebuild_office(input: &Path, output: &Path, deep: bool) -> Result<(), String> {
    let file = File::open(input).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Not a valid Office file: {e}"))?;
    let out_file = File::create(output).map_err(|e| e.to_string())?;
    let mut writer = zip::ZipWriter::new(out_file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    let dropped = |name: &str| -> bool {
        let n = name.replace('\\', "/").to_ascii_lowercase();
        n.starts_with("docprops/")
            || (deep && (n.starts_with("customxml/") || n == "docprops/thumbnail.jpeg"))
    };
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let Some(rel) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            continue;
        };
        let name = rel.to_string_lossy().replace('\\', "/");
        if dropped(&name) {
            continue;
        }
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        if name.eq_ignore_ascii_case("[Content_Types].xml")
            || name.eq_ignore_ascii_case("_rels/.rels")
        {
            let text = String::from_utf8_lossy(&bytes).into_owned();
            bytes = strip_xml_elements_mentioning(&text, "docProps").into_bytes();
            if deep {
                let text = String::from_utf8_lossy(&bytes).into_owned();
                bytes = strip_xml_elements_mentioning(&text, "customXml").into_bytes();
            }
        }
        writer
            .start_file(&name, options)
            .map_err(|e| e.to_string())?;
        writer.write_all(&bytes).map_err(|e| e.to_string())?;
    }
    writer.finish().map_err(|e| e.to_string())?;
    Ok(())
}

/// Remove self-closing or paired XML elements whose tag text mentions
/// `needle` (used for Override/Relationship entries). Conservative:
/// only drops elements that are a single tag (self-closing style).
pub fn strip_xml_elements_mentioning(xml: &str, needle: &str) -> String {
    let mut out = String::with_capacity(xml.len());
    let mut rest = xml;
    while let Some(start) = rest.find('<') {
        out.push_str(&rest[..start]);
        let Some(end) = rest[start..].find('>') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let tag = &rest[start..start + end + 1];
        if tag.contains(needle) && (tag.ends_with("/>") || tag.starts_with("</")) {
            // drop
        } else {
            out.push_str(tag);
        }
        rest = &rest[start + end + 1..];
    }
    out.push_str(rest);
    out
}

/// PDF deep extra: drop any junk appended after the final %%EOF marker.
pub fn trim_pdf_trailing_junk(path: &Path) -> Result<(), String> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    let marker = b"%%EOF";
    let mut last: Option<usize> = None;
    if bytes.len() >= marker.len() {
        for i in 0..=bytes.len() - marker.len() {
            if &bytes[i..i + marker.len()] == marker {
                last = Some(i);
            }
        }
    }
    if let Some(pos) = last {
        let end = pos + marker.len();
        let tail = &bytes[end..];
        if tail.iter().any(|b| !b.is_ascii_whitespace()) {
            let mut f = fs::OpenOptions::new()
                .write(true)
                .open(path)
                .map_err(|e| e.to_string())?;
            f.set_len(end as u64).map_err(|e| e.to_string())?;
            f.write_all(b"\n").map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn run_ffmpeg_clean(
    ffmpeg: &Path,
    args: &[String],
    output: &Path,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let name = ffmpeg
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if name != "ffmpeg.exe" && name != "ffmpeg" {
        return Err("FFmpeg path is not valid; set it up in Settings first".into());
    }
    if !ffmpeg.is_file() {
        return Err("FFmpeg not found; set it up in Settings first".into());
    }
    let mut cmd = Command::new(ffmpeg);
    cmd.args(args)
        .arg(output)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = fs::remove_file(output);
            return Err("Cancelled".into());
        }
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => {
                if status.success() && output.is_file() {
                    return Ok(());
                }
                let mut err_text = String::new();
                if let Some(mut stderr) = child.stderr.take() {
                    let _ = stderr.read_to_string(&mut err_text);
                }
                let _ = fs::remove_file(output);
                let first = err_text.lines().next().unwrap_or("FFmpeg failed");
                return Err(format!("FFmpeg clean failed: {first}"));
            }
            None => std::thread::sleep(std::time::Duration::from_millis(80)),
        }
    }
}

#[derive(Clone)]
pub struct CleanOptions {
    pub deep: bool,
    pub output_dir: String,
    pub preserve_orientation: bool,
    pub preserve_icc: bool,
    pub ffmpeg_path: String,
    pub raw: bool,
}

fn clean_one(
    input_str: &str,
    opts: &CleanOptions,
    exiftool: Option<&ExifToolInfo>,
    session: &mut Option<StayOpen>,
    taken: &Mutex<HashSet<String>>,
    cancel: &AtomicBool,
) -> MetadataCleanItem {
    let input = Path::new(input_str);
    let ext = ext_of(input);
    let kind = kind_from_ext(&ext).to_string();
    let note = limit_note(&kind, &ext);
    let fail = |error: String| MetadataCleanItem {
        path: input_str.to_string(),
        status: if error == "Cancelled" { "skipped".into() } else { "failed".into() },
        output_path: None,
        removed_count: 0,
        remaining: Vec::new(),
        limit_note: note.clone(),
        error: Some(error),
    };
    if cancel.load(Ordering::Relaxed) {
        return fail("Cancelled".into());
    }
    if !input.is_file() {
        return fail("File no longer exists".into());
    }
    let output = match output_path_for(input, &opts.output_dir, taken) {
        Ok(p) => p,
        Err(e) => return fail(e),
    };
    let ffprobe = resolve_ffprobe_from_ffmpeg(&opts.ffmpeg_path);
    let inspect_path = |session: &mut Option<StayOpen>, target: &str| -> Vec<MetadataFinding> {
        if let Some(s) = session.as_mut() {
            if let Ok(found) = inspect_one(s, target, opts.raw) {
                return found;
            }
        }
        if (kind == "video" || kind == "audio") && ffprobe.is_some() {
            if let Ok(found) = inspect_via_ffprobe(ffprobe.as_ref().unwrap(), target, opts.raw) {
                return found;
            }
        }
        Vec::new()
    };
    let before_count = inspect_path(session, input_str).len();

    let result: Result<(), String> = (|| {
        if kind == "video" || kind == "audio" {
            let args = ffmpeg_clean_args(opts.deep, &kind, input_str);
            run_ffmpeg_clean(Path::new(&opts.ffmpeg_path), &args, &output, cancel)?;
            // Also strip container tags ExifTool can reach, when available.
            if let Some(s) = session.as_mut() {
                let _ = s.execute(&exiftool_clean_args(
                    &kind,
                    &ext,
                    opts.deep,
                    opts.preserve_orientation,
                    opts.preserve_icc,
                    &output.to_string_lossy(),
                ));
            }
            return Ok(());
        }
        if kind == "office" {
            return rebuild_office(input, &output, opts.deep);
        }
        let Some(_info) = exiftool else {
            return Err(
                "ExifTool 13.68+ is required for this file type. Download or locate it above, or clean video/audio in limited mode."
                    .into(),
            );
        };
        fs::copy(input, &output).map_err(|e| format!("Could not copy file: {e}"))?;
        let Some(s) = session.as_mut() else {
            return Err("ExifTool session unavailable".into());
        };
        let out_text = s.execute(&exiftool_clean_args(
            &kind,
            &ext,
            opts.deep,
            opts.preserve_orientation,
            opts.preserve_icc,
            &output.to_string_lossy(),
        ))?;
        if out_text.contains("Error:") {
            return Err(format!(
                "ExifTool could not clean this file: {}",
                out_text.lines().next().unwrap_or("unknown error")
            ));
        }
        if kind == "pdf" && opts.deep {
            trim_pdf_trailing_junk(&output)?;
        }
        Ok(())
    })();

    if let Err(e) = result {
        if output.exists() {
            let _ = fs::remove_file(&output);
        }
        return fail(e);
    }
    let after = inspect_path(session, &output.to_string_lossy());
    let after_count = after.len();
    let remaining: Vec<MetadataFinding> = if opts.raw {
        after
    } else {
        after.into_iter().filter(|x| x.sensitive).collect()
    };
    MetadataCleanItem {
        path: input_str.to_string(),
        status: "done".into(),
        output_path: Some(output.to_string_lossy().into_owned()),
        removed_count: before_count.saturating_sub(after_count),
        remaining,
        limit_note: note,
        error: None,
    }
}

pub fn clean_batch(
    app: Option<&tauri::AppHandle>,
    paths: &[String],
    opts: CleanOptions,
    cancel: Arc<AtomicBool>,
) -> Vec<MetadataCleanItem> {
    let setup = detect_exiftool();
    let exiftool = setup.exiftool;
    let taken = Arc::new(Mutex::new(HashSet::new()));
    let done = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let total = paths.len();
    let workers = total.clamp(1, 4);
    let chunks: Vec<Vec<String>> = (0..workers)
        .map(|w| {
            paths
                .iter()
                .enumerate()
                .filter(|(i, _)| i % workers == w)
                .map(|(_, p)| p.clone())
                .collect()
        })
        .collect();
    let mut results: Vec<MetadataCleanItem> = Vec::new();
    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for chunk in chunks {
            let opts = opts.clone();
            let exiftool = exiftool.clone();
            let taken = taken.clone();
            let done = done.clone();
            let cancel = cancel.clone();
            handles.push(scope.spawn(move || {
                let mut session = exiftool
                    .as_ref()
                    .and_then(|info| StayOpen::spawn(Path::new(&info.path)).ok());
                let mut local = Vec::new();
                for path in &chunk {
                    let item = clean_one(
                        path,
                        &opts,
                        exiftool.as_ref(),
                        &mut session,
                        &taken,
                        &cancel,
                    );
                    let n = done.fetch_add(1, Ordering::Relaxed) + 1;
                    if let Some(handle) = app {
                        let _ = handle.emit(
                            "metadata-progress",
                            MetadataProgress {
                                done: n,
                                total,
                                current: Path::new(path)
                                    .file_name()
                                    .map(|s| s.to_string_lossy().into_owned())
                                    .unwrap_or_default(),
                                phase: "cleaning".into(),
                            },
                        );
                    }
                    local.push(item);
                }
                local
            }));
        }
        for h in handles {
            if let Ok(mut local) = h.join() {
                results.append(&mut local);
            }
        }
    });
    // Restore input order.
    let order: std::collections::HashMap<&str, usize> =
        paths.iter().enumerate().map(|(i, p)| (p.as_str(), i)).collect();
    results.sort_by_key(|r| order.get(r.path.as_str()).copied().unwrap_or(usize::MAX));
    results
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("vt_meta_{label}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn version_parse_and_floor() {
        assert_eq!(parse_exiftool_version("13.68\n"), Some((13, 68)));
        assert_eq!(parse_exiftool_version("13.69"), Some((13, 69)));
        assert_eq!(parse_exiftool_version("nope"), None);
        assert!(version_is_safe((13, 68)));
        assert!(version_is_safe((14, 0)));
        assert!(!version_is_safe((13, 67)));
        assert!(!version_is_safe((12, 99)));
    }

    #[test]
    fn exe_names_and_kinds() {
        assert!(is_exiftool_exe_name("exiftool.exe"));
        assert!(is_exiftool_exe_name("exiftool(-k).exe"));
        assert!(!is_exiftool_exe_name("ffmpeg.exe"));
        assert_eq!(kind_from_ext("JPG"), "image");
        assert_eq!(kind_from_ext("mkv"), "video");
        assert_eq!(kind_from_ext("pdf"), "pdf");
        assert_eq!(kind_from_ext("docx"), "office");
        assert_eq!(kind_from_ext("zip"), "other");
    }

    #[test]
    fn candidate_order_managed_saved_path() {
        let cands = collect_candidates(
            Some(PathBuf::from(r"C:\managed")),
            Some(r"D:\tools\exiftool.exe".into()),
            Some(r"E:\bin".into()),
            None,
            None,
            None,
            None,
        );
        assert!(cands[0].0.to_string_lossy().contains("managed"));
        assert!(cands.iter().any(|(p, s)| s == "Chosen manually" && p.to_string_lossy().contains("D:")));
        assert!(cands.iter().any(|(_, s)| s == "System PATH"));
        assert!(cands.iter().any(|(p, _)| p.to_string_lossy().contains("exiftool(-k).exe")));
    }

    #[test]
    fn incomplete_candidate_rejected() {
        let dir = temp_dir("incomplete");
        let exe = dir.join("exiftool.exe");
        fs::write(&exe, b"fake").unwrap();
        let err = validate_exiftool_candidate(&exe, "test").unwrap_err();
        assert!(err.contains("exiftool_files"), "{err}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn clean_args_preserve_orientation_icc() {
        let args = exiftool_clean_args("image", "jpg", false, true, true, "x.jpg");
        assert!(args.iter().any(|a| a == "-GPS:all="));
        assert!(args.iter().any(|a| a == "-Orientation"));
        assert!(args.iter().any(|a| a == "-ICC_Profile"));
        let deep = exiftool_clean_args("image", "jpg", true, false, false, "x.jpg");
        assert!(deep.iter().any(|a| a == "-all="));
        assert!(!deep.iter().any(|a| a == "-Orientation"));
    }

    #[test]
    fn ffmpeg_args_deep_drops_subtitles_chapters() {
        let deep = ffmpeg_clean_args(true, "video", "in.mkv");
        assert!(deep.windows(2).any(|w| w == ["-map", "0:v?"]));
        assert!(deep.windows(2).any(|w| w == ["-map_chapters", "-1"]));
        assert!(deep.windows(2).any(|w| w == ["-map_metadata", "-1"]));
        let light = ffmpeg_clean_args(false, "video", "in.mkv");
        assert!(light.windows(2).any(|w| w == ["-map", "0"]));
    }

    #[test]
    fn findings_flag_sensitive_and_skip_technical() {
        let mut obj = serde_json::Map::new();
        obj.insert("GPSLatitude".into(), serde_json::json!("23.81"));
        obj.insert("Author".into(), serde_json::json!("Someone"));
        obj.insert("ImageWidth".into(), serde_json::json!(4000));
        obj.insert("Orientation".into(), serde_json::json!("Rotate 90 CW"));
        let findings = findings_from_json(&obj);
        assert_eq!(findings.len(), 3);
        assert!(findings.iter().find(|f| f.key == "GPSLatitude").unwrap().sensitive);
        assert!(!findings.iter().find(|f| f.key == "Orientation").unwrap().sensitive);

        let mut grouped = serde_json::Map::new();
        grouped.insert("EXIF:GPSLatitude".into(), serde_json::json!("23.81"));
        grouped.insert("File:ImageWidth".into(), serde_json::json!(4000));
        for i in 0..140 {
            grouped.insert(format!("XMP:Tag{i:03}"), serde_json::json!("val"));
        }
        let raw = findings_from_exiftool_map(&grouped, true);
        assert_eq!(raw.len(), 142);
        let gps = raw.iter().find(|f| f.label == "GPSLatitude").unwrap();
        assert_eq!(gps.group, "EXIF");
        assert!(raw.iter().any(|f| f.label == "ImageWidth" && f.group == "File"));
    }

    #[test]
    fn office_rebuild_drops_docprops() {
        let dir = temp_dir("office");
        let input = dir.join("ঢাকা.docx");
        let output = dir.join("ঢাকা_clean.docx");
        {
            let f = File::create(&input).unwrap();
            let mut w = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            w.start_file("[Content_Types].xml", opts).unwrap();
            w.write_all(br#"<?xml version="1.0"?><Types><Override PartName="/word/document.xml" ContentType="x"/><Override PartName="/docProps/core.xml" ContentType="y"/></Types>"#).unwrap();
            w.start_file("docProps/core.xml", opts).unwrap();
            w.write_all(b"<cp:coreProperties><dc:creator>Secret</dc:creator></cp:coreProperties>").unwrap();
            w.start_file("word/document.xml", opts).unwrap();
            w.write_all(b"<w:document/>").unwrap();
            w.finish().unwrap();
        }
        rebuild_office(&input, &output, true).unwrap();
        let f = File::open(&output).unwrap();
        let mut archive = ZipArchive::new(f).unwrap();
        let names: Vec<String> = (0..archive.len())
            .map(|i| archive.by_index(i).unwrap().name().to_string())
            .collect();
        assert!(names.iter().any(|n| n == "word/document.xml"));
        assert!(!names.iter().any(|n| n.starts_with("docProps/")));
        let mut ct = String::new();
        archive
            .by_name("[Content_Types].xml")
            .unwrap()
            .read_to_string(&mut ct)
            .unwrap();
        assert!(!ct.contains("docProps"), "{ct}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn expand_recurses_and_dedupes_unicode() {
        let dir = temp_dir("expand");
        let sub = dir.join("সাব");
        fs::create_dir_all(&sub).unwrap();
        fs::write(dir.join("a.jpg"), b"x").unwrap();
        fs::write(sub.join("ঢাকা.pdf"), b"x").unwrap();
        let files = expand_paths(&[
            dir.to_string_lossy().into_owned(),
            dir.join("a.jpg").to_string_lossy().into_owned(),
        ]);
        assert_eq!(files.len(), 2);
        assert!(files.iter().any(|f| f.kind == "pdf"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pdf_trailing_junk_trimmed() {
        let dir = temp_dir("pdf");
        let p = dir.join("a.pdf");
        fs::write(&p, b"%PDF-1.7\nbody\n%%EOF\nSECRET-JUNK").unwrap();
        trim_pdf_trailing_junk(&p).unwrap();
        let bytes = fs::read(&p).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("SECRET"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn output_path_never_overwrites() {
        let dir = temp_dir("unique");
        let input = dir.join("photo.jpg");
        fs::write(&input, b"x").unwrap();
        fs::write(dir.join("photo_clean.jpg"), b"existing").unwrap();
        let taken = Mutex::new(HashSet::new());
        let out = output_path_for(&input, "", &taken).unwrap();
        assert!(out.to_string_lossy().contains("photo_clean_2.jpg"));
        let _ = fs::remove_dir_all(&dir);
    }
}
