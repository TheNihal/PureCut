use crate::ffmpeg::{
    concat_copy_args, concat_list_text, copy_args, copy_problems, encode_args,
    extract_thumbnail_data_url, parse_ffprobe_json, probe_media, resolve_target_folder,
    run_hidden, unique_path, validate_windows_stem, ProbedMedia, CREATE_NO_WINDOW,
};
use crate::persistence::QueueJobStatus;
use crate::runner::{
    emit_legacy_outcome_progress, emit_log_opt, execute_planned_jobs_inner, finalize_batch_outcome,
    run_ffmpeg_step, run_single_job, JobRunnerState, PlannedJob, SyncJobOutcome,
};
use crate::tools::{build_attach_cover_args, build_prepend_opening_args, CoverInput};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::Emitter;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

pub struct TempWorkspace {
    pub dir: PathBuf,
    counter: AtomicU64,
}

impl TempWorkspace {
    pub fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("videotool_{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        Self {
            dir,
            counter: AtomicU64::new(0),
        }
    }

    pub fn next_path(&self, prefix: &str, ext: &str) -> PathBuf {
        let _ = fs::create_dir_all(&self.dir);
        let n = self.counter.fetch_add(1, Ordering::SeqCst) + 1;
        self.dir.join(format!("{prefix}{n}.{ext}"))
    }

    pub fn cleanup(&self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

pub struct TrimPrepState {
    generation: AtomicU64,
    active_cancel: Mutex<Option<Arc<AtomicBool>>>,
}

impl Default for TrimPrepState {
    fn default() -> Self {
        Self {
            generation: AtomicU64::new(0),
            active_cancel: Mutex::new(None),
        }
    }
}

impl TrimPrepState {
    pub fn next_generation(&self) -> (u64, Arc<AtomicBool>) {
        if let Ok(mut guard) = self.active_cancel.lock() {
            if let Some(prev) = guard.take() {
                prev.store(true, Ordering::SeqCst);
            }
            let flag = Arc::new(AtomicBool::new(false));
            *guard = Some(flag.clone());
            let gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
            return (gen, flag);
        }
        let gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        (gen, Arc::new(AtomicBool::new(false)))
    }

    pub fn cancel_all(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut guard) = self.active_cancel.lock() {
            if let Some(prev) = guard.take() {
                prev.store(true, Ordering::SeqCst);
            }
        }
    }

    pub fn is_current(&self, gen: u64, flag: &AtomicBool) -> bool {
        !flag.load(Ordering::SeqCst) && self.generation.load(Ordering::SeqCst) == gen
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimStatusEvent {
    pub generation: u64,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimReadyEvent {
    pub generation: u64,
    pub original: ProbedMedia,
    pub working: ProbedMedia,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimKeyframesEvent {
    pub generation: u64,
    pub keyframes: Vec<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimPreviewEvent {
    pub generation: u64,
    pub preview_path: String,
    pub mode: String, // "direct" | "remux" | "proxy"
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimThumbnailsEvent {
    pub generation: u64,
    pub thumbnails: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimWaveformEvent {
    pub generation: u64,
    pub peaks: Vec<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimErrorEvent {
    pub generation: u64,
    pub message: String,
}

pub fn trim_args(
    info: &ProbedMedia,
    src_path: &str,
    start: f64,
    end: f64,
    ext: &str,
    encoders: &HashSet<String>,
    exact: bool,
) -> Vec<String> {
    let mut args = Vec::new();
    if start > 0.0 {
        args.push("-ss".to_string());
        args.push(format!("{start:.3}"));
    }
    args.push("-i".to_string());
    args.push(src_path.to_string());
    args.push("-t".to_string());
    args.push(format!("{:.3}", (end - start).max(0.0)));
    if exact {
        let has_video = info.streams.iter().any(|s| s.codec_type == "video");
        if has_video || ext == "mp3" {
            args.extend(encode_args(ext, encoders));
        } else {
            args.extend(["-map".to_string(), "0:a?".to_string()]);
            let a_codec = if ext == "webm" { "libopus" } else { "aac" };
            let chosen = if ext == "webm" && !encoders.contains("libopus") {
                "libvorbis"
            } else {
                a_codec
            };
            args.extend(["-c:a".to_string(), chosen.to_string(), "-b:a".to_string(), "192k".to_string()]);
            if ext == "mp4" || ext == "mov" {
                args.extend(["-movflags".to_string(), "+faststart".to_string()]);
            }
        }
    } else {
        args.extend(copy_args(info, ext));
        args.push("-avoid_negative_ts".to_string());
        args.push("make_zero".to_string());
    }
    args
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrimSegmentInput {
    pub start: f64,
    pub end: f64,
}

pub fn build_merged_concat_args(
    concat_list_path: &Path,
    working: &ProbedMedia,
    ext: &str,
) -> Vec<String> {
    let mut args = vec![
        "-f".to_string(),
        "concat".to_string(),
        "-safe".to_string(),
        "0".to_string(),
        "-i".to_string(),
        concat_list_path.to_string_lossy().into_owned(),
    ];
    let has_mov_text = working.streams.iter().any(|s| s.codec_name == "mov_text");
    args.extend(concat_copy_args(ext, has_mov_text));
    args
}

pub fn parse_keyframes_csv(stdout: &str, start_time: f64) -> Vec<f64> {
    let mut times = Vec::new();
    for line in stdout.lines() {
        let mut parts = line.split(',');
        let Some(t_str) = parts.next() else {
            continue;
        };
        let Some(flags) = parts.next() else {
            continue;
        };
        if flags.contains('K') {
            if let Ok(t) = t_str.trim().parse::<f64>() {
                if t.is_finite() {
                    times.push((t - start_time).max(0.0));
                }
            }
        }
    }
    times.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    times
}

#[derive(Debug, PartialEq, Eq)]
pub enum PreviewPlan {
    Direct,
    Remux(&'static str), // "mp4" or "webm"
    Proxy,
}

pub fn choose_preview_plan(working: &ProbedMedia) -> PreviewPlan {
    let v = working.streams.iter().find(|s| s.codec_type == "video");
    let a = working.streams.iter().find(|s| s.codec_type == "audio");

    let Some(video) = v else {
        // Audio-only file
        if let Some(audio) = a {
            let ext = working.ext.as_str();
            if matches!(ext, "mp3" | "mp4" | "m4a" | "webm")
                && matches!(audio.codec_name.as_str(), "mp3" | "aac" | "opus" | "vorbis")
            {
                return PreviewPlan::Direct;
            }
            if matches!(audio.codec_name.as_str(), "aac" | "mp3") {
                return PreviewPlan::Remux("mp4");
            }
            if matches!(audio.codec_name.as_str(), "opus" | "vorbis") {
                return PreviewPlan::Remux("webm");
            }
        }
        return PreviewPlan::Proxy;
    };

    let vc = video.codec_name.as_str();
    let ac = a.map(|s| s.codec_name.as_str());
    let ext = working.ext.as_str();

    let mp4_video = vc == "h264";
    let mp4_audio = ac.map_or(true, |c| matches!(c, "aac" | "mp3"));
    if mp4_video && mp4_audio {
        if matches!(ext, "mp4" | "m4v") {
            return PreviewPlan::Direct;
        }
        return PreviewPlan::Remux("mp4");
    }

    let webm_video = matches!(vc, "vp8" | "vp9" | "av1");
    let webm_audio = ac.map_or(true, |c| matches!(c, "opus" | "vorbis"));
    if webm_video && webm_audio {
        if ext == "webm" && !working.needs_remux {
            return PreviewPlan::Direct;
        }
        return PreviewPlan::Remux("webm");
    }

    PreviewPlan::Proxy
}

pub fn compute_waveform_peaks_from_pcm(bytes: &[u8], buckets: usize) -> Vec<f64> {
    if bytes.len() < 2 || buckets == 0 {
        return Vec::new();
    }
    let sample_count = bytes.len() / 2;
    let bucket_count = buckets.min(sample_count).max(1);
    let mut peaks = vec![0.0_f64; bucket_count];
    for (idx, chunk) in bytes.chunks_exact(2).enumerate() {
        let sample = i16::from_le_bytes([chunk[0], chunk[1]]) as f64;
        let amp = (sample.abs() / 32768.0).min(1.0);
        let b = (idx * bucket_count) / sample_count;
        if amp > peaks[b] {
            peaks[b] = amp;
        }
    }
    let max_peak = peaks.iter().copied().fold(0.0_f64, f64::max);
    if max_peak > 0.01 {
        for p in &mut peaks {
            *p = (*p / max_peak).clamp(0.0, 1.0);
        }
    }
    peaks
}

pub fn build_lowres_proxy(
    ffmpeg_exe: &Path,
    working: &ProbedMedia,
    proxy_out: &Path,
    encoders: &HashSet<String>,
) -> Result<(), String> {
    let has_video = working.streams.iter().any(|s| s.codec_type == "video");
    let has_audio = working.streams.iter().any(|s| s.codec_type == "audio");
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-nostdin".into(),
        "-y".into(),
        "-loglevel".into(),
        "error".into(),
        "-i".into(),
        working.path.clone(),
    ];

    if has_video {
        let v_enc = if encoders.contains("libx264") {
            "libx264"
        } else if encoders.contains("libopenh264") {
            "libopenh264"
        } else if encoders.contains("h264_mf") {
            "h264_mf"
        } else {
            "mpeg4"
        };
        args.extend([
            "-map".into(),
            "0:V:0".into(),
            "-vf".into(),
            "scale=min(960\\,trunc(iw/2)*2):-2,format=yuv420p".into(),
            "-c:v".into(),
            v_enc.into(),
        ]);
        if v_enc == "libx264" {
            args.extend(["-preset".into(), "ultrafast".into(), "-crf".into(), "28".into()]);
        } else {
            args.extend(["-b:v".into(), "2M".into()]);
        }
    }
    if has_audio {
        args.extend(["-map".into(), "0:a:0".into(), "-c:a".into(), "aac".into(), "-b:a".into(), "128k".into()]);
    }
    args.extend(["-movflags".into(), "+faststart".into()]);
    args.push(proxy_out.to_string_lossy().into_owned());

    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = run_hidden(ffmpeg_exe, &refs).map_err(|e| format!("Failed to build preview proxy: {e}"))?;
    if !out.status.success() {
        let _ = fs::remove_file(proxy_out);
        let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if msg.is_empty() {
            "Could not build preview proxy".into()
        } else {
            msg
        });
    }
    Ok(())
}

pub fn start_prepare_trim(
    app: tauri::AppHandle,
    prep_state: Arc<TrimPrepState>,
    temp_ws: Arc<TempWorkspace>,
    ffmpeg_path: String,
    ffprobe_path: String,
    encoders: Vec<String>,
    file_path: String,
) -> u64 {
    let (gen, cancel_flag) = prep_state.next_generation();
    let enc_set: HashSet<String> = encoders.into_iter().collect();

    std::thread::spawn(move || {
        let ffmpeg_exe = PathBuf::from(&ffmpeg_path);
        let ffprobe_exe = PathBuf::from(&ffprobe_path);
        let src_path = PathBuf::from(&file_path);

        let _ = app.emit(
            "trim-prep-status",
            TrimStatusEvent {
                generation: gen,
                status: "Reading media info…".into(),
            },
        );

        let original = match probe_media(&ffprobe_exe, &src_path) {
            Ok(info) => info,
            Err(err) => {
                if prep_state.is_current(gen, &cancel_flag) {
                    let _ = app.emit(
                        "trim-prep-error",
                        TrimErrorEvent {
                            generation: gen,
                            message: err,
                        },
                    );
                }
                return;
            }
        };

        if !prep_state.is_current(gen, &cancel_flag) {
            return;
        }

        // Remux WebM or durationless screen recordings into temporary lossless MKV before trimming
        let working = if original.needs_remux {
            let _ = app.emit(
                "trim-prep-status",
                TrimStatusEvent {
                    generation: gen,
                    status: "Preparing lossless MKV working copy…".into(),
                },
            );
            let remux_mkv = temp_ws.next_path("trim_work_", "mkv");
            let mut args = vec![
                "-hide_banner".to_string(),
                "-nostdin".to_string(),
                "-y".to_string(),
                "-loglevel".to_string(),
                "error".to_string(),
                "-i".to_string(),
                original.path.clone(),
            ];
            args.extend(copy_args(&original, "mkv"));
            args.push(remux_mkv.to_string_lossy().into_owned());
            let refs: Vec<&str> = args.iter().map(String::as_str).collect();
            let res = run_hidden(&ffmpeg_exe, &refs);
            match res {
                Ok(out) if out.status.success() => match probe_media(&ffprobe_exe, &remux_mkv) {
                    Ok(fixed) => fixed,
                    Err(e) => {
                        let _ = fs::remove_file(&remux_mkv);
                        if prep_state.is_current(gen, &cancel_flag) {
                            let _ = app.emit(
                                "trim-prep-error",
                                TrimErrorEvent {
                                    generation: gen,
                                    message: format!("Prepared file unreadable: {e}"),
                                },
                            );
                        }
                        return;
                    }
                },
                Ok(out) => {
                    let _ = fs::remove_file(&remux_mkv);
                    let err_msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    if prep_state.is_current(gen, &cancel_flag) {
                        let _ = app.emit(
                            "trim-prep-error",
                            TrimErrorEvent {
                                generation: gen,
                                message: if err_msg.is_empty() {
                                    "Could not remux video for trimming".into()
                                } else {
                                    err_msg
                                },
                            },
                        );
                    }
                    return;
                }
                Err(e) => {
                    let _ = fs::remove_file(&remux_mkv);
                    if prep_state.is_current(gen, &cancel_flag) {
                        let _ = app.emit(
                            "trim-prep-error",
                            TrimErrorEvent {
                                generation: gen,
                                message: format!("Could not start FFmpeg: {e}"),
                            },
                        );
                    }
                    return;
                }
            }
        } else {
            original.clone()
        };

        if !prep_state.is_current(gen, &cancel_flag) {
            return;
        }

        let _ = app.emit(
            "trim-ready",
            TrimReadyEvent {
                generation: gen,
                original: original.clone(),
                working: working.clone(),
            },
        );

        // 1. Keyframe scan (spawned concurrently so preview doesn't block)
        let app_kf = app.clone();
        let prep_kf = prep_state.clone();
        let cancel_kf = cancel_flag.clone();
        let fp_kf = ffprobe_exe.clone();
        let work_kf = working.clone();
        std::thread::spawn(move || {
            if !work_kf.streams.iter().any(|s| s.codec_type == "video") {
                let _ = app_kf.emit(
                    "trim-keyframes",
                    TrimKeyframesEvent {
                        generation: gen,
                        keyframes: Vec::new(),
                    },
                );
                return;
            }
            let mut cmd = Command::new(&fp_kf);
            cmd.args([
                "-v",
                "error",
                "-select_streams",
                "V:0",
                "-show_entries",
                "packet=pts_time,flags",
                "-of",
                "csv=p=0",
                &work_kf.path,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
            #[cfg(target_os = "windows")]
            cmd.creation_flags(CREATE_NO_WINDOW);

            if let Ok(out) = cmd.output() {
                if prep_kf.is_current(gen, &cancel_kf) {
                    let text = String::from_utf8_lossy(&out.stdout);
                    let keyframes = parse_keyframes_csv(&text, work_kf.start_time);
                    let _ = app_kf.emit(
                        "trim-keyframes",
                        TrimKeyframesEvent {
                            generation: gen,
                            keyframes,
                        },
                    );
                }
            }
        });

        // 2. Thumbnail filmstrip generation (10 frames across duration)
        let app_th = app.clone();
        let prep_th = prep_state.clone();
        let cancel_th = cancel_flag.clone();
        let ff_th = ffmpeg_exe.clone();
        let work_th = working.clone();
        std::thread::spawn(move || {
            let has_video = work_th.streams.iter().any(|s| s.codec_type == "video");
            let dur = work_th.duration.unwrap_or(0.0);
            if !has_video || dur <= 0.05 {
                return;
            }
            let count = 10usize;
            let mut thumbs = Vec::with_capacity(count);
            for i in 0..count {
                if !prep_th.is_current(gen, &cancel_th) {
                    return;
                }
                let t = (dur / (count as f64 + 0.5)) * (i as f64 + 0.35);
                if let Some(data_url) = extract_thumbnail_data_url(&ff_th, &work_th.path, t) {
                    thumbs.push(data_url);
                }
            }
            if prep_th.is_current(gen, &cancel_th) && !thumbs.is_empty() {
                let _ = app_th.emit(
                    "trim-thumbnails",
                    TrimThumbnailsEvent {
                        generation: gen,
                        thumbnails: thumbs,
                    },
                );
            }
        });

        // 2b. Audio waveform extraction (160 downsampled peak buckets)
        if working.streams.iter().any(|s| s.codec_type == "audio") {
            let app_wf = app.clone();
            let prep_wf = prep_state.clone();
            let cancel_wf = cancel_flag.clone();
            let ff_wf = ffmpeg_exe.clone();
            let work_path = working.path.clone();
            std::thread::spawn(move || {
                if !prep_wf.is_current(gen, &cancel_wf) {
                    return;
                }
                let out = run_hidden(
                    &ff_wf,
                    &[
                        "-hide_banner",
                        "-nostdin",
                        "-loglevel",
                        "error",
                        "-i",
                        &work_path,
                        "-vn",
                        "-ac",
                        "1",
                        "-ar",
                        "2000",
                        "-f",
                        "s16le",
                        "pipe:1",
                    ],
                );
                if let Ok(res) = out {
                    if res.status.success() && prep_wf.is_current(gen, &cancel_wf) {
                        let peaks = compute_waveform_peaks_from_pcm(&res.stdout, 160);
                        if !peaks.is_empty() {
                            let _ = app_wf.emit(
                                "trim-waveform",
                                TrimWaveformEvent {
                                    generation: gen,
                                    peaks,
                                },
                            );
                        }
                    }
                }
            });
        }

        // 3. Playable WebView preview (direct -> lossless remux -> low-res H.264 proxy)
        if !prep_state.is_current(gen, &cancel_flag) {
            return;
        }
        match choose_preview_plan(&working) {
            PreviewPlan::Direct => {
                let _ = app.emit(
                    "trim-preview-ready",
                    TrimPreviewEvent {
                        generation: gen,
                        preview_path: working.path.clone(),
                        mode: "direct".into(),
                    },
                );
            }
            PreviewPlan::Remux(target_ext) => {
                let _ = app.emit(
                    "trim-prep-status",
                    TrimStatusEvent {
                        generation: gen,
                        status: format!("Remuxing preview ({})…", target_ext.to_uppercase()),
                    },
                );
                let remux_out = temp_ws.next_path("trim_preview_", target_ext);
                let mut args = vec![
                    "-hide_banner".to_string(),
                    "-nostdin".to_string(),
                    "-y".to_string(),
                    "-loglevel".to_string(),
                    "error".to_string(),
                    "-i".to_string(),
                    working.path.clone(),
                ];
                args.extend(copy_args(&working, target_ext));
                args.push(remux_out.to_string_lossy().into_owned());
                let refs: Vec<&str> = args.iter().map(String::as_str).collect();
                let ok = run_hidden(&ffmpeg_exe, &refs)
                    .map(|o| o.status.success())
                    .unwrap_or(false);

                if !prep_state.is_current(gen, &cancel_flag) {
                    let _ = fs::remove_file(&remux_out);
                    return;
                }
                if ok && remux_out.is_file() {
                    let _ = app.emit(
                        "trim-preview-ready",
                        TrimPreviewEvent {
                            generation: gen,
                            preview_path: remux_out.to_string_lossy().into_owned(),
                            mode: "remux".into(),
                        },
                    );
                } else {
                    let _ = fs::remove_file(&remux_out);
                    // Fallback to low-res H.264 proxy if remux failed
                    let _ = app.emit(
                        "trim-prep-status",
                        TrimStatusEvent {
                            generation: gen,
                            status: "Building low-res H.264 preview proxy…".into(),
                        },
                    );
                    let proxy_out = temp_ws.next_path("trim_proxy_", "mp4");
                    if build_lowres_proxy(&ffmpeg_exe, &working, &proxy_out, &enc_set).is_ok()
                        && prep_state.is_current(gen, &cancel_flag)
                    {
                        let _ = app.emit(
                            "trim-preview-ready",
                            TrimPreviewEvent {
                                generation: gen,
                                preview_path: proxy_out.to_string_lossy().into_owned(),
                                mode: "proxy".into(),
                            },
                        );
                    }
                }
            }
            PreviewPlan::Proxy => {
                let _ = app.emit(
                    "trim-prep-status",
                    TrimStatusEvent {
                        generation: gen,
                        status: "Building low-res H.264 preview proxy…".into(),
                    },
                );
                let proxy_out = temp_ws.next_path("trim_proxy_", "mp4");
                match build_lowres_proxy(&ffmpeg_exe, &working, &proxy_out, &enc_set) {
                    Ok(()) if prep_state.is_current(gen, &cancel_flag) => {
                        let _ = app.emit(
                            "trim-preview-ready",
                            TrimPreviewEvent {
                                generation: gen,
                                preview_path: proxy_out.to_string_lossy().into_owned(),
                                mode: "proxy".into(),
                            },
                        );
                    }
                    Ok(()) => {
                        let _ = fs::remove_file(&proxy_out);
                    }
                    Err(e) => {
                        if prep_state.is_current(gen, &cancel_flag) {
                            let _ = app.emit(
                                "trim-prep-error",
                                TrimErrorEvent {
                                    generation: gen,
                                    message: e,
                                },
                            );
                        }
                    }
                }
            }
        }
    });

    gen
}

fn sanitize_segments(
    working: &ProbedMedia,
    segments: &[TrimSegmentInput],
) -> Result<Vec<(f64, f64)>, String> {
    if segments.is_empty() {
        return Err("Keep at least one segment to export.".into());
    }
    let mut cleaned = Vec::with_capacity(segments.len());
    for seg in segments {
        if !seg.start.is_finite() || !seg.end.is_finite() || seg.end <= seg.start + 0.01 {
            return Err("Each kept segment must have end time after start time.".into());
        }
        let s = seg.start.max(0.0);
        let mut e = seg.end;
        if let Some(dur) = working.duration {
            if s >= dur {
                return Err("A segment starts past the end of the video.".into());
            }
            e = e.min(dur);
        }
        if e <= s + 0.01 {
            return Err("Segment duration is too short to export.".into());
        }
        cleaned.push((s, e));
    }
    cleaned.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    Ok(cleaned)
}

pub fn run_trim_export(
    app: tauri::AppHandle,
    runner: Arc<JobRunnerState>,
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
    validate_windows_stem(&output_stem)?;
    let cleaned = sanitize_segments(&working, &[TrimSegmentInput { start, end }])?;
    let (s, final_end) = cleaned[0];

    if !exact {
        let problems = copy_problems(&working, &ext);
        if !problems.is_empty() {
            return Err(format!(
                "{} can't be copied into {}. Choose MKV, or tick Frame-accurate to re-encode.",
                problems.join(", "),
                ext.to_uppercase()
            ));
        }
    }

    let target_folder = resolve_target_folder(&original_path, &output_dir)?;
    let out_path = unique_path(&target_folder, &output_stem, &ext, &HashSet::new());
    let enc_set: HashSet<String> = encoders.into_iter().collect();
    let args = trim_args(
        &working,
        &working.path,
        s,
        final_end,
        &ext,
        &enc_set,
        exact,
    );

    run_single_job(
        app,
        runner,
        ffmpeg_path,
        "Trimming".into(),
        args,
        out_path,
        Some((final_end - s).max(0.01)),
    )
}

struct PreparedTrimSegments {
    cleaned: Vec<(f64, f64)>,
    target_folder: PathBuf,
    active_cover: Option<CoverInput>,
}

#[allow(clippy::too_many_arguments)]
fn prepare_trim_segments_plan(
    working: &ProbedMedia,
    segments: &[TrimSegmentInput],
    ext: &str,
    exact: bool,
    output_stem: &str,
    original_path: &str,
    output_dir: &str,
    cover: Option<CoverInput>,
) -> Result<PreparedTrimSegments, String> {
    validate_windows_stem(output_stem)?;
    let cleaned = sanitize_segments(working, segments)?;

    let active_cover = if let Some(cov) = cover {
        let has_video = working.streams.iter().any(|s| s.codec_type == "video");
        if !has_video {
            return Err("Cover or opening image requires a video stream.".into());
        }
        if !Path::new(&cov.image_path).is_file() {
            return Err("Selected cover image file was not found on disk.".into());
        }
        if cov.mode == "attach" && !matches!(ext, "mkv" | "mp4" | "mov") {
            return Err(format!(
                "Lossless cover thumbnail attachment is supported in MKV, MP4, and MOV (not {}).",
                ext.to_uppercase()
            ));
        }
        Some(cov)
    } else {
        None
    };

    if !exact {
        let problems = copy_problems(working, ext);
        if !problems.is_empty() {
            return Err(format!(
                "{} can't be copied into {}. Choose MKV, or tick Frame-accurate to re-encode.",
                problems.join(", "),
                ext.to_uppercase()
            ));
        }
    }

    let target_folder = resolve_target_folder(original_path, output_dir)?;
    Ok(PreparedTrimSegments {
        cleaned,
        target_folder,
        active_cover,
    })
}

pub(crate) fn build_portable_working_media(
    app: Option<&tauri::AppHandle>,
    runner: &JobRunnerState,
    temp_ws: &TempWorkspace,
    ffmpeg_exe: &Path,
    ffprobe_exe: &Path,
    original_path: &str,
) -> Result<(ProbedMedia, Option<PathBuf>), String> {
    if !Path::new(original_path).is_file() {
        return Err("Source media file was not found on disk.".into());
    }
    let original = probe_media(ffprobe_exe, Path::new(original_path))?;
    if !original.needs_remux {
        return Ok((original, None));
    }

    emit_log_opt(
        app,
        "info",
        format!("Preparing lossless MKV working copy for {}…", original.file_name),
    );
    let remux_mkv = temp_ws.next_path("trim_work_", "mkv");
    let mut r_args = vec!["-i".to_string(), original.path.clone()];
    r_args.extend(copy_args(&original, "mkv"));
    let remux_job = PlannedJob {
        label: format!("Preparing {}", original.file_name),
        args: r_args,
        output_path: remux_mkv.clone(),
        duration: original.duration,
    };

    if !run_ffmpeg_step(app, runner, ffmpeg_exe, &remux_job, 0, 10) {
        let _ = fs::remove_file(&remux_mkv);
        return Err("Could not remux video for trimming".into());
    }

    match probe_media(ffprobe_exe, &remux_mkv) {
        Ok(fixed) => Ok((fixed, Some(remux_mkv))),
        Err(e) => {
            let _ = fs::remove_file(&remux_mkv);
            Err(format!("Prepared file unreadable: {e}"))
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn execute_trim_segments_inner(
    app: Option<&tauri::AppHandle>,
    runner: &JobRunnerState,
    temp_ws: &TempWorkspace,
    ffmpeg_exe: &Path,
    ffprobe_exe: &Path,
    enc_set: &HashSet<String>,
    working: &ProbedMedia,
    plan: PreparedTrimSegments,
    merge: bool,
    ext: &str,
    exact: bool,
    output_stem: &str,
) -> SyncJobOutcome {
    let PreparedTrimSegments {
        cleaned,
        target_folder,
        active_cover,
    } = plan;

    if cleaned.len() == 1 && active_cover.is_none() {
        let (s, e) = cleaned[0];
        let out_path = unique_path(&target_folder, output_stem, ext, &HashSet::new());
        let args = trim_args(working, &working.path, s, e, ext, enc_set, exact);
        return execute_planned_jobs_inner(
            app,
            runner,
            ffmpeg_exe,
            vec![PlannedJob {
                label: "Trimming".into(),
                args,
                output_path: out_path,
                duration: Some((e - s).max(0.01)),
            }],
        );
    }

    if !merge && cleaned.len() > 1 {
        if let Some(cov) = active_cover {
            let mut taken = HashSet::new();
            let mut saved_outputs: Vec<String> = Vec::new();
            let mut failed = 0usize;
            let total = cleaned.len();

            for (idx, (s, e)) in cleaned.into_iter().enumerate() {
                if runner.cancelled.load(Ordering::SeqCst) {
                    break;
                }
                let part_stem = format!("{output_stem}_part{}", idx + 1);
                let final_part = unique_path(&target_folder, &part_stem, ext, &taken);
                taken.insert(final_part.to_string_lossy().to_ascii_lowercase());

                let temp_base = temp_ws.next_path("trim_part_cov_", ext);
                let seg_args = trim_args(working, &working.path, s, e, ext, enc_set, exact);
                let base_pct = ((idx * 100) / total) as i32;
                let part_span = (100 / total).max(2) as i32;
                let s1_span = (part_span * 2) / 3;
                let s2_span = (part_span - s1_span).max(1);

                let j1 = PlannedJob {
                    label: format!("Trimming part {}/{total}", idx + 1),
                    args: seg_args,
                    output_path: temp_base.clone(),
                    duration: Some((e - s).max(0.01)),
                };
                let ok1 = run_ffmpeg_step(app, runner, ffmpeg_exe, &j1, base_pct, s1_span);
                let mut ok2 = false;
                if ok1 && !runner.cancelled.load(Ordering::SeqCst) {
                    let base_info =
                        probe_media(ffprobe_exe, &temp_base).unwrap_or_else(|_| working.clone());
                    let cov_res = if cov.mode == "prepend" {
                        build_prepend_opening_args(
                            &base_info,
                            &temp_base.to_string_lossy(),
                            &cov.image_path,
                            cov.duration_sec,
                            ext,
                            enc_set,
                        )
                    } else {
                        build_attach_cover_args(
                            &base_info,
                            &temp_base.to_string_lossy(),
                            &cov.image_path,
                            ext,
                        )
                    };
                    if let Ok(c_args) = cov_res {
                        let j2 = PlannedJob {
                            label: format!("Applying cover to part {}/{total}", idx + 1),
                            args: c_args,
                            output_path: final_part.clone(),
                            duration: Some((e - s).max(0.01)),
                        };
                        ok2 = run_ffmpeg_step(
                            app,
                            runner,
                            ffmpeg_exe,
                            &j2,
                            base_pct + s1_span,
                            s2_span,
                        );
                    }
                }
                let _ = fs::remove_file(&temp_base);
                if ok2 {
                    let out_str = final_part.to_string_lossy().into_owned();
                    emit_log_opt(app, "success", format!("Saved: {out_str}"));
                    saved_outputs.push(out_str);
                } else {
                    let _ = fs::remove_file(&final_part);
                    if !runner.cancelled.load(Ordering::SeqCst) {
                        failed += 1;
                    }
                }
            }

            return finalize_batch_outcome(
                app,
                runner.cancelled.load(Ordering::SeqCst),
                saved_outputs,
                failed,
                Vec::new(),
                "Could not export trimmed parts with cover. See FFmpeg log.",
            );
        }

        let mut taken = HashSet::new();
        let mut planned = Vec::with_capacity(cleaned.len());
        let total = cleaned.len();
        for (idx, (s, e)) in cleaned.into_iter().enumerate() {
            let part_stem = format!("{output_stem}_part{}", idx + 1);
            let out_path = unique_path(&target_folder, &part_stem, ext, &taken);
            taken.insert(out_path.to_string_lossy().to_ascii_lowercase());
            let args = trim_args(working, &working.path, s, e, ext, enc_set, exact);
            planned.push(PlannedJob {
                label: format!("Exporting part {}/{total}", idx + 1),
                args,
                output_path: out_path,
                duration: Some((e - s).max(0.01)),
            });
        }
        return execute_planned_jobs_inner(app, runner, ffmpeg_exe, planned);
    }

    // Single clip with cover OR Merged multi-segment export (with optional cover)
    let final_out = unique_path(&target_folder, output_stem, ext, &HashSet::new());
    let total = cleaned.len();
    let mut temp_parts: Vec<PathBuf> = Vec::with_capacity(total);
    let mut part_strs: Vec<String> = Vec::with_capacity(total);
    let total_dur: f64 = cleaned.iter().map(|(s, e)| (e - s).max(0.01)).sum();
    let mut step_failed = false;

    let base_target = if active_cover.is_some() {
        let tmp = temp_ws.next_path("trim_cover_base_", ext);
        temp_parts.push(tmp.clone());
        tmp
    } else {
        final_out.clone()
    };

    let mut base_ok = false;
    let mut list_file: Option<PathBuf> = None;

    if total == 1 {
        let (s, e) = cleaned[0];
        let seg_args = trim_args(working, &working.path, s, e, ext, enc_set, exact);
        let trim_job = PlannedJob {
            label: if active_cover.is_some() {
                "Preparing trimmed video".into()
            } else {
                "Trimming".into()
            },
            args: seg_args,
            output_path: base_target.clone(),
            duration: Some((e - s).max(0.01)),
        };
        base_ok = run_ffmpeg_step(
            app,
            runner,
            ffmpeg_exe,
            &trim_job,
            0,
            if active_cover.is_some() { 70 } else { 100 },
        );
    } else {
        let cut_span_total = if active_cover.is_some() { 60 } else { 80 };
        for (idx, (s, e)) in cleaned.iter().enumerate() {
            if runner.cancelled.load(Ordering::SeqCst) {
                break;
            }
            let temp_part = temp_ws.next_path("trim_seg_", ext);
            temp_parts.push(temp_part.clone());
            part_strs.push(temp_part.to_string_lossy().into_owned());

            let seg_args = trim_args(working, &working.path, *s, *e, ext, enc_set, exact);
            let base = ((idx * cut_span_total) / total) as i32;
            let span = (cut_span_total / total).max(1) as i32;
            let job = PlannedJob {
                label: format!("Cutting segment {}/{total}", idx + 1),
                args: seg_args,
                output_path: temp_part,
                duration: Some((*e - *s).max(0.01)),
            };
            if !run_ffmpeg_step(app, runner, ffmpeg_exe, &job, base, span) {
                step_failed = true;
                break;
            }
        }

        if !step_failed && !runner.cancelled.load(Ordering::SeqCst) {
            let list_path = temp_ws.next_path("trim_concat_", "txt");
            let list_body = concat_list_text(&part_strs);
            match fs::write(&list_path, list_body) {
                Ok(()) => {
                    let concat_args = build_merged_concat_args(&list_path, working, ext);
                    list_file = Some(list_path);
                    let merge_job = PlannedJob {
                        label: format!("Merging {total} segments"),
                        args: concat_args,
                        output_path: base_target.clone(),
                        duration: Some(total_dur.max(0.01)),
                    };
                    base_ok = run_ffmpeg_step(
                        app,
                        runner,
                        ffmpeg_exe,
                        &merge_job,
                        cut_span_total as i32,
                        20,
                    );
                }
                Err(e) => {
                    emit_log_opt(app, "error", format!("Failed to write concat list: {e}"));
                }
            }
        }
    }

    let mut final_ok = base_ok;
    if base_ok && !runner.cancelled.load(Ordering::SeqCst) {
        if let Some(cov) = active_cover {
            let base_info =
                probe_media(ffprobe_exe, &base_target).unwrap_or_else(|_| working.clone());
            let base_src = base_target.to_string_lossy().into_owned();
            if cov.mode == "prepend" {
                // Use filter_complex concat (build_prepend_opening_args) directly so
                // duration and audio stay 100% accurate without concat-demuxer timebase bugs.
                match build_prepend_opening_args(
                    &base_info,
                    &base_src,
                    &cov.image_path,
                    cov.duration_sec,
                    ext,
                    enc_set,
                ) {
                    Ok(args) => {
                        let c_job = PlannedJob {
                            label: "Adding thumbnail".into(),
                            args,
                            output_path: final_out.clone(),
                            duration: Some((total_dur + cov.duration_sec).max(0.01)),
                        };
                        final_ok = run_ffmpeg_step(app, runner, ffmpeg_exe, &c_job, 80, 20);
                    }
                    Err(e) => {
                        emit_log_opt(app, "error", e);
                        final_ok = false;
                    }
                }
            } else {
                match build_attach_cover_args(&base_info, &base_src, &cov.image_path, ext) {
                    Ok(args) => {
                        let c_job = PlannedJob {
                            label: "Attaching cover thumbnail".into(),
                            args,
                            output_path: final_out.clone(),
                            duration: Some(total_dur.max(0.01)),
                        };
                        final_ok = run_ffmpeg_step(app, runner, ffmpeg_exe, &c_job, 80, 20);
                    }
                    Err(e) => {
                        emit_log_opt(app, "error", e);
                        final_ok = false;
                    }
                }
            }
        }
    }

    // Cleanup temporary segment files and concat manifest immediately
    for p in temp_parts {
        let _ = fs::remove_file(p);
    }
    if let Some(lf) = list_file {
        let _ = fs::remove_file(lf);
    }

    let was_cancelled = runner.cancelled.load(Ordering::SeqCst);
    if !final_ok || was_cancelled {
        let _ = fs::remove_file(&final_out);
    }

    if was_cancelled {
        emit_log_opt(
            app,
            "warn",
            "Cancelled by user; removed temporary and half-written files.",
        );
        SyncJobOutcome {
            status: QueueJobStatus::Cancelled,
            output_path: None,
            output_count: None,
            error_message: None,
            item_results: Vec::new(),
        }
    } else if final_ok {
        let out_str = final_out.to_string_lossy().into_owned();
        emit_log_opt(app, "success", format!("Saved trimmed clip: {out_str}"));
        SyncJobOutcome {
            status: QueueJobStatus::Completed,
            output_path: Some(out_str),
            output_count: Some(1),
            error_message: None,
            item_results: Vec::new(),
        }
    } else {
        SyncJobOutcome {
            status: QueueJobStatus::Failed,
            output_path: None,
            output_count: None,
            error_message: Some("Could not export trimmed video. See FFmpeg log.".into()),
            item_results: Vec::new(),
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_portable_trim_segments_inner(
    app: Option<&tauri::AppHandle>,
    runner: &JobRunnerState,
    temp_ws: &TempWorkspace,
    ffmpeg_path: &str,
    ffprobe_path: &str,
    encoders: &[String],
    original_path: &str,
    segments: Vec<TrimSegmentInput>,
    merge: bool,
    ext: &str,
    exact: bool,
    output_stem: &str,
    output_dir: &str,
    cover: Option<CoverInput>,
) -> SyncJobOutcome {
    let ffmpeg_exe = PathBuf::from(ffmpeg_path);
    let ffprobe_exe = PathBuf::from(ffprobe_path);
    let enc_set: HashSet<String> = encoders.iter().cloned().collect();

    let (working, temp_remux) = match build_portable_working_media(
        app,
        runner,
        temp_ws,
        &ffmpeg_exe,
        &ffprobe_exe,
        original_path,
    ) {
        Ok(res) => res,
        Err(err) => {
            if runner.cancelled.load(Ordering::SeqCst) {
                return SyncJobOutcome {
                    status: QueueJobStatus::Cancelled,
                    output_path: None,
                    output_count: None,
                    error_message: None,
                    item_results: Vec::new(),
                };
            }
            emit_log_opt(app, "error", &err);
            return SyncJobOutcome {
                status: QueueJobStatus::Failed,
                output_path: None,
                output_count: None,
                error_message: Some(err),
                item_results: Vec::new(),
            };
        }
    };

    let outcome = match prepare_trim_segments_plan(
        &working,
        &segments,
        ext,
        exact,
        output_stem,
        original_path,
        output_dir,
        cover,
    ) {
        Ok(plan) => execute_trim_segments_inner(
            app,
            runner,
            temp_ws,
            &ffmpeg_exe,
            &ffprobe_exe,
            &enc_set,
            &working,
            plan,
            merge,
            ext,
            exact,
            output_stem,
        ),
        Err(err) => {
            emit_log_opt(app, "error", &err);
            SyncJobOutcome {
                status: QueueJobStatus::Failed,
                output_path: None,
                output_count: None,
                error_message: Some(err),
                item_results: Vec::new(),
            }
        }
    };

    if let Some(ref remux_path) = temp_remux {
        let _ = fs::remove_file(remux_path);
    }

    outcome
}

#[allow(clippy::too_many_arguments)]
pub fn run_portable_trim_segments_sync(
    app: &tauri::AppHandle,
    runner: &JobRunnerState,
    temp_ws: &TempWorkspace,
    ffmpeg_path: &str,
    ffprobe_path: &str,
    encoders: &[String],
    original_path: &str,
    segments: Vec<TrimSegmentInput>,
    merge: bool,
    ext: &str,
    exact: bool,
    output_stem: &str,
    output_dir: &str,
    cover: Option<CoverInput>,
) -> SyncJobOutcome {
    run_portable_trim_segments_inner(
        Some(app),
        runner,
        temp_ws,
        ffmpeg_path,
        ffprobe_path,
        encoders,
        original_path,
        segments,
        merge,
        ext,
        exact,
        output_stem,
        output_dir,
        cover,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn run_trim_segments_export(
    app: tauri::AppHandle,
    runner: Arc<JobRunnerState>,
    temp_ws: Arc<TempWorkspace>,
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
    let plan = prepare_trim_segments_plan(
        &working,
        &segments,
        &ext,
        exact,
        &output_stem,
        &original_path,
        &output_dir,
        cover,
    )?;

    if runner.running.swap(true, Ordering::SeqCst) {
        return Err("Another FFmpeg job is already running.".into());
    }
    runner.cancelled.store(false, Ordering::SeqCst);

    let enc_set: HashSet<String> = encoders.into_iter().collect();
    let ffmpeg_exe = PathBuf::from(ffmpeg_path);
    let ffprobe_exe = ffmpeg_exe
        .parent()
        .map(|p| p.join("ffprobe.exe"))
        .unwrap_or_else(|| PathBuf::from("ffprobe.exe"));

    std::thread::spawn(move || {
        let outcome = execute_trim_segments_inner(
            Some(&app),
            &runner,
            &temp_ws,
            &ffmpeg_exe,
            &ffprobe_exe,
            &enc_set,
            &working,
            plan,
            merge,
            &ext,
            exact,
            &output_stem,
        );
        runner.running.store(false, Ordering::SeqCst);
        emit_legacy_outcome_progress(&app, &outcome);
    });

    Ok(())
}

#[allow(dead_code)]
fn _keep_parse_ffprobe_imported() {
    let _ = parse_ffprobe_json;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ffmpeg::ProbedStream;

    fn sample_media(ext: &str, vc: &str, ac: Option<&str>, dur: Option<f64>) -> ProbedMedia {
        let mut streams = vec![ProbedStream {
            codec_type: "video".into(),
            codec_name: vc.into(),
            profile: Some("High".into()),
            width: Some(1920),
            height: Some(1080),
            pix_fmt: Some("yuv420p".into()),
            sample_rate: None,
            channels: None,
            fps: Some("30/1".into()),
        }];
        if let Some(a) = ac {
            streams.push(ProbedStream {
                codec_type: "audio".into(),
                codec_name: a.into(),
                profile: None,
                width: None,
                height: None,
                pix_fmt: None,
                sample_rate: Some(48000),
                channels: Some(2),
                fps: None,
            });
        }
        ProbedMedia {
            path: format!(r"F:\Test\clip.{ext}"),
            file_name: format!("clip.{ext}"),
            stem: "clip".into(),
            ext: ext.into(),
            folder: r"F:\Test".into(),
            duration: dur,
            start_time: 0.0,
            size_bytes: 1000,
            needs_remux: ext == "webm" || dur.is_none(),
            streams,
        }
    }

    #[test]
    fn keyframes_csv_parses_k_packets_minus_start_time() {
        let csv = "0.500000,K_\n0.533000,__\n4.500000,K__\n2.500000,K_\n";
        let kfs = parse_keyframes_csv(csv, 0.5);
        assert_eq!(kfs, vec![0.0, 2.0, 4.0]);
    }

    #[test]
    fn preview_plan_prefers_direct_then_remux_then_proxy() {
        let mp4 = sample_media("mp4", "h264", Some("aac"), Some(10.0));
        assert_eq!(choose_preview_plan(&mp4), PreviewPlan::Direct);

        let mkv_h264 = sample_media("mkv", "h264", Some("aac"), Some(10.0));
        assert_eq!(choose_preview_plan(&mkv_h264), PreviewPlan::Remux("mp4"));

        let mkv_hevc = sample_media("mkv", "hevc", Some("aac"), Some(10.0));
        assert_eq!(choose_preview_plan(&mkv_hevc), PreviewPlan::Proxy);
    }

    #[test]
    fn trim_args_matches_reference_lossless_and_exact() {
        let info = sample_media("mkv", "h264", Some("aac"), Some(60.0));
        let enc: HashSet<String> = ["libx264".into(), "aac".into()].into_iter().collect();

        let lossless = trim_args(&info, &info.path, 10.5, 25.0, "mkv", &enc, false);
        assert_eq!(lossless[0], "-ss");
        assert_eq!(lossless[1], "10.500");
        assert_eq!(lossless[4], "-t");
        assert_eq!(lossless[5], "14.500");
        assert!(lossless.windows(2).any(|w| w == ["-avoid_negative_ts", "make_zero"]));

        let zero_start = trim_args(&info, &info.path, 0.0, 12.0, "mp4", &enc, true);
        assert_eq!(zero_start[0], "-i");
        assert!(zero_start.contains(&"-vf".to_string()));
    }

    #[test]
    fn real_ffmpeg_trim_lossless_exact_keyframes_and_proxy() {
        let Some(detected) = crate::ffmpeg::detect_ffmpeg(true) else {
            return;
        };
        let real_ff = PathBuf::from(&detected.ffmpeg_path);
        let real_fp = PathBuf::from(&detected.ffprobe_path);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("vt_trim_real_{nanos}"));
        fs::create_dir_all(&dir).unwrap();

        // Generate 2s H.264 MP4 with spaces & apostrophe
        let src_mp4 = dir.join("Trim's Test — পাঠ.mp4");
        let gen = run_hidden(
            &real_ff,
            &[
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=320x240:rate=24:duration=2",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=2",
                "-c:v",
                "libx264",
                "-g",
                "24",
                "-c:a",
                "aac",
                src_mp4.to_str().unwrap(),
            ],
        )
        .unwrap();
        assert!(gen.status.success());

        let probed = probe_media(&real_fp, &src_mp4).unwrap();
        assert_eq!(choose_preview_plan(&probed), PreviewPlan::Direct);

        // Scan real keyframes
        let kf_out = run_hidden(
            &real_fp,
            &[
                "-v",
                "error",
                "-select_streams",
                "V:0",
                "-show_entries",
                "packet=pts_time,flags",
                "-of",
                "csv=p=0",
                src_mp4.to_str().unwrap(),
            ],
        )
        .unwrap();
        assert!(kf_out.status.success());
        let kfs = parse_keyframes_csv(&String::from_utf8_lossy(&kf_out.stdout), probed.start_time);
        assert!(!kfs.is_empty(), "expected keyframes in test mp4");

        // Run real lossless trim + exact trim
        let enc: HashSet<String> = ["libx264".into(), "aac".into()].into_iter().collect();
        let out_lossless = unique_path(&dir, "Trim's Test — পাঠ_trimmed", "mp4", &HashSet::new());
        let mut lossless_args = trim_args(&probed, &probed.path, 0.5, 1.5, "mp4", &enc, false);
        lossless_args.insert(0, "-y".into());
        lossless_args.push(out_lossless.to_string_lossy().into_owned());
        let lossless_refs: Vec<&str> = lossless_args.iter().map(String::as_str).collect();
        let res_l = run_hidden(&real_ff, &lossless_refs).unwrap();
        assert!(res_l.status.success(), "lossless trim failed");
        assert!(out_lossless.is_file());

        // Second export with same stem must auto-number to _2
        let out_exact = unique_path(&dir, "Trim's Test — পাঠ_trimmed", "mp4", &HashSet::new());
        assert!(out_exact.file_name().unwrap().to_string_lossy().ends_with("_2.mp4"));
        let mut exact_args = trim_args(&probed, &probed.path, 0.4, 1.4, "mp4", &enc, true);
        exact_args.insert(0, "-y".into());
        exact_args.push(out_exact.to_string_lossy().into_owned());
        let exact_refs: Vec<&str> = exact_args.iter().map(String::as_str).collect();
        let res_e = run_hidden(&real_ff, &exact_refs).unwrap();
        assert!(res_e.status.success(), "exact trim failed");
        let probed_exact = probe_media(&real_fp, &out_exact).unwrap();
        assert!(probed_exact.duration.unwrap_or(0.0) > 0.7);

        // Test low-res proxy builder
        let proxy_out = dir.join("proxy.mp4");
        build_lowres_proxy(&real_ff, &probed, &proxy_out, &enc).unwrap();
        assert!(proxy_out.is_file());

        // Test multi-segment cut & concat list escaping + real concat merge
        let seg1 = dir.join("seg's পাঠ 1.mp4");
        let seg2 = dir.join("seg's পাঠ 2.mp4");
        let mut s1_args = trim_args(&probed, &probed.path, 0.0, 0.7, "mp4", &enc, true);
        s1_args.insert(0, "-y".into());
        s1_args.push(seg1.to_string_lossy().into_owned());
        assert!(run_hidden(&real_ff, &s1_args.iter().map(String::as_str).collect::<Vec<_>>()).unwrap().status.success());

        let mut s2_args = trim_args(&probed, &probed.path, 1.3, 2.0, "mp4", &enc, true);
        s2_args.insert(0, "-y".into());
        s2_args.push(seg2.to_string_lossy().into_owned());
        assert!(run_hidden(&real_ff, &s2_args.iter().map(String::as_str).collect::<Vec<_>>()).unwrap().status.success());

        let list_path = dir.join("concat.txt");
        let list_text = concat_list_text(&[
            seg1.to_string_lossy().into_owned(),
            seg2.to_string_lossy().into_owned(),
        ]);
        assert!(list_text.contains("'\\''"));
        fs::write(&list_path, list_text).unwrap();

        let merged_out = dir.join("Trim's Test — পাঠ_trimmed.mp4");
        let mut concat_args = build_merged_concat_args(&list_path, &probed, "mp4");
        concat_args.insert(0, "-y".into());
        concat_args.push(merged_out.to_string_lossy().into_owned());
        let res_m = run_hidden(&real_ff, &concat_args.iter().map(String::as_str).collect::<Vec<_>>()).unwrap();
        assert!(res_m.status.success(), "multi-segment concat merge failed");
        let probed_merged = probe_media(&real_fp, &merged_out).unwrap();
        let dur_m = probed_merged.duration.unwrap_or(0.0);
        assert!(dur_m > 1.1 && dur_m < 1.8, "expected ~1.4s merged duration, got {dur_m}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn waveform_peaks_normalizes_pcm16() {
        let mut pcm = Vec::new();
        for s in [0_i16, 16384, -32768, 8192] {
            pcm.extend_from_slice(&s.to_le_bytes());
        }
        let peaks = compute_waveform_peaks_from_pcm(&pcm, 2);
        assert_eq!(peaks.len(), 2);
        assert!((peaks[0] - 0.5).abs() < 0.01);
        assert!((peaks[1] - 1.0).abs() < 0.01);
    }

    #[test]
    fn portable_trim_remuxes_ts_and_exports_sync() {
        let Some(detected) = crate::ffmpeg::detect_ffmpeg(true) else {
            return;
        };
        let real_ff = PathBuf::from(&detected.ffmpeg_path);
        let real_fp = PathBuf::from(&detected.ffprobe_path);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("vt_portable_trim_{nanos}"));
        let ws_dir = dir.join("ws");
        let out_dir = dir.join("out");
        fs::create_dir_all(&ws_dir).unwrap();
        fs::create_dir_all(&out_dir).unwrap();

        let src_webm = dir.join("recording.webm");
        let gen = run_hidden(
            &real_ff,
            &[
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=320x240:rate=15:duration=1.5",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1.5",
                "-c:v",
                "libvpx",
                "-c:a",
                "libvorbis",
                src_webm.to_str().unwrap(),
            ],
        )
        .unwrap();
        assert!(gen.status.success(), "failed to generate sample webm");

        let orig_probed = probe_media(&real_fp, &src_webm).unwrap();
        assert!(orig_probed.needs_remux, "expected needs_remux == true");

        let temp_ws = TempWorkspace {
            dir: ws_dir.clone(),
            counter: AtomicU64::new(0),
        };
        let runner = JobRunnerState::default();
        let src_str = src_webm.to_string_lossy().into_owned();

        // 1. Verify build_portable_working_media produces a temp MKV working copy
        let (working, temp_mkv) = build_portable_working_media(
            None,
            &runner,
            &temp_ws,
            &real_ff,
            &real_fp,
            &src_str,
        )
        .expect("build_portable_working_media should succeed");
        let remux_path = temp_mkv.expect("expected temp remux path for needs_remux source");
        assert!(remux_path.is_file());
        assert_eq!(working.ext, "mkv");
        let _ = fs::remove_file(&remux_path);

        // 2. Verify full portable sync trim remuxes, exports valid output, and cleans temp remux
        let outcome = run_portable_trim_segments_inner(
            None,
            &runner,
            &temp_ws,
            &detected.ffmpeg_path,
            &detected.ffprobe_path,
            &detected.encoders,
            &src_str,
            vec![TrimSegmentInput {
                start: 0.1,
                end: 1.0,
            }],
            false,
            "mkv",
            false,
            "portable_trim",
            out_dir.to_str().unwrap(),
            None,
        );

        assert_eq!(outcome.status, crate::persistence::QueueJobStatus::Completed);
        let exported = PathBuf::from(outcome.output_path.expect("expected exported output_path"));
        assert!(exported.is_file(), "exported file must exist on disk");
        let exported_probe = probe_media(&real_fp, &exported).unwrap();
        assert!(exported_probe.duration.unwrap_or(0.0) > 0.4);

        let leftover_remuxes: Vec<_> = fs::read_dir(&ws_dir)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().starts_with("trim_work_"))
            .collect();
        assert!(
            leftover_remuxes.is_empty(),
            "temp remux files must be cleaned up after portable trim"
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
