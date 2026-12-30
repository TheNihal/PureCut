use crate::ffmpeg::{
    probe_media, resolve_target_folder, unique_path, validate_windows_stem, ProbedMedia,
};
use crate::persistence::{QueueItemResult, QueueItemStatus};
use crate::runner::{
    emit_legacy_outcome_progress, emit_log_opt, finalize_batch_outcome, run_ffmpeg_step,
    ConvertJobInput, JobRunnerState, PlannedJob, SyncJobOutcome,
};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;

pub fn build_image_convert_args(
    info: &ProbedMedia,
    src_path: &str,
    ext: &str,
    quality: &str,
    keep_metadata: bool,
    encoders: &HashSet<String>,
) -> Result<Vec<String>, String> {
    if !info.streams.iter().any(|s| s.codec_type == "video") {
        return Err("Selected image has no visual stream.".into());
    }

    let ext_lower = ext.trim().to_ascii_lowercase();
    let canonical = match ext_lower.as_str() {
        "jpg" | "jpeg" => "jpg",
        "tif" | "tiff" => "tiff",
        "png" => "png",
        "webp" => "webp",
        "bmp" => "bmp",
        "avif" => "avif",
        _ => return Err(format!("Unsupported image output format: .{ext_lower}")),
    };

    let (jpg_q, webp_q, avif_crf) = match quality {
        "high" => ("2", "92", "20"),
        "small" => ("10", "65", "36"),
        _ => ("5", "82", "28"),
    };

    let mut args = vec!["-i".to_string(), src_path.to_string()];

    match canonical {
        "jpg" => {
            // Flatten alpha onto solid white so transparent PNG/WebP never turns black in JPEG.
            args.extend([
                "-filter_complex".into(),
                "color=white:s=16x16[bg];[bg][0:v:0]scale2ref[bg2][fg];[bg2][fg]overlay=shortest=1:format=auto,format=yuvj420p".into(),
                "-frames:v".into(),
                "1".into(),
                "-update".into(),
                "1".into(),
                "-c:v".into(),
                "mjpeg".into(),
                "-q:v".into(),
                jpg_q.into(),
            ]);
        }
        "bmp" => {
            args.extend([
                "-filter_complex".into(),
                "color=white:s=16x16[bg];[bg][0:v:0]scale2ref[bg2][fg];[bg2][fg]overlay=shortest=1:format=auto,format=bgr24".into(),
                "-frames:v".into(),
                "1".into(),
                "-update".into(),
                "1".into(),
                "-c:v".into(),
                "bmp".into(),
            ]);
        }
        "png" => {
            args.extend([
                "-map".into(),
                "0:v:0".into(),
                "-frames:v".into(),
                "1".into(),
                "-update".into(),
                "1".into(),
                "-c:v".into(),
                "png".into(),
                "-compression_level".into(),
                "6".into(),
            ]);
        }
        "tiff" => {
            args.extend([
                "-map".into(),
                "0:v:0".into(),
                "-frames:v".into(),
                "1".into(),
                "-update".into(),
                "1".into(),
                "-c:v".into(),
                "tiff".into(),
            ]);
        }
        "webp" => {
            if !encoders.is_empty() && !encoders.contains("libwebp") {
                return Err("No WebP encoder (libwebp) in this FFmpeg build.".into());
            }
            args.extend([
                "-map".into(),
                "0:v:0".into(),
                "-frames:v".into(),
                "1".into(),
                "-update".into(),
                "1".into(),
                "-c:v".into(),
                "libwebp".into(),
                "-quality".into(),
                webp_q.into(),
            ]);
        }
        "avif" => {
            let v_enc = if encoders.contains("libaom-av1") {
                "libaom-av1"
            } else if encoders.contains("libsvtav1") {
                "libsvtav1"
            } else {
                return Err("No AVIF encoder (libaom-av1 or libsvtav1) in this FFmpeg build.".into());
            };
            args.extend([
                "-map".into(),
                "0:v:0".into(),
                "-vf".into(),
                "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p".into(),
                "-frames:v".into(),
                "1".into(),
                "-c:v".into(),
                v_enc.into(),
            ]);
            if v_enc == "libaom-av1" {
                args.extend(["-still-picture".into(), "1".into()]);
            }
            args.extend(["-crf".into(), avif_crf.into()]);
        }
        _ => unreachable!(),
    }

    if keep_metadata {
        args.extend(["-map_metadata".into(), "0".into()]);
    } else {
        args.extend(["-map_metadata".into(), "-1".into()]);
    }

    Ok(args)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn plan_or_run_image_batch(
    app: Option<&tauri::AppHandle>,
    runner: &JobRunnerState,
    ffmpeg_path: &str,
    ffprobe_path: &str,
    encoders: &[String],
    items: Vec<ConvertJobInput>,
    ext: &str,
    quality: &str,
    keep_metadata: bool,
) -> SyncJobOutcome {
    let enc_set: HashSet<String> = encoders.iter().cloned().collect();
    let probe_exe = PathBuf::from(ffprobe_path);
    let ffmpeg_exe = PathBuf::from(ffmpeg_path);

    let mut results: Vec<Option<QueueItemResult>> = vec![None; items.len()];
    let mut planned: Vec<(usize, String, PlannedJob)> = Vec::new();
    let mut taken: HashSet<String> = HashSet::new();
    let mut planning_failed = 0usize;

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

        if let Err(err) = validate_windows_stem(&item.output_stem) {
            fail_item("warn", format!("Skipped {name}: {err}"), err);
            continue;
        }

        let target_folder = match resolve_target_folder(&item.input_path, &item.output_dir) {
            Ok(f) => f,
            Err(err) => {
                fail_item("error", format!("Skipped {name}: {err}"), err);
                continue;
            }
        };

        let out_path = unique_path(&target_folder, &item.output_stem, ext, &taken);
        taken.insert(out_path.to_string_lossy().to_ascii_lowercase());

        match build_image_convert_args(
            &info,
            &item.input_path,
            ext,
            quality,
            keep_metadata,
            &enc_set,
        ) {
            Ok(args) => {
                planned.push((
                    item_idx,
                    item.input_path,
                    PlannedJob {
                        label: format!("Converting {name}"),
                        args,
                        output_path: out_path,
                        duration: None,
                    },
                ));
            }
            Err(err) => {
                fail_item("error", format!("Skipped {name}: {err}"), err);
            }
        }
    }

    if planned.is_empty() {
        let item_results: Vec<QueueItemResult> = results.into_iter().flatten().collect();
        return finalize_batch_outcome(
            app,
            runner.cancelled.load(Ordering::SeqCst),
            Vec::new(),
            planning_failed.max(1),
            item_results,
            "No images could be converted with these settings. See FFmpeg log.",
        );
    }

    let mut exec_failed = 0usize;
    let mut saved_outputs: Vec<String> = Vec::new();
    let total = planned.len().max(1);

    for (idx, (item_idx, input_path, job)) in planned.into_iter().enumerate() {
        if runner.cancelled.load(Ordering::SeqCst) {
            break;
        }
        let base = ((idx * 100) / total) as i32;
        let span = (100 / total).max(1) as i32;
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

    let item_results: Vec<QueueItemResult> = results.into_iter().flatten().collect();
    finalize_batch_outcome(
        app,
        runner.cancelled.load(Ordering::SeqCst),
        saved_outputs,
        planning_failed + exec_failed,
        item_results,
        "No images could be converted with these settings. See FFmpeg log.",
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_image_convert_batch_sync(
    app: &tauri::AppHandle,
    runner: &JobRunnerState,
    ffmpeg_path: &str,
    ffprobe_path: &str,
    encoders: &[String],
    items: Vec<ConvertJobInput>,
    ext: &str,
    quality: &str,
    keep_metadata: bool,
) -> SyncJobOutcome {
    plan_or_run_image_batch(
        Some(app),
        runner,
        ffmpeg_path,
        ffprobe_path,
        encoders,
        items,
        ext,
        quality,
        keep_metadata,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn run_image_convert_batch(
    app: tauri::AppHandle,
    runner: Arc<JobRunnerState>,
    ffmpeg_path: String,
    ffprobe_path: String,
    encoders: Vec<String>,
    items: Vec<ConvertJobInput>,
    ext: String,
    quality: String,
    keep_metadata: bool,
) -> Result<(), String> {
    if runner.running.swap(true, Ordering::SeqCst) {
        return Err("Another FFmpeg job is already running.".into());
    }
    runner.cancelled.store(false, Ordering::SeqCst);

    std::thread::spawn(move || {
        let outcome = run_image_convert_batch_sync(
            &app,
            &runner,
            &ffmpeg_path,
            &ffprobe_path,
            &encoders,
            items,
            &ext,
            &quality,
            keep_metadata,
        );
        runner.running.store(false, Ordering::SeqCst);
        emit_legacy_outcome_progress(&app, &outcome);
    });

    Ok(())
}

pub const MAX_IMAGE_EXPORT_BYTES: usize = 200 * 1024 * 1024; // 200 MB hard safety cap

/// Safely writes rendered image bytes to `output_dir` with extension allowlisting,
/// Windows filename validation, size cap, and atomic non-overwrite collision handling.
pub fn write_image_bytes_to_dir(
    output_dir: &str,
    output_stem: &str,
    ext: &str,
    bytes: &[u8],
) -> Result<String, String> {
    if bytes.is_empty() {
        return Err("Image payload is empty.".to_string());
    }
    if bytes.len() > MAX_IMAGE_EXPORT_BYTES {
        return Err("Image payload exceeds the 200 MB export safety limit.".to_string());
    }
    validate_windows_stem(output_stem)?;
    let ext_lower = ext.trim().to_ascii_lowercase();
    let canonical = match ext_lower.as_str() {
        "png" => "png",
        "jpg" | "jpeg" => "jpg",
        "webp" => "webp",
        "bmp" => "bmp",
        "tif" | "tiff" => "tiff",
        "avif" => "avif",
        other => return Err(format!("Unsupported image export format: .{other}")),
    };
    let trimmed_dir = output_dir.trim();
    if trimmed_dir.is_empty() {
        return Err("No output directory configured.".to_string());
    }
    let dir = Path::new(trimmed_dir);
    if !dir.is_absolute() || !dir.is_dir() {
        return Err("Output directory does not exist or is not an absolute path.".to_string());
    }

    use std::fs::OpenOptions;
    use std::io::Write;
    let mut taken = HashSet::new();
    for _ in 0..1000 {
        let candidate = unique_path(dir, output_stem, canonical, &taken);
        match OpenOptions::new().write(true).create_new(true).open(&candidate) {
            Ok(mut file) => {
                if let Err(err) = file.write_all(bytes).and_then(|()| file.flush()) {
                    drop(file);
                    let _ = std::fs::remove_file(&candidate);
                    return Err(format!("Could not write image file: {err}"));
                }
                return Ok(candidate.to_string_lossy().into_owned());
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                taken.insert(
                    candidate
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_ascii_lowercase(),
                );
            }
            Err(err) => {
                return Err(format!("Could not create image file: {err}"));
            }
        }
    }
    Err("Could not allocate a unique filename in the output directory.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ffmpeg::{detect_ffmpeg, probe_media, run_hidden, ProbedStream};
    use std::fs;

    fn sample_image_info() -> ProbedMedia {
        ProbedMedia {
            path: "C:\\Images\\photo.png".into(),
            file_name: "photo.png".into(),
            stem: "photo".into(),
            ext: "png".into(),
            folder: "C:\\Images".into(),
            duration: None,
            start_time: 0.0,
            size_bytes: 120_000,
            needs_remux: true,
            streams: vec![ProbedStream {
                codec_type: "video".into(),
                codec_name: "png".into(),
                profile: None,
                width: Some(1280),
                height: Some(720),
                pix_fmt: Some("rgba".into()),
                sample_rate: None,
                channels: None,
                fps: Some("25/1".into()),
            }],
        }
    }

    #[test]
    fn builds_jpg_args_with_white_bg_and_metadata_strip() {
        let enc: HashSet<String> = ["mjpeg", "png", "libwebp"].into_iter().map(str::to_string).collect();
        let args = build_image_convert_args(
            &sample_image_info(),
            "C:\\Images\\photo.png",
            "jpg",
            "high",
            false,
            &enc,
        )
        .unwrap();
        assert!(args.contains(&"-filter_complex".into()));
        assert!(args.iter().any(|a| a.contains("color=white")));
        assert!(args.windows(2).any(|w| w == ["-c:v", "mjpeg"]));
        assert!(args.windows(2).any(|w| w == ["-q:v", "2"]));
        assert!(args.windows(2).any(|w| w == ["-map_metadata", "-1"]));
        assert!(args.windows(2).any(|w| w == ["-update", "1"]));
    }

    #[test]
    fn builds_webp_and_avif_args_and_respects_keep_metadata() {
        let enc: HashSet<String> = ["libwebp", "libaom-av1"].into_iter().map(str::to_string).collect();
        let webp = build_image_convert_args(
            &sample_image_info(),
            "C:\\Images\\photo.png",
            "webp",
            "small",
            true,
            &enc,
        )
        .unwrap();
        assert!(webp.windows(2).any(|w| w == ["-c:v", "libwebp"]));
        assert!(webp.windows(2).any(|w| w == ["-quality", "65"]));
        assert!(webp.windows(2).any(|w| w == ["-map_metadata", "0"]));

        let avif = build_image_convert_args(
            &sample_image_info(),
            "C:\\Images\\photo.png",
            "avif",
            "balanced",
            false,
            &enc,
        )
        .unwrap();
        assert!(avif.windows(2).any(|w| w == ["-c:v", "libaom-av1"]));
        assert!(avif.windows(2).any(|w| w == ["-still-picture", "1"]));
        assert!(!avif.contains(&"-update".into()));
    }

    #[test]
    fn rejects_unsupported_formats_and_missing_encoders() {
        let enc: HashSet<String> = ["png"].into_iter().map(str::to_string).collect();
        assert!(build_image_convert_args(
            &sample_image_info(),
            "C:\\Images\\photo.png",
            "webp",
            "balanced",
            false,
            &enc,
        )
        .is_err());
        assert!(build_image_convert_args(
            &sample_image_info(),
            "C:\\Images\\photo.png",
            "mp4",
            "balanced",
            false,
            &enc,
        )
        .is_err());
    }

    #[test]
    fn real_ffmpeg_converts_transparent_odd_png_to_jpg_png_webp_bmp_tiff() {
        let Some(ff) = detect_ffmpeg(false) else {
            return;
        };
        let real_ff = PathBuf::from(&ff.ffmpeg_path);
        let real_fp = PathBuf::from(&ff.ffprobe_path);
        let enc: HashSet<String> = ff.encoders.into_iter().collect();

        let dir = std::env::temp_dir().join(format!("purecut_img_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let src_png = dir.join("odd_alpha.png");
        assert!(run_hidden(
            &real_ff,
            &[
                "-y",
                "-f",
                "lavfi",
                "-i",
                "color=c=red@0.5:s=133x99,format=rgba",
                "-frames:v",
                "1",
                "-update",
                "1",
                src_png.to_str().unwrap(),
            ],
        )
        .unwrap()
        .status
        .success());

        let probed = probe_media(&real_fp, &src_png).unwrap();

        for (ext, check_codec) in [
            ("jpg", "mjpeg"),
            ("webp", "webp"),
            ("bmp", "bmp"),
            ("tiff", "tiff"),
        ] {
            if ext == "webp" && !enc.contains("libwebp") {
                continue;
            }
            let out = dir.join(format!("out.{ext}"));
            let mut args = build_image_convert_args(
                &probed,
                &probed.path,
                ext,
                "balanced",
                false,
                &enc,
            )
            .unwrap();
            args.insert(0, "-y".into());
            args.push(out.to_string_lossy().into_owned());
            assert!(
                run_hidden(
                    &real_ff,
                    &args.iter().map(String::as_str).collect::<Vec<_>>(),
                )
                .unwrap()
                .status
                .success(),
                "Conversion to {ext} failed"
            );
            let out_probe = probe_media(&real_fp, &out).unwrap();
            assert_eq!(
                out_probe.streams[0].codec_name, check_codec,
                "Expected codec {check_codec} for .{ext}"
            );
        }

        // Round-trip JPG back to PNG cleanly
        let src_jpg = dir.join("out.jpg");
        let probed_jpg = probe_media(&real_fp, &src_jpg).unwrap();
        let out_png = dir.join("roundtrip.png");
        let mut png_args = build_image_convert_args(
            &probed_jpg,
            &probed_jpg.path,
            "png",
            "high",
            false,
            &enc,
        )
        .unwrap();
        png_args.insert(0, "-y".into());
        png_args.push(out_png.to_string_lossy().into_owned());
        assert!(
            run_hidden(
                &real_ff,
                &png_args.iter().map(String::as_str).collect::<Vec<_>>(),
            )
            .unwrap()
            .status
            .success(),
            "JPG -> PNG failed"
        );
        let out_png_probe = probe_media(&real_fp, &out_png).unwrap();
        assert_eq!(out_png_probe.streams[0].codec_name, "png");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn partial_missing_convert_records_item_results() {
        let Some(ff) = detect_ffmpeg(false) else {
            return;
        };
        let real_ff = PathBuf::from(&ff.ffmpeg_path);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("purecut_img_partial_{nanos}"));
        let out_dir = dir.join("out");
        fs::create_dir_all(&out_dir).unwrap();

        let src_png = dir.join("valid.png");
        assert!(run_hidden(
            &real_ff,
            &[
                "-y",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=64x64,format=rgba",
                "-frames:v",
                "1",
                "-update",
                "1",
                src_png.to_str().unwrap(),
            ],
        )
        .unwrap()
        .status
        .success());

        let missing_png = dir.join("missing.png");
        let runner = JobRunnerState::default();
        let items = vec![
            ConvertJobInput {
                input_path: src_png.to_string_lossy().into_owned(),
                output_stem: "valid_out".into(),
                output_dir: out_dir.to_string_lossy().into_owned(),
            },
            ConvertJobInput {
                input_path: missing_png.to_string_lossy().into_owned(),
                output_stem: "missing_out".into(),
                output_dir: out_dir.to_string_lossy().into_owned(),
            },
        ];

        let outcome = plan_or_run_image_batch(
            None,
            &runner,
            &ff.ffmpeg_path,
            &ff.ffprobe_path,
            &ff.encoders,
            items,
            "jpg",
            "balanced",
            false,
        );

        assert_eq!(outcome.status, crate::persistence::QueueJobStatus::Failed);
        assert_eq!(outcome.output_count, Some(1));
        let converted = PathBuf::from(outcome.output_path.as_deref().unwrap());
        assert!(converted.is_file(), "valid image must still convert to disk");
        assert_eq!(outcome.item_results.len(), 2);
        assert_eq!(
            outcome.item_results[0].status,
            crate::persistence::QueueItemStatus::Completed
        );
        assert_eq!(
            outcome.item_results[0].output_path.as_deref(),
            Some(converted.to_string_lossy().as_ref())
        );
        assert_eq!(
            outcome.item_results[1].status,
            crate::persistence::QueueItemStatus::Failed
        );
        assert!(outcome.item_results[1].output_path.is_none());
        assert!(outcome.item_results[1].error.is_some());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_image_bytes_validates_inputs_and_never_overwrites() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("purecut_img_export_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let dir_str = dir.to_string_lossy();

        // Reject invalid extension, path traversal stem, empty payload, relative dir
        assert!(write_image_bytes_to_dir(&dir_str, "ok", "exe", b"abc").is_err());
        assert!(write_image_bytes_to_dir(&dir_str, "../escape", "png", b"abc").is_err());
        assert!(write_image_bytes_to_dir(&dir_str, "ok", "png", b"").is_err());
        assert!(write_image_bytes_to_dir("relative/dir", "ok", "png", b"abc").is_err());

        // Unicode/Bangla filename + non-overwrite collision suffix
        let first = PathBuf::from(
            write_image_bytes_to_dir(&dir_str, "ছবি_test", "jpeg", b"fake-jpeg-1").unwrap(),
        );
        let second = PathBuf::from(
            write_image_bytes_to_dir(&dir_str, "ছবি_test", "jpg", b"fake-jpeg-2").unwrap(),
        );
        assert_ne!(first, second);
        assert_eq!(first.extension().and_then(|e| e.to_str()), Some("jpg"));
        assert_eq!(fs::read(&first).unwrap(), b"fake-jpeg-1");
        assert_eq!(fs::read(&second).unwrap(), b"fake-jpeg-2");

        let _ = fs::remove_dir_all(&dir);
    }
}
