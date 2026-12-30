import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Crop,
  FlipHorizontal2,
  FlipVertical2,
  Loader2,
  RotateCcw,
  RotateCw,
} from "lucide-react";
import { MediaInfo } from "../types/video";
import { firstStream, fmtTime } from "../utils/media";
import { CropHandle, resizeCropRectByHandle } from "../utils/imageUtility";
import { tauriExtractPreviewFrame } from "../utils/tauriBridge";
import {
  ASPECT_PRESETS,
  aspectRatioForPreset,
  computePixelCropRect,
  CropAspectPreset,
  DEFAULT_TRANSFORM_CONFIG,
  fitCropToAspect,
  FULL_CROP,
  initialPreviewTimestamp,
  NormalizedCrop,
  rotatedDimensions,
  rotateStep,
  TransformConfig,
} from "../utils/transformPlanner";

interface TransformToolCardProps {
  video: MediaInfo;
  previewUrl?: string | null;
  ffmpegPath?: string | null;
  value: TransformConfig;
  busy: boolean;
  onChange: (next: TransformConfig) => void;
}

const CROP_HANDLES: Array<{
  id: Exclude<CropHandle, "move">;
  className: string;
  innerClass: string;
  cursor: string;
}> = [
  {
    id: "nw",
    className: "top-0 left-0 -translate-x-1/2 -translate-y-1/2 w-5 h-5",
    innerClass: "w-3 h-3 rounded-full bg-white border-2 border-[var(--accent)] shadow-sm",
    cursor: "nwse-resize",
  },
  {
    id: "ne",
    className: "top-0 right-0 translate-x-1/2 -translate-y-1/2 w-5 h-5",
    innerClass: "w-3 h-3 rounded-full bg-white border-2 border-[var(--accent)] shadow-sm",
    cursor: "nesw-resize",
  },
  {
    id: "sw",
    className: "bottom-0 left-0 -translate-x-1/2 translate-y-1/2 w-5 h-5",
    innerClass: "w-3 h-3 rounded-full bg-white border-2 border-[var(--accent)] shadow-sm",
    cursor: "nesw-resize",
  },
  {
    id: "se",
    className: "bottom-0 right-0 translate-x-1/2 translate-y-1/2 w-5 h-5",
    innerClass: "w-3 h-3 rounded-full bg-white border-2 border-[var(--accent)] shadow-sm",
    cursor: "nwse-resize",
  },
  {
    id: "n",
    className: "top-0 left-1/2 -translate-x-1/2 -translate-y-1/2 w-8 h-4",
    innerClass: "w-5 h-1.5 rounded-full bg-white border border-[var(--accent)] shadow-sm",
    cursor: "ns-resize",
  },
  {
    id: "s",
    className: "bottom-0 left-1/2 -translate-x-1/2 translate-y-1/2 w-8 h-4",
    innerClass: "w-5 h-1.5 rounded-full bg-white border border-[var(--accent)] shadow-sm",
    cursor: "ns-resize",
  },
  {
    id: "w",
    className: "top-1/2 left-0 -translate-x-1/2 -translate-y-1/2 w-4 h-8",
    innerClass: "w-1.5 h-5 rounded-full bg-white border border-[var(--accent)] shadow-sm",
    cursor: "ew-resize",
  },
  {
    id: "e",
    className: "top-1/2 right-0 translate-x-1/2 -translate-y-1/2 w-4 h-8",
    innerClass: "w-1.5 h-5 rounded-full bg-white border border-[var(--accent)] shadow-sm",
    cursor: "ew-resize",
  },
];

export const TransformToolCard: React.FC<TransformToolCardProps> = ({
  video,
  previewUrl,
  ffmpegPath,
  value,
  busy,
  onChange,
}) => {
  const frameRef = useRef<HTMLDivElement>(null);
  const stageContainerRef = useRef<HTMLDivElement>(null);
  const [stageContainerW, setStageContainerW] = useState<number>(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const dragRef = useRef<{
    handle: CropHandle;
    startX: number;
    startY: number;
    startCrop: NormalizedCrop;
    boxW: number;
    boxH: number;
  } | null>(null);
  const draftCropRef = useRef<NormalizedCrop | null>(null);
  const [draftCrop, setDraftCrop] = useState<NormalizedCrop | null>(null);

  const duration = video.duration && Number.isFinite(video.duration) && video.duration > 0
    ? video.duration
    : 0;
  const [frameTime, setFrameTime] = useState<number>(() => initialPreviewTimestamp(duration));
  const [extractedFrame, setExtractedFrame] = useState<string | null>(null);
  const [frameLoading, setFrameLoading] = useState(false);
  const [frameError, setFrameError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);
  const hasFrameRef = useRef(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const pendingReqRef = useRef<{
    ffmpegPath: string;
    mediaPath: string;
    time: number;
    seq: number;
  } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pendingReqRef.current = null;
    };
  }, []);

  // Reset initial frame timestamp and clear stale frame when switching videos
  useEffect(() => {
    reqSeqRef.current += 1;
    pendingReqRef.current = null;
    hasFrameRef.current = false;
    setFrameTime(initialPreviewTimestamp(duration));
    setExtractedFrame(null);
    setFrameError(null);
    draftCropRef.current = null;
    setDraftCrop(null);
  }, [video.path, duration]);

  // Track available preview container width so the frame fills the full width cleanly
  useEffect(() => {
    const el = stageContainerRef.current;
    if (!el) return;
    const update = () => setStageContainerW(el.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const ro = new ResizeObserver(() => update());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Extract a crisp JPEG preview frame via FFmpeg on Desktop (debounced + single-flight so rapid scrubbing never spawns overlapping FFmpeg processes)
  const canUseFfmpegFrame = Boolean(ffmpegPath && video.path);
  useEffect(() => {
    if (!canUseFfmpegFrame || !ffmpegPath) return;
    const seq = ++reqSeqRef.current;
    setFrameLoading(true);
    setFrameError(null);

    const runNext = () => {
      if (inFlightRef.current || !pendingReqRef.current) return;
      const req = pendingReqRef.current;
      pendingReqRef.current = null;
      inFlightRef.current = true;
      void tauriExtractPreviewFrame(req.ffmpegPath, req.mediaPath, req.time, 960)
        .then((dataUrl) => {
          if (!mountedRef.current || reqSeqRef.current !== req.seq) return;
          hasFrameRef.current = true;
          setExtractedFrame(dataUrl);
          setFrameError(null);
        })
        .catch((err) => {
          if (!mountedRef.current || reqSeqRef.current !== req.seq) return;
          setFrameError(String(err));
        })
        .finally(() => {
          inFlightRef.current = false;
          if (!mountedRef.current) return;
          if (pendingReqRef.current) {
            runNext();
          } else if (reqSeqRef.current === req.seq) {
            setFrameLoading(false);
          }
        });
    };

    const delay = hasFrameRef.current ? 100 : 0;
    const timer = window.setTimeout(() => {
      pendingReqRef.current = {
        ffmpegPath,
        mediaPath: video.path,
        time: frameTime,
        seq,
      };
      runNext();
    }, delay);

    return () => {
      window.clearTimeout(timer);
    };
  }, [canUseFfmpegFrame, ffmpegPath, video.path, frameTime]);

  // Keep Web <video> frame synced when scrubbing without FFmpeg backend
  useEffect(() => {
    if (canUseFfmpegFrame || !videoRef.current || !previewUrl) return;
    const el = videoRef.current;
    if (Math.abs(el.currentTime - frameTime) > 0.05) {
      try {
        el.currentTime = frameTime;
      } catch {
        // Ignore seek before metadata ready
      }
    }
  }, [canUseFfmpegFrame, previewUrl, frameTime]);

  const vStream = firstStream(video, "video");
  const srcW = Math.max(2, vStream?.width ?? 1920);
  const srcH = Math.max(2, vStream?.height ?? 1080);

  const activeCrop = draftCrop ?? value.crop;
  const rotated = useMemo(
    () => rotatedDimensions(srcW, srcH, value.rotation),
    [srcW, srcH, value.rotation],
  );
  const pixelRect = useMemo(
    () => computePixelCropRect(srcW, srcH, { rotation: value.rotation, crop: activeCrop }),
    [srcW, srcH, value.rotation, activeCrop],
  );
  const targetAspect = aspectRatioForPreset(value.aspectPreset);
  const previewSrc = extractedFrame || video.thumbnail || null;

  const handleRotate = (delta: 90 | -90 | 180) => {
    const nextRot = rotateStep(value.rotation, delta);
    const nextDims = rotatedDimensions(srcW, srcH, nextRot);
    const nextCrop = targetAspect
      ? fitCropToAspect(targetAspect, nextDims.width, nextDims.height)
      : { ...FULL_CROP };
    onChange({ ...value, rotation: nextRot, crop: nextCrop });
  };

  const handleAspectPreset = (preset: CropAspectPreset) => {
    const ratio = aspectRatioForPreset(preset);
    const nextCrop =
      preset === "free"
        ? { ...FULL_CROP }
        : fitCropToAspect(ratio, rotated.width, rotated.height, value.crop);
    onChange({ ...value, aspectPreset: preset, crop: nextCrop });
  };

  const startDrag = (handle: CropHandle, e: React.PointerEvent<HTMLElement>) => {
    if (busy || !frameRef.current) return;
    e.stopPropagation();
    const bounds = frameRef.current.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    frameRef.current.setPointerCapture(e.pointerId);
    draftCropRef.current = value.crop;
    setDraftCrop(value.crop);
    dragRef.current = {
      handle,
      startX: e.clientX,
      startY: e.clientY,
      startCrop: { ...value.crop },
      boxW: bounds.width,
      boxH: bounds.height,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = (e.clientX - drag.startX) / Math.max(1, drag.boxW);
    const dy = (e.clientY - drag.startY) / Math.max(1, drag.boxH);
    const next = resizeCropRectByHandle(
      drag.startCrop,
      drag.handle,
      dx,
      dy,
      rotated.width,
      rotated.height,
      targetAspect,
    );
    draftCropRef.current = next;
    setDraftCrop(next);
  };

  const handlePointerUp = () => {
    if (dragRef.current && draftCropRef.current) {
      const finalCrop = draftCropRef.current;
      draftCropRef.current = null;
      setDraftCrop(null);
      dragRef.current = null;
      onChange({ ...value, crop: finalCrop });
      return;
    }
    dragRef.current = null;
  };

  const handlePointerCancel = () => {
    draftCropRef.current = null;
    setDraftCrop(null);
    dragRef.current = null;
  };

  const isRotatedQuarter = value.rotation === 90 || value.rotation === 270;
  const mediaCssTransform = [
    "translate(-50%, -50%)",
    value.rotation ? `rotate(${value.rotation}deg)` : "",
    value.flipH ? "scaleX(-1)" : "",
    value.flipV ? "scaleY(-1)" : "",
  ]
    .filter(Boolean)
    .join(" ");

  // Responsive stage dimensions filling full available width (capped at 265px height so external scrubber stays visible on 1280×720)
  const stageSize = useMemo(() => {
    const availW = stageContainerW > 0 ? Math.max(200, stageContainerW - 32) : 720;
    const maxH = 265;
    const ratio = rotated.width / Math.max(1, rotated.height);
    let w = availW;
    let h = w / ratio;
    if (h > maxH) {
      h = maxH;
      w = h * ratio;
    }
    return { w: Math.max(120, Math.round(w)), h: Math.max(96, Math.round(h)) };
  }, [stageContainerW, rotated.width, rotated.height]);

  const rotationLabel =
    value.rotation === 90
      ? "90° CW"
      : value.rotation === 270
        ? "90° CCW"
        : value.rotation === 180
          ? "180°"
          : "";
  const hintParts = [`${pixelRect.width} × ${pixelRect.height} px`];
  if (rotationLabel) hintParts.push(rotationLabel);
  if (value.flipH) hintParts.push("Flip H");
  if (value.flipV) hintParts.push("Flip V");

  return (
    <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-3.5 space-y-3">
      {/* Orientation & Flip Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => handleRotate(-90)}
            className="h-8 px-2.5 rounded-lg bg-[var(--bg-input)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 ui-transition cursor-pointer disabled:opacity-45 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            90° CCW
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleRotate(90)}
            className="h-8 px-2.5 rounded-lg bg-[var(--bg-input)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 ui-transition cursor-pointer disabled:opacity-45 whitespace-nowrap shrink-0"
          >
            <RotateCw className="w-3.5 h-3.5" />
            90° CW
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleRotate(180)}
            className={`h-8 px-2.5 rounded-lg border text-[12px] font-medium inline-flex items-center gap-1.5 ui-transition cursor-pointer disabled:opacity-45 whitespace-nowrap shrink-0 ${
              value.rotation === 180
                ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]"
                : "bg-[var(--bg-input)] hover:bg-[var(--bg-surface-hover)] border-[var(--border-hairline)] text-[var(--text-primary)]"
            }`}
          >
            180°
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onChange({ ...value, flipH: !value.flipH })}
            className={`h-8 px-2.5 rounded-lg border text-[12px] font-medium inline-flex items-center gap-1.5 ui-transition cursor-pointer disabled:opacity-45 whitespace-nowrap shrink-0 ${
              value.flipH
                ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]"
                : "bg-[var(--bg-input)] hover:bg-[var(--bg-surface-hover)] border-[var(--border-hairline)] text-[var(--text-primary)]"
            }`}
          >
            <FlipHorizontal2 className="w-3.5 h-3.5" />
            Flip H
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onChange({ ...value, flipV: !value.flipV })}
            className={`h-8 px-2.5 rounded-lg border text-[12px] font-medium inline-flex items-center gap-1.5 ui-transition cursor-pointer disabled:opacity-45 whitespace-nowrap shrink-0 ${
              value.flipV
                ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]"
                : "bg-[var(--bg-input)] hover:bg-[var(--bg-surface-hover)] border-[var(--border-hairline)] text-[var(--text-primary)]"
            }`}
          >
            <FlipVertical2 className="w-3.5 h-3.5" />
            Flip V
          </button>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => onChange({ ...DEFAULT_TRANSFORM_CONFIG, format: value.format })}
          className="h-8 px-2.5 rounded-lg text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] cursor-pointer disabled:opacity-45 whitespace-nowrap shrink-0"
        >
          Reset
        </button>
      </div>

      {/* Aspect Ratio Presets */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] inline-flex items-center gap-1.5">
            <Crop className="w-3 h-3" />
            Crop Aspect Ratio
          </span>
          <span className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
            {pixelRect.width} × {pixelRect.height} · ({pixelRect.x}, {pixelRect.y})
          </span>
        </div>
        <div className="grid grid-cols-7 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
          {ASPECT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              disabled={busy}
              onClick={() => handleAspectPreset(preset.id)}
              className={`h-7 rounded-lg text-[11px] font-medium ui-transition cursor-pointer whitespace-nowrap shrink-0 ${
                value.aspectPreset === preset.id
                  ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* Interactive Crop Preview Stage */}
      <div className="space-y-2">
        <div
          ref={stageContainerRef}
          className="flex flex-col items-center justify-center rounded-xl bg-black/90 border border-[var(--border-hairline)] p-4 select-none overflow-visible"
        >
          <div
            ref={frameRef}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            style={{
              width: stageSize.w,
              height: stageSize.h,
              maxWidth: "100%",
            }}
            className="relative touch-none"
          >
            {/* Inner clipped layer: rotated/flipped frame + darkened crop mask */}
            <div className="absolute inset-0 overflow-hidden rounded-md bg-neutral-900">
              {previewSrc ? (
                <img
                  src={previewSrc}
                  alt={video.fileName}
                  draggable={false}
                  style={{
                    position: "absolute",
                    left: "50%",
                    top: "50%",
                    transform: mediaCssTransform,
                    width: isRotatedQuarter ? `${stageSize.h}px` : `${stageSize.w}px`,
                    height: isRotatedQuarter ? `${stageSize.w}px` : `${stageSize.h}px`,
                    maxWidth: "none",
                    maxHeight: "none",
                  }}
                  className="object-contain pointer-events-none select-none transition-transform duration-150"
                />
              ) : previewUrl ? (
                <video
                  ref={videoRef}
                  src={previewUrl}
                  muted
                  playsInline
                  preload="metadata"
                  onLoadedMetadata={() => {
                    if (videoRef.current && frameTime > 0) {
                      try {
                        videoRef.current.currentTime = frameTime;
                      } catch {
                        // Ignore seek errors
                      }
                    }
                  }}
                  style={{
                    position: "absolute",
                    left: "50%",
                    top: "50%",
                    transform: mediaCssTransform,
                    width: isRotatedQuarter ? `${stageSize.h}px` : `${stageSize.w}px`,
                    height: isRotatedQuarter ? `${stageSize.w}px` : `${stageSize.h}px`,
                    maxWidth: "none",
                    maxHeight: "none",
                  }}
                  className="object-contain pointer-events-none select-none transition-transform duration-150"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-[12px] text-white/65 px-4 text-center">
                  {frameLoading ? (
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                      Loading preview frame…
                    </span>
                  ) : frameError ? (
                    <span className="text-amber-300/90">{frameError}</span>
                  ) : (
                    <span>
                      {video.fileName} · {rotated.width} × {rotated.height}
                    </span>
                  )}
                </div>
              )}

              {/* Subtle spinner overlay when scrubbing onto a new frame */}
              {frameLoading && previewSrc && (
                <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-black/70 text-white/90 text-[10.5px] inline-flex items-center gap-1.5 backdrop-blur-xs pointer-events-none">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Updating frame…
                </div>
              )}

              {/* Darkened mask outside crop */}
              <div
                style={{
                  left: `${activeCrop.x * 100}%`,
                  top: `${activeCrop.y * 100}%`,
                  width: `${activeCrop.w * 100}%`,
                  height: `${activeCrop.h * 100}%`,
                  boxShadow: "0 0 0 9999px rgba(0, 0, 0, 0.56)",
                }}
                className="absolute pointer-events-none"
              />
            </div>

            {/* Outer unclipped overlay: crop box border, guides, 8 handles, live W × H pill */}
            <div
              onPointerDown={(e) => startDrag("move", e)}
              style={{
                left: `${activeCrop.x * 100}%`,
                top: `${activeCrop.y * 100}%`,
                width: `${activeCrop.w * 100}%`,
                height: `${activeCrop.h * 100}%`,
              }}
              className="absolute border-2 border-[var(--accent)] cursor-move rounded-[2px]"
            >
              {/* Rule-of-thirds guides while dragging or cropped */}
              {(draftCrop || activeCrop.w < 0.99 || activeCrop.h < 0.99) && (
                <>
                  <div className="absolute inset-y-0 left-1/3 w-px bg-white/40 pointer-events-none" />
                  <div className="absolute inset-y-0 left-2/3 w-px bg-white/40 pointer-events-none" />
                  <div className="absolute inset-x-0 top-1/3 h-px bg-white/40 pointer-events-none" />
                  <div className="absolute inset-x-0 top-2/3 h-px bg-white/40 pointer-events-none" />
                </>
              )}

              {/* Live floating W × H + orientation hint pill */}
              <div
                className={`absolute left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-md text-[11px] font-mono tabular-nums whitespace-nowrap pointer-events-none z-20 transition-shadow ${
                  activeCrop.y < 0.14 ? "top-2" : "-top-7"
                } ${
                  draftCrop
                    ? "bg-black/85 text-white ring-1 ring-[var(--accent)] shadow-md"
                    : "bg-black/75 text-white/95 backdrop-blur-xs"
                }`}
              >
                {hintParts.join(" · ")}
              </div>

              {/* 8 unclipped drag handles */}
              {!busy &&
                CROP_HANDLES.map((h) => (
                  <div
                    key={h.id}
                    data-transform-handle={h.id}
                    style={{ cursor: h.cursor }}
                    onPointerDown={(e) => startDrag(h.id, e)}
                    className={`absolute flex items-center justify-center z-10 ${h.className}`}
                  >
                    <span className={h.innerClass} />
                  </div>
                ))}
            </div>
          </div>
        </div>

        {/* Preview timeline scrubber placed cleanly outside the preview panel */}
        {duration > 0.2 && (canUseFfmpegFrame || previewUrl) && (
          <div className="flex items-center gap-2.5 px-3 py-2 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] text-[11px] text-[var(--text-secondary)]">
            <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)] shrink-0">
              Frame
            </span>
            <button
              type="button"
              onClick={() => setFrameTime(0)}
              title="Jump to first frame (0.0s)"
              className={`px-1.5 h-5 rounded font-mono text-[10.5px] border cursor-pointer shrink-0 ui-transition ${
                frameTime <= 0.05
                  ? "bg-[var(--accent)] border-[var(--accent)] text-white"
                  : "bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
              }`}
            >
              0s
            </button>
            <input
              type="range"
              aria-label="Preview frame timestamp"
              min={0}
              max={Math.max(0.1, duration - 0.05)}
              step={0.1}
              value={Math.min(frameTime, Math.max(0.1, duration - 0.05))}
              onChange={(e) => setFrameTime(Number(e.target.value))}
              className="flex-1 h-1 accent-[var(--accent)] cursor-pointer"
            />
            <span className="font-mono tabular-nums text-[var(--text-primary)] shrink-0 min-w-[104px] text-right">
              {fmtTime(frameTime)} / {fmtTime(duration)}
            </span>
          </div>
        )}
      </div>

      {/* Container Format & Summary */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-[var(--border-hairline)]">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Output
          </span>
          <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
            {(["mp4", "mkv"] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                disabled={busy}
                onClick={() => onChange({ ...value, format: fmt })}
                className={`h-6 px-2.5 rounded-md text-[11px] font-medium uppercase cursor-pointer ${
                  value.format === fmt
                    ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                    : "text-[var(--text-secondary)]"
                }`}
              >
                {fmt}
              </button>
            ))}
          </div>
        </div>
        <div className="text-[11.5px] text-[var(--text-secondary)] tabular-nums">
          Even-pixel output · Audio preserved
          {rotationLabel ? ` · ${rotationLabel}` : ""}
          {value.flipH ? " · Flip H" : ""}
          {value.flipV ? " · Flip V" : ""}
        </div>
      </div>
    </div>
  );
};
