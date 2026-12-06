use crate::ffmpeg::{
    codec_args, probe_media, resolve_target_folder, run_hidden, unique_path,
    validate_windows_stem, ProbedMedia,
};
use crate::runner::{emit_log, emit_progress, run_single_job, JobRunnerState};
use serde::Deserialize;
use std::collections::HashSet;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Deserialize)]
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
            "0".into(),
            "-map".into(),
            "-0:d".into(),
            "-map".into(),
            "1:V:0".into(),
            "-c".into(),
            "copy".into(),
            format!("-c:v:{v_count}"),
            "mjpeg".into(),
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
    let dur = if dur_sec.is_finite() {
        dur_sec.clamp(0.5, 5.0)
    } else {
        1.5
    };
    let has_audio = info.streams.iter().any(|s| s.codec_type == "audio");

    let mut filter_parts = vec![
        format!(
            "[0:V:0]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps:.3},format=yuv420p[v0]"
        ),
        format!(
            "[1:V:0]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps:.3},format=yuv420p[v1]"
        ),
    ];

    if has_audio {
        filter_parts.push(format!(
            "anullsrc=r=48000:cl=stereo,atrim=duration={dur:.3}[a0]"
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
        format!("{dur:.3}"),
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
    ext: &str,
    encoders: &HashSet<String>,
) -> Result<Vec<String>, String> {
    if !info.streams.iter().any(|s| s.codec_type == "video") {
        return Err("Compress requires a video stream.".into());
    }
    let has_audio = info.streams.iter().any(|s| s.codec_type == "audio");
    let scale_filter = if max_height > 0 {
        format!(
            "scale=-2:'min(ih,{max_height})',scale=trunc(iw/2)*2:trunc(ih/2)*2"
        )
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
    ext: String,
    output_stem: String,
    output_dir: String,
) -> Result<(), String> {
    validate_windows_stem(&output_stem)?;
    let info = probe_media(Path::new(&ffprobe_path), Path::new(&input_path))?;
    let target_folder = resolve_target_folder(&input_path, &output_dir)?;
    let out_path = unique_path(&target_folder, &output_stem, &ext, &HashSet::new());
    let enc_set: HashSet<String> = encoders.into_iter().collect();
    let args = build_compress_args(
        &info,
        &input_path,
        &preset,
        target_size_mb,
        max_height,
        &ext,
        &enc_set,
    )?;

    run_single_job(
        app,
        runner,
        ffmpeg_path,
        format!("Compressing {}", info.file_name),
        args,
        out_path,
        info.duration,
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
    validate_windows_stem(&output_stem)?;
    let info = probe_media(Path::new(&ffprobe_path), Path::new(&input_path))?;
    if !info.streams.iter().any(|s| s.codec_type == "video") {
        return Err("GIF export requires a video stream.".into());
    }
    let final_end = info.duration.map_or(end, |d| end.min(d));
    let args = build_gif_args(&input_path, start, final_end, fps, width)?;
    let target_folder = resolve_target_folder(&input_path, &output_dir)?;
    let out_path = unique_path(&target_folder, &output_stem, "gif", &HashSet::new());

    run_single_job(
        app,
        runner,
        ffmpeg_path,
        "Creating GIF".into(),
        args,
        out_path,
        Some((final_end - start).max(0.05)),
    )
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
    validate_windows_stem(&output_stem)?;
    let info = probe_media(Path::new(&ffprobe_path), Path::new(&input_path))?;
    let enc_set: HashSet<String> = encoders.into_iter().collect();
    let target_folder = resolve_target_folder(&input_path, &output_dir)?;

    if action == "remove" {
        if !info.streams.iter().any(|s| s.codec_type == "video") {
            return Err("Remove Audio requires a file with a video track.".into());
        }
        let ext = if info.ext.is_empty() { "mkv" } else { info.ext.as_str() };
        let out_path = unique_path(&target_folder, &output_stem, ext, &HashSet::new());
        let args = vec![
            "-i".into(),
            input_path,
            "-map".into(),
            "0".into(),
            "-map".into(),
            "-0:a".into(),
            "-map".into(),
            "-0:d".into(),
            "-c".into(),
            "copy".into(),
        ];
        return run_single_job(
            app,
            runner,
            ffmpeg_path,
            format!("Removing audio from {}", info.file_name),
            args,
            out_path,
            info.duration,
        );
    }

    let audio = info
        .streams
        .iter()
        .find(|s| s.codec_type == "audio")
        .ok_or_else(|| "Selected file has no audio track to extract.".to_string())?;

    let ext = match extract_format.as_str() {
        "m4a" | "flac" | "wav" => extract_format.as_str(),
        _ => "mp3",
    };
    let out_path = unique_path(&target_folder, &output_stem, ext, &HashSet::new());
    let mut args = vec!["-i".into(), input_path, "-vn".into(), "-map".into(), "0:a:0".into()];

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

    run_single_job(
        app,
        runner,
        ffmpeg_path,
        format!("Extracting {} audio", ext.to_uppercase()),
        args,
        out_path,
        info.duration,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn real_ffmpeg_tools_cover_compress_gif_audio_and_frame() {
        let real_ff = PathBuf::from(r"F:\Downloads\LosslessCut-win-x64\resources\ffmpeg.exe");
        let real_fp = PathBuf::from(r"F:\Downloads\LosslessCut-win-x64\resources\ffprobe.exe");
        if !real_ff.is_file() || !real_fp.is_file() {
            return;
        }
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

        // 3. Compress (small + target MB)
        let mut comp_args = build_compress_args(&probed, &probed.path, "small", 10.0, 720, "mp4", &enc).unwrap();
        let out_comp = dir.join("compressed.mp4");
        comp_args.insert(0, "-y".into());
        comp_args.push(out_comp.to_string_lossy().into_owned());
        assert!(run_hidden(&real_ff, &comp_args.iter().map(String::as_str).collect::<Vec<_>>()).unwrap().status.success());
        assert!(out_comp.is_file());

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
