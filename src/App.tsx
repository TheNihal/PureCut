import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Combine,
  Eraser,
  Loader2,
  Scissors,
  Upload,
  Wrench,
} from "lucide-react";
import { DIST_CHANNEL, SUPPORT_LINKS } from "./config/support";
import { ConvertInspector, ConvertView } from "./components/ConvertView";
import { FloatingSupportWidget } from "./components/FloatingSupportWidget";
import { InspectorPanel, SlimBottomBar } from "./components/InspectorPanel";
import { JoinInspector, JoinView } from "./components/JoinView";
import { MetadataRemoverView } from "./components/MetadataRemoverView";
import { LogDrawer, RenameSheet } from "./components/ProgressAndLog";
import { SettingsSheet } from "./components/SettingsSheet";
import { SetupScreen } from "./components/SetupScreen";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import {
  getToolsOutputExt,
  ToolsInspector,
  ToolsView,
} from "./components/ToolsView";
import { TrimInspector, TrimView } from "./components/TrimView";
import {
  DEFAULT_SETTINGS,
  FFMPEG_RELEASE_META,
  FULL_ENCODERS,
  INITIAL_LOGS,
  LIMITED_ENCODERS,
  MOCK_CONVERT_ITEMS,
  MOCK_EXISTING_FILES,
  MOCK_JOIN_MATCHING,
  MOCK_JOIN_MISMATCHED,
  MOCK_TRIM_VIDEO,
} from "./data/mockData";
import {
  AppSettings,
  ConvertItem,
  ConvertScreenState,
  CoverConfig,
  FfmpegInstallState,
  JobStatus,
  JoinScreenState,
  LogEntry,
  NavTab,
  OutputFormat,
  RecentFileEntry,
  ThemeMode,
  ToolsScreenState,
  TrimScreenState,
  VideoFormat,
} from "./types/video";
import {
  analyzeJoin,
  applyBatchPattern,
  copyProblems,
  createInitialSegments,
  firstStream,
  fmtTime,
  getImageEncoderUnsupportedReason,
  getKeptSegments,
  getReencodeUnsupportedReason,
  getTotalKeptDuration,
  isImageMedia,
  resolveOutputPath,
  validateWindowsFilename,
} from "./utils/media";
import {
  AppUpdateState,
  downloadSignedUpdate,
  INITIAL_UPDATE_STATE,
  installDownloadedUpdateAndRelaunch,
  runUpdateCheck,
  shouldRunDailyUpdateCheck,
  TauriUpdateHandle,
} from "./utils/updater";
import {
  CoverInputPayload,
  InstallProgressPayload,
  isTauriRuntime,
  JobLogPayload,
  JobProgressPayload,
  mapSourceLabel,
  openExternalUrl,
  pickFfmpegExeDialog,
  pickImageFileDialog,
  pickMediaFilesDialog,
  pickOutputFolderDialog,
  pickSingleMediaFileDialog,
  ProbedMediaPayload,
  StartupPayload,
  StoreLicenseStatus,
  tauriBuildTrimProxy,
  tauriCancelFfmpegInstall,
  tauriCancelJobs,
  tauriClearTrimPrep,
  tauriConvertFileSrc,
  tauriDetectFfmpeg,
  tauriExtractJoinThumbnails,
  tauriGetStoreLicenseStatus,
  tauriInstallFfmpeg,
  tauriOpenLosslessCut,
  tauriPrepareTrim,
  tauriProbeFiles,
  tauriPurchaseMsStoreLicense,
  tauriRenameOutput,
  tauriResolveOutputPaths,
  tauriSaveFrame,
  tauriSaveSettings,
  tauriSelectManualFfmpeg,
  tauriSetWindowTheme,
  tauriShowInFolder,
  tauriStartAudioTool,
  tauriStartCoverTool,
  tauriStartCompress,
  tauriStartConvert,
  tauriStartGif,
  tauriStartImageConvert,
  tauriStartJoin,
  tauriStartTrimSegments,
  tauriStartupInit,
  toMediaInfo,
  TrimErrorEvent,
  TrimKeyframesEvent,
  TrimPreviewEvent,
  TrimReadyEvent,
  TrimStatusEvent,
  TrimThumbnailsEvent,
  TrimWaveformEvent,
} from "./utils/tauriBridge";

const INSPECTOR_STORAGE_KEY = "videotool.inspectorOpen";
const SIDEBAR_STORAGE_KEY = "videotool.sidebarOpen";

function nowStamp(): string {
  return new Date().toTimeString().slice(0, 8);
}

function readStoredBool(key: string, fallback = true): boolean {
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val === "true";
  } catch {
    return fallback;
  }
}

function toCoverPayload(cover: CoverConfig | null): CoverInputPayload | null {
  if (!cover) return null;
  return {
    imagePath: cover.imagePath,
    mode: cover.mode,
    durationSec: cover.durationSec,
  };
}

function parseVideoFormat(val: string | undefined, fallback: VideoFormat): VideoFormat {
  return val === "mkv" || val === "mp4" || val === "mov" || val === "webm"
    ? val
    : fallback;
}

function parseOutputFormat(val: string | undefined, fallback: OutputFormat): OutputFormat {
  return val === "mkv" || val === "mp4" || val === "mov" || val === "webm" || val === "mp3"
    ? val
    : fallback;
}

const MOCK_WAVEFORM_PEAKS = Array.from({ length: 80 }, (_, i) =>
  Number((0.2 + 0.6 * Math.abs(Math.sin(i * 0.35))).toFixed(2)),
);

const IDLE_INSTALL: FfmpegInstallState = {
  phase: "idle",
  downloadedBytes: 0,
  totalBytes: FFMPEG_RELEASE_META.downloadSizeBytes,
  percent: 0,
};

const EMPTY_TRIM_STATE: TrimScreenState = {
  video: null,
  workingVideo: null,
  workingRaw: null,
  previewUrl: null,
  previewMode: null,
  prepStatus: null,
  keyframesLoading: false,
  thumbnails: [],
  waveform: [],
  showWaveform: true,
  playbackSpeed: 1,
  currentTime: 0,
  startTime: 0,
  endTime: 0,
  multiCut: false,
  segments: [],
  activeSegmentId: null,
  exportMode: "merge",
  skipCutParts: true,
  format: "mkv",
  exact: false,
  outputStem: "",
  cover: null,
};

const MOCK_INITIAL_TRIM_STATE: TrimScreenState = {
  video: MOCK_TRIM_VIDEO,
  workingVideo: MOCK_TRIM_VIDEO,
  workingRaw: null,
  previewUrl: null,
  previewMode: null,
  prepStatus: null,
  keyframesLoading: false,
  thumbnails: [],
  waveform: MOCK_WAVEFORM_PEAKS,
  showWaveform: true,
  playbackSpeed: 1,
  currentTime: 42.5,
  startTime: 42.5,
  endTime: 145.0,
  multiCut: false,
  segments: [
    { id: "mock-seg-1", start: 42.5, end: 145.0, keep: true },
  ],
  activeSegmentId: "mock-seg-1",
  exportMode: "merge",
  skipCutParts: true,
  format: "mkv",
  exact: false,
  outputStem: `${MOCK_TRIM_VIDEO.stem}_trimmed`,
  cover: null,
};

const EMPTY_JOIN_STATE: JoinScreenState = {
  clips: [],
  presetMode: "matching",
  format: "mkv",
  outputStem: "joined",
};

const INITIAL_JOIN_STATE: JoinScreenState = {
  clips: MOCK_JOIN_MATCHING,
  presetMode: "matching",
  format: "mkv",
  outputStem: `${MOCK_JOIN_MATCHING[0].stem}_joined`,
};

const EMPTY_TOOLS_STATE: ToolsScreenState = {
  video: null,
  subMode: "compress",
  compressPreset: "balanced",
  targetSizeMb: 25,
  maxHeight: 0,
  allowUpscale: false,
  compressFormat: "mp4",
  gifStart: 0,
  gifEnd: 5,
  gifFps: 15,
  gifWidth: 480,
  audioAction: "extract",
  audioExtractFormat: "mp3",
  cover: null,
  outputStem: "",
};

const MOCK_INITIAL_TOOLS_STATE: ToolsScreenState = {
  ...EMPTY_TOOLS_STATE,
  video: MOCK_TRIM_VIDEO,
  gifEnd: 6,
  outputStem: `${MOCK_TRIM_VIDEO.stem}_compressed`,
};

export function App() {
  const inTauri = isTauriRuntime();

  const [activeTab, setActiveTab] = useState<NavTab>("trim");
  const [startupLoading, setStartupLoading] = useState<boolean>(inTauri);
  const [settings, setSettings] = useState<AppSettings>(() =>
    inTauri
      ? {
          ffmpegPath: "",
          ffmpegVersion: "",
          ffmpegSource: null,
          ffprobeFound: false,
          losslessCutPath: null,
          encoders: [],
          defaultOutputDir: "",
          theme: "light",
          reduceMotion: false,
          autoCheckUpdates: true,
          autoDownloadUpdates: false,
          lastUpdateCheckMs: 0,
        }
      : DEFAULT_SETTINGS,
  );
  const [ffprobePath, setFfprobePath] = useState<string>("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsFocusSection, setSettingsFocusSection] = useState<"support" | null>(null);
  const [metadataBusy, setMetadataBusy] = useState(false);
  const [updateState, setUpdateState] = useState<AppUpdateState>(INITIAL_UPDATE_STATE);
  const [storeLicense, setStoreLicense] = useState<StoreLicenseStatus | null>(null);
  const [storeError, setStoreError] = useState<string | null>(null);
  const [storeBusy, setStoreBusy] = useState(false);
  const pendingUpdateRef = useRef<TauriUpdateHandle | null>(null);
  const autoInstallQueuedRef = useRef(false);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const [ffmpegError, setFfmpegError] = useState<string | null>(null);

  // Responsive breakpoints for 3-pane layout
  const [winWidth, setWinWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1160,
  );
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    readStoredBool(SIDEBAR_STORAGE_KEY, true),
  );
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(() =>
    readStoredBool(INSPECTOR_STORAGE_KEY, true),
  );
  const [overlayInspectorOpen, setOverlayInspectorOpen] = useState(false);

  // Automatic FFmpeg Setup state
  const [installState, setInstallState] = useState<FfmpegInstallState>(IDLE_INSTALL);
  const installTimerRef = useRef<number | null>(null);

  // Per-session output folder override (empty = same as source / settings default)
  const [outputDir, setOutputDir] = useState("");
  const [existingFiles, setExistingFiles] = useState<Set<string>>(() =>
    inTauri ? new Set<string>() : new Set(MOCK_EXISTING_FILES),
  );
  const [resolvedConvertMap, setResolvedConvertMap] = useState<
    Record<string, { fullPath: string; finalStem: string; collisionAdjusted: boolean }>
  >({});
  const [resolvedTrimPath, setResolvedTrimPath] = useState<{
    fullPath: string;
    finalStem: string;
    collisionAdjusted: boolean;
  } | null>(null);
  const [resolvedJoinPath, setResolvedJoinPath] = useState<{
    fullPath: string;
    finalStem: string;
    collisionAdjusted: boolean;
  } | null>(null);
  const [resolvedToolsPath, setResolvedToolsPath] = useState<{
    fullPath: string;
    finalStem: string;
    collisionAdjusted: boolean;
  } | null>(null);

  // Recent files across sessions (persisted to settings.json)
  const [recentFiles, setRecentFiles] = useState<RecentFileEntry[]>([]);

  // Persistent per-screen states
  const [trimState, setTrimState] = useState<TrimScreenState>(() =>
    inTauri ? EMPTY_TRIM_STATE : MOCK_INITIAL_TRIM_STATE,
  );
  const [trimTimeError, setTrimTimeError] = useState<string | null>(null);
  const trimGenRef = useRef<number>(0);

  const [convertState, setConvertState] = useState<ConvertScreenState>(() => ({
    mode: "media",
    items: inTauri ? [] : MOCK_CONVERT_ITEMS,
    focusedId: inTauri ? null : (MOCK_CONVERT_ITEMS[0]?.id ?? null),
    format: "mkv",
    imageFormat: "png",
    imageQuality: "balanced",
    keepMetadata: false,
    reencode: false,
    pattern: "{name}_{n}",
    cover: null,
  }));
  const convertStateRef = useRef(convertState);
  convertStateRef.current = convertState;
  const [joinState, setJoinState] = useState<JoinScreenState>(() =>
    inTauri ? EMPTY_JOIN_STATE : INITIAL_JOIN_STATE,
  );
  const [toolsState, setToolsState] = useState<ToolsScreenState>(() =>
    inTauri ? EMPTY_TOOLS_STATE : MOCK_INITIAL_TOOLS_STATE,
  );
  const [joinConfirmOpen, setJoinConfirmOpen] = useState(false);

  // Job, Rename modal & Log drawer states
  const [job, setJob] = useState<JobStatus>({
    state: "idle",
    label: "Ready",
    progress: 0,
  });
  const [renameOpen, setRenameOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>(() => (inTauri ? [] : INITIAL_LOGS));
  const [draggingOver, setDraggingOver] = useState(false);

  const timerRef = useRef<number | null>(null);

  const ffmpegReady = Boolean(settings.ffmpegPath && settings.ffprobeFound);
  const busy = job.state === "running";
  const sidebarCollapsed = winWidth < 1100;
  const inspectorOverlayMode = winWidth < 960;
  const effectiveInspectorOpen =
    ffmpegReady && (inspectorOverlayMode ? overlayInspectorOpen : inspectorOpen);

  const appendLog = useCallback((level: LogEntry["level"], text: string) => {
    setLogs((prev) =>
      [
        ...prev,
        {
          id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          time: nowStamp(),
          level,
          text,
        },
      ].slice(-500),
    );
  }, []);

  const persistSnapshotRef = useRef({
    settings,
    inspectorOpen,
    trimFormat: trimState.format,
    convertFormat: convertState.format,
    joinFormat: joinState.format,
    toolsFormat: toolsState.compressFormat,
    recentFiles,
  });
  persistSnapshotRef.current = {
    settings,
    inspectorOpen,
    trimFormat: trimState.format,
    convertFormat: convertState.format,
    joinFormat: joinState.format,
    toolsFormat: toolsState.compressFormat,
    recentFiles,
  };

  const persistSettings = useCallback(
    (
      nextSettings: AppSettings,
      nextInspectorOpen: boolean,
      overrides?: Partial<{
        lastTrimFormat: VideoFormat;
        lastConvertFormat: OutputFormat;
        lastJoinFormat: VideoFormat;
        lastToolsFormat: "mp4" | "mkv";
        recentFiles: RecentFileEntry[];
      }>,
    ) => {
      if (!inTauri) return;
      const cur = persistSnapshotRef.current;
      void tauriSaveSettings({
        ffmpegPath: nextSettings.ffmpegPath || null,
        ffmpegSource: nextSettings.ffmpegSource,
        defaultOutputDir: nextSettings.defaultOutputDir,
        theme: nextSettings.theme,
        reduceMotion: nextSettings.reduceMotion,
        inspectorOpen: nextInspectorOpen,
        lastTrimFormat: overrides?.lastTrimFormat ?? cur.trimFormat,
        lastConvertFormat: overrides?.lastConvertFormat ?? cur.convertFormat,
        lastJoinFormat: overrides?.lastJoinFormat ?? cur.joinFormat,
        lastToolsFormat: overrides?.lastToolsFormat ?? cur.toolsFormat,
        recentFiles: overrides?.recentFiles ?? cur.recentFiles,
        autoCheckUpdates: nextSettings.autoCheckUpdates ?? true,
        autoDownloadUpdates: nextSettings.autoDownloadUpdates ?? false,
        lastUpdateCheckMs: nextSettings.lastUpdateCheckMs ?? 0,
      }).catch((err) => {
        appendLog("warn", `Could not save settings: ${String(err)}`);
      });
    },
    [inTauri, appendLog],
  );

  const recordRecentFiles = useCallback(
    (entries: Array<{ path: string; fileName: string }>, tool: NavTab) => {
      if (!inTauri || entries.length === 0) return;
      setRecentFiles((prev) => {
        const now = Date.now();
        const incoming: RecentFileEntry[] = entries.map((e) => ({
          path: e.path,
          fileName: e.fileName,
          tool,
          timestampMs: now,
        }));
        const seen = new Set(incoming.map((e) => e.path.toLowerCase()));
        const next = [
          ...incoming,
          ...prev.filter((p) => !seen.has(p.path.toLowerCase())),
        ].slice(0, 10);
        const cur = persistSnapshotRef.current;
        persistSettings(cur.settings, cur.inspectorOpen, { recentFiles: next });
        return next;
      });
    },
    [inTauri, persistSettings],
  );

  const applyStartupPayload = useCallback(
    (payload: StartupPayload) => {
      const ff = payload.ffmpeg;
      setFfprobePath(ff?.ffprobePath ?? "");
      setOutputDir(payload.settings.defaultOutputDir || "");
      setInspectorOpen(payload.settings.inspectorOpen);
      setRecentFiles(payload.settings.recentFiles || []);
      setTrimState((prev) => ({
        ...prev,
        format: parseVideoFormat(payload.settings.lastTrimFormat, prev.format),
      }));
      setConvertState((prev) => ({
        ...prev,
        format: parseOutputFormat(payload.settings.lastConvertFormat, prev.format),
      }));
      setJoinState((prev) => ({
        ...prev,
        format: parseVideoFormat(payload.settings.lastJoinFormat, prev.format),
      }));
      setToolsState((prev) => ({
        ...prev,
        compressFormat: payload.settings.lastToolsFormat === "mkv" ? "mkv" : "mp4",
      }));
      setSettings({
        ffmpegPath: ff?.ffmpegPath ?? "",
        ffmpegVersion: ff?.version ?? "",
        ffmpegSource: mapSourceLabel(ff?.source ?? payload.settings.ffmpegSource),
        ffprobeFound: Boolean(ff),
        losslessCutPath: payload.losslessCutPath,
        encoders: ff?.encoders ?? [],
        defaultOutputDir: payload.settings.defaultOutputDir || "",
        theme: payload.settings.theme || "light",
        reduceMotion: Boolean(payload.settings.reduceMotion),
        autoCheckUpdates: payload.settings.autoCheckUpdates ?? true,
        autoDownloadUpdates: Boolean(payload.settings.autoDownloadUpdates),
        lastUpdateCheckMs: payload.settings.lastUpdateCheckMs ?? 0,
      });
      if (ff) {
        appendLog(
          "info",
          `FFmpeg ready [${ff.source}]: ${ff.ffmpegPath} (v${ff.version}, ${ff.encoders.length} encoders)`,
        );
      } else {
        appendLog(
          "warn",
          "No valid FFmpeg + ffprobe pair detected automatically. Setup required.",
        );
      }
    },
    [appendLog],
  );

  // Startup initialization
  useEffect(() => {
    if (!inTauri) return;
    let active = true;

    void tauriStartupInit()
      .then((payload) => {
        if (!active) return;
        applyStartupPayload(payload);
      })
      .catch((err) => {
        if (!active) return;
        appendLog("error", `Startup detection failed: ${String(err)}`);
      })
      .finally(() => {
        if (active) setStartupLoading(false);
      });

    return () => {
      active = false;
    };
  }, [inTauri, applyStartupPayload, appendLog]);

  const jobEtaRef = useRef<{
    startedAt: number;
    smoothedRate: number | null;
    lastProgress: number;
  } | null>(null);

  const computeJobEta = (state: JobStatus["state"], progress: number): string | undefined => {
    if (state !== "running" || progress < 0 || progress >= 100) {
      jobEtaRef.current = null;
      return undefined;
    }
    const now = performance.now();
    const prev = jobEtaRef.current;
    if (!prev || progress === 0 || progress < prev.lastProgress) {
      jobEtaRef.current = { startedAt: now, smoothedRate: null, lastProgress: progress };
      return progress > 0 ? "Estimating…" : undefined;
    }
    const elapsedSec = (now - prev.startedAt) / 1000;
    if (progress < 2 || elapsedSec < 1.5) {
      prev.lastProgress = progress;
      return "Estimating…";
    }
    const instantRate = progress / elapsedSec;
    const smoothedRate =
      prev.smoothedRate === null
        ? instantRate
        : 0.35 * instantRate + 0.65 * prev.smoothedRate;
    prev.smoothedRate = smoothedRate;
    prev.lastProgress = progress;
    if (smoothedRate <= 0) return "Estimating…";
    const remainingSec = Math.max(0, Math.round((100 - progress) / smoothedRate));
    if (remainingSec < 60) return `~${remainingSec}s left`;
    const mins = Math.floor(remainingSec / 60);
    const secs = remainingSec % 60;
    if (mins < 60) return `~${mins}m ${secs}s left`;
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `~${hrs}h ${remMins}m left`;
  };

  // Listen to backend job progress, logs, FFmpeg install, and Trim prep events
  useEffect(() => {
    if (!inTauri) return;
    const unlisteners: Array<() => void> = [];

    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      unlisteners.push(
        await listen<JobProgressPayload>("job-progress", (e) => {
          const p = e.payload;
          setJob({
            state: p.state,
            label: p.label,
            progress: p.progress,
            etaText: computeJobEta(p.state, p.progress),
            outputPath: p.outputPath,
            outputCount: p.outputCount,
            errorMessage: p.errorMessage,
          });
        }),
      );
      unlisteners.push(
        await listen<JobLogPayload>("job-log", (e) => {
          appendLog(e.payload.level as LogEntry["level"], e.payload.text);
        }),
      );
      unlisteners.push(
        await listen<InstallProgressPayload>("ffmpeg-install-progress", (e) => {
          const p = e.payload;
          const phase = p.phase;
          if (phase === "done") return;
          setInstallState((prev) => ({
            ...prev,
            phase,
            downloadedBytes: p.downloadedBytes,
            totalBytes:
              p.totalBytes > 0
                ? p.totalBytes
                : FFMPEG_RELEASE_META.downloadSizeBytes,
            percent: p.percent,
          }));
        }),
      );

      // Trim background preparation events
      unlisteners.push(
        await listen<TrimStatusEvent>("trim-prep-status", (e) => {
          if (e.payload.generation !== trimGenRef.current) return;
          setTrimState((prev) => ({ ...prev, prepStatus: e.payload.status }));
        }),
      );
      unlisteners.push(
        await listen<TrimReadyEvent>("trim-ready", (e) => {
          if (e.payload.generation !== trimGenRef.current) return;
          const orig = toMediaInfo(e.payload.original);
          const work = toMediaInfo(e.payload.working);
          const dur = work.duration ?? 0;
          const initSegs = createInitialSegments(0, dur);
          setTrimTimeError(null);
          setTrimState((prev) => ({
            ...prev,
            video: orig,
            workingVideo: work,
            workingRaw: e.payload.working,
            prepStatus: "Loading preview…",
            keyframesLoading: true,
            thumbnails: [],
            waveform: [],
            currentTime: 0,
            startTime: 0,
            endTime: dur,
            multiCut: false,
            segments: initSegs,
            activeSegmentId: initSegs[0]?.id ?? null,
            exportMode: "merge",
            skipCutParts: true,
            outputStem: `${orig.stem}_trimmed`,
          }));
          recordRecentFiles(
            [{ path: orig.path, fileName: orig.fileName }],
            "trim",
          );
          appendLog(
            "info",
            `Loaded for Trim: ${orig.fileName}${orig.needsRemux ? " (remuxed losslessly to temp MKV)" : ""}`,
          );
        }),
      );
      unlisteners.push(
        await listen<TrimWaveformEvent>("trim-waveform", (e) => {
          if (e.payload.generation !== trimGenRef.current) return;
          setTrimState((prev) => ({
            ...prev,
            waveform: e.payload.peaks,
          }));
        }),
      );
      unlisteners.push(
        await listen<TrimKeyframesEvent>("trim-keyframes", (e) => {
          if (e.payload.generation !== trimGenRef.current) return;
          setTrimState((prev) => ({
            ...prev,
            keyframesLoading: false,
            workingVideo: prev.workingVideo
              ? { ...prev.workingVideo, keyframes: e.payload.keyframes }
              : null,
          }));
          appendLog(
            "info",
            `Indexed ${e.payload.keyframes.length} keyframes for Trim.`,
          );
        }),
      );
      unlisteners.push(
        await listen<TrimThumbnailsEvent>("trim-thumbnails", (e) => {
          if (e.payload.generation !== trimGenRef.current) return;
          setTrimState((prev) => ({
            ...prev,
            thumbnails: e.payload.thumbnails,
          }));
        }),
      );
      unlisteners.push(
        await listen<TrimPreviewEvent>("trim-preview-ready", (e) => {
          if (e.payload.generation !== trimGenRef.current) return;
          void tauriConvertFileSrc(e.payload.previewPath).then((url) => {
            if (e.payload.generation !== trimGenRef.current) return;
            setTrimState((prev) => ({
              ...prev,
              previewUrl: url,
              previewMode: e.payload.mode,
              prepStatus: null,
            }));
          });
        }),
      );
      unlisteners.push(
        await listen<TrimErrorEvent>("trim-prep-error", (e) => {
          if (e.payload.generation !== trimGenRef.current) return;
          setTrimState((prev) => ({ ...prev, prepStatus: null }));
          appendLog("error", `Trim load error: ${e.payload.message}`);
        }),
      );
    })();

    return () => {
      for (const u of unlisteners) u();
    };
  }, [inTauri, appendLog, recordRecentFiles]);

  const loadTrimFile = useCallback(
    async (filePath: string) => {
      if (!inTauri) {
        setTrimState(MOCK_INITIAL_TRIM_STATE);
        setTrimTimeError(null);
        return;
      }
      if (!settings.ffmpegPath || !ffprobePath) {
        appendLog("warn", "FFmpeg is not ready yet.");
        return;
      }
      setTrimTimeError(null);
      setTrimState({
        ...EMPTY_TRIM_STATE,
        format: trimState.format,
        exact: trimState.exact,
        showWaveform: trimState.showWaveform,
        playbackSpeed: trimState.playbackSpeed,
        cover: trimState.cover,
        prepStatus: "Preparing video…",
      });
      try {
        const gen = await tauriPrepareTrim({
          ffmpegPath: settings.ffmpegPath,
          ffprobePath,
          encoders: settings.encoders,
          filePath,
        });
        trimGenRef.current = gen;
      } catch (err) {
        setTrimState((prev) => ({ ...prev, prepStatus: null }));
        appendLog("error", `Could not load video: ${String(err)}`);
      }
    },
    [
      inTauri,
      settings.ffmpegPath,
      settings.encoders,
      ffprobePath,
      trimState.format,
      trimState.exact,
      trimState.showWaveform,
      trimState.playbackSpeed,
      trimState.cover,
      appendLog,
    ],
  );

  const handleTrimProxyFallback = useCallback(async () => {
    if (!inTauri || !trimState.workingRaw || !settings.ffmpegPath) return;
    const gen = trimGenRef.current;
    setTrimState((prev) => ({
      ...prev,
      prepStatus: "Building H.264 preview proxy…",
    }));
    try {
      const proxyPath = await tauriBuildTrimProxy({
        ffmpegPath: settings.ffmpegPath,
        encoders: settings.encoders,
        working: trimState.workingRaw as ProbedMediaPayload,
      });
      if (gen !== trimGenRef.current) return;
      const url = await tauriConvertFileSrc(proxyPath);
      if (gen !== trimGenRef.current) return;
      setTrimState((prev) => ({
        ...prev,
        previewUrl: url,
        previewMode: "proxy",
        prepStatus: null,
      }));
      appendLog("info", "Built low-res H.264 preview proxy (exports still use original/lossless source).");
    } catch (err) {
      if (gen !== trimGenRef.current) return;
      setTrimState((prev) => ({ ...prev, prepStatus: null }));
      appendLog("warn", `Preview proxy failed: ${String(err)}. You can still type times and export.`);
    }
  }, [inTauri, trimState.workingRaw, settings.ffmpegPath, settings.encoders, appendLog]);

  const addConvertPaths = useCallback(
    async (paths: string[]) => {
      if (!inTauri) {
        if (convertStateRef.current.mode === "image") {
          const mockImg: ConvertItem = {
            id: "mock-img-1",
            outputStem: "cover_converted",
            selected: false,
            media: {
              id: "mock-img-m1",
              path: "F:\\Images\\cover.jpg",
              fileName: "cover.jpg",
              stem: "cover",
              ext: "jpg",
              folder: "F:\\Images",
              duration: null,
              startTime: 0,
              sizeBytes: 1_250_000,
              needsRemux: true,
              previewColor: "from-slate-800 to-slate-900",
              streams: [
                {
                  codecType: "video",
                  codecName: "mjpeg",
                  width: 1920,
                  height: 1080,
                  pixFmt: "yuvj420p",
                },
              ],
            },
          };
          setConvertState((prev) => ({
            ...prev,
            items: [mockImg],
            focusedId: mockImg.id,
          }));
          appendLog("info", "[Preview] Loaded sample image into Convert.");
          return;
        }
        setConvertState((prev) => ({
          ...prev,
          items: MOCK_CONVERT_ITEMS,
          focusedId: MOCK_CONVERT_ITEMS[0]?.id ?? null,
        }));
        appendLog("info", "[Preview] Loaded sample media files into Convert.");
        return;
      }
      if (!paths.length) return;
      if (!ffprobePath) {
        appendLog("warn", "FFprobe is not ready yet.");
        return;
      }
      try {
        const res = await tauriProbeFiles(ffprobePath, paths);
        for (const msg of res.skipped) {
          appendLog("warn", msg);
        }
        if (res.probed.length > 0) {
          const allNew: ConvertItem[] = res.probed.map((p) => {
            const media = toMediaInfo(p);
            return {
              id: media.id,
              media,
              outputStem: `${media.stem}_converted`,
              selected: false,
            };
          });
          const cur = convertStateRef.current;
          const targetMode =
            cur.items.length === 0
              ? isImageMedia(allNew[0].media)
                ? "image"
                : "media"
              : cur.mode;
          const matching = allNew.filter(
            (i) => (isImageMedia(i.media) ? "image" : "media") === targetMode,
          );
          const rejectedCount = allNew.length - matching.length;
          if (rejectedCount > 0) {
            appendLog(
              "warn",
              `Skipped ${rejectedCount} ${targetMode === "image" ? "video/audio" : "image"} file(s) — Convert cannot mix videos and images in one batch. Clear the queue or switch modes.`,
            );
          }
          if (matching.length === 0) {
            return;
          }
          setConvertState((prev) => ({
            ...prev,
            mode: prev.items.length === 0 ? targetMode : prev.mode,
            items: [...prev.items, ...matching],
            focusedId: prev.focusedId ?? matching[0].id,
          }));
          recordRecentFiles(
            matching.map((i) => ({ path: i.media.path, fileName: i.media.fileName })),
            "convert",
          );
          if (activeTab !== "convert") {
            setActiveTab("convert");
          }
          appendLog(
            "info",
            `Added ${matching.length} ${targetMode === "image" ? "image" : "file"}(s) to Convert queue.`,
          );
        }
      } catch (err) {
        appendLog("error", `Failed to inspect dropped files: ${String(err)}`);
      }
    },
    [inTauri, ffprobePath, activeTab, appendLog, recordRecentFiles],
  );

  const addJoinPaths = useCallback(
    async (paths: string[]) => {
      if (!paths.length) return;
      if (!inTauri) {
        setJoinState(INITIAL_JOIN_STATE);
        return;
      }
      if (!ffprobePath) {
        appendLog("warn", "FFprobe is not ready yet.");
        return;
      }
      try {
        const res = await tauriProbeFiles(ffprobePath, paths);
        for (const msg of res.skipped) {
          appendLog("warn", msg);
        }
        if (res.probed.length > 0) {
          const newClips = res.probed.map((p) => toMediaInfo(p));
          setJoinState((prev) => {
            const combined = [...prev.clips, ...newClips];
            const shouldSeedStem =
              prev.clips.length === 0 || !prev.outputStem || prev.outputStem === "joined";
            return {
              ...prev,
              clips: combined,
              outputStem: shouldSeedStem
                ? `${combined[0].stem}_joined`
                : prev.outputStem,
            };
          });
          recordRecentFiles(
            newClips.map((c) => ({ path: c.path, fileName: c.fileName })),
            "join",
          );
          appendLog("info", `Added ${newClips.length} clip(s) to Join list.`);

          if (settings.ffmpegPath) {
            void tauriExtractJoinThumbnails(
              settings.ffmpegPath,
              newClips.map((c) => ({ path: c.path, duration: c.duration })),
            )
              .then((thumbs) => {
                if (Object.keys(thumbs).length === 0) return;
                setJoinState((prev) => ({
                  ...prev,
                  clips: prev.clips.map((c) =>
                    thumbs[c.path] ? { ...c, thumbnail: thumbs[c.path] } : c,
                  ),
                }));
              })
              .catch((err) => {
                appendLog(
                  "warn",
                  `Could not load Join thumbnails (clips still added): ${String(err)}`,
                );
              });
          }
        }
      } catch (err) {
        appendLog("error", `Failed to inspect clips for Join: ${String(err)}`);
      }
    },
    [inTauri, ffprobePath, settings.ffmpegPath, appendLog, recordRecentFiles],
  );

  const loadToolsFile = useCallback(
    async (filePath: string) => {
      if (!inTauri) {
        setToolsState((prev) => ({
          ...prev,
          video: MOCK_TRIM_VIDEO,
          gifStart: 0,
          gifEnd: 6,
          outputStem: `${MOCK_TRIM_VIDEO.stem}_compressed`,
        }));
        return;
      }
      if (!ffprobePath) {
        appendLog("warn", "FFprobe is not ready yet.");
        return;
      }
      try {
        const res = await tauriProbeFiles(ffprobePath, [filePath]);
        for (const msg of res.skipped) {
          appendLog("warn", msg);
        }
        if (res.probed.length > 0) {
          const media = toMediaInfo(res.probed[0]);
          const suffix =
            toolsState.subMode === "gif"
              ? "_clip"
              : toolsState.subMode === "cover"
                ? "_thumbnail"
                : toolsState.subMode === "audio"
                  ? toolsState.audioAction === "remove"
                    ? "_muted"
                    : "_audio"
                  : "_compressed";
          const origMb = media.sizeBytes / (1024 * 1024);
          const smartTargetMb =
            origMb > 0 ? Math.max(1, Math.min(25, Math.floor(origMb * 0.6))) : 10;
          setToolsState((prev) => ({
            ...prev,
            video: media,
            targetSizeMb: smartTargetMb,
            gifStart: 0,
            gifEnd: Math.min(10, Math.max(1, media.duration ?? 5)),
            outputStem: `${media.stem}${suffix}`,
          }));
          recordRecentFiles(
            [{ path: media.path, fileName: media.fileName }],
            "tools",
          );
          appendLog("info", `Loaded into Tools: ${media.fileName}`);
        }
      } catch (err) {
        appendLog("error", `Could not inspect file for Tools: ${String(err)}`);
      }
    },
    [inTauri, ffprobePath, toolsState.subMode, toolsState.audioAction, appendLog, recordRecentFiles],
  );

  const handleOpenRecent = useCallback(
    (entry: RecentFileEntry) => {
      if (busy) return;
      if (activeTab === "trim") {
        void loadTrimFile(entry.path);
      } else if (activeTab === "join") {
        void addJoinPaths([entry.path]);
      } else if (activeTab === "tools") {
        void loadToolsFile(entry.path);
      } else if (activeTab === "metadata") {
        window.dispatchEvent(
          new CustomEvent("purecut-metadata-drop", { detail: [entry.path] }),
        );
      } else {
        void addConvertPaths([entry.path]);
      }
    },
    [busy, activeTab, loadTrimFile, addJoinPaths, loadToolsFile, addConvertPaths],
  );

  // Native Tauri drag-and-drop listener (routes based on active tab)
  useEffect(() => {
    if (!inTauri) return;
    let unlisten: (() => void) | undefined;
    void (async () => {
      const { getCurrentWebviewWindow } = await import(
        "@tauri-apps/api/webviewWindow"
      );
      const win = getCurrentWebviewWindow();
      unlisten = await win.onDragDropEvent((event) => {
        if (!ffmpegReady || busy) {
          setDraggingOver(false);
          return;
        }
        const kind = event.payload.type;
        if (kind === "enter" || kind === "over") {
          setDraggingOver(true);
        } else if (kind === "leave") {
          setDraggingOver(false);
        } else if (kind === "drop") {
          setDraggingOver(false);
          const dropped = event.payload.paths;
          if (!dropped.length) return;
          if (activeTab === "trim") {
            void loadTrimFile(dropped[0]);
          } else if (activeTab === "join") {
            void addJoinPaths(dropped);
          } else if (activeTab === "metadata") {
            window.dispatchEvent(
              new CustomEvent("purecut-metadata-drop", { detail: dropped }),
            );
          } else if (activeTab === "tools") {
            void loadToolsFile(dropped[0]);
          } else {
            void addConvertPaths(dropped);
          }
        }
      });
    })();
    return () => {
      if (unlisten) unlisten();
    };
  }, [inTauri, ffmpegReady, busy, activeTab, loadTrimFile, addConvertPaths, addJoinPaths, loadToolsFile]);

  // Resolve real disk output paths for Convert
  useEffect(() => {
    if (!inTauri || convertState.items.length === 0) {
      setResolvedConvertMap({});
      return;
    }
    let cancelled = false;
    const ext =
      convertState.mode === "image" ? convertState.imageFormat : convertState.format;
    const reqs = convertState.items.map((item) => ({
      folder: outputDir || item.media.folder,
      stem: item.outputStem || "output",
      ext,
    }));
    void tauriResolveOutputPaths(reqs)
      .then((res) => {
        if (cancelled) return;
        const map: Record<
          string,
          { fullPath: string; finalStem: string; collisionAdjusted: boolean }
        > = {};
        convertState.items.forEach((item, idx) => {
          if (res[idx]) map[item.id] = res[idx];
        });
        setResolvedConvertMap(map);
      })
      .catch((err) => {
        if (!cancelled) {
          appendLog(
            "warn",
            `Could not resolve Convert output path(s); shown name may differ on export: ${String(err)}`,
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    inTauri,
    convertState.items,
    convertState.mode,
    convertState.format,
    convertState.imageFormat,
    outputDir,
    appendLog,
  ]);

  // Resolve real disk output path for Trim
  useEffect(() => {
    const activeMedia = trimState.workingVideo ?? trimState.video;
    if (!inTauri || !activeMedia) {
      setResolvedTrimPath(null);
      return;
    }
    let cancelled = false;
    const folder = outputDir || trimState.video?.folder || activeMedia.folder;
    const kept = trimState.multiCut ? getKeptSegments(trimState.segments) : [];
    const stemBase = trimState.outputStem || "output";
    const resolvedStem =
      trimState.multiCut && kept.length >= 2 && trimState.exportMode === "separate"
        ? `${stemBase}_part1`
        : stemBase;
    void tauriResolveOutputPaths([
      {
        folder,
        stem: resolvedStem,
        ext: trimState.format,
      },
    ])
      .then((res) => {
        if (!cancelled && res[0]) setResolvedTrimPath(res[0]);
      })
      .catch((err) => {
        if (!cancelled) {
          appendLog(
            "warn",
            `Could not resolve Trim output path; shown name may differ on export: ${String(err)}`,
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    inTauri,
    trimState.video,
    trimState.workingVideo,
    trimState.outputStem,
    trimState.format,
    trimState.multiCut,
    trimState.segments,
    trimState.exportMode,
    outputDir,
    appendLog,
  ]);

  // Resolve real disk output path for Join
  useEffect(() => {
    const firstClip = joinState.clips[0];
    if (!inTauri || !firstClip) {
      setResolvedJoinPath(null);
      return;
    }
    let cancelled = false;
    const folder = outputDir || firstClip.folder;
    void tauriResolveOutputPaths([
      {
        folder,
        stem: joinState.outputStem || "joined",
        ext: joinState.format,
      },
    ])
      .then((res) => {
        if (!cancelled && res[0]) setResolvedJoinPath(res[0]);
      })
      .catch((err) => {
        if (!cancelled) {
          appendLog(
            "warn",
            `Could not resolve Join output path; shown name may differ on export: ${String(err)}`,
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [inTauri, joinState.clips, joinState.outputStem, joinState.format, outputDir, appendLog]);

  // Resolve real disk output path for Tools
  useEffect(() => {
    const video = toolsState.video;
    if (!inTauri || !video) {
      setResolvedToolsPath(null);
      return;
    }
    let cancelled = false;
    const folder = outputDir || video.folder;
    const ext = getToolsOutputExt(toolsState);
    void tauriResolveOutputPaths([
      {
        folder,
        stem: toolsState.outputStem || "output",
        ext,
      },
    ])
      .then((res) => {
        if (!cancelled && res[0]) setResolvedToolsPath(res[0]);
      })
      .catch((err) => {
        if (!cancelled) {
          appendLog(
            "warn",
            `Could not resolve Tools output path; shown name may differ on export: ${String(err)}`,
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    inTauri,
    toolsState.video,
    toolsState.outputStem,
    toolsState.subMode,
    toolsState.compressFormat,
    toolsState.audioAction,
    toolsState.audioExtractFormat,
    outputDir,
    appendLog,
  ]);

  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth;
      setWinWidth(w);
      if (w >= 960) {
        setOverlayInspectorOpen(false);
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const toggleSidebar = useCallback(() => {
    if (!ffmpegReady) return;
    setSidebarOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage error
      }
      return next;
    });
  }, [ffmpegReady]);

  const toggleInspector = useCallback(() => {
    if (!ffmpegReady) return;
    if (window.innerWidth < 960) {
      setOverlayInspectorOpen((o) => !o);
    } else {
      setInspectorOpen((prev) => {
        const next = !prev;
        try {
          localStorage.setItem(INSPECTOR_STORAGE_KEY, String(next));
        } catch {
          // Ignore storage error
        }
        persistSettings(settings, next);
        return next;
      });
    }
  }, [ffmpegReady, persistSettings, settings]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        Boolean(target?.isContentEditable);
      if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === "?") {
        e.preventDefault();
        setShortcutHelpOpen((open) => !open);
        return;
      }
      if (shortcutHelpOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          setShortcutHelpOpen(false);
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "i" || e.key === "I")) {
        e.preventDefault();
        toggleInspector();
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "b" || e.key === "B")) {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleInspector, toggleSidebar, shortcutHelpOpen]);

  useEffect(() => {
    if (inTauri) {
      void tauriSetWindowTheme(settings.theme).catch(() => {});
    }

    const root = document.documentElement;
    const apply = (isLight: boolean) => {
      root.classList.toggle("light", isLight);
      root.classList.toggle("dark", !isLight);
    };

    if (settings.theme === "light") {
      apply(true);
      return;
    }
    if (settings.theme === "dark") {
      apply(false);
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    apply(mq.matches);
    const handler = (e: MediaQueryListEvent) => apply(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, [inTauri, settings.theme]);

  useEffect(() => {
    document.documentElement.classList.toggle("reduced-motion", settings.reduceMotion);
  }, [settings.reduceMotion]);

  const stopTimer = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const stopInstallTimer = () => {
    if (installTimerRef.current !== null) {
      window.clearInterval(installTimerRef.current);
      installTimerRef.current = null;
    }
  };

  const startFfmpegInstall = async () => {
    if (inTauri) {
      appendLog(
        "info",
        `Downloading FFmpeg from ${FFMPEG_RELEASE_META.zipUrl} (HTTPS + SHA-256)...`,
      );
      setInstallState({
        phase: "fetching_checksum",
        downloadedBytes: 0,
        totalBytes: FFMPEG_RELEASE_META.downloadSizeBytes,
        percent: 2,
      });
      try {
        const payload = await tauriInstallFfmpeg();
        setInstallState(IDLE_INSTALL);
        applyStartupPayload(payload);
        appendLog(
          "success",
          "FFmpeg installed, verified, and activated (no restart required).",
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes("cancelled")) {
          setInstallState({
            phase: "cancelled",
            downloadedBytes: 0,
            totalBytes: FFMPEG_RELEASE_META.downloadSizeBytes,
            percent: 0,
            errorTitle: "Download cancelled",
            errorDetail: "Partial download files were removed.",
          });
          appendLog("warn", "FFmpeg download cancelled by user; cleaned up partial files.");
        } else {
          setInstallState({
            phase: "error",
            downloadedBytes: 0,
            totalBytes: FFMPEG_RELEASE_META.downloadSizeBytes,
            percent: 0,
            errorTitle: "FFmpeg installation failed",
            errorDetail: msg,
          });
          appendLog("error", msg);
        }
      }
      return;
    }

    stopInstallTimer();
    setInstallState({
      phase: "fetching_checksum",
      downloadedBytes: 0,
      totalBytes: FFMPEG_RELEASE_META.downloadSizeBytes,
      percent: 4,
    });
    let step = 0;
    installTimerRef.current = window.setInterval(() => {
      step += 1;
      if (step >= 2 && step <= 11) {
        const pct = Math.min(82, (step - 1) * 8);
        setInstallState({
          phase: "downloading",
          downloadedBytes: Math.round(
            (FFMPEG_RELEASE_META.downloadSizeBytes * pct) / 100,
          ),
          totalBytes: FFMPEG_RELEASE_META.downloadSizeBytes,
          percent: pct,
        });
      } else if (step === 12) {
        setInstallState((prev) => ({
          ...prev,
          phase: "verifying",
          downloadedBytes: FFMPEG_RELEASE_META.downloadSizeBytes,
          percent: 88,
        }));
      } else if (step === 13) {
        setInstallState((prev) => ({ ...prev, phase: "extracting", percent: 94 }));
      } else if (step === 14) {
        setInstallState((prev) => ({ ...prev, phase: "validating", percent: 98 }));
      } else if (step >= 15) {
        stopInstallTimer();
        setInstallState(IDLE_INSTALL);
        setSettings((prev) => ({
          ...prev,
          ffmpegPath: DEFAULT_SETTINGS.ffmpegPath,
          ffmpegVersion: "9.1-essentials_build-www.gyan.dev",
          ffmpegSource: "Downloaded by PureCut (gyan.dev)",
          ffprobeFound: true,
          encoders: FULL_ENCODERS,
        }));
      }
    }, 180);
  };

  const cancelFfmpegInstall = () => {
    if (inTauri) {
      void tauriCancelFfmpegInstall();
      return;
    }
    stopInstallTimer();
    setInstallState({
      phase: "cancelled",
      downloadedBytes: 0,
      totalBytes: FFMPEG_RELEASE_META.downloadSizeBytes,
      percent: 0,
      errorTitle: "Download cancelled",
      errorDetail: "Removed partial download files.",
    });
  };

  const handleChooseManualFfmpeg = async () => {
    setFfmpegError(null);
    if (!inTauri) {
      setSettings({
        ...DEFAULT_SETTINGS,
        ffmpegPath: "C:\\ffmpeg\\bin\\ffmpeg.exe",
        ffmpegSource: "Chosen manually",
        ffmpegVersion: "9.1",
      });
      setInstallState(IDLE_INSTALL);
      return;
    }
    try {
      const picked = await pickFfmpegExeDialog();
      if (!picked) return;
      const payload = await tauriSelectManualFfmpeg(picked);
      setInstallState(IDLE_INSTALL);
      applyStartupPayload(payload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFfmpegError(msg);
      appendLog("error", msg);
    }
  };

  const handleDetectAgain = async () => {
    setFfmpegError(null);
    if (!inTauri) {
      setSettings((prev) => ({
        ...prev,
        ffmpegPath:
          "C:\\Program Files\\Scoop\\apps\\ffmpeg\\current\\bin\\ffmpeg.exe",
        ffmpegVersion: "9.1",
        ffmpegSource: "Scoop",
        ffprobeFound: true,
        encoders: FULL_ENCODERS,
      }));
      return;
    }
    try {
      const payload = await tauriDetectFfmpeg(true);
      applyStartupPayload(payload);
      if (!payload.ffmpeg) {
        setFfmpegError("No valid ffmpeg.exe + ffprobe.exe pair was found.");
      }
    } catch (err) {
      setFfmpegError(err instanceof Error ? err.message : String(err));
    }
  };

  const simulateInstallError = (kind: "checksum" | "offline" | "disk_full") => {
    stopInstallTimer();
    if (kind === "checksum") {
      setInstallState({
        phase: "error",
        downloadedBytes: 0,
        totalBytes: FFMPEG_RELEASE_META.downloadSizeBytes,
        percent: 0,
        errorTitle: "SHA-256 checksum mismatch",
        errorDetail:
          "Downloaded zip did not match the published gyan.dev SHA-256 hash. The downloaded file was deleted for safety.",
      });
    } else if (kind === "offline") {
      setInstallState({
        phase: "error",
        downloadedBytes: 0,
        totalBytes: FFMPEG_RELEASE_META.downloadSizeBytes,
        percent: 0,
        errorTitle: "No internet connection",
        errorDetail:
          "Could not reach gyan.dev over HTTPS. Check your connection and retry, or choose an existing FFmpeg manually.",
      });
    } else {
      setInstallState({
        phase: "error",
        downloadedBytes: 0,
        totalBytes: FFMPEG_RELEASE_META.downloadSizeBytes,
        percent: 0,
        errorTitle: "Not enough disk space",
        errorDetail:
          "Insufficient free space in %LOCALAPPDATA% to extract FFmpeg. Partial files were removed.",
      });
    }
  };

  const runMockExport = (label: string, cmdPreview: string, outputPath: string) => {
    stopTimer();
    appendLog("cmd", `> ffmpeg ${cmdPreview}`);
    setJob({ state: "running", label, progress: 0 });
    let pct = 0;
    timerRef.current = window.setInterval(() => {
      pct += 14;
      if (pct >= 100) {
        stopTimer();
        setJob({
          state: "success",
          label: "Preview only — no file created",
          progress: 100,
        });
        appendLog(
          "warn",
          `[Preview only] No file was created. Download the desktop app to export: ${outputPath}`,
        );
      } else {
        setJob((prev) => ({ ...prev, progress: pct }));
      }
    }, 180);
  };

  const handleCancelJob = () => {
    if (inTauri) {
      void tauriCancelJobs();
      return;
    }
    stopTimer();
    setJob({ state: "cancelled", label: "Cancelled", progress: 0 });
    appendLog("warn", "FFmpeg process killed by user; removed partial output file.");
  };

  const updateAppSettings = useCallback(
    (patch: Partial<AppSettings>) => {
      setSettings((prev) => {
        const next = { ...prev, ...patch };
        persistSettings(next, inspectorOpen);
        return next;
      });
    },
    [inspectorOpen, persistSettings],
  );

  const anyProcessingBusy =
    busy ||
    Boolean(trimState.prepStatus) ||
    metadataBusy ||
    (installState.phase !== "idle" &&
      installState.phase !== "error" &&
      installState.phase !== "cancelled");

  const anyProcessingBusyRef = useRef(anyProcessingBusy);
  anyProcessingBusyRef.current = anyProcessingBusy;

  const startUpdateDownload = useCallback(
    async (handle: TauriUpdateHandle, installWhenDone: boolean) => {
      setUpdateState((prev) => ({
        ...prev,
        status: "downloading",
        downloadPercent: 0,
        error: null,
      }));
      try {
        await downloadSignedUpdate({
          handle,
          onProgress: (pct) =>
            setUpdateState((prev) => ({ ...prev, downloadPercent: pct })),
        });
        if (installWhenDone) {
          if (anyProcessingBusyRef.current) {
            autoInstallQueuedRef.current = true;
            setUpdateState((prev) => ({ ...prev, status: "waiting_for_job" }));
            appendLog(
              "info",
              "Update downloaded; waiting for active processing job to finish before restarting.",
            );
            return;
          }
          await installDownloadedUpdateAndRelaunch(handle);
        } else {
          setUpdateState((prev) => ({
            ...prev,
            status: "ready",
            downloadPercent: 100,
          }));
        }
      } catch (err) {
        autoInstallQueuedRef.current = false;
        setUpdateState((prev) => ({
          ...prev,
          status: "error",
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    },
    [appendLog],
  );

  const performUpdateCheck = useCallback(
    async (silent: boolean) => {
      if (DIST_CHANNEL !== "github" || !inTauri) return;
      const result = await runUpdateCheck({
        silent,
        onState: (patch) => setUpdateState((prev) => ({ ...prev, ...patch })),
        onUpdateHandle: (h) => {
          pendingUpdateRef.current = h;
        },
        onCheckedAt: (ms) => updateAppSettings({ lastUpdateCheckMs: ms }),
      });

      if (result.state.availableVersion) {
        appendLog(
          "info",
          `PureCut update v${result.state.availableVersion} is available.`,
        );
        if (
          silent &&
          result.handle &&
          persistSnapshotRef.current.settings.autoDownloadUpdates
        ) {
          void startUpdateDownload(result.handle, false);
        }
      }
    },
    [appendLog, inTauri, startUpdateDownload, updateAppSettings],
  );

  const handleUpdateAction = useCallback(async () => {
    if (DIST_CHANNEL !== "github" || !inTauri) return;
    if (updateState.isPortable || !updateState.pubkeyConfigured) {
      await openExternalUrl(
        updateState.releaseUrl || SUPPORT_LINKS.githubReleases,
      );
      return;
    }
    const handle = pendingUpdateRef.current;
    if (!handle) {
      void performUpdateCheck(false);
      return;
    }
    if (updateState.status === "ready" || updateState.status === "waiting_for_job") {
      if (anyProcessingBusyRef.current) {
        autoInstallQueuedRef.current = true;
        setUpdateState((prev) => ({ ...prev, status: "waiting_for_job" }));
        return;
      }
      await installDownloadedUpdateAndRelaunch(handle);
      return;
    }
    if (updateState.status === "available") {
      await startUpdateDownload(handle, true);
    }
  }, [
    inTauri,
    performUpdateCheck,
    startUpdateDownload,
    updateState.isPortable,
    updateState.pubkeyConfigured,
    updateState.releaseUrl,
    updateState.status,
  ]);

  useEffect(() => {
    if (
      DIST_CHANNEL !== "github" ||
      !autoInstallQueuedRef.current ||
      anyProcessingBusy ||
      updateState.status !== "waiting_for_job" ||
      !pendingUpdateRef.current
    ) {
      return;
    }
    autoInstallQueuedRef.current = false;
    void installDownloadedUpdateAndRelaunch(pendingUpdateRef.current);
  }, [anyProcessingBusy, updateState.status]);

  useEffect(() => {
    if (DIST_CHANNEL !== "msstore" || !inTauri) return;
    void tauriGetStoreLicenseStatus()
      .then(setStoreLicense)
      .catch(() => {});
  }, [inTauri]);

  const handleRefreshStoreLicense = useCallback(async () => {
    if (DIST_CHANNEL !== "msstore" || !inTauri || storeBusy) return;
    setStoreBusy(true);
    setStoreError(null);
    try {
      const refreshed = await tauriGetStoreLicenseStatus();
      setStoreLicense(refreshed);
    } catch (e) {
      setStoreError(e instanceof Error ? e.message : String(e));
    } finally {
      setStoreBusy(false);
    }
  }, [inTauri, storeBusy]);

  const handlePurchaseStore = useCallback(async () => {
    if (DIST_CHANNEL !== "msstore" || storeBusy) return;
    setStoreBusy(true);
    setStoreError(null);
    try {
      if (inTauri) {
        try {
          const res = await tauriPurchaseMsStoreLicense();
          if (res === "purchased" || res === "already_owned") {
            const refreshed = await tauriGetStoreLicenseStatus().catch(() => null);
            if (refreshed) setStoreLicense(refreshed);
            return;
          }
          if (res === "cancelled") {
            setStoreError("Purchase cancelled. Buy Full Version anytime to unlock.");
            return;
          }
        } catch {
          // Fallback to Microsoft Store PDP link when unpacked or dialog unavailable
        }
      }
      if (SUPPORT_LINKS.msStoreProduct) {
        void openExternalUrl(SUPPORT_LINKS.msStoreProduct);
      }
    } finally {
      setStoreBusy(false);
    }
  }, [inTauri, storeBusy]);

  useEffect(() => {
    if (DIST_CHANNEL !== "github" || !inTauri || startupLoading) return;
    const autoCheck = settings.autoCheckUpdates !== false;
    if (shouldRunDailyUpdateCheck(autoCheck, settings.lastUpdateCheckMs)) {
      const timer = window.setTimeout(() => {
        void performUpdateCheck(true);
      }, 2500);
      return () => window.clearTimeout(timer);
    }
    const interval = window.setInterval(() => {
      const cur = persistSnapshotRef.current.settings;
      if (
        shouldRunDailyUpdateCheck(
          cur.autoCheckUpdates !== false,
          cur.lastUpdateCheckMs,
        )
      ) {
        void performUpdateCheck(true);
      }
    }, 60 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [
    inTauri,
    performUpdateCheck,
    settings.autoCheckUpdates,
    settings.lastUpdateCheckMs,
    startupLoading,
  ]);

  const cycleTheme = () => {
    const order: ThemeMode[] = ["dark", "light", "system"];
    const next = order[(order.indexOf(settings.theme) + 1) % order.length];
    updateAppSettings({ theme: next });
  };

  const handleChooseOutputDir = async () => {
    if (!inTauri) {
      const demoDir = "F:\\Exports";
      setOutputDir((prev) => (prev ? "" : demoDir));
      return;
    }
    const picked = await pickOutputFolderDialog();
    if (picked) {
      setOutputDir(picked);
      updateAppSettings({ defaultOutputDir: picked });
      appendLog("info", `Save folder set to: ${picked}`);
    }
  };

  const handleResetOutputDir = () => {
    setOutputDir("");
    if (inTauri) {
      updateAppSettings({ defaultOutputDir: "" });
    }
  };

  const handleBrowseTrimVideo = async () => {
    if (!inTauri) {
      await loadTrimFile("");
      return;
    }
    const picked = await pickSingleMediaFileDialog();
    if (picked) {
      await loadTrimFile(picked);
    }
  };

  const handleBrowseToolsVideo = async () => {
    if (!inTauri) {
      await loadToolsFile("");
      return;
    }
    const picked = await pickSingleMediaFileDialog();
    if (picked) {
      await loadToolsFile(picked);
    }
  };

  const handlePickCoverImage = async (target: "trim" | "convert" | "tools") => {
    if (!inTauri) {
      const mockCover: CoverConfig = {
        imagePath: "C:\\Images\\cover.png",
        imagePreviewUrl: null,
        mode: "attach",
        durationSec: 1.5,
      };
      if (target === "trim") {
        setTrimState((prev) => ({
          ...prev,
          cover: prev.cover
            ? {
                ...prev.cover,
                imagePath: mockCover.imagePath,
                imagePreviewUrl: mockCover.imagePreviewUrl,
              }
            : mockCover,
        }));
      } else if (target === "tools") {
        setToolsState((prev) => ({
          ...prev,
          cover: prev.cover
            ? {
                ...prev.cover,
                imagePath: mockCover.imagePath,
                imagePreviewUrl: mockCover.imagePreviewUrl,
              }
            : mockCover,
        }));
      } else {
        setConvertState((prev) => ({
          ...prev,
          cover: prev.cover
            ? {
                ...prev.cover,
                imagePath: mockCover.imagePath,
                imagePreviewUrl: mockCover.imagePreviewUrl,
              }
            : mockCover,
        }));
      }
      return;
    }
    const picked = await pickImageFileDialog();
    if (!picked) return;
    const imagePreviewUrl = await tauriConvertFileSrc(picked).catch(() => null);
    if (target === "trim") {
      setTrimState((prev) => ({
        ...prev,
        cover: {
          imagePath: picked,
          imagePreviewUrl,
          mode: prev.cover?.mode ?? "attach",
          durationSec: prev.cover?.durationSec ?? 1.5,
        },
      }));
    } else if (target === "tools") {
      setToolsState((prev) => ({
        ...prev,
        cover: {
          imagePath: picked,
          imagePreviewUrl,
          mode: prev.cover?.mode ?? "attach",
          durationSec: prev.cover?.durationSec ?? 1.5,
        },
      }));
    } else {
      setConvertState((prev) => ({
        ...prev,
        cover: {
          imagePath: picked,
          imagePreviewUrl,
          mode: prev.cover?.mode ?? "attach",
          durationSec: prev.cover?.durationSec ?? 1.5,
        },
      }));
    }
  };

  const handleSaveTrimFrame = async (timestamp: number) => {
    const active = trimState.video ?? trimState.workingVideo;
    if (!active || busy) return;
    const stem = `${active.stem}_frame_${Math.max(0, Math.round(timestamp * 1000))}`;
    if (!inTauri) {
      const out = resolveOutputPath(
        outputDir || active.folder,
        stem,
        "png",
        existingFiles,
      ).fullPath;
      runMockExport("Saving frame…", `-ss ${timestamp.toFixed(3)} -i "${active.path}" -frames:v 1 "${out}"`, out);
      return;
    }
    if (!settings.ffmpegPath) return;
    try {
      const savedPath = await tauriSaveFrame({
        ffmpegPath: settings.ffmpegPath,
        inputPath: trimState.video?.path ?? active.path,
        timestamp,
        outputStem: stem,
        outputDir,
      });
      setJob({
        state: "success",
        label: "Frame saved",
        progress: 100,
        outputPath: savedPath,
        outputCount: 1,
      });
      appendLog("success", `Saved PNG frame: ${savedPath}`);
    } catch (err) {
      appendLog("error", `Could not save frame: ${String(err)}`);
    }
  };

  const handleBrowseConvertFiles = async () => {
    if (!inTauri) {
      await addConvertPaths([]);
      return;
    }
    const files = await pickMediaFilesDialog();
    if (files.length > 0) {
      await addConvertPaths(files);
    }
  };

  const handleBrowseJoinClips = async () => {
    if (!inTauri) {
      await addJoinPaths([]);
      return;
    }
    const files = await pickMediaFilesDialog();
    if (files.length > 0) {
      await addJoinPaths(files);
    }
  };

  const startRealJoinExport = (allowReencode: boolean) => {
    const { clips, format, outputStem } = joinState;
    setJob({
      state: "running",
      label: allowReencode
        ? `Re-encoding & joining ${clips.length} clips…`
        : `Joining ${clips.length} clips…`,
      progress: 0,
    });
    void tauriStartJoin({
      ffmpegPath: settings.ffmpegPath,
      ffprobePath,
      encoders: settings.encoders,
      inputPaths: clips.map((c) => c.path),
      ext: format,
      allowReencode,
      outputStem: outputStem || "joined",
      outputDir,
    }).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      setJob({
        state: "error",
        label: "Failed",
        progress: 0,
        errorMessage: msg,
      });
      appendLog("error", msg);
    });
  };

  const handleOpenLosslessCut = async () => {
    if (!settings.losslessCutPath) return;
    if (!inTauri) {
      appendLog(
        "info",
        `[Preview] Would open LosslessCut: ${settings.losslessCutPath}`,
      );
      return;
    }
    try {
      await tauriOpenLosslessCut(
        settings.losslessCutPath,
        trimState.video?.path ?? null,
      );
      appendLog("info", "Opened video in LosslessCut.");
    } catch (err) {
      appendLog("error", `Failed to open LosslessCut: ${String(err)}`);
    }
  };

  const handleShowInFolder = async (path: string) => {
    if (!inTauri) {
      appendLog("info", `[Preview] Would reveal in Explorer: ${path}`);
      return;
    }
    try {
      await tauriShowInFolder(path);
    } catch (err) {
      appendLog("error", `Could not open folder: ${String(err)}`);
    }
  };

  const handleRenameOutput = async (oldPath: string, newStem: string) => {
    if (!inTauri) {
      const idx = Math.max(oldPath.lastIndexOf("\\"), oldPath.lastIndexOf("/"));
      const folder = idx >= 0 ? oldPath.slice(0, idx) : "";
      const fileName = idx >= 0 ? oldPath.slice(idx + 1) : oldPath;
      const dot = fileName.lastIndexOf(".");
      const ext = dot > 0 ? fileName.slice(dot + 1) : "mkv";
      const resolved = resolveOutputPath(folder, newStem, ext, existingFiles);
      setExistingFiles((prev) => {
        const next = new Set(prev);
        next.delete(oldPath.toLowerCase());
        next.add(resolved.fullPath.toLowerCase());
        return next;
      });
      setJob((prev) => ({ ...prev, outputPath: resolved.fullPath }));
      appendLog("success", `Renamed output to: ${resolved.fullPath}`);
      return;
    }

    const newPath = await tauriRenameOutput(oldPath, newStem);
    setJob((prev) => ({ ...prev, outputPath: newPath }));
    appendLog("success", `Renamed output to: ${newPath}`);
  };

  const exportConfig = (() => {
    if (activeTab === "metadata") {
      return {
        title: "Metadata Remover",
        summary: "Batch · Light / Deep clean",
        label: "Clean Metadata",
        icon: <Eraser className="w-4 h-4" />,
        disabled: true,
        disabledReason: "Use Clean in the Metadata Remover workspace",
        onExport: () => {},
      };
    }
    if (activeTab === "trim") {
      const {
        video,
        workingVideo,
        workingRaw,
        startTime,
        endTime,
        multiCut,
        segments,
        exportMode,
        format,
        exact,
        outputStem,
      } = trimState;
      const activeMedia = workingVideo ?? video;
      if (!activeMedia) {
        return {
          title: "Trim Export",
          summary: "No video loaded",
          label: "Export Trim",
          icon: <Scissors className="w-4 h-4" />,
          disabled: true,
          disabledReason: "Load a video first",
          onExport: () => {},
        };
      }
      const keptSegments = multiCut
        ? getKeptSegments(segments)
        : endTime > startTime
          ? [{ id: "single", start: startTime, end: endTime, keep: true }]
          : [];
      const totalKept = multiCut
        ? getTotalKeptDuration(segments)
        : Math.max(0, endTime - startTime);
      const isMulti = multiCut && keptSegments.length >= 2;
      const problems = exact ? [] : copyProblems(activeMedia, format);
      const reencodeUnsupported = getReencodeUnsupportedReason(format, settings.encoders);
      const nameError = validateWindowsFilename(outputStem);
      const targetFolder = outputDir || video?.folder || activeMedia.folder;
      const stemPreview =
        isMulti && exportMode === "separate"
          ? `${outputStem || "output"}_part1`
          : outputStem || "output";
      const resolved =
        resolvedTrimPath ??
        resolveOutputPath(targetFolder, stemPreview, format, existingFiles);
      const segmentError =
        keptSegments.length === 0 ? "Keep at least one segment to export" : null;
      const disabled =
        problems.length > 0 ||
        Boolean(exact && reencodeUnsupported) ||
        Boolean(nameError) ||
        Boolean(trimTimeError) ||
        Boolean(segmentError) ||
        (inTauri && !workingRaw);
      const modeSummary = isMulti
        ? `${keptSegments.length} segments (${exportMode === "merge" ? "Merged" : "Separate"})`
        : exact
          ? "Frame-accurate"
          : "Lossless";
      return {
        title: "Trim Export",
        summary: `${format.toUpperCase()} · ${modeSummary} · ${fmtTime(totalKept)}`,
        label: isMulti
          ? exportMode === "merge"
            ? `Merge ${keptSegments.length} Parts`
            : `Export ${keptSegments.length} Parts`
          : "Export Trim",
        icon: <Scissors className="w-4 h-4" />,
        disabled,
        disabledReason:
          segmentError || problems[0] || nameError || trimTimeError || undefined,
        onExport: () => {
          if (inTauri && workingRaw && video) {
            setJob({
              state: "running",
              label: isMulti
                ? exportMode === "merge"
                  ? `Merging ${keptSegments.length} segments…`
                  : `Exporting ${keptSegments.length} parts…`
                : "Trimming…",
              progress: 0,
            });
            void tauriStartTrimSegments({
              ffmpegPath: settings.ffmpegPath,
              encoders: settings.encoders,
              originalPath: video.path,
              working: workingRaw as ProbedMediaPayload,
              segments: keptSegments.map((s) => ({ start: s.start, end: s.end })),
              merge: exportMode === "merge",
              ext: format,
              exact,
              outputStem,
              outputDir,
              cover: toCoverPayload(trimState.cover),
            }).catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              setJob({
                state: "error",
                label: "Failed",
                progress: 0,
                errorMessage: msg,
              });
              appendLog("error", msg);
            });
            return;
          }

          const first = keptSegments[0] ?? { start: startTime, end: endTime };
          const dur = (first.end - first.start).toFixed(3);
          const args = isMulti
            ? `-f concat -safe 0 -i list.txt -c copy "${resolved.fullPath}"`
            : exact
              ? `-ss ${first.start.toFixed(3)} -i "${activeMedia.path}" -t ${dur} -vf scale=trunc(iw/2)*2:trunc(ih/2)*2 -c:v libx264 "${resolved.fullPath}"`
              : `-ss ${first.start.toFixed(3)} -i "${activeMedia.path}" -t ${dur} -map 0 -c copy -avoid_negative_ts make_zero "${resolved.fullPath}"`;
          runMockExport(
            isMulti
              ? `Trimming ${keptSegments.length} segments (${format.toUpperCase()})`
              : `Trimming (${format.toUpperCase()})`,
            args,
            resolved.fullPath,
          );
        },
      };
    }

    if (activeTab === "convert") {
      const {
        mode,
        items,
        format,
        imageFormat,
        imageQuality,
        keepMetadata,
        reencode,
      } = convertState;
      if (mode === "image") {
        const imageUnsupported = getImageEncoderUnsupportedReason(
          imageFormat,
          settings.encoders,
        );
        const taken = new Set<string>(existingFiles);
        const validImages = items.filter((item) => {
          const hasVisual = Boolean(firstStream(item.media, "video"));
          const nameErr = validateWindowsFilename(item.outputStem);
          const folder = outputDir || item.media.folder;
          const res =
            resolvedConvertMap[item.id] ??
            resolveOutputPath(folder, item.outputStem || "output", imageFormat, taken);
          taken.add(res.fullPath.toLowerCase());
          return hasVisual && !nameErr;
        });
        return {
          title: "Convert Inspector",
          summary: `${validImages.length}/${items.length} ready · ${imageFormat.toUpperCase()}`,
          label:
            validImages.length > 0
              ? `Convert ${validImages.length} image${validImages.length > 1 ? "s" : ""}`
              : "Convert Images",
          icon: <ArrowLeftRight className="w-4 h-4" />,
          disabled: validImages.length === 0 || Boolean(imageUnsupported),
          disabledReason:
            imageUnsupported ||
            (items.length === 0
              ? "Add images first"
              : "Fix invalid filenames to convert"),
          onExport: () => {
            if (inTauri) {
              setJob({ state: "running", label: "Converting images…", progress: 0 });
              void tauriStartImageConvert({
                ffmpegPath: settings.ffmpegPath,
                ffprobePath,
                encoders: settings.encoders,
                items: validImages.map((item) => ({
                  inputPath: item.media.path,
                  outputStem: item.outputStem,
                  outputDir,
                })),
                ext: imageFormat,
                quality: imageQuality,
                keepMetadata,
              }).catch((err) => {
                const msg = err instanceof Error ? err.message : String(err);
                setJob({
                  state: "error",
                  label: "Failed",
                  progress: 0,
                  errorMessage: msg,
                });
                appendLog("error", msg);
              });
              return;
            }
            const first = validImages[0];
            if (!first) return;
            const folder = outputDir || first.media.folder;
            const out = resolveOutputPath(
              folder,
              first.outputStem || "output",
              imageFormat,
              existingFiles,
            ).fullPath;
            runMockExport(
              `Converting ${validImages.length} image(s)`,
              `-i "${first.media.path}" -frames:v 1 -update 1 "${out}"`,
              out,
            );
          },
        };
      }

      const reencodeUnsupported = getReencodeUnsupportedReason(format, settings.encoders);
      const effectiveReencode = reencode && !reencodeUnsupported;
      const taken = new Set<string>(existingFiles);
      const validItems = items.filter((item) => {
        const a = firstStream(item.media, "audio");
        const problems = effectiveReencode ? [] : copyProblems(item.media, format);
        const noAudioForMp3 = format === "mp3" && !a;
        const nameErr = validateWindowsFilename(item.outputStem);
        const folder = outputDir || item.media.folder;
        const res =
          resolvedConvertMap[item.id] ??
          resolveOutputPath(folder, item.outputStem || "output", format, taken);
        taken.add(res.fullPath.toLowerCase());
        return problems.length === 0 && !noAudioForMp3 && !nameErr;
      });
      return {
        title: "Convert Inspector",
        summary: `${validItems.length}/${items.length} ready · ${format.toUpperCase()} (${effectiveReencode ? "Re-encode" : "Lossless"})`,
        label:
          validItems.length > 0
            ? `Convert ${validItems.length} file${validItems.length > 1 ? "s" : ""}`
            : "Convert",
        icon: <ArrowLeftRight className="w-4 h-4" />,
        disabled: validItems.length === 0,
        disabledReason:
          items.length === 0
            ? "Add files first"
            : "No convertible files with current settings",
        onExport: () => {
          if (inTauri) {
            setJob({ state: "running", label: "Starting Convert…", progress: 0 });
            void tauriStartConvert({
              ffmpegPath: settings.ffmpegPath,
              ffprobePath,
              encoders: settings.encoders,
              items: validItems.map((item) => ({
                inputPath: item.media.path,
                outputStem: item.outputStem,
                outputDir,
              })),
              ext: format,
              reencode: effectiveReencode,
              cover: toCoverPayload(convertState.cover),
            }).catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              setJob({
                state: "error",
                label: "Failed",
                progress: 0,
                errorMessage: msg,
              });
              appendLog("error", msg);
            });
            return;
          }

          const first = validItems[0];
          if (!first) return;
          const folder = outputDir || first.media.folder;
          const out = resolveOutputPath(
            folder,
            first.outputStem || "output",
            format,
            existingFiles,
          ).fullPath;
          const cmd = effectiveReencode
            ? `-i "${first.media.path}" -vf scale=trunc(iw/2)*2:trunc(ih/2)*2 -c:v libx264 -c:a aac "${out}"`
            : `-i "${first.media.path}" -map 0 -c copy "${out}"`;
          runMockExport(`Converting ${validItems.length} file(s)`, cmd, out);
        },
      };
    }

    if (activeTab === "tools") {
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
        outputStem,
      } = toolsState;
      const ext = getToolsOutputExt(toolsState);
      if (!video) {
        return {
          title: "Tools Inspector",
          summary: "No file loaded",
          label: "Export",
          icon: <Wrench className="w-4 h-4" />,
          disabled: true,
          disabledReason: "Load a file first",
          onExport: () => {},
        };
      }
      const hasVideo = Boolean(firstStream(video, "video"));
      const hasAudio = Boolean(firstStream(video, "audio"));
      const nameError = validateWindowsFilename(outputStem);
      const reencodeUnsupported =
        subMode === "compress"
          ? getReencodeUnsupportedReason(compressFormat, settings.encoders)
          : null;
      const toolError =
        (subMode === "compress" || subMode === "gif" || subMode === "cover") && !hasVideo
          ? "Selected file has no video stream"
          : subMode === "gif" && gifEnd <= gifStart
            ? "GIF end time must be after start time"
            : subMode === "audio" && audioAction === "extract" && !hasAudio
              ? "Selected file has no audio stream"
              : subMode === "cover" && !toolsState.cover
                ? "Choose a cover image first"
                : null;
      const resolved =
        resolvedToolsPath ??
        resolveOutputPath(
          outputDir || video.folder,
          outputStem || "output",
          ext,
          existingFiles,
        );
      const actionLabel =
        subMode === "gif"
          ? "Export GIF"
          : subMode === "audio"
            ? audioAction === "extract"
              ? `Extract ${audioExtractFormat.toUpperCase()}`
              : "Remove Audio"
            : subMode === "cover"
              ? "Add Thumbnail"
              : "Compress Video";
      return {
        title: "Tools Inspector",
        summary: `${actionLabel} · ${ext.toUpperCase()}`,
        label: actionLabel,
        icon: <Wrench className="w-4 h-4" />,
        disabled: Boolean(nameError || reencodeUnsupported || toolError),
        disabledReason: toolError || reencodeUnsupported || nameError || undefined,
        onExport: () => {
          if (inTauri) {
            setJob({ state: "running", label: `${actionLabel}…`, progress: 0 });
            const handleErr = (err: unknown) => {
              const msg = err instanceof Error ? err.message : String(err);
              setJob({
                state: "error",
                label: "Failed",
                progress: 0,
                errorMessage: msg,
              });
              appendLog("error", msg);
            };
            if (subMode === "compress") {
              void tauriStartCompress({
                ffmpegPath: settings.ffmpegPath,
                ffprobePath,
                encoders: settings.encoders,
                inputPath: video.path,
                preset: compressPreset,
                targetSizeMb,
                maxHeight,
                allowUpscale,
                ext: compressFormat,
                outputStem: outputStem || `${video.stem}_compressed`,
                outputDir,
              }).catch(handleErr);
            } else if (subMode === "gif") {
              void tauriStartGif({
                ffmpegPath: settings.ffmpegPath,
                ffprobePath,
                inputPath: video.path,
                start: gifStart,
                end: gifEnd,
                fps: gifFps,
                width: gifWidth,
                outputStem: outputStem || `${video.stem}_clip`,
                outputDir,
              }).catch(handleErr);
            } else if (subMode === "cover" && toolsState.cover) {
              void tauriStartCoverTool({
                ffmpegPath: settings.ffmpegPath,
                ffprobePath,
                encoders: settings.encoders,
                inputPath: video.path,
                cover: {
                  imagePath: toolsState.cover.imagePath,
                  mode: toolsState.cover.mode,
                  durationSec: toolsState.cover.durationSec,
                },
                outputStem: outputStem || `${video.stem}_thumbnail`,
                outputDir,
              }).catch(handleErr);
            } else {
              void tauriStartAudioTool({
                ffmpegPath: settings.ffmpegPath,
                ffprobePath,
                encoders: settings.encoders,
                inputPath: video.path,
                action: audioAction,
                extractFormat: audioExtractFormat,
                outputStem: outputStem || `${video.stem}_audio`,
                outputDir,
              }).catch(handleErr);
            }
            return;
          }
          runMockExport(
            `${actionLabel} (${ext.toUpperCase()})`,
            `-i "${video.path}" "${resolved.fullPath}"`,
            resolved.fullPath,
          );
        },
      };
    }

    const { clips, format, outputStem } = joinState;
    const { mismatches } = analyzeJoin(clips);
    const containerProblems = clips[0] ? copyProblems(clips[0], format) : [];
    const needsReencode = mismatches.length > 0 || containerProblems.length > 0;
    const reencodeUnsupported = needsReencode
      ? getReencodeUnsupportedReason(format, settings.encoders)
      : null;
    const nameError = validateWindowsFilename(outputStem);
    const targetFolder = outputDir || clips[0]?.folder || "F:\\Clips";
    const resolved =
      resolvedJoinPath ??
      resolveOutputPath(targetFolder, outputStem || "joined", format, existingFiles);
    return {
      title: "Join Inspector",
      summary:
        clips.length < 2
          ? "Add 2+ clips"
          : needsReencode
            ? `${clips.length} clips · Mismatch (re-encode prompt)`
            : `${clips.length} clips · Lossless concat ready`,
      label: needsReencode ? "Join (Ask to Re-encode)…" : "Join Losslessly",
      icon: <Combine className="w-4 h-4" />,
      disabled:
        clips.length < 2 || Boolean(nameError) || Boolean(reencodeUnsupported),
      disabledReason: reencodeUnsupported || nameError || undefined,
      onExport: () => {
        if (needsReencode) {
          setJoinConfirmOpen(true);
        } else if (inTauri) {
          startRealJoinExport(false);
        } else {
          runMockExport(
            `Joining ${clips.length} clips (${format.toUpperCase()})`,
            `-f concat -safe 0 -i list.txt -c copy "${resolved.fullPath}"`,
            resolved.fullPath,
          );
        }
      },
    };
  })();

  const isLimitedEncoders = settings.encoders.length === LIMITED_ENCODERS.length;

  const activeSubtitle = startupLoading
    ? "Checking FFmpeg…"
    : !ffmpegReady
      ? "Setup required"
      : activeTab === "trim"
        ? trimState.video?.fileName ?? "No video loaded"
        : activeTab === "convert"
          ? `${convertState.items.length} file${convertState.items.length === 1 ? "" : "s"} queued`
          : activeTab === "tools"
            ? toolsState.video?.fileName ?? "Compress, GIF & Audio"
            : activeTab === "metadata"
              ? "Light / Deep clean, batch"
              : `${joinState.clips.length} clip${joinState.clips.length === 1 ? "" : "s"} in order`;

  return (
    <div
      onDragEnter={(e) => {
        if (!inTauri && ffmpegReady && e.dataTransfer.types.includes("Files")) {
          setDraggingOver(true);
        }
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={(e) => {
        if (!inTauri && e.currentTarget === e.target) setDraggingOver(false);
      }}
      onDrop={(e) => {
        if (inTauri) return;
        e.preventDefault();
        setDraggingOver(false);
        if (!ffmpegReady) return;
        const names = Array.from(e.dataTransfer.files).map((f) => f.name);
        if (names.length > 0) {
          appendLog(
            "info",
            `[Preview] Dropped onto ${activeTab}: ${names.join(", ")}`,
          );
        }
      }}
      className="relative h-screen w-screen flex flex-col overflow-hidden bg-[var(--bg-window)] text-[var(--text-primary)] rounded-none"
    >
      {/* Unified Custom Title Bar */}
      <TitleBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        subtitle={activeSubtitle}
        theme={settings.theme}
        onCycleTheme={cycleTheme}
        showLosslessCut={ffmpegReady && Boolean(settings.losslessCutPath)}
        onOpenLosslessCut={() => void handleOpenLosslessCut()}
        onOpenSettings={() => {
          setFfmpegError(null);
          setSettingsFocusSection(null);
          setSettingsOpen(true);
        }}
        logOpen={logOpen}
        logCount={logs.length}
        onToggleLog={() => setLogOpen((o) => !o)}
        outputDir={outputDir}
        onChooseOutputDir={() => void handleChooseOutputDir()}
        showSidebarToggle={ffmpegReady}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={toggleSidebar}
        showInspectorToggle={ffmpegReady}
        inspectorOpen={effectiveInspectorOpen}
        onToggleInspector={toggleInspector}
        updateState={DIST_CHANNEL === "github" ? updateState : undefined}
        onUpdateAction={DIST_CHANNEL === "github" ? () => void handleUpdateAction() : undefined}
        storeLicense={DIST_CHANNEL === "msstore" ? storeLicense : undefined}
        onPurchaseStore={DIST_CHANNEL === "msstore" ? () => void handlePurchaseStore() : undefined}
      />

      {/* 3-Pane Body */}
      <div className="relative flex-1 min-h-0 flex">
        {(sidebarOpen || startupLoading || !ffmpegReady) && (
          <Sidebar
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            settings={settings}
            onOpenSettings={() => {
              setFfmpegError(null);
              setSettingsFocusSection(null);
              setSettingsOpen(true);
            }}
            onOpenSupport={() => {
              setFfmpegError(null);
              setSettingsFocusSection("support");
              setSettingsOpen(true);
            }}
            convertCount={convertState.items.length}
            joinCount={joinState.clips.length}
            hasTrimVideo={Boolean(trimState.video)}
            hasToolsVideo={Boolean(toolsState.video)}
            collapsed={sidebarCollapsed}
            setupActive={startupLoading || !ffmpegReady}
          />
        )}

        <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-[var(--bg-window)]">
          <div className="relative flex-1 min-w-0 min-h-0 flex">
            <main className="flex-1 min-w-0 min-h-0 flex flex-col">
              {startupLoading ? (
                <div className="flex-1 flex flex-col items-center justify-center gap-3 text-[13px] text-[var(--text-secondary)]">
                  <Loader2 className="w-6 h-6 text-[var(--accent)] animate-spin" />
                  <span>Detecting FFmpeg installation…</span>
                </div>
              ) : DIST_CHANNEL === "msstore" && storeLicense?.status === "expired" ? (
                <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
                  <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
                    Your Free Trial Has Ended
                  </h2>
                  <p className="text-[12.5px] text-[var(--text-secondary)] max-w-md leading-relaxed">
                    Thank you for trying PureCut. Purchase the full Microsoft Store license to continue trimming, converting, joining clips, and cleaning metadata.
                  </p>
                  {storeError && (
                    <p className="text-[12px] text-[var(--warning)] max-w-md">
                      {storeError}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={storeBusy}
                      onClick={() => void handlePurchaseStore()}
                      className="h-9 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold cursor-pointer disabled:opacity-50 ui-transition"
                    >
                      {storeBusy ? "Opening Store…" : "Buy Full Version"}
                    </button>
                    <button
                      type="button"
                      disabled={storeBusy}
                      onClick={() => void handleRefreshStoreLicense()}
                      className="h-9 px-3 rounded-xl bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] cursor-pointer disabled:opacity-50 ui-transition"
                    >
                      Check License Again
                    </button>
                  </div>
                </div>
              ) : !ffmpegReady ? (
                <SetupScreen
                  installState={installState}
                  onInstall={() => void startFfmpegInstall()}
                  onCancelInstall={cancelFfmpegInstall}
                  onRetryInstall={() => void startFfmpegInstall()}
                  onChooseManual={() => void handleChooseManualFfmpeg()}
                  onSimulateError={simulateInstallError}
                  onSimulateAlreadyInstalled={() => {
                    setInstallState(IDLE_INSTALL);
                    setSettings(DEFAULT_SETTINGS);
                  }}
                />
              ) : (
                <>
                  {activeTab === "trim" && (
                    <TrimView
                      state={trimState}
                      onChange={(patch) =>
                        setTrimState((prev) => ({ ...prev, ...patch }))
                      }
                      onBrowseVideo={() => void handleBrowseTrimVideo()}
                      onClearVideo={() => {
                        trimGenRef.current += 1;
                        if (inTauri) void tauriClearTrimPrep();
                        setTrimState({
                          ...EMPTY_TRIM_STATE,
                          format: trimState.format,
                          exact: trimState.exact,
                          showWaveform: trimState.showWaveform,
                          playbackSpeed: trimState.playbackSpeed,
                          cover: trimState.cover,
                        });
                        setTrimTimeError(null);
                      }}
                      onSaveFrame={(ts) => void handleSaveTrimFrame(ts)}
                      onRequestProxyFallback={() => void handleTrimProxyFallback()}
                      showLosslessCut={Boolean(settings.losslessCutPath)}
                      onOpenLosslessCut={() => void handleOpenLosslessCut()}
                      recentFiles={recentFiles}
                      onOpenRecent={handleOpenRecent}
                      busy={busy}
                      timeError={trimTimeError}
                      onTimeErrorChange={setTrimTimeError}
                      isLiveTauri={inTauri}
                    />
                  )}

                  {activeTab === "convert" && (
                    <ConvertView
                      state={convertState}
                      onChange={(patch) =>
                        setConvertState((prev) => ({ ...prev, ...patch }))
                      }
                      onAddMockFiles={() => void handleBrowseConvertFiles()}
                      onFocusItem={(id) =>
                        setConvertState((prev) => ({ ...prev, focusedId: id }))
                      }
                      onToggleSelect={(id) =>
                        setConvertState((prev) => ({
                          ...prev,
                          items: prev.items.map((item) =>
                            item.id === id
                              ? { ...item, selected: !item.selected }
                              : item,
                          ),
                        }))
                      }
                      onRemoveItem={(id) =>
                        setConvertState((prev) => {
                          const nextItems = prev.items.filter((i) => i.id !== id);
                          const nextFocused =
                            prev.focusedId === id
                              ? nextItems[0]?.id ?? null
                              : prev.focusedId;
                          return {
                            ...prev,
                            items: nextItems,
                            focusedId: nextFocused,
                          };
                        })
                      }
                      onRemoveSelected={() =>
                        setConvertState((prev) => {
                          const nextItems = prev.items.filter((i) => !i.selected);
                          const stillExists = nextItems.some(
                            (i) => i.id === prev.focusedId,
                          );
                          return {
                            ...prev,
                            items: nextItems,
                            focusedId: stillExists
                              ? prev.focusedId
                              : nextItems[0]?.id ?? null,
                          };
                        })
                      }
                      onClear={() =>
                        setConvertState((prev) => ({
                          ...prev,
                          items: [],
                          focusedId: null,
                        }))
                      }
                      outputDir={outputDir}
                      existingFiles={existingFiles}
                      resolvedMap={resolvedConvertMap}
                      recentFiles={recentFiles}
                      onOpenRecent={handleOpenRecent}
                      busy={busy}
                    />
                  )}

                  {activeTab === "join" && (
                    <JoinView
                      state={joinState}
                      isLiveTauri={inTauri}
                      onBrowseClips={() => void handleBrowseJoinClips()}
                      onSwitchPreset={(mode) => {
                        const nextClips =
                          mode === "matching"
                            ? MOCK_JOIN_MATCHING
                            : MOCK_JOIN_MISMATCHED;
                        setJoinState((prev) => ({
                          ...prev,
                          presetMode: mode,
                          clips: nextClips,
                          outputStem: `${nextClips[0].stem}_joined`,
                        }));
                      }}
                      onReorderClips={(from, to) =>
                        setJoinState((prev) => {
                          const next = [...prev.clips];
                          const [moved] = next.splice(from, 1);
                          next.splice(to, 0, moved);
                          return { ...prev, clips: next };
                        })
                      }
                      onRemoveClip={(id) =>
                        setJoinState((prev) => ({
                          ...prev,
                          clips: prev.clips.filter((c) => c.id !== id),
                        }))
                      }
                      onClear={() =>
                        setJoinState((prev) => ({ ...prev, clips: [] }))
                      }
                      recentFiles={recentFiles}
                      onOpenRecent={handleOpenRecent}
                      busy={busy}
                    />
                  )}

                  {activeTab === "tools" && (
                    <ToolsView
                      state={toolsState}
                      onChange={(patch) => {
                        setToolsState((prev) => {
                          const next = { ...prev, ...patch };
                          if (
                            patch.compressFormat &&
                            patch.compressFormat !== prev.compressFormat
                          ) {
                            persistSettings(settings, inspectorOpen, {
                              lastToolsFormat: patch.compressFormat,
                            });
                          }
                          return next;
                        });
                      }}
                      onBrowseVideo={() => void handleBrowseToolsVideo()}
                      onPickCoverImage={() => void handlePickCoverImage("tools")}
                      onClearVideo={() =>
                        setToolsState({
                          ...EMPTY_TOOLS_STATE,
                          compressFormat: toolsState.compressFormat,
                          audioExtractFormat: toolsState.audioExtractFormat,
                        })
                      }
                      recentFiles={recentFiles}
                      onOpenRecent={handleOpenRecent}
                      busy={busy}
                      isLiveTauri={inTauri}
                    />
                  )}

                  <div
                    className={
                      activeTab === "metadata"
                        ? "flex-1 min-h-0 flex flex-col gap-3 p-3 overflow-y-auto"
                        : "hidden"
                    }
                  >
                    <MetadataRemoverView
                      isLiveTauri={inTauri}
                      busy={busy}
                      ffmpegPath={settings.ffmpegPath}
                      defaultOutputDir={outputDir}
                      onBusyChange={setMetadataBusy}
                    />
                  </div>
                </>
              )}
            </main>

            {/* Right Inspector */}
            {!startupLoading &&
              ffmpegReady &&
              !(DIST_CHANNEL === "msstore" && storeLicense?.status === "expired") && (
              <InspectorPanel
                title={exportConfig.title}
                open={effectiveInspectorOpen}
                overlay={inspectorOverlayMode}
                onClose={toggleInspector}
                job={job}
                onCancelJob={handleCancelJob}
                onDismissJob={() =>
                  setJob({ state: "idle", label: "Ready", progress: 0 })
                }
                onOpenRename={() => setRenameOpen(true)}
                onShowInFolder={(p) => void handleShowInFolder(p)}
                exportLabel={exportConfig.label}
                exportIcon={exportConfig.icon}
                exportDisabled={exportConfig.disabled}
                exportDisabledReason={exportConfig.disabledReason}
                onExport={exportConfig.onExport}
              >
                {activeTab === "trim" && (
                  <TrimInspector
                    state={trimState}
                    onChange={(patch) => {
                      setTrimState((prev) => {
                        const next = { ...prev, ...patch };
                        if (patch.format && patch.format !== prev.format) {
                          persistSettings(settings, inspectorOpen, {
                            lastTrimFormat: patch.format,
                          });
                        }
                        return next;
                      });
                    }}
                    outputDir={outputDir}
                    onChooseOutputDir={() => void handleChooseOutputDir()}
                    onResetOutputDir={handleResetOutputDir}
                    onPickCoverImage={() => void handlePickCoverImage("trim")}
                    existingFiles={existingFiles}
                    resolvedOverride={resolvedTrimPath}
                    encoders={settings.encoders}
                    busy={busy}
                  />
                )}

                {activeTab === "convert" && (
                  <ConvertInspector
                    state={convertState}
                    onChange={(patch) => {
                      setConvertState((prev) => {
                        const next = { ...prev, ...patch };
                        if (patch.format && patch.format !== prev.format) {
                          persistSettings(settings, inspectorOpen, {
                            lastConvertFormat: patch.format,
                          });
                        }
                        return next;
                      });
                    }}
                    onUpdateItemStem={(id, stem) =>
                      setConvertState((prev) => ({
                        ...prev,
                        items: prev.items.map((item) =>
                          item.id === id ? { ...item, outputStem: stem } : item,
                        ),
                      }))
                    }
                    onApplyBatchPattern={(pattern) => {
                      setConvertState((prev) => ({
                        ...prev,
                        items: prev.items.map((item, idx) => ({
                          ...item,
                          outputStem: applyBatchPattern(pattern, item.media.stem, idx),
                        })),
                      }));
                      appendLog("info", `Applied batch rename pattern "${pattern}"`);
                    }}
                    onPickCoverImage={() => void handlePickCoverImage("convert")}
                    outputDir={outputDir}
                    onChooseOutputDir={() => void handleChooseOutputDir()}
                    onResetOutputDir={handleResetOutputDir}
                    existingFiles={existingFiles}
                    resolvedMap={resolvedConvertMap}
                    encoders={settings.encoders}
                    busy={busy}
                  />
                )}

                {activeTab === "join" && (
                  <JoinInspector
                    state={joinState}
                    onChange={(patch) => {
                      setJoinState((prev) => {
                        const next = { ...prev, ...patch };
                        if (patch.format && patch.format !== prev.format) {
                          persistSettings(settings, inspectorOpen, {
                            lastJoinFormat: patch.format,
                          });
                        }
                        return next;
                      });
                    }}
                    outputDir={outputDir}
                    onChooseOutputDir={() => void handleChooseOutputDir()}
                    onResetOutputDir={handleResetOutputDir}
                    existingFiles={existingFiles}
                    resolvedOverride={resolvedJoinPath}
                    encoders={settings.encoders}
                    busy={busy}
                    confirmSheetOpen={joinConfirmOpen}
                    onCloseConfirmSheet={() => setJoinConfirmOpen(false)}
                    onConfirmReencodeJoin={() => {
                      setJoinConfirmOpen(false);
                      if (inTauri) {
                        startRealJoinExport(true);
                        return;
                      }
                      const targetFolder =
                        outputDir || joinState.clips[0]?.folder || "F:\\Clips";
                      const out = resolveOutputPath(
                        targetFolder,
                        joinState.outputStem || "joined",
                        joinState.format,
                        existingFiles,
                      ).fullPath;
                      runMockExport(
                        `Joining ${joinState.clips.length} clips (${joinState.format.toUpperCase()})`,
                        `-i "${joinState.clips[0]?.path}" -i ... -filter_complex concat=n=${joinState.clips.length}:v=1:a=1 -c:v libx264 "${out}"`,
                        out,
                      );
                    }}
                  />
                )}

                {activeTab === "metadata" && (
                  <div className="rounded-xl bg-[var(--bg-surface-elevated)]/50 border border-[var(--border-hairline)] p-3 space-y-1.5 text-[12px]">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">Metadata Remover</div>
                    <p className="text-[var(--text-secondary)]">Batch, Light/Deep and the before/after report are in the workspace. Cleaned copies only — originals stay untouched.</p>
                  </div>
                )}

                {activeTab === "tools" && (
                  <ToolsInspector
                    state={toolsState}
                    onChange={(patch) =>
                      setToolsState((prev) => ({ ...prev, ...patch }))
                    }
                    outputDir={outputDir}
                    onChooseOutputDir={() => void handleChooseOutputDir()}
                    onResetOutputDir={handleResetOutputDir}
                    existingFiles={existingFiles}
                    resolvedOverride={resolvedToolsPath}
                    busy={busy}
                  />
                )}
              </InspectorPanel>
            )}
          </div>

          {/* Slim Bottom Action Bar */}
          {!startupLoading &&
            ffmpegReady &&
            !effectiveInspectorOpen &&
            !(DIST_CHANNEL === "msstore" && storeLicense?.status === "expired") && (
            <SlimBottomBar
              summary={exportConfig.summary}
              job={job}
              onCancelJob={handleCancelJob}
              onDismissJob={() =>
                setJob({ state: "idle", label: "Ready", progress: 0 })
              }
              onOpenRename={() => setRenameOpen(true)}
              onShowInFolder={(p) => void handleShowInFolder(p)}
              onOpenInspector={toggleInspector}
              exportLabel={exportConfig.label}
              exportIcon={exportConfig.icon}
              exportDisabled={exportConfig.disabled}
              exportDisabledReason={exportConfig.disabledReason}
              onExport={exportConfig.onExport}
            />
          )}

          {/* Collapsible FFmpeg Log Drawer */}
          <LogDrawer
            logOpen={logOpen}
            onToggleLog={() => setLogOpen((o) => !o)}
            logs={logs}
            onClearLogs={() => setLogs([])}
          />
        </div>
      </div>

      {/* Post-Export Rename Sheet */}
      <RenameSheet
        open={renameOpen}
        outputPath={job.outputPath}
        existingFiles={existingFiles}
        onClose={() => setRenameOpen(false)}
        onRename={handleRenameOutput}
      />

      {/* Settings Sheet */}
      <SettingsSheet
        open={settingsOpen}
        onClose={() => {
          setSettingsOpen(false);
          setSettingsFocusSection(null);
        }}
        focusSection={settingsFocusSection}
        settings={settings}
        onUpdateSettings={updateAppSettings}
        onDetectAgain={() => void handleDetectAgain()}
        onChooseManual={() => void handleChooseManualFfmpeg()}
        onReinstallOrUpdate={() => {
          setSettingsOpen(false);
          setSettings((prev) => ({
            ...prev,
            ffmpegPath: "",
            ffmpegVersion: "",
            ffmpegSource: null,
            ffprobeFound: false,
            encoders: [],
          }));
          void startFfmpegInstall();
        }}
        onSimulateNoFfmpeg={() => {
          setInstallState(IDLE_INSTALL);
          setSettings((prev) => ({
            ...prev,
            ffmpegPath: "",
            ffmpegVersion: "",
            ffmpegSource: null,
            ffprobeFound: false,
          }));
        }}
        onToggleLimitedEncoders={() => {
          const nextEnc = isLimitedEncoders ? FULL_ENCODERS : LIMITED_ENCODERS;
          setSettings((prev) => ({ ...prev, encoders: nextEnc }));
        }}
        isLimitedEncoders={isLimitedEncoders}
        onChooseDefaultDir={async () => {
          if (!inTauri) {
            updateAppSettings({
              defaultOutputDir: settings.defaultOutputDir ? "" : "F:\\Exports",
            });
            return;
          }
          const picked = await pickOutputFolderDialog();
          if (picked) {
            updateAppSettings({ defaultOutputDir: picked });
            setOutputDir(picked);
          }
        }}
        ffmpegError={ffmpegError}
        updateState={DIST_CHANNEL === "github" ? updateState : undefined}
        onManualUpdateCheck={
          DIST_CHANNEL === "github" ? () => void performUpdateCheck(false) : undefined
        }
        onApplyUpdate={
          DIST_CHANNEL === "github" ? () => void handleUpdateAction() : undefined
        }
        storeLicense={DIST_CHANNEL === "msstore" ? storeLicense : undefined}
        onPurchaseStore={
          DIST_CHANNEL === "msstore" ? () => void handlePurchaseStore() : undefined
        }
      />

      {/* Floating circular Support PureCut button when sidebar is hidden */}
      {DIST_CHANNEL === "github" &&
        !(sidebarOpen || startupLoading || !ffmpegReady) && (
          <FloatingSupportWidget compact />
        )}

      {/* Keyboard Shortcut Help (? key) */}
      {shortcutHelpOpen && (
        <div
          data-shortcut-help="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
          onClick={() => setShortcutHelpOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Keyboard shortcuts"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md max-h-[calc(100vh-2rem)] overflow-y-auto rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-[var(--shadow-sheet)] p-5"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                Keyboard shortcuts
              </h2>
              <button
                type="button"
                autoFocus
                onClick={() => setShortcutHelpOpen(false)}
                aria-label="Close keyboard shortcuts"
                className="h-7 px-2 rounded-lg text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] ui-transition cursor-pointer"
              >
                Esc
              </button>
            </div>
            {(
              [
                ["Everywhere", [["?", "Show / hide this help"], ["Ctrl+B", "Toggle sidebar"], ["Ctrl+I", "Toggle inspector"]]],
                ["Trim (video loaded)", [["Space", "Play / pause"], ["I / O", "Set start / end at playhead"], [", / .", "Step one frame back / forward"], ["\u2190 / \u2192", "Seek 5s (Shift: 1s)"], ["Ctrl+Z", "Undo trim change"], ["Ctrl+Y or Ctrl+Shift+Z", "Redo trim change"]]],
                ["Trim handles (focused)", [["\u2190 / \u2192", "Move handle 1s (Shift: 0.1s)"], ["Home / End", "Move handle to earliest / latest"]]],
                ["Multi-Cut only", [["S", "Split at playhead"], ["K or Delete", "Keep / cut out active segment"]]],
              ] as [string, [string, string][]][]
            ).map(([group, rows]) => (
              <div key={group} className="mt-4">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  {group}
                </div>
                <dl className="mt-1.5 space-y-1">
                  {rows.map(([keys, label]) => (
                    <div key={keys} className="flex items-center justify-between gap-4 text-[12px]">
                      <dt className="shrink-0 rounded-md bg-[var(--bg-input)] border border-[var(--border-hairline)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
                        {keys}
                      </dt>
                      <dd className="text-right text-[var(--text-secondary)]">{label}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Global Drag-Over Overlay */}
      {draggingOver && (
        <div className="fixed inset-0 z-50 bg-[var(--accent)]/15 backdrop-blur-xs border-2 border-dashed border-[var(--accent)] m-2 rounded-2xl flex flex-col items-center justify-center pointer-events-none">
          <div className="px-6 py-4 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-[var(--shadow-sheet)] flex items-center gap-3">
            <Upload className="w-5 h-5 text-[var(--accent)]" />
            <span className="text-[14px] font-semibold text-[var(--text-primary)]">
              {activeTab === "trim"
                ? "Drop a video to load into Trim"
                : activeTab === "join"
                  ? "Drop two or more clips to add to Join"
                  : activeTab === "tools"
                    ? "Drop a file to load into Tools"
                    : activeTab === "metadata"
                      ? "Drop files to add to Metadata Remover"
                      : "Drop media files to add to Convert"}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
