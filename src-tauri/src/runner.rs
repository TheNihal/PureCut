use crate::ffmpeg::{
    concat_copy_args, concat_list_text, copy_args, copy_problems, encode_args, probe_media,
    unique_path, validate_windows_stem, ProbedMedia, CREATE_NO_WINDOW,
};
use crate::tools::{
    build_attach_cover_args, build_prepend_opening_args, CoverInput,
};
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

#[derive(Debug, Clone, Deserialize)]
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

pub(crate) struct PlannedJob {
    pub label: String,
    pub args: Vec<String>,
    pub output_path: PathBuf,
    pub duration: Option<f64>,
}

pub(crate) fn run_ffmpeg_step(
    app: &tauri::AppHandle,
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

    emit_log(app, "cmd", format!("> ffmpeg {}", job.args.join(" ")));
    emit_progress(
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
            emit_log(app, "error", format!("Could not start FFmpeg: {e}"));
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

    let app_err = app.clone();
    let err_handle = stderr.map(|se| {
        std::thread::spawn(move || {
            let reader = BufReader::new(se);
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if !trimmed.is_empty() {
                    emit_log(&app_err, "error", trimmed.to_string());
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
                        emit_progress(app, "running", &job.label, scaled, None, None, None);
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

fn execute_planned_jobs(
    app: tauri::AppHandle,
    runner: Arc<JobRunnerState>,
    ffmpeg_exe: PathBuf,
    planned: Vec<PlannedJob>,
) {
    std::thread::spawn(move || {
        let mut failed = 0usize;
        let mut saved_outputs: Vec<String> = Vec::new();
        let total = planned.len().max(1);

        for (idx, job) in planned.into_iter().enumerate() {
            if runner.cancelled.load(Ordering::SeqCst) {
                break;
            }
            let base = ((idx * 100) / total) as i32;
            let span = (100 / total).max(1) as i32;
            if run_ffmpeg_step(&app, &runner, &ffmpeg_exe, &job, base, span) {
                let out_str = job.output_path.to_string_lossy().into_owned();
                emit_log(&app, "success", format!("Saved: {out_str}"));
                saved_outputs.push(out_str);
            } else if !runner.cancelled.load(Ordering::SeqCst) {
                failed += 1;
            }
        }

        let was_cancelled = runner.cancelled.load(Ordering::SeqCst);
        runner.running.store(false, Ordering::SeqCst);

        let count = saved_outputs.len();
        let first_output = saved_outputs.into_iter().next();

        if was_cancelled {
            emit_log(
                &app,
                "warn",
                "Cancelled by user; removed half-written output file.",
            );
            emit_progress(&app, "cancelled", "Cancelled", 0, None, None, None);
        } else if failed > 0 && first_output.is_none() {
            emit_progress(
                &app,
                "error",
                "Failed (see log)",
                0,
                None,
                None,
                Some("FFmpeg failed. Check the log drawer for details.".into()),
            );
        } else {
            let label = if failed > 0 {
                "Saved (some files failed)".to_string()
            } else if count > 1 {
                format!("Saved {count} files")
            } else {
                "Saved".to_string()
            };
            emit_progress(&app, "success", &label, 100, first_output, Some(count), None);
        }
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

pub(crate) fn emit_log(app: &tauri::AppHandle, level: &str, text: impl Into<String>) {
    let _ = app.emit(
        "job-log",
        JobLogEvent {
            level: level.to_string(),
            text: text.into(),
        },
    );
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

    let enc_set: HashSet<String> = encoders.into_iter().collect();
    let probe_exe = PathBuf::from(&ffprobe_path);
    let ffmpeg_exe = PathBuf::from(&ffmpeg_path);

    std::thread::spawn(move || {
        enum ConvertTask {
            Single(PlannedJob),
            EncodeThenAttach {
                encode_job: PlannedJob,
                final_out: PathBuf,
                cover: CoverInput,
                ext: String,
                temp_file: PathBuf,
                label: String,
                duration: Option<f64>,
            },
            SmartPrepend {
                intro_job: PlannedJob,
                intro_temp: PathBuf,
                concat_list_temp: PathBuf,
                src_path: String,
                main_info: ProbedMedia,
                final_out: PathBuf,
                cover: CoverInput,
                ext: String,
                name: String,
                duration: Option<f64>,
            },
        }

        let mut tasks: Vec<ConvertTask> = Vec::new();
        let mut taken: HashSet<String> = HashSet::new();
        let cover_container_ok = matches!(ext.as_str(), "mp4" | "mov" | "mkv");

        for (item_idx, item) in items.into_iter().enumerate() {
            if runner.cancelled.load(Ordering::SeqCst) {
                break;
            }
            let src_path = Path::new(&item.input_path);
            let name = src_path
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| item.input_path.clone());

            let info = match probe_media(&probe_exe, src_path) {
                Ok(i) => i,
                Err(err) => {
                    emit_log(&app, "warn", format!("Skipped {name}: {err}"));
                    continue;
                }
            };

            let has_video = info.streams.iter().any(|s| s.codec_type == "video");
            let active_cover = cover.as_ref().filter(|_| has_video && cover_container_ok);

            if !reencode && !matches!(active_cover.map(|c| c.mode.as_str()), Some("prepend")) {
                let problems = copy_problems(&info, &ext);
                if !problems.is_empty() {
                    emit_log(
                        &app,
                        "warn",
                        format!(
                            "Skipped {name}: {} can't be copied into {}. Choose Re-encode or MKV.",
                            problems.join(", "),
                            ext.to_uppercase()
                        ),
                    );
                    continue;
                }
            }

            if ext == "mp3" && !info.streams.iter().any(|s| s.codec_type == "audio") {
                emit_log(&app, "warn", format!("Skipped {name}: no audio track"));
                continue;
            }

            if let Err(err) = validate_windows_stem(&item.output_stem) {
                emit_log(&app, "warn", format!("Skipped {name}: {err}"));
                continue;
            }

            let target_folder = if item.output_dir.trim().is_empty() {
                src_path.parent().unwrap_or_else(|| Path::new("."))
            } else {
                Path::new(&item.output_dir)
            };
            if let Err(e) = fs::create_dir_all(target_folder) {
                emit_log(
                    &app,
                    "error",
                    format!("Skipped {name}: cannot access output folder: {e}"),
                );
                continue;
            }

            let out_path = unique_path(target_folder, &item.output_stem, &ext, &taken);
            taken.insert(out_path.to_string_lossy().to_ascii_lowercase());

            if let Some(cov) = active_cover {
                if cov.mode == "prepend" {
                    // Use filter_complex concat directly so duration and audio stay accurate
                    // without concat-demuxer timebase mismatches.
                    match build_prepend_opening_args(
                        &info,
                        &item.input_path,
                        &cov.image_path,
                        cov.duration_sec,
                        &ext,
                        &enc_set,
                    ) {
                        Ok(args) => {
                            tasks.push(ConvertTask::Single(PlannedJob {
                                label: format!("Converting + thumbnail: {name}"),
                                args,
                                output_path: out_path,
                                duration: info.duration.map(|d| d + cov.duration_sec),
                            }));
                        }
                        Err(e) => emit_log(&app, "error", format!("Skipped {name}: {e}")),
                    }
                    continue;
                }

                if cov.mode == "attach" && !reencode {
                    match build_attach_cover_args(&info, &item.input_path, &cov.image_path, &ext) {
                        Ok(args) => {
                            tasks.push(ConvertTask::Single(PlannedJob {
                                label: format!("Converting + cover art: {name}"),
                                args,
                                output_path: out_path,
                                duration: info.duration,
                            }));
                        }
                        Err(e) => emit_log(&app, "error", format!("Skipped {name}: {e}")),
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
                    args.extend(encode_args(&ext, &enc_set));
                    tasks.push(ConvertTask::EncodeThenAttach {
                        encode_job: PlannedJob {
                            label: format!("Re-encoding {name}"),
                            args,
                            output_path: temp_file.clone(),
                            duration: info.duration,
                        },
                        final_out: out_path,
                        cover: cov.clone(),
                        ext: ext.clone(),
                        temp_file,
                        label: format!("Attaching cover to {name}"),
                        duration: info.duration,
                    });
                    continue;
                }
            }

            let mut args = vec!["-i".to_string(), item.input_path.clone()];
            if reencode {
                args.extend(encode_args(&ext, &enc_set));
            } else {
                args.extend(copy_args(&info, &ext));
            }

            tasks.push(ConvertTask::Single(PlannedJob {
                label: format!("Converting {name}"),
                args,
                output_path: out_path,
                duration: info.duration,
            }));
        }

        if tasks.is_empty() {
            runner.running.store(false, Ordering::SeqCst);
            emit_progress(
                &app,
                "error",
                "Nothing converted",
                0,
                None,
                None,
                Some("No files could be converted with these settings. See FFmpeg log.".into()),
            );
            return;
        }

        let mut failed = 0usize;
        let mut saved_outputs: Vec<String> = Vec::new();
        let total = tasks.len().max(1);

        for (idx, task) in tasks.into_iter().enumerate() {
            if runner.cancelled.load(Ordering::SeqCst) {
                break;
            }
            let base = ((idx * 100) / total) as i32;
            let span = (100 / total).max(1) as i32;
            match task {
                ConvertTask::Single(job) => {
                    if run_ffmpeg_step(&app, &runner, &ffmpeg_exe, &job, base, span) {
                        let out_str = job.output_path.to_string_lossy().into_owned();
                        emit_log(&app, "success", format!("Saved: {out_str}"));
                        saved_outputs.push(out_str);
                    } else if !runner.cancelled.load(Ordering::SeqCst) {
                        failed += 1;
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
                    let ok1 = run_ffmpeg_step(&app, &runner, &ffmpeg_exe, &encode_job, base, s1_span);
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
                                    &app,
                                    &runner,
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
                        emit_log(&app, "success", format!("Saved: {out_str}"));
                        saved_outputs.push(out_str);
                    } else {
                        let _ = fs::remove_file(&final_out);
                        if !runner.cancelled.load(Ordering::SeqCst) {
                            failed += 1;
                        }
                    }
                }
                ConvertTask::SmartPrepend {
                    intro_job,
                    intro_temp,
                    concat_list_temp,
                    src_path,
                    main_info,
                    final_out,
                    cover: cov,
                    ext: job_ext,
                    name,
                    duration,
                } => {
                    let s1_span = (span / 3).max(1);
                    let s2_span = (span - s1_span).max(1);
                    let intro_ok = run_ffmpeg_step(&app, &runner, &ffmpeg_exe, &intro_job, base, s1_span);
                    let mut final_ok = false;

                    if intro_ok && !runner.cancelled.load(Ordering::SeqCst) {
                        let body = concat_list_text(&[
                            intro_temp.to_string_lossy().into_owned(),
                            src_path.clone(),
                        ]);
                        if fs::write(&concat_list_temp, body).is_ok() {
                            let has_mov_text = main_info
                                .streams
                                .iter()
                                .any(|s| s.codec_name == "mov_text");
                            let mut concat_args = vec![
                                "-f".to_string(),
                                "concat".to_string(),
                                "-safe".to_string(),
                                "0".to_string(),
                                "-i".to_string(),
                                concat_list_temp.to_string_lossy().into_owned(),
                            ];
                            concat_args.extend(concat_copy_args(&job_ext, has_mov_text));
                            let concat_job = PlannedJob {
                                label: format!("Smart joining opening image: {name}"),
                                args: concat_args,
                                output_path: final_out.clone(),
                                duration,
                            };
                            final_ok = run_ffmpeg_step(
                                &app,
                                &runner,
                                &ffmpeg_exe,
                                &concat_job,
                                base + s1_span,
                                s2_span,
                            );
                        }
                    }

                    let _ = fs::remove_file(&intro_temp);
                    let _ = fs::remove_file(&concat_list_temp);

                    if !final_ok && !runner.cancelled.load(Ordering::SeqCst) {
                        emit_log(
                            &app,
                            "warn",
                            format!(
                                "Smart opening-image join failed for {name}; falling back to full re-encode."
                            ),
                        );
                        if let Ok(fallback_args) = build_prepend_opening_args(
                            &main_info,
                            &src_path,
                            &cov.image_path,
                            cov.duration_sec,
                            &job_ext,
                            &enc_set,
                        ) {
                            let fb_job = PlannedJob {
                                label: format!("Re-encoding + opening image: {name}"),
                                args: fallback_args,
                                output_path: final_out.clone(),
                                duration,
                            };
                            final_ok = run_ffmpeg_step(&app, &runner, &ffmpeg_exe, &fb_job, base, span);
                        }
                    }

                    if final_ok {
                        let out_str = final_out.to_string_lossy().into_owned();
                        emit_log(&app, "success", format!("Saved: {out_str}"));
                        saved_outputs.push(out_str);
                    } else {
                        let _ = fs::remove_file(&final_out);
                        if !runner.cancelled.load(Ordering::SeqCst) {
                            failed += 1;
                        }
                    }
                }
            }
        }

        let was_cancelled = runner.cancelled.load(Ordering::SeqCst);
        runner.running.store(false, Ordering::SeqCst);

        let count = saved_outputs.len();
        let first_output = saved_outputs.into_iter().next();

        if was_cancelled {
            emit_log(
                &app,
                "warn",
                "Cancelled by user; removed half-written output file.",
            );
            emit_progress(&app, "cancelled", "Cancelled", 0, None, None, None);
        } else if failed > 0 && first_output.is_none() {
            emit_progress(
                &app,
                "error",
                "Failed (see log)",
                0,
                None,
                None,
                Some("FFmpeg failed. Check the log drawer for details.".into()),
            );
        } else {
            let label = if failed > 0 {
                "Saved (some files failed)".to_string()
            } else if count > 1 {
                format!("Saved {count} files")
            } else {
                "Saved".to_string()
            };
            emit_progress(&app, "success", &label, 100, first_output, Some(count), None);
        }
    });

    Ok(())
}
