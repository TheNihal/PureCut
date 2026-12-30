import { Zip, ZipPassThrough } from "fflate";
import { MediaInfo, StreamInfo } from "../types/video";
import { isImageMedia } from "./media";
import { resolveUniqueFilename, triggerBrowserDownload } from "./webFileHelpers";

const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "webp", "bmp", "tif", "tiff", "avif", "gif", "heic", "heif"]);
const AUDIO_EXTS = new Set(["mp3", "m4a", "wav", "flac", "ogg", "oga", "aac", "opus", "wma"]);
export const MAX_WAVEFORM_BYTES = 25 * 1024 * 1024; // 25 MB safety cap for AudioContext decode
export const MAX_WAVEFORM_DURATION_SEC = 10 * 60; // 10 min cap (~230 MB stereo float32 PCM worst-case)
export const MAX_ZIP_TOTAL_BYTES = 512 * 1024 * 1024; // 512 MB cap for in-browser ZIP export
const ZIP_STREAM_CHUNK_BYTES = 1024 * 1024; // 1 MB slices when Blob.stream() is unavailable

export function shouldSkipWebWaveform(
  fileSizeBytes: number,
  knownDurationSec?: number | null,
): boolean {
  if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0 || fileSizeBytes > MAX_WAVEFORM_BYTES) {
    return true;
  }
  if (
    typeof knownDurationSec === "number" &&
    Number.isFinite(knownDurationSec) &&
    knownDurationSec > MAX_WAVEFORM_DURATION_SEC
  ) {
    return true;
  }
  return false;
}

function splitFileName(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { stem: name, ext: "" };
  return {
    stem: name.slice(0, dot),
    ext: name.slice(dot + 1).toLowerCase(),
  };
}

function loadImageDimensions(url: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth || 0,
        height: img.naturalHeight || 0,
      });
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function probeVideoElement(
  url: string,
): Promise<{
  duration: number | null;
  width: number;
  height: number;
  thumbnail?: string;
  playable: boolean;
}> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;

    let settled = false;
    const finish = (result: {
      duration: number | null;
      width: number;
      height: number;
      thumbnail?: string;
      playable: boolean;
    }) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      resolve(result);
    };

    const timer = window.setTimeout(() => {
      finish({ duration: null, width: 0, height: 0, playable: false });
    }, 6000);

    video.onloadedmetadata = () => {
      const duration =
        Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
      const width = video.videoWidth || 0;
      const height = video.videoHeight || 0;

      if (width > 0 && height > 0) {
        const seekTarget = duration ? Math.min(duration * 0.15, 2) : 0;
        if (seekTarget > 0.05) {
          video.currentTime = seekTarget;
        } else {
          tryCapture();
        }
      } else {
        finish({ duration, width, height, playable: false });
      }
    };

    const tryCapture = () => {
      const duration =
        Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
      const width = video.videoWidth || 0;
      const height = video.videoHeight || 0;
      let thumbnail: string | undefined;
      try {
        if (width > 0 && height > 0) {
          const maxW = 320;
          const scale = Math.min(1, maxW / width);
          const cw = Math.max(1, Math.round(width * scale));
          const ch = Math.max(1, Math.round(height * scale));
          const canvas = document.createElement("canvas");
          canvas.width = cw;
          canvas.height = ch;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(video, 0, 0, cw, ch);
            thumbnail = canvas.toDataURL("image/jpeg", 0.78);
          }
        }
      } catch {
        // Ignore canvas capture failures on unsupported codecs.
      }
      finish({ duration, width, height, thumbnail, playable: width > 0 });
    };

    video.onseeked = tryCapture;
    video.onerror = () => finish({ duration: null, width: 0, height: 0, playable: false });
    video.src = url;
  });
}

function probeAudioElement(url: string): Promise<{ duration: number | null; playable: boolean }> {
  return new Promise((resolve) => {
    const audio = document.createElement("audio");
    audio.preload = "metadata";
    let settled = false;
    const finish = (duration: number | null, playable: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      audio.removeAttribute("src");
      audio.load();
      resolve({ duration, playable });
    };
    const timer = window.setTimeout(() => finish(null, false), 4000);
    audio.onloadedmetadata = () => {
      const d = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null;
      finish(d, true);
    };
    audio.onerror = () => finish(null, false);
    audio.src = url;
  });
}

/**
 * Inspects a browser `File` entirely client-side (zero upload) and returns a
 * `MediaInfo` object plus a live object URL preview for playback/thumbnails.
 */
export async function probeBrowserFile(
  file: File,
  existingKey?: string,
): Promise<{ media: MediaInfo; previewUrl: string; playable: boolean }> {
  const { stem, ext } = splitFileName(file.name);
  const pathKey = existingKey || file.name;
  const previewUrl = URL.createObjectURL(file);
  const id = `web-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const mime = (file.type || "").toLowerCase();
  const isImg = mime.startsWith("image/") || IMAGE_EXTS.has(ext);
  const isAud = mime.startsWith("audio/") || AUDIO_EXTS.has(ext);

  if (isImg) {
    const dims = await loadImageDimensions(previewUrl);
    const streams: StreamInfo[] = [
      {
        codecType: "video",
        codecName: ext || "image",
        width: dims?.width || undefined,
        height: dims?.height || undefined,
      },
    ];
    const media: MediaInfo = {
      id,
      path: pathKey,
      fileName: file.name,
      stem,
      ext: ext || "png",
      folder: "Browser local",
      duration: null,
      startTime: 0,
      sizeBytes: file.size,
      streams,
      needsRemux: false,
      previewColor: "from-slate-800 via-indigo-950/50 to-slate-900",
      thumbnail: previewUrl,
    };
    return { media, previewUrl, playable: true };
  }

  if (isAud) {
    const info = await probeAudioElement(previewUrl);
    const streams: StreamInfo[] = [
      {
        codecType: "audio",
        codecName: ext || "audio",
      },
    ];
    const media: MediaInfo = {
      id,
      path: pathKey,
      fileName: file.name,
      stem,
      ext: ext || "mp3",
      folder: "Browser local",
      duration: info.duration,
      startTime: 0,
      sizeBytes: file.size,
      streams,
      needsRemux: false,
      previewColor: "from-slate-800 via-sky-950/50 to-slate-900",
      previewSubtitle: info.duration ? undefined : "Duration read during export",
    };
    return { media, previewUrl, playable: info.playable };
  }

  // Video container
  const info = await probeVideoElement(previewUrl);
  const streams: StreamInfo[] = [
    {
      codecType: "video",
      codecName: ext === "mp4" || ext === "m4v" || ext === "mov" ? "h264" : ext || "video",
      width: info.width || undefined,
      height: info.height || undefined,
    },
    {
      codecType: "audio",
      codecName: ext === "webm" ? "opus" : "aac",
    },
  ];
  const media: MediaInfo = {
    id,
    path: pathKey,
    fileName: file.name,
    stem,
    ext: ext || "mp4",
    folder: "Browser local",
    duration: info.duration,
    startTime: 0,
    sizeBytes: file.size,
    streams,
    needsRemux: false,
    previewColor: "from-slate-800 via-indigo-950/40 to-slate-900",
    previewSubtitle: info.playable
      ? undefined
      : "Codec preview unavailable in browser — ffmpeg.wasm can still export",
    thumbnail: info.thumbnail,
  };
  return { media, previewUrl, playable: info.playable };
}

/**
 * Generates normalized waveform peaks (0.06..1.0) directly in the browser while
 * enforcing strict file-size (25 MB) and duration (10 min) caps to avoid OOM.
 * Returns `null` if skipped or decoding fails.
 */
export async function extractWebWaveformPeaks(
  file: File,
  bins = 80,
  knownDurationSec?: number | null,
): Promise<number[] | null> {
  if (shouldSkipWebWaveform(file.size, knownDurationSec)) return null;
  if (typeof window === "undefined") return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  const ctx = new AudioCtx();
  try {
    let buf: ArrayBuffer | null = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(buf);
    buf = null;
    if (decoded.duration > MAX_WAVEFORM_DURATION_SEC) {
      return null;
    }
    const channel = decoded.getChannelData(0);
    const blockSize = Math.max(1, Math.floor(channel.length / bins));
    const raw: number[] = [];
    let maxPeak = 0.001;
    for (let i = 0; i < bins; i += 1) {
      const start = i * blockSize;
      const end = Math.min(channel.length, start + blockSize);
      let sum = 0;
      let count = 0;
      // Stride through large blocks so waveform computation stays instant.
      const stride = Math.max(1, Math.floor((end - start) / 256));
      for (let j = start; j < end; j += stride) {
        sum += Math.abs(channel[j]);
        count += 1;
      }
      const avg = count > 0 ? sum / count : 0;
      raw.push(avg);
      if (avg > maxPeak) maxPeak = avg;
    }
    return raw.map((v) => Number(Math.max(0.06, v / maxPeak).toFixed(2)));
  } catch {
    return null;
  } finally {
    void ctx.close().catch(() => {});
  }
}

export interface ZipEntryInput {
  fileName: string;
  blob: Blob;
}

/**
 * Bundles multiple browser Blobs into a single collision-safe ZIP archive
 * completely client-side using streaming `fflate.Zip` (level 0 store) so only
 * one small chunk is buffered in RAM at a time instead of 3× the whole batch.
 */
export async function createZipBlob(entries: readonly ZipEntryInput[]): Promise<Blob> {
  const totalBytes = entries.reduce((sum, e) => sum + e.blob.size, 0);
  if (totalBytes > MAX_ZIP_TOTAL_BYTES) {
    throw new Error(
      `Batch exceeds the ${Math.round(MAX_ZIP_TOTAL_BYTES / (1024 * 1024))} MB browser ZIP limit. Download files individually or use PureCut Desktop.`,
    );
  }

  const outChunks: BlobPart[] = [];
  let zipError: unknown = null;
  const taken = new Set<string>();

  const zip = new Zip((err, data, _final) => {
    if (err) {
      zipError = err;
      return;
    }
    if (data && data.byteLength > 0) {
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      outChunks.push(copy);
    }
  });

  for (const entry of entries) {
    if (zipError) throw zipError;
    const { stem, ext } = splitFileName(entry.fileName);
    const unique = resolveUniqueFilename(stem || "file", ext, taken);
    const fileStream = new ZipPassThrough(unique.fileName);
    zip.add(fileStream);

    if (typeof entry.blob.stream === "function") {
      const reader = entry.blob.stream().getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            fileStream.push(value, false);
            if (zipError) throw zipError;
          }
        }
      } finally {
        reader.releaseLock();
      }
    } else {
      for (let offset = 0; offset < entry.blob.size; offset += ZIP_STREAM_CHUNK_BYTES) {
        const slice = entry.blob.slice(offset, offset + ZIP_STREAM_CHUNK_BYTES);
        const chunk = new Uint8Array(await slice.arrayBuffer());
        fileStream.push(chunk, false);
        if (zipError) throw zipError;
      }
    }
    fileStream.push(new Uint8Array(0), true);
  }

  zip.end();
  if (zipError) throw zipError;
  return new Blob(outChunks, { type: "application/zip" });
}

export async function downloadEntriesAsZip(
  entries: readonly ZipEntryInput[],
  zipFileName = "purecut-batch.zip",
): Promise<string> {
  const cleanName = zipFileName.toLowerCase().endsWith(".zip")
    ? zipFileName
    : `${zipFileName}.zip`;
  const zipBlob = await createZipBlob(entries);
  triggerBrowserDownload(zipBlob, cleanName);
  return cleanName;
}

/**
 * Helper to check if a browser `File` is an image by MIME type or extension.
 */
export function isBrowserImageFile(file: File): boolean {
  const mime = (file.type || "").toLowerCase();
  if (mime.startsWith("image/")) return true;
  const { ext } = splitFileName(file.name);
  if (IMAGE_EXTS.has(ext)) return true;
  return isImageMedia({
    ext,
    duration: null,
    streams: [],
  });
}

/**
 * Opens a native browser file picker and resolves the selected `File[]`.
 */
export function pickBrowserFiles(options: {
  accept?: string;
  multiple?: boolean;
}): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    if (options.accept) input.accept = options.accept;
    input.multiple = Boolean(options.multiple);
    input.style.display = "none";
    document.body.appendChild(input);

    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      input.remove();
    };

    input.onchange = () => {
      const files = Array.from(input.files ?? []);
      cleanup();
      resolve(files);
    };
    input.oncancel = () => {
      cleanup();
      resolve([]);
    };
    input.click();
  });
}
