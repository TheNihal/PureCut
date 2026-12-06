import {
  FfmpegSource,
  MediaInfo,
  OutputFormat,
  RecentFileEntry,
  ThemeMode,
  VideoFormat,
} from "../types/video";
import {
  ensureFfmpegLoaded,
  getBrowserFile,
  pickBrowserFilesDialog,
  registerBrowserFile,
  setWasmEventListeners,
  wasmCancelJobs,
  wasmClearTrimPrep,
  wasmDownloadOutputAgain,
  wasmPrepareTrimFile,
  wasmProbeRegisteredPaths,
  wasmResolveOutputPaths,
  wasmSaveFrame,
  wasmSaveSettings,
  wasmSetWindowTheme,
  wasmStartAudioTool,
  wasmStartCompress,
  wasmStartConvert,
  wasmStartGif,
  wasmStartJoin,
  wasmStartTrimSegments,
  wasmStartupInit,
} from "./wasmBridge";

export { ensureFfmpegLoaded, registerBrowserFile, setWasmEventListeners };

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
  return false;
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

export function mapSourceLabel(
  src: string | null | undefined,
): FfmpegSource | null {
  if (!src) return null;
  return src as FfmpegSource;
}

export async function tauriStartupInit(): Promise<StartupPayload> {
  return wasmStartupInit();
}

export async function tauriSaveSettings(
  settings: BackendPersistedSettings,
): Promise<void> {
  wasmSaveSettings(settings);
}

export async function tauriDetectFfmpeg(
  _ignoreSaved = false,
): Promise<StartupPayload> {
  await ensureFfmpegLoaded();
  return wasmStartupInit();
}

export async function tauriSelectManualFfmpeg(
  _path: string,
): Promise<StartupPayload> {
  return wasmStartupInit();
}

export async function tauriInstallFfmpeg(): Promise<StartupPayload> {
  await ensureFfmpegLoaded();
  return wasmStartupInit();
}

export async function tauriCancelFfmpegInstall(): Promise<void> {
  // No-op in browser WebAssembly build
}

export async function tauriProbeFiles(
  _ffprobePath: string,
  paths: string[],
): Promise<ProbeBatchResult> {
  return wasmProbeRegisteredPaths(paths);
}

export async function tauriResolveOutputPaths(
  requests: Array<{ folder: string; stem: string; ext: string }>,
): Promise<ResolvedPathResult[]> {
  return wasmResolveOutputPaths(requests);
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
  await wasmStartConvert({
    items: params.items,
    ext: params.ext,
    reencode: params.reencode,
    cover: params.cover,
  });
}

export async function tauriCancelJobs(): Promise<void> {
  wasmCancelJobs();
}

export async function tauriRenameOutput(
  _oldPath: string,
  newStem: string,
): Promise<string> {
  return newStem;
}

export async function tauriShowInFolder(path: string): Promise<void> {
  wasmDownloadOutputAgain(path);
}

export async function tauriSetWindowTheme(theme: ThemeMode): Promise<void> {
  wasmSetWindowTheme(theme);
}

export async function tauriConvertFileSrc(path: string): Promise<string> {
  return getBrowserFile(path)?.objectUrl ?? path;
}

export async function tauriPrepareTrim(params: {
  ffmpegPath: string;
  ffprobePath: string;
  encoders: string[];
  filePath: string;
}): Promise<number> {
  const stored = getBrowserFile(params.filePath);
  if (!stored) {
    throw new Error("Selected file is not available in browser memory.");
  }
  return wasmPrepareTrimFile(stored.file, params.filePath);
}

export async function tauriBuildTrimProxy(_params: {
  ffmpegPath: string;
  encoders: string[];
  working: ProbedMediaPayload;
}): Promise<string> {
  throw new Error("Browser WebView preview fallback is not required in web mode.");
}

export async function tauriClearTrimPrep(): Promise<void> {
  wasmClearTrimPrep();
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
  await wasmStartTrimSegments({
    originalPath: params.originalPath,
    segments: params.segments,
    merge: params.merge,
    ext: params.ext,
    exact: params.exact,
    outputStem: params.outputStem,
    cover: params.cover,
  });
}

export async function tauriSaveFrame(params: {
  ffmpegPath: string;
  inputPath: string;
  timestamp: number;
  outputStem: string;
  outputDir: string;
}): Promise<string> {
  return wasmSaveFrame({
    inputPath: params.inputPath,
    timestamp: params.timestamp,
    outputStem: params.outputStem,
  });
}

export async function tauriStartCompress(params: {
  ffmpegPath: string;
  ffprobePath: string;
  encoders: string[];
  inputPath: string;
  preset: "high" | "balanced" | "small" | "target";
  targetSizeMb: number;
  maxHeight: number;
  ext: string;
  outputStem: string;
  outputDir: string;
  durationSec?: number | null;
}): Promise<void> {
  await wasmStartCompress({
    inputPath: params.inputPath,
    preset: params.preset,
    targetSizeMb: params.targetSizeMb,
    maxHeight: params.maxHeight,
    ext: params.ext,
    outputStem: params.outputStem,
    durationSec: params.durationSec ?? null,
  });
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
  await wasmStartGif({
    inputPath: params.inputPath,
    start: params.start,
    end: params.end,
    fps: params.fps,
    width: params.width,
    outputStem: params.outputStem,
  });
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
  await wasmStartAudioTool({
    inputPath: params.inputPath,
    action: params.action,
    extractFormat: params.extractFormat,
    outputStem: params.outputStem,
  });
}

export async function pickImageFileDialog(): Promise<string | null> {
  const files = await pickBrowserFilesDialog("image/*", false);
  if (files.length === 0) return null;
  return registerBrowserFile(files[0]);
}

export async function tauriExtractJoinThumbnails(
  _ffmpegPath: string,
  items: Array<{ path: string; duration: number | null }>,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const item of items) {
    const stored = getBrowserFile(item.path);
    if (!stored) continue;
    const thumb = await captureSingleThumb(stored.objectUrl, item.duration ?? 2);
    if (thumb) out[item.path] = thumb;
  }
  return out;
}

async function captureSingleThumb(
  objectUrl: string,
  duration: number,
): Promise<string | null> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = objectUrl;
    const timer = window.setTimeout(() => {
      video.removeAttribute("src");
      video.load();
      resolve(null);
    }, 3000);
    video.onloadeddata = () => {
      video.currentTime = Math.min(Math.max(0.2, duration * 0.2), duration);
    };
    video.onseeked = () => {
      window.clearTimeout(timer);
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 160;
        canvas.height = 90;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const url = canvas.toDataURL("image/jpeg", 0.6);
          video.removeAttribute("src");
          video.load();
          resolve(url);
          return;
        }
      } catch {
        // ignore
      }
      video.removeAttribute("src");
      video.load();
      resolve(null);
    };
    video.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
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
  await wasmStartJoin({
    inputPaths: params.inputPaths,
    ext: params.ext,
    allowReencode: params.allowReencode,
    outputStem: params.outputStem,
  });
}

export async function tauriOpenLosslessCut(
  _losslesscutPath: string,
  _filePath: string | null,
): Promise<void> {
  // Desktop-only
}

export async function pickSingleMediaFileDialog(): Promise<string | null> {
  const files = await pickBrowserFilesDialog(
    "video/*,audio/*,.mkv,.webm,.mov,.avi,.flv,.wmv,.ts,.m4v,.mp4,.mp3,.m4a,.wav,.flac",
    false,
  );
  if (files.length === 0) return null;
  return registerBrowserFile(files[0]);
}

export async function pickMediaFilesDialog(): Promise<string[]> {
  const files = await pickBrowserFilesDialog(
    "video/*,audio/*,.mkv,.webm,.mov,.avi,.flv,.wmv,.ts,.m4v,.mp4,.mp3,.m4a,.wav,.flac",
    true,
  );
  return files.map((f) => registerBrowserFile(f));
}

export async function pickFfmpegExeDialog(): Promise<string | null> {
  return null;
}

export async function pickOutputFolderDialog(): Promise<string | null> {
  return null;
}
