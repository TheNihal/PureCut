use crate::ffmpeg::{
    codec_args, copy_problems, probe_media, resolve_target_folder, run_hidden, unique_path,
    validate_windows_stem, ProbedMedia, ProbedStream,
};
use crate::persistence::QueueJobStatus;
use crate::runner::{
    emit_log, emit_progress, execute_planned_jobs_sync, run_single_job, JobRunnerState,
    PlannedJob, SyncJobOutcome,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::Path;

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

pub fn build_prepend_opening_args(
    info: &ProbedMedia,
    video_src: &str,
    image_path: &str,
    dur_sec: f64,
    ext: &str,
    encoders: &HashSet<String>,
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
    args.extend(codec_args(ext, encoders));
    Ok(args)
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

/// Encodes ONLY the opening image into a short clip matching `ref_info`'s exact
/// video/audio streams so it can be losslessly concatenated without re-encoding
/// the main video. Returns `None` when smart matching isn't possible.
pub fn build_smart_intro_args(
    ref_info: &ProbedMedia,
    image_path: &str,
    dur_sec: f64,
    ext: &str,
    encoders: &HashSet<String>,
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
    let dur = if dur_sec.is_finite() {
        dur_sec.clamp(0.5, 5.0)
    } else {
        1.5
    };

    let vf = format!(
        "scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps:.3},format={pix_fmt}"
    );
    let mut args = vec![
        "-loop".into(),
        "1".into(),
        "-framerate".into(),
        format!("{fps:.3}"),
        "-t".into(),
        format!("{dur:.3}"),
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
            format!("{dur:.3}"),
            "-i".into(),
            format!("anullsrc=r={sr}:cl={layout}"),
        ]);
    }

    args.extend(["-map".into(), "0:V:0".into()]);
    if ref_a.is_some() {
        args.extend(["-map".into(), "1:a:0".into()]);
    }
    args.extend(["-vf".into(), vf]);
    push_video_match_args(&mut args, v_enc, ref_v, pix_fmt);

    if let (Some(a), Some(ae)) = (ref_a, a_enc) {
        push_audio_match_args(&mut args, ae, a);
    }

    if ext.eq_ignore_ascii_case("mp4") || ext.eq_ignore_ascii_case("mov") {
        args.extend(["-movflags".into(), "+faststart".into()]);
    }
    args.extend(["-shortest".into()]);
    Some(args)
}

/// Encodes a single mismatched clip to match `ref_info`'s stream parameters for
/// smart lossless concat joining. Returns `None` when smart matching isn't possible.
pub fn build_smart_match_clip_args(
    clip_info: &ProbedMedia,
    clip_src: &str,
    ref_info: &ProbedMedia,
    ext: &str,
    encoders: &HashSet<String>,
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
        args.extend(["-movflags".into(), "+faststart".into()]);
    }
    Some(args)
}

pub fn save_frame_png(
    app: &tauri::AppHandle,
    ffmpeg_path: &str,
    input_path: &str,
    timestamp: f64,
    output_stem: &str,
    output_dir: &str,
) -> Result<String, String> {
    validate_windows_stem(output_stem)?;
    let target_folder = resolve_target_folder(input_path, output_dir)?;
    let out_path = unique_path(&target_folder, output_stem, "png", &HashSet::new());
    let out_str = out_path.to_string_lossy().into_owned();
    let ts = format!("{:.3}", timestamp.max(0.0));

    let res = run_hidden(
        Path::new(ffmpeg_path),
        &[
            "-hide_banner",
            "-nostdin",
            "-n",
            "-loglevel",
            "error",
            "-ss",
            &ts,
            "-i",
            input_path,
            "-frames:v",
            "1",
            "-q:v",
            "2",
            &out_str,
        ],
    )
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

    let v_enc = if encoders.contains("libx264") {
        "libx264"
    } else if encoders.contains("libopenh264") {
        "libopenh264"
    } else if encoders.contains("h264_mf") {
        "h264_mf"
    } else {
        "mpeg4"
    };
    args.extend(["-c:v".into(), v_enc.into(), "-pix_fmt".into(), "yuv420p".into()]);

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
        args.extend([
            "-b:v".into(),
            format!("{v_kbps}k"),
            "-maxrate".into(),
            format!("{}k", (v_kbps * 3) / 2),
            "-bufsize".into(),
            format!("{}k", v_kbps * 2),
        ]);
        if v_enc == "libx264" {
            args.extend(["-preset".into(), "medium".into()]);
        }
    } else {
        let (crf, fallback_bv, preset_name) = match preset {
            "high" => ("20", "6M", "medium"),
            "small" => ("29", "1800k", "slow"),
            _ => ("24", "3500k", "medium"),
        };
        if preset == "small" {
            audio_kbps = 96;
        } else if preset == "high" {
            audio_kbps = 160;
        }
        if v_enc == "libx264" {
            args.extend(["-crf".into(), crf.into(), "-preset".into(), preset_name.into()]);
        } else {
            args.extend(["-b:v".into(), fallback_bv.into()]);
        }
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
    Ok(args)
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
fn plan_compress_job(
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
) -> Result<PlannedJob, String> {
    validate_windows_stem(output_stem)?;
    let info = probe_media(Path::new(ffprobe_path), Path::new(input_path))?;
    let target_folder = resolve_target_folder(input_path, output_dir)?;
    let out_path = unique_path(&target_folder, output_stem, ext, &HashSet::new());
    let enc_set: HashSet<String> = encoders.iter().cloned().collect();
    let args = build_compress_args(
        &info,
        input_path,
        preset,
        target_size_mb,
        max_height,
        allow_upscale,
        ext,
        &enc_set,
    )?;

    Ok(PlannedJob {
        label: format!("Compressing {}", info.file_name),
        args,
        output_path: out_path,
        duration: info.duration,
    })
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
    let plan_res = plan_compress_job(
        ffprobe_path,
        encoders,
        input_path,
        preset,
        target_size_mb,
        max_height,
        allow_upscale,
        ext,
        output_stem,
        output_dir,
    );
    run_planned_tool_sync(app, runner, ffmpeg_path, plan_res)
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
    let job = plan_compress_job(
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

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

        let _ = fs::remove_dir_all(&dir);
    }
}
