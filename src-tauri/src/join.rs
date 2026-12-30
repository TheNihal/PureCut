use crate::ffmpeg::{
    codec_args, concat_copy_args, concat_list_text, copy_args, copy_problems,
    extract_thumbnail_data_url, probe_media, resolve_target_folder, unique_path,
    validate_windows_stem, ProbedMedia, ProbedStream,
};
use crate::persistence::QueueJobStatus;
use crate::runner::{
    emit_legacy_outcome_progress, emit_log_opt, run_ffmpeg_step, JobRunnerState, PlannedJob,
    SyncJobOutcome,
};
use crate::tools::{build_smart_match_clip_args, probe_video_track_timescale};
use crate::trim::TempWorkspace;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinThumbRequest {
    pub path: String,
    pub duration: Option<f64>,
}

pub fn extract_join_thumbnails(
    ffmpeg_path: &str,
    items: Vec<JoinThumbRequest>,
) -> HashMap<String, String> {
    let ff = PathBuf::from(ffmpeg_path);
    let mut map = HashMap::new();
    for item in items {
        let dur = item.duration.unwrap_or(0.0);
        let ts = if dur > 2.0 {
            (dur * 0.2).min(5.0)
        } else if dur > 0.2 {
            dur * 0.25
        } else {
            0.0
        };
        if let Some(url) = extract_thumbnail_data_url(&ff, &item.path, ts) {
            map.insert(item.path, url);
        }
    }
    map
}

fn av_streams(info: &ProbedMedia) -> Vec<&ProbedStream> {
    info.streams
        .iter()
        .filter(|s| s.codec_type == "video" || s.codec_type == "audio")
        .collect()
}

pub fn join_differences(infos: &[ProbedMedia]) -> Vec<String> {
    if infos.len() < 2 {
        return Vec::new();
    }
    let base_streams = av_streams(&infos[0]);
    let base_layout: Vec<&str> = base_streams.iter().map(|s| s.codec_type.as_str()).collect();
    let mut problems = Vec::new();

    for info in &infos[1..] {
        let streams = av_streams(info);
        let layout: Vec<&str> = streams.iter().map(|s| s.codec_type.as_str()).collect();
        if layout != base_layout {
            problems.push(format!(
                "{}: different number or order of video/audio tracks",
                info.file_name
            ));
            continue;
        }
        for (a, b) in base_streams.iter().zip(streams.iter()) {
            if a.codec_type == "video" {
                if a.codec_name != b.codec_name {
                    problems.push(format!(
                        "{}: video codec is {}, first file has {}",
                        info.file_name, b.codec_name, a.codec_name
                    ));
                }
                if a.profile != b.profile {
                    problems.push(format!(
                        "{}: video profile is {}, first file has {}",
                        info.file_name,
                        b.profile.as_deref().unwrap_or("unknown"),
                        a.profile.as_deref().unwrap_or("unknown")
                    ));
                }
                if a.width != b.width || a.height != b.height {
                    problems.push(format!(
                        "{}: resolution is {}×{}, first file has {}×{}",
                        info.file_name,
                        b.width.unwrap_or(0),
                        b.height.unwrap_or(0),
                        a.width.unwrap_or(0),
                        a.height.unwrap_or(0),
                    ));
                }
                if a.pix_fmt != b.pix_fmt {
                    problems.push(format!(
                        "{}: pixel format is {}, first file has {}",
                        info.file_name,
                        b.pix_fmt.as_deref().unwrap_or("unknown"),
                        a.pix_fmt.as_deref().unwrap_or("unknown")
                    ));
                }
                let a_fps = parse_fps_clamped(a.fps.as_deref());
                let b_fps = parse_fps_clamped(b.fps.as_deref());
                if (a_fps - b_fps).abs() > 0.01 {
                    problems.push(format!(
                        "{}: frame rate is {:.3} fps, first file has {:.3} fps",
                        info.file_name, b_fps, a_fps
                    ));
                }
            } else if a.codec_type == "audio" {
                if a.codec_name != b.codec_name {
                    problems.push(format!(
                        "{}: audio codec is {}, first file has {}",
                        info.file_name, b.codec_name, a.codec_name
                    ));
                }
                if a.sample_rate != b.sample_rate {
                    problems.push(format!(
                        "{}: sample rate is {} Hz, first file has {} Hz",
                        info.file_name,
                        b.sample_rate.unwrap_or(0),
                        a.sample_rate.unwrap_or(0)
                    ));
                }
                if a.channels != b.channels {
                    problems.push(format!(
                        "{}: audio channels is {}, first file has {}",
                        info.file_name,
                        b.channels.unwrap_or(0),
                        a.channels.unwrap_or(0)
                    ));
                }
            }
        }
    }
    problems
}

fn parse_fps_clamped(fps_raw: Option<&str>) -> f64 {
    let Some(raw) = fps_raw else {
        return 30.0;
    };
    let parsed = if let Some((num_s, den_s)) = raw.split_once('/') {
        let num = num_s.trim().parse::<f64>().ok();
        let den = den_s.trim().parse::<f64>().ok();
        match (num, den) {
            (Some(n), Some(d)) if d > 0.0 => Some(n / d),
            _ => None,
        }
    } else {
        raw.trim().parse::<f64>().ok()
    };
    match parsed {
        Some(v) if v.is_finite() && (1.0..=120.0).contains(&v) => v,
        _ => 30.0,
    }
}

pub fn build_join_concat_args(
    concat_list_path: &Path,
    first_info: &ProbedMedia,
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
    let has_mov_text = first_info.streams.iter().any(|s| s.codec_name == "mov_text");
    args.extend(concat_copy_args(ext, has_mov_text));
    args
}

pub fn longest_video_index(infos: &[ProbedMedia]) -> usize {
    infos
        .iter()
        .enumerate()
        .filter(|(_, i)| i.streams.iter().any(|s| s.codec_type == "video"))
        .max_by(|(idx_a, a), (idx_b, b)| {
            let da = a.duration.unwrap_or(0.0);
            let db = b.duration.unwrap_or(0.0);
            da.partial_cmp(&db)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| idx_b.cmp(idx_a))
        })
        .map(|(idx, _)| idx)
        .unwrap_or(0)
}

pub fn join_encode_args(
    infos: &[ProbedMedia],
    sources: &[String],
    ext: &str,
    encoders: &HashSet<String>,
) -> Result<Vec<String>, String> {
    if infos.len() < 2 || infos.len() != sources.len() {
        return Err("Add at least two clips to join.".into());
    }
    let ref_idx = longest_video_index(infos);
    let first_video = infos[ref_idx]
        .streams
        .iter()
        .find(|s| s.codec_type == "video")
        .ok_or_else(|| "Every file needs a video track for a re-encoded join.".to_string())?;
    if !infos
        .iter()
        .all(|i| i.streams.iter().any(|s| s.codec_type == "video"))
    {
        return Err("Every file needs a video track for a re-encoded join.".into());
    }

    let w = (first_video.width.unwrap_or(1920) / 2 * 2).max(2);
    let h = (first_video.height.unwrap_or(1080) / 2 * 2).max(2);
    let fps = parse_fps_clamped(first_video.fps.as_deref());
    let has_audio = infos
        .iter()
        .any(|i| i.streams.iter().any(|s| s.codec_type == "audio"));

    let mut args = Vec::new();
    let mut chains = Vec::new();
    let mut pads = String::new();

    for (n, (info, src)) in infos.iter().zip(sources.iter()).enumerate() {
        args.push("-i".to_string());
        args.push(src.clone());
        chains.push(format!(
            "[{n}:V:0]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps:.3},format=yuv420p[v{n}]"
        ));
        pads.push_str(&format!("[v{n}]"));

        if has_audio {
            if info.streams.iter().any(|s| s.codec_type == "audio") {
                chains.push(format!(
                    "[{n}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a{n}]"
                ));
            } else {
                let dur = info.duration.unwrap_or(0.1).max(0.05);
                chains.push(format!(
                    "anullsrc=r=48000:cl=stereo,atrim=duration={dur:.3}[a{n}]"
                ));
            }
            pads.push_str(&format!("[a{n}]"));
        }
    }

    let out_labels = if has_audio { "[v][a]" } else { "[v]" };
    chains.push(format!(
        "{pads}concat=n={}:v=1:a={}{out_labels}",
        infos.len(),
        usize::from(has_audio)
    ));
    args.push("-filter_complex".to_string());
    args.push(chains.join(";"));
    args.push("-map".to_string());
    args.push("[v]".to_string());
    if has_audio {
        args.push("-map".to_string());
        args.push("[a]".to_string());
    }
    args.extend(codec_args(ext, encoders));
    Ok(args)
}

struct PreparedJoin {
    originals: Vec<ProbedMedia>,
    final_out: PathBuf,
}

fn prepare_join_inputs(
    probe_exe: &Path,
    enc_set: &HashSet<String>,
    input_paths: &[String],
    ext: &str,
    allow_reencode: bool,
    output_stem: &str,
    output_dir: &str,
) -> Result<PreparedJoin, String> {
    validate_windows_stem(output_stem)?;
    if input_paths.len() < 2 {
        return Err("Add at least two clips to join.".into());
    }

    let mut originals = Vec::with_capacity(input_paths.len());
    for p in input_paths {
        originals.push(probe_media(probe_exe, Path::new(p))?);
    }

    let target_folder = resolve_target_folder(&originals[0].path, output_dir)?;
    let final_out = unique_path(&target_folder, output_stem, ext, &HashSet::new());

    // Pre-validate upfront when no clip needs WebM/durationless remuxing
    if originals.iter().all(|o| !o.needs_remux) {
        let mut problems = join_differences(&originals);
        for p in copy_problems(&originals[0], ext) {
            problems.push(format!(
                "{p} cannot be stream-copied into {}",
                ext.to_uppercase()
            ));
        }
        if !problems.is_empty() && !allow_reencode {
            return Err(problems.into_iter().next().unwrap_or_else(|| {
                "Clips don't match cleanly — confirm Re-encode & Join.".into()
            }));
        }
        if !problems.is_empty() {
            let sources: Vec<String> = originals.iter().map(|o| o.path.clone()).collect();
            let _ = join_encode_args(&originals, &sources, ext, enc_set)?;
        }
    }

    Ok(PreparedJoin {
        originals,
        final_out,
    })
}

#[allow(clippy::too_many_arguments)]
fn execute_join_prepared_inner(
    app: Option<&tauri::AppHandle>,
    runner: &JobRunnerState,
    temp_ws: &TempWorkspace,
    ffmpeg_exe: &Path,
    probe_exe: &Path,
    enc_set: &HashSet<String>,
    prepared: PreparedJoin,
    ext: &str,
    allow_reencode: bool,
) -> SyncJobOutcome {
    let PreparedJoin {
        originals,
        final_out,
    } = prepared;

    let mut temp_files: Vec<PathBuf> = Vec::new();
    let mut working_sources: Vec<String> = Vec::with_capacity(originals.len());
    let mut working_infos: Vec<ProbedMedia> = Vec::with_capacity(originals.len());
    let remux_needed_count = originals.iter().filter(|o| o.needs_remux).count();
    let join_base_progress = if remux_needed_count > 0 { 30 } else { 0 };
    let join_span = 100 - join_base_progress;

    let mut prep_error: Option<String> = None;
    let mut remux_done = 0usize;

    for orig in &originals {
        if runner.cancelled.load(Ordering::SeqCst) {
            break;
        }
        if !orig.needs_remux {
            working_sources.push(orig.path.clone());
            working_infos.push(orig.clone());
            continue;
        }

        let temp_mkv = temp_ws.next_path("join_work_", "mkv");
        temp_files.push(temp_mkv.clone());
        let mut r_args = vec!["-i".to_string(), orig.path.clone()];
        r_args.extend(copy_args(orig, "mkv"));

        let base = if remux_needed_count > 0 {
            ((remux_done * 30) / remux_needed_count) as i32
        } else {
            0
        };
        let span = if remux_needed_count > 0 {
            (30 / remux_needed_count).max(1) as i32
        } else {
            10
        };
        let remux_job = PlannedJob {
            label: format!("Preparing {}", orig.file_name),
            args: r_args,
            output_path: temp_mkv.clone(),
            duration: orig.duration,
        };
        remux_done += 1;

        if !run_ffmpeg_step(app, runner, ffmpeg_exe, &remux_job, base, span) {
            prep_error = Some(format!("Failed preparing {} for join.", orig.file_name));
            break;
        }
        match probe_media(probe_exe, &temp_mkv) {
            Ok(mut fixed) => {
                // Keep original file name for readable compatibility diagnostics
                fixed.file_name = orig.file_name.clone();
                working_sources.push(temp_mkv.to_string_lossy().into_owned());
                working_infos.push(fixed);
            }
            Err(e) => {
                prep_error = Some(format!("Prepared {} unreadable: {e}", orig.file_name));
                break;
            }
        }
    }

    let mut join_ok = false;
    let mut runtime_error: Option<String> = prep_error;

    if runtime_error.is_none() && !runner.cancelled.load(Ordering::SeqCst) {
        let mut problems = join_differences(&working_infos);
        for p in copy_problems(&working_infos[0], ext) {
            problems.push(format!(
                "{p} cannot be stream-copied into {}",
                ext.to_uppercase()
            ));
        }

        if !problems.is_empty() && !allow_reencode {
            runtime_error = Some(problems.join("; "));
        } else {
            let total_dur: f64 = working_infos.iter().filter_map(|i| i.duration).sum();
            let dur_opt = if total_dur > 0.05 { Some(total_dur) } else { None };

            let built_args = if problems.is_empty() {
                let list_path = temp_ws.next_path("join_concat_", "txt");
                let body = concat_list_text(&working_sources);
                match fs::write(&list_path, body) {
                    Ok(()) => {
                        let args = build_join_concat_args(&list_path, &working_infos[0], ext);
                        temp_files.push(list_path);
                        Ok(Some(args))
                    }
                    Err(e) => Err(format!("Failed to write concat list: {e}")),
                }
            } else {
                // Attempt Smart Join first: keep clips already matching the longest
                // reference clip untouched (-c copy), encode ONLY mismatched clip(s)
                // to match stream parameters & MP4/MOV track timescale, then concat copy.
                let mut smart_tried = false;
                if let Some((ref_idx, ref_info)) = working_infos
                    .iter()
                    .enumerate()
                    .filter(|(_, info)| info.streams.iter().any(|s| s.codec_type == "video"))
                    .max_by(|(_, a), (_, b)| {
                        a.duration
                            .unwrap_or(0.0)
                            .partial_cmp(&b.duration.unwrap_or(0.0))
                            .unwrap_or(std::cmp::Ordering::Equal)
                    })
                {
                    let all_have_video = working_infos
                        .iter()
                        .all(|info| info.streams.iter().any(|s| s.codec_type == "video"));
                    if all_have_video && copy_problems(ref_info, ext).is_empty() {
                        let matches: Vec<bool> = working_infos
                            .iter()
                            .enumerate()
                            .map(|(i, info)| {
                                i == ref_idx
                                    || join_differences(&[ref_info.clone(), info.clone()])
                                        .is_empty()
                            })
                            .collect();
                        let matched_count = matches.iter().filter(|m| **m).count();
                        let mismatched_count = matches.len() - matched_count;
                        if matched_count >= 1 && mismatched_count >= 1 {
                            smart_tried = true;
                            let timescale = if ext.eq_ignore_ascii_case("mp4")
                                || ext.eq_ignore_ascii_case("mov")
                            {
                                probe_video_track_timescale(
                                    probe_exe,
                                    Path::new(&working_sources[ref_idx]),
                                )
                            } else {
                                None
                            };
                            emit_log_opt(
                                app,
                                "info",
                                format!(
                                    "Smart Join: keeping {matched_count} matching clip(s) lossless and matching {mismatched_count} clip(s)…"
                                ),
                            );
                            let mut smart_sources: Vec<String> =
                                Vec::with_capacity(working_sources.len());
                            let mut smart_ok = true;
                            let match_span = ((join_span * 3) / 5).max(1);
                            let per_clip_span = (match_span / mismatched_count as i32).max(1);
                            let mut matched_done = 0i32;

                            for (idx, info) in working_infos.iter().enumerate() {
                                if runner.cancelled.load(Ordering::SeqCst) {
                                    smart_ok = false;
                                    break;
                                }
                                if matches[idx] {
                                    smart_sources.push(working_sources[idx].clone());
                                    continue;
                                }
                                let Some(args) = build_smart_match_clip_args(
                                    info,
                                    &working_sources[idx],
                                    ref_info,
                                    ext,
                                    enc_set,
                                    timescale,
                                ) else {
                                    smart_ok = false;
                                    break;
                                };
                                let matched_path = temp_ws.next_path("join_match_", ext);
                                let m_job = PlannedJob {
                                    label: format!("Matching clip {}", info.file_name),
                                    args,
                                    output_path: matched_path.clone(),
                                    duration: info.duration,
                                };
                                let base = join_base_progress + matched_done * per_clip_span;
                                if !run_ffmpeg_step(app, runner, ffmpeg_exe, &m_job, base, per_clip_span)
                                {
                                    let _ = fs::remove_file(&matched_path);
                                    smart_ok = false;
                                    break;
                                }
                                smart_sources.push(matched_path.to_string_lossy().into_owned());
                                temp_files.push(matched_path);
                                matched_done += 1;
                            }

                            if smart_ok && !runner.cancelled.load(Ordering::SeqCst) {
                                let list_path = temp_ws.next_path("join_smart_", "txt");
                                let body = concat_list_text(&smart_sources);
                                if fs::write(&list_path, body).is_ok() {
                                    let args = build_join_concat_args(&list_path, ref_info, ext);
                                    temp_files.push(list_path);
                                    let concat_job = PlannedJob {
                                        label: format!(
                                            "Joining {} clips (Smart lossless)",
                                            working_infos.len()
                                        ),
                                        args,
                                        output_path: final_out.clone(),
                                        duration: dur_opt,
                                    };
                                    let c_base = join_base_progress + match_span;
                                    let c_span = (join_span - match_span).max(1);
                                    if run_ffmpeg_step(
                                        app, runner, ffmpeg_exe, &concat_job, c_base, c_span,
                                    ) {
                                        let ref_has_audio =
                                            ref_info.streams.iter().any(|s| s.codec_type == "audio");
                                        if let Ok(out_info) = probe_media(probe_exe, &final_out) {
                                            let has_v = out_info
                                                .streams
                                                .iter()
                                                .any(|s| s.codec_type == "video");
                                            let has_a = !ref_has_audio
                                                || out_info
                                                    .streams
                                                    .iter()
                                                    .any(|s| s.codec_type == "audio");
                                            let out_dur = out_info.duration.unwrap_or(0.0);
                                            let dur_ok = total_dur <= 0.2 || out_dur >= total_dur * 0.9;
                                            if has_v && has_a && dur_ok {
                                                join_ok = true;
                                            }
                                        }
                                    }
                                }
                            }
                            if !join_ok && !runner.cancelled.load(Ordering::SeqCst) {
                                let _ = fs::remove_file(&final_out);
                                emit_log_opt(
                                    app,
                                    "warn",
                                    "Smart Join couldn't concat losslessly — falling back to GPU-accelerated full re-encode…",
                                );
                            }
                        }
                    }
                }

                if !join_ok && !runner.cancelled.load(Ordering::SeqCst) {
                    let _ = smart_tried;
                    // Fallback: GPU-accelerated filter_complex concat targeting the longest video.
                    match join_encode_args(&working_infos, &working_sources, ext, enc_set) {
                        Ok(args) => {
                            let job = PlannedJob {
                                label: format!("Re-encoding & joining {} clips", working_infos.len()),
                                args,
                                output_path: final_out.clone(),
                                duration: dur_opt,
                            };
                            join_ok = run_ffmpeg_step(
                                app,
                                runner,
                                ffmpeg_exe,
                                &job,
                                join_base_progress,
                                join_span,
                            );
                        }
                        Err(e) => {
                            runtime_error = Some(e);
                        }
                    }
                }
                Ok(None)
            };

            match built_args {
                Ok(None) => {}
                Ok(Some(args)) => {
                    let job = PlannedJob {
                        label: if problems.is_empty() {
                            format!("Joining {} clips", working_infos.len())
                        } else {
                            format!("Re-encoding & joining {} clips", working_infos.len())
                        },
                        args,
                        output_path: final_out.clone(),
                        duration: dur_opt,
                    };
                    join_ok = run_ffmpeg_step(
                        app,
                        runner,
                        ffmpeg_exe,
                        &job,
                        join_base_progress,
                        join_span,
                    );
                }
                Err(e) => {
                    runtime_error = Some(e);
                }
            }
        }
    }

    for tf in temp_files {
        let _ = fs::remove_file(tf);
    }

    let was_cancelled = runner.cancelled.load(Ordering::SeqCst);
    if !join_ok || was_cancelled {
        let _ = fs::remove_file(&final_out);
    }

    if was_cancelled {
        emit_log_opt(
            app,
            "warn",
            "Join cancelled by user; removed temporary and half-written files.",
        );
        SyncJobOutcome {
            status: QueueJobStatus::Cancelled,
            output_path: None,
            output_count: None,
            error_message: None,
            item_results: Vec::new(),
        }
    } else if join_ok {
        let out_str = final_out.to_string_lossy().into_owned();
        emit_log_opt(app, "success", format!("Saved joined file: {out_str}"));
        SyncJobOutcome {
            status: QueueJobStatus::Completed,
            output_path: Some(out_str),
            output_count: Some(1),
            error_message: None,
            item_results: Vec::new(),
        }
    } else {
        let err_msg = runtime_error
            .unwrap_or_else(|| "Join failed. Check the FFmpeg log for details.".into());
        emit_log_opt(app, "error", &err_msg);
        SyncJobOutcome {
            status: QueueJobStatus::Failed,
            output_path: None,
            output_count: None,
            error_message: Some(err_msg),
            item_results: Vec::new(),
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn run_join_export_sync(
    app: &tauri::AppHandle,
    runner: &JobRunnerState,
    temp_ws: &TempWorkspace,
    ffmpeg_path: &str,
    ffprobe_path: &str,
    encoders: &[String],
    input_paths: Vec<String>,
    ext: &str,
    allow_reencode: bool,
    output_stem: &str,
    output_dir: &str,
) -> SyncJobOutcome {
    let probe_exe = PathBuf::from(ffprobe_path);
    let ffmpeg_exe = PathBuf::from(ffmpeg_path);
    let enc_set: HashSet<String> = encoders.iter().cloned().collect();

    let prepared = match prepare_join_inputs(
        &probe_exe,
        &enc_set,
        &input_paths,
        ext,
        allow_reencode,
        output_stem,
        output_dir,
    ) {
        Ok(p) => p,
        Err(err) => {
            emit_log_opt(Some(app), "error", &err);
            return SyncJobOutcome {
                status: QueueJobStatus::Failed,
                output_path: None,
                output_count: None,
                error_message: Some(err),
                item_results: Vec::new(),
            };
        }
    };

    execute_join_prepared_inner(
        Some(app),
        runner,
        temp_ws,
        &ffmpeg_exe,
        &probe_exe,
        &enc_set,
        prepared,
        ext,
        allow_reencode,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn run_join_export(
    app: tauri::AppHandle,
    runner: Arc<JobRunnerState>,
    temp_ws: Arc<TempWorkspace>,
    ffmpeg_path: String,
    ffprobe_path: String,
    encoders: Vec<String>,
    input_paths: Vec<String>,
    ext: String,
    allow_reencode: bool,
    output_stem: String,
    output_dir: String,
) -> Result<(), String> {
    let probe_exe = PathBuf::from(&ffprobe_path);
    let ffmpeg_exe = PathBuf::from(&ffmpeg_path);
    let enc_set: HashSet<String> = encoders.into_iter().collect();

    let prepared = prepare_join_inputs(
        &probe_exe,
        &enc_set,
        &input_paths,
        &ext,
        allow_reencode,
        &output_stem,
        &output_dir,
    )?;

    if runner.running.swap(true, Ordering::SeqCst) {
        return Err("Another FFmpeg job is already running.".into());
    }
    runner.cancelled.store(false, Ordering::SeqCst);

    std::thread::spawn(move || {
        let outcome = execute_join_prepared_inner(
            Some(&app),
            &runner,
            &temp_ws,
            &ffmpeg_exe,
            &probe_exe,
            &enc_set,
            prepared,
            &ext,
            allow_reencode,
        );
        runner.running.store(false, Ordering::SeqCst);
        emit_legacy_outcome_progress(&app, &outcome);
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ffmpeg::run_hidden;

    fn sample_clip(
        name: &str,
        w: u32,
        h: u32,
        vc: &str,
        profile: &str,
        audio: Option<(&str, u32, u32)>,
        dur: Option<f64>,
    ) -> ProbedMedia {
        let mut streams = vec![ProbedStream {
            codec_type: "video".into(),
            codec_name: vc.into(),
            profile: Some(profile.into()),
            width: Some(w),
            height: Some(h),
            pix_fmt: Some("yuv420p".into()),
            sample_rate: None,
            channels: None,
            fps: Some("30/1".into()),
        }];
        if let Some((ac, sr, ch)) = audio {
            streams.push(ProbedStream {
                codec_type: "audio".into(),
                codec_name: ac.into(),
                profile: None,
                width: None,
                height: None,
                pix_fmt: None,
                sample_rate: Some(sr),
                channels: Some(ch),
                fps: None,
            });
        }
        ProbedMedia {
            path: format!(r"F:\Test\{name}"),
            file_name: name.into(),
            stem: name.into(),
            ext: "mp4".into(),
            folder: r"F:\Test".into(),
            duration: dur,
            start_time: 0.0,
            size_bytes: 1000,
            needs_remux: false,
            streams,
        }
    }

    #[test]
    fn join_differences_reports_stream_and_track_mismatches() {
        let a = sample_clip("a.mp4", 1920, 1080, "h264", "High", Some(("aac", 48000, 2)), Some(10.0));
        let b = sample_clip("b.mp4", 1920, 1080, "h264", "High", Some(("aac", 48000, 2)), Some(10.0));
        assert!(join_differences(&[a.clone(), b]).is_empty());

        let c = sample_clip("c.mp4", 1280, 720, "vp9", "Profile 0", Some(("opus", 48000, 2)), Some(10.0));
        let diffs = join_differences(&[a.clone(), c]);
        assert!(diffs.iter().any(|d| d.contains("c.mp4") && d.contains("vp9")));
        assert!(diffs.iter().any(|d| d.contains("c.mp4") && d.contains("1280×720")));

        let mut fast = sample_clip("fast.mp4", 1920, 1080, "h264", "High", Some(("aac", 48000, 2)), Some(10.0));
        fast.streams[0].fps = Some("60/1".into());
        let fps_diff = join_differences(&[a.clone(), fast]);
        assert!(fps_diff.iter().any(|d| d.contains("frame rate")));

        let silent = sample_clip("silent.mp4", 1920, 1080, "h264", "High", None, Some(5.0));
        let track_diff = join_differences(&[a, silent]);
        assert_eq!(track_diff.len(), 1);
        assert!(track_diff[0].contains("different number or order"));
    }

    #[test]
    fn join_encode_args_handles_mismatched_and_silent_clips() {
        let a = sample_clip("a.mp4", 1281, 721, "h264", "High", Some(("aac", 48000, 2)), Some(4.0));
        let b = sample_clip("silent.mp4", 640, 360, "vp9", "0", None, Some(3.0));
        let enc: HashSet<String> = ["libx264".into(), "aac".into()].into_iter().collect();
        let args = join_encode_args(
            &[a.clone(), b.clone()],
            &[a.path, b.path],
            "mp4",
            &enc,
        )
        .unwrap();
        let fc = args
            .windows(2)
            .find(|w| w[0] == "-filter_complex")
            .unwrap()[1]
            .clone();
        assert!(fc.contains("scale=1280:720"));
        assert!(fc.contains("anullsrc=r=48000:cl=stereo,atrim=duration=3.000"));
        assert!(fc.contains("concat=n=2:v=1:a=1[v][a]"));
    }

    #[test]
    fn real_ffmpeg_join_lossless_and_mismatched_reencode() {
        let Some(detected) = crate::ffmpeg::detect_ffmpeg(true) else {
            return;
        };
        let real_ff = PathBuf::from(&detected.ffmpeg_path);
        let real_fp = PathBuf::from(&detected.ffprobe_path);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("vt_join_real_{nanos}"));
        fs::create_dir_all(&dir).unwrap();

        // Clip 1: 320x240 H264 + AAC (with apostrophe & Bangla in filename)
        let c1 = dir.join("Clip 1's — পাঠ.mp4");
        let c2 = dir.join("Clip 2's — পাঠ.mp4");
        for target in [&c1, &c2] {
            let ok = run_hidden(
                &real_ff,
                &[
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc=size=320x240:rate=24:duration=1",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=440:duration=1",
                    "-c:v",
                    "libx264",
                    "-c:a",
                    "aac",
                    target.to_str().unwrap(),
                ],
            )
            .unwrap();
            assert!(ok.status.success());
        }

        // Lossless concat of identical clips
        let p1 = probe_media(&real_fp, &c1).unwrap();
        let p2 = probe_media(&real_fp, &c2).unwrap();
        assert!(join_differences(&[p1.clone(), p2.clone()]).is_empty());
        let list = dir.join("concat.txt");
        fs::write(&list, concat_list_text(&[p1.path.clone(), p2.path.clone()])).unwrap();
        let out_lossless = unique_path(&dir, "Clip 1's — পাঠ_joined", "mp4", &HashSet::new());
        let mut lossless_args = build_join_concat_args(&list, &p1, "mp4");
        lossless_args.insert(0, "-y".into());
        lossless_args.push(out_lossless.to_string_lossy().into_owned());
        let r1 = run_hidden(
            &real_ff,
            &lossless_args.iter().map(String::as_str).collect::<Vec<_>>(),
        )
        .unwrap();
        assert!(r1.status.success(), "lossless join failed");
        let p_lossless = probe_media(&real_fp, &out_lossless).unwrap();
        assert!(p_lossless.duration.unwrap_or(0.0) > 1.7);

        // Clip 3: Odd dimension silent clip -> Mismatched Re-encode join with Clip 1
        let c3 = dir.join("silent_odd.mp4");
        let r3 = run_hidden(
            &real_ff,
            &[
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=320x240:rate=15:duration=1",
                "-c:v",
                "libx264",
                c3.to_str().unwrap(),
            ],
        )
        .unwrap();
        assert!(r3.status.success());
        let p3 = probe_media(&real_fp, &c3).unwrap();
        assert!(!join_differences(&[p1.clone(), p3.clone()]).is_empty());

        let enc: HashSet<String> = ["libx264".into(), "aac".into()].into_iter().collect();
        let mut re_args = join_encode_args(&[p1.clone(), p3.clone()], &[p1.path, p3.path], "mkv", &enc).unwrap();
        let out_re = unique_path(&dir, "mismatched_joined", "mkv", &HashSet::new());
        re_args.insert(0, "-y".into());
        re_args.push(out_re.to_string_lossy().into_owned());
        let r_re = run_hidden(
            &real_ff,
            &re_args.iter().map(String::as_str).collect::<Vec<_>>(),
        )
        .unwrap();
        assert!(r_re.status.success(), "re-encode join failed");
        let p_re = probe_media(&real_fp, &out_re).unwrap();
        assert!(p_re.duration.unwrap_or(0.0) > 1.7);

        // Extract thumbnail helper check
        let thumb = extract_thumbnail_data_url(&real_ff, c1.to_str().unwrap(), 0.2);
        assert!(thumb.as_deref().unwrap_or("").starts_with("data:image/jpeg;base64,"));

        let _ = fs::remove_dir_all(&dir);
    }
}
