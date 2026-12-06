import { FFmpeg, FFFSType } from "@ffmpeg/ffmpeg";
import { fetchFile, toBlobURL } from "@ffmpeg/util";
import type {
  BackendPersistedSettings,
  CoverInputPayload,
  JobLogPayload,
  JobProgressPayload,
  ProbeBatchResult,
  ProbedMediaPayload,
  ResolvedPathResult,
  StartupPayload,
  TrimErrorEvent,
  TrimKeyframesEvent,
  TrimPreviewEvent,
  TrimReadyEvent,
  TrimStatusEvent,
  TrimThumbnailsEvent,
  TrimWaveformEvent,
} from "./tauriBridge";
import type { ThemeMode } from "../types/video";

const SETTINGS_STORAGE_KEY = "videotool.wasm.settings.v1";

const CORE_MT_BASE = "https://unpkg.com/@ffmpeg/core-mt@0.12.6/dist/esm";
const CORE_ST_BASE = "https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm";

export const WASM_ENCODERS = [
  "libx264",
  "libvpx",
  "aac",
  "libmp3lame",
  "libvorbis",
  "flac",
  "pcm_s16le",
  "mjpeg",
  "png",
  "gif",
];

interface StoredBrowserFile {
  path: string;
  file: File;
  objectUrl: string;
  probed?: ProbedMediaPayload;
}

const fileRegistry = new Map<string, StoredBrowserFile>();
const downloadCache = new Map<string, { blob: Blob; fileName: string }>();

export interface WasmEventListeners {
  onProgress?: (p: JobProgressPayload) => void;
  onLog?: (l: JobLogPayload) => void;
  onTrimStatus?: (e: TrimStatusEvent) => void;
  onTrimReady?: (e: TrimReadyEvent) => void;
  onTrimKeyframes?: (e: TrimKeyframesEvent) => void;
  onTrimPreview?: (e: TrimPreviewEvent) => void;
  onTrimThumbnails?: (e: TrimThumbnailsEvent) => void;
  onTrimWaveform?: (e: TrimWaveformEvent) => void;
  onTrimError?: (e: TrimErrorEvent) => void;
  onFfmpegStatus?: (status: {
    ready: boolean;
    loading: boolean;
    multiThreaded: boolean;
    error: string | null;
  }) => void;
}

let activeListeners: WasmEventListeners = {};

export function setWasmEventListeners(listeners: WasmEventListeners): () => void {
  activeListeners = listeners;
  return () => {
    activeListeners = {};
  };
}

function emitProgress(p: JobProgressPayload) {
  activeListeners.onProgress?.(p);
}

function emitLog(level: JobLogPayload["level"], text: string) {
  activeListeners.onLog?.({ level, text });
}

let ffmpegInstance: FFmpeg | null = null;
let ffmpegLoadPromise: Promise<FFmpeg> | null = null;
let ffmpegMultiThreaded = false;
let ffmpegReadyFlag = false;
let logSink: string[] | null = null;
let jobCancelled = false;

export function isFfmpegWasmReady(): boolean {
  return ffmpegReadyFlag;
}

export async function ensureFfmpegLoaded(forceSingleThreaded = false): Promise<FFmpeg> {
  const browserCanMt =
    typeof window !== "undefined" &&
    window.crossOriginIsolated &&
    typeof SharedArrayBuffer !== "undefined";

  if (ffmpegInstance && ffmpegReadyFlag) {
    const needsSwitchToSt = forceSingleThreaded && ffmpegMultiThreaded;
    const needsSwitchToMt = !forceSingleThreaded && !ffmpegMultiThreaded && browserCanMt;
    if (!needsSwitchToSt && !needsSwitchToMt) return ffmpegInstance;
    try {
      ffmpegInstance.terminate();
    } catch {
      // ignore
    }
    ffmpegInstance = null;
    ffmpegLoadPromise = null;
    ffmpegReadyFlag = false;
  }
  if (ffmpegLoadPromise) return ffmpegLoadPromise;

  ffmpegLoadPromise = (async () => {
    activeListeners.onFfmpegStatus?.({
      ready: false,
      loading: true,
      multiThreaded: false,
      error: null,
    });

    const canMt = !forceSingleThreaded && browserCanMt;

    const createAndWire = () => {
      const ff = new FFmpeg();
      ff.on("log", ({ message }) => {
        if (logSink) logSink.push(message);
        if (currentJobLabel && currentJobDurationSec && currentJobDurationSec > 0) {
          const m = message.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
          if (m) {
            const elapsed =
              Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
            if (Number.isFinite(elapsed) && elapsed >= 0) {
              const raw = Math.min(1, elapsed / currentJobDurationSec);
              const pct = Math.max(
                1,
                Math.min(
                  99,
                  Math.round(currentJobProgressBase + raw * currentJobProgressSpan),
                ),
              );
              emitProgress({
                state: "running",
                label: currentJobLabel,
                progress: pct,
              });
            }
          }
        }
      });
      ff.on("progress", ({ progress }) => {
        if (!currentJobLabel || !Number.isFinite(progress) || progress <= 0 || progress > 1.5) {
          return;
        }
        if (currentJobDurationSec && currentJobDurationSec > 0) return;
        const pct = Math.max(1, Math.min(99, Math.round(progress * 100)));
        emitProgress({
          state: "running",
          label: currentJobLabel,
          progress: pct,
        });
      });
      return ff;
    };

    try {
      if (canMt) {
        try {
          const ff = createAndWire();
          emitLog("info", "Loading multi-threaded FFmpeg.wasm core...");
          await ff.load({
            coreURL: await toBlobURL(
              `${CORE_MT_BASE}/ffmpeg-core.js`,
              "text/javascript",
            ),
            wasmURL: await toBlobURL(
              `${CORE_MT_BASE}/ffmpeg-core.wasm`,
              "application/wasm",
            ),
            workerURL: await toBlobURL(
              `${CORE_MT_BASE}/ffmpeg-core.worker.js`,
              "text/javascript",
            ),
          });
          ffmpegInstance = ff;
          ffmpegMultiThreaded = true;
          ffmpegReadyFlag = true;
          activeListeners.onFfmpegStatus?.({
            ready: true,
            loading: false,
            multiThreaded: true,
            error: null,
          });
          emitLog("success", "FFmpeg.wasm ready (multi-threaded WebAssembly).");
          return ff;
        } catch (mtErr) {
          emitLog(
            "warn",
            `Multi-threaded core unavailable (${String(mtErr)}), falling back to single-threaded core...`,
          );
        }
      }

      const ff = createAndWire();
      emitLog("info", "Loading single-threaded FFmpeg.wasm core...");
      await ff.load({
        coreURL: await toBlobURL(
          `${CORE_ST_BASE}/ffmpeg-core.js`,
          "text/javascript",
        ),
        wasmURL: await toBlobURL(
          `${CORE_ST_BASE}/ffmpeg-core.wasm`,
          "application/wasm",
        ),
      });
      ffmpegInstance = ff;
      ffmpegMultiThreaded = false;
      ffmpegReadyFlag = true;
      activeListeners.onFfmpegStatus?.({
        ready: true,
        loading: false,
        multiThreaded: false,
        error: null,
      });
      emitLog("success", "FFmpeg.wasm ready (single-threaded WebAssembly).");
      return ff;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ffmpegLoadPromise = null;
      ffmpegReadyFlag = false;
      activeListeners.onFfmpegStatus?.({
        ready: false,
        loading: false,
        multiThreaded: false,
        error: msg,
      });
      emitLog("error", `Failed to load FFmpeg.wasm: ${msg}`);
      throw err;
    }
  })();

  return ffmpegLoadPromise;
}

let currentJobLabel: string | null = null;
let currentJobDurationSec: number | null = null;
let currentJobProgressBase = 0;
let currentJobProgressSpan = 100;
let ffmpegQueue: Promise<void> = Promise.resolve();

function getSafeWasmThreads(): number {
  if (!ffmpegMultiThreaded) return 1;
  const hc = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 4;
  return Math.min(4, Math.max(2, Math.floor(hc / 2)));
}

function withFfmpegLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = ffmpegQueue.then(fn, fn);
  ffmpegQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function sanitizeMemName(prefix: string, fileName: string): string {
  const clean = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${prefix}_${Date.now().toString(36)}_${clean}`;
}

async function execCaptured(
  ff: FFmpeg,
  args: string[],
  timeoutMs = 12_000,
): Promise<{ code: number; logs: string[] }> {
  return withFfmpegLock(async () => {
    const captured: string[] = [];
    logSink = captured;
    try {
      const code = await Promise.race([
        ff.exec(args, timeoutMs),
        new Promise<number>((_, reject) =>
          window.setTimeout(
            () => reject(new Error(`FFmpeg command timed out after ${timeoutMs}ms`)),
            timeoutMs + 1500,
          ),
        ),
      ]);
      return { code, logs: captured };
    } catch (err) {
      if (
        err instanceof Error &&
        err.message.includes("timed out") &&
        ffmpegInstance === ff
      ) {
        try {
          ff.terminate();
        } catch {
          // ignore
        }
        ffmpegInstance = null;
        ffmpegLoadPromise = null;
        ffmpegReadyFlag = false;
      }
      throw err;
    } finally {
      logSink = null;
    }
  });
}

function lastFfmpegError(logs: string[]): string {
  for (let i = logs.length - 1; i >= 0; i--) {
    const line = logs[i].trim();
    if (
      line &&
      !line.startsWith("frame=") &&
      !line.startsWith("size=") &&
      !line.includes("Aborted(")
    ) {
      return line;
    }
  }
  return "Unknown FFmpeg error";
}

async function execExport(ff: FFmpeg, args: string[]): Promise<void> {
  emitLog("cmd", `> ffmpeg ${args.join(" ")}`);
  const { code, logs } = await withFfmpegLock(async () => {
    const captured: string[] = [];
    logSink = captured;
    try {
      const exitCode = await ff.exec(args);
      return { code: exitCode, logs: captured };
    } finally {
      logSink = null;
    }
  });
  if (code !== 0 && !jobCancelled) {
    throw new Error(`FFmpeg error (code ${code}): ${lastFfmpegError(logs)}`);
  }
}

function buildWasmEncodeArgs(ext: string, hasVideo: boolean): string[] {
  const threads = String(getSafeWasmThreads());
  if (ext === "mp3") {
    return ["-map", "0:a:0", "-c:a", "libmp3lame", "-q:a", "2"];
  }
  if (!hasVideo) {
    const args = [
      "-map",
      "0:a?",
      "-c:a",
      ext === "webm" ? "libvorbis" : "aac",
      "-b:a",
      "192k",
    ];
    if (ext === "mp4" || ext === "mov") {
      args.push("-movflags", "+faststart");
    }
    return args;
  }
  if (ext === "webm") {
    return [
      "-map",
      "0:V:0?",
      "-map",
      "0:a?",
      "-vf",
      "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
      "-threads",
      threads,
      "-c:v",
      "libvpx",
      "-deadline",
      "realtime",
      "-cpu-used",
      "6",
      "-crf",
      "30",
      "-b:v",
      "2M",
      "-c:a",
      "libvorbis",
      "-b:a",
      "128k",
    ];
  }
  const args = [
    "-map",
    "0:V:0?",
    "-map",
    "0:a?",
    "-vf",
    "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
    "-threads",
    threads,
    "-c:v",
    "libx264",
    "-crf",
    "18",
    "-preset",
    "ultrafast",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
  ];
  if (ext === "mp4" || ext === "mov") {
    args.push("-movflags", "+faststart");
  }
  return args;
}

function buildWasmCopyArgs(ext: string): string[] {
  if (ext === "mkv") {
    return ["-map", "0", "-map", "-0:d", "-c", "copy"];
  }
  if (ext === "mp3") {
    return ["-map", "0:a:0", "-c", "copy"];
  }
  const args = ["-map", "0:V?", "-map", "0:a?", "-c", "copy"];
  if (ext === "mp4" || ext === "mov") {
    args.push("-movflags", "+faststart");
  }
  return args;
}

async function safeDelete(ff: FFmpeg, name: string) {
  try {
    await ff.deleteFile(name);
  } catch {
    // ignore missing file
  }
}

async function safeUnmountAndRm(ff: FFmpeg, dir: string) {
  try {
    await ff.unmount(dir);
  } catch {
    // ignore
  }
  try {
    await ff.deleteDir(dir);
  } catch {
    // ignore
  }
}

const MEMFS_FAST_MAX_BYTES = 400 * 1024 * 1024;
const DOWNLOAD_CACHE_MAX_BYTES = 150 * 1024 * 1024;

interface MountedInputs {
  ff: FFmpeg;
  inputPaths: string[];
  cleanup: () => Promise<void>;
}

/**
 * Uses multi-threaded MEMFS for files <= 400 MB (maximum CPU thread speed with zero
 * Emscripten pthread WORKERFS stalls) and switches to zero-copy WORKERFS for large
 * files (> 400 MB) so 1-5 GB videos stream via File.slice() without copying into RAM.
 */
async function mountInputFiles(
  initialFf: FFmpeg,
  files: File[],
): Promise<MountedInputs> {
  const totalBytes = files.reduce((acc, f) => acc + f.size, 0);

  if (totalBytes <= MEMFS_FAST_MAX_BYTES) {
    const activeFf = await ensureFfmpegLoaded(false).catch(() => initialFf);
    const memNames: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const mem = sanitizeMemName(`in_${i}`, files[i].name);
      memNames.push(mem);
      await activeFf.writeFile(mem, await fetchFile(files[i]));
    }
    return {
      ff: activeFf,
      inputPaths: memNames,
      cleanup: async () => {
        for (const m of memNames) await safeDelete(activeFf, m);
      },
    };
  }

  const tryWorkerFs = async (targetFf: FFmpeg): Promise<MountedInputs> => {
    const dirs: string[] = [];
    const inputPaths: string[] = [];
    const tag = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const dir = `/w_${tag}_${i}`;
        await targetFf.createDir(dir);
        const ok = await targetFf.mount(FFFSType.WORKERFS, { files: [f] }, dir);
        if (!ok) {
          throw new Error("WORKERFS filesystem is not enabled in this core.");
        }
        dirs.push(dir);
        inputPaths.push(`${dir}/${f.name}`);
      }
      return {
        ff: targetFf,
        inputPaths,
        cleanup: async () => {
          for (const d of dirs) await safeUnmountAndRm(targetFf, d);
        },
      };
    } catch (err) {
      for (const d of dirs) await safeUnmountAndRm(targetFf, d);
      throw err;
    }
  };

  try {
    return await tryWorkerFs(initialFf);
  } catch {
    emitLog(
      "info",
      "Loading single-threaded WORKERFS for zero-copy >400 MB access...",
    );
    const stFf = await ensureFfmpegLoaded(true);
    return await tryWorkerFs(stFf);
  }
}

function getMimeTypeForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case "mp4":
      return "video/mp4";
    case "mov":
      return "video/quicktime";
    case "webm":
      return "video/webm";
    case "mkv":
      return "video/x-matroska";
    case "mp3":
      return "audio/mpeg";
    case "m4a":
      return "audio/mp4";
    case "flac":
      return "audio/flac";
    case "wav":
      return "audio/wav";
    case "gif":
      return "image/gif";
    case "png":
      return "image/png";
    default:
      return "application/octet-stream";
  }
}

function triggerBrowserDownload(data: Uint8Array, fileName: string, ext: string): string {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const blob = new Blob([copy.buffer], { type: getMimeTypeForExt(ext) });

  if (data.byteLength <= DOWNLOAD_CACHE_MAX_BYTES) {
    downloadCache.set(fileName, { blob, fileName });
    while (downloadCache.size > 3) {
      const oldestKey = downloadCache.keys().next().value;
      if (oldestKey !== undefined) downloadCache.delete(oldestKey);
      else break;
    }
  } else {
    downloadCache.delete(fileName);
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return fileName;
}

export function wasmDownloadOutputAgain(outputName: string): boolean {
  const cached = downloadCache.get(outputName);
  if (!cached) {
    emitLog(
      "info",
      `${outputName} was over 150 MB and was freed from browser RAM after download.`,
    );
    return false;
  }
  const url = URL.createObjectURL(cached.blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = cached.fileName;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}

export function registerBrowserFile(file: File): string {
  const uid = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const virtualPath = `browser://${uid}/${file.name}`;
  const objectUrl = URL.createObjectURL(file);
  fileRegistry.set(virtualPath, { path: virtualPath, file, objectUrl });
  return virtualPath;
}

export function getBrowserFile(path: string): StoredBrowserFile | null {
  return fileRegistry.get(path) ?? null;
}

export function wasmStartupInit(): StartupPayload {
  let saved: BackendPersistedSettings = {
    ffmpegPath: "ffmpeg.wasm",
    ffmpegSource: "System PATH",
    defaultOutputDir: "Downloads",
    theme: "light",
    reduceMotion: false,
    inspectorOpen: true,
    lastTrimFormat: "mkv",
    lastConvertFormat: "mkv",
    lastJoinFormat: "mkv",
    lastToolsFormat: "mp4",
    recentFiles: [],
  };
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<BackendPersistedSettings>;
      saved = { ...saved, ...parsed };
    }
  } catch {
    // ignore invalid localStorage JSON
  }

  return {
    settings: saved,
    ffmpeg: {
      ffmpegPath: "ffmpeg.wasm",
      ffprobePath: "ffmpeg.wasm",
      version: "0.12 (WebAssembly)",
      source: ffmpegMultiThreaded ? "WebAssembly (Multi-threaded)" : "WebAssembly",
      encoders: WASM_ENCODERS,
    },
    losslessCutPath: null,
  };
}

export function wasmSaveSettings(settings: BackendPersistedSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore quota errors
  }
}

export function wasmSetWindowTheme(_theme: ThemeMode): void {
  // Browser handles theme via CSS classes on documentElement
}

function splitName(fileName: string): { stem: string; ext: string } {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0) return { stem: fileName, ext: "" };
  return {
    stem: fileName.slice(0, dot),
    ext: fileName.slice(dot + 1).toLowerCase(),
  };
}

function parseDurationFromLogs(lines: string[]): number | null {
  for (const line of lines) {
    const m = line.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (m) {
      const h = Number(m[1]);
      const min = Number(m[2]);
      const sec = Number(m[3]);
      if (Number.isFinite(h) && Number.isFinite(min) && Number.isFinite(sec)) {
        return h * 3600 + min * 60 + sec;
      }
    }
  }
  return null;
}

function parseStreamsFromLogs(lines: string[]): ProbedMediaPayload["streams"] {
  const streams: ProbedMediaPayload["streams"] = [];
  for (const line of lines) {
    const vMatch = line.match(/Stream\s+#\d+:\d+.*?:\s*Video:\s*([^, (\r\n]+)/i);
    if (vMatch) {
      if (line.toLowerCase().includes("attached pic")) continue;
      const codecName = vMatch[1].toLowerCase();
      const dimMatch = line.match(/\b(\d{2,5})x(\d{2,5})\b/);
      const fpsMatch = line.match(/\b(\d+(?:\.\d+)?)\s*fps\b/i);
      const pixMatch = line.match(/\b(yuv\w+|rgb\w+|bgr\w+|nv12|p010le)\b/i);
      const profMatch = line.match(/Video:\s*[^(\r\n]+\(([^)]+)\)/i);
      streams.push({
        codecType: "video",
        codecName,
        profile: profMatch?.[1],
        width: dimMatch ? Number(dimMatch[1]) : undefined,
        height: dimMatch ? Number(dimMatch[2]) : undefined,
        pixFmt: pixMatch?.[1],
        fps: fpsMatch?.[1],
      });
      continue;
    }

    const aMatch = line.match(/Stream\s+#\d+:\d+.*?:\s*Audio:\s*([^, (\r\n]+)/i);
    if (aMatch) {
      const codecName = aMatch[1].toLowerCase();
      const srMatch = line.match(/(\d+)\s*Hz/i);
      const channels = /\bmono\b/i.test(line)
        ? 1
        : /\bstereo\b/i.test(line)
          ? 2
          : /\b5\.1\b/.test(line)
            ? 6
            : 2;
      streams.push({
        codecType: "audio",
        codecName,
        sampleRate: srMatch ? Number(srMatch[1]) : undefined,
        channels,
      });
    }
  }
  return streams;
}

async function probeHtml5Metadata(
  objectUrl: string,
): Promise<{ duration: number | null; width?: number; height?: number }> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    const cleanup = () => {
      video.removeAttribute("src");
      video.load();
    };
    const timer = window.setTimeout(() => {
      cleanup();
      resolve({ duration: null });
    }, 3000);
    video.onloadedmetadata = () => {
      window.clearTimeout(timer);
      const dur = Number.isFinite(video.duration) ? video.duration : null;
      const w = video.videoWidth || undefined;
      const h = video.videoHeight || undefined;
      cleanup();
      resolve({ duration: dur, width: w, height: h });
    };
    video.onerror = () => {
      window.clearTimeout(timer);
      cleanup();
      resolve({ duration: null });
    };
    video.src = objectUrl;
  });
}

export async function wasmProbeBrowserFiles(
  files: File[],
  existingPaths?: string[],
): Promise<ProbeBatchResult> {
  const probed: ProbedMediaPayload[] = [];
  const skipped: string[] = [];

  for (let idx = 0; idx < files.length; idx++) {
    const file = files[idx];
    const existing = existingPaths?.[idx];
    const virtualPath =
      existing && getBrowserFile(existing) ? existing : registerBrowserFile(file);
    const stored = getBrowserFile(virtualPath)!;
    const { stem, ext } = splitName(file.name);

    const htmlMeta = await probeHtml5Metadata(stored.objectUrl);
    const isAudioExt = ["mp3", "m4a", "wav", "flac", "ogg", "aac"].includes(ext);
    const hasHtml5Info =
      htmlMeta.duration !== null &&
      ((htmlMeta.width && htmlMeta.height) || isAudioExt || file.type.startsWith("audio/"));

    let duration: number | null = htmlMeta.duration;
    let streams: ProbedMediaPayload["streams"] = [];

    // Keep multi-threaded core hot when probing >400 MB files already parsed by HTML5
    if (!(file.size > MEMFS_FAST_MAX_BYTES && hasHtml5Info)) {
      let mounted: MountedInputs | null = null;
      try {
        const initialFf = await ensureFfmpegLoaded();
        mounted = await mountInputFiles(initialFf, [file]);
        const { logs } = await execCaptured(
          mounted.ff,
          ["-hide_banner", "-i", mounted.inputPaths[0]],
          10_000,
        );

        const parsedDur = parseDurationFromLogs(logs);
        if (parsedDur !== null) duration = parsedDur;
        streams = parseStreamsFromLogs(logs);
      } catch (err) {
        emitLog(
          "warn",
          `FFmpeg probe fallback for ${file.name}: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        if (mounted) await mounted.cleanup();
      }
    }

    if (streams.length === 0 && hasHtml5Info) {
      streams =
        htmlMeta.width && htmlMeta.height
          ? [
              {
                codecType: "video",
                codecName: ext === "webm" ? "vp8" : "h264",
                width: htmlMeta.width,
                height: htmlMeta.height,
              },
              {
                codecType: "audio",
                codecName: ext === "webm" ? "opus" : "aac",
                channels: 2,
              },
            ]
          : [
              {
                codecType: "audio",
                codecName: ext === "mp3" ? "mp3" : "aac",
                channels: 2,
              },
            ];
    }

    if (streams.length === 0) {
      skipped.push(`${file.name}: could not detect any audio or video streams.`);
      continue;
    }

    const payload: ProbedMediaPayload = {
      path: virtualPath,
      fileName: file.name,
      stem,
      ext,
      folder: "Downloads",
      duration,
      startTime: 0,
      sizeBytes: file.size,
      needsRemux: false,
      streams,
    };
    stored.probed = payload;
    probed.push(payload);
  }

  return { probed, skipped };
}

export async function wasmProbeRegisteredPaths(paths: string[]): Promise<ProbeBatchResult> {
  const files: File[] = [];
  const validPaths: string[] = [];
  for (const p of paths) {
    const stored = getBrowserFile(p);
    if (stored) {
      files.push(stored.file);
      validPaths.push(p);
    }
  }
  return wasmProbeBrowserFiles(files, validPaths);
}

export function wasmResolveOutputPaths(
  requests: Array<{ folder: string; stem: string; ext: string }>,
): ResolvedPathResult[] {
  return requests.map((req) => {
    const stem = (req.stem || "output").trim() || "output";
    return {
      fullPath: `${stem}.${req.ext}`,
      finalStem: stem,
      collisionAdjusted: false,
    };
  });
}

async function extractBrowserThumbnails(
  objectUrl: string,
  duration: number,
  count = 10,
): Promise<string[]> {
  if (!Number.isFinite(duration) || duration <= 0.1) return [];
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = objectUrl;

    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      resolve([]);
      return;
    }

    const thumbs: string[] = [];
    let index = 0;
    const timestamps = Array.from({ length: count }, (_, i) =>
      Math.min(duration - 0.05, Math.max(0.05, ((i + 0.5) / count) * duration)),
    );

    const finish = () => {
      video.removeAttribute("src");
      video.load();
      resolve(thumbs);
    };

    const timeout = window.setTimeout(finish, 8000);

    video.onloadeddata = () => {
      video.currentTime = timestamps[0];
    };

    video.onseeked = () => {
      try {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        thumbs.push(canvas.toDataURL("image/jpeg", 0.55));
      } catch {
        thumbs.push("");
      }
      index += 1;
      if (index < timestamps.length) {
        video.currentTime = timestamps[index];
      } else {
        window.clearTimeout(timeout);
        finish();
      }
    };

    video.onerror = () => {
      window.clearTimeout(timeout);
      finish();
    };
  });
}

async function extractBrowserWaveform(file: File, buckets = 96): Promise<number[]> {
  if (file.size > 80 * 1024 * 1024) return [];
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return [];
  const ctx = new AudioCtx();
  try {
    const buf = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(buf);
    const channel = decoded.getChannelData(0);
    const step = Math.max(1, Math.floor(channel.length / buckets));
    const peaks: number[] = [];
    let maxPeak = 0.001;
    for (let i = 0; i < buckets; i++) {
      const start = i * step;
      const end = Math.min(channel.length, start + step);
      let peak = 0;
      for (let j = start; j < end; j += Math.max(1, Math.floor((end - start) / 40))) {
        const v = Math.abs(channel[j]);
        if (v > peak) peak = v;
      }
      peaks.push(peak);
      if (peak > maxPeak) maxPeak = peak;
    }
    return peaks.map((p) => Number((p / maxPeak).toFixed(3)));
  } catch {
    return [];
  } finally {
    void ctx.close().catch(() => {});
  }
}

let trimGeneration = 0;

export function wasmPrepareTrimFile(file: File, existingPath?: string): number {
  trimGeneration += 1;
  const gen = trimGeneration;

  // Run on the next macrotask so callers finish `trimGenRef.current = gen` before any Trim event fires.
  window.setTimeout(() => {
    void (async () => {
      if (gen !== trimGeneration) return;
      activeListeners.onTrimStatus?.({ generation: gen, status: "Inspecting video..." });

      try {
        const batch = await wasmProbeBrowserFiles(
          [file],
          existingPath ? [existingPath] : undefined,
        );
        if (gen !== trimGeneration) return;

        if (batch.probed.length === 0) {
          activeListeners.onTrimError?.({
            generation: gen,
            message: batch.skipped[0] ?? "Could not inspect selected file.",
          });
          return;
        }

        const probed = batch.probed[0];
        const stored = getBrowserFile(probed.path)!;

        activeListeners.onTrimReady?.({
          generation: gen,
          original: probed,
          working: probed,
        });

        activeListeners.onTrimPreview?.({
          generation: gen,
          previewPath: stored.objectUrl,
          mode: "direct",
        });

        activeListeners.onTrimKeyframes?.({
          generation: gen,
          keyframes: [],
        });

        const dur = probed.duration ?? 0;
        void extractBrowserThumbnails(stored.objectUrl, dur, 10).then((thumbs) => {
          if (gen === trimGeneration && thumbs.length > 0) {
            activeListeners.onTrimThumbnails?.({ generation: gen, thumbnails: thumbs });
          }
        });

        void extractBrowserWaveform(file, 96).then((peaks) => {
          if (gen === trimGeneration && peaks.length > 0) {
            activeListeners.onTrimWaveform?.({ generation: gen, peaks });
          }
        });
      } catch (err) {
        if (gen !== trimGeneration) return;
        activeListeners.onTrimError?.({
          generation: gen,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    })();
  }, 0);

  return gen;
}

export function wasmClearTrimPrep(): void {
  trimGeneration += 1;
}

export function wasmCancelJobs(): void {
  jobCancelled = true;
  if (ffmpegInstance) {
    try {
      ffmpegInstance.terminate();
    } catch {
      // ignore
    }
    ffmpegInstance = null;
    ffmpegLoadPromise = null;
    ffmpegReadyFlag = false;
  }
  currentJobLabel = null;
  emitProgress({ state: "cancelled", label: "Cancelled", progress: 0 });
  emitLog("warn", "FFmpeg.wasm job cancelled by user.");
}

async function attachCoverIfNeeded(
  ff: FFmpeg,
  videoMemPath: string,
  cover: CoverInputPayload | null | undefined,
  ext: string,
  sourceProbed?: ProbedMediaPayload,
): Promise<string> {
  if (!cover || ext === "webm" || ext === "mp3") return videoMemPath;
  const coverFile = getBrowserFile(cover.imagePath)?.file;
  if (!coverFile) return videoMemPath;

  const imgMem = sanitizeMemName("cover", coverFile.name);
  const outMem = sanitizeMemName("covered", `out.${ext}`);
  await ff.writeFile(imgMem, await fetchFile(coverFile));

  try {
    if (cover.mode === "attach") {
      if (ext === "mkv") {
        await execExport(ff, [
          "-y",
          "-i",
          videoMemPath,
          "-c",
          "copy",
          "-attach",
          imgMem,
          "-metadata:s:t",
          "mimetype=image/jpeg",
          outMem,
        ]);
      } else {
        await execExport(ff, [
          "-y",
          "-i",
          videoMemPath,
          "-i",
          imgMem,
          "-map",
          "0",
          "-map",
          "1",
          "-c",
          "copy",
          "-c:v:1",
          "mjpeg",
          "-disposition:v:1",
          "attached_pic",
          outMem,
        ]);
      }
      await safeDelete(ff, videoMemPath);
      await safeDelete(ff, imgMem);
      return outMem;
    }

    // Prepend opening frame
    const introMem = sanitizeMemName("intro", `intro.${ext}`);
    const dur = Math.max(0.5, Math.min(5, cover.durationSec || 1.5));
    const vStream = sourceProbed?.streams.find((s) => s.codecType === "video");
    const hasAudio =
      sourceProbed?.streams.some((s) => s.codecType === "audio") ?? true;
    const w = Math.max(2, Math.floor((vStream?.width ?? 1280) / 2) * 2);
    const h = Math.max(2, Math.floor((vStream?.height ?? 720) / 2) * 2);
    const scalePad = `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p`;

    await execExport(ff, [
      "-y",
      "-loop",
      "1",
      "-t",
      dur.toFixed(2),
      "-i",
      imgMem,
      ...(hasAudio
        ? [
            "-f",
            "lavfi",
            "-t",
            dur.toFixed(2),
            "-i",
            "anullsrc=channel_layout=stereo:sample_rate=48000",
          ]
        : []),
      "-vf",
      scalePad,
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      ...(hasAudio ? ["-c:a", "aac", "-shortest"] : []),
      introMem,
    ]);

    const filterComplex = hasAudio
      ? `[0:v]${scalePad}[v0];[1:v]${scalePad}[v1];[v0][0:a][v1][1:a]concat=n=2:v=1:a=1[v][a]`
      : `[0:v]${scalePad}[v0];[1:v]${scalePad}[v1];[v0][v1]concat=n=2:v=1:a=0[v]`;
    await execExport(ff, [
      "-y",
      "-i",
      introMem,
      "-i",
      videoMemPath,
      "-filter_complex",
      filterComplex,
      "-map",
      "[v]",
      ...(hasAudio ? ["-map", "[a]", "-c:a", "aac"] : []),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      ...(ext === "mp4" || ext === "mov" ? ["-movflags", "+faststart"] : []),
      outMem,
    ]);
    await safeDelete(ff, introMem);
    await safeDelete(ff, imgMem);
    await safeDelete(ff, videoMemPath);
    return outMem;
  } catch (err) {
    await safeDelete(ff, imgMem);
    await safeDelete(ff, outMem);
    emitLog("warn", `Cover image skipped: ${String(err)}`);
    return videoMemPath;
  }
}

export async function wasmStartTrimSegments(params: {
  originalPath: string;
  segments: Array<{ start: number; end: number }>;
  merge: boolean;
  ext: string;
  exact: boolean;
  outputStem: string;
  cover?: CoverInputPayload | null;
}): Promise<void> {
  const stored = getBrowserFile(params.originalPath);
  if (!stored) throw new Error("Original file is no longer in browser memory.");

  jobCancelled = false;
  const initialFf = await ensureFfmpegLoaded();
  const stem = params.outputStem || "trimmed";
  const hasVideo =
    stored.probed?.streams.some((s) => s.codecType === "video") ?? true;

  currentJobLabel =
    params.segments.length > 1
      ? params.merge
        ? `Merging ${params.segments.length} segments...`
        : `Exporting ${params.segments.length} parts...`
      : "Trimming video...";
  emitProgress({ state: "running", label: currentJobLabel, progress: 0 });

  const mounted = await mountInputFiles(initialFf, [stored.file]);
  const ff = mounted.ff;
  const inMem = mounted.inputPaths[0];
  const tempFiles: string[] = [];
  try {
    const codecFlags = params.exact
      ? buildWasmEncodeArgs(params.ext, hasVideo)
      : [...buildWasmCopyArgs(params.ext), "-avoid_negative_ts", "make_zero"];

    if (params.segments.length === 1 || !params.merge) {
      let lastFileName = "";
      for (let i = 0; i < params.segments.length; i++) {
        if (jobCancelled) return;
        const seg = params.segments[i];
        const dur = Math.max(0.05, seg.end - seg.start);
        currentJobDurationSec = dur;
        currentJobProgressBase = Math.round((i / params.segments.length) * 100);
        currentJobProgressSpan = Math.round(100 / params.segments.length);
        const partStem =
          params.segments.length > 1 ? `${stem}_part${i + 1}` : stem;
        let outMem = sanitizeMemName(`trim_out_${i}`, `${partStem}.${params.ext}`);
        tempFiles.push(outMem);

        const args = [
          "-y",
          "-ss",
          seg.start.toFixed(3),
          "-i",
          inMem,
          "-t",
          dur.toFixed(3),
          ...codecFlags,
          outMem,
        ];

        await execExport(ff, args);
        if (jobCancelled) return;

        outMem = await attachCoverIfNeeded(
          ff,
          outMem,
          params.cover,
          params.ext,
          stored.probed,
        );
        tempFiles.push(outMem);

        const bytes = (await ff.readFile(outMem)) as Uint8Array;
        lastFileName = `${partStem}.${params.ext}`;
        triggerBrowserDownload(bytes, lastFileName, params.ext);
        await safeDelete(ff, outMem);
      }

      currentJobLabel = null;
      emitProgress({
        state: "success",
        label: "Saved",
        progress: 100,
        outputPath: lastFileName,
        outputCount: params.segments.length,
      });
      emitLog("success", `Downloaded ${lastFileName}`);
      return;
    }

    // Merge multiple segments
    const partFiles: string[] = [];
    for (let i = 0; i < params.segments.length; i++) {
      if (jobCancelled) return;
      const seg = params.segments[i];
      const dur = Math.max(0.05, seg.end - seg.start);
      currentJobDurationSec = dur;
      currentJobProgressBase = Math.round((i / params.segments.length) * 90);
      currentJobProgressSpan = Math.round(90 / params.segments.length);
      const partMem = sanitizeMemName(`part_${i}`, `seg.${params.ext}`);
      partFiles.push(partMem);
      tempFiles.push(partMem);

      const args = [
        "-y",
        "-ss",
        seg.start.toFixed(3),
        "-i",
        inMem,
        "-t",
        dur.toFixed(3),
        ...codecFlags,
        partMem,
      ];
      await execExport(ff, args);
      if (jobCancelled) return;
    }

    const listMem = sanitizeMemName("concat", "list.txt");
    tempFiles.push(listMem);
    const listText = partFiles.map((p) => `file '${p}'`).join("\n");
    await ff.writeFile(listMem, new TextEncoder().encode(listText));

    let mergedMem = sanitizeMemName("merged", `${stem}.${params.ext}`);
    tempFiles.push(mergedMem);
    await execExport(ff, [
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listMem,
      ...buildWasmCopyArgs(params.ext),
      mergedMem,
    ]);
    if (jobCancelled) return;

    mergedMem = await attachCoverIfNeeded(
      ff,
      mergedMem,
      params.cover,
      params.ext,
      stored.probed,
    );
    tempFiles.push(mergedMem);

    const bytes = (await ff.readFile(mergedMem)) as Uint8Array;
    const outFileName = `${stem}.${params.ext}`;
    triggerBrowserDownload(bytes, outFileName, params.ext);

    currentJobLabel = null;
    emitProgress({
      state: "success",
      label: "Saved",
      progress: 100,
      outputPath: outFileName,
      outputCount: 1,
    });
    emitLog("success", `Downloaded ${outFileName}`);
  } finally {
    for (const f of tempFiles) await safeDelete(ff, f);
    await mounted.cleanup();
    currentJobLabel = null;
    currentJobDurationSec = null;
    currentJobProgressBase = 0;
    currentJobProgressSpan = 100;
  }
}

export async function wasmStartConvert(params: {
  items: Array<{ inputPath: string; outputStem: string }>;
  ext: string;
  reencode: boolean;
  cover?: CoverInputPayload | null;
}): Promise<void> {
  jobCancelled = false;
  let lastFileName = "";
  let count = 0;

  for (let i = 0; i < params.items.length; i++) {
    if (jobCancelled) return;
    const item = params.items[i];
    const stored = getBrowserFile(item.inputPath);
    if (!stored) continue;

    const initialFf = await ensureFfmpegLoaded();
    const mounted = await mountInputFiles(initialFf, [stored.file]);
    const ff = mounted.ff;
    const inMem = mounted.inputPaths[0];
    let outMem = sanitizeMemName(`conv_out_${i}`, `${item.outputStem}.${params.ext}`);
    currentJobLabel = `Converting ${i + 1}/${params.items.length}: ${stored.file.name}`;
    currentJobDurationSec = stored.probed?.duration ?? null;
    currentJobProgressBase = Math.round((i / params.items.length) * 100);
    currentJobProgressSpan = Math.round(100 / params.items.length);
    emitProgress({
      state: "running",
      label: currentJobLabel,
      progress: currentJobProgressBase,
    });

    try {
      const hasVideo =
        stored.probed?.streams.some((s) => s.codecType === "video") ?? true;
      const args =
        params.reencode || params.ext === "mp3"
          ? ["-y", "-i", inMem, ...buildWasmEncodeArgs(params.ext, hasVideo), outMem]
          : ["-y", "-i", inMem, ...buildWasmCopyArgs(params.ext), outMem];

      await execExport(ff, args);
      if (jobCancelled) return;

      outMem = await attachCoverIfNeeded(
        ff,
        outMem,
        params.cover,
        params.ext,
        stored.probed,
      );

      const bytes = (await ff.readFile(outMem)) as Uint8Array;
      lastFileName = `${item.outputStem}.${params.ext}`;
      triggerBrowserDownload(bytes, lastFileName, params.ext);
      count += 1;
    } finally {
      await safeDelete(ff, outMem);
      await mounted.cleanup();
    }
  }

  currentJobLabel = null;
  currentJobDurationSec = null;
  currentJobProgressBase = 0;
  currentJobProgressSpan = 100;
  emitProgress({
    state: "success",
    label: "Saved",
    progress: 100,
    outputPath: lastFileName,
    outputCount: count,
  });
  emitLog("success", `Converted and downloaded ${count} file(s).`);
}

export async function wasmStartJoin(params: {
  inputPaths: string[];
  ext: string;
  allowReencode: boolean;
  outputStem: string;
}): Promise<void> {
  jobCancelled = false;
  const initialFf = await ensureFfmpegLoaded();
  const files: File[] = [];
  const infos: Array<ProbedMediaPayload | undefined> = [];
  for (const p of params.inputPaths) {
    const stored = getBrowserFile(p);
    if (!stored) throw new Error("One of the join clips is missing from memory.");
    files.push(stored.file);
    infos.push(stored.probed);
  }

  const mounted = await mountInputFiles(initialFf, files);
  const ff = mounted.ff;
  const inMems = mounted.inputPaths;
  const tempFiles: string[] = [];
  const stem = params.outputStem || "joined";
  const outMem = sanitizeMemName("join_out", `${stem}.${params.ext}`);
  tempFiles.push(outMem);

  currentJobLabel = params.allowReencode
    ? `Re-encoding & joining ${params.inputPaths.length} clips...`
    : `Joining ${params.inputPaths.length} clips...`;
  currentJobDurationSec = infos.reduce(
    (sum, inf) => sum + (inf?.duration ?? 0),
    0,
  ) || null;
  currentJobProgressBase = 0;
  currentJobProgressSpan = 100;
  emitProgress({ state: "running", label: currentJobLabel, progress: 0 });

  try {
    if (!params.allowReencode) {
      const listMem = sanitizeMemName("join_list", "list.txt");
      tempFiles.push(listMem);
      await ff.writeFile(
        listMem,
        new TextEncoder().encode(inMems.map((m) => `file '${m}'`).join("\n")),
      );
      await execExport(ff, [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listMem,
        ...buildWasmCopyArgs(params.ext),
        outMem,
      ]);
    } else {
      const baseVideo = infos[0]?.streams.find((s) => s.codecType === "video");
      const w = Math.max(2, Math.floor((baseVideo?.width ?? 1280) / 2) * 2);
      const h = Math.max(2, Math.floor((baseVideo?.height ?? 720) / 2) * 2);
      const hasAnyAudio = infos.some((info) =>
        info ? info.streams.some((s) => s.codecType === "audio") : true,
      );

      const args: string[] = ["-y"];
      for (const m of inMems) args.push("-i", m);

      const filterParts: string[] = [];
      let concatInputs = "";
      for (let idx = 0; idx < inMems.length; idx++) {
        filterParts.push(
          `[${idx}:V:0]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v${idx}]`,
        );
        concatInputs += `[v${idx}]`;
        if (hasAnyAudio) {
          const clipHasAudio = infos[idx]
            ? infos[idx]!.streams.some((s) => s.codecType === "audio")
            : true;
          if (clipHasAudio) {
            filterParts.push(
              `[${idx}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${idx}]`,
            );
          } else {
            const dur = Math.max(0.05, infos[idx]?.duration ?? 0.5);
            filterParts.push(
              `anullsrc=r=48000:cl=stereo,atrim=duration=${dur.toFixed(3)}[a${idx}]`,
            );
          }
          concatInputs += `[a${idx}]`;
        }
      }

      const outLabels = hasAnyAudio ? "[v][a]" : "[v]";
      const filterComplex = `${filterParts.join(";")};${concatInputs}concat=n=${inMems.length}:v=1:a=${hasAnyAudio ? 1 : 0}${outLabels}`;
      args.push("-filter_complex", filterComplex, "-map", "[v]");
      if (hasAnyAudio) args.push("-map", "[a]");

      if (params.ext === "webm") {
        args.push(
          "-threads",
          String(getSafeWasmThreads()),
          "-c:v",
          "libvpx",
          "-deadline",
          "realtime",
          "-cpu-used",
          "6",
          "-crf",
          "30",
          "-b:v",
          "2M",
          ...(hasAnyAudio ? ["-c:a", "libvorbis", "-b:a", "128k"] : []),
        );
      } else {
        args.push(
          "-threads",
          String(getSafeWasmThreads()),
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-crf",
          "20",
          "-pix_fmt",
          "yuv420p",
          ...(hasAnyAudio ? ["-c:a", "aac", "-b:a", "192k"] : []),
          ...(params.ext === "mp4" || params.ext === "mov"
            ? ["-movflags", "+faststart"]
            : []),
        );
      }
      args.push(outMem);
      await execExport(ff, args);
    }
    if (jobCancelled) return;

    const bytes = (await ff.readFile(outMem)) as Uint8Array;
    const outFileName = `${stem}.${params.ext}`;
    triggerBrowserDownload(bytes, outFileName, params.ext);

    currentJobLabel = null;
    emitProgress({
      state: "success",
      label: "Saved",
      progress: 100,
      outputPath: outFileName,
      outputCount: 1,
    });
    emitLog("success", `Downloaded ${outFileName}`);
  } finally {
    for (const f of tempFiles) await safeDelete(ff, f);
    await mounted.cleanup();
    currentJobLabel = null;
    currentJobDurationSec = null;
    currentJobProgressBase = 0;
    currentJobProgressSpan = 100;
  }
}

export async function wasmSaveFrame(params: {
  inputPath: string;
  timestamp: number;
  outputStem: string;
}): Promise<string> {
  const stored = getBrowserFile(params.inputPath);
  if (!stored) throw new Error("Source file is missing from browser memory.");
  const initialFf = await ensureFfmpegLoaded();
  const mounted = await mountInputFiles(initialFf, [stored.file]);
  const ff = mounted.ff;
  const inMem = mounted.inputPaths[0];
  const outMem = sanitizeMemName("frame_out", `${params.outputStem}.png`);
  try {
    await execExport(ff, [
      "-y",
      "-ss",
      Math.max(0, params.timestamp).toFixed(3),
      "-i",
      inMem,
      "-frames:v",
      "1",
      outMem,
    ]);
    const bytes = (await ff.readFile(outMem)) as Uint8Array;
    const outName = `${params.outputStem}.png`;
    return triggerBrowserDownload(bytes, outName, "png");
  } finally {
    await safeDelete(ff, outMem);
    await mounted.cleanup();
  }
}

export async function wasmStartCompress(params: {
  inputPath: string;
  preset: "high" | "balanced" | "small" | "target";
  targetSizeMb: number;
  maxHeight: number;
  ext: string;
  outputStem: string;
  durationSec: number | null;
}): Promise<void> {
  const stored = getBrowserFile(params.inputPath);
  if (!stored) throw new Error("Source file is missing from browser memory.");
  jobCancelled = false;
  const initialFf = await ensureFfmpegLoaded();
  const mounted = await mountInputFiles(initialFf, [stored.file]);
  const ff = mounted.ff;
  const inMem = mounted.inputPaths[0];
  const stem = params.outputStem || "compressed";
  const outMem = sanitizeMemName("comp_out", `${stem}.${params.ext}`);

  currentJobLabel = "Compressing video...";
  currentJobDurationSec = params.durationSec ?? stored.probed?.duration ?? null;
  currentJobProgressBase = 0;
  currentJobProgressSpan = 100;
  emitProgress({ state: "running", label: currentJobLabel, progress: 0 });

  try {
    const args = ["-y", "-i", inMem, "-map", "0:V:0?", "-map", "0:a?"];

    if (params.maxHeight > 0) {
      args.push("-vf", `scale=-2:'min(ih,${params.maxHeight})',format=yuv420p`);
    } else {
      args.push("-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p");
    }

    args.push(
      "-threads",
      String(getSafeWasmThreads()),
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
    );

    if (params.preset === "target") {
      const dur = Math.max(1, params.durationSec ?? 30);
      const totalKbps = Math.max(120, Math.floor((params.targetSizeMb * 8192) / dur));
      const audioKbps = Math.min(128, Math.floor(totalKbps * 0.2));
      const videoKbps = Math.max(80, totalKbps - audioKbps);
      args.push(
        "-b:v",
        `${videoKbps}k`,
        "-maxrate",
        `${Math.round(videoKbps * 1.25)}k`,
        "-bufsize",
        `${videoKbps * 2}k`,
        "-c:a",
        "aac",
        "-b:a",
        `${audioKbps}k`,
      );
    } else {
      const crf =
        params.preset === "high" ? "20" : params.preset === "small" ? "29" : "24";
      args.push("-crf", crf, "-c:a", "aac", "-b:a", "128k");
    }

    if (params.ext === "mp4" || params.ext === "mov") {
      args.push("-movflags", "+faststart");
    }

    args.push(outMem);
    await execExport(ff, args);
    if (jobCancelled) return;

    const bytes = (await ff.readFile(outMem)) as Uint8Array;
    const outFileName = `${stem}.${params.ext}`;
    triggerBrowserDownload(bytes, outFileName, params.ext);

    currentJobLabel = null;
    emitProgress({
      state: "success",
      label: "Saved",
      progress: 100,
      outputPath: outFileName,
      outputCount: 1,
    });
    emitLog("success", `Downloaded ${outFileName}`);
  } finally {
    await safeDelete(ff, outMem);
    await mounted.cleanup();
    currentJobLabel = null;
    currentJobDurationSec = null;
    currentJobProgressBase = 0;
    currentJobProgressSpan = 100;
  }
}

export async function wasmStartGif(params: {
  inputPath: string;
  start: number;
  end: number;
  fps: number;
  width: number;
  outputStem: string;
}): Promise<void> {
  const stored = getBrowserFile(params.inputPath);
  if (!stored) throw new Error("Source file is missing from browser memory.");
  jobCancelled = false;
  const initialFf = await ensureFfmpegLoaded();
  const mounted = await mountInputFiles(initialFf, [stored.file]);
  const ff = mounted.ff;
  const inMem = mounted.inputPaths[0];
  const paletteMem = sanitizeMemName("palette", "palette.png");
  const stem = params.outputStem || "clip";
  const outMem = sanitizeMemName("gif_out", `${stem}.gif`);

  currentJobLabel = "Generating GIF...";
  currentJobDurationSec = Math.max(0.2, params.end - params.start);
  currentJobProgressBase = 0;
  currentJobProgressSpan = 100;
  emitProgress({ state: "running", label: currentJobLabel, progress: 0 });

  try {
    const dur = Math.max(0.2, params.end - params.start);
    const vf = `fps=${params.fps},scale=${params.width}:-1:flags=lanczos`;

    await execExport(ff, [
      "-y",
      "-ss",
      params.start.toFixed(3),
      "-t",
      dur.toFixed(3),
      "-i",
      inMem,
      "-vf",
      `${vf},palettegen`,
      paletteMem,
    ]);
    if (jobCancelled) return;

    await execExport(ff, [
      "-y",
      "-ss",
      params.start.toFixed(3),
      "-t",
      dur.toFixed(3),
      "-i",
      inMem,
      "-i",
      paletteMem,
      "-lavfi",
      `${vf} [x]; [x][1:v] paletteuse`,
      outMem,
    ]);
    if (jobCancelled) return;

    const bytes = (await ff.readFile(outMem)) as Uint8Array;
    const outFileName = `${stem}.gif`;
    triggerBrowserDownload(bytes, outFileName, "gif");

    currentJobLabel = null;
    emitProgress({
      state: "success",
      label: "Saved",
      progress: 100,
      outputPath: outFileName,
      outputCount: 1,
    });
    emitLog("success", `Downloaded ${outFileName}`);
  } finally {
    await safeDelete(ff, paletteMem);
    await safeDelete(ff, outMem);
    await mounted.cleanup();
    currentJobLabel = null;
    currentJobDurationSec = null;
    currentJobProgressBase = 0;
    currentJobProgressSpan = 100;
  }
}

export async function wasmStartAudioTool(params: {
  inputPath: string;
  action: "extract" | "remove";
  extractFormat: string;
  outputStem: string;
}): Promise<void> {
  const stored = getBrowserFile(params.inputPath);
  if (!stored) throw new Error("Source file is missing from browser memory.");
  jobCancelled = false;
  const initialFf = await ensureFfmpegLoaded();
  const mounted = await mountInputFiles(initialFf, [stored.file]);
  const ff = mounted.ff;
  const inMem = mounted.inputPaths[0];
  const { ext: srcExt } = splitName(stored.file.name);
  const outExt = params.action === "remove" ? srcExt || "mp4" : params.extractFormat;
  const stem = params.outputStem || "audio";
  const outMem = sanitizeMemName("aud_out", `${stem}.${outExt}`);

  currentJobLabel =
    params.action === "remove"
      ? "Removing audio stream..."
      : `Extracting ${outExt.toUpperCase()}...`;
  currentJobDurationSec = stored.probed?.duration ?? null;
  currentJobProgressBase = 0;
  currentJobProgressSpan = 100;
  emitProgress({ state: "running", label: currentJobLabel, progress: 0 });

  try {
    let args: string[];
    if (params.action === "remove") {
      args = ["-y", "-i", inMem, "-c:v", "copy", "-an", outMem];
    } else if (outExt === "mp3") {
      args = ["-y", "-i", inMem, "-vn", "-c:a", "libmp3lame", "-q:a", "2", outMem];
    } else if (outExt === "m4a") {
      args = ["-y", "-i", inMem, "-vn", "-c:a", "aac", "-b:a", "192k", outMem];
    } else if (outExt === "flac") {
      args = ["-y", "-i", inMem, "-vn", "-c:a", "flac", outMem];
    } else {
      args = ["-y", "-i", inMem, "-vn", "-c:a", "pcm_s16le", outMem];
    }

    await execExport(ff, args);
    if (jobCancelled) return;

    const bytes = (await ff.readFile(outMem)) as Uint8Array;
    const outFileName = `${stem}.${outExt}`;
    triggerBrowserDownload(bytes, outFileName, outExt);

    currentJobLabel = null;
    emitProgress({
      state: "success",
      label: "Saved",
      progress: 100,
      outputPath: outFileName,
      outputCount: 1,
    });
    emitLog("success", `Downloaded ${outFileName}`);
  } finally {
    await safeDelete(ff, outMem);
    await mounted.cleanup();
    currentJobLabel = null;
    currentJobDurationSec = null;
    currentJobProgressBase = 0;
    currentJobProgressSpan = 100;
  }
}

export function pickBrowserFilesDialog(
  accept: string,
  multiple: boolean,
): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = "none";

    let settled = false;
    const done = (files: File[]) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("focus", onFocus);
      if (input.parentNode) input.parentNode.removeChild(input);
      resolve(files);
    };

    const onFocus = () => {
      window.setTimeout(() => {
        done(input.files ? Array.from(input.files) : []);
      }, 300);
    };

    input.onchange = () => {
      done(input.files ? Array.from(input.files) : []);
    };
    window.addEventListener("focus", onFocus);
    document.body.appendChild(input);
    input.click();
  });
}
