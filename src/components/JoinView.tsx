import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Combine,
  GripVertical,
  ListChecks,
  Plus,
  RotateCw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { JoinScreenState, RecentFileEntry, VideoFormat } from "../types/video";
import {
  analyzeJoin,
  copyProblems,
  describeMedia,
  filterAvailableMedia,
  fmtTime,
  getReencodeUnsupportedReason,
} from "../utils/media";
import { OutputNameBar } from "./OutputNameBar";
import { RecentFilesStrip } from "./RecentFilesStrip";

interface JoinStageProps {
  state: JoinScreenState;
  isLiveTauri?: boolean;
  onBrowseClips?: () => void;
  onSwitchPreset: (mode: "matching" | "mismatched") => void;
  onReorderClips: (fromIndex: number, toIndex: number) => void;
  onRemoveClip: (id: string) => void;
  onRetryMissingClip?: (id: string, inputPath: string) => void;
  onClear: () => void;
  recentFiles?: RecentFileEntry[];
  onOpenRecent?: (entry: RecentFileEntry) => void;
  busy: boolean;
}

export const JoinView: React.FC<JoinStageProps> = ({
  state,
  isLiveTauri = false,
  onBrowseClips,
  onSwitchPreset,
  onReorderClips,
  onRemoveClip,
  onRetryMissingClip,
  onClear,
  recentFiles,
  onOpenRecent,
  busy,
}) => {
  const { clips, presetMode } = state;
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const cardRefs = useRef<Array<HTMLDivElement | null>>([]);
  const dragIdxRef = useRef<number | null>(null);
  const hoverIdxRef = useRef<number | null>(null);

  useEffect(() => {
    if (dragIdx === null) return;

    const handlePointerMove = (e: PointerEvent) => {
      const from = dragIdxRef.current;
      if (from === null) return;
      let target = from;
      for (let i = 0; i < clips.length; i++) {
        const el = cardRefs.current[i];
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        if (e.clientY >= rect.top && e.clientY <= rect.bottom) {
          target = i;
          break;
        }
        if (i === 0 && e.clientY < midY) {
          target = 0;
          break;
        }
        if (i === clips.length - 1 && e.clientY > midY) {
          target = clips.length - 1;
          break;
        }
      }
      hoverIdxRef.current = target;
      setHoverIdx(target);
    };

    const handlePointerUp = () => {
      const from = dragIdxRef.current;
      const to = hoverIdxRef.current;
      dragIdxRef.current = null;
      hoverIdxRef.current = null;
      setDragIdx(null);
      setHoverIdx(null);
      if (from !== null && to !== null && from !== to) {
        onReorderClips(from, to);
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };
  }, [dragIdx, clips.length, onReorderClips]);
  const totalDuration = clips.reduce((acc, c) => acc + (c.duration ?? 0), 0);

  const handlePrimaryAdd = () => {
    if (isLiveTauri && onBrowseClips) {
      onBrowseClips();
    } else {
      onSwitchPreset(presetMode);
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2.5 p-3 overflow-hidden">
      {/* Top DropZone */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border-2 border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)]/50 px-4 py-3 shrink-0">
        <button
          type="button"
          disabled={busy}
          onClick={handlePrimaryAdd}
          className="flex items-center gap-3 text-left cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <div className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
            <Upload className="w-4 h-4" />
          </div>
          <div>
            <div className="text-[13px] font-semibold text-[var(--text-primary)]">
              Drop two or more videos here to join
            </div>
            <div className="text-[11px] text-[var(--text-secondary)] tabular-nums">
              Drag cards to reorder · joined top-to-bottom ({fmtTime(totalDuration)} total)
            </div>
          </div>
        </button>

        <div className="flex items-center gap-1.5">
          {isLiveTauri ? (
            <button
              type="button"
              disabled={busy}
              onClick={handlePrimaryAdd}
              className="h-7 px-2.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-white text-[11.5px] font-medium flex items-center gap-1.5 ui-transition cursor-pointer disabled:cursor-not-allowed"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Clips…
            </button>
          ) : (
            <div className="inline-flex p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
              <button
                type="button"
                disabled={busy}
                onClick={() => onSwitchPreset("matching")}
                className={`px-2 py-1 rounded-md text-[11px] font-medium ui-transition cursor-pointer disabled:opacity-50 ${
                  presetMode === "matching" && clips.length >= 2
                    ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                Matching
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => onSwitchPreset("mismatched")}
                className={`px-2 py-1 rounded-md text-[11px] font-medium ui-transition cursor-pointer disabled:opacity-50 ${
                  presetMode === "mismatched" && clips.length >= 2
                    ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                Mismatched
              </button>
            </div>
          )}
          {clips.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={onClear}
              className="h-7 px-2 rounded-lg text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50 cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Clip Cards List */}
      <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5">
        {clips.length === 0 ? (
          <div className="h-full min-h-[180px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/40 flex flex-col items-center justify-center text-center p-6 gap-3">
            <Combine className="w-8 h-8 text-[var(--text-muted)]" />
            <div>
              <p className="text-[13px] font-medium text-[var(--text-secondary)]">
                Add at least two clips to join
              </p>
              <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
                {isLiveTauri
                  ? "Matching streams concat losslessly; mismatched clips offer automatic re-encoding."
                  : "Use Matching or Mismatched above to preview both Join workflows."}
              </p>
            </div>
            <button
              type="button"
              onClick={handlePrimaryAdd}
              className="h-8 px-3.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {isLiveTauri ? "Choose Video Clips…" : "Load Sample Clips"}
            </button>
            {isLiveTauri && recentFiles && recentFiles.length > 0 && onOpenRecent && (
              <RecentFilesStrip recent={recentFiles} onOpenRecent={onOpenRecent} />
            )}
          </div>
        ) : (
          clips.map((clip, idx) => (
            <div
              key={clip.id}
              ref={(el) => {
                cardRefs.current[idx] = el;
              }}
              onPointerDown={(e) => {
                if (busy || e.button !== 0) return;
                if ((e.target as HTMLElement).closest("button")) return;
                e.preventDefault();
                dragIdxRef.current = idx;
                hoverIdxRef.current = idx;
                setDragIdx(idx);
                setHoverIdx(idx);
              }}
              className={`rounded-xl bg-[var(--bg-surface)] border p-2.5 flex items-center gap-3 select-none ui-transition ${
                busy ? "opacity-80 cursor-not-allowed" : "cursor-grab active:cursor-grabbing"
              } ${
                dragIdx === idx
                  ? "border-[var(--accent)] opacity-60 scale-[0.99] shadow-md"
                  : dragIdx !== null && hoverIdx === idx
                    ? "border-[var(--accent)] ring-2 ring-[var(--accent)]/40"
                    : clip.missing
                      ? "border-[var(--warning)]/40 hover:border-[var(--warning)]"
                      : "border-[var(--border-hairline)] hover:border-[var(--border-strong)]"
              }`}
            >
              <div className="flex items-center gap-1.5 text-[var(--text-muted)] shrink-0">
                <GripVertical className="w-4 h-4" />
                <span className="w-5 h-5 rounded-full bg-[var(--bg-surface-elevated)] text-[11px] font-semibold text-[var(--text-primary)] flex items-center justify-center tabular-nums">
                  {idx + 1}
                </span>
              </div>

              <div
                className={`relative w-24 h-14 rounded-lg overflow-hidden bg-gradient-to-br ${clip.previewColor} border border-white/10 shrink-0 flex items-end justify-between p-1.5`}
              >
                {clip.thumbnail && (
                  <img
                    src={clip.thumbnail}
                    alt=""
                    draggable={false}
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                )}
                <span className="relative z-10 px-1 rounded bg-black/65 text-[10px] font-mono text-white/95 tabular-nums">
                  {clip.duration !== null ? fmtTime(clip.duration).slice(3, 8) : "--:--"}
                </span>
              </div>

              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                    {clip.fileName}
                  </span>
                  {clip.missing && (
                    <span className="px-1.5 py-0.5 rounded bg-[var(--warning-soft)] text-[var(--warning)] text-[10.5px] font-medium inline-flex items-center gap-1 shrink-0">
                      <AlertTriangle className="w-3 h-3" />
                      Missing
                    </span>
                  )}
                </div>
                <div className="text-[12px] text-[var(--text-secondary)] truncate tabular-nums">
                  {describeMedia(clip)}
                </div>
                {!clip.missing && clip.needsRemux && (
                  <span className="inline-block text-[10px] px-1.5 rounded bg-[var(--warning-soft)] text-[var(--warning)] font-medium">
                    WebM: will remux to temp MKV first
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={busy || idx === 0}
                  onClick={() => onReorderClips(idx, idx - 1)}
                  aria-label="Move clip up"
                  className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-30 cursor-pointer"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={busy || idx === clips.length - 1}
                  onClick={() => onReorderClips(idx, idx + 1)}
                  aria-label="Move clip down"
                  className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-30 cursor-pointer"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                {clip.missing ? (
                  <>
                    {onRetryMissingClip && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onRetryMissingClip(clip.id, clip.path)}
                        aria-label={`Retry check for ${clip.fileName}`}
                        className="h-7 px-2 rounded-lg flex items-center gap-1 text-[11px] font-medium text-[var(--text-primary)] bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-strong)] disabled:opacity-30 cursor-pointer"
                      >
                        <RotateCw className="w-3 h-3" />
                        Retry Check
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onRemoveClip(clip.id)}
                      aria-label={`Remove missing ${clip.fileName}`}
                      className="h-7 px-2 rounded-lg flex items-center gap-1 text-[11px] font-medium text-[var(--danger)] bg-[var(--danger-soft)] hover:brightness-110 disabled:opacity-30 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      Remove
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onRemoveClip(clip.id)}
                    aria-label={`Remove ${clip.fileName}`}
                    className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] disabled:opacity-30 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};

interface JoinInspectorProps {
  state: JoinScreenState;
  onChange: (patch: Partial<JoinScreenState>) => void;
  outputDir: string;
  onChooseOutputDir: () => void;
  onResetOutputDir: () => void;
  existingFiles: Set<string>;
  resolvedOverride?: {
    fullPath: string;
    finalStem: string;
    collisionAdjusted: boolean;
  } | null;
  encoders: string[];
  busy: boolean;
  confirmSheetOpen: boolean;
  onCloseConfirmSheet: () => void;
  onConfirmReencodeJoin: () => void;
}

export const JoinInspector: React.FC<JoinInspectorProps> = ({
  state,
  onChange,
  outputDir,
  onChooseOutputDir,
  onResetOutputDir,
  existingFiles,
  resolvedOverride,
  encoders,
  busy,
  confirmSheetOpen,
  onCloseConfirmSheet,
  onConfirmReencodeJoin,
}) => {
  const { clips, format, outputStem } = state;
  const [detailsOpen, setDetailsOpen] = useState(false);

  const availableClips = filterAvailableMedia(clips);
  const missingClipsCount = clips.length - availableClips.length;

  const { mismatches, rows } = analyzeJoin(availableClips);
  const containerProblems = availableClips[0]
    ? copyProblems(availableClips[0], format)
    : [];
  const allProblems = [
    ...mismatches.map((m) => m.detail),
    ...containerProblems.map(
      (p) => `${p} cannot be stream-copied into ${format.toUpperCase()}`,
    ),
  ];
  const needsReencode = allProblems.length > 0;
  const reencodeUnsupported = needsReencode
    ? getReencodeUnsupportedReason(format, encoders)
    : null;

  return (
    <div className="space-y-3">
      {/* Concise Match / Mismatch Summary Card */}
      <div className="rounded-xl bg-[var(--bg-surface-elevated)]/50 border border-[var(--border-hairline)] p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Stream Compatibility
          </span>
          {availableClips.length >= 2 && (
            <button
              type="button"
              onClick={() => setDetailsOpen(true)}
              className="text-[11px] font-medium text-[var(--accent)] hover:underline flex items-center gap-1 cursor-pointer"
            >
              <ListChecks className="w-3 h-3" />
              View details
            </button>
          )}
        </div>

        {missingClipsCount > 0 ? (
          <div className="rounded-lg bg-[var(--warning-soft)] border border-[var(--warning)]/25 p-2.5 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-[var(--warning)] shrink-0 mt-0.5" />
            <div className="text-[12px] leading-snug">
              <div className="font-semibold text-[var(--text-primary)]">
                {missingClipsCount} missing clip{missingClipsCount === 1 ? "" : "s"}
              </div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                Remove missing clips before checking compatibility or joining.
              </div>
            </div>
          </div>
        ) : availableClips.length < 2 ? (
          <div className="text-[12px] text-[var(--text-muted)]">
            Add at least two clips to check stream compatibility.
          </div>
        ) : !needsReencode ? (
          <div className="rounded-lg bg-[var(--success-soft)] border border-[var(--success)]/25 p-2.5 flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 text-[var(--success)] shrink-0 mt-0.5" />
            <div className="text-[12px] leading-snug">
              <div className="font-semibold text-[var(--text-primary)]">
                All {availableClips.length} clips match
              </div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                Ready for fast lossless concat into {format.toUpperCase()}.
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-lg bg-[var(--warning-soft)] border border-[var(--warning)]/25 p-2.5 space-y-1.5">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-[var(--warning)] shrink-0 mt-0.5" />
              <div className="text-[12px] font-semibold text-[var(--text-primary)] leading-snug">
                Mismatch ({allProblems.length}) — re-encode needed
              </div>
            </div>
            <ul className="space-y-1 pl-1 text-[11px] text-[var(--warning)]">
              {allProblems.slice(0, 4).map((p, idx) => (
                <li key={idx} className="leading-snug">
                  • {p}
                </li>
              ))}
              {allProblems.length > 4 && (
                <li className="text-[10.5px] opacity-85">
                  + {allProblems.length - 4} more (click View details)
                </li>
              )}
            </ul>
          </div>
        )}
      </div>

      {/* Format */}
      {clips.length > 0 && (
        <>
          <div className="rounded-xl bg-[var(--bg-surface-elevated)]/50 border border-[var(--border-hairline)] p-2.5 space-y-1">
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Output format
            </label>
            <select
              disabled={busy}
              value={format}
              onChange={(e) => onChange({ format: e.target.value as VideoFormat })}
              className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] text-[12px] font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <option value="mkv">MKV (Default)</option>
              <option value="mp4">MP4</option>
              <option value="mov">MOV</option>
              <option value="webm">WebM</option>
            </select>
            {reencodeUnsupported && (
              <div className="text-[11px] text-[var(--warning)] pt-1">
                {reencodeUnsupported}
              </div>
            )}
          </div>

          <OutputNameBar
            stem={outputStem}
            onChangeStem={(val) => onChange({ outputStem: val })}
            ext={format}
            sourceFolder={availableClips[0]?.folder ?? clips[0].folder}
            customOutputDir={outputDir}
            onChooseFolder={onChooseOutputDir}
            onResetFolder={onResetOutputDir}
            existingFiles={existingFiles}
            resolvedOverride={resolvedOverride}
            disabled={busy}
          />
        </>
      )}

      {/* Full Compatibility Matrix Sheet ("View details") */}
      {detailsOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
            onClick={() => setDetailsOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Stream compatibility details"
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg max-h-[calc(100vh-2rem)] flex flex-col rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-[var(--shadow-sheet)] overflow-hidden"
            >
              <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)]/60 shrink-0">
                <div className="flex items-center gap-2">
                  <ListChecks className="w-4 h-4 text-[var(--accent)]" />
                  <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    Stream Compatibility Matrix
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setDetailsOpen(false)}
                  aria-label="Close compatibility details"
                  className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-3 overflow-y-auto">
                <p className="text-[12px] text-[var(--text-secondary)]">
                  Comparing clips 2–{availableClips.length} against the first clip (
                  <span className="font-medium text-[var(--text-primary)]">
                    {availableClips[0]?.fileName}
                  </span>
                  ).
                </p>

                <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] overflow-hidden">
                  {rows.map((row) => (
                    <div
                      key={row.key}
                      className="px-3.5 py-2 bg-[var(--bg-input)]/40 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 text-[12px]">
                        <span className="text-[var(--text-secondary)]">{row.label}</span>
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono text-[11px] text-[var(--text-primary)] truncate">
                            {row.expected}
                          </span>
                          {row.matching ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--success)] shrink-0" />
                          ) : (
                            <AlertTriangle className="w-3.5 h-3.5 text-[var(--warning)] shrink-0" />
                          )}
                        </div>
                      </div>
                      {!row.matching && row.details.length > 0 && (
                        <div className="text-[11px] text-[var(--warning)] pl-1">
                          {row.details.join(" · ")}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex justify-end px-5 py-3 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)]/40 shrink-0">
                <button
                  type="button"
                  onClick={() => setDetailsOpen(false)}
                  className="h-8 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Re-encode Confirmation Sheet */}
      {confirmSheetOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
            onClick={onCloseConfirmSheet}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Can't join without re-encoding"
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md max-h-[calc(100vh-2rem)] flex flex-col rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-[var(--shadow-sheet)] overflow-hidden"
            >
              <div className="p-5 space-y-3 overflow-y-auto">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-[var(--warning-soft)] text-[var(--warning)] flex items-center justify-center shrink-0">
                    <AlertTriangle className="w-5 h-5" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                      Can’t join without re-encoding
                    </h3>
                    <p className="text-[12px] text-[var(--text-secondary)]">
                      These clips don’t share identical streams, so lossless concat would
                      fail or glitch. Re-encoding fits every clip to the first clip’s size
                      and frame rate.
                    </p>
                  </div>
                </div>

                <div className="rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-3 max-h-40 overflow-y-auto space-y-1 text-[11px] text-[var(--text-secondary)]">
                  {allProblems.slice(0, 8).map((p, idx) => (
                    <div key={idx}>• {p}</div>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)]/40 shrink-0">
                <button
                  type="button"
                  onClick={onCloseConfirmSheet}
                  className="h-8 px-3.5 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={onConfirmReencodeJoin}
                  className="h-8 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-semibold cursor-pointer"
                >
                  Re-encode & Join
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};
