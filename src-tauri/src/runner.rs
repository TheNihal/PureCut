use crate::ffmpeg::{
    copy_args, copy_problems, encode_args, get_or_probe_working_hw_encoder, hw_encoder_args,
    probe_media, unique_path, validate_windows_stem, CREATE_NO_WINDOW,
};
use crate::persistence::{QueueItemResult, QueueItemStatus, QueueJobStatus};
use crate::tools::{build_attach_cover_args, run_smart_prepend_intro_sync, CoverInput};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::Emitter;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConvertJobInput {
    pub input_path: String,
    pub output_stem: String,
    pub output_dir: String, // empty = same folder as source
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobProgressEvent {
    pub state: String, // "running" | "success" | "cancelled" | "error"
    pub label: String,
    pub progress: i32, // -1 = indeterminate
    pub output_path: Option<String>,
    pub output_count: Option<usize>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobLogEvent {
    pub level: String,
    pub text: String,
}

pub struct JobRunnerState {
    pub active_child: Mutex<Option<Child>>,
    pub active_output: Mutex<Option<PathBuf>>,
    pub cancelled: Arc<AtomicBool>,
    pub running: Arc<AtomicBool>,
}

impl Default for JobRunnerState {
    fn default() -> Self {
        Self {
            active_child: Mutex::new(None),
            active_output: Mutex::new(None),
            cancelled: Arc::new(AtomicBool::new(false)),
            running: Arc::new(AtomicBool::new(false)),
        }
    }
}

impl JobRunnerState {
    pub fn cancel_and_cleanup(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        if let Ok(mut child_guard) = self.active_child.lock() {
            if let Some(mut child) = child_guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        if let Ok(mut out_guard) = self.active_output.lock() {
            if let Some(out) = out_guard.take() {
                let _ = fs::remove_file(out);
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncJobOutcome {
    pub status: QueueJobStatus,
    pub output_path: Option<String>,
    pub output_count: Option<usize>,
    pub error_message: Option<String>,
    pub item_results: Vec<QueueItemResult>,
}

#[derive(Clone)]
pub(crate) struct PlannedJob {
    pub label: String,
    pub args: Vec<String>,
    pub output_path: PathBuf,
    pub duration: Option<f64>,
}

/// Replaces any hardware H.264 encoder block (`h264_nvenc`, `h264_qsv`, `h264_amf`)
/// with `target_encoder` (`h264_nvenc`, `h264_qsv`, `h264_amf`, or `libx264`), preserving
/// quality/CRF or explicit target bitrate and adjusting `nv12`/`yuv420p`.
fn rewrite_hw_h264_args(args: &[String], target_encoder: &str) -> Option<(Vec<String>, &'static str)> {
    let mut found_hw: Option<&'static str> = None;
    let mut out: Vec<String> = Vec::with_capacity(args.len());
    let mut i = 0;
    let mut crf_val = 21u32;
    let mut has_explicit_bv = false;
    while i < args.len() {
        if args[i] == "-c:v" && i + 1 < args.len() {
            let enc = args[i + 1].as_str();
            if matches!(enc, "h264_nvenc" | "h264_qsv" | "h264_amf") {
                found_hw = Some(match enc {
                    "h264_nvenc" => "h264_nvenc",
                    "h264_qsv" => "h264_qsv",
                    _ => "h264_amf",
                });
                out.push("-c:v".into());
                out.push(target_encoder.into());
                i += 2;
                continue;
            }
        }
        if found_hw.is_some() && i + 1 < args.len() {
            match args[i].as_str() {
                "-preset" | "-rc" | "-quality" | "-qp_p" => {
                    i += 2;
                    continue;
                }
                "-cq" | "-global_quality" | "-qp_i" => {
                    crf_val = args[i + 1].parse::<u32>().unwrap_or(21).clamp(14, 38);
                    i += 2;
                    continue;
                }
                "-b:v" => {
                    if args[i + 1] == "0" {
                        i += 2;
                        continue;
                    }
                    has_explicit_bv = true;
                }
                "-pix_fmt" if args[i + 1] == "nv12" || args[i + 1] == "yuv420p" => {
                    let target_pf = if target_encoder == "h264_qsv" {
                        "nv12"
                    } else {
                        "yuv420p"
                    };
                    out.push("-pix_fmt".into());
                    out.push(target_pf.into());
                    i += 2;
                    continue;
                }
                _ => {}
            }
        }
        out.push(args[i].clone());
        i += 1;
    }

    let hw_name = found_hw?;
    if let Some(pos) = out.iter().position(|a| a == target_encoder) {
        let mut insert = if has_explicit_bv {
            match target_encoder {
                "h264_nvenc" => vec!["-preset".into(), "p4".into(), "-rc".into(), "vbr".into()],
                "h264_qsv" => vec!["-preset".into(), "medium".into()],
                "h264_amf" => vec!["-quality".into(), "balanced".into()],
                _ => vec!["-preset".into(), "veryfast".into()],
            }
        } else {
            let mut v = hw_encoder_args(target_encoder, crf_val);
            // Strip leading `-c:v <enc>` since we already emitted it
            if v.len() >= 2 && v[0] == "-c:v" {
                v.drain(0..2);
            }
            v
        };
        for (offset, val) in insert.drain(..).enumerate() {
            out.insert(pos + 1 + offset, val);
        }
    }
    Some((out, hw_name))
}

fn rewrite_hw_h264_to_cpu_args(args: &[String]) -> Option<(Vec<String>, &'static str)> {
    rewrite_hw_h264_args(args, "libx264")
}

pub(crate) fn run_ffmpeg_step(
    app: Option<&tauri::AppHandle>,
    runner: &JobRunnerState,
    ffmpeg_exe: &Path,
    job: &PlannedJob,
    progress_base: i32,
    progress_span: i32,
) -> bool {
    let mut active_job = job.clone();
    // In "auto" mode, probe once per session so Intel (QSV) and AMD (AMF) PCs use
    // their actual working GPU immediately instead of failing NVENC first.
    if crate::settings::load_settings()
        .hw_accel_mode
        .trim()
        .eq_ignore_ascii_case("auto")
    {
        if let Some((_rewritten, orig_hw)) = rewrite_hw_h264_to_cpu_args(&job.args) {
            let verified = get_or_probe_working_hw_encoder(ffmpeg_exe);
            let target = verified.unwrap_or("libx264");
            if target != orig_hw {
                if let Some((next_args, _)) = rewrite_hw_h264_args(&job.args, target) {
                    emit_log_opt(
                        app,
                        "info",
                        format!("Selected working encoder: {target}"),
                    );
                    active_job.args = next_args;
                }
            }
        }
    }

    let ok = run_ffmpeg_step_once(app, runner, ffmpeg_exe, &active_job, progress_base, progress_span);
    if ok || runner.cancelled.load(Ordering::SeqCst) {
        return ok;
    }
    if let Some((cpu_args, hw_name)) = rewrite_hw_h264_to_cpu_args(&active_job.args) {
        emit_log_opt(
            app,
            "warn",
            format!(
                "Hardware encoder {hw_name} failed — retrying automatically on CPU (libx264)…"
            ),
        );
        let fallback_job = PlannedJob {
            label: active_job.label.clone(),
            args: cpu_args,
            output_path: active_job.output_path.clone(),
            duration: active_job.duration,
        };
        return run_ffmpeg_step_once(
            app,
            runner,
            ffmpeg_exe,
            &fallback_job,
            progress_base,
            progress_span,
        );
    }
    false
}

fn run_ffmpeg_step_once(
    app: Option<&tauri::AppHandle>,
    runner: &JobRunnerState,
    ffmpeg_exe: &Path,
    job: &PlannedJob,
    progress_base: i32,
    progress_span: i32,
) -> bool {
    if runner.cancelled.load(Ordering::SeqCst) {
        return false;
    }

    let mut full_args: Vec<String> = vec![
        "-hide_banner".into(),
        "-nostdin".into(),
        "-n".into(),
        "-loglevel".into(),
        "error".into(),
        "-progress".into(),
        "pipe:1".into(),
        "-nostats".into(),
    ];
    full_args.extend(job.args.iter().cloned());
    let out_str = job.output_path.to_string_lossy().into_owned();
    full_args.push(out_str);

    emit_log_opt(app, "cmd", format!("> ffmpeg {}", job.args.join(" ")));
    emit_progress_opt(
        app,
        "running",
        &job.label,
        if job.duration.is_some() {
            progress_base.clamp(0, 99)
        } else {
            -1
        },
        None,
        None,
        None,
    );

    let mut cmd = Command::new(ffmpeg_exe);
    cmd.args(&full_args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            emit_log_opt(app, "error", format!("Could not start FFmpeg: {e}"));
            return false;
        }
    };

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    if let Ok(mut out_guard) = runner.active_output.lock() {
        *out_guard = Some(job.output_path.clone());
    }
    if let Ok(mut child_guard) = runner.active_child.lock() {
        *child_guard = Some(child);
    }

    let app_err = app.cloned();
    let err_handle = stderr.map(|se| {
        std::thread::spawn(move || {
            let reader = BufReader::new(se);
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if !trimmed.is_empty() {
                    emit_log_opt(app_err.as_ref(), "error", trimmed.to_string());
                }
            }
        })
    });

    if let Some(so) = stdout {
        let reader = BufReader::new(so);
        for line in reader.lines().map_while(Result::ok) {
            if runner.cancelled.load(Ordering::SeqCst) {
                break;
            }
            let trimmed = line.trim();
            if let Some(val_str) = trimmed.strip_prefix("out_time_us=") {
                if let (Ok(us), Some(dur)) = (val_str.parse::<f64>(), job.duration) {
                    if dur > 0.0 {
                        let local_pct = ((us / 10_000.0 / dur) as i32).clamp(0, 100);
                        let scaled = (progress_base + (local_pct * progress_span) / 100).clamp(0, 99);
                        emit_progress_opt(app, "running", &job.label, scaled, None, None, None);
                    }
                }
            }
        }
    }

    let status = {
        let mut child_guard = runner.active_child.lock().ok();
        if let Some(Some(mut ch)) = child_guard.as_mut().map(|g| g.take()) {
            ch.wait().ok()
        } else {
            None
        }
    };
    if let Ok(mut out_guard) = runner.active_output.lock() {
        *out_guard = None;
    }
    if let Some(h) = err_handle {
        let _ = h.join();
    }

    let was_cancelled = runner.cancelled.load(Ordering::SeqCst);
    let ok = !was_cancelled && status.map(|s| s.success()).unwrap_or(false);
    if !ok {
        let _ = fs::remove_file(&job.output_path);
    }
    ok
}

pub(crate) fn finalize_batch_outcome(
    app: Option<&tauri::AppHandle>,
    was_cancelled: bool,
    saved_outputs: Vec<String>,
    failed_count: usize,
    item_results: Vec<QueueItemResult>,
    empty_error_msg: &str,
) -> SyncJobOutcome {
    let count = saved_outputs.len();
    let first_output = saved_outputs.into_iter().next();

    if was_cancelled {
        emit_log_opt(
            app,
            "warn",
            "Cancelled by user; removed half-written output file.",
        );
        SyncJobOutcome {
            status: QueueJobStatus::Cancelled,
            output_path: None,
            output_count: None,
            error_message: None,
            item_results,
        }
    } else if failed_count > 0 && first_output.is_none() {
        let msg = if item_results.is_empty() {
            "FFmpeg failed. Check the log drawer for details.".to_string()
        } else {
            empty_error_msg.to_string()
        };
        SyncJobOutcome {
            status: QueueJobStatus::Failed,
            output_path: None,
            output_count: None,
            error_message: Some(msg),
            item_results,
        }
    } else if failed_count > 0 {
        SyncJobOutcome {
            status: QueueJobStatus::Failed,
            output_path: first_output,
            output_count: Some(count),
            error_message: Some(format!(
                "{failed_count} item(s) failed. Check the log drawer for details."
            )),
            item_results,
        }
    } else if first_output.is_none() {
        SyncJobOutcome {
            status: QueueJobStatus::Failed,
            output_path: None,
            output_count: None,
            error_message: Some(empty_error_msg.to_string()),
            item_results,
        }
    } else {
        SyncJobOutcome {
            status: QueueJobStatus::Completed,
            output_path: first_output,
            output_count: Some(count),
            error_message: None,
            item_results,
        }
    }
}

pub(crate) fn emit_legacy_outcome_progress(app: &tauri::AppHandle, outcome: &SyncJobOutcome) {
    match outcome.status {
        QueueJobStatus::Cancelled => {
            emit_progress(app, "cancelled", "Cancelled", 0, None, None, None);
        }
        QueueJobStatus::Completed => {
            let count = outcome.output_count.unwrap_or(0);
            let label = if count > 1 {
                format!("Saved {count} files")
            } else {
                "Saved".to_string()
            };
            emit_progress(
                app,
                "success",
                &label,
                100,
                outcome.output_path.clone(),
                outcome.output_count,
                None,
            );
        }
        QueueJobStatus::Failed | QueueJobStatus::Pending | QueueJobStatus::Running => {
            if outcome.output_count.unwrap_or(0) > 0 {
                emit_progress(
                    app,
                    "success",
                    "Saved (some files failed)",
                    100,
                    outcome.output_path.clone(),
                    outcome.output_count,
                    None,
                );
            } else {
                emit_progress(
                    app,
                    "error",
                    "Failed (see log)",
                    0,
                    None,
                    None,
                    outcome.error_message.clone(),
                );
            }
        }
    }
}

pub(crate) fn execute_planned_jobs_inner(
    app: Option<&tauri::AppHandle>,
    runner: &JobRunnerState,
    ffmpeg_exe: &Path,
    planned: Vec<PlannedJob>,
) -> SyncJobOutcome {
    let mut failed = 0usize;
    let mut saved_outputs: Vec<String> = Vec::new();
    let total = planned.len().max(1);

    for (idx, job) in planned.into_iter().enumerate() {
        if runner.cancelled.load(Ordering::SeqCst) {
            break;
        }
        let base = ((idx * 100) / total) as i32;
        let span = (100 / total).max(1) as i32;
        if run_ffmpeg_step(app, runner, ffmpeg_exe, &job, base, span) {
            let out_str = job.output_path.to_string_lossy().into_owned();
            emit_log_opt(app, "success", format!("Saved: {out_str}"));
            saved_outputs.push(out_str);
        } else if !runner.cancelled.load(Ordering::SeqCst) {
            failed += 1;
        }
    }

    finalize_batch_outcome(
        app,
        runner.cancelled.load(Ordering::SeqCst),
        saved_outputs,
        failed,
        Vec::new(),
        "FFmpeg failed. Check the log drawer for details.",
    )
}

pub(crate) fn execute_planned_jobs_sync(
    app: &tauri::AppHandle,
    runner: &JobRunnerState,
    ffmpeg_exe: &Path,
    planned: Vec<PlannedJob>,
) -> SyncJobOutcome {
    execute_planned_jobs_inner(Some(app), runner, ffmpeg_exe, planned)
}

pub(crate) fn execute_planned_jobs(
    app: tauri::AppHandle,
    runner: Arc<JobRunnerState>,
    ffmpeg_exe: PathBuf,
    planned: Vec<PlannedJob>,
) {
    std::thread::spawn(move || {
        let outcome = execute_planned_jobs_sync(&app, &runner, &ffmpeg_exe, planned);
        runner.running.store(false, Ordering::SeqCst);
        emit_legacy_outcome_progress(&app, &outcome);
    });
}

pub(crate) fn run_batch_jobs(
    app: tauri::AppHandle,
    runner: Arc<JobRunnerState>,
    ffmpeg_path: String,
    planned: Vec<PlannedJob>,
) -> Result<(), String> {
    if runner.running.swap(true, Ordering::SeqCst) {
        return Err("Another FFmpeg job is already running.".into());
    }
    runner.cancelled.store(false, Ordering::SeqCst);
    execute_planned_jobs(app, runner, PathBuf::from(ffmpeg_path), planned);
    Ok(())
}

pub fn run_single_job(
    app: tauri::AppHandle,
    runner: Arc<JobRunnerState>,
    ffmpeg_path: String,
    label: String,
    args: Vec<String>,
    output_path: PathBuf,
    duration: Option<f64>,
) -> Result<(), String> {
    run_batch_jobs(
        app,
        runner,
        ffmpeg_path,
        vec![PlannedJob {
            label,
            args,
            output_path,
            duration,
        }],
    )
}

pub(crate) fn emit_log_opt(app: Option<&tauri::AppHandle>, level: &str, text: impl Into<String>) {
    if let Some(a) = app {
        emit_log(a, level, text);
    }
}

pub(crate) fn emit_log(app: &tauri::AppHandle, level: &str, text: impl Into<String>) {
    let _ = app.emit(
        "job-log",
        JobLogEvent {
            level: level.to_string(),
            text: text.into(),
        },
    );
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn emit_progress_opt(
    app: Option<&tauri::AppHandle>,
    state: &str,
    label: impl Into<String>,
    progress: i32,
    output_path: Option<String>,
    output_count: Option<usize>,
    error_message: Option<String>,
) {
    if let Some(a) = app {
        emit_progress(a, state, label, progress, output_path, output_count, error_message);
    }
}

pub(crate) fn emit_progress(
    app: &tauri::AppHandle,
    state: &str,
    label: impl Into<String>,
    progress: i32,
    output_path: Option<String>,
    output_count: Option<usize>,
    error_message: Option<String>,
) {
    let _ = app.emit(
        "job-progress",
        JobProgressEvent {
            state: state.to_string(),
            label: label.into(),
            progress,
            output_path,
            output_count,
            error_message,
        },
    );
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_convert_batch_inner(
    app: Option<&tauri::AppHandle>,
    runner: &JobRunnerState,
    ffmpeg_path: &str,
    ffprobe_path: &str,
    encoders: &[String],
    items: Vec<ConvertJobInput>,
    ext: &str,
    reencode: bool,
    cover: Option<CoverInput>,
) -> SyncJobOutcome {
    enum ConvertTask {
        Single(PlannedJob),
        SmartPrependIntro {
            info: crate::ffmpeg::ProbedMedia,
            src_path: String,
            cover: CoverInput,
            ext: String,
            final_out: PathBuf,
            label: String,
        },
        EncodeThenAttach {
            encode_job: PlannedJob,
            final_out: PathBuf,
            cover: CoverInput,
            ext: String,
            temp_file: PathBuf,
            label: String,
            duration: Option<f64>,
        },
    }

    let enc_set: HashSet<String> = encoders.iter().cloned().collect();
    let probe_exe = PathBuf::from(ffprobe_path);
    let ffmpeg_exe = PathBuf::from(ffmpeg_path);
    let ext_owned = ext.to_string();

    let mut results: Vec<Option<QueueItemResult>> = vec![None; items.len()];
    let mut tasks: Vec<(usize, String, ConvertTask)> = Vec::new();
    let mut taken: HashSet<String> = HashSet::new();
    let mut planning_failed = 0usize;
    let cover_container_ok = matches!(ext, "mp4" | "mov" | "mkv");

    for (item_idx, item) in items.into_iter().enumerate() {
        if runner.cancelled.load(Ordering::SeqCst) {
            break;
        }
        let src_path = Path::new(&item.input_path);
        let name = src_path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| item.input_path.clone());

        let mut fail_item = |level: &str, log_msg: String, item_err: String| {
            emit_log_opt(app, level, log_msg);
            results[item_idx] = Some(QueueItemResult {
                input_path: item.input_path.clone(),
                output_path: None,
                status: QueueItemStatus::Failed,
                error: Some(item_err),
            });
            planning_failed += 1;
        };

        let info = match probe_media(&probe_exe, src_path) {
            Ok(i) => i,
            Err(err) => {
                fail_item("warn", format!("Skipped {name}: {err}"), err);
                continue;
            }
        };

        let has_video = info.streams.iter().any(|s| s.codec_type == "video");
        let active_cover = cover.as_ref().filter(|_| has_video && cover_container_ok);

        if !reencode && !matches!(active_cover.map(|c| c.mode.as_str()), Some("prepend")) {
            let problems = copy_problems(&info, ext);
            if !problems.is_empty() {
                let err_msg = format!(
                    "{} can't be copied into {}. Choose Re-encode or MKV.",
                    problems.join(", "),
                    ext.to_uppercase()
                );
                fail_item("warn", format!("Skipped {name}: {err_msg}"), err_msg);
                continue;
            }
        }

        if ext == "mp3" && !info.streams.iter().any(|s| s.codec_type == "audio") {
            let err_msg = "No audio track".to_string();
            fail_item("warn", format!("Skipped {name}: no audio track"), err_msg);
            continue;
        }

        if let Err(err) = validate_windows_stem(&item.output_stem) {
            fail_item("warn", format!("Skipped {name}: {err}"), err);
            continue;
        }

        let target_folder = if item.output_dir.trim().is_empty() {
            src_path.parent().unwrap_or_else(|| Path::new("."))
        } else {
            Path::new(&item.output_dir)
        };
        if let Err(e) = fs::create_dir_all(target_folder) {
            let err_msg = format!("Cannot access output folder: {e}");
            fail_item("error", format!("Skipped {name}: cannot access output folder: {e}"), err_msg);
            continue;
        }

        let out_path = unique_path(target_folder, &item.output_stem, ext, &taken);
        taken.insert(out_path.to_string_lossy().to_ascii_lowercase());

        if let Some(cov) = active_cover {
            if cov.mode == "prepend" {
                tasks.push((
                    item_idx,
                    item.input_path.clone(),
                    ConvertTask::SmartPrependIntro {
                        info,
                        src_path: item.input_path,
                        cover: cov.clone(),
                        ext: ext.to_string(),
                        final_out: out_path,
                        label: format!("Adding thumbnail: {name}"),
                    },
                ));
                continue;
            }

            if cov.mode == "attach" && !reencode {
                match build_attach_cover_args(&info, &item.input_path, &cov.image_path, ext) {
                    Ok(args) => {
                        tasks.push((
                            item_idx,
                            item.input_path,
                            ConvertTask::Single(PlannedJob {
                                label: format!("Converting + cover art: {name}"),
                                args,
                                output_path: out_path,
                                duration: info.duration,
                            }),
                        ));
                    }
                    Err(e) => fail_item("error", format!("Skipped {name}: {e}"), e),
                }
                continue;
            }

            if cov.mode == "attach" && reencode {
                let temp_file = std::env::temp_dir().join(format!(
                    "vt_conv_{}_{}_{}.{}",
                    std::process::id(),
                    item_idx,
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_millis())
                        .unwrap_or(0),
                    ext
                ));
                let mut args = vec!["-i".to_string(), item.input_path.clone()];
                args.extend(encode_args(ext, &enc_set));
                tasks.push((
                    item_idx,
                    item.input_path,
                    ConvertTask::EncodeThenAttach {
                        encode_job: PlannedJob {
                            label: format!("Re-encoding {name}"),
                            args,
                            output_path: temp_file.clone(),
                            duration: info.duration,
                        },
                        final_out: out_path,
                        cover: cov.clone(),
                        ext: ext_owned.clone(),
                        temp_file,
                        label: format!("Attaching cover to {name}"),
                        duration: info.duration,
                    },
                ));
                continue;
            }
        }

        let mut args = vec!["-i".to_string(), item.input_path.clone()];
        if reencode {
            args.extend(encode_args(ext, &enc_set));
        } else {
            args.extend(copy_args(&info, ext));
        }

        tasks.push((
            item_idx,
            item.input_path,
            ConvertTask::Single(PlannedJob {
                label: format!("Converting {name}"),
                args,
                output_path: out_path,
                duration: info.duration,
            }),
        ));
    }

    if tasks.is_empty() {
        let item_results: Vec<QueueItemResult> = results.into_iter().flatten().collect();
        return finalize_batch_outcome(
            app,
            runner.cancelled.load(Ordering::SeqCst),
            Vec::new(),
            planning_failed.max(1),
            item_results,
            "No files could be converted with these settings. See FFmpeg log.",
        );
    }

    let mut exec_failed = 0usize;
    let mut saved_outputs: Vec<String> = Vec::new();
    let total = tasks.len().max(1);

    for (idx, (item_idx, input_path, task)) in tasks.into_iter().enumerate() {
        if runner.cancelled.load(Ordering::SeqCst) {
            break;
        }
        let base = ((idx * 100) / total) as i32;
        let span = (100 / total).max(1) as i32;
        match task {
            ConvertTask::Single(job) => {
                if run_ffmpeg_step(app, runner, &ffmpeg_exe, &job, base, span) {
                    let out_str = job.output_path.to_string_lossy().into_owned();
                    emit_log_opt(app, "success", format!("Saved: {out_str}"));
                    saved_outputs.push(out_str.clone());
                    results[item_idx] = Some(QueueItemResult {
                        input_path,
                        output_path: Some(out_str),
                        status: QueueItemStatus::Completed,
                        error: None,
                    });
                } else if !runner.cancelled.load(Ordering::SeqCst) {
                    exec_failed += 1;
                    results[item_idx] = Some(QueueItemResult {
                        input_path,
                        output_path: None,
                        status: QueueItemStatus::Failed,
                        error: Some("FFmpeg failed. Check the log drawer for details.".into()),
                    });
                }
            }
            ConvertTask::SmartPrependIntro {
                info,
                src_path,
                cover: cov,
                ext: job_ext,
                final_out,
                label,
            } => {
                if run_smart_prepend_intro_sync(
                    app,
                    runner,
                    &ffmpeg_exe,
                    &probe_exe,
                    &info,
                    &src_path,
                    &cov.image_path,
                    cov.duration_sec,
                    &job_ext,
                    &enc_set,
                    &final_out,
                    &label,
                    base,
                    span,
                ) {
                    let out_str = final_out.to_string_lossy().into_owned();
                    emit_log_opt(app, "success", format!("Saved: {out_str}"));
                    saved_outputs.push(out_str.clone());
                    results[item_idx] = Some(QueueItemResult {
                        input_path,
                        output_path: Some(out_str),
                        status: QueueItemStatus::Completed,
                        error: None,
                    });
                } else {
                    let _ = fs::remove_file(&final_out);
                    if !runner.cancelled.load(Ordering::SeqCst) {
                        exec_failed += 1;
                        results[item_idx] = Some(QueueItemResult {
                            input_path,
                            output_path: None,
                            status: QueueItemStatus::Failed,
                            error: Some("FFmpeg failed. Check the log drawer for details.".into()),
                        });
                    }
                }
            }
            ConvertTask::EncodeThenAttach {
                encode_job,
                final_out,
                cover: cov,
                ext: job_ext,
                temp_file,
                label,
                duration,
            } => {
                let s1_span = (span * 4) / 5;
                let s2_span = (span - s1_span).max(1);
                let ok1 = run_ffmpeg_step(app, runner, &ffmpeg_exe, &encode_job, base, s1_span);
                let mut ok2 = false;
                if ok1 && !runner.cancelled.load(Ordering::SeqCst) {
                    if let Ok(temp_info) = probe_media(&probe_exe, &temp_file) {
                        if let Ok(attach_args) = build_attach_cover_args(
                            &temp_info,
                            &temp_file.to_string_lossy(),
                            &cov.image_path,
                            &job_ext,
                        ) {
                            let job2 = PlannedJob {
                                label,
                                args: attach_args,
                                output_path: final_out.clone(),
                                duration,
                            };
                            ok2 = run_ffmpeg_step(
                                app,
                                runner,
                                &ffmpeg_exe,
                                &job2,
                                base + s1_span,
                                s2_span,
                            );
                        }
                    }
                }
                let _ = fs::remove_file(&temp_file);
                if ok2 {
                    let out_str = final_out.to_string_lossy().into_owned();
                    emit_log_opt(app, "success", format!("Saved: {out_str}"));
                    saved_outputs.push(out_str.clone());
                    results[item_idx] = Some(QueueItemResult {
                        input_path,
                        output_path: Some(out_str),
                        status: QueueItemStatus::Completed,
                        error: None,
                    });
                } else {
                    let _ = fs::remove_file(&final_out);
                    if !runner.cancelled.load(Ordering::SeqCst) {
                        exec_failed += 1;
                        results[item_idx] = Some(QueueItemResult {
                            input_path,
                            output_path: None,
                            status: QueueItemStatus::Failed,
                            error: Some("FFmpeg failed. Check the log drawer for details.".into()),
                        });
                    }
                }
            }
        }
    }

    let item_results: Vec<QueueItemResult> = results.into_iter().flatten().collect();
    finalize_batch_outcome(
        app,
        runner.cancelled.load(Ordering::SeqCst),
        saved_outputs,
        planning_failed + exec_failed,
        item_results,
        "No files could be converted with these settings. See FFmpeg log.",
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_convert_batch_sync(
    app: &tauri::AppHandle,
    runner: &JobRunnerState,
    ffmpeg_path: &str,
    ffprobe_path: &str,
    encoders: &[String],
    items: Vec<ConvertJobInput>,
    ext: &str,
    reencode: bool,
    cover: Option<CoverInput>,
) -> SyncJobOutcome {
    run_convert_batch_inner(
        Some(app),
        runner,
        ffmpeg_path,
        ffprobe_path,
        encoders,
        items,
        ext,
        reencode,
        cover,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn run_convert_batch(
    app: tauri::AppHandle,
    runner: Arc<JobRunnerState>,
    ffmpeg_path: String,
    ffprobe_path: String,
    encoders: Vec<String>,
    items: Vec<ConvertJobInput>,
    ext: String,
    reencode: bool,
    cover: Option<CoverInput>,
) -> Result<(), String> {
    if runner.running.swap(true, Ordering::SeqCst) {
        return Err("Another FFmpeg job is already running.".into());
    }
    runner.cancelled.store(false, Ordering::SeqCst);

    std::thread::spawn(move || {
        let outcome = run_convert_batch_sync(
            &app,
            &runner,
            &ffmpeg_path,
            &ffprobe_path,
            &encoders,
            items,
            &ext,
            reencode,
            cover,
        );
        runner.running.store(false, Ordering::SeqCst);
        emit_legacy_outcome_progress(&app, &outcome);
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ffmpeg::{detect_ffmpeg, run_hidden};

    #[test]
    fn partial_missing_media_convert_records_item_results() {
        let Some(ff) = detect_ffmpeg(false) else {
            return;
        };
        let real_ff = PathBuf::from(&ff.ffmpeg_path);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("purecut_runner_partial_{nanos}"));
        let out_dir = dir.join("out");
        fs::create_dir_all(&out_dir).unwrap();

        let src_mp4 = dir.join("valid.mp4");
        assert!(run_hidden(
            &real_ff,
            &[
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=160x120:rate=15:duration=1",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1",
                "-c:v",
                "libx264",
                "-c:a",
                "aac",
                src_mp4.to_str().unwrap(),
            ],
        )
        .unwrap()
        .status
        .success());

        let missing_mp4 = dir.join("missing.mp4");
        let runner = JobRunnerState::default();
        let items = vec![
            ConvertJobInput {
                input_path: missing_mp4.to_string_lossy().into_owned(),
                output_stem: "missing_out".into(),
                output_dir: out_dir.to_string_lossy().into_owned(),
            },
            ConvertJobInput {
                input_path: src_mp4.to_string_lossy().into_owned(),
                output_stem: "valid_out".into(),
                output_dir: out_dir.to_string_lossy().into_owned(),
            },
        ];

        let outcome = run_convert_batch_inner(
            None,
            &runner,
            &ff.ffmpeg_path,
            &ff.ffprobe_path,
            &ff.encoders,
            items,
            "mkv",
            false,
            None,
        );

        assert_eq!(outcome.status, QueueJobStatus::Failed);
        assert_eq!(outcome.output_count, Some(1));
        let converted = PathBuf::from(outcome.output_path.as_deref().unwrap());
        assert!(converted.is_file());
        assert_eq!(outcome.item_results.len(), 2);
        assert_eq!(outcome.item_results[0].status, QueueItemStatus::Failed);
        assert!(outcome.item_results[0].error.is_some());
        assert_eq!(outcome.item_results[1].status, QueueItemStatus::Completed);
        assert_eq!(
            outcome.item_results[1].output_path.as_deref(),
            Some(converted.to_string_lossy().as_ref())
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rewrite_hw_h264_to_cpu_args_handles_nvenc_qsv_amf_and_target_bitrate() {
        let nvenc: Vec<String> = [
            "-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "23", "-b:v", "0",
            "-pix_fmt", "yuv420p",
        ]
        .iter()
        .map(|s| (*s).to_string())
        .collect();
        let (cpu_nv, name_nv) = rewrite_hw_h264_to_cpu_args(&nvenc).unwrap();
        assert_eq!(name_nv, "h264_nvenc");
        assert!(cpu_nv.windows(2).any(|w| w == ["-c:v", "libx264"]));
        assert!(cpu_nv.windows(2).any(|w| w == ["-crf", "23"]));
        assert!(!cpu_nv.iter().any(|a| a == "h264_nvenc" || a == "-cq"));

        let qsv_target: Vec<String> = [
            "-c:v", "h264_qsv", "-preset", "medium", "-b:v", "2400k", "-pix_fmt", "nv12",
        ]
        .iter()
        .map(|s| (*s).to_string())
        .collect();
        let (cpu_qsv, name_qsv) = rewrite_hw_h264_to_cpu_args(&qsv_target).unwrap();
        assert_eq!(name_qsv, "h264_qsv");
        assert!(cpu_qsv.windows(2).any(|w| w == ["-b:v", "2400k"]));
        assert!(cpu_qsv.windows(2).any(|w| w == ["-pix_fmt", "yuv420p"]));
        assert!(!cpu_qsv.iter().any(|a| a == "-crf"));

        let amf: Vec<String> = [
            "-c:v", "h264_amf", "-quality", "balanced", "-rc", "cqp", "-qp_i", "20", "-qp_p", "20",
        ]
        .iter()
        .map(|s| (*s).to_string())
        .collect();
        let (cpu_amf, name_amf) = rewrite_hw_h264_to_cpu_args(&amf).unwrap();
        assert_eq!(name_amf, "h264_amf");
        assert!(cpu_amf.windows(2).any(|w| w == ["-crf", "20"]));

        let already_cpu: Vec<String> = ["-c:v", "libx264", "-crf", "18"]
            .iter()
            .map(|s| (*s).to_string())
            .collect();
        assert!(rewrite_hw_h264_to_cpu_args(&already_cpu).is_none());
    }
}
