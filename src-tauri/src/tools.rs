use crate::ffmpeg::{
    codec_args_with_hw, concat_list_text, copy_problems, hw_encoder_args, probe_media,
    resolve_h264_encoder, resolve_target_folder, run_hidden, unique_path, validate_windows_stem,
    ProbedMedia, ProbedStream,
};
use crate::persistence::QueueJobStatus;
use crate::runner::{
    emit_legacy_outcome_progress, emit_log, emit_log_opt, emit_progress,
    execute_planned_jobs_inner, execute_planned_jobs_sync, run_ffmpeg_step, run_single_job,
    JobRunnerState, PlannedJob, SyncJobOutcome,
};
use crate::settings::load_settings;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CoverInput {
    pub image_path: String,
    pub mode: String, // "attach" | "prepend"
    pub duration_sec: f64,
}

fn parse_fps_or_30(fps_raw: Option<&str>) -> f64 {
    let Some(raw) = fps_raw else {
        return 30.0;
    };
    let parsed = if let Some((num_s, den_s)) = raw.split_once('/') {
        match (num_s.trim().parse::<f64>().ok(), den_s.trim().parse::<f64>().ok()) {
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

fn image_mime_and_name(img_path: &str) -> (&'static str, String) {
    let ext = Path::new(img_path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" => ("image/jpeg", "cover.jpg".to_string()),
        "webp" => ("image/webp", "cover.webp".to_string()),
        _ => ("image/png", "cover.png".to_string()),
    }
}

pub fn build_attach_cover_args(
    video_info: &ProbedMedia,
    video_src: &str,
    image_path: &str,
    ext: &str,
) -> Result<Vec<String>, String> {
    if !Path::new(image_path).is_file() {
        return Err("Selected cover image file was not found on disk.".into());
    }
    let ext_lower = ext.to_ascii_lowercase();
    if ext_lower == "mkv" {
        let (mime, fname) = image_mime_and_name(image_path);
        let mut args: Vec<String> = vec![
            "-i".into(),
            video_src.to_string(),
            "-map".into(),
            "0".into(),
            "-map".into(),
            "-0:d".into(),
            "-c".into(),
            "copy".into(),
            "-attach".into(),
            image_path.to_string(),
            "-metadata:s:t".into(),
            format!("mimetype={mime}"),
            "-metadata:s:t".into(),
            format!("filename={fname}"),
        ];
        if video_info.streams.iter().any(|s| s.codec_name == "mov_text") {
            args.extend(["-c:s".into(), "srt".into()]);
        }
        return Ok(args);
    }
    if ext_lower == "mp4" || ext_lower == "mov" {
        let v_count = video_info
            .streams
            .iter()
            .filter(|s| s.codec_type == "video")
            .count();
        return Ok(vec![
            "-i".into(),
            video_src.to_string(),
            "-i".into(),
            image_path.to_string(),
            "-map".into(),
            "0:V?".into(),
            "-map".into(),
            "0:a?".into(),
            "-map".into(),
            "1:V:0".into(),
            "-c".into(),
            "copy".into(),
            format!("-c:v:{v_count}"),
            "mjpeg".into(),
            format!("-pix_fmt:v:{v_count}"),
            "yuvj420p".into(),
            format!("-disposition:v:{v_count}"),
            "attached_pic".into(),
            "-movflags".into(),
            "+faststart".into(),
        ]);
    }
    Err(format!(
        "Lossless cover thumbnail attachment is supported in MP4, MOV, and MKV (not {}).",
        ext.to_uppercase()
    ))
}

pub fn build_prepend_opening_args_with_hw(
    info: &ProbedMedia,
    video_src: &str,
    image_path: &str,
    dur_sec: f64,
    ext: &str,
    encoders: &HashSet<String>,
    hw_accel_mode: &str,
) -> Result<Vec<String>, String> {
    if !Path::new(image_path).is_file() {
        return Err("Selected opening image file was not found on disk.".into());
    }
    if ext.eq_ignore_ascii_case("mp3") {
        return Err("Cannot prepend an opening video frame into an MP3 file.".into());
    }
    let first_v = info
        .streams
        .iter()
        .find(|s| s.codec_type == "video")
        .ok_or_else(|| "Video track is required to prepend an opening image.".to_string())?;

    let w = (first_v.width.unwrap_or(1920) / 2 * 2).max(2);
    let h = (first_v.height.unwrap_or(1080) / 2 * 2).max(2);
    let fps = parse_fps_or_30(first_v.fps.as_deref());
    let is_first_frame = dur_sec.is_finite() && dur_sec <= 0.1;
    let dur = if is_first_frame {
        1.0 / fps
    } else if dur_sec.is_finite() {
        dur_sec.clamp(0.5, 5.0)
    } else {
        1.5
    };
    let input_t = if is_first_frame { 0.5 } else { dur };
    let v0_trim = if is_first_frame {
        ",trim=end_frame=1,setpts=PTS-STARTPTS"
    } else {
        ""
    };
    let has_audio = info.streams.iter().any(|s| s.codec_type == "audio");

    let mut filter_parts = vec![
        format!(
            "[0:V:0]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps:.3}{v0_trim},format=yuv420p[v0]"
        ),
        format!(
            "[1:V:0]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps:.3},format=yuv420p[v1]"
        ),
    ];

    if has_audio {
        filter_parts.push(format!(
            "anullsrc=r=48000:cl=stereo,atrim=duration={dur:.4}[a0]"
        ));
        filter_parts.push(
            "[1:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a1]".into(),
        );
        filter_parts.push("[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]".into());
    } else {
        filter_parts.push("[v0][v1]concat=n=2:v=1:a=0[v]".into());
    }

    let mut args = vec![
        "-loop".into(),
        "1".into(),
        "-framerate".into(),
        format!("{fps:.3}"),
        "-t".into(),
        format!("{input_t:.4}"),
        "-i".into(),
        image_path.to_string(),
        "-i".into(),
        video_src.to_string(),
        "-filter_complex".into(),
        filter_parts.join(";"),
        "-map".into(),
        "[v]".into(),
    ];
    if has_audio {
        args.extend(["-map".into(), "[a]".into()]);
    }
    args.extend(codec_args_with_hw(ext, encoders, hw_accel_mode));
    Ok(args)
}

pub fn build_prepend_opening_args(
    info: &ProbedMedia,
    video_src: &str,
    image_path: &str,
    dur_sec: f64,
    ext: &str,
    encoders: &HashSet<String>,
) -> Result<Vec<String>, String> {
    build_prepend_opening_args_with_hw(
        info,
        video_src,
        image_path,
        dur_sec,
        ext,
        encoders,
        &load_settings().hw_accel_mode,
    )
}

pub fn pick_matching_video_encoder(
    codec_name: &str,
    encoders: &HashSet<String>,
) -> Option<&'static str> {
    let candidates: &[&'static str] = match codec_name {
        "h264" => &["libx264", "libopenh264", "h264_mf"],
        "hevc" => &["libx265", "hevc_mf"],
        "vp9" => &["libvpx-vp9"],
        "vp8" => &["libvpx"],
        "av1" => &["libsvtav1", "libaom-av1"],
        "mpeg4" => &["mpeg4"],
        _ => return None,
    };
    candidates.iter().copied().find(|c| encoders.contains(*c))
}

pub fn pick_matching_audio_encoder(
    codec_name: &str,
    encoders: &HashSet<String>,
) -> Option<&'static str> {
    let candidates: &[&'static str] = match codec_name {
        "aac" => &["aac", "aac_mf"],
        "mp3" => &["libmp3lame", "mp3_mf"],
        "opus" => &["libopus"],
        "vorbis" => &["libvorbis"],
        "ac3" => &["ac3"],
        "flac" => &["flac"],
        _ => return None,
    };
    candidates.iter().copied().find(|c| encoders.contains(*c))
}

fn push_video_match_args(
    args: &mut Vec<String>,
    v_enc: &str,
    ref_v: &ProbedStream,
    pix_fmt: &str,
) {
    args.extend(["-c:v".into(), v_enc.into()]);
    match v_enc {
        "libx264" => {
            args.extend(["-crf".into(), "18".into(), "-preset".into(), "fast".into()]);
            if let Some(prof) = ref_v.profile.as_deref() {
                let p_lower = prof.to_ascii_lowercase();
                if p_lower.contains("baseline") {
                    args.extend(["-profile:v".into(), "baseline".into()]);
                } else if p_lower.contains("main") {
                    args.extend(["-profile:v".into(), "main".into()]);
                } else if p_lower.contains("high") {
                    args.extend(["-profile:v".into(), "high".into()]);
                }
            }
        }
        "libx265" => {
            args.extend(["-crf".into(), "22".into(), "-preset".into(), "fast".into()]);
        }
        "libvpx-vp9" => {
            args.extend(["-crf".into(), "30".into(), "-b:v".into(), "0".into()]);
        }
        "libvpx" => {
            args.extend(["-crf".into(), "30".into(), "-b:v".into(), "4M".into()]);
        }
        "libsvtav1" => {
            args.extend(["-crf".into(), "28".into(), "-preset".into(), "8".into()]);
        }
        "libaom-av1" => {
            args.extend(["-crf".into(), "30".into(), "-b:v".into(), "0".into()]);
        }
        "mpeg4" => {
            args.extend(["-q:v".into(), "3".into()]);
        }
        _ => {
            args.extend(["-b:v".into(), "8M".into()]);
        }
    }
    args.extend(["-pix_fmt".into(), pix_fmt.to_string()]);
}

fn push_audio_match_args(args: &mut Vec<String>, a_enc: &str, ref_a: &ProbedStream) {
    let sr = ref_a.sample_rate.unwrap_or(48000);
    let ch = ref_a.channels.unwrap_or(2);
    args.extend([
        "-c:a".into(),
        a_enc.into(),
        "-ar".into(),
        sr.to_string(),
        "-ac".into(),
        ch.to_string(),
    ]);
    if a_enc != "flac" {
        args.extend(["-b:a".into(), "192k".into()]);
    }
}

/// Probes the video stream's integer track timescale (e.g. `1/90000` -> `90000`)
/// so a smart-encoded intro clip matches the main video's MP4/MOV timebase exactly.
pub fn probe_video_track_timescale(ffprobe_exe: &Path, video_path: &Path) -> Option<u32> {
    let vp = video_path.to_str()?;
    let out = run_hidden(
        ffprobe_exe,
        &[
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=time_base",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            vp,
        ],
    )
    .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().find(|l| l.contains('/'))?;
    let den = line.split('/').nth(1)?.trim().parse::<u32>().ok()?;
    if den > 0 {
        Some(den)
    } else {
        None
    }
}

/// Encodes ONLY the opening image (or 1st frame when `dur_sec <= 0.1`) into a short
/// clip matching `ref_info`'s exact video/audio streams & MP4/MOV track timescale so
/// it can be losslessly concatenated without re-encoding the main video.
pub fn build_smart_intro_args(
    ref_info: &ProbedMedia,
    image_path: &str,
    dur_sec: f64,
    ext: &str,
    encoders: &HashSet<String>,
    video_timescale: Option<u32>,
) -> Option<Vec<String>> {
    if !Path::new(image_path).is_file() || ext.eq_ignore_ascii_case("mp3") {
        return None;
    }
    if !copy_problems(ref_info, ext).is_empty() {
        return None;
    }
    let ref_v = ref_info.streams.iter().find(|s| s.codec_type == "video")?;
    let v_enc = pick_matching_video_encoder(&ref_v.codec_name, encoders)?;
    let ref_a = ref_info.streams.iter().find(|s| s.codec_type == "audio");
    let a_enc = if let Some(a) = ref_a {
        Some(pick_matching_audio_encoder(&a.codec_name, encoders)?)
    } else {
        None
    };

    let w = (ref_v.width.unwrap_or(1920) / 2 * 2).max(2);
    let h = (ref_v.height.unwrap_or(1080) / 2 * 2).max(2);
    let fps = parse_fps_or_30(ref_v.fps.as_deref());
    let pix_fmt = ref_v.pix_fmt.as_deref().unwrap_or("yuv420p");
    let is_first_frame = dur_sec.is_finite() && dur_sec <= 0.1;
    let dur = if is_first_frame {
        1.0 / fps
    } else if dur_sec.is_finite() {
        dur_sec.clamp(0.5, 5.0)
    } else {
        1.5
    };
    let input_t = if is_first_frame { 0.5 } else { dur };
    let v_trim = if is_first_frame {
        ",trim=end_frame=1,setpts=PTS-STARTPTS"
    } else {
        ""
    };

    let vf = format!(
        "scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps:.3}{v_trim},format={pix_fmt}"
    );
    let mut args = vec![
        "-loop".into(),
        "1".into(),
        "-framerate".into(),
        format!("{fps:.3}"),
        "-t".into(),
        format!("{input_t:.4}"),
        "-i".into(),
        image_path.to_string(),
    ];

    if let Some(a) = ref_a {
        let sr = a.sample_rate.unwrap_or(48000);
        let ch = a.channels.unwrap_or(2);
        let layout = if ch == 1 { "mono" } else { "stereo" };
        args.extend([
            "-f".into(),
            "lavfi".into(),
            "-t".into(),
            format!("{dur:.4}"),
            "-i".into(),
            format!("anullsrc=r={sr}:cl={layout}"),
        ]);
    }

    args.extend(["-map".into(), "0:V:0".into()]);
    if ref_a.is_some() {
        args.extend(["-map".into(), "1:a:0".into()]);
    }
    args.extend(["-vf".into(), vf]);
    if is_first_frame {
        args.extend(["-frames:v".into(), "1".into()]);
    }
    push_video_match_args(&mut args, v_enc, ref_v, pix_fmt);

    if let (Some(a), Some(ae)) = (ref_a, a_enc) {
        push_audio_match_args(&mut args, ae, a);
    }

    if ext.eq_ignore_ascii_case("mp4") || ext.eq_ignore_ascii_case("mov") {
        if let Some(ts) = video_timescale {
            args.extend(["-video_track_timescale".into(), ts.to_string()]);
        }
        args.extend(["-movflags".into(), "+faststart".into()]);
    }
    if !is_first_frame {
        args.extend(["-shortest".into()]);
    }
    Some(args)
}

/// Returns the container's playable duration span accounting for non-zero `start_time`.
/// Matroska reports `format.duration` as `end_pts`, so B-frame `-avoid_negative_ts make_zero`
/// shifts artificially inflate `format.duration` relative to actual content length.
fn playable_duration_sec(info: &ProbedMedia) -> f64 {
    let raw = info.duration.unwrap_or(0.0);
    if !raw.is_finite() || raw <= 0.0 {
        return 0.0;
    }
    let start = if info.start_time.is_finite() && info.start_time > 0.0 {
        info.start_time
    } else {
        0.0
    };
    let span = raw - start;
    if span > 0.0 {
        span
    } else {
        raw
    }
}

pub(crate) fn smart_intro_output_ok(
    base_info: &ProbedMedia,
    out_info: &ProbedMedia,
    intro_dur: f64,
    has_audio: bool,
    is_first_frame: bool,
) -> (bool, f64, f64, f64, bool, bool) {
    let has_v = out_info.streams.iter().any(|s| s.codec_type == "video");
    let has_a = !has_audio || out_info.streams.iter().any(|s| s.codec_type == "audio");
    let main_span = playable_duration_sec(base_info);
    let out_span = playable_duration_sec(out_info);
    let min_ok = if main_span > 0.2 {
        if is_first_frame {
            // Matroska rounds timestamps to 1ms and AAC priming can shift start_time;
            // verify the video wasn't truncated and actually grew by at least a few ms.
            main_span + (intro_dur * 0.25).min(0.005)
        } else {
            main_span + intro_dur * 0.25
        }
    } else {
        intro_dur * 0.5
    };
    (
        has_v && has_a && out_span >= min_ok,
        out_span,
        main_span,
        min_ok,
        has_v,
        has_a,
    )
}

/// Fast smart intro prepend:
/// 1) Encodes ONLY the short opening image (or 1st frame) matching the main video's
///    stream parameters & MP4/MOV track timescale.
/// 2) Losslessly concatenates `[intro, main_video]` via `-f concat -c copy`.
/// 3) Validates output video/audio/duration; automatically falls back to GPU-accelerated
///    full concat (with automatic CPU retry) if smart matching or lossless concat fails.
#[allow(clippy::too_many_arguments)]
pub(crate) fn run_smart_prepend_intro_sync(
    app: Option<&tauri::AppHandle>,
    runner: &JobRunnerState,
    ffmpeg_exe: &Path,
    ffprobe_exe: &Path,
    base_info: &ProbedMedia,
    src_path: &str,
    image_path: &str,
    dur_sec: f64,
    ext: &str,
    encoders: &HashSet<String>,
    final_out: &Path,
    label: &str,
    base_pct: i32,
    span_pct: i32,
) -> bool {
    let fps = base_info
        .streams
        .iter()
        .find(|s| s.codec_type == "video")
        .map(|s| parse_fps_or_30(s.fps.as_deref()))
        .unwrap_or(30.0);
    let is_first_frame = dur_sec.is_finite() && dur_sec <= 0.1;
    let dur = if is_first_frame {
        1.0 / fps
    } else if dur_sec.is_finite() {
        dur_sec.clamp(0.5, 5.0)
    } else {
        1.5
    };
    let main_dur = base_info.duration.unwrap_or(0.0);
    let total_dur = (main_dur + dur).max(0.01);
    let has_audio = base_info.streams.iter().any(|s| s.codec_type == "audio");

    let timescale = if ext.eq_ignore_ascii_case("mp4") || ext.eq_ignore_ascii_case("mov") {
        probe_video_track_timescale(ffprobe_exe, Path::new(src_path))
    } else {
        None
    };

    // Attempt 1: Smart image-only encode + lossless concat copy
    if let Some(intro_args) =
        build_smart_intro_args(base_info, image_path, dur_sec, ext, encoders, timescale)
    {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp_dir =
            std::env::temp_dir().join(format!("purecut_intro_{}_{}", std::process::id(), stamp));
        if fs::create_dir_all(&temp_dir).is_ok() {
            let intro_clip = temp_dir.join(format!("intro.{ext}"));
            let list_path = temp_dir.join("concat.txt");

            let s1_span = (span_pct / 2).max(1);
            let s2_span = (span_pct - s1_span).max(1);
            emit_log_opt(
                app,
                "info",
                "Smart mode: encoding only the thumbnail frame and joining losslessly (main video copied untouched)…",
            );
            let j_intro = PlannedJob {
                label: "Encoding thumbnail frame".into(),
                args: intro_args,
                output_path: intro_clip.clone(),
                duration: Some(dur.max(0.05)),
            };
            let intro_ok = run_ffmpeg_step(app, runner, ffmpeg_exe, &j_intro, base_pct, s1_span);
            let mut smart_ok = false;
            let mut fail_reason = if intro_ok {
                String::new()
            } else {
                "intro encode failed".to_string()
            };

            if intro_ok && !runner.cancelled.load(Ordering::SeqCst) {
                let list_body = concat_list_text(&[
                    intro_clip.to_string_lossy().into_owned(),
                    src_path.to_string(),
                ]);
                if fs::write(&list_path, list_body).is_ok() {
                    let mut c_args = vec![
                        "-f".into(),
                        "concat".into(),
                        "-safe".into(),
                        "0".into(),
                        "-i".into(),
                        list_path.to_string_lossy().into_owned(),
                        "-map".into(),
                        "0:V:0".into(),
                        "-map".into(),
                        "0:a?".into(),
                        "-c".into(),
                        "copy".into(),
                    ];
                    if ext.eq_ignore_ascii_case("mp4") || ext.eq_ignore_ascii_case("mov") {
                        c_args.extend(["-movflags".into(), "+faststart".into()]);
                    }
                    let j_concat = PlannedJob {
                        label: label.to_string(),
                        args: c_args,
                        output_path: final_out.to_path_buf(),
                        duration: Some(total_dur),
                    };
                    if run_ffmpeg_step(
                        app,
                        runner,
                        ffmpeg_exe,
                        &j_concat,
                        base_pct + s1_span,
                        s2_span,
                    ) {
                        match probe_media(ffprobe_exe, final_out) {
                            Ok(out_info) => {
                                let (ok, out_span, main_span, min_ok, has_v, has_a) =
                                    smart_intro_output_ok(
                                        base_info,
                                        &out_info,
                                        dur,
                                        has_audio,
                                        is_first_frame,
                                    );
                                if ok {
                                    smart_ok = true;
                                } else {
                                    fail_reason = format!(
                                        "validation failed (v={has_v}, a={has_a}, out={out_span:.3}s, base={main_span:.3}s, min={min_ok:.3}s)"
                                    );
                                }
                            }
                            Err(e) => {
                                fail_reason = format!("output probe failed: {e}");
                            }
                        }
                    } else {
                        fail_reason = "lossless concat copy failed".to_string();
                    }
                } else {
                    fail_reason = "could not write concat list".to_string();
                }
            }

            let _ = fs::remove_dir_all(&temp_dir);
            if smart_ok {
                return true;
            }
            if runner.cancelled.load(Ordering::SeqCst) {
                let _ = fs::remove_file(final_out);
                return false;
            }
            let _ = fs::remove_file(final_out);
            emit_log_opt(
                app,
                "warn",
                format!(
                    "Smart lossless thumbnail concat fell back ({fail_reason}) — running full encode…"
                ),
            );
        }
    }

    // Attempt 2: Full concat fallback using user's GPU preference (default "auto").
    // `run_ffmpeg_step` handles cached working-GPU selection and automatic CPU recovery.
    let hw_mode = load_settings().hw_accel_mode;
    let (chosen_enc, _is_hw) = resolve_h264_encoder(encoders, &hw_mode);
    match build_prepend_opening_args_with_hw(
        base_info, src_path, image_path, dur_sec, ext, encoders, &hw_mode,
    ) {
        Ok(args) => {
            emit_log_opt(app, "info", format!("Intro concat encoder: {chosen_enc}"));
            let fb_job = PlannedJob {
                label: label.to_string(),
                args,
                output_path: final_out.to_path_buf(),
                duration: Some(total_dur),
            };
            run_ffmpeg_step(app, runner, ffmpeg_exe, &fb_job, base_pct, span_pct)
        }
        Err(e) => {
            emit_log_opt(app, "error", e);
            false
        }
    }
}

/// Encodes a single mismatched clip to match `ref_info`'s stream parameters (and
/// optional MP4/MOV track timescale) for smart lossless concat joining.
pub fn build_smart_match_clip_args(
    clip_info: &ProbedMedia,
    clip_src: &str,
    ref_info: &ProbedMedia,
    ext: &str,
    encoders: &HashSet<String>,
    video_timescale: Option<u32>,
) -> Option<Vec<String>> {
    if !copy_problems(ref_info, ext).is_empty() {
        return None;
    }
    if !clip_info.streams.iter().any(|s| s.codec_type == "video") {
        return None;
    }
    let ref_v = ref_info.streams.iter().find(|s| s.codec_type == "video")?;
    let v_enc = pick_matching_video_encoder(&ref_v.codec_name, encoders)?;
    let ref_a = ref_info.streams.iter().find(|s| s.codec_type == "audio");
    let a_enc = if let Some(a) = ref_a {
        Some(pick_matching_audio_encoder(&a.codec_name, encoders)?)
    } else {
        None
    };

    let w = (ref_v.width.unwrap_or(1920) / 2 * 2).max(2);
    let h = (ref_v.height.unwrap_or(1080) / 2 * 2).max(2);
    let fps = parse_fps_or_30(ref_v.fps.as_deref());
    let pix_fmt = ref_v.pix_fmt.as_deref().unwrap_or("yuv420p");

    let vf = format!(
        "scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps:.3},format={pix_fmt}"
    );
    let mut args = vec!["-i".into(), clip_src.to_string()];

    let clip_has_audio = clip_info.streams.iter().any(|s| s.codec_type == "audio");
    let mut needs_null_audio = false;
    if let Some(a) = ref_a {
        if !clip_has_audio {
            needs_null_audio = true;
            let sr = a.sample_rate.unwrap_or(48000);
            let ch = a.channels.unwrap_or(2);
            let layout = if ch == 1 { "mono" } else { "stereo" };
            let dur = clip_info.duration.unwrap_or(0.5).max(0.05);
            args.extend([
                "-f".into(),
                "lavfi".into(),
                "-t".into(),
                format!("{dur:.3}"),
                "-i".into(),
                format!("anullsrc=r={sr}:cl={layout}"),
            ]);
        }
    }

    args.extend(["-map".into(), "0:V:0".into()]);
    if ref_a.is_some() {
        args.extend([
            "-map".into(),
            if needs_null_audio { "1:a:0" } else { "0:a:0" }.into(),
        ]);
    }
    args.extend(["-vf".into(), vf]);
    push_video_match_args(&mut args, v_enc, ref_v, pix_fmt);

    if let (Some(a), Some(ae)) = (ref_a, a_enc) {
        push_audio_match_args(&mut args, ae, a);
    }

    if ext.eq_ignore_ascii_case("mp4") || ext.eq_ignore_ascii_case("mov") {
        if let Some(ts) = video_timescale {
            args.extend(["-video_track_timescale".into(), ts.to_string()]);
        }
        args.extend(["-movflags".into(), "+faststart".into()]);
    }
    Some(args)
}

pub fn save_frame_image(
    app: &tauri::AppHandle,
    ffmpeg_path: &str,
    input_path: &str,
    timestamp: f64,
    format: &str,
    quality: &str,
    output_stem: &str,
    output_dir: &str,
) -> Result<String, String> {
    validate_windows_stem(output_stem)?;
    if !timestamp.is_finite() {
        return Err("Snapshot timestamp must be a finite number.".to_string());
    }
    let ext = match format.trim().to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => "jpg",
        "webp" => "webp",
        _ => "png",
    };
    let target_folder = resolve_target_folder(input_path, output_dir)?;
    let out_path = unique_path(&target_folder, output_stem, ext, &HashSet::new());
    let out_str = out_path.to_string_lossy().into_owned();
    let ts = format!("{:.3}", timestamp.max(0.0));

    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-nostdin".into(),
        "-n".into(),
        "-loglevel".into(),
        "error".into(),
        "-ss".into(),
        ts,
        "-i".into(),
        input_path.into(),
        "-frames:v".into(),
        "1".into(),
    ];
    if ext == "jpg" {
        let q = match quality.trim().to_ascii_lowercase().as_str() {
            "high" => "2",
            "small" => "8",
            _ => "4",
        };
        args.extend(["-q:v".into(), q.into()]);
    } else if ext == "webp" {
        let q = match quality.trim().to_ascii_lowercase().as_str() {
            "high" => "92",
            "small" => "70",
            _ => "84",
        };
        args.extend(["-q:v".into(), q.into()]);
    }
    args.push(out_str.clone());

    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let res = run_hidden(Path::new(ffmpeg_path), &arg_refs)
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;

    if !res.status.success() || !out_path.is_file() {
        let _ = fs::remove_file(&out_path);
        let msg = String::from_utf8_lossy(&res.stderr).trim().to_string();
        return Err(if msg.is_empty() {
            "Failed to save frame image.".into()
        } else {
            msg
        });
    }

    emit_log(app, "success", format!("Saved frame: {out_str}"));
    emit_progress(
        app,
        "success",
        "Saved",
        100,
        Some(out_str.clone()),
        Some(1),
        None,
    );
    Ok(out_str)
}

pub fn save_frame_png(
    app: &tauri::AppHandle,
    ffmpeg_path: &str,
    input_path: &str,
    timestamp: f64,
    output_stem: &str,
    output_dir: &str,
) -> Result<String, String> {
    save_frame_image(
        app,
        ffmpeg_path,
        input_path,
        timestamp,
        "png",
        "high",
        output_stem,
        output_dir,
    )
}

pub fn build_compress_args_with_hw(
    info: &ProbedMedia,
    src_path: &str,
    preset: &str,
    target_size_mb: f64,
    max_height: u32,
    allow_upscale: bool,
    ext: &str,
    encoders: &HashSet<String>,
    hw_accel_mode: &str,
) -> Result<(Vec<String>, &'static str, bool), String> {
    if !info.streams.iter().any(|s| s.codec_type == "video") {
        return Err("Compress requires a video stream.".into());
    }
    let has_audio = info.streams.iter().any(|s| s.codec_type == "audio");
    let scale_filter = if max_height > 0 {
        if allow_upscale {
            format!(
                "scale=-2:{max_height}:flags=lanczos,scale=trunc(iw/2)*2:trunc(ih/2)*2"
            )
        } else {
            format!(
                "scale=-2:'min(ih,{max_height})',scale=trunc(iw/2)*2:trunc(ih/2)*2"
            )
        }
    } else {
        "scale=trunc(iw/2)*2:trunc(ih/2)*2".to_string()
    };

    let mut args = vec![
        "-i".into(),
        src_path.to_string(),
        "-map".into(),
        "0:V:0".into(),
        "-map".into(),
        "0:a?".into(),
        "-vf".into(),
        scale_filter,
        "-fps_mode".into(),
        "vfr".into(),
    ];

    let (v_enc, is_hw) = resolve_h264_encoder(encoders, hw_accel_mode);
    let pix_fmt = if v_enc == "h264_qsv" {
        "nv12"
    } else {
        "yuv420p"
    };

    let mut audio_kbps = 128u32;
    if preset == "target" {
        let dur = info.duration.unwrap_or(0.0);
        if dur <= 0.5 {
            return Err("Target size mode requires known video duration.".into());
        }
        let target_bits = (target_size_mb.max(1.0) * 1024.0 * 1024.0 * 8.0) * 0.92;
        let total_kbps = target_bits / dur / 1000.0;
        if total_kbps < 400.0 && has_audio {
            audio_kbps = 96;
        }
        let reserved_audio = if has_audio { audio_kbps as f64 } else { 0.0 };
        let v_kbps = (total_kbps - reserved_audio).max(120.0).round() as u32;
        args.extend(["-c:v".into(), v_enc.into()]);
        match v_enc {
            "h264_nvenc" => args.extend(["-preset".into(), "p4".into(), "-rc".into(), "vbr".into()]),
            "h264_qsv" => args.extend(["-preset".into(), "medium".into()]),
            "h264_amf" => args.extend(["-quality".into(), "balanced".into()]),
            "libx264" => args.extend(["-preset".into(), "medium".into()]),
            _ => {}
        }
        args.extend([
            "-b:v".into(),
            format!("{v_kbps}k"),
            "-maxrate".into(),
            format!("{}k", (v_kbps * 3) / 2),
            "-bufsize".into(),
            format!("{}k", v_kbps * 2),
            "-pix_fmt".into(),
            pix_fmt.into(),
        ]);
    } else {
        let (crf, fallback_bv, x264_preset) = match preset {
            "high" => (20u32, "6M", "medium"),
            "small" => (29u32, "1800k", "slow"),
            _ => (24u32, "3500k", "medium"),
        };
        if preset == "small" {
            audio_kbps = 96;
        } else if preset == "high" {
            audio_kbps = 160;
        }
        if v_enc == "libx264" {
            args.extend([
                "-c:v".into(),
                "libx264".into(),
                "-crf".into(),
                crf.to_string(),
                "-preset".into(),
                x264_preset.into(),
            ]);
        } else if matches!(v_enc, "h264_nvenc" | "h264_qsv" | "h264_amf") {
            args.extend(hw_encoder_args(v_enc, crf));
        } else {
            args.extend(["-c:v".into(), v_enc.into(), "-b:v".into(), fallback_bv.into()]);
        }
        args.extend(["-pix_fmt".into(), pix_fmt.into()]);
    }

    if has_audio {
        let a_enc = if encoders.contains("aac") { "aac" } else { "aac_mf" };
        args.extend([
            "-c:a".into(),
            a_enc.into(),
            "-b:a".into(),
            format!("{audio_kbps}k"),
        ]);
    }
    if ext == "mp4" {
        args.extend(["-movflags".into(), "+faststart".into()]);
    }
    Ok((args, v_enc, is_hw))
}

#[allow(clippy::too_many_arguments)]
pub fn build_compress_args(
    info: &ProbedMedia,
    src_path: &str,
    preset: &str,
    target_size_mb: f64,
    max_height: u32,
    allow_upscale: bool,
    ext: &str,
    encoders: &HashSet<String>,
) -> Result<Vec<String>, String> {
    build_compress_args_with_hw(
        info,
        src_path,
        preset,
        target_size_mb,
        max_height,
        allow_upscale,
        ext,
        encoders,
        &load_settings().hw_accel_mode,
    )
    .map(|(args, _, _)| args)
}

fn run_planned_tool_sync(
    app: &tauri::AppHandle,
    runner: &JobRunnerState,
    ffmpeg_path: &str,
    plan_res: Result<PlannedJob, String>,
) -> SyncJobOutcome {
    match plan_res {
        Ok(job) => execute_planned_jobs_sync(app, runner, Path::new(ffmpeg_path), vec![job]),
        Err(err) => {
            emit_log(app, "error", &err);
            SyncJobOutcome {
                status: QueueJobStatus::Failed,
                output_path: None,
                output_count: None,
                error_message: Some(err),
                item_results: Vec::new(),
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn plan_compress_job_with_hw(
    ffprobe_path: &str,
    encoders: &[String],
    input_path: &str,
    preset: &str,
    target_size_mb: f64,
    max_height: u32,
    allow_upscale: bool,
    ext: &str,
    hw_accel_mode: &str,
    output_stem: &str,
    output_dir: &str,
) -> Result<(PlannedJob, &'static str, bool), String> {
    validate_windows_stem(output_stem)?;
    let info = probe_media(Path::new(ffprobe_path), Path::new(input_path))?;
    let target_folder = resolve_target_folder(input_path, output_dir)?;
    let out_path = unique_path(&target_folder, output_stem, ext, &HashSet::new());
    let enc_set: HashSet<String> = encoders.iter().cloned().collect();
    let (args, encoder, is_hw) = build_compress_args_with_hw(
        &info,
        input_path,
        preset,
        target_size_mb,
        max_height,
        allow_upscale,
        ext,
        &enc_set,
        hw_accel_mode,
    )?;

    Ok((
        PlannedJob {
            label: format!("Compressing {} ({encoder})", info.file_name),
            args,
            output_path: out_path,
            duration: info.duration,
        },
        encoder,
        is_hw,
    ))
}

#[allow(clippy::too_many_arguments)]
pub fn run_compress_export_sync(
    app: &tauri::AppHandle,
    runner: &JobRunnerState,
    ffmpeg_path: &str,
    ffprobe_path: &str,
    encoders: &[String],
    input_path: &str,
    preset: &str,
    target_size_mb: f64,
    max_height: u32,
    allow_upscale: bool,
    ext: &str,
    output_stem: &str,
    output_dir: &str,
) -> SyncJobOutcome {
    let hw_mode = load_settings().hw_accel_mode;
    let first = plan_compress_job_with_hw(
        ffprobe_path,
        encoders,
        input_path,
        preset,
        target_size_mb,
        max_height,
        allow_upscale,
        ext,
        &hw_mode,
        output_stem,
        output_dir,
    );
    let (job, encoder, _is_hw) = match first {
        Ok(tuple) => tuple,
        Err(msg) => {
            emit_log(app, "error", &msg);
            return SyncJobOutcome {
                status: QueueJobStatus::Failed,
                output_path: None,
                output_count: None,
                error_message: Some(msg),
                item_results: Vec::new(),
            };
        }
    };
    emit_log(app, "info", format!("Compress encoder: {encoder}"));
    // `run_ffmpeg_step` handles cached working-GPU selection and automatic CPU recovery.
    execute_planned_jobs_sync(app, runner, Path::new(ffmpeg_path), vec![job])
}

#[allow(clippy::too_many_arguments)]
pub fn run_compress_export(
    app: tauri::AppHandle,
    runner: std::sync::Arc<JobRunnerState>,
    ffmpeg_path: String,
    ffprobe_path: String,
    encoders: Vec<String>,
    input_path: String,
    preset: String,
    target_size_mb: f64,
    max_height: u32,
    allow_upscale: bool,
    ext: String,
    output_stem: String,
    output_dir: String,
) -> Result<(), String> {
    if runner.running.swap(true, Ordering::SeqCst) {
        return Err("Another FFmpeg job is already running.".into());
    }
    runner.cancelled.store(false, Ordering::SeqCst);
    std::thread::spawn(move || {
        let outcome = run_compress_export_sync(
            &app,
            &runner,
            &ffmpeg_path,
            &ffprobe_path,
            &encoders,
            &input_path,
            &preset,
            target_size_mb,
            max_height,
            allow_upscale,
            &ext,
            &output_stem,
            &output_dir,
        );
        runner.running.store(false, Ordering::SeqCst);
        emit_legacy_outcome_progress(&app, &outcome);
    });
    Ok(())
}

pub fn build_gif_args(
    src_path: &str,
    start: f64,
    end: f64,
    fps: u32,
    width: u32,
) -> Result<Vec<String>, String> {
    if !start.is_finite() || !end.is_finite() || end <= start + 0.05 {
        return Err("GIF end time must be after start time.".into());
    }
    let clean_fps = fps.clamp(5, 30);
    let clean_w = width.clamp(160, 1280);
    let len = (end - start).max(0.05);
    let vf = format!(
        "fps={clean_fps},scale={clean_w}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer"
    );
    let mut args = Vec::new();
    if start > 0.0 {
        args.extend(["-ss".into(), format!("{start:.3}")]);
    }
    args.extend([
        "-i".into(),
        src_path.to_string(),
        "-t".into(),
        format!("{len:.3}"),
        "-vf".into(),
        vf,
        "-loop".into(),
        "0".into(),
    ]);
    Ok(args)
}

#[allow(clippy::too_many_arguments)]
fn plan_gif_job(
    ffprobe_path: &str,
    input_path: &str,
    start: f64,
    end: f64,
    fps: u32,
    width: u32,
    output_stem: &str,
    output_dir: &str,
) -> Result<PlannedJob, String> {
    validate_windows_stem(output_stem)?;
    let info = probe_media(Path::new(ffprobe_path), Path::new(input_path))?;
    if !info.streams.iter().any(|s| s.codec_type == "video") {
        return Err("GIF export requires a video stream.".into());
    }
    let final_end = info.duration.map_or(end, |d| end.min(d));
    let args = build_gif_args(input_path, start, final_end, fps, width)?;
    let target_folder = resolve_target_folder(input_path, output_dir)?;
    let out_path = unique_path(&target_folder, output_stem, "gif", &HashSet::new());

    Ok(PlannedJob {
        label: "Creating GIF".into(),
        args,
        output_path: out_path,
        duration: Some((final_end - start).max(0.05)),
    })
}

#[allow(clippy::too_many_arguments)]
pub fn run_gif_export_sync(
    app: &tauri::AppHandle,
    runner: &JobRunnerState,
    ffmpeg_path: &str,
    ffprobe_path: &str,
    input_path: &str,
    start: f64,
    end: f64,
    fps: u32,
    width: u32,
    output_stem: &str,
    output_dir: &str,
) -> SyncJobOutcome {
    let plan_res = plan_gif_job(
        ffprobe_path,
        input_path,
        start,
        end,
        fps,
        width,
        output_stem,
        output_dir,
    );
    run_planned_tool_sync(app, runner, ffmpeg_path, plan_res)
}

#[allow(clippy::too_many_arguments)]
pub fn run_gif_export(
    app: tauri::AppHandle,
    runner: std::sync::Arc<JobRunnerState>,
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
    let job = plan_gif_job(
        &ffprobe_path,
        &input_path,
        start,
        end,
        fps,
        width,
        &output_stem,
        &output_dir,
    )?;

    run_single_job(
        app,
        runner,
        ffmpeg_path,
        job.label,
        job.args,
        job.output_path,
        job.duration,
    )
}

#[allow(clippy::too_many_arguments)]
fn plan_audio_tool_job(
    ffprobe_path: &str,
    encoders: &[String],
    input_path: &str,
    action: &str,
    extract_format: &str,
    output_stem: &str,
    output_dir: &str,
) -> Result<PlannedJob, String> {
    validate_windows_stem(output_stem)?;
    let info = probe_media(Path::new(ffprobe_path), Path::new(input_path))?;
    let enc_set: HashSet<String> = encoders.iter().cloned().collect();
    let target_folder = resolve_target_folder(input_path, output_dir)?;

    if action == "remove" {
        if !info.streams.iter().any(|s| s.codec_type == "video") {
            return Err("Remove Audio requires a file with a video track.".into());
        }
        let ext = if info.ext.is_empty() { "mkv" } else { info.ext.as_str() };
        let out_path = unique_path(&target_folder, output_stem, ext, &HashSet::new());
        let args = vec![
            "-i".into(),
            input_path.to_string(),
            "-map".into(),
            "0".into(),
            "-map".into(),
            "-0:a".into(),
            "-map".into(),
            "-0:d".into(),
            "-c".into(),
            "copy".into(),
        ];
        return Ok(PlannedJob {
            label: format!("Removing audio from {}", info.file_name),
            args,
            output_path: out_path,
            duration: info.duration,
        });
    }

    let audio = info
        .streams
        .iter()
        .find(|s| s.codec_type == "audio")
        .ok_or_else(|| "Selected file has no audio track to extract.".to_string())?;

    let ext = match extract_format {
        "m4a" | "flac" | "wav" => extract_format,
        _ => "mp3",
    };
    let out_path = unique_path(&target_folder, output_stem, ext, &HashSet::new());
    let mut args = vec![
        "-i".into(),
        input_path.to_string(),
        "-vn".into(),
        "-map".into(),
        "0:a:0".into(),
    ];

    match ext {
        "mp3" => {
            if audio.codec_name == "mp3" {
                args.extend(["-c:a".into(), "copy".into()]);
            } else {
                let enc = if enc_set.contains("libmp3lame") {
                    "libmp3lame"
                } else {
                    "mp3_mf"
                };
                args.extend(["-c:a".into(), enc.into(), "-b:a".into(), "192k".into()]);
            }
        }
        "m4a" => {
            if audio.codec_name == "aac" {
                args.extend(["-c:a".into(), "copy".into()]);
            } else {
                args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
            }
            args.extend(["-movflags".into(), "+faststart".into()]);
        }
        "flac" => {
            args.extend(["-c:a".into(), "flac".into()]);
        }
        "wav" => {
            args.extend(["-c:a".into(), "pcm_s16le".into()]);
        }
        _ => {}
    }

    Ok(PlannedJob {
        label: format!("Extracting {} audio", ext.to_uppercase()),
        args,
        output_path: out_path,
        duration: info.duration,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn run_audio_tool_export_sync(
    app: &tauri::AppHandle,
    runner: &JobRunnerState,
    ffmpeg_path: &str,
    ffprobe_path: &str,
    encoders: &[String],
    input_path: &str,
    action: &str,
    extract_format: &str,
    output_stem: &str,
    output_dir: &str,
) -> SyncJobOutcome {
    let plan_res = plan_audio_tool_job(
        ffprobe_path,
        encoders,
        input_path,
        action,
        extract_format,
        output_stem,
        output_dir,
    );
    run_planned_tool_sync(app, runner, ffmpeg_path, plan_res)
}

#[allow(clippy::too_many_arguments)]
pub fn run_audio_tool_export(
    app: tauri::AppHandle,
    runner: std::sync::Arc<JobRunnerState>,
    ffmpeg_path: String,
    ffprobe_path: String,
    encoders: Vec<String>,
    input_path: String,
    action: String, // "extract" | "remove"
    extract_format: String,
    output_stem: String,
    output_dir: String,
) -> Result<(), String> {
    let job = plan_audio_tool_job(
        &ffprobe_path,
        &encoders,
        &input_path,
        &action,
        &extract_format,
        &output_stem,
        &output_dir,
    )?;

    run_single_job(
        app,
        runner,
        ffmpeg_path,
        job.label,
        job.args,
        job.output_path,
        job.duration,
    )
}

#[allow(clippy::too_many_arguments)]
fn plan_cover_tool_job(
    ffprobe_path: &str,
    encoders: &[String],
    input_path: &str,
    cover: &CoverInput,
    output_stem: &str,
    output_dir: &str,
) -> Result<PlannedJob, String> {
    validate_windows_stem(output_stem)?;
    let info = probe_media(Path::new(ffprobe_path), Path::new(input_path))?;
    if !info.streams.iter().any(|s| s.codec_type == "video") {
        return Err("Video track is required to add a cover or thumbnail.".into());
    }
    if !Path::new(&cover.image_path).is_file() {
        return Err("Selected image file was not found on disk.".into());
    }
    let ext = match info.ext.to_lowercase().as_str() {
        "mkv" => "mkv",
        "mov" => "mov",
        _ => "mp4",
    };
    let target_folder = resolve_target_folder(&info.path, output_dir)?;
    let out_path = unique_path(&target_folder, output_stem, ext, &HashSet::new());
    let enc_set: HashSet<String> = encoders.iter().cloned().collect();

    let (label, args, dur) = if cover.mode == "prepend" {
        let args = build_prepend_opening_args(
            &info,
            input_path,
            &cover.image_path,
            cover.duration_sec,
            ext,
            &enc_set,
        )?;
        (
            "Adding thumbnail".to_string(),
            args,
            info.duration.map(|d| (d + cover.duration_sec).max(0.01)),
        )
    } else {
        let args = build_attach_cover_args(&info, input_path, &cover.image_path, ext)?;
        ("Attaching cover art".to_string(), args, info.duration)
    };

    Ok(PlannedJob {
        label,
        args,
        output_path: out_path,
        duration: dur,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn run_cover_tool_export_sync(
    app: &tauri::AppHandle,
    runner: &JobRunnerState,
    ffmpeg_path: &str,
    ffprobe_path: &str,
    encoders: &[String],
    input_path: &str,
    cover: &CoverInput,
    output_stem: &str,
    output_dir: &str,
) -> SyncJobOutcome {
    if cover.mode == "prepend" {
        let setup = (|| -> Result<(ProbedMedia, &'static str, PathBuf), String> {
            validate_windows_stem(output_stem)?;
            let info = probe_media(Path::new(ffprobe_path), Path::new(input_path))?;
            if !info.streams.iter().any(|s| s.codec_type == "video") {
                return Err("Adding a thumbnail requires a video stream.".into());
            }
            if !Path::new(&cover.image_path).is_file() {
                return Err("Selected image file was not found on disk.".into());
            }
            let ext = match info.ext.to_lowercase().as_str() {
                "mkv" => "mkv",
                "mov" => "mov",
                _ => "mp4",
            };
            let target_folder = resolve_target_folder(&info.path, output_dir)?;
            let out_path = unique_path(&target_folder, output_stem, ext, &HashSet::new());
            Ok((info, ext, out_path))
        })();

        let (info, ext, out_path) = match setup {
            Ok(t) => t,
            Err(err) => {
                emit_log(app, "error", &err);
                return SyncJobOutcome {
                    status: QueueJobStatus::Failed,
                    output_path: None,
                    output_count: None,
                    error_message: Some(err),
                    item_results: Vec::new(),
                };
            }
        };

        let enc_set: HashSet<String> = encoders.iter().cloned().collect();
        let ok = run_smart_prepend_intro_sync(
            Some(app),
            runner,
            Path::new(ffmpeg_path),
            Path::new(ffprobe_path),
            &info,
            input_path,
            &cover.image_path,
            cover.duration_sec,
            ext,
            &enc_set,
            &out_path,
            "Adding thumbnail",
            0,
            100,
        );
        if ok {
            let out_str = out_path.to_string_lossy().into_owned();
            emit_log(app, "success", format!("Saved: {out_str}"));
            return SyncJobOutcome {
                status: QueueJobStatus::Completed,
                output_path: Some(out_str),
                output_count: Some(1),
                error_message: None,
                item_results: Vec::new(),
            };
        }
        let cancelled = runner.cancelled.load(Ordering::SeqCst);
        let _ = fs::remove_file(&out_path);
        return SyncJobOutcome {
            status: if cancelled {
                QueueJobStatus::Cancelled
            } else {
                QueueJobStatus::Failed
            },
            output_path: None,
            output_count: None,
            error_message: if cancelled {
                Some("Cancelled".into())
            } else {
                Some("FFmpeg failed. Check the log drawer for details.".into())
            },
            item_results: Vec::new(),
        };
    }

    let plan_res = plan_cover_tool_job(
        ffprobe_path,
        encoders,
        input_path,
        cover,
        output_stem,
        output_dir,
    );
    run_planned_tool_sync(app, runner, ffmpeg_path, plan_res)
}

#[allow(clippy::too_many_arguments)]
pub fn run_cover_tool_export(
    app: tauri::AppHandle,
    runner: std::sync::Arc<JobRunnerState>,
    ffmpeg_path: String,
    ffprobe_path: String,
    encoders: Vec<String>,
    input_path: String,
    cover: CoverInput,
    output_stem: String,
    output_dir: String,
) -> Result<(), String> {
    if cover.mode == "prepend" {
        if runner.running.swap(true, Ordering::SeqCst) {
            return Err("Another FFmpeg job is already running.".into());
        }
        runner.cancelled.store(false, Ordering::SeqCst);
        std::thread::spawn(move || {
            let outcome = run_cover_tool_export_sync(
                &app,
                &runner,
                &ffmpeg_path,
                &ffprobe_path,
                &encoders,
                &input_path,
                &cover,
                &output_stem,
                &output_dir,
            );
            runner.running.store(false, Ordering::SeqCst);
            emit_legacy_outcome_progress(&app, &outcome);
        });
        return Ok(());
    }

    let job = plan_cover_tool_job(
        &ffprobe_path,
        &encoders,
        &input_path,
        &cover,
        &output_stem,
        &output_dir,
    )?;

    run_single_job(
        app,
        runner,
        ffmpeg_path,
        job.label,
        job.args,
        job.output_path,
        job.duration,
    )
}

#[derive(Debug, Clone, Copy)]
pub struct TransformParams {
    pub rotation: u32,
    pub flip_h: bool,
    pub flip_v: bool,
    pub crop_x: f64,
    pub crop_y: f64,
    pub crop_w: f64,
    pub crop_h: f64,
}

/// Builds an even-pixel FFmpeg `-vf` filter chain matching `transformPlanner.ts`.
pub fn build_transform_filter(src_w: u32, src_h: u32, params: TransformParams) -> Option<String> {
    let mut filters: Vec<String> = Vec::new();
    match params.rotation % 360 {
        90 => filters.push("transpose=1".into()),
        180 => filters.push("transpose=2,transpose=2".into()),
        270 => filters.push("transpose=2".into()),
        _ => {}
    }
    if params.flip_h {
        filters.push("hflip".into());
    }
    if params.flip_v {
        filters.push("vflip".into());
    }

    let (rw, rh) = if params.rotation % 360 == 90 || params.rotation % 360 == 270 {
        (src_h.max(2), src_w.max(2))
    } else {
        (src_w.max(2), src_h.max(2))
    };
    let even_rw = (rw - (rw % 2)).max(2);
    let even_rh = (rh - (rh % 2)).max(2);

    let finite_or = |v: f64, fallback: f64| if v.is_finite() { v } else { fallback };
    let x0 = finite_or(params.crop_x, 0.0).clamp(0.0, 0.98);
    let y0 = finite_or(params.crop_y, 0.0).clamp(0.0, 0.98);
    let w0 = finite_or(params.crop_w, 1.0).clamp(0.02, (1.0 - x0).max(0.02));
    let h0 = finite_or(params.crop_h, 1.0).clamp(0.02, (1.0 - y0).max(0.02));

    let is_full = x0 <= 0.004 && y0 <= 0.004 && w0 >= 0.996 && h0 >= 0.996;
    if !is_full {
        let mut pw = ((w0 * rw as f64 / 2.0).round() as u32 * 2).clamp(2, even_rw);
        let mut ph = ((h0 * rh as f64 / 2.0).round() as u32 * 2).clamp(2, even_rh);
        pw = pw.min(even_rw);
        ph = ph.min(even_rh);
        let mut px = ((x0 * rw as f64 / 2.0).round() as u32 * 2).min(rw.saturating_sub(pw));
        let mut py = ((y0 * rh as f64 / 2.0).round() as u32 * 2).min(rh.saturating_sub(ph));
        px -= px % 2;
        py -= py % 2;
        filters.push(format!("crop={pw}:{ph}:{px}:{py}"));
    } else if !filters.is_empty() && (rw % 2 != 0 || rh % 2 != 0) {
        filters.push("scale=trunc(iw/2)*2:trunc(ih/2)*2".into());
    }

    if filters.is_empty() {
        None
    } else {
        Some(filters.join(","))
    }
}

#[allow(clippy::too_many_arguments)]
fn plan_transform_tool_job(
    ffprobe_path: &str,
    encoders: &[String],
    input_path: &str,
    params: TransformParams,
    ext: &str,
    hw_accel_mode: &str,
    output_stem: &str,
    output_dir: &str,
) -> Result<(PlannedJob, &'static str, bool), String> {
    validate_windows_stem(output_stem)?;
    let info = probe_media(Path::new(ffprobe_path), Path::new(input_path))?;
    let v = info
        .streams
        .iter()
        .find(|s| s.codec_type == "video")
        .ok_or_else(|| "Transform requires a video stream.".to_string())?;
    let has_audio = info.streams.iter().any(|s| s.codec_type == "audio");
    let src_w = v.width.unwrap_or(1920).max(2);
    let src_h = v.height.unwrap_or(1080).max(2);
    let out_ext = if ext.eq_ignore_ascii_case("mkv") {
        "mkv"
    } else {
        "mp4"
    };
    let target_folder = resolve_target_folder(input_path, output_dir)?;
    let out_path = unique_path(&target_folder, output_stem, out_ext, &HashSet::new());

    let enc_set: HashSet<String> = encoders.iter().cloned().collect();
    let (encoder, is_hw) = resolve_h264_encoder(&enc_set, hw_accel_mode);

    let mut args: Vec<String> = vec![
        "-i".into(),
        input_path.into(),
        "-map".into(),
        "0:V:0".into(),
    ];
    if has_audio {
        args.extend(["-map".into(), "0:a:0?".into()]);
    }
    if let Some(vf) = build_transform_filter(src_w, src_h, params) {
        args.extend(["-vf".into(), vf]);
    } else {
        args.extend(["-vf".into(), "scale=trunc(iw/2)*2:trunc(ih/2)*2".into()]);
    }
    args.extend(hw_encoder_args(encoder, 21));
    let pix_fmt = if encoder == "h264_qsv" {
        "nv12"
    } else {
        "yuv420p"
    };
    args.extend(["-pix_fmt".into(), pix_fmt.into()]);
    if has_audio {
        if out_ext == "mp4" && !copy_problems(&info, "mp4").iter().any(|p| p.contains("audio")) {
            args.extend(["-c:a".into(), "copy".into()]);
        } else {
            args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
        }
    }
    if out_ext == "mp4" {
        args.extend(["-movflags".into(), "+faststart".into()]);
    }

    let job = PlannedJob {
        label: format!("Transforming video ({encoder})…"),
        args,
        output_path: out_path,
        duration: info.duration,
    };
    Ok((job, encoder, is_hw))
}

#[allow(clippy::too_many_arguments)]
fn run_transform_tool_export_inner(
    app: Option<&tauri::AppHandle>,
    runner: &JobRunnerState,
    ffmpeg_path: &str,
    ffprobe_path: &str,
    encoders: &[String],
    input_path: &str,
    params: TransformParams,
    ext: &str,
    hw_accel_mode: &str,
    output_stem: &str,
    output_dir: &str,
) -> SyncJobOutcome {
    let first = plan_transform_tool_job(
        ffprobe_path,
        encoders,
        input_path,
        params,
        ext,
        hw_accel_mode,
        output_stem,
        output_dir,
    );
    let (job, encoder, _is_hw) = match first {
        Ok(tuple) => tuple,
        Err(msg) => {
            return SyncJobOutcome {
                status: QueueJobStatus::Failed,
                output_path: None,
                output_count: None,
                error_message: Some(msg),
                item_results: Vec::new(),
            };
        }
    };
    emit_log_opt(app, "info", format!("Transform encoder: {encoder}"));
    // `run_ffmpeg_step` handles cached working-GPU selection and automatic CPU recovery.
    execute_planned_jobs_inner(app, runner, Path::new(ffmpeg_path), vec![job])
}

#[allow(clippy::too_many_arguments)]
pub fn run_transform_tool_export_sync(
    app: &tauri::AppHandle,
    runner: &JobRunnerState,
    ffmpeg_path: &str,
    ffprobe_path: &str,
    encoders: &[String],
    input_path: &str,
    params: TransformParams,
    ext: &str,
    hw_accel_mode: &str,
    output_stem: &str,
    output_dir: &str,
) -> SyncJobOutcome {
    run_transform_tool_export_inner(
        Some(app),
        runner,
        ffmpeg_path,
        ffprobe_path,
        encoders,
        input_path,
        params,
        ext,
        hw_accel_mode,
        output_stem,
        output_dir,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn build_transform_filter_handles_edge_and_non_finite_crops_without_panicking() {
        let identity = TransformParams {
            rotation: 0,
            flip_h: false,
            flip_v: false,
            crop_x: 0.0,
            crop_y: 0.0,
            crop_w: 1.0,
            crop_h: 1.0,
        };
        assert_eq!(build_transform_filter(1920, 1080, identity), None);

        let near_edge = TransformParams {
            rotation: 90,
            flip_h: true,
            flip_v: false,
            crop_x: 0.99,
            crop_y: 0.99,
            crop_w: 0.5,
            crop_h: 0.5,
        };
        let vf = build_transform_filter(1920, 1080, near_edge).unwrap();
        assert!(vf.starts_with("transpose=1,hflip,crop="));

        let nan_crop = TransformParams {
            rotation: 0,
            flip_h: false,
            flip_v: false,
            crop_x: f64::NAN,
            crop_y: f64::INFINITY,
            crop_w: f64::NAN,
            crop_h: f64::NEG_INFINITY,
        };
        assert_eq!(build_transform_filter(1920, 1080, nan_crop), None);
    }

    #[test]
    fn real_ffmpeg_transform_rotates_crops_and_falls_back_from_hw_to_cpu() {
        let Some(detected) = crate::ffmpeg::detect_ffmpeg(true) else {
            return;
        };
        let real_ff = PathBuf::from(&detected.ffmpeg_path);
        let real_fp = PathBuf::from(&detected.ffprobe_path);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("purecut_transform_real_{nanos}"));
        let out_dir = dir.join("out");
        fs::create_dir_all(&out_dir).unwrap();

        let src_mp4 = dir.join("src.mp4");
        assert!(run_hidden(
            &real_ff,
            &[
                "-y",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=320x180:rate=15:duration=1",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                src_mp4.to_str().unwrap(),
            ],
        )
        .unwrap()
        .status
        .success());

        let params = TransformParams {
            rotation: 90,
            flip_h: true,
            flip_v: false,
            crop_x: 0.1,
            crop_y: 0.1,
            crop_w: 0.8,
            crop_h: 0.8,
        };
        let out_dir_str = out_dir.to_string_lossy();
        let src_str = src_mp4.to_string_lossy();

        // 1. Verify planned job omits -y and does not duplicate output_path; QSV picks nv12.
        let (planned, _, _) = plan_transform_tool_job(
            &detected.ffprobe_path,
            &detected.encoders,
            &src_str,
            params,
            "mp4",
            "cpu",
            "tf_cpu",
            &out_dir_str,
        )
        .unwrap();
        assert!(!planned.args.iter().any(|a| a == "-y"));
        assert!(!planned
            .args
            .iter()
            .any(|a| a == planned.output_path.to_string_lossy().as_ref()));

        let qsv_encoders = vec!["h264_qsv".to_string(), "libx264".to_string()];
        let (qsv_job, qsv_enc, qsv_hw) = plan_transform_tool_job(
            &detected.ffprobe_path,
            &qsv_encoders,
            &src_str,
            params,
            "mp4",
            "qsv",
            "tf_qsv",
            &out_dir_str,
        )
        .unwrap();
        assert_eq!(qsv_enc, "h264_qsv");
        assert!(qsv_hw);
        let pix_idx = qsv_job.args.iter().position(|a| a == "-pix_fmt").unwrap();
        assert_eq!(qsv_job.args[pix_idx + 1], "nv12");

        // 2. Execute real CPU transform and verify output dimensions (180x320 rotated * 0.8 = 144x256) + audio.
        let runner = JobRunnerState::default();
        let cpu_outcome = run_transform_tool_export_inner(
            None,
            &runner,
            &detected.ffmpeg_path,
            &detected.ffprobe_path,
            &detected.encoders,
            &src_str,
            params,
            "mp4",
            "cpu",
            "tf_cpu",
            &out_dir_str,
        );
        assert_eq!(cpu_outcome.status, QueueJobStatus::Completed);
        let cpu_out = PathBuf::from(cpu_outcome.output_path.unwrap());
        let cpu_info = probe_media(&real_fp, &cpu_out).unwrap();
        let v = cpu_info.streams.iter().find(|s| s.codec_type == "video").unwrap();
        assert_eq!((v.width, v.height), (Some(144), Some(256)));
        assert!(cpu_info.streams.iter().any(|s| s.codec_type == "audio"));

        // 3. Force a HW encoder attempt (h264_nvenc): either succeeds natively or falls back cleanly to CPU.
        let mut forced_encoders = detected.encoders.clone();
        if !forced_encoders.iter().any(|e| e == "h264_nvenc") {
            forced_encoders.push("h264_nvenc".to_string());
        }
        let fb_outcome = run_transform_tool_export_inner(
            None,
            &runner,
            &detected.ffmpeg_path,
            &detected.ffprobe_path,
            &forced_encoders,
            &src_str,
            params,
            "mp4",
            "nvenc",
            "tf_fallback",
            &out_dir_str,
        );
        assert_eq!(fb_outcome.status, QueueJobStatus::Completed);
        let fb_out = PathBuf::from(fb_outcome.output_path.unwrap());
        let fb_info = probe_media(&real_fp, &fb_out).unwrap();
        let fv = fb_info.streams.iter().find(|s| s.codec_type == "video").unwrap();
        assert_eq!((fv.width, fv.height), (Some(144), Some(256)));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn real_ffmpeg_tools_cover_compress_gif_audio_and_frame() {
        let Some(detected) = crate::ffmpeg::detect_ffmpeg(true) else {
            return;
        };
        let real_ff = PathBuf::from(&detected.ffmpeg_path);
        let real_fp = PathBuf::from(&detected.ffprobe_path);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("vt_tools_real_{nanos}"));
        fs::create_dir_all(&dir).unwrap();

        let src_mp4 = dir.join("Tool's Sample — পাঠ.mp4");
        let cover_png = dir.join("cover.png");
        assert!(run_hidden(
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
                "-c:a",
                "aac",
                src_mp4.to_str().unwrap(),
            ],
        )
        .unwrap()
        .status
        .success());

        // Save frame as PNG
        assert!(run_hidden(
            &real_ff,
            &[
                "-y",
                "-ss",
                "0.5",
                "-i",
                src_mp4.to_str().unwrap(),
                "-frames:v",
                "1",
                cover_png.to_str().unwrap(),
            ],
        )
        .unwrap()
        .status
        .success());
        assert!(cover_png.is_file());

        let probed = probe_media(&real_fp, &src_mp4).unwrap();
        let enc: HashSet<String> = ["libx264".into(), "aac".into(), "libmp3lame".into()]
            .into_iter()
            .collect();

        // 1. Cover attach (MP4 attached_pic & MKV -attach)
        let mut attach_mp4 = build_attach_cover_args(
            &probed,
            &probed.path,
            cover_png.to_str().unwrap(),
            "mp4",
        )
        .unwrap();
        let out_cov_mp4 = dir.join("covered.mp4");
        attach_mp4.insert(0, "-y".into());
        attach_mp4.push(out_cov_mp4.to_string_lossy().into_owned());
        assert!(
            run_hidden(&real_ff, &attach_mp4.iter().map(String::as_str).collect::<Vec<_>>())
                .unwrap()
                .status
                .success(),
            "MP4 cover attachment failed"
        );
        let p_cov = probe_media(&real_fp, &out_cov_mp4).unwrap();
        assert_eq!(
            p_cov.streams.iter().filter(|s| s.codec_type == "video").count(),
            1
        );
        let disp = run_hidden(
            &real_fp,
            &[
                "-v",
                "error",
                "-show_entries",
                "stream_disposition=attached_pic",
                "-of",
                "csv=p=0",
                out_cov_mp4.to_str().unwrap(),
            ],
        )
        .unwrap();
        assert!(String::from_utf8_lossy(&disp.stdout).contains("1"));

        let mut attach_mkv = build_attach_cover_args(
            &probed,
            &probed.path,
            cover_png.to_str().unwrap(),
            "mkv",
        )
        .unwrap();
        let out_cov_mkv = dir.join("covered.mkv");
        attach_mkv.insert(0, "-y".into());
        attach_mkv.push(out_cov_mkv.to_string_lossy().into_owned());
        assert!(
            run_hidden(&real_ff, &attach_mkv.iter().map(String::as_str).collect::<Vec<_>>())
                .unwrap()
                .status
                .success(),
            "MKV cover attachment failed"
        );
        assert!(out_cov_mkv.is_file());

        // 2. Opening frame prepend (duration ~ 2s + 1s = 3s)
        let mut prep_args = build_prepend_opening_args(
            &probed,
            &probed.path,
            cover_png.to_str().unwrap(),
            1.0,
            "mp4",
            &enc,
        )
        .unwrap();
        let out_prep = dir.join("prepended.mp4");
        prep_args.insert(0, "-y".into());
        prep_args.push(out_prep.to_string_lossy().into_owned());
        assert!(
            run_hidden(&real_ff, &prep_args.iter().map(String::as_str).collect::<Vec<_>>())
                .unwrap()
                .status
                .success(),
            "Opening image prepend failed"
        );
        let p_prep = probe_media(&real_fp, &out_prep).unwrap();
        assert!(p_prep.duration.unwrap_or(0.0) > 2.7);

        // 3. Compress (small + downscale-cap vs forced upscale)
        let mut comp_args = build_compress_args(&probed, &probed.path, "small", 10.0, 720, false, "mp4", &enc).unwrap();
        let out_comp = dir.join("compressed.mp4");
        comp_args.insert(0, "-y".into());
        comp_args.push(out_comp.to_string_lossy().into_owned());
        assert!(run_hidden(&real_ff, &comp_args.iter().map(String::as_str).collect::<Vec<_>>()).unwrap().status.success());
        assert!(out_comp.is_file());
        let p_cap = probe_media(&real_fp, &out_comp).unwrap();
        let cap_h = p_cap.streams.iter().find(|s| s.codec_type == "video").and_then(|s| s.height).unwrap_or(0);
        let orig_h = probed.streams.iter().find(|s| s.codec_type == "video").and_then(|s| s.height).unwrap_or(0);
        assert_eq!(cap_h, orig_h, "Cap 720p must keep smaller input height");

        let mut up_args = build_compress_args(&probed, &probed.path, "balanced", 10.0, 720, true, "mp4", &enc).unwrap();
        let out_up = dir.join("upscaled_720.mp4");
        up_args.insert(0, "-y".into());
        up_args.push(out_up.to_string_lossy().into_owned());
        assert!(run_hidden(&real_ff, &up_args.iter().map(String::as_str).collect::<Vec<_>>()).unwrap().status.success());
        let p_up = probe_media(&real_fp, &out_up).unwrap();
        let up_h = p_up.streams.iter().find(|s| s.codec_type == "video").and_then(|s| s.height).unwrap_or(0);
        assert_eq!(up_h, 720, "Forced upscale must resize smaller video to 720p");

        // 4. GIF export
        let mut gif_args = build_gif_args(&probed.path, 0.0, 1.0, 10, 320).unwrap();
        let out_gif = dir.join("clip.gif");
        gif_args.insert(0, "-y".into());
        gif_args.push(out_gif.to_string_lossy().into_owned());
        assert!(run_hidden(&real_ff, &gif_args.iter().map(String::as_str).collect::<Vec<_>>()).unwrap().status.success());
        assert!(out_gif.is_file());

        // 5. Smart image-only intro concat (1.0s intro + 1st frame mode)
        let ts = probe_video_track_timescale(&real_fp, Path::new(&probed.path));
        assert!(ts.is_some(), "expected MP4 video track timescale");

        let runner = JobRunnerState::default();
        let smart_1s = dir.join("smart_1s.mp4");
        assert!(
            run_smart_prepend_intro_sync(
                None,
                &runner,
                &real_ff,
                &real_fp,
                &probed,
                &probed.path,
                cover_png.to_str().unwrap(),
                1.0,
                "mp4",
                &enc,
                &smart_1s,
                "Smart intro test",
                0,
                100,
            ),
            "smart 1s intro concat failed"
        );
        let p_smart_1s = probe_media(&real_fp, &smart_1s).unwrap();
        assert!(
            p_smart_1s.duration.unwrap_or(0.0) > 2.7,
            "smart 1s intro duration too short: {:?}",
            p_smart_1s.duration
        );

        let smart_1f = dir.join("smart_1f.mp4");
        assert!(
            run_smart_prepend_intro_sync(
                None,
                &runner,
                &real_ff,
                &real_fp,
                &probed,
                &probed.path,
                cover_png.to_str().unwrap(),
                0.0,
                "mp4",
                &enc,
                &smart_1f,
                "Smart 1st frame test",
                0,
                100,
            ),
            "smart 1st-frame intro concat failed"
        );
        let p_smart_1f = probe_media(&real_fp, &smart_1f).unwrap();
        assert!(
            p_smart_1f.duration.unwrap_or(0.0) > 1.9,
            "smart 1st-frame duration too short: {:?}",
            p_smart_1f.duration
        );

        // 6. GPU-default encoder selection in compress & codec_args
        let hw_enc: HashSet<String> = [
            "h264_nvenc".into(),
            "h264_qsv".into(),
            "h264_amf".into(),
            "libx264".into(),
            "aac".into(),
        ]
        .into_iter()
        .collect();
        let (nv_args, nv_name, nv_is_hw) = build_compress_args_with_hw(
            &probed,
            &probed.path,
            "balanced",
            10.0,
            0,
            false,
            "mp4",
            &hw_enc,
            "nvenc",
        )
        .unwrap();
        assert!(nv_is_hw && nv_name == "h264_nvenc");
        assert!(nv_args.windows(2).any(|w| w == ["-c:v", "h264_nvenc"]));

        let (qsv_args, qsv_name, qsv_is_hw) = build_compress_args_with_hw(
            &probed,
            &probed.path,
            "target",
            2.0,
            0,
            false,
            "mp4",
            &hw_enc,
            "qsv",
        )
        .unwrap();
        assert!(qsv_is_hw && qsv_name == "h264_qsv");
        assert!(qsv_args.windows(2).any(|w| w == ["-pix_fmt", "nv12"]));

        let (cpu_args, cpu_name, cpu_is_hw) = build_compress_args_with_hw(
            &probed,
            &probed.path,
            "high",
            10.0,
            0,
            false,
            "mp4",
            &hw_enc,
            "cpu",
        )
        .unwrap();
        assert!(!cpu_is_hw && cpu_name == "libx264");
        assert!(cpu_args.windows(2).any(|w| w == ["-c:v", "libx264"]));

        let codec_auto = codec_args_with_hw("mp4", &hw_enc, "auto");
        assert!(codec_auto.windows(2).any(|w| {
            w[0] == "-c:v"
                && matches!(
                    w[1].as_str(),
                    "h264_nvenc" | "h264_qsv" | "h264_amf" | "libx264"
                )
        }));
        let codec_nv = codec_args_with_hw("mp4", &hw_enc, "nvenc");
        assert!(codec_nv.windows(2).any(|w| w == ["-c:v", "h264_nvenc"]));
        let codec_cpu = codec_args_with_hw("mp4", &hw_enc, "cpu");
        assert!(codec_cpu.windows(2).any(|w| w == ["-c:v", "libx264"]));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn smart_intro_output_ok_handles_mkv_start_time_offset() {
        let mk_media = |start_time: f64, duration: f64, with_audio: bool| -> ProbedMedia {
            let mut streams = vec![ProbedStream {
                codec_type: "video".into(),
                codec_name: "h264".into(),
                profile: Some("High".into()),
                width: Some(1920),
                height: Some(1080),
                pix_fmt: Some("yuv420p".into()),
                sample_rate: None,
                channels: None,
                fps: Some("30/1".into()),
            }];
            if with_audio {
                streams.push(ProbedStream {
                    codec_type: "audio".into(),
                    codec_name: "aac".into(),
                    profile: Some("LC".into()),
                    width: None,
                    height: None,
                    pix_fmt: None,
                    sample_rate: Some(48000),
                    channels: Some(2),
                    fps: None,
                });
            }
            ProbedMedia {
                path: "test.mkv".into(),
                file_name: "test.mkv".into(),
                stem: "test".into(),
                ext: "mkv".into(),
                folder: ".".into(),
                duration: Some(duration),
                start_time,
                size_bytes: 1000,
                needs_remux: false,
                streams,
            }
        };

        // Regression test from real preview-v3.mp4 -> MKV 1st-frame prepend:
        // base.mkv had start_time=0.067, format.duration=211.330 (span=211.263)
        // final.mkv had start_time=0.021, format.duration=211.338 (span=211.317)
        // Previously failed because 211.338 < 211.330 + (1/30)*0.25 (211.338333).
        let base_mkv = mk_media(0.067, 211.330, true);
        let out_mkv = mk_media(0.021, 211.338, true);
        assert!(
            smart_intro_output_ok(&base_mkv, &out_mkv, 1.0 / 30.0, true, true).0,
            "valid 1st-frame MKV with shifted start_time must pass"
        );

        // Truncated output (missing main video) must fail
        let trunc_mkv = mk_media(0.0, 0.054, true);
        assert!(!smart_intro_output_ok(&base_mkv, &trunc_mkv, 1.0 / 30.0, true, true).0);

        // Missing audio stream when source has audio must fail
        let no_audio = mk_media(0.021, 211.338, false);
        assert!(!smart_intro_output_ok(&base_mkv, &no_audio, 1.0 / 30.0, true, true).0);

        // Normal 1.5s intro must pass when duration grew and fail when intro was dropped
        let base_mp4 = mk_media(0.0, 211.264, true);
        let out_mp4_ok = mk_media(0.0, 212.764, true);
        let out_mp4_short = mk_media(0.0, 211.264, true);
        assert!(smart_intro_output_ok(&base_mp4, &out_mp4_ok, 1.5, true, false).0);
        assert!(!smart_intro_output_ok(&base_mp4, &out_mp4_short, 1.5, true, false).0);
    }
}
