import React, { useEffect, useMemo, useRef, useState } from "react";
import { Camera, Check, Copy, Download, Images, Loader2, X } from "lucide-react";
import { fmtTime } from "../utils/media";
import {
  MAX_BURST_FRAMES_DESKTOP,
  MAX_BURST_FRAMES_WEB,
  planBurstTimestamps,
  SnapshotBurstMode,
  SnapshotFormat,
  SnapshotQuality,
} from "../utils/transformPlanner";

export interface SnapshotSaveOptions {
  format: SnapshotFormat;
  quality: SnapshotQuality;
}

export interface SnapshotBurstOptions extends SnapshotSaveOptions {
  timestamps: number[];
}

interface SnapshotPopoverProps {
  currentTime: number;
  selectionStart: number;
  selectionEnd: number;
  duration: number;
  disabled: boolean;
  isLiveTauri: boolean;
  onSaveFrame: (timestamp: number, options: SnapshotSaveOptions) => Promise<void> | void;
  onCopyFrame?: (timestamp: number) => Promise<boolean>;
  onSaveBurst?: (options: SnapshotBurstOptions) => Promise<void> | void;
}

export const SnapshotPopover: React.FC<SnapshotPopoverProps> = ({
  currentTime,
  selectionStart,
  selectionEnd,
  duration,
  disabled,
  isLiveTauri,
  onSaveFrame,
  onCopyFrame,
  onSaveBurst,
}) => {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<SnapshotFormat>("png");
  const [quality, setQuality] = useState<SnapshotQuality>("high");
  const [mode, setMode] = useState<"single" | "burst">("single");
  const [burstMode, setBurstMode] = useState<SnapshotBurstMode>("count");
  const [burstCount, setBurstCount] = useState(6);
  const [intervalSec, setIntervalSec] = useState(2);
  const [range, setRange] = useState<"selection" | "full">("selection");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [working, setWorking] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onOutside);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const maxFrames = isLiveTauri ? MAX_BURST_FRAMES_DESKTOP : MAX_BURST_FRAMES_WEB;
  const burstStart = range === "selection" ? selectionStart : 0;
  const burstEnd = range === "selection" ? Math.max(selectionStart, selectionEnd) : duration;

  const plannedTimestamps = useMemo(
    () =>
      planBurstTimestamps({
        start: burstStart,
        end: burstEnd,
        mode: burstMode,
        count: burstCount,
        intervalSec,
        maxFrames,
      }),
    [burstStart, burstEnd, burstMode, burstCount, intervalSec, maxFrames],
  );

  const handleSave = async () => {
    if (disabled || working) return;
    setWorking(true);
    try {
      await onSaveFrame(currentTime, { format, quality });
      setOpen(false);
    } finally {
      setWorking(false);
    }
  };

  const handleCopy = async () => {
    if (!onCopyFrame || disabled || working) return;
    setWorking(true);
    try {
      const ok = await onCopyFrame(currentTime);
      setCopyState(ok ? "copied" : "failed");
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopyState("idle");
      }, 1800);
    } finally {
      setWorking(false);
    }
  };

  const handleBurst = async () => {
    if (!onSaveBurst || disabled || working || plannedTimestamps.length === 0) return;
    setWorking(true);
    try {
      await onSaveBurst({ format, quality, timestamps: plannedTimestamps });
      setOpen(false);
    } finally {
      setWorking(false);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={`h-6 px-2 rounded-lg text-[11px] font-medium border flex items-center gap-1 ui-transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 ${
          open
            ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/40"
            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] border-[var(--border-hairline)]"
        }`}
        title="Save frame snapshot (PNG, JPG, WebP), copy to clipboard, or export burst"
      >
        <Camera className="w-3 h-3" />
        Snapshot
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Snapshot export options"
          className="absolute right-0 top-8 z-40 w-72 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-[var(--shadow-sheet)] p-3 space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold text-[var(--text-primary)]">
              Snapshot · <span className="font-mono tabular-nums">{fmtTime(currentTime)}</span>
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close snapshot options"
              className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Single vs Burst */}
          <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
            <button
              type="button"
              onClick={() => setMode("single")}
              className={`h-6 rounded-md text-[11px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer ${
                mode === "single"
                  ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-secondary)]"
              }`}
            >
              <Camera className="w-3 h-3" />
              Single Frame
            </button>
            <button
              type="button"
              onClick={() => setMode("burst")}
              className={`h-6 rounded-md text-[11px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer ${
                mode === "burst"
                  ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-secondary)]"
              }`}
            >
              <Images className="w-3 h-3" />
              Frame Burst
            </button>
          </div>

          {/* Format & Quality */}
          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
              {(["png", "jpg", "webp"] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => setFormat(fmt)}
                  className={`h-6 rounded-md text-[11px] font-medium uppercase cursor-pointer ${
                    format === fmt
                      ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  {fmt}
                </button>
              ))}
            </div>

            {format !== "png" && (
              <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                {(["high", "balanced", "small"] as const).map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => setQuality(q)}
                    className={`h-6 rounded-md text-[11px] font-medium capitalize cursor-pointer ${
                      quality === q
                        ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}
          </div>

          {mode === "single" ? (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={working}
                onClick={() => void handleSave()}
                className="flex-1 h-8 px-3 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {working ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                Save {format.toUpperCase()}
              </button>
              {onCopyFrame && (
                <button
                  type="button"
                  disabled={working}
                  onClick={() => void handleCopy()}
                  className="h-8 px-2.5 rounded-lg bg-[var(--bg-input)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  title="Copy current frame as PNG to clipboard"
                >
                  {copyState === "copied" ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[var(--success)]" />
                      Copied
                    </>
                  ) : copyState === "failed" ? (
                    <span>Blocked</span>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy
                    </>
                  )}
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                <button
                  type="button"
                  onClick={() => setRange("selection")}
                  className={`h-6 rounded-md text-[11px] font-medium cursor-pointer ${
                    range === "selection"
                      ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  Selection
                </button>
                <button
                  type="button"
                  onClick={() => setRange("full")}
                  className={`h-6 rounded-md text-[11px] font-medium cursor-pointer ${
                    range === "full"
                      ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  Full Clip
                </button>
              </div>

              <div className="flex items-center gap-2 text-[11.5px]">
                <select
                  value={burstMode}
                  onChange={(e) => setBurstMode(e.target.value as SnapshotBurstMode)}
                  className="h-7 px-2 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] text-[var(--text-primary)]"
                >
                  <option value="count">Total frames</option>
                  <option value="interval">Every N sec</option>
                </select>
                {burstMode === "count" ? (
                  <input
                    type="number"
                    min={2}
                    max={maxFrames}
                    value={burstCount}
                    onChange={(e) =>
                      setBurstCount(Math.max(2, Math.min(maxFrames, Number(e.target.value) || 2)))
                    }
                    className="w-16 h-7 px-2 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] font-mono tabular-nums text-[var(--text-primary)]"
                  />
                ) : (
                  <input
                    type="number"
                    min={0.25}
                    max={60}
                    step={0.5}
                    value={intervalSec}
                    onChange={(e) =>
                      setIntervalSec(Math.max(0.25, Math.min(60, Number(e.target.value) || 1)))
                    }
                    className="w-16 h-7 px-2 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] font-mono tabular-nums text-[var(--text-primary)]"
                  />
                )}
                <span className="ml-auto text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                  {plannedTimestamps.length} frames
                </span>
              </div>

              <button
                type="button"
                disabled={working || !onSaveBurst || plannedTimestamps.length === 0}
                onClick={() => void handleBurst()}
                className="w-full h-8 px-3 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {working ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Images className="w-3.5 h-3.5" />}
                Export {plannedTimestamps.length} Frames (.zip)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
