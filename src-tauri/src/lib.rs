pub mod ffmpeg;
pub mod images;
pub mod join;
pub mod metadata;
pub mod persistence;
pub mod queue;
pub mod runner;
pub mod settings;
pub mod store_license;
pub mod tools;
pub mod trim;

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::window::{Effect, EffectsBuilder};
use tauri::{Emitter, Manager, RunEvent, State, Theme};

use ffmpeg::{
    detect_ffmpeg, detect_losslesscut, extract_preview_frame_data_url, install_ffmpeg_from_url,
    probe_media, save_ffmpeg_path, unique_path, validate_candidate, validate_windows_stem,
    FfmpegInfo, ProbedMedia, GYAN_ESSENTIALS_SHA256_URL, GYAN_ESSENTIALS_ZIP_URL,
};
use join::{extract_join_thumbnails, run_join_export, JoinThumbRequest};
use images::{run_image_convert_batch, write_image_bytes_to_dir};
use metadata::{
    clean_batch, detect_exiftool, expand_paths, inspect_files, install_exiftool,
    locate_exiftool, CleanOptions, MetadataCleanItem, MetadataController, MetadataFile,
    MetadataInspect, MetadataSetup,
};
use persistence::SessionSnapshot;
use queue::{LoadSessionAndQueueResult, NewQueueJobInput, QueueController, QueueStatePayload};
use runner::{run_convert_batch, ConvertJobInput, JobRunnerState};
use settings::{load_settings, save_settings, PersistedAppSettings};
use tools::{
    run_audio_tool_export, run_compress_export, run_cover_tool_export, run_gif_export,
    save_frame_image, CoverInput,
};
use trim::{
    build_lowres_proxy, run_trim_export, run_trim_segments_export, start_prepare_trim,
    TempWorkspace, TrimPrepState, TrimSegmentInput,
};

struct InstallController {
    cancel_flag: Mutex<Option<Arc<AtomicBool>>>,
}

#[derive(Default)]
struct WindowBoundsTracker {
    width: Mutex<Option<u32>>,
    height: Mutex<Option<u32>>,
    maximized: AtomicBool,
}

impl WindowBoundsTracker {
    fn init_from(&self, s: &PersistedAppSettings) {
        if let Ok(mut w) = self.width.lock() {
            *w = s.window_width;
        }
        if let Ok(mut h) = self.height.lock() {
            *h = s.window_height;
        }
        self.maximized.store(s.window_maximized, Ordering::Relaxed);
    }

    fn apply_to(&self, s: &mut PersistedAppSettings) {
        if let Ok(w) = self.width.lock() {
            if w.is_some() {
                s.window_width = *w;
            }
        }
        if let Ok(h) = self.height.lock() {
            if h.is_some() {
                s.window_height = *h;
            }
        }
        s.window_maximized = self.maximized.load(Ordering::Relaxed);
    }

    fn flush_to_disk(&self) {
        let mut s = load_settings();
        self.apply_to(&mut s);
        let _ = save_settings(&s);
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct StartupPayload {
    settings: PersistedAppSettings,
    ffmpeg: Option<FfmpegInfo>,
    lossless_cut_path: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ProbeBatchResult {
    probed: Vec<ProbedMedia>,
    skipped: Vec<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ResolvedPathResult {
    full_path: String,
    final_stem: String,
    collision_adjusted: bool,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResolvePathRequest {
    folder: String,
    stem: String,
    ext: String,
}

#[tauri::command]
fn startup_init_cmd(queue_ctrl: State<'_, Arc<QueueController>>) -> StartupPayload {
    let ffmpeg = detect_ffmpeg(false);
    queue_ctrl.set_tool_paths(ffmpeg.as_ref());
    let settings = load_settings();
    let lossless_cut_path =
        detect_losslesscut(ffmpeg.as_ref().map(|f| f.ffmpeg_path.as_str()));
    StartupPayload {
        settings,
        ffmpeg,
        lossless_cut_path,
    }
}

#[tauri::command]
fn save_settings_cmd(
    mut settings: PersistedAppSettings,
    bounds: State<'_, Arc<WindowBoundsTracker>>,
) -> Result<(), String> {
    bounds.apply_to(&mut settings);
    if settings.exiftool_path.is_none() {
        let existing = load_settings();
        settings.exiftool_path = existing.exiftool_path;
        settings.exiftool_source = existing.exiftool_source;
    }
    save_settings(&settings)
}

#[tauri::command]
fn detect_ffmpeg_cmd(
    ignore_saved: Option<bool>,
    queue_ctrl: State<'_, Arc<QueueController>>,
) -> StartupPayload {
    let ffmpeg = detect_ffmpeg(ignore_saved.unwrap_or(false));
    queue_ctrl.set_tool_paths(ffmpeg.as_ref());
    let settings = load_settings();
    let lossless_cut_path =
        detect_losslesscut(ffmpeg.as_ref().map(|f| f.ffmpeg_path.as_str()));
    StartupPayload {
        settings,
        ffmpeg,
        lossless_cut_path,
    }
}

#[tauri::command]
fn select_manual_ffmpeg_cmd(
    path: String,
    queue_ctrl: State<'_, Arc<QueueController>>,
) -> Result<StartupPayload, String> {
    let info = validate_candidate(&PathBuf::from(&path), "Chosen manually").ok_or_else(|| {
        "Selected file is not a valid ffmpeg.exe with a working ffprobe.exe in the same folder."
            .to_string()
    })?;
    save_ffmpeg_path(&info.ffmpeg_path, &info.source)?;
    queue_ctrl.set_tool_paths(Some(&info));
    let settings = load_settings();
    let lossless_cut_path = detect_losslesscut(Some(&info.ffmpeg_path));
    Ok(StartupPayload {
        settings,
        ffmpeg: Some(info),
        lossless_cut_path,
    })
}

#[tauri::command]
async fn install_ffmpeg_cmd(
    app: tauri::AppHandle,
    ctrl: State<'_, InstallController>,
    queue_ctrl: State<'_, Arc<QueueController>>,
) -> Result<StartupPayload, String> {
    let flag = Arc::new(AtomicBool::new(false));
    {
        let mut guard = ctrl.cancel_flag.lock().map_err(|e| e.to_string())?;
        if let Some(prev) = guard.take() {
            prev.store(true, Ordering::Relaxed);
        }
        *guard = Some(flag.clone());
    }

    let res = install_ffmpeg_from_url(
        Some(&app),
        GYAN_ESSENTIALS_ZIP_URL,
        GYAN_ESSENTIALS_SHA256_URL,
        None,
        flag,
    )
    .await
    .map_err(|e| e.to_string());

    if let Ok(mut guard) = ctrl.cancel_flag.lock() {
        *guard = None;
    }

    let info = res?;
    queue_ctrl.set_tool_paths(Some(&info));
    let settings = load_settings();
    let lossless_cut_path = detect_losslesscut(Some(&info.ffmpeg_path));
    Ok(StartupPayload {
        settings,
        ffmpeg: Some(info),
        lossless_cut_path,
    })
}

#[tauri::command]
fn cancel_ffmpeg_install_cmd(ctrl: State<'_, InstallController>) -> Result<(), String> {
    let guard = ctrl.cancel_flag.lock().map_err(|e| e.to_string())?;
    if let Some(flag) = guard.as_ref() {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
fn probe_files_cmd(ffprobe_path: String, paths: Vec<String>) -> ProbeBatchResult {
    let fp = PathBuf::from(&ffprobe_path);
    let mut probed = Vec::new();
    let mut skipped = Vec::new();
    for p in paths {
        let path_obj = Path::new(&p);
        if !path_obj.is_file() {
            continue;
        }
        match probe_media(&fp, path_obj) {
            Ok(info) => probed.push(info),
            Err(err) => {
                let name = path_obj
                    .file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or(p);
                skipped.push(format!("Skipped {name}: {err}"));
            }
        }
    }
    ProbeBatchResult { probed, skipped }
}

#[tauri::command]
fn resolve_output_paths_cmd(requests: Vec<ResolvePathRequest>) -> Vec<ResolvedPathResult> {
    let mut taken = HashSet::new();
    let mut results = Vec::with_capacity(requests.len());
    for req in requests {
        let folder = Path::new(&req.folder);
        let stem = if req.stem.trim().is_empty() {
            "output"
        } else {
            req.stem.trim()
        };
        let resolved = unique_path(folder, stem, &req.ext, &taken);
        taken.insert(resolved.to_string_lossy().to_ascii_lowercase());
        let final_stem = resolved
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| stem.to_string());
        results.push(ResolvedPathResult {
            full_path: resolved.to_string_lossy().into_owned(),
            collision_adjusted: final_stem != stem,
            final_stem,
        });
    }
    results
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn start_convert_cmd(
    app: tauri::AppHandle,
    runner: State<'_, Arc<JobRunnerState>>,
    ffmpeg_path: String,
    ffprobe_path: String,
    encoders: Vec<String>,
    items: Vec<ConvertJobInput>,
    ext: String,
    reencode: bool,
    cover: Option<CoverInput>,
) -> Result<(), String> {
    run_convert_batch(
        app,
        runner.inner().clone(),
        ffmpeg_path,
        ffprobe_path,
        encoders,
        items,
        ext,
        reencode,
        cover,
    )
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn start_image_convert_cmd(
    app: tauri::AppHandle,
    runner: State<'_, Arc<JobRunnerState>>,
    ffmpeg_path: String,
    ffprobe_path: String,
    encoders: Vec<String>,
    items: Vec<ConvertJobInput>,
    ext: String,
    quality: String,
    keep_metadata: bool,
) -> Result<(), String> {
    run_image_convert_batch(
        app,
        runner.inner().clone(),
        ffmpeg_path,
        ffprobe_path,
        encoders,
        items,
        ext,
        quality,
        keep_metadata,
    )
}

#[tauri::command]
fn cancel_jobs_cmd(runner: State<'_, Arc<JobRunnerState>>) {
    runner.cancel_and_cleanup();
}

#[tauri::command]
fn rename_output_cmd(old_path: String, new_stem: String) -> Result<String, String> {
    validate_windows_stem(&new_stem)?;
    let old = Path::new(&old_path);
    if !old.is_file() {
        return Err("Output file no longer exists on disk.".into());
    }
    if let Some(current_stem) = old.file_stem().and_then(|s| s.to_str()) {
        if current_stem.eq_ignore_ascii_case(&new_stem) {
            return Ok(old_path);
        }
    }
    let folder = old.parent().ok_or_else(|| "Invalid output folder".to_string())?;
    let ext = old
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("mkv");
    let target = unique_path(folder, &new_stem, ext, &HashSet::new());
    fs::rename(old, &target).map_err(|e| format!("Could not rename file: {e}"))?;
    Ok(target.to_string_lossy().into_owned())
}

#[tauri::command]
fn show_in_folder_cmd(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("No file or folder path provided.".into());
    }
    let target = Path::new(trimmed);
    if target.is_file() {
        // Native Shell API (SHOpenFolderAndSelectItems) — avoids explorer.exe
        // quoting bugs with spaces/commas that fall back to the default folder.
        tauri_plugin_opener::reveal_item_in_dir(target).map_err(|e| e.to_string())
    } else if target.is_dir() {
        tauri_plugin_opener::open_path(target, None::<&str>).map_err(|e| e.to_string())
    } else if let Some(parent) = target.parent().filter(|p| p.is_dir()) {
        tauri_plugin_opener::open_path(parent, None::<&str>).map_err(|e| e.to_string())
    } else {
        Err(format!("Folder not found: {trimmed}"))
    }
}

#[tauri::command]
fn prepare_trim_cmd(
    app: tauri::AppHandle,
    prep: State<'_, Arc<TrimPrepState>>,
    temp_ws: State<'_, Arc<TempWorkspace>>,
    ffmpeg_path: String,
    ffprobe_path: String,
    encoders: Vec<String>,
    file_path: String,
) -> u64 {
    start_prepare_trim(
        app,
        prep.inner().clone(),
        temp_ws.inner().clone(),
        ffmpeg_path,
        ffprobe_path,
        encoders,
        file_path,
    )
}

#[tauri::command]
fn build_trim_proxy_cmd(
    temp_ws: State<'_, Arc<TempWorkspace>>,
    ffmpeg_path: String,
    encoders: Vec<String>,
    working: ProbedMedia,
) -> Result<String, String> {
    let proxy_out = temp_ws.next_path("trim_proxy_fallback_", "mp4");
    let enc_set: HashSet<String> = encoders.into_iter().collect();
    build_lowres_proxy(&PathBuf::from(ffmpeg_path), &working, &proxy_out, &enc_set)?;
    Ok(proxy_out.to_string_lossy().into_owned())
}

#[tauri::command]
fn clear_trim_prep_cmd(prep: State<'_, Arc<TrimPrepState>>) {
    prep.cancel_all();
}

#[tauri::command]
fn start_trim_cmd(
    app: tauri::AppHandle,
    runner: State<'_, Arc<JobRunnerState>>,
    ffmpeg_path: String,
    encoders: Vec<String>,
    original_path: String,
    working: ProbedMedia,
    start: f64,
    end: f64,
    ext: String,
    exact: bool,
    output_stem: String,
    output_dir: String,
) -> Result<(), String> {
    run_trim_export(
        app,
        runner.inner().clone(),
        ffmpeg_path,
        encoders,
        original_path,
        working,
        start,
        end,
        ext,
        exact,
        output_stem,
        output_dir,
    )
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn start_trim_segments_cmd(
    app: tauri::AppHandle,
    runner: State<'_, Arc<JobRunnerState>>,
    temp_ws: State<'_, Arc<TempWorkspace>>,
    ffmpeg_path: String,
    encoders: Vec<String>,
    original_path: String,
    working: ProbedMedia,
    segments: Vec<TrimSegmentInput>,
    merge: bool,
    ext: String,
    exact: bool,
    output_stem: String,
    output_dir: String,
    cover: Option<CoverInput>,
) -> Result<(), String> {
    run_trim_segments_export(
        app,
        runner.inner().clone(),
        temp_ws.inner().clone(),
        ffmpeg_path,
        encoders,
        original_path,
        working,
        segments,
        merge,
        ext,
        exact,
        output_stem,
        output_dir,
        cover,
    )
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn save_frame_cmd(
    app: tauri::AppHandle,
    ffmpeg_path: String,
    input_path: String,
    timestamp: f64,
    output_stem: String,
    output_dir: String,
    format: Option<String>,
    quality: Option<String>,
) -> Result<String, String> {
    let fmt = format.unwrap_or_else(|| "png".to_string());
    let q = quality.unwrap_or_else(|| "high".to_string());
    tauri::async_runtime::spawn_blocking(move || {
        save_frame_image(
            &app,
            &ffmpeg_path,
            &input_path,
            timestamp,
            &fmt,
            &q,
            &output_stem,
            &output_dir,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn save_image_bytes_cmd(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => raw.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("Expected raw binary image payload.".to_string());
        }
    };
    let read_header = |name: &str| -> Result<String, String> {
        let raw = request
            .headers()
            .get(name)
            .ok_or_else(|| format!("Missing required header: {name}"))?
            .to_str()
            .map_err(|_| format!("Invalid header encoding: {name}"))?;
        percent_decode_header(raw)
    };
    let output_dir = read_header("x-purecut-output-dir")?;
    let output_stem = read_header("x-purecut-output-stem")?;
    let ext = read_header("x-purecut-ext")?;
    tauri::async_runtime::spawn_blocking(move || {
        write_image_bytes_to_dir(&output_dir, &output_stem, &ext, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn percent_decode_header(input: &str) -> Result<String, String> {
    let src = input.as_bytes();
    let mut out = Vec::with_capacity(src.len());
    let mut i = 0;
    while i < src.len() {
        if src[i] == b'%' {
            if i + 2 >= src.len() {
                return Err("Invalid percent-encoding in header.".to_string());
            }
            let hi = (src[i + 1] as char)
                .to_digit(16)
                .ok_or_else(|| "Invalid percent-encoding hex digit.".to_string())?;
            let lo = (src[i + 2] as char)
                .to_digit(16)
                .ok_or_else(|| "Invalid percent-encoding hex digit.".to_string())?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(src[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "Header is not valid UTF-8.".to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn start_compress_cmd(
    app: tauri::AppHandle,
    runner: State<'_, Arc<JobRunnerState>>,
    ffmpeg_path: String,
    ffprobe_path: String,
    encoders: Vec<String>,
    input_path: String,
    preset: String,
    target_size_mb: f64,
    max_height: u32,
    allow_upscale: Option<bool>,
    ext: String,
    output_stem: String,
    output_dir: String,
) -> Result<(), String> {
    run_compress_export(
        app,
        runner.inner().clone(),
        ffmpeg_path,
        ffprobe_path,
        encoders,
        input_path,
        preset,
        target_size_mb,
        max_height,
        allow_upscale.unwrap_or(false),
        ext,
        output_stem,
        output_dir,
    )
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn start_gif_cmd(
    app: tauri::AppHandle,
    runner: State<'_, Arc<JobRunnerState>>,
    ffmpeg_path: String,
    ffprobe_path: String,
    input_path: String,
    start: f64,
    end: f64,
    fps: u32,
    width: u32,
    output_stem: String,
    output_dir: String,
) -> Result<(), String> {
    run_gif_export(
        app,
        runner.inner().clone(),
        ffmpeg_path,
        ffprobe_path,
        input_path,
        start,
        end,
        fps,
        width,
        output_stem,
        output_dir,
    )
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn start_cover_tool_cmd(
    app: tauri::AppHandle,
    runner: State<'_, Arc<JobRunnerState>>,
    ffmpeg_path: String,
    ffprobe_path: String,
    encoders: Vec<String>,
    input_path: String,
    cover: CoverInput,
    output_stem: String,
    output_dir: String,
) -> Result<(), String> {
    run_cover_tool_export(
        app,
        runner.inner().clone(),
        ffmpeg_path,
        ffprobe_path,
        encoders,
        input_path,
        cover,
        output_stem,
        output_dir,
    )
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn start_audio_tool_cmd(
    app: tauri::AppHandle,
    runner: State<'_, Arc<JobRunnerState>>,
    ffmpeg_path: String,
    ffprobe_path: String,
    encoders: Vec<String>,
    input_path: String,
    action: String,
    extract_format: String,
    output_stem: String,
    output_dir: String,
) -> Result<(), String> {
    run_audio_tool_export(
        app,
        runner.inner().clone(),
        ffmpeg_path,
        ffprobe_path,
        encoders,
        input_path,
        action,
        extract_format,
        output_stem,
        output_dir,
    )
}

#[tauri::command]
fn open_losslesscut_cmd(losslesscut_path: String, file_path: Option<String>) -> Result<(), String> {
    let exe = Path::new(&losslesscut_path);
    if !exe.is_file() {
        return Err("LosslessCut.exe not found.".into());
    }
    let mut cmd = Command::new(exe);
    if let Some(f) = file_path {
        if !f.trim().is_empty() {
            cmd.arg(f);
        }
    }
    cmd.spawn().map_err(|e| format!("Failed to launch LosslessCut: {e}"))?;
    Ok(())
}

#[tauri::command]
async fn extract_join_thumbnails_cmd(
    ffmpeg_path: String,
    items: Vec<JoinThumbRequest>,
) -> HashMap<String, String> {
    tauri::async_runtime::spawn_blocking(move || extract_join_thumbnails(&ffmpeg_path, items))
        .await
        .unwrap_or_default()
}

fn verify_preview_ffmpeg_exe(ffmpeg_path: &str) -> Result<PathBuf, String> {
    let exe = Path::new(ffmpeg_path);
    if !exe.is_absolute() || !exe.is_file() {
        return Err("FFmpeg executable not found.".to_string());
    }
    let expected = if cfg!(target_os = "windows") {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    let matches_name = exe
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.eq_ignore_ascii_case(expected))
        .unwrap_or(false);
    if !matches_name {
        return Err("Invalid FFmpeg executable path.".to_string());
    }

    let canon = std::fs::canonicalize(exe).map_err(|_| "FFmpeg executable not found.".to_string())?;

    // Fast path: matches saved configured FFmpeg path (zero subprocess overhead)
    if let Some(saved) = load_settings().ffmpeg_path {
        if let Ok(saved_canon) = std::fs::canonicalize(saved) {
            if saved_canon == canon {
                return Ok(canon);
            }
        }
    }

    // Fast path: matches previously validated preview FFmpeg path
    static VERIFIED_FFMPEG: std::sync::OnceLock<std::sync::Mutex<Option<PathBuf>>> =
        std::sync::OnceLock::new();
    let cache = VERIFIED_FFMPEG.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if guard.as_ref() == Some(&canon) {
            return Ok(canon);
        }
    }

    // One-time full validation (ensures ffprobe sibling + valid ffmpeg binary)
    let info = validate_candidate(&canon, "preview")
        .ok_or_else(|| "Selected FFmpeg binary failed validation.".to_string())?;
    let verified = std::fs::canonicalize(&info.ffmpeg_path).unwrap_or(canon);
    if let Ok(mut guard) = cache.lock() {
        *guard = Some(verified.clone());
    }
    Ok(verified)
}

#[tauri::command]
async fn extract_preview_frame_cmd(
    ffmpeg_path: String,
    media_path: String,
    timestamp: f64,
    max_width: Option<u32>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let exe = verify_preview_ffmpeg_exe(&ffmpeg_path)?;
        extract_preview_frame_data_url(&exe, &media_path, timestamp, max_width.unwrap_or(960))
    })
    .await
    .map_err(|e| format!("Preview task failed: {e}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn start_join_cmd(
    app: tauri::AppHandle,
    runner: State<'_, Arc<JobRunnerState>>,
    temp_ws: State<'_, Arc<TempWorkspace>>,
    ffmpeg_path: String,
    ffprobe_path: String,
    encoders: Vec<String>,
    input_paths: Vec<String>,
    ext: String,
    allow_reencode: bool,
    output_stem: String,
    output_dir: String,
) -> Result<(), String> {
    run_join_export(
        app,
        runner.inner().clone(),
        temp_ws.inner().clone(),
        ffmpeg_path,
        ffprobe_path,
        encoders,
        input_paths,
        ext,
        allow_reencode,
        output_stem,
        output_dir,
    )
}


#[tauri::command]
fn metadata_setup_cmd() -> MetadataSetup {
    detect_exiftool()
}

#[tauri::command]
fn metadata_locate_cmd(path: String) -> Result<MetadataSetup, String> {
    locate_exiftool(&path)
}

#[tauri::command]
async fn metadata_install_cmd(
    app: tauri::AppHandle,
    ctrl: State<'_, Arc<MetadataController>>,
) -> Result<MetadataSetup, String> {
    let flag = ctrl.new_cancel_flag();
    let res = install_exiftool(Some(&app), flag).await;
    ctrl.clear_cancel();
    res
}

#[tauri::command]
fn metadata_cancel_cmd(ctrl: State<'_, Arc<MetadataController>>) {
    ctrl.request_cancel();
}

#[tauri::command]
async fn metadata_expand_cmd(paths: Vec<String>) -> Vec<MetadataFile> {
    tauri::async_runtime::spawn_blocking(move || expand_paths(&paths))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn metadata_inspect_cmd(
    paths: Vec<String>,
    raw: Option<bool>,
    ffmpeg_path: Option<String>,
) -> Vec<MetadataInspect> {
    let use_raw = raw.unwrap_or(false);
    let ff = ffmpeg_path.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || inspect_files(&paths, use_raw, &ff))
        .await
        .unwrap_or_default()
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn metadata_clean_cmd(
    app: tauri::AppHandle,
    ctrl: State<'_, Arc<MetadataController>>,
    queue_ctrl: State<'_, Arc<QueueController>>,
    runner: State<'_, Arc<JobRunnerState>>,
    paths: Vec<String>,
    mode: String,
    output_dir: String,
    preserve_orientation: bool,
    preserve_icc: bool,
    ffmpeg_path: String,
    raw: Option<bool>,
) -> Result<Vec<MetadataCleanItem>, String> {
    if queue_ctrl.is_running() || runner.running.load(Ordering::SeqCst) {
        return Err("Cannot clean metadata while an export job is running.".into());
    }
    if ctrl.running.swap(true, Ordering::SeqCst) {
        return Err("Metadata cleaning is already running.".into());
    }
    let flag = ctrl.new_cancel_flag();
    let opts = CleanOptions {
        deep: mode == "deep",
        output_dir,
        preserve_orientation,
        preserve_icc,
        ffmpeg_path,
        raw: raw.unwrap_or(false),
    };
    let ctrl_clone = ctrl.inner().clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        clean_batch(Some(&app), &paths, opts, flag)
    })
    .await
    .map_err(|e| e.to_string());
    ctrl_clone.running.store(false, Ordering::SeqCst);
    ctrl_clone.clear_cancel();
    result
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdaterBuildStatus {
    updater_enabled: bool,
    pubkey_configured: bool,
    install_kind: String,
}

fn detect_install_kind_for(exe_path: &Path) -> &'static str {
    let name_lower = exe_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if name_lower.contains("portable") {
        return "portable";
    }
    if let Some(dir) = exe_path.parent() {
        if dir.join("uninstall.exe").is_file() {
            return "installed";
        }
        let dir_lower = dir.to_string_lossy().to_ascii_lowercase();
        if dir_lower.contains("\\program files")
            || dir_lower.contains("\\windowsapps\\")
            || dir_lower.contains("\\appdata\\local\\purecut")
            || dir_lower.contains("\\appdata\\local\\programs\\purecut")
        {
            return "installed";
        }
    }
    "portable"
}

#[tauri::command]
fn get_updater_status_cmd(app: tauri::AppHandle) -> UpdaterBuildStatus {
    let install_kind = std::env::current_exe()
        .map(|p| detect_install_kind_for(&p).to_string())
        .unwrap_or_else(|_| "portable".to_string());

    let env_pubkey = option_env!("TAURI_SIGNING_PUBLIC_KEY")
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let conf_pubkey = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);

    UpdaterBuildStatus {
        updater_enabled: cfg!(all(feature = "updater", not(feature = "msstore"))),
        pubkey_configured: env_pubkey || conf_pubkey,
        install_kind,
    }
}

#[tauri::command]
async fn get_store_license_status_cmd(
    window: tauri::WebviewWindow,
) -> store_license::StoreLicenseStatus {
    store_license::query_store_license(window).await
}

#[tauri::command]
async fn purchase_msstore_license_cmd(window: tauri::WebviewWindow) -> Result<String, String> {
    store_license::purchase_store_license(window).await
}

#[tauri::command]
fn set_window_theme_cmd(window: tauri::WebviewWindow, theme: String) -> Result<(), String> {
    let (target, mica) = match theme.as_str() {
        "light" => (Some(Theme::Light), Effect::MicaLight),
        "dark" => (Some(Theme::Dark), Effect::MicaDark),
        _ => (None, Effect::Mica),
    };
    let _ = window.set_theme(target);
    #[cfg(target_os = "windows")]
    {
        let _ = window.set_effects(EffectsBuilder::new().effect(mica).build());
    }
    Ok(())
}

#[tauri::command]
fn load_session_and_queue_cmd(
    queue_ctrl: State<'_, Arc<QueueController>>,
) -> LoadSessionAndQueueResult {
    queue_ctrl.load_session_and_queue()
}

#[tauri::command]
fn save_session_cmd(
    queue_ctrl: State<'_, Arc<QueueController>>,
    session: SessionSnapshot,
) -> Result<(), String> {
    queue_ctrl.save_session(session)
}

#[tauri::command]
fn enqueue_job_cmd(
    app: tauri::AppHandle,
    queue_ctrl: State<'_, Arc<QueueController>>,
    input: NewQueueJobInput,
) -> Result<QueueStatePayload, String> {
    queue_ctrl.enqueue_job(Some(&app), input)
}

#[tauri::command]
async fn run_single_job_now_cmd(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    queue_ctrl: State<'_, Arc<QueueController>>,
    runner: State<'_, Arc<JobRunnerState>>,
    temp_ws: State<'_, Arc<TempWorkspace>>,
    metadata: State<'_, Arc<MetadataController>>,
    input: NewQueueJobInput,
) -> Result<QueueStatePayload, String> {
    let _ = &window;
    #[cfg(all(target_os = "windows", feature = "msstore"))]
    {
        let license = store_license::query_store_license(window).await;
        if license.status == "expired" {
            return Err(
                "Microsoft Store trial has expired. Purchase PureCut to continue exporting."
                    .into(),
            );
        }
    }
    queue_ctrl.inner().clone().run_single_job_now(
        app,
        runner.inner().clone(),
        temp_ws.inner().clone(),
        metadata.inner(),
        input,
    )
}

#[tauri::command]
async fn start_queue_cmd(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    queue_ctrl: State<'_, Arc<QueueController>>,
    runner: State<'_, Arc<JobRunnerState>>,
    temp_ws: State<'_, Arc<TempWorkspace>>,
    metadata: State<'_, Arc<MetadataController>>,
) -> Result<QueueStatePayload, String> {
    let _ = &window;
    #[cfg(all(target_os = "windows", feature = "msstore"))]
    {
        let license = store_license::query_store_license(window).await;
        if license.status == "expired" {
            return Err(
                "Microsoft Store trial has expired. Purchase PureCut to continue exporting."
                    .into(),
            );
        }
    }
    queue_ctrl.inner().clone().start_queue(
        app,
        runner.inner().clone(),
        temp_ws.inner().clone(),
        metadata.inner(),
    )
}

#[tauri::command]
fn pause_queue_cmd(
    app: tauri::AppHandle,
    queue_ctrl: State<'_, Arc<QueueController>>,
) -> Result<QueueStatePayload, String> {
    queue_ctrl.pause_after_current(Some(&app))
}

#[tauri::command]
fn cancel_active_job_cmd(
    queue_ctrl: State<'_, Arc<QueueController>>,
    runner: State<'_, Arc<JobRunnerState>>,
) -> Result<QueueStatePayload, String> {
    queue_ctrl.cancel_active_job(runner.inner())
}

#[tauri::command]
fn retry_queue_job_cmd(
    app: tauri::AppHandle,
    queue_ctrl: State<'_, Arc<QueueController>>,
    id: String,
) -> Result<QueueStatePayload, String> {
    queue_ctrl.retry_job(Some(&app), &id)
}

#[tauri::command]
fn move_queue_job_cmd(
    app: tauri::AppHandle,
    queue_ctrl: State<'_, Arc<QueueController>>,
    id: String,
    delta: i32,
) -> Result<QueueStatePayload, String> {
    queue_ctrl.move_job(Some(&app), &id, delta)
}

#[tauri::command]
fn remove_queue_job_cmd(
    app: tauri::AppHandle,
    queue_ctrl: State<'_, Arc<QueueController>>,
    id: String,
) -> Result<QueueStatePayload, String> {
    queue_ctrl.remove_job(Some(&app), &id)
}

#[tauri::command]
fn clear_finished_queue_cmd(
    app: tauri::AppHandle,
    queue_ctrl: State<'_, Arc<QueueController>>,
) -> Result<QueueStatePayload, String> {
    queue_ctrl.clear_finished(Some(&app))
}

#[tauri::command]
async fn confirm_close_and_save_queue_cmd(
    app: tauri::AppHandle,
    queue_ctrl: State<'_, Arc<QueueController>>,
    runner: State<'_, Arc<JobRunnerState>>,
    trim_prep: State<'_, Arc<TrimPrepState>>,
    metadata: State<'_, Arc<MetadataController>>,
    temp_ws: State<'_, Arc<TempWorkspace>>,
    bounds: State<'_, Arc<WindowBoundsTracker>>,
) -> Result<(), String> {
    let q = queue_ctrl.inner().clone();
    let r = runner.inner().clone();
    let tp = trim_prep.inner().clone();
    let md = metadata.inner().clone();
    let tw = temp_ws.inner().clone();
    let bd = bounds.inner().clone();

    tauri::async_runtime::spawn_blocking(move || {
        q.begin_shutdown();
        r.cancel_and_cleanup();
        tp.cancel_all();
        md.request_cancel();
        q.join_worker();
        q.revert_any_running_to_pending();
        bd.flush_to_disk();
        tw.cleanup();
    })
    .await
    .map_err(|e| e.to_string())?;

    app.exit(0);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let runner_state = Arc::new(JobRunnerState::default());
    let runner_for_exit = runner_state.clone();
    let trim_prep = Arc::new(TrimPrepState::default());
    let trim_prep_for_exit = trim_prep.clone();
    let metadata_ctrl = Arc::new(MetadataController::default());
    let metadata_for_exit = metadata_ctrl.clone();
    let temp_ws = Arc::new(TempWorkspace::new());
    let temp_ws_for_exit = temp_ws.clone();
    let bounds_tracker = Arc::new(WindowBoundsTracker::default());
    let bounds_for_setup = bounds_tracker.clone();
    let bounds_for_window = bounds_tracker.clone();
    let bounds_for_exit = bounds_tracker.clone();
    let queue_ctrl = Arc::new(QueueController::new());
    let queue_for_window = queue_ctrl.clone();
    let queue_for_exit = queue_ctrl.clone();

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        .manage(InstallController {
            cancel_flag: Mutex::new(None),
        })
        .manage(bounds_tracker)
        .manage(runner_state)
        .manage(trim_prep)
        .manage(temp_ws)
        .manage(metadata_ctrl)
        .manage(queue_ctrl)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());

    #[cfg(all(feature = "updater", not(feature = "msstore")))]
    {
        let mut updater_builder = tauri_plugin_updater::Builder::new();
        if let Some(pubkey) = option_env!("TAURI_SIGNING_PUBLIC_KEY") {
            let trimmed = pubkey.trim();
            if !trimmed.is_empty() {
                updater_builder = updater_builder.pubkey(trimmed.to_string());
            }
        }
        builder = builder
            .plugin(updater_builder.build())
            .plugin(tauri_plugin_process::init());
    }

    let app = builder
        .invoke_handler(tauri::generate_handler![
            startup_init_cmd,
            save_settings_cmd,
            detect_ffmpeg_cmd,
            select_manual_ffmpeg_cmd,
            install_ffmpeg_cmd,
            cancel_ffmpeg_install_cmd,
            probe_files_cmd,
            resolve_output_paths_cmd,
            start_convert_cmd,
            start_image_convert_cmd,
            cancel_jobs_cmd,
            rename_output_cmd,
            show_in_folder_cmd,
            prepare_trim_cmd,
            build_trim_proxy_cmd,
            clear_trim_prep_cmd,
            start_trim_cmd,
            start_trim_segments_cmd,
            save_frame_cmd,
            save_image_bytes_cmd,
            start_compress_cmd,
            start_gif_cmd,
            start_audio_tool_cmd,
            start_cover_tool_cmd,
            extract_join_thumbnails_cmd,
            extract_preview_frame_cmd,
            start_join_cmd,
            open_losslesscut_cmd,
            metadata_setup_cmd,
            metadata_locate_cmd,
            metadata_install_cmd,
            metadata_cancel_cmd,
            metadata_expand_cmd,
            metadata_inspect_cmd,
            metadata_clean_cmd,
            get_updater_status_cmd,
            get_store_license_status_cmd,
            purchase_msstore_license_cmd,
            set_window_theme_cmd,
            load_session_and_queue_cmd,
            save_session_cmd,
            enqueue_job_cmd,
            run_single_job_now_cmd,
            start_queue_cmd,
            pause_queue_cmd,
            cancel_active_job_cmd,
            retry_queue_job_cmd,
            move_queue_job_cmd,
            remove_queue_job_cmd,
            clear_finished_queue_cmd,
            confirm_close_and_save_queue_cmd,
        ])
        .setup(move |app| {
            let initial_settings = load_settings();
            bounds_for_setup.init_from(&initial_settings);
            if let Some(window) = app.get_webview_window("main") {
                if let (Some(w), Some(h)) =
                    (initial_settings.window_width, initial_settings.window_height)
                {
                    if w >= 900 && h >= 640 {
                        let _ = window.set_size(tauri::LogicalSize::new(w as f64, h as f64));
                    }
                }
                if initial_settings.window_maximized {
                    let _ = window.maximize();
                }
                let (target, mica) = match initial_settings.theme.as_str() {
                    "dark" => (Some(Theme::Dark), Effect::MicaDark),
                    "system" => (None, Effect::Mica),
                    _ => (Some(Theme::Light), Effect::MicaLight),
                };
                let _ = window.set_theme(target);
                #[cfg(target_os = "windows")]
                {
                    let _ = window.set_effects(EffectsBuilder::new().effect(mica).build());
                }
            }
            Ok(())
        })
        .on_window_event(move |window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                tauri::WindowEvent::Resized(size) => {
                    if !window.is_minimized().unwrap_or(false) {
                        let is_max = window.is_maximized().unwrap_or(false);
                        bounds_for_window.maximized.store(is_max, Ordering::Relaxed);
                        if !is_max {
                            let scale = window.scale_factor().unwrap_or(1.0);
                            let logical = size.to_logical::<u32>(scale);
                            if logical.width >= 900 && logical.height >= 640 {
                                if let Ok(mut w) = bounds_for_window.width.lock() {
                                    *w = Some(logical.width);
                                }
                                if let Ok(mut h) = bounds_for_window.height.lock() {
                                    *h = Some(logical.height);
                                }
                            }
                        }
                    }
                }
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    bounds_for_window.flush_to_disk();
                    if queue_for_window.is_running() && !queue_for_window.is_shutting_down() {
                        api.prevent_close();
                        let _ = window.emit("confirm-close-while-running", ());
                    }
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(move |_app_handle, event| {
        if matches!(event, RunEvent::Exit) {
            queue_for_exit.begin_shutdown();
            bounds_for_exit.flush_to_disk();
            trim_prep_for_exit.cancel_all();
            metadata_for_exit.request_cancel();
            runner_for_exit.cancel_and_cleanup();
            queue_for_exit.join_worker();
            queue_for_exit.revert_any_running_to_pending();
            temp_ws_for_exit.cleanup();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::detect_install_kind_for;
    use std::path::Path;

    #[test]
    fn detects_portable_and_installed_paths() {
        assert_eq!(
            detect_install_kind_for(Path::new(r"C:\Users\D4rk\Downloads\PureCut_0.2.0_x64_portable.exe")),
            "portable"
        );
        assert_eq!(
            detect_install_kind_for(Path::new(r"C:\Users\D4rk\AppData\Local\PureCut\purecut.exe")),
            "installed"
        );
        assert_eq!(
            detect_install_kind_for(Path::new(r"C:\Program Files\PureCut\purecut.exe")),
            "installed"
        );
        assert_eq!(
            detect_install_kind_for(Path::new(r"C:\Temp\RandomFolder\purecut.exe")),
            "portable"
        );
    }
}
