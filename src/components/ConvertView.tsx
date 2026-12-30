import React from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FileVideo,
  Film,
  Image as ImageIcon,
  Plus,
  RotateCw,
  Trash2,
  Upload,
  Wand2,
} from "lucide-react";
import {
  ConvertMode,
  ConvertScreenState,
  CoverConfig,
  ImageFormat,
  ImageQualityPreset,
  OutputFormat,
  RecentFileEntry,
} from "../types/video";
import {
  applyBatchPattern,
  copyProblems,
  describeMedia,
  firstStream,
  fmtSize,
  fmtTime,
  getImageEncoderUnsupportedReason,
  getReencodeUnsupportedReason,
  isImageMedia,
  resolveOutputPath,
  validateWindowsFilename,
} from "../utils/media";
import { CoverImageCard } from "./CoverImageCard";
import { isTauriRuntime } from "../utils/tauriBridge";
import { OutputNameBar } from "./OutputNameBar";
import { RecentFilesStrip } from "./RecentFilesStrip";

interface ConvertStageProps {
  state: ConvertScreenState;
  onChange: (patch: Partial<ConvertScreenState>) => void;
  onAddMockFiles: () => void;
  onFocusItem: (id: string) => void;
  onToggleSelect: (id: string) => void;
  onRemoveItem: (id: string) => void;
  onRetryMissingItem?: (id: string, inputPath: string) => void;
  onRemoveSelected: () => void;
  onClear: () => void;
  outputDir: string;
  existingFiles: Set<string>;
  resolvedMap?: Record<
    string,
    { fullPath: string; finalStem: string; collisionAdjusted: boolean }
  >;
  recentFiles?: RecentFileEntry[];
  onOpenRecent?: (entry: RecentFileEntry) => void;
  busy: boolean;
}

export const ConvertView: React.FC<ConvertStageProps> = ({
  state,
  onChange,
  onAddMockFiles,
  onFocusItem,
  onToggleSelect,
  onRemoveItem,
  onRetryMissingItem,
  onRemoveSelected,
  onClear,
  outputDir,
  existingFiles,
  resolvedMap,
  recentFiles = [],
  onOpenRecent,
  busy,
}) => {
  const { mode, items, focusedId, format, imageFormat, reencode } = state;
  const isImage = mode === "image";
  const activeExt = isImage ? imageFormat : format;

  const taken = new Set<string>(existingFiles);
  const resolvedList = items.map((item) => {
    const isMissing = Boolean(item.media.missing);
    const v = isMissing ? undefined : firstStream(item.media, "video");
    const a = isMissing ? undefined : firstStream(item.media, "audio");
    const problems =
      isMissing || isImage || reencode ? [] : copyProblems(item.media, format);
    const noAudioForMp3 = !isMissing && !isImage && format === "mp3" && !a;
    const nameError = validateWindowsFilename(item.outputStem);
    const folder = outputDir || item.media.folder;
    const resolved =
      resolvedMap?.[item.id] ??
      resolveOutputPath(folder, item.outputStem || "output", activeExt, taken);
    taken.add(resolved.fullPath.toLowerCase());
    return {
      item,
      isMissing,
      video: v,
      problems,
      noAudioForMp3,
      nameError,
      resolved,
    };
  });

  const selectedCount = items.filter((i) => i.selected).length;
  const missingCount = items.filter((i) => i.media.missing).length;

  const handleModeSwitch = (nextMode: ConvertMode) => {
    if (nextMode === mode) return;
    if (items.length > 0) {
      onChange({ mode: nextMode, items: [], focusedId: null });
    } else {
      onChange({ mode: nextMode });
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2.5 p-3 overflow-hidden">
      {/* Mode Switcher */}
      <div className="flex items-center justify-between gap-2 shrink-0">
        <div className="inline-flex p-1 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] gap-1">
          {(
            [
              { id: "media", label: "Videos & Audio", icon: Film },
              { id: "image", label: "Images (PNG / JPG / WebP)", icon: ImageIcon },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = mode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                disabled={busy}
                onClick={() => handleModeSwitch(tab.id)}
                className={`h-7 px-2.5 rounded-lg text-[11.5px] font-medium flex items-center gap-1.5 ui-transition cursor-pointer disabled:opacity-50 ${
                  active
                    ? "bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent)]/30"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
        <span className="text-[11px] text-[var(--text-muted)] hidden sm:inline">
          Dropping {isImage ? "videos" : "images"} onto an empty queue switches automatically
        </span>
      </div>

      {/* Drop Zone */}
      <button
        type="button"
        disabled={busy}
        onClick={onAddMockFiles}
        className="w-full rounded-2xl border-2 border-dashed border-[var(--border-strong)] hover:border-[var(--accent)] disabled:opacity-50 bg-[var(--bg-surface)]/50 hover:bg-[var(--accent-soft)]/25 px-4 py-3 flex items-center justify-between gap-3 ui-transition cursor-pointer disabled:cursor-not-allowed group shrink-0"
      >
        <div className="flex items-center gap-3 text-left min-w-0">
          <div className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0 group-hover:scale-105 ui-transition">
            <Upload className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
              {isImage
                ? "Drop images here to convert (PNG, JPG, WebP, BMP, TIFF, AVIF), or click to browse"
                : "Drop videos or images here to convert, or click to browse"}
            </div>
            <div className="text-[11px] text-[var(--text-secondary)] truncate">
              Click a row to inspect & rename · checkboxes select rows to remove
            </div>
          </div>
        </div>
        <span className="h-7 px-2.5 rounded-lg bg-[var(--bg-surface-elevated)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] flex items-center gap-1 shrink-0">
          <Plus className="w-3.5 h-3.5" />
          {isImage ? "Add images" : "Add files"}
        </span>
      </button>

      {/* List Toolbar */}
      {items.length > 0 && (
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] shrink-0 text-[12px]">
          <span className="text-[var(--text-secondary)] font-medium tabular-nums">
            {items.length} file{items.length === 1 ? "" : "s"} in queue
            {selectedCount > 0 && ` · ${selectedCount} checked`}
            {missingCount > 0 && (
              <span className="text-[var(--warning)]">
                {" "}· {missingCount} missing
              </span>
            )}
          </span>
          <div className="flex items-center gap-1.5">
            {selectedCount > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={onRemoveSelected}
                className="h-6 px-2 rounded-md text-[11px] font-medium text-[var(--danger)] bg-[var(--danger-soft)] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                Remove checked ({selectedCount})
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={onClear}
              className="h-6 px-2 rounded-md text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50 cursor-pointer"
            >
              Clear list
            </button>
          </div>
        </div>
      )}

      {/* File Rows */}
      <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5">
        {items.length === 0 ? (
          <div className="h-full min-h-[180px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/40 flex flex-col items-center justify-center text-center p-6 gap-3">
            <div>
              {isImage ? (
                <ImageIcon className="w-8 h-8 text-[var(--text-muted)] mb-2 mx-auto" />
              ) : (
                <FileVideo className="w-8 h-8 text-[var(--text-muted)] mb-2 mx-auto" />
              )}
              <p className="text-[13px] font-medium text-[var(--text-secondary)]">
                {isImage ? "No images queued for conversion" : "No files queued for conversion"}
              </p>
              <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
                {isImage
                  ? "Drop PNG, JPG, WebP, BMP, TIFF, AVIF, HEIC, or GIF images above."
                  : "Drop video, audio, or image files above, or click Add files to browse."}
              </p>
            </div>
            {onOpenRecent && recentFiles.length > 0 && (
              <RecentFilesStrip recent={recentFiles} onOpenRecent={onOpenRecent} />
            )}
          </div>
        ) : (
          resolvedList.map(
            ({
              item,
              isMissing,
              video,
              problems,
              noAudioForMp3,
              nameError,
              resolved,
            }) => {
              const isFocused = item.id === focusedId;
              const oddDims =
                !isMissing &&
                !isImage &&
                video?.width &&
                video?.height &&
                (video.width % 2 !== 0 || video.height % 2 !== 0);
              const hasAlpha = Boolean(
                !isMissing && video?.pixFmt && /a/i.test(video.pixFmt),
              );
              const alphaToOpaque =
                !isMissing &&
                isImage &&
                hasAlpha &&
                (imageFormat === "jpg" || imageFormat === "bmp");

              return (
                <div
                  key={item.id}
                  onClick={() => onFocusItem(item.id)}
                  className={`rounded-xl border p-3 ui-transition cursor-pointer ${
                    isMissing
                      ? isFocused
                        ? "bg-[var(--warning-soft)]/70 border-[var(--warning)] ring-1 ring-[var(--warning)]/35"
                        : "bg-[var(--bg-surface)] border-[var(--warning)]/40 hover:border-[var(--warning)]"
                      : isFocused
                        ? "bg-[var(--accent-soft)]/50 border-[var(--accent)] ring-1 ring-[var(--accent)]/30"
                        : "bg-[var(--bg-surface)] border-[var(--border-hairline)] hover:border-[var(--border-strong)]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={item.selected}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => onToggleSelect(item.id)}
                        aria-label={`Select ${item.media.fileName} for removal`}
                        title="Check to remove"
                        className="mt-1 w-4 h-4 accent-[var(--accent)] cursor-pointer shrink-0"
                      />
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                            {item.media.fileName}
                          </span>
                          <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                            {fmtSize(item.media.sizeBytes)}
                          </span>
                          {oddDims && (
                            <span
                              title="Odd dimensions will be padded/scaled to even during H.264 re-encode"
                              className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 light:text-indigo-700 text-[10px] font-medium"
                            >
                              Odd dims ({video?.width}×{video?.height})
                            </span>
                          )}
                          {!isImage && item.media.needsRemux && (
                            <span className="px-1.5 py-0.5 rounded bg-[var(--bg-surface-elevated)] text-[var(--text-secondary)] text-[10px] font-medium">
                              No duration
                            </span>
                          )}
                          {alphaToOpaque && (
                            <span
                              title="Transparent regions will be filled with a white background for JPG/BMP"
                              className="px-1.5 py-0.5 rounded bg-[var(--bg-surface-elevated)] text-[var(--text-secondary)] text-[10px] font-medium"
                            >
                              Alpha → White BG
                            </span>
                          )}
                        </div>
                        <div className="text-[12px] text-[var(--text-secondary)] tabular-nums">
                          {describeMedia(item.media)}
                        </div>
                        <div className="text-[11px] font-mono text-[var(--text-muted)] truncate">
                          → {resolved.finalStem}.{activeExt}
                          {nameError && (
                            <span className="ml-2 font-sans text-[var(--danger)]">
                              ({nameError})
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {isMissing ? (
                        <>
                          <span className="px-2 py-0.5 rounded-lg bg-[var(--warning-soft)] text-[var(--warning)] text-[11px] font-medium flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3" />
                            Missing
                          </span>
                          {onRetryMissingItem && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={(e) => {
                                e.stopPropagation();
                                onRetryMissingItem(item.id, item.media.path);
                              }}
                              aria-label={`Retry check for ${item.media.fileName}`}
                              className="h-7 px-2 rounded-lg flex items-center gap-1 text-[11px] font-medium text-[var(--text-primary)] bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-strong)] disabled:opacity-45 ui-transition cursor-pointer"
                            >
                              <RotateCw className="w-3 h-3" />
                              Retry Check
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation();
                              onRemoveItem(item.id);
                            }}
                            aria-label={`Remove missing ${item.media.fileName}`}
                            className="h-7 px-2 rounded-lg flex items-center gap-1 text-[11px] font-medium text-[var(--danger)] bg-[var(--danger-soft)] hover:brightness-110 disabled:opacity-45 ui-transition cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            Remove
                          </button>
                        </>
                      ) : (
                        <>
                          {isImage ? (
                            <span className="px-2 py-0.5 rounded-lg bg-[var(--success-soft)] text-[var(--success)] text-[11px] font-medium flex items-center gap-1">
                              <CheckCircle2 className="w-3 h-3" />
                              Ready
                            </span>
                          ) : noAudioForMp3 ? (
                            <span className="px-2 py-0.5 rounded-lg bg-[var(--danger-soft)] text-[var(--danger)] text-[11px] font-medium flex items-center gap-1">
                              <AlertCircle className="w-3 h-3" />
                              No audio
                            </span>
                          ) : problems.length > 0 ? (
                            <span className="px-2 py-0.5 rounded-lg bg-[var(--warning-soft)] text-[var(--warning)] text-[11px] font-medium flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3" />
                              Can’t copy to {format.toUpperCase()}
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-lg bg-[var(--success-soft)] text-[var(--success)] text-[11px] font-medium flex items-center gap-1">
                              <CheckCircle2 className="w-3 h-3" />
                              {reencode ? "Re-encode" : "Lossless OK"}
                            </span>
                          )}

                          <button
                            type="button"
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation();
                              onRemoveItem(item.id);
                            }}
                            aria-label={`Remove ${item.media.fileName}`}
                            className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] disabled:opacity-45 ui-transition cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            },
          )
        )}
      </div>
    </div>
  );
};

interface ConvertInspectorProps {
  state: ConvertScreenState;
  onChange: (patch: Partial<ConvertScreenState>) => void;
  onUpdateItemStem: (id: string, stem: string) => void;
  onApplyBatchPattern: (pattern: string) => void;
  onPickCoverImage: () => void;
  outputDir: string;
  onChooseOutputDir: () => void;
  onResetOutputDir: () => void;
  existingFiles: Set<string>;
  resolvedMap?: Record<
    string,
    { fullPath: string; finalStem: string; collisionAdjusted: boolean }
  >;
  encoders: string[];
  busy: boolean;
}

export const ConvertInspector: React.FC<ConvertInspectorProps> = ({
  state,
  onChange,
  onUpdateItemStem,
  onApplyBatchPattern,
  onPickCoverImage,
  outputDir,
  onChooseOutputDir,
  onResetOutputDir,
  existingFiles,
  resolvedMap,
  encoders,
  busy,
}) => {
  const {
    mode,
    items,
    focusedId,
    format,
    imageFormat,
    imageQuality,
    keepMetadata,
    reencode,
    pattern,
    cover,
  } = state;
  const isImage = mode === "image";
  const activeExt = isImage ? imageFormat : format;
  const focusedItem = items.find((i) => i.id === focusedId) ?? items[0] ?? null;
  const focusedIsImage = focusedItem ? isImageMedia(focusedItem.media) : isImage;
  const reencodeUnsupported = isImage
    ? null
    : getReencodeUnsupportedReason(format, encoders);
  const imageEncoderUnsupported = isImage
    ? getImageEncoderUnsupportedReason(imageFormat, encoders)
    : null;
  const effectiveReencode = reencode && !reencodeUnsupported;
  const showQuality =
    isImage && (imageFormat === "jpg" || imageFormat === "webp" || imageFormat === "avif");

  const focusedVideo =
    focusedItem && !focusedItem.media.missing
      ? firstStream(focusedItem.media, "video")
      : undefined;
  const focusedAudio =
    focusedItem && !focusedItem.media.missing
      ? firstStream(focusedItem.media, "audio")
      : undefined;
  const missingCount = items.filter((i) => i.media.missing).length;

  return (
    <div className="space-y-3">
      {missingCount > 0 && (
        <div className="rounded-xl bg-[var(--warning-soft)] border border-[var(--warning)]/30 px-3 py-2 text-[11.5px] text-[var(--warning)] flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>
            {missingCount} file{missingCount === 1 ? "" : "s"} missing on disk — remove missing rows before exporting.
          </span>
        </div>
      )}
      {/* Focused Single File Section */}
      {focusedItem ? (
        <div className="space-y-2.5">
          <div className="rounded-xl bg-[var(--bg-surface-elevated)]/50 border border-[var(--border-hairline)] p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Focused File
              </span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[var(--text-secondary)]">
                Single file
              </span>
            </div>
            <div
              className="text-[12px] font-semibold text-[var(--text-primary)] truncate"
              title={focusedItem.media.fileName}
            >
              {focusedItem.media.fileName}
            </div>
            <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] pt-1 border-t border-[var(--border-hairline)]">
              {focusedItem.media.missing ? (
                <>
                  <span className="text-[var(--text-muted)]">Status</span>
                  <span className="text-right font-medium text-[var(--warning)]">
                    Missing on disk
                  </span>
                </>
              ) : focusedIsImage ? (
                <>
                  <span className="text-[var(--text-muted)]">Image</span>
                  <span className="font-mono text-right text-[var(--text-primary)] truncate">
                    {focusedVideo
                      ? `${focusedVideo.codecName.toUpperCase()} ${focusedVideo.width}×${focusedVideo.height}`
                      : focusedItem.media.ext.toUpperCase()}
                  </span>
                  <span className="text-[var(--text-muted)]">Pixels</span>
                  <span className="font-mono text-right text-[var(--text-primary)] truncate">
                    {focusedVideo?.pixFmt ?? "—"}
                  </span>
                </>
              ) : (
                <>
                  <span className="text-[var(--text-muted)]">Video</span>
                  <span className="font-mono text-right text-[var(--text-primary)] truncate">
                    {focusedVideo
                      ? `${focusedVideo.codecName.toUpperCase()} ${focusedVideo.width}×${focusedVideo.height}`
                      : "None"}
                  </span>
                  <span className="text-[var(--text-muted)]">Audio</span>
                  <span className="font-mono text-right text-[var(--text-primary)] truncate">
                    {focusedAudio
                      ? `${focusedAudio.codecName.toUpperCase()} ${focusedAudio.channels === 2 ? "Stereo" : focusedAudio.channels === 1 ? "Mono" : ""}`
                      : "No audio"}
                  </span>
                  <span className="text-[var(--text-muted)]">Duration</span>
                  <span className="font-mono text-right text-[var(--text-primary)] tabular-nums">
                    {focusedItem.media.duration !== null
                      ? fmtTime(focusedItem.media.duration)
                      : "Unknown"}
                  </span>
                </>
              )}
              <span className="text-[var(--text-muted)]">Size</span>
              <span className="font-mono text-right text-[var(--text-primary)] tabular-nums">
                {fmtSize(focusedItem.media.sizeBytes)}
              </span>
            </div>
          </div>

          <OutputNameBar
            label="Focused output name"
            badgeText="This file only"
            stem={focusedItem.outputStem}
            onChangeStem={(val) => onUpdateItemStem(focusedItem.id, val)}
            ext={activeExt}
            sourceFolder={focusedItem.media.folder}
            customOutputDir={outputDir}
            onChooseFolder={onChooseOutputDir}
            onResetFolder={onResetOutputDir}
            existingFiles={existingFiles}
            resolvedOverride={resolvedMap?.[focusedItem.id] ?? null}
            disabled={busy}
          />
        </div>
      ) : (
        <div className="rounded-xl bg-[var(--bg-surface-elevated)]/40 border border-[var(--border-hairline)] p-3 text-center text-[12px] text-[var(--text-muted)]">
          Add {isImage ? "images" : "files"} on the left and click any row to inspect details and edit its
          individual output filename.
        </div>
      )}

      {/* Batch Controls — Clearly Labeled "Applies to all files" */}
      <div className="rounded-xl bg-[var(--bg-surface-elevated)]/50 border border-[var(--border-hairline)] p-2.5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Batch Settings
          </span>
          <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[10px] font-semibold">
            {isImage ? "Applies to all images" : "Applies to all files"}
          </span>
        </div>

        {isImage ? (
          <>
            {/* Image Output Format */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <label className="font-medium text-[var(--text-secondary)]">
                  Image format
                </label>
                <span className="text-[10px] text-[var(--text-muted)]">Applies to all</span>
              </div>
              <select
                disabled={busy}
                value={imageFormat}
                onChange={(e) => onChange({ imageFormat: e.target.value as ImageFormat })}
                className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] text-[12px] font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <option value="png">PNG (Lossless + Alpha)</option>
                <option value="jpg">JPG (Photo / Small)</option>
                <option value="webp">WebP (Web + Alpha)</option>
                <option value="bmp">BMP (Uncompressed)</option>
                <option value="tiff">TIFF (Print / Archive)</option>
                <option value="avif">AVIF (Modern Compression)</option>
              </select>
              {imageEncoderUnsupported && (
                <div className="text-[11px] text-[var(--warning)]">{imageEncoderUnsupported}</div>
              )}
            </div>

            {showQuality && (
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                  Quality
                </label>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                  {(
                    [
                      { id: "high", label: "High" },
                      { id: "balanced", label: "Balanced" },
                      { id: "small", label: "Small" },
                    ] as const
                  ).map((q) => (
                    <button
                      key={q.id}
                      type="button"
                      disabled={busy}
                      onClick={() => onChange({ imageQuality: q.id as ImageQualityPreset })}
                      className={`h-7 rounded-lg text-[11.5px] font-medium ui-transition cursor-pointer disabled:opacity-50 ${
                        imageQuality === q.id
                          ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {q.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Optional Max Dimension Resize */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <label className="font-medium text-[var(--text-secondary)]">
                  Max dimension (resize)
                </label>
                <span className="text-[10px] text-[var(--text-muted)]">Longest edge</span>
              </div>
              <select
                disabled={busy}
                value={state.imageMaxDimension ?? 0}
                onChange={(e) =>
                  onChange({ imageMaxDimension: Number(e.target.value) || 0 })
                }
                className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] text-[12px] font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] cursor-pointer disabled:opacity-60"
              >
                <option value={0}>Original dimensions</option>
                <option value={3840}>3840 px (4K)</option>
                <option value={1920}>1920 px (Full HD)</option>
                <option value={1280}>1280 px (HD)</option>
                <option value={1024}>1024 px (Web)</option>
                <option value={800}>800 px (Compact)</option>
              </select>
            </div>

            <div className="space-y-1 pt-0.5">
              <label className="flex items-center gap-2 text-[11.5px] text-[var(--text-primary)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={keepMetadata}
                  onChange={(e) => onChange({ keepMetadata: e.target.checked })}
                  className="w-3.5 h-3.5 accent-[var(--accent)] cursor-pointer"
                />
                <span>Keep EXIF / camera metadata</span>
              </label>
              <p className="text-[10.5px] text-[var(--text-muted)] leading-snug">
                {isTauriRuntime()
                  ? "Auto-orients rotated photos. Strips EXIF/GPS by default;"
                  : imageFormat === "jpg" || imageFormat === "png" || imageFormat === "webp"
                    ? "Uses fast browser Canvas API for speed & low RAM."
                    : `Uses ffmpeg.wasm fallback for ${imageFormat.toUpperCase()} encoding.`}{" "}
                Flattens alpha onto solid white when exporting transparent PNG/WebP to JPG/BMP.
              </p>
            </div>
          </>
        ) : (
          <>
            {/* Format */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <label className="font-medium text-[var(--text-secondary)]">
                  Output format
                </label>
                <span className="text-[10px] text-[var(--text-muted)]">Applies to all files</span>
              </div>
              <select
                disabled={busy}
                value={format}
                onChange={(e) => {
                  const nextFmt = e.target.value as OutputFormat;
                  const patch: Partial<ConvertScreenState> = { format: nextFmt };
                  if (getReencodeUnsupportedReason(nextFmt, encoders)) {
                    patch.reencode = false;
                  }
                  onChange(patch);
                }}
                className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] text-[12px] font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <option value="mkv">MKV (Default)</option>
                <option value="mp4">MP4</option>
                <option value="mov">MOV</option>
                <option value="webm">WebM</option>
                <option value="mp3">MP3 (Audio)</option>
              </select>
            </div>

            {/* Mode */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <label className="font-medium text-[var(--text-secondary)]">Mode</label>
                <span className="text-[10px] text-[var(--text-muted)]">Applies to all files</span>
              </div>
              <div className="grid grid-cols-1 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onChange({ reencode: false })}
                  className={`h-7 px-2.5 rounded-lg text-[12px] font-medium text-left ui-transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                    !effectiveReencode
                      ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  Lossless copy (fast)
                </button>
                <button
                  type="button"
                  disabled={busy || Boolean(reencodeUnsupported)}
                  title={reencodeUnsupported ?? "Re-encode all files to target format"}
                  onClick={() => onChange({ reencode: true })}
                  className={`h-7 px-2.5 rounded-lg text-[12px] font-medium text-left ui-transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                    effectiveReencode
                      ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  Re-encode
                </button>
              </div>
              {reencodeUnsupported && (
                <div className="text-[11px] text-[var(--warning)]">{reencodeUnsupported}</div>
              )}
            </div>
          </>
        )}

        {/* Batch Rename Pattern */}
        <div className="space-y-1.5 pt-1 border-t border-[var(--border-hairline)]">
          <div className="flex items-center justify-between text-[11px]">
            <label className="font-medium text-[var(--text-secondary)] flex items-center gap-1">
              <Wand2 className="w-3 h-3 text-[var(--accent)]" />
              Batch rename pattern
            </label>
            <span className="text-[10px] text-[var(--text-muted)]">Applies to all files</span>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              disabled={busy}
              value={pattern}
              onChange={(e) => onChange({ pattern: e.target.value })}
              placeholder="{name}_{n}"
              className="flex-1 min-w-0 h-7 px-2 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] font-mono text-[11px] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] disabled:opacity-60"
            />
            <button
              type="button"
              disabled={busy || items.length === 0}
              onClick={() => onApplyBatchPattern(pattern)}
              className="h-7 px-2.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-45 border border-[var(--border-hairline)] text-[11px] font-medium text-[var(--text-primary)] ui-transition cursor-pointer shrink-0"
            >
              Apply all
            </button>
          </div>
          {items[0] && (
            <div className="text-[10.5px] text-[var(--text-muted)] truncate">
              Preview:{" "}
              <span className="font-mono text-[var(--text-secondary)]">
                {applyBatchPattern(pattern, items[0].media.stem, 0)}.{activeExt}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Optional Cover Thumbnail / Opening Image */}
      {!isImage && (
        <CoverImageCard
          cover={cover}
          format={format}
          busy={busy}
          onPickImage={onPickCoverImage}
          onChange={(nextCover: CoverConfig | null) => onChange({ cover: nextCover })}
        />
      )}
    </div>
  );
};
