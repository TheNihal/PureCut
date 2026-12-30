import {
  FfmpegSource,
  MediaInfo,
  OutputFormat,
  RecentFileEntry,
  ThemeMode,
  VideoFormat,
} from "../types/video";
import {
  NewQueueJobInput,
  PersistedSession,
  QueueStatePayload,
  SessionPathReport,
} from "../types/sessionQueue";

export interface BackendFfmpegInfo {
  ffmpegPath: string;
  ffprobePath: string;
  version: string;
  source: string;
  encoders: string[];
}

export interface BackendPersistedSettings {
  ffmpegPath: string | null;
  ffmpegSource: string | null;
  defaultOutputDir: string;
  theme: ThemeMode;
  reduceMotion: boolean;
  inspectorOpen: boolean;
  lastTrimFormat?: VideoFormat;
  lastConvertFormat?: OutputFormat;
  lastJoinFormat?: VideoFormat;
  lastToolsFormat?: "mp4" | "mkv";
  recentFiles?: RecentFileEntry[];
  autoCheckUpdates?: boolean;
  autoDownloadUpdates?: boolean;
  lastUpdateCheckMs?: number;
  hwAccelMode?: "auto" | "nvenc" | "qsv" | "amf" | "cpu";
  notifyOnQueueComplete?: boolean;
}

export interface StartupPayload {
  settings: BackendPersistedSettings;
  ffmpeg: BackendFfmpegInfo | null;
  losslessCutPath: string | null;
}

export interface ProbedMediaPayload {
  path: string;
  fileName: string;
  stem: string;
  ext: string;
  folder: string;
  duration: number | null;
  startTime: number;
  sizeBytes: number;
  needsRemux: boolean;
  streams: Array<{
    codecType: "video" | "audio" | "subtitle";
    codecName: string;
    profile?: string;
    width?: number;
    height?: number;
    pixFmt?: string;
    sampleRate?: number;
    channels?: number;
    fps?: string;
  }>;
}

export interface ProbeBatchResult {
  probed: ProbedMediaPayload[];
  skipped: string[];
}

export interface ResolvedPathResult {
  fullPath: string;
  finalStem: string;
  collisionAdjusted: boolean;
}

export interface InstallProgressPayload {
  phase:
    | "fetching_checksum"
    | "downloading"
    | "verifying"
    | "extracting"
    | "validating"
    | "done";
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
}

export interface JobProgressPayload {
  state: "running" | "success" | "cancelled" | "error";
  label: string;
  progress: number;
  outputPath?: string;
  outputCount?: number;
  errorMessage?: string;
}

export interface JobLogPayload {
  level: "info" | "cmd" | "warn" | "error" | "success";
  text: string;
}

export interface TrimStatusEvent {
  generation: number;
  status: string;
}

export interface TrimReadyEvent {
  generation: number;
  original: ProbedMediaPayload;
  working: ProbedMediaPayload;
}

export interface TrimKeyframesEvent {
  generation: number;
  keyframes: number[];
}

export interface TrimPreviewEvent {
  generation: number;
  previewPath: string;
  mode: "direct" | "remux" | "proxy";
}

export interface TrimThumbnailsEvent {
  generation: number;
  thumbnails: string[];
}

export interface TrimWaveformEvent {
  generation: number;
  peaks: number[];
}

export interface TrimErrorEvent {
  generation: number;
  message: string;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!url.trim()) return;
  if (isTauriRuntime()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export function toMediaInfo(p: ProbedMediaPayload): MediaInfo {
  return {
    id: `${p.path}-${Math.random().toString(36).slice(2, 7)}`,
    path: p.path,
    fileName: p.fileName,
    stem: p.stem,
    ext: p.ext,
    folder: p.folder,
    duration: p.duration,
    startTime: p.startTime,
    sizeBytes: p.sizeBytes,
    streams: p.streams,
    needsRemux: p.needsRemux,
    previewColor: "from-slate-800 via-indigo-950 to-slate-900",
  };
}

export function mapSourceLabel(src: string | null | undefined): FfmpegSource | null {
  if (!src) return null;
  return src as FfmpegSource;
}

export async function tauriStartupInit(): Promise<StartupPayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<StartupPayload>("startup_init_cmd");
}

export async function tauriSaveSettings(
  settings: BackendPersistedSettings,
): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("save_settings_cmd", { settings });
}

export async function tauriDetectFfmpeg(
  ignoreSaved = false,
): Promise<StartupPayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<StartupPayload>("detect_ffmpeg_cmd", { ignoreSaved });
}

export async function tauriSelectManualFfmpeg(
  path: string,
): Promise<StartupPayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<StartupPayload>("select_manual_ffmpeg_cmd", { path });
}

export async function tauriInstallFfmpeg(): Promise<StartupPayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<StartupPayload>("install_ffmpeg_cmd");
}

export async function tauriCancelFfmpegInstall(): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("cancel_ffmpeg_install_cmd");
}

export async function tauriProbeFiles(
  ffprobePath: string,
  paths: string[],
): Promise<ProbeBatchResult> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<ProbeBatchResult>("probe_files_cmd", { ffprobePath, paths });
}

export async function tauriResolveOutputPaths(
  requests: Array<{ folder: string; stem: string; ext: string }>,
): Promise<ResolvedPathResult[]> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<ResolvedPathResult[]>("resolve_output_paths_cmd", { requests });
}

export interface CoverInputPayload {
  imagePath: string;
  mode: "attach" | "prepend";
  durationSec: number;
}

export async function tauriStartConvert(params: {
  ffmpegPath: string;
  ffprobePath: string;
  encoders: string[];
  items: Array<{ inputPath: string; outputStem: string; outputDir: string }>;
  ext: string;
  reencode: boolean;
  cover?: CoverInputPayload | null;
}): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("start_convert_cmd", params);
}

export async function tauriCancelJobs(): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("cancel_jobs_cmd");
}

export async function tauriRenameOutput(
  oldPath: string,
  newStem: string,
): Promise<string> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("rename_output_cmd", { oldPath, newStem });
}

export async function tauriShowInFolder(path: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("show_in_folder_cmd", { path });
}

export async function tauriSetWindowTheme(theme: ThemeMode): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("set_window_theme_cmd", { theme });
}

export async function tauriConvertFileSrc(path: string): Promise<string> {
  const { convertFileSrc } = await import("@tauri-apps/api/core");
  return convertFileSrc(path);
}

export async function tauriPrepareTrim(params: {
  ffmpegPath: string;
  ffprobePath: string;
  encoders: string[];
  filePath: string;
}): Promise<number> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<number>("prepare_trim_cmd", params);
}

export async function tauriBuildTrimProxy(params: {
  ffmpegPath: string;
  encoders: string[];
  working: ProbedMediaPayload;
}): Promise<string> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("build_trim_proxy_cmd", params);
}

export async function tauriClearTrimPrep(): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("clear_trim_prep_cmd");
}

export async function tauriStartTrim(params: {
  ffmpegPath: string;
  encoders: string[];
  originalPath: string;
  working: ProbedMediaPayload;
  start: number;
  end: number;
  ext: string;
  exact: boolean;
  outputStem: string;
  outputDir: string;
}): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("start_trim_cmd", params);
}

export async function tauriStartTrimSegments(params: {
  ffmpegPath: string;
  encoders: string[];
  originalPath: string;
  working: ProbedMediaPayload;
  segments: Array<{ start: number; end: number }>;
  merge: boolean;
  ext: string;
  exact: boolean;
  outputStem: string;
  outputDir: string;
  cover?: CoverInputPayload | null;
}): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("start_trim_segments_cmd", params);
}

export async function tauriSaveFrame(params: {
  ffmpegPath: string;
  inputPath: string;
  timestamp: number;
  outputStem: string;
  outputDir: string;
  format?: "png" | "jpg" | "webp";
  quality?: "high" | "balanced" | "small";
}): Promise<string> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("save_frame_cmd", params);
}

export async function tauriStartCompress(params: {
  ffmpegPath: string;
  ffprobePath: string;
  encoders: string[];
  inputPath: string;
  preset: "high" | "balanced" | "small" | "target";
  targetSizeMb: number;
  maxHeight: number;
  allowUpscale?: boolean;
  ext: string;
  outputStem: string;
  outputDir: string;
}): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("start_compress_cmd", params);
}

export async function tauriStartImageConvert(params: {
  ffmpegPath: string;
  ffprobePath: string;
  encoders: string[];
  items: Array<{ inputPath: string; outputStem: string; outputDir: string }>;
  ext: string;
  quality: "high" | "balanced" | "small";
  keepMetadata: boolean;
}): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("start_image_convert_cmd", params);
}

export async function tauriStartGif(params: {
  ffmpegPath: string;
  ffprobePath: string;
  inputPath: string;
  start: number;
  end: number;
  fps: number;
  width: number;
  outputStem: string;
  outputDir: string;
}): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("start_gif_cmd", params);
}

export async function tauriStartCoverTool(params: {
  ffmpegPath: string;
  ffprobePath: string;
  encoders: string[];
  inputPath: string;
  cover: CoverInputPayload;
  outputStem: string;
  outputDir: string;
}): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("start_cover_tool_cmd", params);
}

export async function tauriStartAudioTool(params: {
  ffmpegPath: string;
  ffprobePath: string;
  encoders: string[];
  inputPath: string;
  action: "extract" | "remove";
  extractFormat: string;
  outputStem: string;
  outputDir: string;
}): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("start_audio_tool_cmd", params);
}

export async function tauriSaveImageBytes(params: {
  outputDir: string;
  outputStem: string;
  ext: string;
  bytes: Uint8Array;
}): Promise<string> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("save_image_bytes_cmd", params.bytes, {
    headers: {
      "x-purecut-output-dir": encodeURIComponent(params.outputDir),
      "x-purecut-output-stem": encodeURIComponent(params.outputStem),
      "x-purecut-ext": encodeURIComponent(params.ext),
    },
  });
}

export async function pickImageFileDialog(): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    title: "Choose cover / thumbnail image",
    multiple: false,
    directory: false,
    filters: [
      {
        name: "Image files",
        extensions: ["png", "jpg", "jpeg", "webp", "bmp"],
      },
    ],
  });
  return typeof selected === "string" ? selected : null;
}

export async function tauriExtractJoinThumbnails(
  ffmpegPath: string,
  items: Array<{ path: string; duration: number | null }>,
): Promise<Record<string, string>> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<Record<string, string>>("extract_join_thumbnails_cmd", {
    ffmpegPath,
    items,
  });
}

export async function tauriExtractPreviewFrame(
  ffmpegPath: string,
  mediaPath: string,
  timestamp: number,
  maxWidth = 960,
): Promise<string> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("extract_preview_frame_cmd", {
    ffmpegPath,
    mediaPath,
    timestamp,
    maxWidth,
  });
}

export async function tauriStartJoin(params: {
  ffmpegPath: string;
  ffprobePath: string;
  encoders: string[];
  inputPaths: string[];
  ext: string;
  allowReencode: boolean;
  outputStem: string;
  outputDir: string;
}): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("start_join_cmd", params);
}

export async function tauriOpenLosslessCut(
  losslesscutPath: string,
  filePath: string | null,
): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("open_losslesscut_cmd", { losslesscutPath, filePath });
}

export async function pickSingleMediaFileDialog(): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    title: "Choose a video or audio file to trim",
    multiple: false,
    directory: false,
    filters: [
      {
        name: "Media files",
        extensions: [
          "mkv",
          "mp4",
          "webm",
          "mov",
          "avi",
          "flv",
          "wmv",
          "ts",
          "m4v",
          "mpg",
          "mpeg",
          "3gp",
          "mp3",
          "m4a",
        ],
      },
      { name: "All files", extensions: ["*"] },
    ],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickMediaFilesDialog(): Promise<string[]> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    title: "Choose media or image files",
    multiple: true,
    directory: false,
    filters: [
      {
        name: "Media & Image files",
        extensions: [
          "mkv",
          "mp4",
          "webm",
          "mov",
          "avi",
          "flv",
          "wmv",
          "ts",
          "m4v",
          "mpg",
          "mpeg",
          "3gp",
          "mp3",
          "m4a",
          "png",
          "jpg",
          "jpeg",
          "webp",
          "bmp",
          "tif",
          "tiff",
          "avif",
          "heic",
          "heif",
          "gif",
        ],
      },
      {
        name: "Image files",
        extensions: [
          "png",
          "jpg",
          "jpeg",
          "webp",
          "bmp",
          "tif",
          "tiff",
          "avif",
          "heic",
          "heif",
          "gif",
        ],
      },
      {
        name: "Video & Audio files",
        extensions: [
          "mkv",
          "mp4",
          "webm",
          "mov",
          "avi",
          "flv",
          "wmv",
          "ts",
          "m4v",
          "mpg",
          "mpeg",
          "3gp",
          "mp3",
          "m4a",
        ],
      },
      { name: "All files", extensions: ["*"] },
    ],
  });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

export async function pickFfmpegExeDialog(): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    title: "Select ffmpeg.exe (ffprobe.exe must be beside it)",
    multiple: false,
    directory: false,
    filters: [
      { name: "FFmpeg executable", extensions: ["exe"] },
      { name: "All files", extensions: ["*"] },
    ],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickOutputFolderDialog(): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    title: "Choose output folder",
    multiple: false,
    directory: true,
  });
  return typeof selected === "string" ? selected : null;
}

export interface ExifToolInfoPayload {
  path: string;
  version: string;
  source: string;
}

export interface MetadataSetupPayload {
  exiftool: ExifToolInfoPayload | null;
  rejected: string[];
  limitedMode: boolean;
}

export interface MetadataFilePayload {
  path: string;
  fileName: string;
  ext: string;
  sizeBytes: number;
  kind: string;
}

export interface MetadataFindingPayload {
  key: string;
  group?: string;
  label: string;
  value: string;
  sensitive: boolean;
}

export interface MetadataInspectPayload {
  path: string;
  findings: MetadataFindingPayload[];
  error: string | null;
}

export interface MetadataCleanItemPayload {
  path: string;
  status: string;
  outputPath: string | null;
  removedCount: number;
  remaining: MetadataFindingPayload[];
  limitNote: string;
  error: string | null;
}

export interface MetadataProgressPayload {
  done: number;
  total: number;
  current: string;
  phase: string;
}

export async function tauriMetadataSetup(): Promise<MetadataSetupPayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<MetadataSetupPayload>("metadata_setup_cmd");
}

export async function tauriMetadataLocate(path: string): Promise<MetadataSetupPayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<MetadataSetupPayload>("metadata_locate_cmd", { path });
}

export async function tauriMetadataInstall(): Promise<MetadataSetupPayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<MetadataSetupPayload>("metadata_install_cmd");
}

export async function tauriMetadataCancel(): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("metadata_cancel_cmd");
}

export async function tauriMetadataExpand(paths: string[]): Promise<MetadataFilePayload[]> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<MetadataFilePayload[]>("metadata_expand_cmd", { paths });
}

export async function tauriMetadataInspect(
  paths: string[],
  raw = false,
  ffmpegPath = "",
): Promise<MetadataInspectPayload[]> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<MetadataInspectPayload[]>("metadata_inspect_cmd", {
    paths,
    raw,
    ffmpegPath,
  });
}

export async function tauriMetadataClean(params: {
  paths: string[];
  mode: "light" | "deep";
  outputDir: string;
  preserveOrientation: boolean;
  preserveIcc: boolean;
  ffmpegPath: string;
  raw?: boolean;
}): Promise<MetadataCleanItemPayload[]> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<MetadataCleanItemPayload[]>("metadata_clean_cmd", params);
}

export async function pickMetadataFilesDialog(): Promise<string[]> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    title: "Choose files to clean metadata from",
    multiple: true,
    directory: false,
  });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

export async function pickMetadataFolderDialog(): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    title: "Choose a folder (subfolders included)",
    multiple: false,
    directory: true,
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickExifToolExeDialog(): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    title: "Select exiftool.exe (exiftool_files folder must be beside it)",
    multiple: false,
    directory: false,
    filters: [
      { name: "ExifTool executable", extensions: ["exe"] },
      { name: "All files", extensions: ["*"] },
    ],
  });
  return typeof selected === "string" ? selected : null;
}

export interface UpdaterBuildStatus {
  updaterEnabled: boolean;
  pubkeyConfigured: boolean;
  installKind: "installed" | "portable";
}

export async function tauriGetUpdaterStatus(): Promise<UpdaterBuildStatus> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<UpdaterBuildStatus>("get_updater_status_cmd");
}

export interface StoreLicenseStatus {
  isStoreBuild: boolean;
  status: "full" | "trial" | "expired" | "unverified";
  isTrial: boolean;
  isActive: boolean;
  daysRemaining: number | null;
}

export async function tauriGetStoreLicenseStatus(): Promise<StoreLicenseStatus> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<StoreLicenseStatus>("get_store_license_status_cmd");
}

export async function tauriPurchaseMsStoreLicense(): Promise<string> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string>("purchase_msstore_license_cmd");
}

export interface LoadSessionAndQueuePayload {
  sessionReport: SessionPathReport;
  queue: QueueStatePayload;
}

export async function tauriLoadSessionAndQueue(): Promise<LoadSessionAndQueuePayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<LoadSessionAndQueuePayload>("load_session_and_queue_cmd");
}

export async function tauriSaveSession(session: PersistedSession): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("save_session_cmd", { session });
}

export async function tauriEnqueueJob(
  input: NewQueueJobInput,
): Promise<QueueStatePayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<QueueStatePayload>("enqueue_job_cmd", { input });
}

export async function tauriRunSingleJobNow(
  input: NewQueueJobInput,
): Promise<QueueStatePayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<QueueStatePayload>("run_single_job_now_cmd", { input });
}

export async function tauriStartQueue(): Promise<QueueStatePayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<QueueStatePayload>("start_queue_cmd");
}

export async function tauriPauseQueue(): Promise<QueueStatePayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<QueueStatePayload>("pause_queue_cmd");
}

export async function tauriCancelActiveJob(): Promise<QueueStatePayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<QueueStatePayload>("cancel_active_job_cmd");
}

export async function tauriRetryQueueJob(id: string): Promise<QueueStatePayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<QueueStatePayload>("retry_queue_job_cmd", { id });
}

export async function tauriMoveQueueJob(
  id: string,
  delta: number,
): Promise<QueueStatePayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<QueueStatePayload>("move_queue_job_cmd", { id, delta });
}

export async function tauriRemoveQueueJob(id: string): Promise<QueueStatePayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<QueueStatePayload>("remove_queue_job_cmd", { id });
}

export async function tauriClearFinishedQueue(): Promise<QueueStatePayload> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<QueueStatePayload>("clear_finished_queue_cmd");
}

export async function tauriConfirmCloseAndSaveQueue(): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("confirm_close_and_save_queue_cmd");
}

export async function onQueueUpdated(
  handler: (payload: QueueStatePayload) => void,
): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<QueueStatePayload>("queue-updated", (event) => {
    handler(event.payload);
  });
}

export async function onConfirmCloseWhileRunning(
  handler: () => void,
): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen("confirm-close-while-running", () => {
    handler();
  });
}
