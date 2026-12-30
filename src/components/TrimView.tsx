import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  AudioLines,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Film,
  FolderOpen,
  Layers,
  Loader2,
  Music,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Scissors,
  SkipForward,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { RecentFileEntry, TrimScreenState, TrimSegment, VideoFormat } from "../types/video";
import {
  addKeepSegment,
  buildSegmentsFromRange,
  copyProblems,
  createInitialSegments,
  describeMedia,
  findNearestKeyframeBefore,
  findNextPlaybackStep,
  firstStream,
  fmtShortTime,
  fmtSize,
  fmtTime,
  getCutRegions,
  getKeptSegments,
  getReencodeUnsupportedReason,
  getTotalKeptDuration,
  isTimeInKeptSegment,
  parseTime,
  sortSegments,
  splitSegmentsAt,
  updateActiveSegmentBounds,
} from "../utils/media";
import { CoverImageCard } from "./CoverImageCard";
import { MissingSourceNotice } from "./MissingSourceNotice";
import { OutputNameBar } from "./OutputNameBar";
import { SnapshotPopover } from "./SnapshotPopover";
import { RecentFilesStrip } from "./RecentFilesStrip";

function parseFpsValue(fps?: string): number {
  if (!fps) return 30;
  const trimmed = fps.trim();
  if (trimmed.includes("/")) {
    const [numStr, denStr] = trimmed.split("/");
    const num = Number(numStr);
    const den = Number(denStr);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0 && num > 0) {
      return Math.min(240, Math.max(1, num / den));
    }
  }
  const n = Number(trimmed);
  return Number.isFinite(n) && n > 0 ? Math.min(240, Math.max(1, n)) : 30;
}

interface TrimSnapshot {
  startTime: number;
  endTime: number;
  multiCut: boolean;
  segments: TrimSegment[];
  activeSegmentId: string | null;
}

const SPEED_OPTIONS = [0.5, 1, 1.2, 1.3, 1.5, 2] as const;

interface TrimStageProps {
  state: TrimScreenState;
  onChange: (patch: Partial<TrimScreenState>) => void;
  onBrowseVideo: () => void;
  onClearVideo: () => void;
  onSaveFrame: (
    timestamp: number,
    options?: { format: "png" | "jpg" | "webp"; quality: "high" | "balanced" | "small" },
  ) => Promise<void> | void;
  onCopyFrame?: (timestamp: number) => Promise<boolean>;
  onSaveBurst?: (options: {
    format: "png" | "jpg" | "webp";
    quality: "high" | "balanced" | "small";
    timestamps: number[];
  }) => Promise<void> | void;
  onRequestProxyFallback: () => void;
  showLosslessCut: boolean;
  onOpenLosslessCut: () => void;
  recentFiles?: RecentFileEntry[];
  onOpenRecent?: (entry: RecentFileEntry) => void;
  busy: boolean;
  timeError: string | null;
  onTimeErrorChange: (err: string | null) => void;
  isLiveTauri: boolean;
  missingSourcePath?: string | null;
  onRetryMissingSource?: () => void;
  onClearMissingSource?: () => void;
}

const THUMB_FRAMES = [
  "from-slate-800 via-indigo-900 to-slate-900",
  "from-indigo-950 via-blue-900 to-slate-900",
  "from-slate-900 via-cyan-950 to-slate-800",
  "from-blue-950 via-slate-800 to-indigo-950",
  "from-slate-800 via-violet-950 to-slate-900",
  "from-cyan-950 via-slate-900 to-indigo-900",
  "from-slate-900 via-blue-950 to-slate-800",
  "from-indigo-900 via-slate-900 to-cyan-950",
  "from-slate-800 via-indigo-950 to-slate-900",
  "from-blue-900 via-slate-900 to-indigo-950",
];

export const TrimView: React.FC<TrimStageProps> = ({
  state,
  onChange,
  onBrowseVideo,
  onClearVideo,
  onSaveFrame,
  onCopyFrame,
  onSaveBurst,
  onRequestProxyFallback,
  showLosslessCut,
  onOpenLosslessCut,
  recentFiles,
  onOpenRecent,
  busy,
  timeError,
  onTimeErrorChange,
  isLiveTauri,
  missingSourcePath,
  onRetryMissingSource,
  onClearMissingSource,
}) => {
  const {
    video,
    workingVideo,
    previewUrl,
    previewMode,
    prepStatus,
    keyframesLoading,
    thumbnails,
    waveform = [],
    showWaveform = true,
    playbackSpeed = 1,
    currentTime,
    startTime,
    endTime,
    multiCut,
    segments,
    activeSegmentId,
    skipCutParts,
    exact,
  } = state;
  const activeMedia = workingVideo ?? video;
  const duration = activeMedia?.duration ?? 0;
  const videoStream = activeMedia ? firstStream(activeMedia, "video") : undefined;
  const audioStream = activeMedia ? firstStream(activeMedia, "audio") : undefined;
  const frameStep = 1 / parseFpsValue(videoStream?.fps);

  const simpleSegments =
    duration > 0
      ? [{ id: "simple", start: startTime, end: endTime || duration, keep: true }]
      : [];
  const multiSegmentsList =
    segments.length > 0
      ? sortSegments(segments)
      : simpleSegments;
  const segmentsList = multiCut ? multiSegmentsList : simpleSegments;
  const activeSegment = multiCut
    ? multiSegmentsList.find((s) => s.id === activeSegmentId) ??
      multiSegmentsList.find((s) => s.keep) ??
      multiSegmentsList[0] ??
      null
    : simpleSegments[0] ?? null;
  const activeStart = activeSegment ? activeSegment.start : startTime;
  const activeEnd = activeSegment ? activeSegment.end : endTime;
  const keptSegments = getKeptSegments(segmentsList);
  const cutRegions = multiCut ? getCutRegions(segmentsList, duration) : [];
  const totalKept = multiCut
    ? getTotalKeptDuration(segmentsList)
    : Math.max(0, endTime - startTime);
  const hasCuts = multiCut && cutRegions.length > 0;
  const inKept = multiCut
    ? isTimeInKeptSegment(segmentsList, currentTime)
    : currentTime >= startTime && currentTime <= endTime;

  const [isPlaying, setIsPlaying] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [startInput, setStartInput] = useState(fmtTime(activeStart));
  const [endInput, setEndInput] = useState(fmtTime(activeEnd));
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverPct, setHoverPct] = useState<number>(0);
  const [timelineZoom, setTimelineZoom] = useState<number>(1);

  const videoRef = useRef<HTMLVideoElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const scrollViewportRef = useRef<HTMLDivElement>(null);
  const timelineZoomRef = useRef<number>(1);
  timelineZoomRef.current = timelineZoom;
  const dragModeRef = useRef<"playhead" | "start" | "end" | null>(null);
  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;

  const [historyState, setHistoryState] = useState<{
    past: TrimSnapshot[];
    future: TrimSnapshot[];
  }>({ past: [], future: [] });
  const historyRef = useRef(historyState);
  historyRef.current = historyState;
  const snapshotRef = useRef<TrimSnapshot>({
    startTime,
    endTime,
    multiCut,
    segments,
    activeSegmentId,
  });
  snapshotRef.current = {
    startTime,
    endTime,
    multiCut,
    segments: segments.map((s) => ({ ...s })),
    activeSegmentId,
  };
  const dragStartSnapRef = useRef<TrimSnapshot | null>(null);
  const primaryPath = video?.path ?? activeMedia?.path ?? "";
  const historyMediaPathRef = useRef<string>(primaryPath);

  useEffect(() => {
    if (historyMediaPathRef.current !== primaryPath) {
      historyMediaPathRef.current = primaryPath;
      setHistoryState({ past: [], future: [] });
    }
  }, [primaryPath]);

  const pushUndoSnapshot = useCallback((snap?: TrimSnapshot) => {
    const s = snap ?? {
      ...snapshotRef.current,
      segments: snapshotRef.current.segments.map((seg) => ({ ...seg })),
    };
    setHistoryState((prev) => ({
      past: [...prev.past.slice(-29), s],
      future: [],
    }));
  }, []);

  const handleUndo = useCallback(() => {
    if (busy) return;
    const { past, future } = historyRef.current;
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    const current = {
      ...snapshotRef.current,
      segments: snapshotRef.current.segments.map((seg) => ({ ...seg })),
    };
    setHistoryState({
      past: past.slice(0, -1),
      future: [current, ...future.slice(0, 29)],
    });
    onChange({
      startTime: previous.startTime,
      endTime: previous.endTime,
      multiCut: previous.multiCut,
      segments: previous.segments.map((seg) => ({ ...seg })),
      activeSegmentId: previous.activeSegmentId,
    });
    onTimeErrorChange(null);
  }, [busy, onChange, onTimeErrorChange]);

  const handleRedo = useCallback(() => {
    if (busy) return;
    const { past, future } = historyRef.current;
    if (future.length === 0) return;
    const next = future[0];
    const current = {
      ...snapshotRef.current,
      segments: snapshotRef.current.segments.map((seg) => ({ ...seg })),
    };
    setHistoryState({
      past: [...past.slice(-29), current],
      future: future.slice(1),
    });
    onChange({
      startTime: next.startTime,
      endTime: next.endTime,
      multiCut: next.multiCut,
      segments: next.segments.map((seg) => ({ ...seg })),
      activeSegmentId: next.activeSegmentId,
    });
    onTimeErrorChange(null);
  }, [busy, onChange, onTimeErrorChange]);

  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const [customSpeedInput, setCustomSpeedInput] = useState(() => String(playbackSpeed));
  const speedMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setCustomSpeedInput(String(playbackSpeed));
  }, [playbackSpeed]);

  useEffect(() => {
    if (!speedMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (speedMenuRef.current && !speedMenuRef.current.contains(e.target as Node)) {
        setSpeedMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [speedMenuOpen]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackSpeed;
    }
  }, [playbackSpeed, previewUrl]);

  useEffect(() => {
    setStartInput(fmtTime(activeStart));
  }, [activeStart]);

  useEffect(() => {
    setEndInput(fmtTime(activeEnd));
  }, [activeEnd]);

  useEffect(() => {
    setPreviewError(null);
    setIsPlaying(false);
    setTimelineZoom(1);
    if (scrollViewportRef.current) {
      scrollViewportRef.current.scrollLeft = 0;
    }
  }, [previewUrl, activeMedia?.path]);

  // Cursor-anchored mouse-wheel timeline zoom (stretch & shrink)
  const applyTimelineZoom = useCallback(
    (nextRaw: number, clientX?: number) => {
      const vp = scrollViewportRef.current;
      const oldZoom = timelineZoomRef.current;
      const nextZoom =
        nextRaw <= 1.05 ? 1 : Math.min(16, Math.round(nextRaw * 100) / 100);
      if (Math.abs(nextZoom - oldZoom) < 0.01) return;

      if (!vp || vp.clientWidth <= 0) {
        setTimelineZoom(nextZoom);
        return;
      }
      const rect = vp.getBoundingClientRect();
      const offsetInVp =
        clientX !== undefined
          ? Math.max(0, Math.min(vp.clientWidth, clientX - rect.left))
          : vp.clientWidth / 2;
      const oldTotalW = vp.clientWidth * oldZoom;
      const anchorRatio =
        oldTotalW > 0
          ? Math.max(0, Math.min(1, (vp.scrollLeft + offsetInVp) / oldTotalW))
          : 0;

      setTimelineZoom(nextZoom);
      window.requestAnimationFrame(() => {
        if (!scrollViewportRef.current) return;
        const newTotalW = scrollViewportRef.current.clientWidth * nextZoom;
        scrollViewportRef.current.scrollLeft = Math.max(
          0,
          anchorRatio * newTotalW - offsetInVp,
        );
      });
    },
    [],
  );

  useEffect(() => {
    const vp = scrollViewportRef.current;
    if (!vp || !activeMedia) return;
    const onWheel = (e: WheelEvent) => {
      if (e.shiftKey) {
        // Horizontal pan while holding Shift
        e.preventDefault();
        vp.scrollLeft += e.deltaY;
        return;
      }
      if (Math.abs(e.deltaY) >= Math.abs(e.deltaX) && Math.abs(e.deltaY) > 0) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.25 : 0.8;
        applyTimelineZoom(timelineZoomRef.current * factor, e.clientX);
      }
    };
    vp.addEventListener("wheel", onWheel, { passive: false });
    return () => vp.removeEventListener("wheel", onWheel);
  }, [activeMedia, applyTimelineZoom]);

  useEffect(() => {
    if (!activeMedia || busy) {
      setIsPlaying(false);
      if (videoRef.current && !videoRef.current.paused) {
        videoRef.current.pause();
      }
    }
  }, [activeMedia, busy]);

  const seekTo = useCallback(
    (t: number) => {
      const clamped = Math.max(0, Math.min(duration || t, t));
      onChange({ currentTime: clamped });
      if (videoRef.current && previewUrl) {
        try {
          videoRef.current.currentTime = clamped;
        } catch {
          // Ignore seek before metadata ready
        }
      }
    },
    [duration, onChange, previewUrl],
  );

  const maybeSkipCuts = useCallback(
    (t: number): boolean => {
      if (!skipCutParts || !hasCuts || keptSegments.length === 0 || dragModeRef.current) {
        return false;
      }
      const step = findNextPlaybackStep(segmentsList, t);
      if (step.action === "jump") {
        seekTo(step.target);
        return true;
      }
      if (step.action === "stop") {
        setIsPlaying(false);
        if (videoRef.current && !videoRef.current.paused) {
          videoRef.current.pause();
        }
        seekTo(step.target);
        return true;
      }
      return false;
    },
    [skipCutParts, hasCuts, keptSegments.length, segmentsList, seekTo],
  );

  // Smooth playback loop: real <video> sync in Tauri, timer fallback in browser preview
  useEffect(() => {
    if (!isPlaying || !activeMedia || duration <= 0) return;
    if (previewUrl && videoRef.current) {
      let rafId = 0;
      const tick = () => {
        if (videoRef.current && !videoRef.current.paused) {
          const t = videoRef.current.currentTime;
          if (!maybeSkipCuts(t)) {
            onChange({ currentTime: t });
          }
          rafId = window.requestAnimationFrame(tick);
        }
      };
      rafId = window.requestAnimationFrame(tick);
      return () => window.cancelAnimationFrame(rafId);
    }

    const id = window.setInterval(() => {
      const next = currentTimeRef.current + 0.05 * playbackSpeed;
      if (next >= duration) {
        setIsPlaying(false);
        onChange({ currentTime: duration });
      } else if (!maybeSkipCuts(next)) {
        onChange({ currentTime: next });
      }
    }, 50);
    return () => window.clearInterval(id);
  }, [isPlaying, activeMedia, duration, previewUrl, playbackSpeed, onChange, maybeSkipCuts]);

  const togglePlay = useCallback(() => {
    if (!activeMedia) return;
    const startingPlay =
      previewUrl && videoRef.current ? videoRef.current.paused : !isPlaying;
    if (startingPlay && skipCutParts && hasCuts && keptSegments.length > 0) {
      const step = findNextPlaybackStep(segmentsList, currentTimeRef.current);
      if (step.action === "jump") {
        seekTo(step.target);
      } else if (step.action === "stop") {
        seekTo(keptSegments[0].start);
      }
    }
    if (previewUrl && videoRef.current) {
      if (videoRef.current.paused) {
        void videoRef.current.play().catch(() => {
          setIsPlaying(false);
        });
      } else {
        videoRef.current.pause();
      }
    } else if (!isLiveTauri) {
      setIsPlaying((p) => !p);
    }
  }, [
    activeMedia,
    previewUrl,
    isPlaying,
    isLiveTauri,
    skipCutParts,
    hasCuts,
    keptSegments,
    segmentsList,
    seekTo,
  ]);

  const applyStart = useCallback(
    (t: number) => {
      if (busy) return;
      if (!multiCut) {
        const clamped = Math.max(0, Math.min(t, Math.max(0, endTime - 0.1)));
        pushUndoSnapshot();
        onChange({ startTime: clamped });
        setStartInput(fmtTime(clamped));
        onTimeErrorChange(null);
        return;
      }
      if (!activeSegment) return;
      pushUndoSnapshot();
      const res = updateActiveSegmentBounds(
        multiSegmentsList,
        activeSegment.id,
        t,
        null,
        duration,
      );
      onChange({
        segments: res.segments,
        activeSegmentId: activeSegment.id,
        startTime: res.startTime,
        endTime: res.endTime,
      });
      setStartInput(fmtTime(res.startTime));
      onTimeErrorChange(null);
    },
    [busy, multiCut, endTime, activeSegment, multiSegmentsList, duration, pushUndoSnapshot, onChange, onTimeErrorChange],
  );

  const applyEnd = useCallback(
    (t: number) => {
      if (busy) return;
      if (!multiCut) {
        const clamped = Math.min(duration || t, Math.max(t, startTime + 0.1));
        pushUndoSnapshot();
        onChange({ endTime: clamped });
        setEndInput(fmtTime(clamped));
        onTimeErrorChange(null);
        return;
      }
      if (!activeSegment) return;
      pushUndoSnapshot();
      const res = updateActiveSegmentBounds(
        multiSegmentsList,
        activeSegment.id,
        null,
        t,
        duration,
      );
      onChange({
        segments: res.segments,
        activeSegmentId: activeSegment.id,
        startTime: res.startTime,
        endTime: res.endTime,
      });
      setEndInput(fmtTime(res.endTime));
      onTimeErrorChange(null);
    },
    [busy, multiCut, startTime, activeSegment, multiSegmentsList, duration, pushUndoSnapshot, onChange, onTimeErrorChange],
  );

  const handleToggleMultiCut = useCallback(() => {
    if (busy || !activeMedia) return;
    pushUndoSnapshot();
    if (multiCut) {
      onChange({ multiCut: false });
      onTimeErrorChange(null);
      return;
    }
    const untouched =
      segments.length <= 1 &&
      (segments.length === 0 ||
        (segments[0].keep &&
          Math.abs(segments[0].start - startTime) < 0.05 &&
          Math.abs(segments[0].end - endTime) < 0.05));
    if (untouched && duration > 0.2) {
      const built = buildSegmentsFromRange(startTime, endTime || duration, duration);
      onChange({
        multiCut: true,
        segments: built.segments,
        activeSegmentId: built.activeId,
      });
    } else {
      onChange({ multiCut: true });
    }
    onTimeErrorChange(null);
  }, [busy, activeMedia, multiCut, segments, startTime, endTime, duration, pushUndoSnapshot, onChange, onTimeErrorChange]);

  const handleSplitAtPlayhead = useCallback(() => {
    if (busy || !multiCut || !activeMedia || duration <= 0.2) return;
    const res = splitSegmentsAt(multiSegmentsList, currentTimeRef.current, duration);
    if (!res) {
      onTimeErrorChange("Move playhead inside a segment (away from edges) to split.");
      return;
    }
    pushUndoSnapshot();
    const nextActive = res.segments.find((s) => s.id === res.activeId);
    onChange({
      segments: res.segments,
      activeSegmentId: res.activeId,
      startTime: nextActive?.start ?? activeStart,
      endTime: nextActive?.end ?? activeEnd,
    });
    onTimeErrorChange(null);
  }, [busy, multiCut, activeMedia, duration, multiSegmentsList, activeStart, activeEnd, pushUndoSnapshot, onChange, onTimeErrorChange]);

  const handleToggleKeepSegment = useCallback(
    (segId?: string) => {
      if (busy || !multiCut || !activeMedia) return;
      const target =
        (segId ? multiSegmentsList.find((s) => s.id === segId) : null) ??
        multiSegmentsList.find(
          (s) =>
            currentTimeRef.current >= s.start - 0.01 &&
            currentTimeRef.current <= s.end + 0.01,
        ) ??
        activeSegment;
      if (!target) return;
      pushUndoSnapshot();
      const next = multiSegmentsList.map((s) =>
        s.id === target.id ? { ...s, keep: !s.keep } : s,
      );
      onChange({
        segments: next,
        activeSegmentId: target.id,
        startTime: target.start,
        endTime: target.end,
      });
      onTimeErrorChange(null);
    },
    [busy, multiCut, activeMedia, multiSegmentsList, activeSegment, pushUndoSnapshot, onChange, onTimeErrorChange],
  );

  const handleResetSegments = useCallback(() => {
    if (busy || !activeMedia || duration <= 0) return;
    pushUndoSnapshot();
    const fresh = createInitialSegments(0, duration);
    onChange({
      segments: fresh,
      activeSegmentId: fresh[0]?.id ?? null,
      startTime: 0,
      endTime: duration,
    });
    onTimeErrorChange(null);
  }, [busy, activeMedia, duration, pushUndoSnapshot, onChange, onTimeErrorChange]);

  const handleSelectSegment = useCallback(
    (id: string, seekIfOutside = true) => {
      const found = multiSegmentsList.find((s) => s.id === id);
      if (!found) return;
      onChange({
        activeSegmentId: found.id,
        startTime: found.start,
        endTime: found.end,
      });
      if (
        seekIfOutside &&
        (currentTimeRef.current < found.start || currentTimeRef.current > found.end)
      ) {
        seekTo(found.start);
      }
      onTimeErrorChange(null);
    },
    [multiSegmentsList, onChange, seekTo, onTimeErrorChange],
  );

  const seekBy = useCallback(
    (delta: number) => {
      seekTo(currentTimeRef.current + delta);
    },
    [seekTo],
  );

  const stepFrame = useCallback(
    (dir: -1 | 1) => {
      if (videoRef.current && !videoRef.current.paused) {
        videoRef.current.pause();
      }
      setIsPlaying(false);
      seekTo(currentTimeRef.current + dir * frameStep);
    },
    [frameStep, seekTo],
  );

  // Focused trim handles: Left/Right nudge 1s (Shift: 0.1s), Home/End to limits.
  // Reuses applyStart/applyEnd, so clamping and undo snapshots behave as for I/O.
  const handleTrimHandleKeyDown =
    (which: "start" | "end") => (e: React.KeyboardEvent) => {
      if (busy) return;
      const step = e.shiftKey ? 0.1 : 1;
      const current = which === "start" ? activeStart : activeEnd;
      let next: number | null = null;
      if (e.key === "ArrowLeft") next = current - step;
      else if (e.key === "ArrowRight") next = current + step;
      else if (e.key === "Home") next = which === "start" ? 0 : activeStart + 0.1;
      else if (e.key === "End")
        next = which === "start" ? activeEnd - 0.1 : duration;
      if (next === null) return;
      e.preventDefault();
      e.stopPropagation();
      if (which === "start") applyStart(next);
      else applyEnd(next);
    };

  // Keyboard shortcuts: Space play/pause, I/O start/end, ,/. frame step, Ctrl+Z/Y undo/redo, S/K/Delete in Multi-Cut, Left/Right seek
  useEffect(() => {
    if (!activeMedia) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (document.querySelector('[data-shortcut-help="true"]')) return;
      // A focused trim handle owns Arrow/Home/End (see handleTrimHandleKeyDown).
      if (
        (e.target as HTMLElement | null)?.closest?.('[role="slider"]') &&
        ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)
      )
        return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (lower === "z" && e.shiftKey) {
          e.preventDefault();
          handleRedo();
          return;
        }
        if (lower === "z") {
          e.preventDefault();
          handleUndo();
          return;
        }
        if (lower === "y") {
          e.preventDefault();
          handleRedo();
          return;
        }
        return;
      }
      if (e.altKey) return;
      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "i" || e.key === "I") {
        e.preventDefault();
        applyStart(currentTimeRef.current);
      } else if (e.key === "o" || e.key === "O") {
        e.preventDefault();
        applyEnd(currentTimeRef.current);
      } else if (e.key === "," || e.key === "<") {
        e.preventDefault();
        stepFrame(-1);
      } else if (e.key === "." || e.key === ">") {
        e.preventDefault();
        stepFrame(1);
      } else if (multiCut && (e.key === "s" || e.key === "S")) {
        e.preventDefault();
        handleSplitAtPlayhead();
      } else if (multiCut && (e.key === "k" || e.key === "K" || e.key === "Delete")) {
        e.preventDefault();
        handleToggleKeepSegment();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        seekBy(e.shiftKey ? -1 : -5);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        seekBy(e.shiftKey ? 1 : 5);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeMedia,
    multiCut,
    togglePlay,
    applyStart,
    applyEnd,
    stepFrame,
    handleUndo,
    handleRedo,
    handleSplitAtPlayhead,
    handleToggleKeepSegment,
    seekBy,
  ]);

  const timeFromClientX = useCallback(
    (clientX: number) => {
      const el = timelineRef.current;
      if (!el || duration <= 0) return 0;
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return ratio * duration;
    },
    [duration],
  );

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragModeRef.current || busy) return;
      const t = timeFromClientX(e.clientX);
      if (dragModeRef.current === "playhead") {
        seekTo(t);
      } else if (dragModeRef.current === "start") {
        if (!multiCut) {
          const clamped = Math.max(0, Math.min(t, Math.max(0, endTime - 0.1)));
          onChange({ startTime: clamped });
          seekTo(clamped);
          onTimeErrorChange(null);
        } else if (activeSegment) {
          const res = updateActiveSegmentBounds(
            multiSegmentsList,
            activeSegment.id,
            t,
            null,
            duration,
          );
          onChange({
            segments: res.segments,
            startTime: res.startTime,
            endTime: res.endTime,
          });
          seekTo(res.startTime);
          onTimeErrorChange(null);
        }
      } else if (dragModeRef.current === "end") {
        if (!multiCut) {
          const clamped = Math.min(duration, Math.max(t, startTime + 0.1));
          onChange({ endTime: clamped });
          seekTo(clamped);
          onTimeErrorChange(null);
        } else if (activeSegment) {
          const res = updateActiveSegmentBounds(
            multiSegmentsList,
            activeSegment.id,
            null,
            t,
            duration,
          );
          onChange({
            segments: res.segments,
            startTime: res.startTime,
            endTime: res.endTime,
          });
          seekTo(res.endTime);
          onTimeErrorChange(null);
        }
      }
    };
    const onUp = () => {
      if (
        (dragModeRef.current === "start" || dragModeRef.current === "end") &&
        dragStartSnapRef.current
      ) {
        const before = dragStartSnapRef.current;
        const curr = snapshotRef.current;
        const changed =
          Math.abs(before.startTime - curr.startTime) > 0.001 ||
          Math.abs(before.endTime - curr.endTime) > 0.001;
        if (changed) {
          pushUndoSnapshot(before);
        }
      }
      dragStartSnapRef.current = null;
      dragModeRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [
    busy,
    multiCut,
    timeFromClientX,
    seekTo,
    onChange,
    onTimeErrorChange,
    pushUndoSnapshot,
    duration,
    startTime,
    endTime,
    multiSegmentsList,
    activeSegment,
  ]);

  const commitStartInput = () => {
    const parsed = parseTime(startInput);
    if (parsed === null) {
      onTimeErrorChange("Use time format HH:MM:SS.mmm");
      return;
    }
    if (parsed >= activeEnd) {
      onTimeErrorChange("Start time must be before end time.");
      return;
    }
    applyStart(parsed);
  };

  const commitEndInput = () => {
    const parsed = parseTime(endInput);
    if (parsed === null) {
      onTimeErrorChange("Use time format HH:MM:SS.mmm");
      return;
    }
    if (parsed <= activeStart) {
      onTimeErrorChange("End time must be after start time.");
      return;
    }
    applyEnd(duration > 0 ? Math.min(parsed, duration) : parsed);
  };

  if (!activeMedia && prepStatus) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 gap-3 text-[13px] text-[var(--text-secondary)]">
        <Loader2 className="w-7 h-7 text-[var(--accent)] animate-spin" />
        <div className="font-medium text-[var(--text-primary)]">{prepStatus}</div>
        <div className="text-[12px] text-[var(--text-muted)]">
          Losslessly preparing media for accurate trimming…
        </div>
      </div>
    );
  }

  if (!activeMedia) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 gap-3">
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
            <Scissors className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              Drop one video here to trim
            </h2>
            <p className="text-[13px] text-[var(--text-secondary)]">
              Supports MKV, MP4, MOV, WebM, AVI, TS and screen recordings (including odd
              dimensions & no-duration WebM).
            </p>
          </div>
          <span className="h-9 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-medium inline-flex items-center gap-2 shadow-xs">
            <Upload className="w-4 h-4" />
            Choose Video…
          </span>
        </button>
        {isLiveTauri && recentFiles && recentFiles.length > 0 && onOpenRecent && (
          <RecentFilesStrip recent={recentFiles} onOpenRecent={onOpenRecent} />
        )}
      </div>
    );
  }

  const startPct = duration > 0 ? (activeStart / duration) * 100 : 0;
  const endPct = duration > 0 ? (activeEnd / duration) * 100 : 100;
  const playheadPct = duration > 0 ? (currentTime / duration) * 100 : 0;
  const keyframes = activeMedia.keyframes ?? [];
  const actualKeyStart = findNearestKeyframeBefore(keyframes, activeStart);
  const keyOffset = Math.max(0, activeStart - actualKeyStart);
  const displayName = video?.fileName ?? activeMedia.fileName;

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2.5 p-3 overflow-hidden">
      <MissingSourceNotice
        missingPath={missingSourcePath}
        onRetry={onRetryMissingSource}
        onClear={onClearMissingSource}
        className="shrink-0"
      />
      {/* Top File Info Strip */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
            <Film className="w-3.5 h-3.5" />
          </div>
          <div className="flex items-baseline gap-2 min-w-0">
            <span
              className="text-[13px] font-medium text-[var(--text-primary)] truncate"
              title={video?.path ?? activeMedia.path}
            >
              {displayName}
            </span>
            <span className="text-[11px] text-[var(--text-secondary)] truncate tabular-nums hidden sm:inline">
              {describeMedia(activeMedia)} · {fmtSize(video?.sizeBytes ?? activeMedia.sizeBytes)}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {videoStream && (
            <SnapshotPopover
              currentTime={currentTime}
              selectionStart={startTime}
              selectionEnd={endTime}
              duration={duration}
              disabled={busy}
              isLiveTauri={isLiveTauri}
              onSaveFrame={(ts, opts) => onSaveFrame(ts, opts)}
              onCopyFrame={onCopyFrame}
              onSaveBurst={onSaveBurst}
            />
          )}
          <button
            type="button"
            disabled={busy}
            onClick={onBrowseVideo}
            className="h-6 px-2 rounded-lg text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-45 border border-[var(--border-hairline)] flex items-center gap-1 ui-transition cursor-pointer disabled:cursor-not-allowed"
            title="Open another video"
          >
            <FolderOpen className="w-3 h-3" />
            Open…
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onClearVideo}
            className="h-6 px-2 rounded-lg text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-45 border border-[var(--border-hairline)] flex items-center gap-1 ui-transition cursor-pointer disabled:cursor-not-allowed"
            title="Clear current video"
          >
            <Trash2 className="w-3 h-3" />
            Clear
          </button>
        </div>
      </div>

      {/* Cinema Video Preview */}
      <div className="relative flex-1 min-h-[150px] rounded-2xl bg-black border border-[var(--border-hairline)] overflow-hidden shadow-[var(--shadow-card)] flex items-center justify-center group">
        {previewUrl && !previewError ? (
          <>
            <video
              ref={videoRef}
              src={previewUrl}
              playsInline
              preload="auto"
              onClick={togglePlay}
              onPlay={() => setIsPlaying(true)}
              onPause={() => setIsPlaying(false)}
              onEnded={() => setIsPlaying(false)}
              onTimeUpdate={() => {
                if (videoRef.current && !dragModeRef.current) {
                  const t = videoRef.current.currentTime;
                  if (!maybeSkipCuts(t)) {
                    onChange({ currentTime: t });
                  }
                }
              }}
              onError={() => {
                if (previewMode !== "proxy") {
                  setPreviewError("Switching to H.264 preview proxy…");
                  onRequestProxyFallback();
                } else {
                  setPreviewError(
                    "Preview problem in WebView. You can still type times and export.",
                  );
                }
              }}
              className={`w-full h-full object-contain cursor-pointer ${
                videoStream ? "" : "opacity-0 pointer-events-none absolute inset-0"
              }`}
            />
            {!videoStream && (
              <div
                onClick={togglePlay}
                className="relative z-10 flex flex-col items-center gap-2.5 text-center px-6 cursor-pointer"
              >
                <div className="w-13 h-13 rounded-full bg-white/10 border border-white/15 flex items-center justify-center text-white">
                  <Music className="w-6 h-6" />
                </div>
                <div className="font-mono text-[18px] font-semibold text-white tabular-nums">
                  {fmtTime(currentTime)}
                </div>
                <div className="text-[11px] text-white/70">
                  Audio-only file · click or press Space to play/pause
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <div
              className={`absolute inset-0 bg-gradient-to-br ${activeMedia.previewColor} opacity-90`}
            />
            <div
              onClick={togglePlay}
              className="relative z-10 flex flex-col items-center justify-center gap-2.5 text-center px-6 cursor-pointer select-none"
            >
              <div className="w-13 h-13 rounded-full bg-black/50 backdrop-blur-md border border-white/15 flex items-center justify-center text-white shadow-lg group-hover:scale-105 ui-transition">
                {prepStatus ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : isPlaying ? (
                  <Pause className="w-5 h-5" />
                ) : (
                  <Play className="w-5 h-5 ml-0.5" />
                )}
              </div>
              <div className="space-y-0.5">
                <div className="font-mono text-[19px] font-semibold tracking-tight text-white tabular-nums drop-shadow">
                  {fmtTime(currentTime)}
                </div>
                <div className="text-[11px] text-white/75">
                  {previewError
                    ? previewError
                    : prepStatus
                      ? prepStatus
                      : "Click or press Space to preview · I / O for marks"}
                </div>
              </div>
            </div>
          </>
        )}

        <div className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1.5 pointer-events-none">
          {videoStream && (
            <span className="px-2 py-0.5 rounded-md bg-black/55 backdrop-blur-md border border-white/10 text-[11px] font-medium text-white/90">
              {videoStream.width}×{videoStream.height} · {videoStream.codecName.toUpperCase()}
            </span>
          )}
          {inKept ? (
            <span
              className={`px-2 py-0.5 rounded-md backdrop-blur-md text-[11px] font-medium text-white ${
                multiCut ? "bg-emerald-600/90" : "bg-[var(--accent)]/85"
              }`}
            >
              {multiCut
                ? `Keep (${keptSegments.length} part${keptSegments.length === 1 ? "" : "s"})`
                : "Kept selection"}
            </span>
          ) : (
            <span className="px-2 py-0.5 rounded-md bg-rose-600/90 backdrop-blur-md border border-white/10 text-[11px] font-medium text-white">
              {multiCut ? "Cut out" : "Outside selection"}
              {multiCut && skipCutParts && isPlaying ? " (skipping)" : ""}
            </span>
          )}
          {previewMode === "proxy" && (
            <span className="px-2 py-0.5 rounded-md bg-amber-500/80 backdrop-blur-md text-[11px] font-medium text-white">
              Preview proxy (exports from lossless source)
            </span>
          )}
        </div>

        {showLosslessCut && (
          <button
            type="button"
            onClick={onOpenLosslessCut}
            className="absolute top-3 right-3 z-10 h-7 px-2.5 rounded-lg bg-black/55 hover:bg-black/75 backdrop-blur-md border border-white/15 text-[11px] font-medium text-white flex items-center gap-1.5 opacity-0 group-hover:opacity-100 ui-transition cursor-pointer"
          >
            <ExternalLink className="w-3 h-3" />
            Open in LosslessCut
          </button>
        )}
      </div>

      {/* Transport & Timeline Panel (always fits cleanly without scrolling) */}
      <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-2.5 space-y-2 shadow-[var(--shadow-card)] shrink-0">
        {/* Transport + Multi-Cut Toggle Row */}
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={togglePlay}
              className="h-7 px-2.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium flex items-center gap-1.5 ui-transition cursor-pointer"
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {isPlaying ? "Pause" : "Play"}
            </button>
            <button
              type="button"
              onClick={() => seekBy(-5)}
              className="h-7 px-2 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1 ui-transition cursor-pointer"
              title="Seek back 5 seconds (Left Arrow)"
            >
              <RotateCcw className="w-3 h-3" />
              -5s
            </button>
            <button
              type="button"
              onClick={() => seekBy(5)}
              className="h-7 px-2 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1 ui-transition cursor-pointer"
              title="Seek forward 5 seconds (Right Arrow)"
            >
              +5s
              <RotateCw className="w-3 h-3" />
            </button>

            {videoStream && (
              <div
                className="flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)] overflow-hidden"
                title="Step 1 frame backward (,) or forward (.)"
              >
                <button
                  type="button"
                  onClick={() => stepFrame(-1)}
                  className="h-7 px-1.5 hover:bg-[var(--bg-surface-hover)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-0.5 cursor-pointer"
                  aria-label="Step back 1 frame"
                >
                  <ChevronLeft className="w-3 h-3" />
                  1f
                </button>
                <div className="h-4 w-px bg-[var(--border-hairline)]" />
                <button
                  type="button"
                  onClick={() => stepFrame(1)}
                  className="h-7 px-1.5 hover:bg-[var(--bg-surface-hover)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-0.5 cursor-pointer"
                  aria-label="Step forward 1 frame"
                >
                  1f
                  <ChevronRight className="w-3 h-3" />
                </button>
              </div>
            )}

            <div ref={speedMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setSpeedMenuOpen((open) => !open)}
                className={`h-7 px-2 rounded-lg border text-[11px] font-mono font-medium tabular-nums ui-transition cursor-pointer ${
                  playbackSpeed !== 1
                    ? 'bg-[var(--accent)]/12 border-[var(--accent)]/40 text-[var(--accent)]'
                    : 'bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
                title="Preview playback speed (Default 1x, presets, or custom)"
              >
                {playbackSpeed}x
              </button>

              {speedMenuOpen && (
                <div className="absolute bottom-full right-0 mb-1.5 w-48 p-2 rounded-xl bg-[var(--bg-surface-elevated)] border border-[var(--border-hairline)] shadow-lg z-30">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Preview Speed
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        onChange({ playbackSpeed: 1 });
                        setSpeedMenuOpen(false);
                      }}
                      className="text-[10px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      Default (1x)
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-1 mb-2">
                    {SPEED_OPTIONS.map((speed) => (
                      <button
                        key={speed}
                        type="button"
                        onClick={() => {
                          onChange({ playbackSpeed: speed });
                          setSpeedMenuOpen(false);
                        }}
                        className={`h-6 rounded-md text-[11px] font-mono tabular-nums cursor-pointer ui-transition ${
                          playbackSpeed === speed
                            ? 'bg-[var(--accent)] text-white font-semibold'
                            : 'bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-hairline)]'
                        }`}
                      >
                        {speed}x
                      </button>
                    ))}
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const parsed = parseFloat(customSpeedInput);
                      if (!Number.isFinite(parsed)) return;
                      const clamped = Math.min(8, Math.max(0.25, Math.round(parsed * 100) / 100));
                      onChange({ playbackSpeed: clamped });
                      setCustomSpeedInput(String(clamped));
                      setSpeedMenuOpen(false);
                    }}
                    className="flex items-center gap-1"
                  >
                    <input
                      type="number"
                      min={0.25}
                      max={8}
                      step={0.05}
                      value={customSpeedInput}
                      onChange={(e) => setCustomSpeedInput(e.target.value)}
                      placeholder="Custom"
                      aria-label="Custom preview playback speed"
                      className="w-full h-6 px-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11px] font-mono text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="submit"
                      className="h-6 px-2 rounded-md bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[10px] font-medium text-[var(--text-primary)] cursor-pointer shrink-0"
                    >
                      Set
                    </button>
                  </form>
                </div>
              )}
            </div>

            <div className="flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)] overflow-hidden">
              <button
                type="button"
                disabled={busy || historyState.past.length === 0}
                onClick={handleUndo}
                className="h-7 px-1.5 hover:bg-[var(--bg-surface-hover)] disabled:opacity-35 text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer disabled:cursor-default"
                title="Undo trim edit (Ctrl+Z)"
                aria-label="Undo trim edit"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <div className="h-4 w-px bg-[var(--border-hairline)]" />
              <button
                type="button"
                disabled={busy || historyState.future.length === 0}
                onClick={handleRedo}
                className="h-7 px-1.5 hover:bg-[var(--bg-surface-hover)] disabled:opacity-35 text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer disabled:cursor-default"
                title="Redo trim edit (Ctrl+Y / Ctrl+Shift+Z)"
                aria-label="Redo trim edit"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="h-4 w-px bg-[var(--border-hairline)] mx-0.5 hidden sm:block" />

            {/* Clean Multi-Cut Mode Toggle */}
            <button
              type="button"
              disabled={busy}
              role="switch"
              aria-checked={multiCut}
              onClick={handleToggleMultiCut}
              className={`h-7 px-2.5 rounded-lg border text-[11.5px] font-medium flex items-center gap-1.5 ui-transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                multiCut
                  ? "bg-emerald-500/15 border-emerald-500/45 text-emerald-600 dark:text-emerald-300"
                  : "bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
              title="Enable Multi-Cut to split and remove middle sections"
            >
              <span
                className={`w-3.5 h-3.5 rounded flex items-center justify-center border text-[10px] ${
                  multiCut
                    ? "bg-emerald-500 border-emerald-500 text-white"
                    : "border-[var(--border-strong)] bg-[var(--bg-input)]"
                }`}
              >
                {multiCut && <Check className="w-2.5 h-2.5 stroke-[3]" />}
              </span>
              Multi-Cut
            </button>

            {multiCut && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleSplitAtPlayhead}
                  className="h-7 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-[11.5px] font-medium flex items-center gap-1.5 shadow-xs ui-transition cursor-pointer disabled:cursor-not-allowed"
                  title="Split timeline at the white playhead line (Shortcut: S)"
                >
                  <Scissors className="w-3 h-3" />
                  Split
                </button>
                {activeSegment && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleToggleKeepSegment(activeSegment.id)}
                    className={`h-7 px-2 rounded-lg border text-[11px] font-medium flex items-center gap-1 ui-transition cursor-pointer disabled:opacity-45 ${
                      activeSegment.keep
                        ? "bg-rose-500/12 hover:bg-rose-500 hover:text-white border-rose-500/40 text-rose-600 dark:text-rose-300"
                        : "bg-emerald-500/15 hover:bg-emerald-500 hover:text-white border-emerald-500/40 text-emerald-600 dark:text-emerald-300"
                    }`}
                    title={
                      activeSegment.keep
                        ? "Cut out the selected segment (Shortcut: K / Delete)"
                        : "Restore the selected segment (Shortcut: K / Delete)"
                    }
                  >
                    {activeSegment.keep ? (
                      <>
                        <Trash2 className="w-3 h-3" />
                        Cut part
                      </>
                    ) : (
                      <>
                        <RotateCcw className="w-3 h-3" />
                        Keep part
                      </>
                    )}
                  </button>
                )}
                {hasCuts && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onChange({ skipCutParts: !skipCutParts })}
                    className={`h-7 px-2 rounded-lg border text-[11px] font-medium flex items-center gap-1 ui-transition cursor-pointer disabled:opacity-45 ${
                      skipCutParts
                        ? "bg-[var(--accent-soft)] border-[var(--accent)]/35 text-[var(--accent)]"
                        : "bg-[var(--bg-surface-elevated)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                    }`}
                    title="Jump past red Cut sections during preview playback"
                  >
                    <SkipForward className="w-3 h-3" />
                    Skip cuts
                  </button>
                )}
                {(multiSegmentsList.length > 1 || hasCuts) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleResetSegments}
                    className="h-7 px-2 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-45 border border-[var(--border-hairline)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] ui-transition cursor-pointer disabled:cursor-not-allowed"
                    title="Reset all cuts back to the full video"
                  >
                    Reset
                  </button>
                )}
              </>
            )}
          </div>

          <div className="flex items-center gap-2 text-[12px] tabular-nums">
            <span className="font-mono font-medium text-[var(--text-primary)]">
              {fmtTime(currentTime)}
            </span>
            <span className="text-[var(--text-muted)]">/</span>
            <span className="font-mono text-[var(--text-secondary)]">
              {fmtTime(duration)}
            </span>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
            {audioStream && (
              <button
                type="button"
                onClick={() => onChange({ showWaveform: !showWaveform })}
                className={`h-6 px-1.5 rounded-lg border text-[10.5px] font-medium flex items-center gap-1 ui-transition cursor-pointer ${
                  showWaveform
                    ? "bg-sky-500/12 border-sky-500/35 text-sky-400 light:text-sky-700"
                    : "bg-[var(--bg-input)] border-[var(--border-hairline)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
                title="Toggle audio waveform overlay on timeline"
              >
                <AudioLines className="w-3 h-3" />
                <span className="hidden md:inline">Wave</span>
              </button>
            )}
            {/* Compact Timeline Zoom Controls */}
            <div
              className="flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-input)] p-0.5"
              title="Zoom timeline with mouse scroll wheel (Shift+Scroll pans)"
            >
              <button
                type="button"
                disabled={timelineZoom <= 1}
                onClick={() => applyTimelineZoom(timelineZoom / 1.4)}
                aria-label="Zoom out timeline"
                className="w-5 h-5 rounded flex items-center justify-center hover:bg-[var(--bg-surface-hover)] disabled:opacity-35 cursor-pointer disabled:cursor-default"
              >
                <ZoomOut className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => applyTimelineZoom(1)}
                title="Click to reset zoom to Fit (1x)"
                className="px-1.5 font-mono text-[10.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] tabular-nums cursor-pointer"
              >
                {timelineZoom.toFixed(timelineZoom % 1 === 0 ? 0 : 1)}x
              </button>
              <button
                type="button"
                disabled={timelineZoom >= 16}
                onClick={() => applyTimelineZoom(timelineZoom * 1.4)}
                aria-label="Zoom in timeline"
                className="w-5 h-5 rounded flex items-center justify-center hover:bg-[var(--bg-surface-hover)] disabled:opacity-35 cursor-pointer disabled:cursor-default"
              >
                <ZoomIn className="w-3 h-3" />
              </button>
            </div>

            <div className="hidden lg:flex items-center gap-2">
              <span className="inline-flex items-center gap-1">
                <span className="w-1.5 h-2.5 rounded-full bg-cyan-400 inline-block" />
                Keyframes ({keyframesLoading ? "…" : keyframes.length})
              </span>
              <span>·</span>
              <span className="tabular-nums">
                {multiCut ? "Kept: " : "Selected: "}
                <strong className="text-[var(--text-primary)] font-medium">
                  {fmtTime(totalKept)}
                </strong>
              </span>
            </div>
          </div>
        </div>

        {/* Scrollable Zoomable Timeline Viewport (Mouse Wheel zooms around cursor) */}
        <div
          ref={scrollViewportRef}
          className={`relative overflow-x-auto select-none ${
            timelineZoom > 1 ? "pb-1" : "overflow-x-hidden"
          }`}
        >
          <div
            style={{ width: `${timelineZoom * 100}%` }}
            className={`relative min-w-full space-y-1.5 ${
              multiCut ? "pt-6" : "pt-2.5"
            }`}
          >
            {hoverTime !== null && (
              <div
                style={{ left: `${hoverPct}%` }}
                className="absolute top-0 -translate-x-1/2 px-1.5 py-0.5 rounded bg-black/85 text-white font-mono text-[10px] tabular-nums pointer-events-none z-40"
              >
                {fmtShortTime(hoverTime)}
              </div>
            )}

            {/* Dedicated Keep/Cut Segments Bar ABOVE the Filmstrip (when Multi-Cut is enabled) */}
            {multiCut && duration > 0 && multiSegmentsList.length > 0 && (
              <div className="relative">
                {/* Floating Delete / Restore Pill always visible above the selected segment (even tiny cuts!) */}
                {activeSegment && (() => {
                  const activeIdx = multiSegmentsList.findIndex(
                    (s) => s.id === activeSegment.id,
                  );
                  const midPct =
                    ((activeSegment.start + activeSegment.end) / 2 / duration) * 100;
                  const clampedPct = Math.max(8, Math.min(92, midPct));
                  return (
                    <div
                      style={{ left: `${clampedPct}%` }}
                      className="absolute -top-5.5 -translate-x-1/2 z-35 flex items-center gap-1 rounded-full bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-sm px-1.5 py-0.5 whitespace-nowrap"
                    >
                      <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                        #{activeIdx + 1}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleToggleKeepSegment(activeSegment.id)}
                        title={
                          activeSegment.keep
                            ? "Cut out selected part (Delete)"
                            : "Keep selected part (Restore)"
                        }
                        className={`h-4 px-1.5 rounded-full text-[10px] font-semibold flex items-center gap-0.5 cursor-pointer ui-transition disabled:opacity-50 ${
                          activeSegment.keep
                            ? "bg-rose-500 hover:bg-rose-400 text-white"
                            : "bg-emerald-500 hover:bg-emerald-400 text-white"
                        }`}
                      >
                        {activeSegment.keep ? (
                          <>
                            <Trash2 className="w-2.5 h-2.5" />
                            Cut
                          </>
                        ) : (
                          <>
                            <RotateCcw className="w-2.5 h-2.5" />
                            Keep
                          </>
                        )}
                      </button>
                    </div>
                  );
                })()}

                <div className="relative h-7 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] overflow-hidden">
                  {multiSegmentsList.map((seg, idx) => {
                    const leftPct = (seg.start / duration) * 100;
                    const widthPct = Math.max(
                      1.2,
                      ((seg.end - seg.start) / duration) * 100,
                    );
                    const isActive = activeSegment?.id === seg.id;
                    return (
                      <div
                        key={seg.id}
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        onClick={() => handleSelectSegment(seg.id)}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          handleToggleKeepSegment(seg.id);
                        }}
                        title={`Part #${idx + 1}: ${seg.keep ? "KEEP" : "CUT OUT"} (${fmtShortTime(seg.start)}–${fmtShortTime(seg.end)}) · Click to select · Double-click to toggle Cut/Keep`}
                        className={`absolute inset-y-0 flex items-center justify-between px-1.5 text-[10.5px] font-semibold cursor-pointer border-r border-[var(--bg-window)] last:border-r-0 select-none ui-transition ${
                          seg.keep
                            ? isActive
                              ? "bg-emerald-500 text-white shadow-inner"
                              : "bg-emerald-500/22 text-emerald-700 dark:text-emerald-200 hover:bg-emerald-500/32"
                            : isActive
                              ? "bg-rose-500/55 text-white ring-1 ring-inset ring-rose-300"
                              : "bg-rose-500/22 text-rose-700 dark:text-rose-200 hover:bg-rose-500/32"
                        }`}
                      >
                        <span
                          className={`truncate ${!seg.keep ? "line-through opacity-85" : ""}`}
                        >
                          {widthPct >= 12
                            ? seg.keep
                              ? `#${idx + 1} Keep`
                              : `#${idx + 1} Cut`
                            : `#${idx + 1}`}
                        </span>
                        {widthPct >= 7 && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleKeepSegment(seg.id);
                            }}
                            title={seg.keep ? "Cut out this part" : "Keep this part"}
                            className={`ml-1 h-4.5 px-1 rounded flex items-center justify-center shrink-0 cursor-pointer ui-transition ${
                              seg.keep
                                ? "hover:bg-rose-600/80 hover:text-white"
                                : "bg-emerald-600/80 text-white hover:bg-emerald-500"
                            }`}
                          >
                            {seg.keep ? (
                              <Trash2 className="w-2.5 h-2.5" />
                            ) : (
                              <RotateCcw className="w-2.5 h-2.5" />
                            )}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Clickable Playhead Scissor Handle riding between Segment Bar and Filmstrip */}
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleSplitAtPlayhead}
                  style={{ left: `${playheadPct}%` }}
                  title="Split here at playhead (S)"
                  className="absolute -bottom-2.5 -translate-x-1/2 z-35 h-4.5 px-1.5 rounded-full bg-amber-400 hover:bg-amber-300 text-slate-950 shadow-md border border-white/80 flex items-center justify-center cursor-pointer ui-transition disabled:opacity-50"
                >
                  <Scissors className="w-2.5 h-2.5" />
                </button>
              </div>
            )}

            {/* Thumbnail Filmstrip */}
            <div
              ref={timelineRef}
              onMouseDown={(e) => {
                dragModeRef.current = "playhead";
                seekTo(timeFromClientX(e.clientX));
              }}
              onMouseMove={(e) => {
                const el = timelineRef.current;
                if (!el || duration <= 0) return;
                const rect = el.getBoundingClientRect();
                const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                setHoverPct(ratio * 100);
                setHoverTime(ratio * duration);
              }}
              onMouseLeave={() => setHoverTime(null)}
              className="relative h-12 rounded-xl overflow-hidden border border-[var(--border-strong)] bg-black/40 cursor-pointer select-none"
            >
            <div className="absolute inset-0 grid grid-cols-10">
              {THUMB_FRAMES.map((grad, idx) =>
                thumbnails[idx] ? (
                  <div
                    key={idx}
                    className="h-full border-r border-white/10 last:border-r-0 overflow-hidden bg-black"
                  >
                    <img
                      src={thumbnails[idx]}
                      alt=""
                      draggable={false}
                      className="w-full h-full object-cover"
                    />
                  </div>
                ) : (
                  <div
                    key={idx}
                    className={`h-full bg-gradient-to-br ${grad} border-r border-white/5 last:border-r-0 flex items-end justify-start p-1`}
                  >
                    <span className="text-[9px] font-mono text-white/35 tabular-nums">
                      {fmtShortTime((duration / THUMB_FRAMES.length) * idx)}
                    </span>
                  </div>
                ),
              )}
            </div>

            {showWaveform && waveform.length > 0 && (
              <div className="absolute inset-x-0 bottom-0 h-5 flex items-end gap-[1px] px-[1px] bg-gradient-to-t from-black/60 to-transparent pointer-events-none z-[5]">
                {waveform.map((peak, idx) => (
                  <div
                    key={idx}
                    style={{ height: `${Math.max(8, Math.round(peak * 100))}%` }}
                    className="flex-1 min-w-[1px] rounded-t-[1px] bg-sky-300/75"
                  />
                ))}
              </div>
            )}

            {keyframes.map((kf, idx) => {
              const leftPct = duration > 0 ? (kf / duration) * 100 : 0;
              const isSnappedStart = !exact && Math.abs(kf - actualKeyStart) < 0.01;
              return (
                <div
                  key={idx}
                  style={{ left: `${leftPct}%` }}
                  title={`Keyframe at ${fmtTime(kf)}`}
                  className={`absolute top-0 w-[2px] pointer-events-none transition-all ${
                    isSnappedStart
                      ? "h-full bg-cyan-300 shadow-[0_0_8px_rgba(103,232,249,0.9)] z-10"
                      : "h-2.5 bg-cyan-400/70"
                  }`}
                />
              );
            })}

            {!multiCut ? (
              <>
                <div
                  style={{ width: `${startPct}%` }}
                  className="absolute inset-y-0 left-0 bg-black/65 backdrop-blur-[1px] pointer-events-none"
                />
                <div
                  style={{ width: `${Math.max(0, 100 - endPct)}%` }}
                  className="absolute inset-y-0 right-0 bg-black/65 backdrop-blur-[1px] pointer-events-none"
                />
                <div
                  style={{
                    left: `${startPct}%`,
                    width: `${Math.max(0, endPct - startPct)}%`,
                  }}
                  className="absolute inset-y-0 border-y-2 border-[var(--accent)] bg-[var(--accent)]/10 pointer-events-none"
                />
              </>
            ) : (
              <>
                {/* Red Cut-Out Shaded Overlays */}
                {cutRegions.map((cut, idx) => {
                  if (duration <= 0) return null;
                  const leftPct = (cut.start / duration) * 100;
                  const widthPct = Math.max(0, ((cut.end - cut.start) / duration) * 100);
                  return (
                    <div
                      key={`cut-${idx}`}
                      style={{
                        left: `${leftPct}%`,
                        width: `${widthPct}%`,
                        backgroundImage:
                          "repeating-linear-gradient(-45deg, rgba(244,63,94,0.38) 0px, rgba(244,63,94,0.38) 4px, rgba(15,15,20,0.68) 4px, rgba(15,15,20,0.68) 9px)",
                      }}
                      className="absolute inset-y-0 border-t-2 border-rose-500 pointer-events-none"
                    />
                  );
                })}

                {/* Green Kept Segment Highlights */}
                {keptSegments.map((seg) => {
                  if (duration <= 0) return null;
                  const leftPct = (seg.start / duration) * 100;
                  const widthPct = Math.max(0, ((seg.end - seg.start) / duration) * 100);
                  const isActive = activeSegment?.id === seg.id;
                  return (
                    <div
                      key={seg.id}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                      className={`absolute inset-y-0 pointer-events-none ${
                        isActive
                          ? "border-y-2 border-emerald-400 bg-emerald-500/12"
                          : "border-y border-emerald-400/70 bg-emerald-500/8"
                      }`}
                    />
                  );
                })}
              </>
            )}

            {activeSegment && (
              <>
                <div
                  role="slider"
                  aria-label="Trim start handle"
                  aria-valuemin={0}
                  aria-valuemax={Math.max(0, Math.round(duration))}
                  aria-valuenow={Math.round(activeStart)}
                  aria-valuetext={fmtTime(activeStart)}
                  aria-disabled={busy}
                  tabIndex={busy ? -1 : 0}
                  onKeyDown={handleTrimHandleKeyDown("start")}
                  style={{ left: `${startPct}%` }}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    if (!busy) {
                      dragStartSnapRef.current = {
                        ...snapshotRef.current,
                        segments: snapshotRef.current.segments.map((seg) => ({ ...seg })),
                      };
                      dragModeRef.current = "start";
                    }
                  }}
                  className={`absolute inset-y-0 -translate-x-1/2 w-3.5 cursor-ew-resize flex items-center justify-center z-20 shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-white/90 rounded-l-sm ${
                    multiCut
                      ? "bg-emerald-500 hover:bg-emerald-400"
                      : "bg-[var(--accent)] hover:bg-[var(--accent-hover)]"
                  }`}
                  title="Drag start handle, or focus and use arrow keys"
                >
                  <div className="w-0.5 h-5 rounded-full bg-white/90" />
                </div>

                <div
                  role="slider"
                  aria-label="Trim end handle"
                  aria-valuemin={0}
                  aria-valuemax={Math.max(0, Math.round(duration))}
                  aria-valuenow={Math.round(activeEnd)}
                  aria-valuetext={fmtTime(activeEnd)}
                  aria-disabled={busy}
                  tabIndex={busy ? -1 : 0}
                  onKeyDown={handleTrimHandleKeyDown("end")}
                  style={{ left: `${endPct}%` }}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    if (!busy) {
                      dragStartSnapRef.current = {
                        ...snapshotRef.current,
                        segments: snapshotRef.current.segments.map((seg) => ({ ...seg })),
                      };
                      dragModeRef.current = "end";
                    }
                  }}
                  className={`absolute inset-y-0 -translate-x-1/2 w-3.5 cursor-ew-resize flex items-center justify-center z-20 shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-white/90 rounded-r-sm ${
                    multiCut
                      ? "bg-emerald-500 hover:bg-emerald-400"
                      : "bg-[var(--accent)] hover:bg-[var(--accent-hover)]"
                  }`}
                  title="Drag end handle, or focus and use arrow keys"
                >
                  <div className="w-0.5 h-5 rounded-full bg-white/90" />
                </div>
              </>
            )}

            <div
              style={{ left: `${playheadPct}%` }}
              className="absolute inset-y-0 -translate-x-1/2 w-[2px] bg-white shadow-[0_0_8px_rgba(255,255,255,0.85)] pointer-events-none z-30"
            >
              <div className="w-2.5 h-2.5 -ml-[4px] -mt-0.5 rotate-45 bg-white rounded-[2px] shadow" />
            </div>
          </div>
          </div>
        </div>

        {/* Start/End Inputs + Keyframe Alignment Status */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                Start
              </span>
              <input
                type="text"
                disabled={busy}
                value={startInput}
                onChange={(e) => setStartInput(e.target.value)}
                onBlur={commitStartInput}
                onKeyDown={(e) => e.key === "Enter" && commitStartInput()}
                className="w-[104px] h-7 px-2 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] font-mono text-[12px] tabular-nums text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] disabled:opacity-60"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => applyStart(currentTime)}
                className="h-7 px-2 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50 border border-[var(--border-hairline)] text-[11px] font-medium text-[var(--text-primary)] ui-transition cursor-pointer"
                title="Set start to playhead (Shortcut: I)"
              >
                Set [I]
              </button>
            </div>

            <div className="flex items-center gap-1">
              <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                End
              </span>
              <input
                type="text"
                disabled={busy}
                value={endInput}
                onChange={(e) => setEndInput(e.target.value)}
                onBlur={commitEndInput}
                onKeyDown={(e) => e.key === "Enter" && commitEndInput()}
                className="w-[104px] h-7 px-2 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] font-mono text-[12px] tabular-nums text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] disabled:opacity-60"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => applyEnd(currentTime)}
                className="h-7 px-2 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50 border border-[var(--border-hairline)] text-[11px] font-medium text-[var(--text-primary)] ui-transition cursor-pointer"
                title="Set end to playhead (Shortcut: O)"
              >
                Set [O]
              </button>
            </div>
          </div>

          {timeError ? (
            <div className="px-2.5 py-1 rounded-lg bg-[var(--danger-soft)] text-[var(--danger)] text-[11px] font-medium">
              {timeError}
            </div>
          ) : exact ? (
            <div className="px-2.5 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-medium flex items-center gap-1.5">
              <Sparkles className="w-3 h-3" />
              Frame-accurate cut (re-encodes)
            </div>
          ) : keyframesLoading ? (
            <div className="px-2.5 py-1 rounded-lg bg-[var(--bg-surface-elevated)] text-[var(--text-secondary)] text-[11px] font-medium flex items-center gap-1.5">
              <Loader2 className="w-3 h-3 animate-spin" />
              Finding keyframes…
            </div>
          ) : !videoStream ? (
            <div className="px-2.5 py-1 rounded-lg bg-[var(--bg-surface-elevated)] text-[var(--text-secondary)] text-[11px] font-medium">
              Audio stream cut
            </div>
          ) : (
            <div className="px-2.5 py-1 rounded-lg bg-cyan-500/12 border border-cyan-500/25 text-cyan-300 light:text-cyan-700 text-[11px] font-medium tabular-nums">
              Lossless cut starts at keyframe{" "}
              <span className="font-mono font-semibold">{fmtTime(actualKeyStart)}</span>
              {keyOffset > 0.05 && (
                <span className="opacity-75"> ({keyOffset.toFixed(2)}s earlier)</span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

interface TrimInspectorProps {
  state: TrimScreenState;
  onChange: (patch: Partial<TrimScreenState>) => void;
  outputDir: string;
  onChooseOutputDir: () => void;
  onResetOutputDir: () => void;
  onPickCoverImage: () => void;
  existingFiles: Set<string>;
  resolvedOverride?: {
    fullPath: string;
    finalStem: string;
    collisionAdjusted: boolean;
  } | null;
  encoders: string[];
  busy: boolean;
}

export const TrimInspector: React.FC<TrimInspectorProps> = ({
  state,
  onChange,
  outputDir,
  onChooseOutputDir,
  onResetOutputDir,
  onPickCoverImage,
  existingFiles,
  resolvedOverride,
  encoders,
  busy,
}) => {
  const {
    video,
    workingVideo,
    currentTime,
    startTime,
    endTime,
    multiCut,
    segments,
    activeSegmentId,
    exportMode,
    format,
    exact,
    cover,
    outputStem,
  } = state;
  const activeMedia = workingVideo ?? video;

  if (!activeMedia) {
    return (
      <div className="rounded-xl bg-[var(--bg-surface-elevated)]/40 border border-[var(--border-hairline)] p-4 text-center text-[12px] text-[var(--text-muted)]">
        Load a video in Trim to configure format, cut mode, and output name.
      </div>
    );
  }

  const duration = activeMedia.duration ?? 0;
  const segmentsList =
    segments.length > 0
      ? sortSegments(segments)
      : duration > 0
        ? [{ id: "default", start: startTime, end: endTime || duration, keep: true }]
        : [];
  const activeSegment = multiCut
    ? segmentsList.find((s) => s.id === activeSegmentId) ??
      segmentsList.find((s) => s.keep) ??
      segmentsList[0] ??
      null
    : null;
  const activeStart = activeSegment ? activeSegment.start : startTime;
  const keptSegments = multiCut ? getKeptSegments(segmentsList) : [];
  const totalKept = multiCut
    ? getTotalKeptDuration(segmentsList)
    : Math.max(0, endTime - startTime);
  const hasMultipleKept = multiCut && keptSegments.length >= 2;

  const problems = exact ? [] : copyProblems(activeMedia, format);
  const reencodeUnsupported = getReencodeUnsupportedReason(format, encoders);
  const actualKeyStart = findNearestKeyframeBefore(
    activeMedia.keyframes ?? [],
    activeStart,
  );
  const sourceFolder = video?.folder ?? activeMedia.folder;

  const handleAddSegment = () => {
    if (busy || duration <= 0.2) return;
    const res = addKeepSegment(segmentsList, currentTime, duration);
    if (!res) return;
    const nextActive = res.segments.find((s) => s.id === res.activeId);
    onChange({
      segments: res.segments,
      activeSegmentId: res.activeId,
      startTime: nextActive?.start ?? startTime,
      endTime: nextActive?.end ?? endTime,
      currentTime: nextActive?.start ?? currentTime,
    });
  };

  const handleReset = () => {
    if (busy || duration <= 0) return;
    const fresh = createInitialSegments(0, duration);
    onChange({
      segments: fresh,
      activeSegmentId: fresh[0]?.id ?? null,
      startTime: 0,
      endTime: duration,
    });
  };

  return (
    <div className="space-y-3">
      {/* Simple Cut Range vs Multi-Cut Segments Card */}
      {!multiCut ? (
        <div className="rounded-xl bg-[var(--bg-surface-elevated)]/50 border border-[var(--border-hairline)] p-2.5 space-y-1.5 text-[12px]">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Cut Range
          </div>
          <div className="flex justify-between tabular-nums">
            <span className="text-[var(--text-secondary)]">Start → End</span>
            <span className="font-mono text-[11px] text-[var(--text-primary)]">
              {fmtTime(startTime)} → {fmtTime(endTime)}
            </span>
          </div>
          <div className="flex justify-between tabular-nums">
            <span className="text-[var(--text-secondary)]">Duration</span>
            <span className="font-mono font-semibold text-[var(--text-primary)]">
              {fmtTime(Math.max(0, endTime - startTime))}
            </span>
          </div>
          <div className="flex justify-between tabular-nums">
            <span className="text-[var(--text-secondary)]">Actual cut start</span>
            <span className="font-mono text-[11px] text-[var(--accent)]">
              {exact
                ? `${fmtTime(startTime)} (exact)`
                : `${fmtTime(actualKeyStart)} (keyframe)`}
            </span>
          </div>
        </div>
      ) : (
        <div className="rounded-xl bg-[var(--bg-surface-elevated)]/50 border border-[var(--border-hairline)] p-2.5 space-y-2 text-[12px]">
          <div className="flex items-center justify-between gap-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-emerald-500" />
              Parts ({keptSegments.length} keep)
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={busy || duration <= 0.2}
                onClick={handleAddSegment}
                title="Add or split segment"
                className="h-6 px-2 rounded-md bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-45 border border-[var(--border-hairline)] text-[10.5px] font-medium text-[var(--text-primary)] flex items-center gap-1 ui-transition cursor-pointer disabled:cursor-not-allowed"
              >
                <Plus className="w-3 h-3 text-emerald-500" />
                Add
              </button>
              {(segmentsList.length > 1 || segmentsList.some((s) => !s.keep)) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleReset}
                  title="Reset all cuts"
                  className="h-6 px-1.5 rounded-md bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-45 border border-[var(--border-hairline)] text-[10.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] ui-transition cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          <div className="space-y-1 max-h-40 overflow-y-auto pr-0.5">
            {segmentsList.map((seg, idx) => {
              const isActive = activeSegment?.id === seg.id;
              const len = Math.max(0, seg.end - seg.start);
              return (
                <div
                  key={seg.id}
                  onClick={() =>
                    onChange({
                      activeSegmentId: seg.id,
                      startTime: seg.start,
                      endTime: seg.end,
                      currentTime: seg.start,
                    })
                  }
                  className={`px-2 py-1.5 rounded-lg border flex items-center justify-between gap-2 cursor-pointer ui-transition ${
                    isActive
                      ? seg.keep
                        ? "border-emerald-500 bg-emerald-500/12"
                        : "border-rose-500 bg-rose-500/12"
                      : "border-[var(--border-hairline)] bg-[var(--bg-surface)]/70 hover:bg-[var(--bg-surface-hover)]"
                  }`}
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
                        seg.keep
                          ? "bg-emerald-500 text-white"
                          : "bg-rose-500 text-white"
                      }`}
                    >
                      #{idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div
                        className={`font-mono text-[10.5px] tabular-nums truncate ${
                          seg.keep
                            ? "text-[var(--text-primary)]"
                            : "text-[var(--text-muted)] line-through"
                        }`}
                      >
                        {fmtShortTime(seg.start)} → {fmtShortTime(seg.end)}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)] tabular-nums">
                        {seg.keep ? "Keep" : "Cut out"} · {fmtTime(len)}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      onChange({
                        segments: segmentsList.map((s) =>
                          s.id === seg.id ? { ...s, keep: !s.keep } : s,
                        ),
                      });
                    }}
                    title={seg.keep ? "Cut out this part" : "Keep this part"}
                    className={`h-6 px-2 rounded-md border text-[10.5px] font-medium shrink-0 flex items-center gap-1 ui-transition cursor-pointer disabled:opacity-45 ${
                      seg.keep
                        ? "bg-[var(--bg-surface-elevated)] hover:bg-rose-500/15 hover:text-rose-500 hover:border-rose-500/40 border-[var(--border-hairline)] text-[var(--text-secondary)]"
                        : "bg-emerald-500/15 border-emerald-500/40 text-emerald-600 dark:text-emerald-300"
                    }`}
                  >
                    {seg.keep ? (
                      <>
                        <Trash2 className="w-2.5 h-2.5" />
                        Cut
                      </>
                    ) : (
                      <>
                        <RotateCcw className="w-2.5 h-2.5" />
                        Keep
                      </>
                    )}
                  </button>
                </div>
              );
            })}
          </div>

          <div className="pt-1 border-t border-[var(--border-hairline)] space-y-1 text-[11px]">
            <div className="flex justify-between tabular-nums">
              <span className="text-[var(--text-secondary)]">Total kept duration</span>
              <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-300">
                {fmtTime(totalKept)}
              </span>
            </div>
            <div className="flex justify-between tabular-nums">
              <span className="text-[var(--text-secondary)]">Active cut start</span>
              <span className="font-mono text-[11px] text-[var(--accent)]">
                {exact
                  ? `${fmtTime(activeStart)} (exact)`
                  : `${fmtTime(actualKeyStart)} (keyframe)`}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Multi-Segment Output Mode (when 2+ kept segments exist) */}
      {hasMultipleKept && (
        <div className="rounded-xl bg-[var(--bg-surface-elevated)]/50 border border-[var(--border-hairline)] p-2.5 space-y-1.5">
          <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Export {keptSegments.length} kept segments as
          </label>
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
            <button
              type="button"
              disabled={busy}
              onClick={() => onChange({ exportMode: "merge" })}
              className={`h-7 px-2 rounded-lg text-[11.5px] font-medium ui-transition cursor-pointer disabled:opacity-60 ${
                exportMode === "merge"
                  ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              Merge into one
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onChange({ exportMode: "separate" })}
              className={`h-7 px-2 rounded-lg text-[11.5px] font-medium ui-transition cursor-pointer disabled:opacity-60 ${
                exportMode === "separate"
                  ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              Separate files
            </button>
          </div>
          {exportMode === "separate" && (
            <div className="text-[10.5px] text-[var(--text-secondary)] leading-snug">
              Saves <span className="font-mono">{outputStem || "output"}_part1.{format}</span> through{" "}
              <span className="font-mono">_part{keptSegments.length}.{format}</span>.
            </div>
          )}
        </div>
      )}

      {/* Format & Cut Mode */}
      <div className="rounded-xl bg-[var(--bg-surface-elevated)]/50 border border-[var(--border-hairline)] p-2.5 space-y-2.5">
        <div className="space-y-1">
          <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Output format
          </label>
          <select
            disabled={busy}
            value={format}
            onChange={(e) => {
              const nextFmt = e.target.value as VideoFormat;
              const patch: Partial<TrimScreenState> = { format: nextFmt };
              if (getReencodeUnsupportedReason(nextFmt, encoders)) {
                patch.exact = false;
              }
              onChange(patch);
            }}
            className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] text-[12px] font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <option value="mkv">MKV (Default)</option>
            <option value="mp4">MP4</option>
            <option value="mov">MOV</option>
            <option value="webm">WebM</option>
          </select>
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Cut mode
          </label>
          <div className="grid grid-cols-1 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
            <button
              type="button"
              disabled={busy}
              onClick={() => onChange({ exact: false })}
              className={`h-7 px-2.5 rounded-lg text-[12px] font-medium text-left ui-transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                !exact
                  ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              Lossless copy (fast)
            </button>
            <button
              type="button"
              disabled={busy || Boolean(reencodeUnsupported)}
              title={reencodeUnsupported ?? "Re-encode around exact cut points"}
              onClick={() => onChange({ exact: true })}
              className={`h-7 px-2.5 rounded-lg text-[12px] font-medium text-left ui-transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                exact
                  ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              Frame-accurate (re-encode)
            </button>
          </div>
          {reencodeUnsupported && (
            <div className="text-[11px] text-[var(--warning)]">{reencodeUnsupported}</div>
          )}
        </div>
      </div>

      {problems.length > 0 && (
        <div className="rounded-xl bg-[var(--warning-soft)] border border-[var(--warning)]/30 p-2.5 flex items-start gap-2 text-[11px] text-[var(--warning)] font-medium">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            {problems.join(", ")} cannot be stream-copied into {format.toUpperCase()}.
            Choose MKV, or switch to Frame-accurate mode.
          </span>
        </div>
      )}

      <CoverImageCard
        cover={cover ?? null}
        format={format}
        busy={busy}
        onPickImage={onPickCoverImage}
        onChange={(nextCover) => onChange({ cover: nextCover })}
      />

      {/* Output Name + Path */}
      <OutputNameBar
        stem={outputStem}
        onChangeStem={(val) => onChange({ outputStem: val })}
        ext={format}
        sourceFolder={sourceFolder}
        customOutputDir={outputDir}
        onChooseFolder={onChooseOutputDir}
        onResetFolder={onResetOutputDir}
        existingFiles={existingFiles}
        resolvedOverride={resolvedOverride}
        label={
          hasMultipleKept && exportMode === "separate"
            ? "Base output name"
            : "Output name"
        }
        badgeText={
          hasMultipleKept && exportMode === "separate"
            ? `_part1…_part${keptSegments.length}`
            : undefined
        }
        disabled={busy}
      />
    </div>
  );
};
