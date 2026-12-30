import React, { useState } from "react";
import {
  Crop,
  FileAudio,
  Film,
  FolderOpen,
  Gauge,
  Image,
  Music2,
  Trash2,
  Upload,
  VolumeX,
  Wrench,
} from "lucide-react";
import {
  AudioExtractFormat,
  CompressPreset,
  RecentFileEntry,
  ToolsScreenState,
} from "../types/video";
import {
  describeMedia,
  firstStream,
  fmtSize,
  fmtTime,
  parseTime,
} from "../utils/media";
import { buildVideoScaleFilter } from "../utils/wasmBridge";
import {
  computePixelCropRect,
  DEFAULT_TRANSFORM_CONFIG,
} from "../utils/transformPlanner";
import { CoverImageCard } from "./CoverImageCard";
import { MissingSourceNotice } from "./MissingSourceNotice";
import { OutputNameBar } from "./OutputNameBar";
import { RecentFilesStrip } from "./RecentFilesStrip";
import { TransformToolCard } from "./TransformToolCard";

interface ToolsViewProps {
  state: ToolsScreenState;
  previewUrl?: string | null;
  ffmpegPath?: string | null;
  onChange: (patch: Partial<ToolsScreenState>) => void;
  onBrowseVideo: () => void;
  onPickCoverImage: () => void;
  onClearVideo: () => void;
  recentFiles: RecentFileEntry[];
  onOpenRecent: (entry: RecentFileEntry) => void;
  busy: boolean;
  isLiveTauri: boolean;
  missingSourcePath?: string | null;
  onRetryMissingSource?: () => void;
  onClearMissingSource?: () => void;
}

function estimateCompressSizeLabel(state: ToolsScreenState): string {
  const { video, compressPreset, targetSizeMb, maxHeight, allowUpscale } = state;
  if (!video || !video.sizeBytes) return "—";
  if (compressPreset === "target") {
    return `~${targetSizeMb} MB target`;
  }
  const srcH = firstStream(video, "video")?.height ?? 0;
  let heightFactor = 1.0;
  if (maxHeight > 0 && srcH > 0) {
    if (allowUpscale && maxHeight > srcH) {
      heightFactor = Math.min(2.2, Math.pow(maxHeight / srcH, 1.35));
    } else if (srcH > maxHeight) {
      heightFactor = Math.max(0.45, Math.pow(maxHeight / srcH, 1.25));
    }
  } else if (maxHeight === 480) {
    heightFactor = 0.45;
  } else if (maxHeight === 720) {
    heightFactor = 0.65;
  } else if (maxHeight === 1080) {
    heightFactor = 0.85;
  }
  const presetRatio =
    compressPreset === "high" ? 0.72 : compressPreset === "small" ? 0.32 : 0.5;
  return `~${fmtSize(Math.round(video.sizeBytes * presetRatio * heightFactor))}`;
}

export const ToolsView: React.FC<ToolsViewProps> = ({
  state,
  previewUrl,
  ffmpegPath,
  onChange,
  onBrowseVideo,
  onPickCoverImage,
  onClearVideo,
  recentFiles,
  onOpenRecent,
  busy,
  isLiveTauri,
  missingSourcePath,
  onRetryMissingSource,
  onClearMissingSource,
}) => {
  const {
    video,
    subMode,
    compressPreset,
    targetSizeMb,
    maxHeight,
    allowUpscale,
    compressFormat,
    gifStart,
    gifEnd,
    gifFps,
    gifWidth,
    audioAction,
    audioExtractFormat,
  } = state;
  const videoHeight = video ? (firstStream(video, "video")?.height ?? 0) : 0;
  const scaleInfo = buildVideoScaleFilter(
    videoHeight || undefined,
    maxHeight,
    allowUpscale,
  );
  const origSizeMb = video && video.sizeBytes > 0 ? video.sizeBytes / (1024 * 1024) : 0;
  const targetLargerThanInput =
    compressPreset === "target" && origSizeMb > 0 && targetSizeMb >= origSizeMb;

  const [gifStartInput, setGifStartInput] = useState(fmtTime(gifStart));
  const [gifEndInput, setGifEndInput] = useState(fmtTime(gifEnd));

  React.useEffect(() => {
    setGifStartInput(fmtTime(gifStart));
  }, [gifStart]);

  React.useEffect(() => {
    setGifEndInput(fmtTime(gifEnd));
  }, [gifEnd]);

  if (!video) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 gap-4">
        <MissingSourceNotice
          missingPath={missingSourcePath}
          onRetry={onRetryMissingSource}
          onClear={onClearMissingSource}
          className="w-full max-w-lg"
        />
        <button
          type="button"
          onClick={onBrowseVideo}
          className="w-full max-w-lg rounded-2xl border-2 border-dashed border-[var(--border-strong)] hover:border-[var(--accent)] bg-[var(--bg-surface)]/55 hover:bg-[var(--accent-soft)]/20 p-8 text-center space-y-4 ui-transition cursor-pointer group"
        >
          <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center mx-auto group-hover:scale-105 ui-transition">
            <Wrench className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              Drop a video here for Video Utility
            </h2>
            <p className="text-[13px] text-[var(--text-secondary)]">
              Compress with Target MB presets, create crisp GIFs, or extract / remove audio cleanly.
            </p>
          </div>
          <span className="h-9 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-medium inline-flex items-center gap-2 shadow-xs">
            <Upload className="w-4 h-4" />
            Choose Media File…
          </span>
        </button>


        {isLiveTauri && recentFiles && recentFiles.length > 0 && onOpenRecent && (
          <RecentFilesStrip recent={recentFiles} onOpenRecent={onOpenRecent} />
        )}
      </div>
    );
  }

  const hasVideo = Boolean(firstStream(video, "video"));
  const hasAudio = Boolean(firstStream(video, "audio"));
  const maxDur = video.duration ?? 60;

  const switchSubMode = (nextMode: ToolsScreenState["subMode"]) => {
    const stem =
      nextMode === "compress"
        ? `${video.stem}_compressed`
        : nextMode === "gif"
          ? `${video.stem}_clip`
          : nextMode === "cover"
            ? `${video.stem}_thumbnail`
            : nextMode === "transform"
              ? `${video.stem}_cropped`
              : audioAction === "remove"
                ? `${video.stem}_muted`
                : `${video.stem}_audio`;
    onChange({
      subMode: nextMode,
      outputStem: stem,
      ...(nextMode === "transform" && !state.transform
        ? { transform: { ...DEFAULT_TRANSFORM_CONFIG } }
        : {}),
    });
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3 p-3 overflow-y-auto">
      <MissingSourceNotice
        missingPath={missingSourcePath}
        onRetry={onRetryMissingSource}
        onClear={onClearMissingSource}
        className="shrink-0"
      />
      {/* File Strip */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
            <Film className="w-3.5 h-3.5" />
          </div>
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
              {video.fileName}
            </div>
            <div className="text-[11px] text-[var(--text-secondary)] tabular-nums truncate">
              {describeMedia(video)} · {fmtSize(video.sizeBytes)}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={onBrowseVideo}
            className="h-7 px-2.5 rounded-lg text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] flex items-center gap-1 cursor-pointer disabled:opacity-45"
          >
            <FolderOpen className="w-3 h-3" />
            Change…
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onClearVideo}
            className="h-7 px-2.5 rounded-lg text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] flex items-center gap-1 cursor-pointer disabled:opacity-45"
          >
            <Trash2 className="w-3 h-3" />
            Clear
          </button>
        </div>
      </div>

      {/* Sub-tool Selector */}
      <div className="flex flex-wrap gap-2 shrink-0">
        {(
          [
            { id: "compress", label: "Compress Video", sub: "Presets or Target MB", icon: Gauge },
            { id: "transform", label: "Rotate & Crop", sub: "Flip, aspect & reframe", icon: Crop },
            { id: "gif", label: "Export GIF", sub: "Palette optimized", icon: Image },
            { id: "audio", label: "Extract / Mute Audio", sub: "MP3, M4A, or mute", icon: Music2 },
            { id: "cover", label: "Add Thumbnail", sub: "Cover or intro frame", icon: Image },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = subMode === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              disabled={busy}
              onClick={() => switchSubMode(tab.id)}
              className={`flex-1 min-w-[180px] rounded-xl border p-3 text-left flex items-start gap-2.5 ui-transition cursor-pointer disabled:opacity-50 ${
                active
                  ? "bg-[var(--accent-soft)] border-[var(--accent)]/50 ring-1 ring-[var(--accent)]/30"
                  : "bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border-[var(--border-hairline)]"
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  active ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                }`}
              />
              <div className="min-w-0">
                <div className="text-[12.5px] font-semibold text-[var(--text-primary)] leading-snug">
                  {tab.label}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                  {tab.sub}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Sub-tool Workspace Card */}
      {subMode === "compress" && (
        <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-4 space-y-4">
          <div className="space-y-2">
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Compression Preset
            </label>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { id: "high", title: "High", desc: "Best quality (CRF 20)" },
                  { id: "balanced", title: "Balanced", desc: "Good size & clarity" },
                  { id: "small", title: "Small", desc: "Smaller file (CRF 29)" },
                  { id: "target", title: "Target Size", desc: "Fit inside MB limit" },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  disabled={busy}
                  onClick={() => onChange({ compressPreset: p.id as CompressPreset })}
                  className={`flex-1 min-w-[140px] rounded-xl border p-2.5 text-left ui-transition cursor-pointer disabled:opacity-50 ${
                    compressPreset === p.id
                      ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)]"
                      : "bg-[var(--bg-input)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <div className="text-[12.5px] font-semibold leading-snug">{p.title}</div>
                  <div className="text-[10.5px] text-[var(--text-muted)] leading-snug mt-0.5">
                    {p.desc}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {compressPreset === "target" && (
            <div className="rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-[12px] font-medium text-[var(--text-primary)]">
                    Target size (MB)
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={4000}
                    disabled={busy}
                    value={targetSizeMb}
                    onChange={(e) =>
                      onChange({
                        targetSizeMb: Math.max(1, Number(e.target.value) || 1),
                      })
                    }
                    className="w-20 h-7 px-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-strong)] font-mono text-[12px] text-[var(--text-primary)]"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  {[2, 5, 8, 10, 25, 50].map((mb) => (
                    <button
                      key={mb}
                      type="button"
                      disabled={busy}
                      onClick={() => onChange({ targetSizeMb: mb })}
                      className={`h-6 px-2 rounded-md text-[11px] font-medium cursor-pointer ${
                        targetSizeMb === mb
                          ? "bg-[var(--accent)] text-white"
                          : "bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {mb} MB
                    </button>
                  ))}
                </div>
              </div>
              {targetLargerThanInput && (
                <div className="text-[11px] text-[var(--warning)] leading-snug">
                  Target ({targetSizeMb} MB) is ≥ original ({origSizeMb.toFixed(1)} MB) — lowering it below {Math.max(1, Math.floor(origSizeMb))} MB will shrink the file instead of growing it.
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                {allowUpscale ? "Target resolution" : "Resolution cap"}
              </label>
              <div className="grid grid-cols-5 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                {(
                  [
                    { h: 0, label: "Orig" },
                    { h: 480, label: "480p" },
                    { h: 720, label: "720p" },
                    { h: 1080, label: "1080p" },
                    { h: 2160, label: "4K" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.h}
                    type="button"
                    disabled={busy}
                    onClick={() => onChange({ maxHeight: item.h })}
                    className={`h-7 rounded-lg text-[11px] font-medium cursor-pointer ui-transition ${
                      maxHeight === item.h
                        ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              {maxHeight > 0 && (
                <label className="flex items-center gap-2 pt-0.5 text-[11.5px] text-[var(--text-secondary)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={allowUpscale}
                    onChange={(e) => onChange({ allowUpscale: e.target.checked })}
                    className="w-3.5 h-3.5 accent-[var(--accent)] cursor-pointer"
                  />
                  <span>Force resize / upscale smaller videos to {maxHeight === 2160 ? "4K" : `${maxHeight}p`}</span>
                </label>
              )}
              {maxHeight > 0 && (
                <div className="text-[11px] text-[var(--text-muted)] leading-snug">
                  {scaleInfo.description}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Output container
              </label>
              <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                {(["mp4", "mkv"] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    disabled={busy}
                    onClick={() => onChange({ compressFormat: fmt })}
                    className={`h-7 rounded-lg text-[11.5px] font-medium uppercase cursor-pointer ui-transition ${
                      compressFormat === fmt
                        ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    {fmt}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="text-[12px] text-[var(--text-secondary)] flex items-center justify-between pt-2 border-t border-[var(--border-hairline)]">
            <span>Original: {fmtSize(video.sizeBytes)}</span>
            <span className="font-medium text-[var(--text-primary)]">
              Est. output: {estimateCompressSizeLabel(state)}
            </span>
          </div>
        </div>
      )}

      {subMode === "gif" && (
        <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-4 space-y-4">
          {!hasVideo ? (
            <div className="text-[12.5px] text-[var(--warning)]">
              GIF export requires a video stream.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    GIF Start
                  </label>
                  <input
                    type="text"
                    disabled={busy}
                    value={gifStartInput}
                    onChange={(e) => setGifStartInput(e.target.value)}
                    onBlur={() => {
                      const p = parseTime(gifStartInput);
                      if (p !== null && p < gifEnd) {
                        onChange({ gifStart: Math.max(0, p) });
                      } else {
                        setGifStartInput(fmtTime(gifStart));
                      }
                    }}
                    className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] font-mono text-[12px] text-[var(--text-primary)]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    GIF End
                  </label>
                  <input
                    type="text"
                    disabled={busy}
                    value={gifEndInput}
                    onChange={(e) => setGifEndInput(e.target.value)}
                    onBlur={() => {
                      const p = parseTime(gifEndInput);
                      if (p !== null && p > gifStart) {
                        onChange({ gifEnd: Math.min(maxDur, p) });
                      } else {
                        setGifEndInput(fmtTime(gifEnd));
                      }
                    }}
                    className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] font-mono text-[12px] text-[var(--text-primary)]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Frame rate
                  </label>
                  <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                    {([10, 15, 24] as const).map((fps) => (
                      <button
                        key={fps}
                        type="button"
                        disabled={busy}
                        onClick={() => onChange({ gifFps: fps })}
                        className={`h-7 rounded-lg text-[11.5px] font-medium cursor-pointer ${
                          gifFps === fps
                            ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {fps} FPS
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Max width
                  </label>
                  <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                    {([480, 640, 720] as const).map((w) => (
                      <button
                        key={w}
                        type="button"
                        disabled={busy}
                        onClick={() => onChange({ gifWidth: w })}
                        className={`h-7 rounded-lg text-[11.5px] font-medium cursor-pointer ${
                          gifWidth === w
                            ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {w}px
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="text-[11.5px] text-[var(--text-secondary)]">
                Duration:{" "}
                <strong className="font-mono text-[var(--text-primary)]">
                  {fmtTime(Math.max(0, gifEnd - gifStart))}
                </strong>{" "}
                · Uses custom color palette for sharp colors and smooth motion.
              </div>
            </>
          )}
        </div>
      )}

      {subMode === "audio" && (
        <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-4 space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy || !hasAudio}
              onClick={() =>
                onChange({
                  audioAction: "extract",
                  outputStem: `${video.stem}_audio`,
                })
              }
              className={`rounded-xl border p-3 text-left flex items-start gap-2.5 cursor-pointer disabled:opacity-45 ${
                audioAction === "extract"
                  ? "bg-[var(--accent-soft)] border-[var(--accent)]"
                  : "bg-[var(--bg-input)] border-[var(--border-hairline)]"
              }`}
            >
              <FileAudio className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
              <div>
                <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  Extract Audio
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  {hasAudio ? "Save audio track separately" : "No audio track found"}
                </div>
              </div>
            </button>

            <button
              type="button"
              disabled={busy || !hasVideo}
              onClick={() =>
                onChange({
                  audioAction: "remove",
                  outputStem: `${video.stem}_muted`,
                })
              }
              className={`rounded-xl border p-3 text-left flex items-start gap-2.5 cursor-pointer disabled:opacity-45 ${
                audioAction === "remove"
                  ? "bg-[var(--accent-soft)] border-[var(--accent)]"
                  : "bg-[var(--bg-input)] border-[var(--border-hairline)]"
              }`}
            >
              <VolumeX className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
              <div>
                <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  Remove Audio (Mute)
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Lossless stream copy without sound
                </div>
              </div>
            </button>
          </div>

          {audioAction === "extract" && hasAudio && (
            <div className="space-y-1.5">
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Audio format
              </label>
              <div className="grid grid-cols-4 gap-1.5 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                {(["mp3", "m4a", "flac", "wav"] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      onChange({ audioExtractFormat: fmt as AudioExtractFormat })
                    }
                    className={`h-7 rounded-lg text-[11.5px] font-medium uppercase cursor-pointer ${
                      audioExtractFormat === fmt
                        ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    {fmt}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}


      {subMode === "cover" && (
        <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-4 space-y-3">
          {!hasVideo ? (
            <div className="text-[12.5px] text-[var(--warning)]">
              Add Thumbnail requires a video track.
            </div>
          ) : (
            <CoverImageCard
              cover={state.cover}
              format={video.ext === "mkv" || video.ext === "mov" ? video.ext : "mp4"}
              busy={busy}
              onPickImage={onPickCoverImage}
              onChange={(cover) => onChange({ cover })}
            />
          )}
        </div>
      )}

      {subMode === "transform" && (
        !hasVideo ? (
          <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-4 text-[12.5px] text-[var(--warning)]">
            Rotate &amp; Crop requires a video track.
          </div>
        ) : (
          <TransformToolCard
            video={video}
            previewUrl={previewUrl}
            ffmpegPath={ffmpegPath}
            value={state.transform ?? DEFAULT_TRANSFORM_CONFIG}
            busy={busy}
            onChange={(transform) => onChange({ transform })}
          />
        )
      )}
    </div>
  );
};

interface ToolsInspectorProps {
  state: ToolsScreenState;
  onChange: (patch: Partial<ToolsScreenState>) => void;
  outputDir: string;
  onChooseOutputDir: () => void;
  onResetOutputDir: () => void;
  existingFiles: Set<string>;
  resolvedOverride?: {
    fullPath: string;
    finalStem: string;
    collisionAdjusted: boolean;
  } | null;
  busy: boolean;
}

export function getToolsOutputExt(state: ToolsScreenState): string {
  if (state.subMode === "compress") return state.compressFormat;
  if (state.subMode === "transform") return state.transform?.format ?? "mp4";
  if (state.subMode === "gif") return "gif";
  if (state.subMode === "cover") {
    const ext = (state.video?.ext || "mp4").toLowerCase();
    return ext === "mkv" || ext === "mov" ? ext : "mp4";
  }
  if (state.audioAction === "remove") return state.video?.ext || "mkv";
  return state.audioExtractFormat;
}

export const ToolsInspector: React.FC<ToolsInspectorProps> = ({
  state,
  onChange,
  outputDir,
  onChooseOutputDir,
  onResetOutputDir,
  existingFiles,
  resolvedOverride,
  busy,
}) => {
  const { video, subMode, outputStem } = state;
  if (!video) {
    return (
      <div className="rounded-xl bg-[var(--bg-surface-elevated)]/40 border border-[var(--border-hairline)] p-4 text-center text-[12px] text-[var(--text-muted)]">
        Load a file in Video Utility to configure Compress, Crop, GIF, or Audio export.
      </div>
    );
  }

  const ext = getToolsOutputExt(state);

  return (
    <div className="space-y-3">
      <div className="rounded-xl bg-[var(--bg-surface-elevated)]/50 border border-[var(--border-hairline)] p-2.5 space-y-1.5 text-[12px]">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          Tool Summary
        </div>
        <div className="flex justify-between">
          <span className="text-[var(--text-secondary)]">Action</span>
          <span className="font-semibold text-[var(--text-primary)] capitalize">
            {subMode === "audio"
              ? state.audioAction === "extract"
                ? `Extract ${state.audioExtractFormat.toUpperCase()}`
                : "Lossless Mute"
              : subMode === "gif"
                ? "Animated GIF"
                : subMode === "cover"
                  ? "Add Thumbnail"
                  : subMode === "transform"
                    ? "Rotate & Crop"
                    : `Compress (${state.compressPreset})`}
          </span>
        </div>
        {subMode === "transform" && (
          <div className="flex justify-between">
            <span className="text-[var(--text-secondary)]">Output size</span>
            <span className="font-mono tabular-nums font-medium text-[var(--accent)]">
              {(() => {
                const vs = firstStream(video, "video");
                const rect = computePixelCropRect(
                  vs?.width ?? 1920,
                  vs?.height ?? 1080,
                  state.transform ?? DEFAULT_TRANSFORM_CONFIG,
                );
                return `${rect.width} × ${rect.height}`;
              })()}
            </span>
          </div>
        )}
        {subMode === "compress" && (
          <div className="flex justify-between">
            <span className="text-[var(--text-secondary)]">Estimated size</span>
            <span className="font-mono font-medium text-[var(--accent)]">
              {estimateCompressSizeLabel(state)}
            </span>
          </div>
        )}
      </div>

      <OutputNameBar
        stem={outputStem}
        onChangeStem={(val) => onChange({ outputStem: val })}
        ext={ext}
        sourceFolder={video.folder}
        customOutputDir={outputDir}
        onChooseFolder={onChooseOutputDir}
        onResetFolder={onResetOutputDir}
        existingFiles={existingFiles}
        resolvedOverride={resolvedOverride}
        disabled={busy}
      />
    </div>
  );
};
