import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowLeftRight,
  Combine,
  Eraser,
  Images,
  Loader2,
  Scissors,
  Upload,
  Wrench,
} from "lucide-react";
import { DIST_CHANNEL, SUPPORT_LINKS } from "./config/support";
import { FloatingSupportWidget } from "./components/FloatingSupportWidget";
import { InspectorPanel, SlimBottomBar } from "./components/InspectorPanel";
import { isConvexQuad } from "./utils/perspectiveWarp";
import {
  EMPTY_IMAGE_UTILITY_STATE,
  ImageUtilityItem,
  ImageUtilityState,
} from "./utils/imageUtility";
import {
  clearImageUtilityHistory,
  createHistoryStack,
  ImageStateSnapshot,
  pushHistory,
  pushImageUtilityHistory,
  redoHistory,
  redoImageUtilityHistory,
  revokeBlobUrls,
  undoHistory,
  undoImageUtilityHistory,
} from "./utils/undoHistory";
import { LogDrawer, RenameSheet } from "./components/ProgressAndLog";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { TrimInspector, TrimView } from "./components/TrimView";
import type { ZipEntryInput } from "./utils/webMediaProbe";
import {
  getBrowserMemoryWarning,
  resolveUniqueFilename,
  triggerBrowserDownload,
} from "./utils/webFileHelpers";

const ConvertView = lazy(() =>
  import("./components/ConvertView").then((m) => ({ default: m.ConvertView })),
);
const ConvertInspector = lazy(() =>
  import("./components/ConvertView").then((m) => ({ default: m.ConvertInspector })),
);
const JoinView = lazy(() =>
  import("./components/JoinView").then((m) => ({ default: m.JoinView })),
);
const JoinInspector = lazy(() =>
  import("./components/JoinView").then((m) => ({ default: m.JoinInspector })),
);
const ImageUtilityView = lazy(() =>
  import("./components/ImageUtilityView").then((m) => ({ default: m.ImageUtilityView })),
);
const ImageUtilityInspector = lazy(() =>
  import("./components/ImageUtilityView").then((m) => ({ default: m.ImageUtilityInspector })),
);
const MetadataRemoverView = lazy(() =>
  import("./components/MetadataRemoverView").then((m) => ({ default: m.MetadataRemoverView })),
);
const ToolsView = lazy(() =>
  import("./components/ToolsView").then((m) => ({ default: m.ToolsView })),
);
const ToolsInspector = lazy(() =>
  import("./components/ToolsView").then((m) => ({ default: m.ToolsInspector })),
);
const SettingsSheet = lazy(() =>
  import("./components/SettingsSheet").then((m) => ({ default: m.SettingsSheet })),
);
const SetupScreen = lazy(() =>
  import("./components/SetupScreen").then((m) => ({ default: m.SetupScreen })),
);

const loadWasmBridge = () => import("./utils/wasmBridge");
const loadWebMediaProbe = () => import("./utils/webMediaProbe");
const loadImageUtilityEngine = () => import("./utils/imageUtilityEngine");

function getToolsOutputExt(state: ToolsScreenState): string {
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

const MAX_RETAINED_BATCH_ZIP_BYTES = 256 * 1024 * 1024;

const ViewFallback = () => (
  <div className="flex-1 min-h-0 flex items-center justify-center text-[var(--text-muted)] text-[12px] gap-2">
    <Loader2 className="w-4 h-4 animate-spin" />
    <span>Loading workspace…</span>
  </div>
);
import {
  DEFAULT_SETTINGS,
  FFMPEG_RELEASE_META,
  FULL_ENCODERS,
  LIMITED_ENCODERS,
  MOCK_JOIN_MATCHING,
  MOCK_JOIN_MISMATCHED,
} from "./data/mockData";
import {
  NewQueueJobInput,
  PersistedCoverConfig,
  PersistedMetadataSession,
  PersistedSession,
  PersistedTrimSession,
  QueuedJobRecord,
  QueueStatePayload,
} from "./types/sessionQueue";
import {
  AppSettings,
  ConvertItem,
  ConvertScreenState,
  CoverConfig,
  EMPTY_METADATA_STATE,
  FfmpegInstallState,
  JobStatus,
  JoinScreenState,
  LogEntry,
  MediaInfo,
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
  canExportConvertItems,
  canExportJoinClips,
  isQueueActionsDisabled,
} from "./utils/queueUi";
import {
  applyTrimRestoreToReadyState,
  buildNewQueueJobInput,
  buildSessionSnapshot,
  makeMissingMediaPlaceholder,
  resolveEffectiveOutputDirAndFormats,
  restoreConvertItemsFromProbe,
  restoreJoinClipsFromProbe,
} from "./utils/sessionRestore";
import { formatQueueCompleteSummary } from "./utils/hwAccel";
import {
  DEFAULT_TRANSFORM_CONFIG,
  getSnapshotMimeType,
  getSnapshotQualityValue,
} from "./utils/transformPlanner";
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
  InstallProgressPayload,
  isTauriRuntime,
  JobLogPayload,
  JobProgressPayload,
  mapSourceLabel,
  onConfirmCloseWhileRunning,
  onQueueUpdated,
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
  tauriCancelActiveJob,
  tauriCancelFfmpegInstall,
  tauriClearFinishedQueue,
  tauriClearTrimPrep,
  tauriConfirmCloseAndSaveQueue,
  tauriConvertFileSrc,
  tauriDetectFfmpeg,
  tauriEnqueueJob,
  tauriExtractJoinThumbnails,
  tauriGetStoreLicenseStatus,
  tauriInstallFfmpeg,
  tauriLoadSessionAndQueue,
  tauriMoveQueueJob,
  tauriOpenLosslessCut,
  tauriPauseQueue,
  tauriPrepareTrim,
  tauriProbeFiles,
  tauriPurchaseMsStoreLicense,
  tauriRemoveQueueJob,
  tauriRenameOutput,
  tauriResolveOutputPaths,
  tauriRetryQueueJob,
  tauriRunSingleJobNow,
  tauriSaveFrame,
  tauriSaveImageBytes,
  tauriSaveSession,
  tauriSaveSettings,
  tauriSelectManualFfmpeg,
  tauriSetWindowTheme,
  tauriShowInFolder,
  tauriStartQueue,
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
const WEB_SESSION_STORAGE_KEY = "purecut.webSession.v1";
const WEB_QUEUE_STORAGE_KEY = "purecut.webQueue.v1";

const EMPTY_QUEUE_STATE: QueueStatePayload = {
  jobs: [],
  running: false,
  activeJobId: null,
  pauseAfterCurrent: false,
  missingSessionPaths: [],
};

function readStoredWebSession(): PersistedSession | null {
  try {
    const raw = localStorage.getItem(WEB_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedSession>;
    if (!parsed || typeof parsed !== "object" || !parsed.activeTab) return null;
    return parsed as PersistedSession;
  } catch {
    return null;
  }
}

function writeStoredWebSession(session: PersistedSession): void {
  try {
    localStorage.setItem(WEB_SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Storage quota full or unavailable — ignore silently in browser.
  }
}

function readStoredWebQueue(): QueuedJobRecord[] {
  try {
    const raw = localStorage.getItem(WEB_QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is QueuedJobRecord => Boolean(item && typeof item.id === "string" && item.payload))
      .map((item) => {
        const nextStatus = item.status === "running" ? "pending" : item.status;
        // Browsers cannot retain raw disk handles across page reloads;
        // mark pending/restored jobs as needing re-selection without wiping them.
        const needsReattach =
          nextStatus === "pending" && Array.isArray(item.sourcePaths) && item.sourcePaths.length > 0;
        return {
          ...item,
          status: nextStatus,
          missingSources: needsReattach ? [...item.sourcePaths] : item.missingSources ?? [],
        };
      });
  } catch {
    return [];
  }
}

function writeStoredWebQueue(jobs: readonly QueuedJobRecord[]): void {
  try {
    localStorage.setItem(WEB_QUEUE_STORAGE_KEY, JSON.stringify(jobs));
  } catch {
    // Ignore storage quota errors.
  }
}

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

async function probeExistingMediaMap(
  ffprobePath: string,
  paths: string[],
  missingSet: Set<string>,
  appendLog: (level: LogEntry["level"], text: string) => void,
): Promise<Map<string, MediaInfo>> {
  const map = new Map<string, MediaInfo>();
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const p of paths) {
    if (!p) continue;
    const lower = p.toLowerCase();
    if (missingSet.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    unique.push(p);
  }
  if (!ffprobePath || unique.length === 0) return map;
  try {
    const res = await tauriProbeFiles(ffprobePath, unique);
    for (const msg of res.skipped) {
      appendLog("warn", msg);
    }
    for (const p of res.probed) {
      map.set(p.path.toLowerCase(), toMediaInfo(p));
    }
  } catch (err) {
    appendLog("warn", `Could not probe restored files: ${String(err)}`);
  }
  return map;
}

async function restorePersistedCover(
  cover: PersistedCoverConfig | null | undefined,
  missingSet: Set<string>,
): Promise<CoverConfig | null> {
  if (!cover || !cover.imagePath.trim()) return null;
  const isMissing = missingSet.has(cover.imagePath.toLowerCase());
  const imagePreviewUrl = isMissing
    ? null
    : await tauriConvertFileSrc(cover.imagePath).catch(() => null);
  return {
    imagePath: cover.imagePath,
    imagePreviewUrl,
    mode: cover.mode,
    durationSec: cover.durationSec,
  };
}

function serializeSessionBody(session: PersistedSession): string {
  return JSON.stringify({ ...session, savedAtMs: 0 });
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

const EMPTY_JOIN_STATE: JoinScreenState = {
  clips: [],
  presetMode: "matching",
  format: "mkv",
  outputStem: "joined",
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
          hwAccelMode: "auto",
          notifyOnQueueComplete: true,
        }
      : DEFAULT_SETTINGS,
  );
  const [ffprobePath, setFfprobePath] = useState<string>("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsFocusSection, setSettingsFocusSection] = useState<"support" | null>(null);
  const [metadataBusy, setMetadataBusy] = useState(false);
  const [metadataMounted, setMetadataMounted] = useState(false);
  useEffect(() => {
    if (activeTab === "metadata") setMetadataMounted(true);
  }, [activeTab]);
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
  const [existingFiles, setExistingFiles] = useState<Set<string>>(() => new Set<string>());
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
  const [trimState, setTrimState] = useState<TrimScreenState>(EMPTY_TRIM_STATE);
  const [trimTimeError, setTrimTimeError] = useState<string | null>(null);
  const trimGenRef = useRef<number>(0);

  const [convertState, setConvertState] = useState<ConvertScreenState>({
    mode: "media",
    items: [],
    focusedId: null,
    format: "mkv",
    imageFormat: "png",
    imageQuality: "balanced",
    imageMaxDimension: 0,
    keepMetadata: false,
    reencode: false,
    pattern: "{name}_{n}",
    cover: null,
  });
  const convertStateRef = useRef(convertState);
  convertStateRef.current = convertState;
  const [joinState, setJoinState] = useState<JoinScreenState>(EMPTY_JOIN_STATE);
  const [toolsState, setToolsState] = useState<ToolsScreenState>(EMPTY_TOOLS_STATE);
  const [toolsPreviewUrl, setToolsPreviewUrl] = useState<string | null>(null);
  const [imageUtilityState, setImageUtilityState] = useState<ImageUtilityState>(
    EMPTY_IMAGE_UTILITY_STATE,
  );
  const imageUtilityStateRef = useRef(imageUtilityState);
  imageUtilityStateRef.current = imageUtilityState;

  // Universal per-tab Undo/Redo history stacks
  const trimStateRef = useRef(trimState);
  trimStateRef.current = trimState;
  const toolsStateRef = useRef(toolsState);
  toolsStateRef.current = toolsState;
  const joinStateRef = useRef(joinState);
  joinStateRef.current = joinState;

  const imgHistoryRef = useRef(
    createHistoryStack<ImageStateSnapshot<ImageUtilityState, ImageUtilityItem>>(),
  );
  const trimHistoryRef = useRef(createHistoryStack<TrimScreenState>());
  const toolsHistoryRef = useRef(createHistoryStack<ToolsScreenState>());
  const convertHistoryRef = useRef(createHistoryStack<ConvertScreenState>());
  const joinHistoryRef = useRef(createHistoryStack<JoinScreenState>());
  const [historyTick, setHistoryTick] = useState(0);

  useEffect(() => {
    return () => {
      const cleared = clearImageUtilityHistory(imgHistoryRef.current, []);
      imgHistoryRef.current = cleared.stack;
      revokeBlobUrls(cleared.evictedUrls);
      revokeBlobUrls(imageUtilityStateRef.current.items.map((i) => i.previewUrl));
    };
  }, []);

  const [joinConfirmOpen, setJoinConfirmOpen] = useState(false);
  const [joinConfirmIntent, setJoinConfirmIntent] = useState<"run" | "queue">("run");

  // Persistent queue, session hydration, & close-confirmation states
  const [queueState, setQueueState] = useState<QueueStatePayload>(EMPTY_QUEUE_STATE);
  const [drawerTab, setDrawerTab] = useState<"log" | "queue">("log");
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [closeConfirmBusy, setCloseConfirmBusy] = useState(false);
  const [queueStartPending, setQueueStartPending] = useState(false);
  const [missingTrimPath, setMissingTrimPath] = useState<string | null>(null);
  const [missingToolsPath, setMissingToolsPath] = useState<string | null>(null);
  const [metadataRestoredConfig, setMetadataRestoredConfig] = useState<
    PersistedSession["metadata"] | undefined
  >(undefined);
  const [metadataPersistState, setMetadataPersistState] = useState<PersistedMetadataSession>({
    itemPaths: [],
    mode: "light",
    outputDir: "",
    preserveOrientation: true,
    preserveIcc: true,
  });
  const sessionHydratedRef = useRef<boolean>(false);
  const [sessionHydrated, setSessionHydrated] = useState(false);
  const lastSavedSessionBodyRef = useRef<string | null>(null);
  const pendingTrimRestoreRef = useRef<PersistedTrimSession | null>(null);
  const webFilesRef = useRef<Map<string, File>>(new Map());
  const webQueueCancelRef = useRef<boolean>(false);
  const webPauseAfterCurrentRef = useRef<boolean>(false);
  const webQueueJobsRef = useRef<QueuedJobRecord[]>([]);
  webQueueJobsRef.current = queueState.jobs;
  const lastBatchZipRef = useRef<{ name: string; entries: ZipEntryInput[] } | null>(null);
  const [lastBatchZipCount, setLastBatchZipCount] = useState(0);

  // Job, Rename modal & Log drawer states
  const [job, setJob] = useState<JobStatus>({
    state: "idle",
    label: "Ready",
    progress: 0,
  });
  const [renameOpen, setRenameOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [draggingOver, setDraggingOver] = useState(false);

  const timerRef = useRef<number | null>(null);

  const ffmpegReady = Boolean(settings.ffmpegPath && settings.ffprobeFound);
  const queueRunning = queueState.running || job.state === "running" || queueStartPending;
  const queueRunningRef = useRef(queueRunning);
  queueRunningRef.current = queueRunning;
  const queueActionsDisabled = isQueueActionsDisabled(
    DIST_CHANNEL,
    storeLicense?.status,
  );
  const editingLocked = false;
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
        hwAccelMode: nextSettings.hwAccelMode ?? "auto",
        notifyOnQueueComplete: nextSettings.notifyOnQueueComplete ?? true,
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
        hwAccelMode: payload.settings.hwAccelMode ?? "auto",
        notifyOnQueueComplete: payload.settings.notifyOnQueueComplete ?? true,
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

  // Startup initialization & session/queue hydration
  useEffect(() => {
    if (!inTauri) return;
    let active = true;

    void (async () => {
      try {
        const payload = await tauriStartupInit();
        if (!active) return;
        applyStartupPayload(payload);

        const loaded = await tauriLoadSessionAndQueue();
        if (!active) return;
        setQueueState(loaded.queue);

        const session = loaded.sessionReport.session;
        const missingPaths = loaded.sessionReport.missingPaths;
        const missingSet = new Set(missingPaths.map((p) => p.toLowerCase()));
        const effective = resolveEffectiveOutputDirAndFormats(session, payload.settings);
        setOutputDir(effective.outputDir);

        if (session) {
          lastSavedSessionBodyRef.current = serializeSessionBody(session);
          setActiveTab(session.activeTab);
          setMetadataRestoredConfig(session.metadata);
          setMetadataPersistState(session.metadata);

          const ffprobe = payload.ffmpeg?.ffprobePath ?? "";
          const ffmpegExe = payload.ffmpeg?.ffmpegPath ?? "";
          const encoders = payload.ffmpeg?.encoders ?? [];

          const [
            convertProbedMap,
            joinProbedMap,
            toolsProbedMap,
            trimCover,
            convertCover,
            toolsCover,
          ] = await Promise.all([
            probeExistingMediaMap(
              ffprobe,
              session.convert.items.map((i) => i.inputPath),
              missingSet,
              appendLog,
            ),
            probeExistingMediaMap(
              ffprobe,
              session.join.clips.map((c) => c.inputPath),
              missingSet,
              appendLog,
            ),
            session.tools.inputPath
              ? probeExistingMediaMap(
                  ffprobe,
                  [session.tools.inputPath],
                  missingSet,
                  appendLog,
                )
              : Promise.resolve(new Map<string, MediaInfo>()),
            restorePersistedCover(session.trim.cover, missingSet),
            restorePersistedCover(session.convert.cover, missingSet),
            restorePersistedCover(session.tools.cover, missingSet),
          ]);
          if (!active) return;

          const restoredConvertItems = restoreConvertItemsFromProbe(
            session.convert.items,
            convertProbedMap,
          );
          const restoredFocusedId =
            session.convert.focusedId &&
            restoredConvertItems.some((i) => i.id === session.convert.focusedId)
              ? session.convert.focusedId
              : (restoredConvertItems[0]?.id ?? null);
          setConvertState({
            mode: session.convert.mode,
            items: restoredConvertItems,
            focusedId: restoredFocusedId,
            format: effective.convertFormat,
            imageFormat: session.convert.imageFormat,
            imageQuality: session.convert.imageQuality,
            keepMetadata: session.convert.keepMetadata,
            reencode: session.convert.reencode,
            pattern: session.convert.pattern,
            cover: convertCover,
          });

          const restoredJoinClips = restoreJoinClipsFromProbe(
            session.join.clips,
            joinProbedMap,
          );
          setJoinState({
            clips: restoredJoinClips,
            presetMode: session.join.presetMode,
            format: effective.joinFormat,
            outputStem: session.join.outputStem,
          });
          if (ffmpegExe) {
            const thumbInputs = restoredJoinClips
              .filter((c) => !c.missing)
              .map((c) => ({ path: c.path, duration: c.duration }));
            if (thumbInputs.length > 0) {
              void tauriExtractJoinThumbnails(ffmpegExe, thumbInputs)
                .then((thumbs) => {
                  if (!active || Object.keys(thumbs).length === 0) return;
                  setJoinState((prev) => ({
                    ...prev,
                    clips: prev.clips.map((c) =>
                      thumbs[c.path] ? { ...c, thumbnail: thumbs[c.path] } : c,
                    ),
                  }));
                })
                .catch(() => {});
            }
          }

          const savedTools = session.tools;
          const restoredToolsVideo = savedTools.inputPath
            ? (toolsProbedMap.get(savedTools.inputPath.toLowerCase()) ?? null)
            : null;
          setMissingToolsPath(
            savedTools.inputPath && !restoredToolsVideo ? savedTools.inputPath : null,
          );
          setToolsState({
            video: restoredToolsVideo,
            subMode: savedTools.subMode,
            compressPreset: savedTools.compressPreset,
            targetSizeMb: savedTools.targetSizeMb,
            maxHeight: savedTools.maxHeight,
            allowUpscale: savedTools.allowUpscale,
            compressFormat: effective.toolsFormat,
            gifStart: savedTools.gifStart,
            gifEnd: savedTools.gifEnd,
            gifFps: savedTools.gifFps,
            gifWidth: savedTools.gifWidth,
            audioAction: savedTools.audioAction,
            audioExtractFormat: savedTools.audioExtractFormat,
            cover: toolsCover,
            outputStem: savedTools.outputStem,
          });

          const savedTrim = session.trim;
          const trimBase: TrimScreenState = {
            ...EMPTY_TRIM_STATE,
            format: effective.trimFormat,
            exact: savedTrim.exact,
            showWaveform: savedTrim.showWaveform,
            playbackSpeed: savedTrim.playbackSpeed,
            currentTime: savedTrim.currentTime,
            startTime: savedTrim.startTime,
            endTime: savedTrim.endTime,
            multiCut: savedTrim.multiCut,
            segments: savedTrim.segments.map((s) => ({ ...s })),
            activeSegmentId: savedTrim.activeSegmentId,
            exportMode: savedTrim.exportMode,
            skipCutParts: savedTrim.skipCutParts,
            outputStem: savedTrim.outputStem,
            cover: trimCover,
          };

          if (savedTrim.originalPath) {
            const trimMissing = missingSet.has(savedTrim.originalPath.toLowerCase());
            if (trimMissing) {
              pendingTrimRestoreRef.current = null;
              setMissingTrimPath(savedTrim.originalPath);
              setTrimState(trimBase);
            } else if (!ffmpegExe || !ffprobe) {
              setMissingTrimPath(null);
              pendingTrimRestoreRef.current = savedTrim;
              setTrimState(trimBase);
            } else {
              setMissingTrimPath(null);
              pendingTrimRestoreRef.current = savedTrim;
              setTrimState({ ...trimBase, prepStatus: "Preparing video…" });
              try {
                const gen = await tauriPrepareTrim({
                  ffmpegPath: ffmpegExe,
                  ffprobePath: ffprobe,
                  encoders,
                  filePath: savedTrim.originalPath,
                });
                if (active) {
                  trimGenRef.current = gen;
                }
              } catch (err) {
                pendingTrimRestoreRef.current = null;
                if (active) {
                  setMissingTrimPath(savedTrim.originalPath);
                  setTrimState(trimBase);
                  appendLog("warn", `Could not restore Trim video: ${String(err)}`);
                }
              }
            }
          } else {
            pendingTrimRestoreRef.current = null;
            setMissingTrimPath(null);
            setTrimState(trimBase);
          }

          if (missingPaths.length > 0) {
            appendLog(
              "warn",
              `Restored last session (${missingPaths.length} missing source file${missingPaths.length === 1 ? "" : "s"} flagged).`,
            );
          } else {
            appendLog("info", "Restored previous workspace session.");
          }
        }
      } catch (err) {
        if (active) {
          appendLog("error", `Startup detection failed: ${String(err)}`);
        }
      } finally {
        if (active) {
          sessionHydratedRef.current = true;
          setSessionHydrated(true);
          setStartupLoading(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [inTauri, applyStartupPayload, appendLog]);

  const sessionStateRef = useRef({
    activeTab,
    outputDir,
    trimState,
    convertState,
    joinState,
    toolsState,
    metadataPersistState,
    missingTrimPath,
    missingToolsPath,
  });
  sessionStateRef.current = {
    activeTab,
    outputDir,
    trimState,
    convertState,
    joinState,
    toolsState,
    metadataPersistState,
    missingTrimPath,
    missingToolsPath,
  };

  const buildCurrentSessionSnapshot = useCallback((): PersistedSession => {
    const s = sessionStateRef.current;
    return buildSessionSnapshot({
      activeTab: s.activeTab,
      outputDir: s.outputDir,
      trimState: s.trimState,
      convertState: s.convertState,
      joinState: s.joinState,
      toolsState: s.toolsState,
      missingTrimPath: s.missingTrimPath ?? pendingTrimRestoreRef.current?.originalPath ?? null,
      missingToolsPath: s.missingToolsPath,
      metadataState: {
        ...EMPTY_METADATA_STATE,
        mode: s.metadataPersistState.mode,
        outputDir: s.metadataPersistState.outputDir,
        preserveOrientation: s.metadataPersistState.preserveOrientation,
        preserveIcc: s.metadataPersistState.preserveIcc,
        items: s.metadataPersistState.itemPaths.map((path, idx) => ({
          id: `meta-${idx}`,
          path,
          fileName: "",
          ext: "",
          sizeBytes: 0,
          kind: "other",
          status: "ready",
          suggestedMode: s.metadataPersistState.mode,
          findings: [],
        })),
      },
    });
  }, []);

  // Web-mode localStorage hydration (NEVER auto-runs pending queue jobs on load)
  useEffect(() => {
    if (inTauri || sessionHydratedRef.current) return;
    const savedSession = readStoredWebSession();
    const savedQueue = readStoredWebQueue();

    if (savedQueue.length > 0) {
      const missingPaths = Array.from(
        new Set(savedQueue.flatMap((j) => j.missingSources ?? [])),
      );
      webQueueJobsRef.current = savedQueue;
      setQueueState({
        jobs: savedQueue,
        running: false,
        activeJobId: null,
        pauseAfterCurrent: false,
        missingSessionPaths: missingPaths,
      });
    }

    if (savedSession) {
      lastSavedSessionBodyRef.current = serializeSessionBody(savedSession);
      if (savedSession.activeTab) {
        setActiveTab(savedSession.activeTab);
      }
      if (typeof savedSession.outputDir === "string") {
        setOutputDir(savedSession.outputDir);
      }
      if (savedSession.trim) {
        const t = savedSession.trim;
        setTrimState((prev) => ({
          ...prev,
          currentTime: t.currentTime ?? prev.currentTime,
          startTime: t.startTime ?? prev.startTime,
          endTime: t.endTime ?? prev.endTime,
          multiCut: Boolean(t.multiCut),
          segments: Array.isArray(t.segments) && t.segments.length > 0 ? t.segments : prev.segments,
          activeSegmentId: t.activeSegmentId ?? prev.activeSegmentId,
          exportMode: t.exportMode ?? prev.exportMode,
          skipCutParts: t.skipCutParts ?? prev.skipCutParts,
          format: parseVideoFormat(t.format, prev.format),
          exact: Boolean(t.exact),
          outputStem: t.outputStem || prev.outputStem,
          showWaveform: t.showWaveform ?? prev.showWaveform,
          playbackSpeed: t.playbackSpeed ?? prev.playbackSpeed,
        }));
        if (t.originalPath) {
          setMissingTrimPath(t.originalPath);
        }
      }
      if (savedSession.convert) {
        const c = savedSession.convert;
        const restoredItems: ConvertItem[] = Array.isArray(c.items)
          ? c.items.map((item) => ({
              id: item.id,
              media: makeMissingMediaPlaceholder(item.inputPath, item.id),
              outputStem: item.outputStem,
              selected: Boolean(item.selected),
            }))
          : [];
        setConvertState((prev) => ({
          ...prev,
          mode: c.mode ?? prev.mode,
          items: restoredItems.length > 0 ? restoredItems : prev.items,
          focusedId: restoredItems.length > 0 ? (c.focusedId ?? restoredItems[0]?.id ?? null) : prev.focusedId,
          format: parseOutputFormat(c.format, prev.format),
          imageFormat: c.imageFormat ?? prev.imageFormat,
          imageQuality: c.imageQuality ?? prev.imageQuality,
          imageMaxDimension: c.imageMaxDimension ?? prev.imageMaxDimension ?? 0,
          keepMetadata: Boolean(c.keepMetadata),
          reencode: Boolean(c.reencode),
          pattern: c.pattern || prev.pattern,
        }));
      }
      if (savedSession.join) {
        const j = savedSession.join;
        const restoredClips = Array.isArray(j.clips)
          ? j.clips.map((clip) => makeMissingMediaPlaceholder(clip.inputPath, clip.id))
          : [];
        setJoinState((prev) => ({
          ...prev,
          clips: restoredClips.length > 0 ? restoredClips : prev.clips,
          presetMode: j.presetMode ?? prev.presetMode,
          format: parseVideoFormat(j.format, prev.format),
          outputStem: j.outputStem || prev.outputStem,
        }));
      }
      if (savedSession.tools) {
        const tl = savedSession.tools;
        setToolsState((prev) => ({
          ...prev,
          subMode: tl.subMode ?? prev.subMode,
          compressPreset: tl.compressPreset ?? prev.compressPreset,
          targetSizeMb: tl.targetSizeMb ?? prev.targetSizeMb,
          maxHeight: tl.maxHeight ?? prev.maxHeight,
          allowUpscale: Boolean(tl.allowUpscale),
          compressFormat: tl.compressFormat === "mkv" ? "mkv" : "mp4",
          gifStart: tl.gifStart ?? prev.gifStart,
          gifEnd: tl.gifEnd ?? prev.gifEnd,
          gifFps: tl.gifFps ?? prev.gifFps,
          gifWidth: tl.gifWidth ?? prev.gifWidth,
          audioAction: tl.audioAction ?? prev.audioAction,
          audioExtractFormat: tl.audioExtractFormat ?? prev.audioExtractFormat,
          transform: tl.transform ?? prev.transform,
          outputStem: tl.outputStem || prev.outputStem,
        }));
        if (tl.inputPath) {
          setMissingToolsPath(tl.inputPath);
        }
      }
      if (savedSession.metadata) {
        setMetadataRestoredConfig(savedSession.metadata);
        setMetadataPersistState(savedSession.metadata);
      }
      appendLog(
        "info",
        `Restored web session from localStorage${savedQueue.length > 0 ? ` (${savedQueue.length} queued job${savedQueue.length === 1 ? "" : "s"} paused — re-attach files and click Start Queue)` : ""}.`,
      );
    }

    sessionHydratedRef.current = true;
    setSessionHydrated(true);
  }, [inTauri, appendLog]);

  // Persist web queue changes immediately to localStorage (only after hydrated state commits)
  useEffect(() => {
    if (inTauri || !sessionHydrated) return;
    writeStoredWebQueue(queueState.jobs);
  }, [inTauri, sessionHydrated, queueState.jobs]);

  // Debounced auto-save for persisted workspace session (Tauri + Web localStorage)
  useEffect(() => {
    if (!sessionHydrated) return;
    const snap = buildCurrentSessionSnapshot();
    const serializedBody = serializeSessionBody(snap);
    if (serializedBody === lastSavedSessionBodyRef.current) return;

    const timer = window.setTimeout(() => {
      const latest = buildCurrentSessionSnapshot();
      const latestBody = serializeSessionBody(latest);
      if (latestBody === lastSavedSessionBodyRef.current) return;
      lastSavedSessionBodyRef.current = latestBody;
      if (inTauri) {
        void tauriSaveSession(latest).catch((err) => {
          appendLog("warn", `Could not save session: ${String(err)}`);
        });
      } else {
        writeStoredWebSession(latest);
      }
    }, 400);

    return () => window.clearTimeout(timer);
  }, [
    inTauri,
    sessionHydrated,
    activeTab,
    outputDir,
    trimState,
    convertState,
    joinState,
    toolsState,
    metadataPersistState,
    missingTrimPath,
    missingToolsPath,
    buildCurrentSessionSnapshot,
    appendLog,
  ]);

  // Flush session snapshot & warn if closing tab mid-export
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (sessionHydrated) {
        const latest = buildCurrentSessionSnapshot();
        lastSavedSessionBodyRef.current = serializeSessionBody(latest);
        if (inTauri) {
          void tauriSaveSession(latest).catch(() => {});
        } else {
          writeStoredWebSession(latest);
          writeStoredWebQueue(webQueueJobsRef.current);
        }
      }
      if (!inTauri && (queueRunningRef.current || metadataBusy)) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [inTauri, sessionHydrated, metadataBusy, buildCurrentSessionSnapshot]);

  // Fire a single OS/browser notification when a queued batch finishes draining
  const prevQueueRunningRef = useRef<boolean>(false);
  useEffect(() => {
    const wasRunning = prevQueueRunningRef.current;
    prevQueueRunningRef.current = queueState.running;
    if (!wasRunning || queueState.running) return;
    if (settings.notifyOnQueueComplete === false) return;

    const completed = queueState.jobs.filter((j) => j.status === "completed").length;
    const failed = queueState.jobs.filter((j) => j.status === "failed").length;
    const cancelled = queueState.jobs.filter((j) => j.status === "cancelled").length;
    if (completed + failed + cancelled === 0) return;

    const summary = formatQueueCompleteSummary({ completed, failed, cancelled });
    appendLog(failed > 0 ? "warn" : "success", `${summary.title}: ${summary.body}`);

    if (typeof window !== "undefined" && "Notification" in window) {
      if (Notification.permission === "granted") {
        try {
          const n = new Notification(summary.title, { body: summary.body });
          n.onclick = () => {
            window.focus();
            n.close();
          };
        } catch {
          // Notification API may be restricted in sandboxed frames
        }
      } else if (Notification.permission === "default" && !inTauri) {
        void Notification.requestPermission().catch(() => {});
      }
    }
  }, [queueState.running, queueState.jobs, settings.notifyOnQueueComplete, inTauri, appendLog]);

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
          const pending = pendingTrimRestoreRef.current;
          const isRestoringThisClip = Boolean(
            pending?.originalPath &&
              pending.originalPath.toLowerCase() === orig.path.toLowerCase(),
          );
          if (isRestoringThisClip) {
            pendingTrimRestoreRef.current = null;
          }
          setTrimTimeError(null);
          if (isRestoringThisClip && pending) {
            const applied = applyTrimRestoreToReadyState(pending, dur, orig.stem);
            setTrimState((prev) => ({
              ...prev,
              video: orig,
              workingVideo: work,
              workingRaw: e.payload.working,
              prepStatus: "Loading preview…",
              keyframesLoading: true,
              thumbnails: [],
              waveform: [],
              currentTime: applied.currentTime,
              startTime: applied.startTime,
              endTime: applied.endTime,
              multiCut: applied.multiCut,
              segments: applied.segments,
              activeSegmentId: applied.activeSegmentId,
              exportMode: applied.exportMode,
              skipCutParts: applied.skipCutParts,
              exact: applied.exact,
              outputStem: applied.outputStem,
              showWaveform: applied.showWaveform,
              playbackSpeed: applied.playbackSpeed,
            }));
          } else {
            const initSegs = createInitialSegments(0, dur);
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
          }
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
          const pendingPath = pendingTrimRestoreRef.current?.originalPath ?? null;
          pendingTrimRestoreRef.current = null;
          if (pendingPath) {
            setMissingTrimPath(pendingPath);
          }
          setTrimState((prev) => ({ ...prev, prepStatus: null }));
          appendLog("error", `Trim load error: ${e.payload.message}`);
        }),
      );
      unlisteners.push(
        await onQueueUpdated((payload) => {
          setQueueState(payload);
        }),
      );
      unlisteners.push(
        await onConfirmCloseWhileRunning(() => {
          setCloseConfirmOpen(true);
        }),
      );
    })();

    return () => {
      for (const u of unlisteners) u();
    };
  }, [inTauri, appendLog, recordRecentFiles]);

  const loadTrimBrowserFile = useCallback(
    async (file: File) => {
      pendingTrimRestoreRef.current = null;
      setMissingTrimPath(null);
      setTrimTimeError(null);
      const gen = (trimGenRef.current += 1);
      webFilesRef.current.set(file.name, file);
      const memWarn = getBrowserMemoryWarning(file.size);
      if (memWarn) appendLog("warn", `${file.name}: ${memWarn}`);

      setTrimState((prev) => ({
        ...EMPTY_TRIM_STATE,
        format: prev.format,
        exact: prev.exact,
        showWaveform: prev.showWaveform,
        playbackSpeed: prev.playbackSpeed,
        cover: prev.cover,
        prepStatus: "Reading file locally…",
      }));

      try {
        const { probeBrowserFile, extractWebWaveformPeaks } = await loadWebMediaProbe();
        const { media, previewUrl, playable } = await probeBrowserFile(file);
        if (gen !== trimGenRef.current) {
          URL.revokeObjectURL(previewUrl);
          return;
        }
        const dur = media.duration ?? 0;
        const initSegs = createInitialSegments(0, dur);
        setTrimState((prev) => ({
          ...prev,
          video: media,
          workingVideo: media,
          workingRaw: null,
          previewUrl: playable ? previewUrl : null,
          previewMode: playable ? "direct" : null,
          prepStatus: null,
          keyframesLoading: false,
          thumbnails: media.thumbnail ? [media.thumbnail] : [],
          waveform: [],
          currentTime: 0,
          startTime: 0,
          endTime: dur,
          multiCut: false,
          segments: initSegs,
          activeSegmentId: initSegs[0]?.id ?? null,
          exportMode: "merge",
          skipCutParts: true,
          outputStem: `${media.stem}_trimmed`,
        }));
        if (!playable) {
          appendLog(
            "warn",
            `${file.name}: Browser preview codec unavailable — you can still enter timestamps and export via ffmpeg.wasm.`,
          );
        } else {
          appendLog("info", `Loaded for Trim (browser local): ${file.name}`);
        }
        void extractWebWaveformPeaks(file, 80, media.duration)
          .then((peaks) => {
            if (!peaks || gen !== trimGenRef.current) return;
            setTrimState((prev) => ({ ...prev, waveform: peaks }));
          })
          .catch(() => {});
      } catch (err) {
        if (gen !== trimGenRef.current) return;
        setTrimState((prev) => ({ ...prev, prepStatus: null }));
        appendLog("error", `Could not load ${file.name}: ${String(err)}`);
      }
    },
    [appendLog],
  );

  const loadToolsBrowserFile = useCallback(
    async (file: File) => {
      setMissingToolsPath(null);
      webFilesRef.current.set(file.name, file);
      const memWarn = getBrowserMemoryWarning(file.size);
      if (memWarn) appendLog("warn", `${file.name}: ${memWarn}`);
      try {
        const { probeBrowserFile } = await loadWebMediaProbe();
        const { media, previewUrl } = await probeBrowserFile(file);
        setToolsPreviewUrl((prev) => {
          if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
          return previewUrl;
        });
        const origMb = media.sizeBytes / (1024 * 1024);
        const smartTargetMb =
          origMb > 0 ? Math.max(1, Math.min(25, Math.floor(origMb * 0.6))) : 10;
        setToolsState((prev) => {
          const suffix =
            prev.subMode === "gif"
              ? "_clip"
              : prev.subMode === "cover"
                ? "_thumbnail"
                : prev.subMode === "transform"
                  ? "_cropped"
                  : prev.subMode === "audio"
                    ? prev.audioAction === "remove"
                      ? "_muted"
                      : "_audio"
                    : "_compressed";
          return {
            ...prev,
            video: media,
            targetSizeMb: smartTargetMb,
            gifStart: 0,
            gifEnd: Math.min(10, Math.max(1, media.duration ?? 5)),
            outputStem: `${media.stem}${suffix}`,
          };
        });
        appendLog("info", `Loaded into Tools (browser local): ${file.name}`);
      } catch (err) {
        appendLog("error", `Could not inspect ${file.name}: ${String(err)}`);
      }
    },
    [appendLog],
  );

  const addConvertBrowserFiles = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      const probed: Array<{ item: ConvertItem; isImg: boolean }> = [];
      const { probeBrowserFile, isBrowserImageFile } = await loadWebMediaProbe();
      for (const file of files) {
        webFilesRef.current.set(file.name, file);
        const memWarn = getBrowserMemoryWarning(file.size);
        if (memWarn) appendLog("warn", `${file.name}: ${memWarn}`);
        try {
          const { media } = await probeBrowserFile(file);
          probed.push({
            isImg: isBrowserImageFile(file),
            item: {
              id: media.id,
              media,
              outputStem: `${media.stem}_converted`,
              selected: false,
            },
          });
        } catch (err) {
          appendLog("warn", `Could not inspect ${file.name}: ${String(err)}`);
        }
      }
      if (probed.length === 0) return;

      const cur = convertStateRef.current;
      const targetMode =
        cur.items.length === 0
          ? probed[0].isImg
            ? "image"
            : "media"
          : cur.mode;
      const matching = probed
        .filter((p) => (p.isImg ? "image" : "media") === targetMode)
        .map((p) => p.item);
      const rejected = probed.length - matching.length;
      if (rejected > 0) {
        appendLog(
          "warn",
          `Skipped ${rejected} ${targetMode === "image" ? "video/audio" : "image"} file(s) — Convert cannot mix videos and images in one batch. Clear the queue or switch modes.`,
        );
      }
      if (matching.length === 0) return;

      setConvertState((prev) => ({
        ...prev,
        mode: prev.items.length === 0 ? targetMode : prev.mode,
        items: [...prev.items, ...matching],
        focusedId: prev.focusedId ?? matching[0].id,
      }));
      if (activeTab !== "convert") setActiveTab("convert");
      appendLog(
        "info",
        `Added ${matching.length} ${targetMode === "image" ? "image" : "file"}(s) to Convert queue (browser local).`,
      );
    },
    [activeTab, appendLog],
  );

  const addJoinBrowserFiles = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      const newClips: MediaInfo[] = [];
      const { probeBrowserFile } = await loadWebMediaProbe();
      for (const file of files) {
        webFilesRef.current.set(file.name, file);
        const memWarn = getBrowserMemoryWarning(file.size);
        if (memWarn) appendLog("warn", `${file.name}: ${memWarn}`);
        try {
          const { media } = await probeBrowserFile(file);
          newClips.push(media);
        } catch (err) {
          appendLog("warn", `Could not inspect ${file.name}: ${String(err)}`);
        }
      }
      if (newClips.length === 0) return;
      setJoinState((prev) => {
        const combined = [...prev.clips, ...newClips];
        const shouldSeedStem =
          prev.clips.length === 0 || !prev.outputStem || prev.outputStem === "joined";
        return {
          ...prev,
          clips: combined,
          outputStem: shouldSeedStem ? `${combined[0].stem}_joined` : prev.outputStem,
        };
      });
      appendLog("info", `Added ${newClips.length} clip(s) to Join list (browser local).`);
    },
    [appendLog],
  );

  const loadTrimFile = useCallback(
    async (filePath: string) => {
      pendingTrimRestoreRef.current = null;
      setMissingTrimPath(null);
      if (!inTauri) {
        const { pickBrowserFiles } = await loadWebMediaProbe();
        const picked = await pickBrowserFiles({ accept: "video/*,audio/*,.mkv,.avi,.flv,.wmv,.ts,.m4v,.mov,.webm" });
        if (picked[0]) await loadTrimBrowserFile(picked[0]);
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
      loadTrimBrowserFile,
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
        const { pickBrowserFiles } = await loadWebMediaProbe();
        const picked = await pickBrowserFiles({
          accept: "video/*,audio/*,image/*,.mkv,.avi,.flv,.wmv,.ts,.m4v,.mov,.webm,.heic,.heif,.avif,.tif,.tiff",
          multiple: true,
        });
        if (picked.length > 0) await addConvertBrowserFiles(picked);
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
    [inTauri, addConvertBrowserFiles, ffprobePath, activeTab, appendLog, recordRecentFiles],
  );

  const addJoinPaths = useCallback(
    async (paths: string[]) => {
      if (!inTauri) {
        const { pickBrowserFiles } = await loadWebMediaProbe();
        const picked = await pickBrowserFiles({
          accept: "video/*,.mkv,.avi,.flv,.wmv,.ts,.m4v,.mov,.webm",
          multiple: true,
        });
        if (picked.length > 0) await addJoinBrowserFiles(picked);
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
    [inTauri, addJoinBrowserFiles, ffprobePath, settings.ffmpegPath, appendLog, recordRecentFiles],
  );

  const loadToolsFile = useCallback(
    async (filePath: string) => {
      setMissingToolsPath(null);
      if (!inTauri) {
        const { pickBrowserFiles } = await loadWebMediaProbe();
        const picked = await pickBrowserFiles({
          accept: "video/*,audio/*,.mkv,.avi,.flv,.wmv,.ts,.m4v,.mov,.webm",
        });
        if (picked[0]) await loadToolsBrowserFile(picked[0]);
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
                : toolsState.subMode === "transform"
                  ? "_cropped"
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
    [inTauri, loadToolsBrowserFile, ffprobePath, toolsState.subMode, toolsState.audioAction, appendLog, recordRecentFiles],
  );

  const handleOpenRecent = useCallback(
    (entry: RecentFileEntry) => {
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
    [activeTab, loadTrimFile, addJoinPaths, loadToolsFile, addConvertPaths],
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
        if (!ffmpegReady) {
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
  }, [inTauri, ffmpegReady, activeTab, loadTrimFile, addConvertPaths, addJoinPaths, loadToolsFile]);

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
      if (closeConfirmOpen) {
        if (e.key === "Escape" && !closeConfirmBusy) {
          e.preventDefault();
          setCloseConfirmOpen(false);
        }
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
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "l" || e.key === "L")) {
        e.preventDefault();
        setLogOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleInspector, toggleSidebar, shortcutHelpOpen, closeConfirmOpen, closeConfirmBusy]);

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
      void tauriCancelActiveJob()
        .then(setQueueState)
        .catch((err) => appendLog("error", `Could not cancel active export: ${String(err)}`));
      return;
    }
    webQueueCancelRef.current = true;
    void loadWasmBridge().then((m) => m.cancelWasmJob());
    stopTimer();
    setQueueState((prev) => ({
      ...prev,
      running: false,
      activeJobId: null,
      pauseAfterCurrent: false,
      jobs: prev.jobs.map((j) =>
        j.status === "running"
          ? { ...j, status: "cancelled", finishedAtMs: Date.now(), updatedAtMs: Date.now() }
          : j,
      ),
    }));
    setJob({ state: "cancelled", label: "Cancelled", progress: 0 });
    appendLog("warn", "Active browser job cancelled; WASM worker terminated.");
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
    queueRunning ||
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

  const captureCanvasFrameBlob = async (
    format: "png" | "jpg" | "webp",
    quality: "high" | "balanced" | "small",
  ): Promise<Blob | null> => {
    const videoEl = document.querySelector("video") as HTMLVideoElement | null;
    if (!videoEl || videoEl.readyState < 2 || videoEl.videoWidth <= 0 || videoEl.videoHeight <= 0) {
      return null;
    }
    const canvas = document.createElement("canvas");
    canvas.width = videoEl.videoWidth;
    canvas.height = videoEl.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    const mime = getSnapshotMimeType(format);
    const q = format === "png" ? undefined : getSnapshotQualityValue(quality);
    return new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), mime, q),
    );
  };

  const handleSaveTrimFrame = async (
    timestamp: number,
    options?: { format: "png" | "jpg" | "webp"; quality: "high" | "balanced" | "small" },
  ) => {
    const active = trimState.video ?? trimState.workingVideo;
    if (!active) return;
    const format = options?.format ?? "png";
    const quality = options?.quality ?? "high";
    const stem = `${active.stem}_frame_${Math.max(0, Math.round(timestamp * 1000))}`;
    if (!inTauri) {
      try {
        const blob = await captureCanvasFrameBlob(format, quality);
        if (blob) {
          const fileName = `${stem}.${format}`;
          triggerBrowserDownload(blob, fileName);
          setJob({
            state: "success",
            label: "Frame saved",
            progress: 100,
            outputPath: fileName,
            outputCount: 1,
          });
          appendLog("success", `Saved ${format.toUpperCase()} frame via Canvas: ${fileName}`);
          return;
        }
      } catch (err) {
        appendLog("warn", `Canvas frame capture failed, falling back to ffmpeg.wasm: ${String(err)}`);
      }
      const webFile = webFilesRef.current.get(active.path) ?? webFilesRef.current.get(active.fileName);
      if (!webFile) {
        appendLog("error", "Could not capture frame: re-attach the source video first.");
        return;
      }
      setJob({ state: "running", label: `Extracting ${format.toUpperCase()} frame…`, progress: 0 });
      try {
        const { extractFrameWasm } = await loadWasmBridge();
        const res = await extractFrameWasm(
          webFile,
          timestamp,
          format,
          quality,
          (lvl, txt) => appendLog(lvl, txt),
          (pct, lbl) => setJob({ state: "running", label: lbl ?? `Extracting ${format.toUpperCase()} frame…`, progress: pct }),
        );
        triggerBrowserDownload(res.blob, res.fileName);
        setJob({
          state: "success",
          label: "Frame saved",
          progress: 100,
          outputPath: res.fileName,
          outputCount: 1,
        });
        appendLog("success", `Saved ${format.toUpperCase()} frame via ffmpeg.wasm: ${res.fileName}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setJob({ state: "error", label: "Frame failed", progress: 0, errorMessage: msg });
        appendLog("error", `Could not extract frame: ${msg}`);
      }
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
        format,
        quality,
      });
      if (!queueRunningRef.current) {
        setJob({
          state: "success",
          label: "Frame saved",
          progress: 100,
          outputPath: savedPath,
          outputCount: 1,
        });
      }
      appendLog("success", `Saved ${format.toUpperCase()} frame: ${savedPath}`);
    } catch (err) {
      appendLog("error", `Could not save frame: ${String(err)}`);
    }
  };

  const handleCopyTrimFrame = async (timestamp: number): Promise<boolean> => {
    try {
      let blob = await captureCanvasFrameBlob("png", "high");
      if (!blob && !inTauri) {
        const active = trimState.video ?? trimState.workingVideo;
        const webFile = active
          ? webFilesRef.current.get(active.path) ?? webFilesRef.current.get(active.fileName)
          : undefined;
        if (webFile) {
          const { extractFrameWasm } = await loadWasmBridge();
          const res = await extractFrameWasm(
            webFile,
            timestamp,
            "png",
            "high",
            (lvl, txt) => appendLog(lvl, txt),
          );
          blob = res.blob;
        }
      }
      if (!blob || !navigator.clipboard || typeof ClipboardItem === "undefined") {
        appendLog("warn", "Clipboard image copy is unavailable in this browser context.");
        return false;
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      appendLog("success", `Copied frame at ${fmtTime(timestamp)} to clipboard.`);
      return true;
    } catch (err) {
      appendLog("warn", `Could not copy frame to clipboard: ${String(err)}`);
      return false;
    }
  };

  const handleSaveTrimBurst = async (options: {
    format: "png" | "jpg" | "webp";
    quality: "high" | "balanced" | "small";
    timestamps: number[];
  }) => {
    const active = trimState.video ?? trimState.workingVideo;
    if (!active || options.timestamps.length === 0) return;

    if (inTauri) {
      if (!settings.ffmpegPath) return;
      setJob({
        state: "running",
        label: `Saving ${options.timestamps.length} frames…`,
        progress: 0,
      });
      let savedCount = 0;
      let lastPath = "";
      for (let i = 0; i < options.timestamps.length; i += 1) {
        const ts = options.timestamps[i];
        const stem = `${active.stem}_burst_${String(i + 1).padStart(3, "0")}_${Math.round(ts * 1000)}ms`;
        try {
          lastPath = await tauriSaveFrame({
            ffmpegPath: settings.ffmpegPath,
            inputPath: trimState.video?.path ?? active.path,
            timestamp: ts,
            outputStem: stem,
            outputDir,
            format: options.format,
            quality: options.quality,
          });
          savedCount += 1;
        } catch (err) {
          appendLog("warn", `Frame ${i + 1} failed: ${String(err)}`);
        }
        setJob({
          state: "running",
          label: `Saving frame ${i + 1} / ${options.timestamps.length}…`,
          progress: Math.round(((i + 1) / options.timestamps.length) * 100),
        });
      }
      setJob({
        state: savedCount > 0 ? "success" : "error",
        label: `Saved ${savedCount} frames`,
        progress: 100,
        outputPath: lastPath || undefined,
        outputCount: savedCount,
      });
      return;
    }

    const webFile = webFilesRef.current.get(active.path) ?? webFilesRef.current.get(active.fileName);
    if (!webFile) {
      appendLog("error", "Re-attach the source video before running a frame burst.");
      return;
    }
    const entries: ZipEntryInput[] = [];
    setJob({
      state: "running",
      label: `Extracting ${options.timestamps.length} frames…`,
      progress: 0,
    });
    try {
      const [{ extractFrameWasm }, { downloadEntriesAsZip }] = await Promise.all([
        loadWasmBridge(),
        loadWebMediaProbe(),
      ]);
      for (let i = 0; i < options.timestamps.length; i += 1) {
        const ts = options.timestamps[i];
        const res = await extractFrameWasm(
          webFile,
          ts,
          options.format,
          options.quality,
          (lvl, txt) => appendLog(lvl, txt),
        );
        entries.push({
          fileName: `${active.stem}_burst_${String(i + 1).padStart(3, "0")}.${options.format}`,
          blob: res.blob,
        });
        setJob({
          state: "running",
          label: `Extracting frame ${i + 1} / ${options.timestamps.length}…`,
          progress: Math.round(((i + 1) / options.timestamps.length) * 100),
        });
      }
      const zipName = await downloadEntriesAsZip(entries, `${active.stem}_frames.zip`);
      setJob({
        state: "success",
        label: `Burst saved (${entries.length} frames)`,
        progress: 100,
        outputPath: zipName,
        outputCount: entries.length,
      });
      appendLog("success", `Saved ${entries.length} burst frames into ${zipName}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setJob({ state: "error", label: "Burst failed", progress: 0, errorMessage: msg });
      appendLog("error", `Frame burst failed: ${msg}`);
    }
  };

  const handleRetryMissingTrim = useCallback(async () => {
    if (!missingTrimPath || !inTauri || !ffprobePath || !settings.ffmpegPath) return;
    try {
      const res = await tauriProbeFiles(ffprobePath, [missingTrimPath]);
      if (res.probed.length === 0) {
        appendLog("warn", `Source file is still missing: ${missingTrimPath}`);
        return;
      }
      pendingTrimRestoreRef.current = {
        originalPath: missingTrimPath,
        currentTime: trimState.currentTime,
        startTime: trimState.startTime,
        endTime: trimState.endTime,
        multiCut: trimState.multiCut,
        segments: trimState.segments.map((s) => ({ ...s })),
        activeSegmentId: trimState.activeSegmentId,
        exportMode: trimState.exportMode,
        skipCutParts: trimState.skipCutParts,
        format: trimState.format,
        exact: trimState.exact,
        outputStem: trimState.outputStem,
        cover: trimState.cover
          ? {
              imagePath: trimState.cover.imagePath,
              mode: trimState.cover.mode,
              durationSec: trimState.cover.durationSec,
            }
          : null,
        showWaveform: trimState.showWaveform,
        playbackSpeed: trimState.playbackSpeed,
      };
      setMissingTrimPath(null);
      setTrimState((prev) => ({ ...prev, prepStatus: "Preparing video…" }));
      const gen = await tauriPrepareTrim({
        ffmpegPath: settings.ffmpegPath,
        ffprobePath,
        encoders: settings.encoders,
        filePath: missingTrimPath,
      });
      trimGenRef.current = gen;
    } catch (err) {
      pendingTrimRestoreRef.current = null;
      appendLog("warn", `Could not reload Trim file: ${String(err)}`);
    }
  }, [
    missingTrimPath,
    inTauri,
    ffprobePath,
    settings.ffmpegPath,
    settings.encoders,
    trimState,
    appendLog,
  ]);

  const trimPrepStatusRef = useRef<string | null>(null);
  trimPrepStatusRef.current = trimState.prepStatus;
  const autoTrimPrepStartedForRef = useRef<string | null>(null);

  // Auto-prepare a staged Trim clip once FFmpeg becomes ready after startup
  useEffect(() => {
    if (!inTauri || !settings.ffmpegPath || !ffprobePath) return;
    const pending = pendingTrimRestoreRef.current;
    if (!pending?.originalPath || trimState.video || missingTrimPath) {
      autoTrimPrepStartedForRef.current = null;
      return;
    }
    const filePath = pending.originalPath;
    if (
      trimPrepStatusRef.current ||
      autoTrimPrepStartedForRef.current === filePath
    ) {
      return;
    }
    let active = true;
    autoTrimPrepStartedForRef.current = filePath;
    setTrimState((prev) => ({ ...prev, prepStatus: "Preparing video…" }));
    void tauriPrepareTrim({
      ffmpegPath: settings.ffmpegPath,
      ffprobePath,
      encoders: settings.encoders,
      filePath,
    })
      .then((gen) => {
        if (active) trimGenRef.current = gen;
      })
      .catch((err) => {
        autoTrimPrepStartedForRef.current = null;
        pendingTrimRestoreRef.current = null;
        if (active) {
          setMissingTrimPath(filePath);
          setTrimState((prev) => ({ ...prev, prepStatus: null }));
          appendLog("warn", `Could not restore Trim video: ${String(err)}`);
        }
      });
    return () => {
      active = false;
    };
  }, [
    inTauri,
    settings.ffmpegPath,
    ffprobePath,
    settings.encoders,
    trimState.video,
    missingTrimPath,
    appendLog,
  ]);

  const handleRetryMissingConvertItem = useCallback(
    async (id: string, inputPath: string) => {
      if (!inTauri || !ffprobePath) return;
      try {
        const res = await tauriProbeFiles(ffprobePath, [inputPath]);
        if (res.probed.length === 0) {
          appendLog("warn", `Source file is still missing: ${inputPath}`);
          return;
        }
        const media = { ...toMediaInfo(res.probed[0]), id };
        setConvertState((prev) => ({
          ...prev,
          items: prev.items.map((item) =>
            item.id === id ? { ...item, media } : item,
          ),
        }));
        appendLog("info", `Restored Convert item: ${media.fileName}`);
      } catch (err) {
        appendLog("warn", `Could not reload Convert item: ${String(err)}`);
      }
    },
    [inTauri, ffprobePath, appendLog],
  );

  const handleRetryMissingJoinClip = useCallback(
    async (id: string, inputPath: string) => {
      if (!inTauri || !ffprobePath) return;
      try {
        const res = await tauriProbeFiles(ffprobePath, [inputPath]);
        if (res.probed.length === 0) {
          appendLog("warn", `Source file is still missing: ${inputPath}`);
          return;
        }
        const media = { ...toMediaInfo(res.probed[0]), id };
        setJoinState((prev) => ({
          ...prev,
          clips: prev.clips.map((clip) => (clip.id === id ? media : clip)),
        }));
        appendLog("info", `Restored Join clip: ${media.fileName}`);
      } catch (err) {
        appendLog("warn", `Could not reload Join clip: ${String(err)}`);
      }
    },
    [inTauri, ffprobePath, appendLog],
  );

  const handleRetryMissingTools = useCallback(async () => {
    if (!missingToolsPath || !inTauri || !ffprobePath) return;
    try {
      const res = await tauriProbeFiles(ffprobePath, [missingToolsPath]);
      if (res.probed.length === 0) {
        appendLog("warn", `Source file is still missing: ${missingToolsPath}`);
        return;
      }
      const media = toMediaInfo(res.probed[0]);
      setMissingToolsPath(null);
      setToolsState((prev) => ({
        ...prev,
        video: media,
        outputStem: prev.outputStem || `${media.stem}_compressed`,
      }));
      appendLog("info", `Restored Video Utility file: ${media.fileName}`);
    } catch (err) {
      appendLog("warn", `Could not reload Video Utility file: ${String(err)}`);
    }
  }, [missingToolsPath, inTauri, ffprobePath, appendLog]);

  const executeWebQueuePayload = useCallback(
    async (
      payload: QueuedJobRecord["payload"],
      onProgress: (pct: number, label?: string) => void,
    ): Promise<{ outputPath: string; outputCount: number }> => {
      const taken = new Set<string>();
      lastBatchZipRef.current = null;
      setLastBatchZipCount(0);
      const getFile = (p: string): File => {
        const hit = webFilesRef.current.get(p);
        if (!hit) {
          throw new Error(
            `Source file not attached in browser memory: ${p.split(/[\\/]/).pop() || p}. Re-attach the file and click Retry.`,
          );
        }
        return hit;
      };

      const retainBatchZip = (name: string, entries: ZipEntryInput[]) => {
        const total = entries.reduce((sum, e) => sum + e.blob.size, 0);
        if (entries.length >= 2 && total <= MAX_RETAINED_BATCH_ZIP_BYTES) {
          lastBatchZipRef.current = { name, entries };
          setLastBatchZipCount(entries.length);
        } else {
          lastBatchZipRef.current = null;
          setLastBatchZipCount(0);
        }
      };

      if (payload.kind === "convertImages") {
        const { convertImageClientSide } = await loadWasmBridge();
        let lastName = "";
        let count = 0;
        const batchEntries: ZipEntryInput[] = [];
        const maxDim = convertStateRef.current.imageMaxDimension ?? 0;
        for (let i = 0; i < payload.items.length; i += 1) {
          if (webQueueCancelRef.current) throw new Error("Cancelled by user");
          const item = payload.items[i];
          const file = getFile(item.inputPath);
          const unique = resolveUniqueFilename(item.outputStem || "image", payload.ext, taken);
          const res = await convertImageClientSide(
            file,
            {
              targetExt: payload.ext as Parameters<typeof convertImageClientSide>[1]["targetExt"],
              quality: payload.quality as Parameters<typeof convertImageClientSide>[1]["quality"],
              maxDimension: maxDim,
              keepMetadata: payload.keepMetadata,
              outputStem: unique.finalStem,
            },
            (lvl, txt) => appendLog(lvl, txt),
            (p) =>
              onProgress(
                Math.round(((i + p / 100) / Math.max(1, payload.items.length)) * 100),
                `Converting ${unique.fileName}`,
              ),
          );
          batchEntries.push({ fileName: unique.fileName, blob: res.blob });
          triggerBrowserDownload(res.blob, unique.fileName);
          lastName = unique.fileName;
          count += 1;
        }
        retainBatchZip("purecut-converted-images.zip", batchEntries);
        return { outputPath: lastName, outputCount: count };
      }

      if (payload.kind === "convertMedia") {
        const { convertMediaWasm } = await loadWasmBridge();
        let lastName = "";
        let count = 0;
        const batchEntries: ZipEntryInput[] = [];
        for (let i = 0; i < payload.items.length; i += 1) {
          if (webQueueCancelRef.current) throw new Error("Cancelled by user");
          const item = payload.items[i];
          const file = getFile(item.inputPath);
          const unique = resolveUniqueFilename(item.outputStem || "output", payload.ext, taken);
          const res = await convertMediaWasm(
            file,
            {
              ext: payload.ext as OutputFormat,
              reencode: payload.reencode,
              outputStem: unique.finalStem,
            },
            (lvl, txt) => appendLog(lvl, txt),
            (p) =>
              onProgress(
                Math.round(((i + p / 100) / Math.max(1, payload.items.length)) * 100),
                `Converting ${unique.fileName}`,
              ),
          );
          batchEntries.push({ fileName: unique.fileName, blob: res.blob });
          triggerBrowserDownload(res.blob, unique.fileName);
          lastName = unique.fileName;
          count += 1;
        }
        retainBatchZip("purecut-converted-media.zip", batchEntries);
        return { outputPath: lastName, outputCount: count };
      }

      if (payload.kind === "trimSegments") {
        const { trimSegmentsWasm } = await loadWasmBridge();
        const file = getFile(payload.originalPath);
        const results = await trimSegmentsWasm(
          file,
          {
            segments: payload.segments,
            merge: payload.merge,
            ext: payload.ext as VideoFormat,
            exact: payload.exact,
            outputStem: payload.outputStem || "trimmed",
          },
          (lvl, txt) => appendLog(lvl, txt),
          (p, lbl) => onProgress(p, lbl),
        );
        const batchEntries: ZipEntryInput[] = [];
        for (const res of results) {
          const base = res.fileName.replace(/\.[^.]+$/, "");
          const unique = resolveUniqueFilename(base, payload.ext, taken);
          batchEntries.push({ fileName: unique.fileName, blob: res.blob });
          triggerBrowserDownload(res.blob, unique.fileName);
        }
        retainBatchZip(`${payload.outputStem || "trimmed"}-parts.zip`, batchEntries);
        return {
          outputPath: batchEntries[batchEntries.length - 1]?.fileName ?? `${payload.outputStem}.${payload.ext}`,
          outputCount: results.length,
        };
      }

      if (payload.kind === "join") {
        const { joinClipsWasm } = await loadWasmBridge();
        const files = payload.inputPaths.map(getFile);
        const res = await joinClipsWasm(
          files,
          {
            ext: payload.ext as VideoFormat,
            allowReencode: payload.allowReencode,
            outputStem: payload.outputStem || "joined",
          },
          (lvl, txt) => appendLog(lvl, txt),
          (p, lbl) => onProgress(p, lbl),
        );
        triggerBrowserDownload(res.blob, res.fileName);
        return { outputPath: res.fileName, outputCount: 1 };
      }

      if (payload.kind === "compress") {
        const { compressVideoWasm } = await loadWasmBridge();
        const file = getFile(payload.inputPath);
        const res = await compressVideoWasm(
          file,
          {
            preset: payload.preset as Parameters<typeof compressVideoWasm>[1]["preset"],
            targetSizeMb: payload.targetSizeMb,
            maxHeight: payload.maxHeight,
            allowUpscale: payload.allowUpscale,
            ext: payload.ext as "mp4" | "mkv",
            outputStem: payload.outputStem || "compressed",
          },
          (lvl, txt) => appendLog(lvl, txt),
          (p, lbl) => onProgress(p, lbl),
        );
        triggerBrowserDownload(res.blob, res.fileName);
        return { outputPath: res.fileName, outputCount: 1 };
      }

      if (payload.kind === "gif") {
        const { exportGifWasm } = await loadWasmBridge();
        const file = getFile(payload.inputPath);
        const res = await exportGifWasm(
          file,
          {
            start: payload.start,
            end: payload.end,
            fps: payload.fps,
            width: payload.width,
            outputStem: payload.outputStem || "clip",
          },
          (lvl, txt) => appendLog(lvl, txt),
          (p, lbl) => onProgress(p, lbl),
        );
        triggerBrowserDownload(res.blob, res.fileName);
        return { outputPath: res.fileName, outputCount: 1 };
      }

      if (payload.kind === "audioTool") {
        const { audioToolWasm } = await loadWasmBridge();
        const file = getFile(payload.inputPath);
        const res = await audioToolWasm(
          file,
          {
            action: payload.action as Parameters<typeof audioToolWasm>[1]["action"],
            extractFormat: payload.extractFormat as Parameters<typeof audioToolWasm>[1]["extractFormat"],
            outputStem: payload.outputStem || "audio",
          },
          (lvl, txt) => appendLog(lvl, txt),
          (p, lbl) => onProgress(p, lbl),
        );
        triggerBrowserDownload(res.blob, res.fileName);
        return { outputPath: res.fileName, outputCount: 1 };
      }

      if (payload.kind === "transformVideo") {
        const [{ probeBrowserFile }, { transformVideoWasm }] = await Promise.all([
          loadWebMediaProbe(),
          loadWasmBridge(),
        ]);
        const file = getFile(payload.inputPath);
        const probed = await probeBrowserFile(file);
        const vs = firstStream(probed.media, "video");
        const rot = ([0, 90, 180, 270].includes(payload.rotation)
          ? payload.rotation
          : 0) as 0 | 90 | 180 | 270;
        const res = await transformVideoWasm({
          file,
          srcWidth: vs?.width ?? 1920,
          srcHeight: vs?.height ?? 1080,
          rotation: rot,
          flipH: payload.flipH,
          flipV: payload.flipV,
          cropX: payload.cropX,
          cropY: payload.cropY,
          cropW: payload.cropW,
          cropH: payload.cropH,
          ext: payload.ext === "mkv" ? "mkv" : "mp4",
          outputStem: payload.outputStem || "transformed",
          onLog: (lvl, txt) => appendLog(lvl, txt),
          onProgress: (p, lbl) => onProgress(p, lbl),
        });
        triggerBrowserDownload(res.blob, res.fileName);
        return { outputPath: res.fileName, outputCount: 1 };
      }

      throw new Error(
        "This tool job requires PureCut Desktop or a re-attached local file in browser mode.",
      );
    },
    [appendLog],
  );

  const runSingleJobNow = useCallback(
    async (
      input: NewQueueJobInput,
      mockPreview?: { label: string; cmd: string; outputPath: string },
    ) => {
      if (queueActionsDisabled) return;
      if (!inTauri) {
        const allAttached =
          input.sourcePaths.length > 0 &&
          input.sourcePaths.every((p) => webFilesRef.current.has(p));
        if (allAttached) {
          webQueueCancelRef.current = false;
          setJob({ state: "running", label: `${input.title}…`, progress: 0 });
          try {
            const res = await executeWebQueuePayload(input.payload, (pct, lbl) => {
              setJob({
                state: "running",
                label: lbl || `${input.title}…`,
                progress: pct,
              });
            });
            setJob({
              state: "success",
              label: "Export complete",
              progress: 100,
              outputPath: res.outputPath,
              outputCount: res.outputCount,
            });
            appendLog("success", `Downloaded ${res.outputCount} file(s): ${res.outputPath}`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            setJob({
              state: webQueueCancelRef.current ? "cancelled" : "error",
              label: webQueueCancelRef.current ? "Cancelled" : "Failed",
              progress: 0,
              errorMessage: msg,
            });
            appendLog("error", msg);
          }
          return;
        }
        if (mockPreview) {
          runMockExport(mockPreview.label, mockPreview.cmd, mockPreview.outputPath);
        }
        return;
      }
      setJob({ state: "running", label: `${input.title}…`, progress: 0 });
      try {
        const nextQueue = await tauriRunSingleJobNow(input);
        setQueueState(nextQueue);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setJob({
          state: "error",
          label: "Failed",
          progress: 0,
          errorMessage: msg,
        });
        appendLog("error", msg);
      }
    },
    [inTauri, queueActionsDisabled, executeWebQueuePayload, appendLog],
  );

  const enqueueQueueJob = useCallback(
    async (input: NewQueueJobInput) => {
      if (queueActionsDisabled) return;
      if (!inTauri) {
        const now = Date.now();
        const missing = input.sourcePaths.filter((p) => !webFilesRef.current.has(p));
        const record: QueuedJobRecord = {
          id: `web-job-${now}-${Math.random().toString(36).slice(2, 6)}`,
          createdAtMs: now,
          updatedAtMs: now,
          status: "pending",
          kind: input.payload.kind,
          title: input.title,
          subtitle: input.subtitle,
          sourcePaths: input.sourcePaths,
          missingSources: missing,
          payload: input.payload,
        };
        setQueueState((prev) => ({
          ...prev,
          jobs: [...prev.jobs, record],
        }));
        setDrawerTab("queue");
        setLogOpen(true);
        appendLog("info", `Queued: ${input.title} (${input.subtitle})`);
        return;
      }
      try {
        const nextQueue = await tauriEnqueueJob(input);
        setQueueState(nextQueue);
        setDrawerTab("queue");
        appendLog("info", `Queued: ${input.title} (${input.subtitle})`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        appendLog("error", `Could not add to queue: ${msg}`);
      }
    },
    [inTauri, queueActionsDisabled, appendLog],
  );

  const handleStartQueue = useCallback(async () => {
    if (queueActionsDisabled || queueStartPending) return;
    if (!inTauri) {
      const pendingList = webQueueJobsRef.current.filter((j) => j.status === "pending");
      if (pendingList.length === 0) return;
      webQueueCancelRef.current = false;
      webPauseAfterCurrentRef.current = false;
      setQueueStartPending(true);
      setQueueState((prev) => ({
        ...prev,
        running: true,
        pauseAfterCurrent: false,
      }));
      setQueueStartPending(false);

      try {
        for (const candidate of pendingList) {
          if (webQueueCancelRef.current || webPauseAfterCurrentRef.current) break;
          setQueueState((prev) => ({
            ...prev,
            running: true,
            activeJobId: candidate.id,
            jobs: prev.jobs.map((j) =>
              j.id === candidate.id
                ? { ...j, status: "running", startedAtMs: Date.now(), updatedAtMs: Date.now(), errorMessage: undefined }
                : j,
            ),
          }));
          setJob({ state: "running", label: `${candidate.title}…`, progress: 0 });
          try {
            const res = await executeWebQueuePayload(candidate.payload, (pct, lbl) => {
              setJob({
                state: "running",
                label: lbl || `${candidate.title}…`,
                progress: pct,
              });
            });
            setQueueState((prev) => ({
              ...prev,
              jobs: prev.jobs.map((j) =>
                j.id === candidate.id
                  ? {
                      ...j,
                      status: "completed",
                      finishedAtMs: Date.now(),
                      updatedAtMs: Date.now(),
                      outputPath: res.outputPath,
                      outputCount: res.outputCount,
                      missingSources: [],
                      errorMessage: undefined,
                    }
                  : j,
              ),
            }));
            setJob({
              state: "success",
              label: `${candidate.title} done`,
              progress: 100,
              outputPath: res.outputPath,
              outputCount: res.outputCount,
            });
            appendLog("success", `Queue finished: ${candidate.title} → ${res.outputPath}`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const cancelled = webQueueCancelRef.current;
            setQueueState((prev) => ({
              ...prev,
              jobs: prev.jobs.map((j) =>
                j.id === candidate.id
                  ? {
                      ...j,
                      status: cancelled ? "cancelled" : "failed",
                      finishedAtMs: Date.now(),
                      updatedAtMs: Date.now(),
                      errorMessage: msg,
                    }
                  : j,
              ),
            }));
            setJob({
              state: cancelled ? "cancelled" : "error",
              label: cancelled ? "Cancelled" : "Queue item failed",
              progress: 0,
              errorMessage: msg,
            });
            appendLog(cancelled ? "warn" : "error", `${candidate.title}: ${msg}`);
            if (cancelled) break;
          }
        }
      } finally {
        setQueueState((prev) => ({
          ...prev,
          running: false,
          activeJobId: null,
          pauseAfterCurrent: false,
        }));
      }
      return;
    }
    setQueueStartPending(true);
    try {
      const next = await tauriStartQueue();
      setQueueState(next);
    } catch (err) {
      appendLog("error", `Could not start queue: ${String(err)}`);
    } finally {
      setQueueStartPending(false);
    }
  }, [inTauri, queueActionsDisabled, queueStartPending, executeWebQueuePayload, appendLog]);

  const handlePauseQueue = useCallback(async () => {
    if (queueActionsDisabled) return;
    if (!inTauri) {
      webPauseAfterCurrentRef.current = true;
      setQueueState((prev) => ({ ...prev, pauseAfterCurrent: true }));
      appendLog("info", "Queue will pause after the current export finishes.");
      return;
    }
    try {
      const next = await tauriPauseQueue();
      setQueueState(next);
      appendLog("info", "Queue will pause after the current export finishes.");
    } catch (err) {
      appendLog("error", `Could not pause queue: ${String(err)}`);
    }
  }, [inTauri, queueActionsDisabled, appendLog]);

  const handleRetryQueueJob = useCallback(
    async (id: string) => {
      if (queueActionsDisabled) return;
      if (!inTauri) {
        setQueueState((prev) => ({
          ...prev,
          jobs: prev.jobs.map((j) =>
            j.id === id ? { ...j, status: "pending", errorMessage: undefined } : j,
          ),
        }));
        return;
      }
      try {
        const next = await tauriRetryQueueJob(id);
        setQueueState(next);
      } catch (err) {
        appendLog("error", `Could not retry job: ${String(err)}`);
      }
    },
    [inTauri, queueActionsDisabled, appendLog],
  );

  const handleMoveQueueJob = useCallback(
    async (id: string, delta: -1 | 1) => {
      if (queueActionsDisabled) return;
      if (!inTauri) {
        setQueueState((prev) => {
          const pending = prev.jobs.filter((j) => j.status === "pending");
          const idx = pending.findIndex((j) => j.id === id);
          const target = idx + delta;
          if (idx < 0 || target < 0 || target >= pending.length) return prev;
          const next = [...prev.jobs];
          const fromIdx = next.findIndex((j) => j.id === pending[idx].id);
          const toIdx = next.findIndex((j) => j.id === pending[target].id);
          const [moved] = next.splice(fromIdx, 1);
          next.splice(toIdx, 0, moved);
          return { ...prev, jobs: next };
        });
        return;
      }
      try {
        const next = await tauriMoveQueueJob(id, delta);
        setQueueState(next);
      } catch (err) {
        appendLog("error", `Could not reorder job: ${String(err)}`);
      }
    },
    [inTauri, queueActionsDisabled, appendLog],
  );

  const handleRemoveQueueJob = useCallback(
    async (id: string) => {
      if (queueActionsDisabled) return;
      if (!inTauri) {
        setQueueState((prev) => ({
          ...prev,
          jobs: prev.jobs.filter((j) => j.id !== id),
        }));
        return;
      }
      try {
        const next = await tauriRemoveQueueJob(id);
        setQueueState(next);
      } catch (err) {
        appendLog("error", `Could not remove job: ${String(err)}`);
      }
    },
    [inTauri, queueActionsDisabled, appendLog],
  );

  const handleClearFinishedQueue = useCallback(async () => {
    if (queueActionsDisabled) return;
    if (!inTauri) {
      setQueueState((prev) => ({
        ...prev,
        jobs: prev.jobs.filter((j) => j.status === "pending" || j.status === "running"),
      }));
      return;
    }
    try {
      const next = await tauriClearFinishedQueue();
      setQueueState(next);
    } catch (err) {
      appendLog("error", `Could not clear finished jobs: ${String(err)}`);
    }
  }, [inTauri, queueActionsDisabled, appendLog]);

  const handleDownloadBatchZip = useCallback(async () => {
    const batch = lastBatchZipRef.current;
    if (!batch || batch.entries.length < 2) return;
    try {
      const { downloadEntriesAsZip } = await loadWebMediaProbe();
      const zipName = await downloadEntriesAsZip(batch.entries, batch.name);
      appendLog("success", `Downloaded ZIP archive: ${zipName} (${batch.entries.length} files)`);
    } catch (err) {
      appendLog("error", `Could not build ZIP archive: ${String(err)}`);
    }
  }, [appendLog]);

  const handleReattachQueueJob = useCallback(
    async (id: string, missingPaths: string[]) => {
      if (inTauri || queueActionsDisabled) return;
      const { pickBrowserFiles } = await loadWebMediaProbe();
      const picked = await pickBrowserFiles({ multiple: true });
      if (picked.length === 0) return;

      const byBaseLower = new Map<string, File>();
      for (const file of picked) {
        webFilesRef.current.set(file.name, file);
        byBaseLower.set(file.name.toLowerCase(), file);
        const memWarn = getBrowserMemoryWarning(file.size);
        if (memWarn) appendLog("warn", `${file.name}: ${memWarn}`);
      }

      const matched = new Set<string>();
      for (const missingPath of missingPaths) {
        const baseName = (missingPath.split(/[\\/]/).pop() || missingPath).toLowerCase();
        const exactFile = byBaseLower.get(missingPath.toLowerCase()) ?? byBaseLower.get(baseName);
        if (exactFile) {
          webFilesRef.current.set(missingPath, exactFile);
          matched.add(missingPath);
        }
      }

      if (matched.size === 0 && missingPaths.length === 1 && picked.length === 1) {
        webFilesRef.current.set(missingPaths[0], picked[0]);
        matched.add(missingPaths[0]);
      }

      if (matched.size === 0) {
        appendLog(
          "warn",
          `No selected file matched missing source(s): ${missingPaths.map((p) => p.split(/[\\/]/).pop() || p).join(", ")}`,
        );
        return;
      }

      setQueueState((prev) => {
        const nextJobs = prev.jobs.map((j) => {
          if (j.id !== id) return j;
          const remaining = j.missingSources.filter((p) => !matched.has(p));
          return {
            ...j,
            status: j.status === "running" ? j.status : ("pending" as const),
            missingSources: remaining,
            updatedAtMs: Date.now(),
          };
        });
        const nextMissingSessionPaths = Array.from(
          new Set(nextJobs.flatMap((j) => j.missingSources)),
        );
        return {
          ...prev,
          jobs: nextJobs,
          missingSessionPaths: nextMissingSessionPaths,
        };
      });

      appendLog(
        "success",
        `Re-attached ${matched.size} missing file${matched.size === 1 ? "" : "s"} — job remains paused until you click Start Queue.`,
      );
    },
    [inTauri, queueActionsDisabled, appendLog],
  );

  const handleConfirmStopAndClose = useCallback(async () => {
    if (closeConfirmBusy) return;
    setCloseConfirmBusy(true);
    try {
      if (inTauri && sessionHydratedRef.current) {
        const latest = buildCurrentSessionSnapshot();
        lastSavedSessionBodyRef.current = serializeSessionBody(latest);
        await tauriSaveSession(latest).catch(() => {});
      }
      if (inTauri) {
        await tauriConfirmCloseAndSaveQueue();
      } else {
        setCloseConfirmOpen(false);
        setCloseConfirmBusy(false);
      }
    } catch (err) {
      setCloseConfirmBusy(false);
      appendLog("error", `Could not stop export and close: ${String(err)}`);
    }
  }, [closeConfirmBusy, inTauri, buildCurrentSessionSnapshot, appendLog]);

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

  const addImageUtilityFiles = useCallback(
    async (files: File[], append = false) => {
      const imageFiles = files.filter(
        (f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp|bmp|gif|avif|tiff?)$/i.test(f.name),
      );
      if (imageFiles.length === 0) {
        appendLog("warn", "Please choose image files (PNG, JPG, WebP, BMP, etc.).");
        return;
      }
      const { probeImageUtilityFile } = await loadImageUtilityEngine();
      const probed: ImageUtilityItem[] = [];
      for (const file of imageFiles) {
        try {
          probed.push(await probeImageUtilityFile(file));
        } catch (err) {
          appendLog("warn", `Could not read ${file.name}: ${String(err)}`);
        }
      }
      if (probed.length === 0) return;

      if (!append) {
        const cleared = clearImageUtilityHistory(imgHistoryRef.current, []);
        imgHistoryRef.current = cleared.stack;
        revokeBlobUrls(cleared.evictedUrls);
        setHistoryTick((t) => t + 1);
      }

      setImageUtilityState((prev) => {
        if (!append) {
          revokeBlobUrls(prev.items.map((i) => i.previewUrl));
        }
        const items = append ? [...prev.items, ...probed] : probed;
        const first = probed[0];
        const stem =
          prev.subMode === "crop-resize"
            ? prev.smartCrop.cropToolMode === "polygon"
              ? `${first.stem}_polygon`
              : prev.smartCrop.cropToolMode === "straighten"
                ? `${first.stem}_straightened`
                : `${first.stem}_edited`
            : prev.subMode === "passport"
              ? `${first.stem}_passport`
              : prev.subMode === "sheet"
                ? `${first.stem}_sheet`
                : `${first.stem}_batch`;
        return {
          ...prev,
          items,
          focusedId: append && prev.focusedId ? prev.focusedId : first.id,
          outputStem: append && prev.outputStem ? prev.outputStem : stem,
          smartCrop:
            append && prev.items.length > 0
              ? prev.smartCrop
              : {
                  ...prev.smartCrop,
                  straighten: {
                    ...prev.smartCrop.straighten,
                    initialized: false,
                    autoDetected: false,
                    previewMode: "corners",
                  },
                },
          resize:
            append && prev.items.length > 0
              ? prev.resize
              : {
                  ...prev.resize,
                  width: first.width,
                  height: first.height,
                  crop: { x: 0, y: 0, w: 1, h: 1 },
                  outputOverride: false,
                  aspect: "free",
                  activePresetId: "orig",
                  presetEdge: 0,
                  autoDetected: false,
                },
        };
      });
      appendLog("info", `Loaded ${probed.length} image${probed.length === 1 ? "" : "s"} into Image Utility.`);
    },
    [appendLog],
  );

  const handleBrowseImageUtility = useCallback(
    async (append = false) => {
      const { pickBrowserFiles } = await loadWebMediaProbe();
      const picked = await pickBrowserFiles({
        accept: "image/*,.png,.jpg,.jpeg,.webp,.bmp,.avif,.tiff,.tif",
        multiple: true,
      });
      if (picked.length > 0) {
        await addImageUtilityFiles(picked, append);
      }
    },
    [addImageUtilityFiles],
  );

  const handleExportImageUtility = useCallback(async () => {
    const cur = imageUtilityStateRef.current;
    const activeItem =
      cur.items.find((i) => i.id === cur.focusedId) ?? cur.items[0] ?? null;
    if (!activeItem) return;

    let targetDir = "";
    if (inTauri) {
      targetDir = outputDir.trim();
      if (!targetDir) {
        const picked = await pickOutputFolderDialog();
        if (!picked) {
          appendLog("info", "Image Utility export cancelled (no output folder selected).");
          return;
        }
        targetDir = picked;
        setOutputDir(picked);
      }
    }

    const engine = await loadImageUtilityEngine();
    const ext = cur.outputFormat;
    if (cur.subMode === "batch") {
      setJob({
        state: "running",
        label: `Processing ${cur.items.length} image${cur.items.length === 1 ? "" : "s"}…`,
        progress: 0,
      });
      const used = new Set<string>();
      const entries: Array<{ fileName: string; blob: Blob }> = [];
      let savedCount = 0;
      let lastSavedPath = "";
      for (let i = 0; i < cur.items.length; i++) {
        const item = cur.items[i];
        try {
          const blob = await engine.renderBatchItemBlob(item, cur.batch.action, cur);
          const baseStem = applyBatchPattern(cur.batch.pattern || "{name}_{n}", item.stem, i);
          const resolved = resolveUniqueFilename(baseStem, ext, used);
          const fileName = resolved.fileName;
          used.add(fileName.toLowerCase());
          let displayOutput = fileName;
          if (inTauri) {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const savedPath = await tauriSaveImageBytes({
              outputDir: targetDir,
              outputStem: resolved.finalStem,
              ext,
              bytes,
            });
            lastSavedPath = savedPath;
            savedCount += 1;
            displayOutput = savedPath.split(/[\\/]/).pop() || fileName;
          } else {
            entries.push({ fileName, blob });
          }
          setImageUtilityState((prev) => ({
            ...prev,
            items: prev.items.map((it) =>
              it.id === item.id ? { ...it, status: "done", outputName: displayOutput, error: undefined } : it,
            ),
          }));
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setImageUtilityState((prev) => ({
            ...prev,
            items: prev.items.map((it) =>
              it.id === item.id ? { ...it, status: "error", error: msg } : it,
            ),
          }));
          appendLog("error", `Failed processing ${item.name}: ${msg}`);
        }
        setJob({
          state: "running",
          label: `Processed ${i + 1}/${cur.items.length}…`,
          progress: Math.round(((i + 1) / cur.items.length) * 100),
        });
      }

      if (inTauri) {
        if (savedCount > 0) {
          setJob({
            state: "success",
            label: `Exported ${savedCount} image${savedCount === 1 ? "" : "s"}`,
            progress: 100,
            outputPath: lastSavedPath,
            outputCount: savedCount,
          });
          appendLog("success", `Saved ${savedCount} image${savedCount === 1 ? "" : "s"} to ${targetDir}`);
        } else {
          setJob({
            state: "error",
            label: "Batch failed",
            progress: 0,
            errorMessage: "No images could be processed.",
          });
        }
        return;
      }

      if (entries.length === 1) {
        triggerBrowserDownload(entries[0].blob, entries[0].fileName);
        lastBatchZipRef.current = null;
        setLastBatchZipCount(0);
        setJob({
          state: "success",
          label: "Image exported",
          progress: 100,
          outputPath: entries[0].fileName,
          outputCount: 1,
        });
        appendLog("success", `Exported ${entries[0].fileName}`);
      } else if (entries.length >= 2) {
        const zipName = `purecut_images_${Date.now()}.zip`;
        const totalBytes = entries.reduce((sum, e) => sum + e.blob.size, 0);
        if (totalBytes <= MAX_RETAINED_BATCH_ZIP_BYTES) {
          lastBatchZipRef.current = { name: zipName, entries };
          setLastBatchZipCount(entries.length);
        } else {
          lastBatchZipRef.current = null;
          setLastBatchZipCount(0);
        }
        const { downloadEntriesAsZip } = await loadWebMediaProbe();
        await downloadEntriesAsZip(entries, zipName);
        setJob({
          state: "success",
          label: `Exported ${entries.length} images`,
          progress: 100,
          outputCount: entries.length,
        });
        appendLog("success", `Exported ${entries.length} images as ZIP.`);
      } else {
        setJob({
          state: "error",
          label: "Batch failed",
          progress: 0,
          errorMessage: "No images could be processed.",
        });
      }
      return;
    }

    setJob({ state: "running", label: "Rendering image…", progress: 40 });
    try {
      let blob: Blob;
      let outExt: string = ext;
      if (cur.subMode === "crop-resize" && cur.smartCrop.cropToolMode === "polygon") {
        outExt = ext === "webp" ? "webp" : "png";
        blob = await engine.renderPolygonMaskBlob(
          activeItem,
          cur.smartCrop.polygon,
          outExt as "png" | "webp",
          cur.outputQuality,
        );
      } else if (cur.subMode === "crop-resize" && cur.smartCrop.cropToolMode === "straighten") {
        blob = await engine.renderStraightenBlob(
          activeItem,
          cur.smartCrop.straighten,
          ext,
          cur.outputQuality,
        );
      } else if (cur.subMode === "crop-resize") {
        blob = await engine.renderResizeBlob(activeItem, cur.resize, ext, cur.outputQuality);
      } else if (cur.subMode === "passport") {
        blob = await engine.renderPassportBlob(activeItem, cur.passport, ext, cur.outputQuality);
      } else {
        blob = await engine.renderPrintSheetBlob(
          activeItem,
          cur.passport,
          cur.sheet,
          ext,
          cur.outputQuality,
        );
      }
      const cleanStem = (cur.outputStem || `${activeItem.stem}_edited`).trim();
      if (inTauri) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const savedPath = await tauriSaveImageBytes({
          outputDir: targetDir,
          outputStem: cleanStem,
          ext: outExt,
          bytes,
        });
        setJob({
          state: "success",
          label: "Image saved",
          progress: 100,
          outputPath: savedPath,
          outputCount: 1,
        });
        appendLog("success", `Saved ${savedPath}`);
        return;
      }
      const fileName = `${cleanStem}.${outExt}`;
      triggerBrowserDownload(blob, fileName);
      setJob({
        state: "success",
        label: "Image saved",
        progress: 100,
        outputPath: fileName,
        outputCount: 1,
      });
      appendLog("success", `Saved ${fileName}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setJob({ state: "error", label: "Export failed", progress: 0, errorMessage: msg });
      appendLog("error", `Image Utility export failed: ${msg}`);
    }
  }, [appendLog, inTauri, outputDir]);

  // Universal Undo/Redo actions driven by activeTab
  const canGlobalUndo = (() => {
    void historyTick;
    if (activeTab === "image-utility") return imgHistoryRef.current.past.length > 0;
    if (activeTab === "trim") return trimHistoryRef.current.past.length > 0;
    if (activeTab === "tools") return toolsHistoryRef.current.past.length > 0;
    if (activeTab === "convert") return convertHistoryRef.current.past.length > 0;
    if (activeTab === "join") return joinHistoryRef.current.past.length > 0;
    return false;
  })();

  const canGlobalRedo = (() => {
    void historyTick;
    if (activeTab === "image-utility") return imgHistoryRef.current.future.length > 0;
    if (activeTab === "trim") return trimHistoryRef.current.future.length > 0;
    if (activeTab === "tools") return toolsHistoryRef.current.future.length > 0;
    if (activeTab === "convert") return convertHistoryRef.current.future.length > 0;
    if (activeTab === "join") return joinHistoryRef.current.future.length > 0;
    return false;
  })();

  const handleGlobalUndo = useCallback(() => {
    if (activeTab === "image-utility") {
      const res = undoImageUtilityHistory(imgHistoryRef.current, imageUtilityStateRef.current);
      if (res.value) {
        imgHistoryRef.current = res.stack;
        revokeBlobUrls(res.evictedUrls);
        setImageUtilityState(res.value);
        setHistoryTick((t) => t + 1);
      }
    } else if (activeTab === "trim") {
      const res = undoHistory(trimHistoryRef.current, trimStateRef.current);
      if (res.value) {
        trimHistoryRef.current = res.stack;
        setTrimState(res.value);
        setHistoryTick((t) => t + 1);
      }
    } else if (activeTab === "tools") {
      const res = undoHistory(toolsHistoryRef.current, toolsStateRef.current);
      if (res.value) {
        toolsHistoryRef.current = res.stack;
        setToolsState(res.value);
        setHistoryTick((t) => t + 1);
      }
    } else if (activeTab === "convert") {
      const res = undoHistory(convertHistoryRef.current, convertStateRef.current);
      if (res.value) {
        convertHistoryRef.current = res.stack;
        setConvertState(res.value);
        setHistoryTick((t) => t + 1);
      }
    } else if (activeTab === "join") {
      const res = undoHistory(joinHistoryRef.current, joinStateRef.current);
      if (res.value) {
        joinHistoryRef.current = res.stack;
        setJoinState(res.value);
        setHistoryTick((t) => t + 1);
      }
    }
  }, [activeTab]);

  const handleGlobalRedo = useCallback(() => {
    if (activeTab === "image-utility") {
      const res = redoImageUtilityHistory(imgHistoryRef.current, imageUtilityStateRef.current);
      if (res.value) {
        imgHistoryRef.current = res.stack;
        revokeBlobUrls(res.evictedUrls);
        setImageUtilityState(res.value);
        setHistoryTick((t) => t + 1);
      }
    } else if (activeTab === "trim") {
      const res = redoHistory(trimHistoryRef.current, trimStateRef.current);
      if (res.value) {
        trimHistoryRef.current = res.stack;
        setTrimState(res.value);
        setHistoryTick((t) => t + 1);
      }
    } else if (activeTab === "tools") {
      const res = redoHistory(toolsHistoryRef.current, toolsStateRef.current);
      if (res.value) {
        toolsHistoryRef.current = res.stack;
        setToolsState(res.value);
        setHistoryTick((t) => t + 1);
      }
    } else if (activeTab === "convert") {
      const res = redoHistory(convertHistoryRef.current, convertStateRef.current);
      if (res.value) {
        convertHistoryRef.current = res.stack;
        setConvertState(res.value);
        setHistoryTick((t) => t + 1);
      }
    } else if (activeTab === "join") {
      const res = redoHistory(joinHistoryRef.current, joinStateRef.current);
      if (res.value) {
        joinHistoryRef.current = res.stack;
        setJoinState(res.value);
        setHistoryTick((t) => t + 1);
      }
    }
  }, [activeTab]);

  // Global Ctrl/Cmd+Z and Ctrl/Cmd+Y / Ctrl/Cmd+Shift+Z shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) {
        e.preventDefault();
        handleGlobalUndo();
      } else if (key === "y" || (key === "z" && e.shiftKey)) {
        e.preventDefault();
        handleGlobalRedo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleGlobalUndo, handleGlobalRedo]);

  const exportConfig: {
    title: string;
    summary: string;
    label: string;
    icon: React.ReactNode;
    disabled: boolean;
    disabledReason?: string;
    onExport: () => void;
    onQueueAdd?: () => void;
  } = (() => {
    if (activeTab === "image-utility") {
      const items = imageUtilityState.items;
      const activeItem =
        items.find((i) => i.id === imageUtilityState.focusedId) ?? items[0] ?? null;
      const isBatch = imageUtilityState.subMode === "batch";
      const isPolygon =
        imageUtilityState.subMode === "crop-resize" &&
        imageUtilityState.smartCrop.cropToolMode === "polygon";
      const isStraighten =
        imageUtilityState.subMode === "crop-resize" &&
        imageUtilityState.smartCrop.cropToolMode === "straighten";
      const polygonOpen = isPolygon && !imageUtilityState.smartCrop.polygon.closed;
      const straightenInvalid =
        isStraighten && !isConvexQuad(imageUtilityState.smartCrop.straighten.corners);
      const label = isPolygon
        ? "Export Polygon Cutout"
        : isStraighten
          ? "Export Straightened"
          : imageUtilityState.subMode === "crop-resize"
          ? "Export Image"
          : imageUtilityState.subMode === "passport"
            ? "Export Passport Photo"
            : imageUtilityState.subMode === "sheet"
              ? "Export Print Sheet"
              : items.length > 1
                ? inTauri
                  ? `Export ${items.length} Images`
                  : `Export ${items.length} Images (.zip)`
                : "Export Batch Image";
      return {
        title: "Image Utility",
        summary: activeItem
          ? isBatch
            ? `${items.length} image${items.length === 1 ? "" : "s"} · ${imageUtilityState.outputFormat.toUpperCase()}`
            : `${activeItem.name} · ${imageUtilityState.outputFormat.toUpperCase()}`
          : "Crop & Resize · Passport · Sheet · Batch",
        label,
        icon: <Images className="w-4 h-4" />,
        disabled: !activeItem || polygonOpen || straightenInvalid || job.state === "running",
        disabledReason: !activeItem
          ? "Load image(s) in Image Utility first"
          : polygonOpen
            ? "Close the polygon by clicking the blue start point first"
            : straightenInvalid
              ? "Adjust the 4 corners so they form a valid rectangle"
              : undefined,
        onExport: () => void handleExportImageUtility(),
      };
    }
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
      if (!activeMedia || !video) {
        return {
          title: "Trim Export",
          summary: "No video loaded",
          label: queueRunning ? "Add to Queue" : "Export Trim",
          icon: <Scissors className="w-4 h-4" />,
          disabled: true,
          disabledReason: "Load a video first",
          onExport: () => {},
          onQueueAdd: () => {},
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
      const targetFolder = outputDir || video.folder || activeMedia.folder;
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
      const normalLabel = isMulti
        ? exportMode === "merge"
          ? `Merge ${keptSegments.length} Parts`
          : `Export ${keptSegments.length} Parts`
        : "Export Trim";
      const buildTrimJobInput = () =>
        buildNewQueueJobInput({
          kind: "trimSegments",
          originalPath: video.path,
          segments: keptSegments.map((s) => ({ start: s.start, end: s.end })),
          merge: exportMode === "merge",
          ext: format,
          exact,
          outputStem,
          outputDir,
          cover: trimState.cover,
        });
      const first = keptSegments[0] ?? { start: startTime, end: endTime };
      const dur = (first.end - first.start).toFixed(3);
      const mockArgs = isMulti
        ? `-f concat -safe 0 -i list.txt -c copy "${resolved.fullPath}"`
        : exact
          ? `-ss ${first.start.toFixed(3)} -i "${activeMedia.path}" -t ${dur} -vf scale=trunc(iw/2)*2:trunc(ih/2)*2 -c:v libx264 "${resolved.fullPath}"`
          : `-ss ${first.start.toFixed(3)} -i "${activeMedia.path}" -t ${dur} -map 0 -c copy -avoid_negative_ts make_zero "${resolved.fullPath}"`;

      return {
        title: "Trim Export",
        summary: `${format.toUpperCase()} · ${modeSummary} · ${fmtTime(totalKept)}`,
        label: queueRunning ? "Add to Queue" : normalLabel,
        icon: <Scissors className="w-4 h-4" />,
        disabled,
        disabledReason:
          segmentError || problems[0] || nameError || trimTimeError || undefined,
        onExport: () => {
          const jobInput = buildTrimJobInput();
          if (queueRunning) {
            void enqueueQueueJob(jobInput);
            return;
          }
          void runSingleJobNow(jobInput, {
            label: isMulti
              ? `Trimming ${keptSegments.length} segments (${format.toUpperCase()})`
              : `Trimming (${format.toUpperCase()})`,
            cmd: mockArgs,
            outputPath: resolved.fullPath,
          });
        },
        onQueueAdd: () => {
          void enqueueQueueJob(buildTrimJobInput());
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
      const hasMissingItems = items.some((i) => i.media.missing);

      if (mode === "image") {
        const imageUnsupported = getImageEncoderUnsupportedReason(
          imageFormat,
          settings.encoders,
        );
        const taken = new Set<string>(existingFiles);
        const validImages = items.filter((item) => {
          if (item.media.missing) return false;
          const hasVisual = Boolean(firstStream(item.media, "video"));
          const nameErr = validateWindowsFilename(item.outputStem);
          const folder = outputDir || item.media.folder;
          const res =
            resolvedConvertMap[item.id] ??
            resolveOutputPath(folder, item.outputStem || "output", imageFormat, taken);
          taken.add(res.fullPath.toLowerCase());
          return hasVisual && !nameErr;
        });
        const normalLabel =
          validImages.length > 0
            ? `Convert ${validImages.length} image${validImages.length > 1 ? "s" : ""}`
            : "Convert Images";
        const buildImageJobInput = () =>
          buildNewQueueJobInput({
            kind: "convertImages",
            items: validImages.map((item) => ({
              inputPath: item.media.path,
              outputStem: item.outputStem,
              outputDir,
            })),
            ext: imageFormat,
            quality: imageQuality,
            keepMetadata,
          });

        return {
          title: "Convert Inspector",
          summary: `${validImages.length}/${items.length} ready · ${imageFormat.toUpperCase()}`,
          label: queueRunning ? "Add to Queue" : normalLabel,
          icon: <ArrowLeftRight className="w-4 h-4" />,
          disabled:
            hasMissingItems ||
            !canExportConvertItems(items) ||
            validImages.length === 0 ||
            Boolean(imageUnsupported),
          disabledReason:
            (hasMissingItems ? "Remove missing files before exporting" : undefined) ||
            imageUnsupported ||
            (items.length === 0
              ? "Add images first"
              : "Fix invalid filenames to convert"),
          onExport: () => {
            const jobInput = buildImageJobInput();
            if (queueRunning) {
              void enqueueQueueJob(jobInput);
              return;
            }
            const first = validImages[0];
            const folder = first ? outputDir || first.media.folder : "";
            const out = first
              ? resolveOutputPath(
                  folder,
                  first.outputStem || "output",
                  imageFormat,
                  existingFiles,
                ).fullPath
              : "";
            void runSingleJobNow(
              jobInput,
              first
                ? {
                    label: `Converting ${validImages.length} image(s)`,
                    cmd: `-i "${first.media.path}" -frames:v 1 -update 1 "${out}"`,
                    outputPath: out,
                  }
                : undefined,
            );
          },
          onQueueAdd: () => {
            void enqueueQueueJob(buildImageJobInput());
          },
        };
      }

      const reencodeUnsupported = getReencodeUnsupportedReason(format, settings.encoders);
      const effectiveReencode = reencode && !reencodeUnsupported;
      const taken = new Set<string>(existingFiles);
      const validItems = items.filter((item) => {
        if (item.media.missing) return false;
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
      const normalLabel =
        validItems.length > 0
          ? `Convert ${validItems.length} file${validItems.length > 1 ? "s" : ""}`
          : "Convert";
      const buildConvertMediaJobInput = () =>
        buildNewQueueJobInput({
          kind: "convertMedia",
          items: validItems.map((item) => ({
            inputPath: item.media.path,
            outputStem: item.outputStem,
            outputDir,
          })),
          ext: format,
          reencode: effectiveReencode,
          cover: convertState.cover,
        });

      return {
        title: "Convert Inspector",
        summary: `${validItems.length}/${items.length} ready · ${format.toUpperCase()} (${effectiveReencode ? "Re-encode" : "Lossless"})`,
        label: queueRunning ? "Add to Queue" : normalLabel,
        icon: <ArrowLeftRight className="w-4 h-4" />,
        disabled:
          hasMissingItems ||
          !canExportConvertItems(items) ||
          validItems.length === 0,
        disabledReason:
          (hasMissingItems ? "Remove missing files before exporting" : undefined) ||
          (items.length === 0
            ? "Add files first"
            : "No convertible files with current settings"),
        onExport: () => {
          const jobInput = buildConvertMediaJobInput();
          if (queueRunning) {
            void enqueueQueueJob(jobInput);
            return;
          }
          const first = validItems[0];
          const folder = first ? outputDir || first.media.folder : "";
          const out = first
            ? resolveOutputPath(
                folder,
                first.outputStem || "output",
                format,
                existingFiles,
              ).fullPath
            : "";
          const cmd = first
            ? effectiveReencode
              ? `-i "${first.media.path}" -vf scale=trunc(iw/2)*2:trunc(ih/2)*2 -c:v libx264 -c:a aac "${out}"`
              : `-i "${first.media.path}" -map 0 -c copy "${out}"`
            : "";
          void runSingleJobNow(
            jobInput,
            first
              ? {
                  label: `Converting ${validItems.length} file(s)`,
                  cmd,
                  outputPath: out,
                }
              : undefined,
          );
        },
        onQueueAdd: () => {
          void enqueueQueueJob(buildConvertMediaJobInput());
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
          title: "Video Utility",
          summary: "No file loaded",
          label: queueRunning ? "Add to Queue" : "Export",
          icon: <Wrench className="w-4 h-4" />,
          disabled: true,
          disabledReason: "Load a file first",
          onExport: () => {},
          onQueueAdd: () => {},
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
        (subMode === "compress" ||
          subMode === "gif" ||
          subMode === "cover" ||
          subMode === "transform") &&
        !hasVideo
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
              : subMode === "transform"
                ? "Export Transformed"
                : "Compress Video";

      const buildToolsJobInput = (): NewQueueJobInput => {
        if (subMode === "compress") {
          return buildNewQueueJobInput({
            kind: "compress",
            inputPath: video.path,
            preset: compressPreset,
            targetSizeMb,
            maxHeight,
            allowUpscale,
            ext: compressFormat,
            outputStem: outputStem || `${video.stem}_compressed`,
            outputDir,
          });
        }
        if (subMode === "transform") {
          const tf = toolsState.transform ?? DEFAULT_TRANSFORM_CONFIG;
          return buildNewQueueJobInput({
            kind: "transformVideo",
            inputPath: video.path,
            rotation: tf.rotation,
            flipH: tf.flipH,
            flipV: tf.flipV,
            cropX: tf.crop.x,
            cropY: tf.crop.y,
            cropW: tf.crop.w,
            cropH: tf.crop.h,
            ext: tf.format,
            hwAccelMode: settings.hwAccelMode ?? "auto",
            outputStem: outputStem || `${video.stem}_cropped`,
            outputDir,
          });
        }
        if (subMode === "gif") {
          return buildNewQueueJobInput({
            kind: "gif",
            inputPath: video.path,
            start: gifStart,
            end: gifEnd,
            fps: gifFps,
            width: gifWidth,
            outputStem: outputStem || `${video.stem}_clip`,
            outputDir,
          });
        }
        if (subMode === "cover" && toolsState.cover) {
          return buildNewQueueJobInput({
            kind: "coverTool",
            inputPath: video.path,
            cover: toolsState.cover,
            outputStem: outputStem || `${video.stem}_thumbnail`,
            outputDir,
          });
        }
        return buildNewQueueJobInput({
          kind: "audioTool",
          inputPath: video.path,
          action: audioAction,
          extractFormat: audioExtractFormat,
          outputStem:
            outputStem ||
            `${video.stem}_${audioAction === "remove" ? "muted" : "audio"}`,
          outputDir,
        });
      };

      return {
        title: "Video Utility",
        summary: `${actionLabel} · ${ext.toUpperCase()}`,
        label: queueRunning ? "Add to Queue" : actionLabel,
        icon: <Wrench className="w-4 h-4" />,
        disabled: Boolean(nameError || reencodeUnsupported || toolError),
        disabledReason: toolError || reencodeUnsupported || nameError || undefined,
        onExport: () => {
          const jobInput = buildToolsJobInput();
          if (queueRunning) {
            void enqueueQueueJob(jobInput);
            return;
          }
          void runSingleJobNow(jobInput, {
            label: `${actionLabel} (${ext.toUpperCase()})`,
            cmd: `-i "${video.path}" "${resolved.fullPath}"`,
            outputPath: resolved.fullPath,
          });
        },
        onQueueAdd: () => {
          void enqueueQueueJob(buildToolsJobInput());
        },
      };
    }

    const { clips, format, outputStem } = joinState;
    const availableClips = clips.filter((c) => !c.missing);
    const hasMissingClips = availableClips.length !== clips.length;
    const { mismatches } = analyzeJoin(availableClips);
    const containerProblems = availableClips[0]
      ? copyProblems(availableClips[0], format)
      : [];
    const needsReencode =
      !hasMissingClips &&
      availableClips.length >= 2 &&
      (mismatches.length > 0 || containerProblems.length > 0);
    const reencodeUnsupported = needsReencode
      ? getReencodeUnsupportedReason(format, settings.encoders)
      : null;
    const nameError = validateWindowsFilename(outputStem);
    const targetFolder = outputDir || availableClips[0]?.folder || "F:\\Clips";
    const resolved =
      resolvedJoinPath ??
      resolveOutputPath(targetFolder, outputStem || "joined", format, existingFiles);
    const normalLabel = needsReencode ? "Join (Ask to Re-encode)…" : "Join Losslessly";
    const buildJoinJobInput = (allowReencode: boolean) =>
      buildNewQueueJobInput({
        kind: "join",
        inputPaths: clips.map((c) => c.path),
        ext: format,
        allowReencode,
        outputStem: outputStem || "joined",
        outputDir,
      });

    return {
      title: "Join Inspector",
      summary:
        hasMissingClips
          ? "Remove missing clips first"
          : clips.length < 2
            ? "Add 2+ clips"
            : needsReencode
              ? `${clips.length} clips · Mismatch (re-encode prompt)`
              : `${clips.length} clips · Lossless concat ready`,
      label: queueRunning ? "Add to Queue" : normalLabel,
      icon: <Combine className="w-4 h-4" />,
      disabled:
        hasMissingClips ||
        !canExportJoinClips(clips) ||
        Boolean(nameError) ||
        Boolean(reencodeUnsupported),
      disabledReason:
        (hasMissingClips ? "Remove missing clips before joining" : undefined) ||
        reencodeUnsupported ||
        nameError ||
        undefined,
      onExport: () => {
        if (needsReencode) {
          setJoinConfirmIntent(queueRunning ? "queue" : "run");
          setJoinConfirmOpen(true);
          return;
        }
        const jobInput = buildJoinJobInput(false);
        if (queueRunning) {
          void enqueueQueueJob(jobInput);
          return;
        }
        void runSingleJobNow(jobInput, {
          label: `Joining ${clips.length} clips (${format.toUpperCase()})`,
          cmd: `-f concat -safe 0 -i list.txt -c copy "${resolved.fullPath}"`,
          outputPath: resolved.fullPath,
        });
      },
      onQueueAdd: () => {
        if (needsReencode) {
          setJoinConfirmIntent("queue");
          setJoinConfirmOpen(true);
          return;
        }
        void enqueueQueueJob(buildJoinJobInput(false));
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
            : activeTab === "image-utility"
              ? imageUtilityState.items.length > 0
                ? `${imageUtilityState.items.length} image${imageUtilityState.items.length === 1 ? "" : "s"} loaded`
                : "Crop · Passport · Sheet"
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
        if (activeTab === "metadata") return;
        e.preventDefault();
        setDraggingOver(false);
        if (!ffmpegReady) return;
        const dropped = Array.from(e.dataTransfer.files);
        if (dropped.length === 0) return;
        if (activeTab === "trim") {
          void loadTrimBrowserFile(dropped[0]);
        } else if (activeTab === "join") {
          void addJoinBrowserFiles(dropped);
        } else if (activeTab === "tools") {
          void loadToolsBrowserFile(dropped[0]);
        } else if (activeTab === "image-utility") {
          void addImageUtilityFiles(dropped, true);
        } else {
          void addConvertBrowserFiles(dropped);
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
        canUndo={canGlobalUndo}
        canRedo={canGlobalRedo}
        onUndo={handleGlobalUndo}
        onRedo={handleGlobalRedo}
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
            imageUtilityCount={imageUtilityState.items.length}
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
                <Suspense fallback={<ViewFallback />}>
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
                </Suspense>
              ) : (
                <Suspense fallback={<ViewFallback />}>
                  {activeTab === "trim" && (
                    <TrimView
                      state={trimState}
                      onChange={(patch) => {
                        const prev = trimStateRef.current;
                        const keys = Object.keys(patch);
                        if (!(keys.length === 1 && keys[0] === "currentTime")) {
                          trimHistoryRef.current = pushHistory(trimHistoryRef.current, prev, 60);
                          setHistoryTick((t) => t + 1);
                        }
                        setTrimState((cur) => ({ ...cur, ...patch }));
                      }}
                      onBrowseVideo={() => void handleBrowseTrimVideo()}
                      onClearVideo={() => {
                        pendingTrimRestoreRef.current = null;
                        setMissingTrimPath(null);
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
                      onSaveFrame={(ts, opts) => void handleSaveTrimFrame(ts, opts)}
                      onCopyFrame={(ts) => handleCopyTrimFrame(ts)}
                      onSaveBurst={(opts) => void handleSaveTrimBurst(opts)}
                      onRequestProxyFallback={() => void handleTrimProxyFallback()}
                      showLosslessCut={Boolean(settings.losslessCutPath)}
                      onOpenLosslessCut={() => void handleOpenLosslessCut()}
                      recentFiles={recentFiles}
                      onOpenRecent={handleOpenRecent}
                      busy={editingLocked}
                      timeError={trimTimeError}
                      onTimeErrorChange={setTrimTimeError}
                      isLiveTauri={inTauri}
                      missingSourcePath={missingTrimPath}
                      onRetryMissingSource={() => void handleRetryMissingTrim()}
                      onClearMissingSource={() => setMissingTrimPath(null)}
                    />
                  )}

                  {activeTab === "convert" && (
                    <ConvertView
                      state={convertState}
                      onChange={(patch) => {
                        convertHistoryRef.current = pushHistory(
                          convertHistoryRef.current,
                          convertStateRef.current,
                          60,
                        );
                        setHistoryTick((t) => t + 1);
                        setConvertState((cur) => ({ ...cur, ...patch }));
                      }}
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
                      onRetryMissingItem={(id, inputPath) =>
                        void handleRetryMissingConvertItem(id, inputPath)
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
                      busy={editingLocked}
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
                      onReorderClips={(from, to) => {
                        joinHistoryRef.current = pushHistory(
                          joinHistoryRef.current,
                          joinStateRef.current,
                          60,
                        );
                        setHistoryTick((t) => t + 1);
                        setJoinState((prev) => {
                          const next = [...prev.clips];
                          const [moved] = next.splice(from, 1);
                          next.splice(to, 0, moved);
                          return { ...prev, clips: next };
                        });
                      }}
                      onRemoveClip={(id) => {
                        joinHistoryRef.current = pushHistory(
                          joinHistoryRef.current,
                          joinStateRef.current,
                          60,
                        );
                        setHistoryTick((t) => t + 1);
                        setJoinState((prev) => ({
                          ...prev,
                          clips: prev.clips.filter((c) => c.id !== id),
                        }));
                      }}
                      onRetryMissingClip={(id, inputPath) =>
                        void handleRetryMissingJoinClip(id, inputPath)
                      }
                      onClear={() => {
                        joinHistoryRef.current = pushHistory(
                          joinHistoryRef.current,
                          joinStateRef.current,
                          60,
                        );
                        setHistoryTick((t) => t + 1);
                        setJoinState((prev) => ({ ...prev, clips: [] }));
                      }}
                      recentFiles={recentFiles}
                      onOpenRecent={handleOpenRecent}
                      busy={editingLocked}
                    />
                  )}

                  {activeTab === "tools" && (
                    <ToolsView
                      state={toolsState}
                      previewUrl={toolsPreviewUrl}
                      ffmpegPath={inTauri ? settings.ffmpegPath : null}
                      onChange={(patch) => {
                        const prev = toolsStateRef.current;
                        toolsHistoryRef.current = pushHistory(toolsHistoryRef.current, prev, 60);
                        setHistoryTick((t) => t + 1);
                        if (
                          patch.compressFormat &&
                          patch.compressFormat !== prev.compressFormat
                        ) {
                          persistSettings(settings, inspectorOpen, {
                            lastToolsFormat: patch.compressFormat,
                          });
                        }
                        setToolsState((cur) => ({ ...cur, ...patch }));
                      }}
                      onBrowseVideo={() => void handleBrowseToolsVideo()}
                      onPickCoverImage={() => void handlePickCoverImage("tools")}
                      onClearVideo={() => {
                        setMissingToolsPath(null);
                        setToolsPreviewUrl((prev) => {
                          if (prev && prev.startsWith("blob:")) {
                            URL.revokeObjectURL(prev);
                          }
                          return null;
                        });
                        setToolsState({
                          ...EMPTY_TOOLS_STATE,
                          compressFormat: toolsState.compressFormat,
                          audioExtractFormat: toolsState.audioExtractFormat,
                        });
                      }}
                      recentFiles={recentFiles}
                      onOpenRecent={handleOpenRecent}
                      busy={editingLocked}
                      isLiveTauri={inTauri}
                      missingSourcePath={missingToolsPath}
                      onRetryMissingSource={() => void handleRetryMissingTools()}
                      onClearMissingSource={() => setMissingToolsPath(null)}
                    />
                  )}

                  {activeTab === "image-utility" && (
                    <ImageUtilityView
                      state={imageUtilityState}
                      onChange={(patch) => {
                        const prev = imageUtilityStateRef.current;
                        const h = pushImageUtilityHistory(imgHistoryRef.current, prev, prev.items, {
                          includeItems: false,
                          maxDepth: 40,
                        });
                        imgHistoryRef.current = h.stack;
                        revokeBlobUrls(h.evictedUrls);
                        setHistoryTick((t) => t + 1);
                        setImageUtilityState((cur) => ({ ...cur, ...patch }));
                      }}
                      onBrowseImages={(append) => void handleBrowseImageUtility(append)}
                      onRemoveItem={(id) => {
                        const prev = imageUtilityStateRef.current;
                        const nextItems = prev.items.filter((i) => i.id !== id);
                        const h = pushImageUtilityHistory(imgHistoryRef.current, prev, nextItems, {
                          includeItems: true,
                          maxDepth: 40,
                          maxItemSnapshots: 2,
                        });
                        imgHistoryRef.current = h.stack;
                        revokeBlobUrls(h.evictedUrls);
                        setHistoryTick((t) => t + 1);
                        setImageUtilityState((cur) => {
                          const items = cur.items.filter((i) => i.id !== id);
                          const focusedId =
                            cur.focusedId === id ? items[0]?.id ?? null : cur.focusedId;
                          return { ...cur, items, focusedId };
                        });
                      }}
                      onClearAll={() => {
                        lastBatchZipRef.current = null;
                        setLastBatchZipCount(0);
                        const prev = imageUtilityStateRef.current;
                        const h = pushImageUtilityHistory(imgHistoryRef.current, prev, [], {
                          includeItems: true,
                          maxDepth: 40,
                          maxItemSnapshots: 2,
                        });
                        imgHistoryRef.current = h.stack;
                        revokeBlobUrls(h.evictedUrls);
                        setHistoryTick((t) => t + 1);
                        setImageUtilityState((cur) => ({
                          ...EMPTY_IMAGE_UTILITY_STATE,
                          subMode: cur.subMode,
                          outputFormat: cur.outputFormat,
                          outputQuality: cur.outputQuality,
                        }));
                      }}
                      onApplyExport={() => void handleExportImageUtility()}
                      busy={editingLocked || job.state === "running"}
                    />
                  )}

                  <div
                    className={
                      activeTab === "metadata"
                        ? "flex-1 min-h-0 flex flex-col gap-3 p-3 overflow-y-auto"
                        : "hidden"
                    }
                  >
                    {metadataMounted && (
                      <MetadataRemoverView
                        isLiveTauri={inTauri}
                        busy={editingLocked}
                        ffmpegPath={settings.ffmpegPath}
                        defaultOutputDir={outputDir}
                        onBusyChange={setMetadataBusy}
                        restoredConfig={metadataRestoredConfig}
                        onPersistChange={setMetadataPersistState}
                        queueBusy={queueRunning}
                      />
                    )}
                  </div>
                </Suspense>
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
                onDismissJob={() => {
                  lastBatchZipRef.current = null;
                  setLastBatchZipCount(0);
                  setJob({ state: "idle", label: "Ready", progress: 0 });
                }}
                onOpenRename={() => setRenameOpen(true)}
                onShowInFolder={(p) => void handleShowInFolder(p)}
                exportLabel={exportConfig.label}
                exportIcon={exportConfig.icon}
                exportDisabled={
                  exportConfig.disabled ||
                  (activeTab !== "metadata" && queueActionsDisabled)
                }
                exportDisabledReason={exportConfig.disabledReason}
                onExport={exportConfig.onExport}
                allowExportWhileRunning={activeTab !== "metadata"}
                onQueueAdd={exportConfig.onQueueAdd}
                queueAddDisabled={exportConfig.disabled || queueActionsDisabled}
                queueAddTooltip={
                  queueActionsDisabled
                    ? "Queue actions unavailable"
                    : "Add to queue without starting"
                }
                onDownloadBatchZip={
                  !inTauri && lastBatchZipCount >= 2
                    ? () => void handleDownloadBatchZip()
                    : undefined
                }
                batchZipCount={lastBatchZipCount}
              >
                <Suspense fallback={<ViewFallback />}>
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
                    busy={editingLocked}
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
                    busy={editingLocked}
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
                    busy={editingLocked}
                    confirmSheetOpen={joinConfirmOpen}
                    onCloseConfirmSheet={() => setJoinConfirmOpen(false)}
                    onConfirmReencodeJoin={() => {
                      const intent = joinConfirmIntent;
                      setJoinConfirmOpen(false);
                      const joinInput = buildNewQueueJobInput({
                        kind: "join",
                        inputPaths: joinState.clips.map((c) => c.path),
                        ext: joinState.format,
                        allowReencode: true,
                        outputStem: joinState.outputStem || "joined",
                        outputDir,
                      });
                      if (intent === "queue" || queueRunning) {
                        void enqueueQueueJob(joinInput);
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
                      void runSingleJobNow(joinInput, {
                        label: `Joining ${joinState.clips.length} clips (${joinState.format.toUpperCase()})`,
                        cmd: `-i "${joinState.clips[0]?.path}" -i ... -filter_complex concat=n=${joinState.clips.length}:v=1:a=1 -c:v libx264 "${out}"`,
                        outputPath: out,
                      });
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
                    busy={editingLocked}
                  />
                )}

                {activeTab === "image-utility" && (
                  <ImageUtilityInspector
                    state={imageUtilityState}
                    onChange={(patch) =>
                      setImageUtilityState((prev) => ({ ...prev, ...patch }))
                    }
                    busy={editingLocked || job.state === "running"}
                  />
                )}
                </Suspense>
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
              onDismissJob={() => {
                lastBatchZipRef.current = null;
                setLastBatchZipCount(0);
                setJob({ state: "idle", label: "Ready", progress: 0 });
              }}
              onOpenRename={() => setRenameOpen(true)}
              onShowInFolder={(p) => void handleShowInFolder(p)}
              onOpenInspector={toggleInspector}
              exportLabel={exportConfig.label}
              exportIcon={exportConfig.icon}
              exportDisabled={
                exportConfig.disabled ||
                (activeTab !== "metadata" && queueActionsDisabled)
              }
              exportDisabledReason={exportConfig.disabledReason}
              onExport={exportConfig.onExport}
              allowExportWhileRunning={activeTab !== "metadata"}
              onQueueAdd={exportConfig.onQueueAdd}
              queueAddDisabled={exportConfig.disabled || queueActionsDisabled}
              queueAddTooltip={
                queueActionsDisabled
                  ? "Queue actions unavailable"
                  : "Add to queue without starting"
              }
              onDownloadBatchZip={
                !inTauri && lastBatchZipCount >= 2
                  ? () => void handleDownloadBatchZip()
                  : undefined
              }
              batchZipCount={lastBatchZipCount}
            />
          )}

          {/* Collapsible FFmpeg Log & Queue Drawer */}
          <LogDrawer
            logOpen={logOpen}
            onToggleLog={() => setLogOpen((o) => !o)}
            logs={logs}
            onClearLogs={() => setLogs([])}
            queue={queueState}
            queueTabActive={drawerTab === "queue"}
            onSelectDrawerTab={setDrawerTab}
            onStartQueue={() => void handleStartQueue()}
            onPauseQueue={() => void handlePauseQueue()}
            onCancelActiveJob={handleCancelJob}
            onRetryJob={(id) => void handleRetryQueueJob(id)}
            onMoveJob={(id, delta) => void handleMoveQueueJob(id, delta)}
            onRemoveJob={(id) => void handleRemoveQueueJob(id)}
            onClearFinished={() => void handleClearFinishedQueue()}
            onShowInFolder={(p) => void handleShowInFolder(p)}
            onReattachQueueJob={
              !inTauri
                ? (id, missingPaths) => void handleReattachQueueJob(id, missingPaths)
                : undefined
            }
            queueActionsDisabled={queueActionsDisabled}
            activeJobProgress={job.state === "running" ? job.progress : undefined}
            activeJobEta={job.state === "running" ? job.etaText : undefined}
          />
        </div>
      </div>

      {/* Mid-Export Close Confirmation Dialog */}
      {closeConfirmOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
            onClick={() => {
              if (!closeConfirmBusy) setCloseConfirmOpen(false);
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Export in progress"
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
                      Export in progress
                    </h3>
                    <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
                      An export is currently running. Stopping and closing now will cancel the active FFmpeg process, remove partial output, and save this job back to the queue as pending for next launch.
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)]/40 shrink-0">
                <button
                  type="button"
                  autoFocus
                  disabled={closeConfirmBusy}
                  onClick={() => setCloseConfirmOpen(false)}
                  className="h-8 px-3.5 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] disabled:opacity-45 cursor-pointer"
                >
                  Keep Exporting
                </button>
                <button
                  type="button"
                  disabled={closeConfirmBusy}
                  onClick={() => void handleConfirmStopAndClose()}
                  className="h-8 px-4 rounded-lg bg-[var(--danger)] hover:brightness-110 text-white text-[12px] font-semibold disabled:opacity-45 cursor-pointer"
                >
                  {closeConfirmBusy ? "Stopping…" : "Stop & Close"}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Post-Export Rename Sheet */}
      <RenameSheet
        open={renameOpen}
        outputPath={job.outputPath}
        existingFiles={existingFiles}
        onClose={() => setRenameOpen(false)}
        onRename={handleRenameOutput}
      />

      {/* Settings Sheet */}
      {settingsOpen && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}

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
                    ? "Drop a file to load into Video Utility"
                    : activeTab === "image-utility"
                      ? "Drop image(s) to load into Image Utility"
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
