import {
  EncoderCapabilities,
  ImageFormat,
  JoinCheckRow,
  JoinMismatch,
  MediaInfo,
  OutputFormat,
  StreamInfo,
  TrimSegment,
} from "../types/video";

export const IMAGE_FILE_EXTENSIONS = new Set([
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
]);

export function isImageExtension(ext: string): boolean {
  return IMAGE_FILE_EXTENSIONS.has(ext.trim().toLowerCase().replace(/^\./, ""));
}

export function isImageFilePath(path: string): boolean {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return false;
  return isImageExtension(path.slice(dot + 1));
}

export function isImageMedia(info: Pick<MediaInfo, "ext" | "duration" | "streams">): boolean {
  if (isImageExtension(info.ext)) return true;
  const v = info.streams.find((s) => s.codecType === "video");
  const hasAudio = info.streams.some((s) => s.codecType === "audio");
  return Boolean(
    v &&
      !hasAudio &&
      info.duration === null &&
      ["png", "mjpeg", "webp", "bmp", "tiff", "gif"].includes(v.codecName),
  );
}

export function getImageEncoderUnsupportedReason(
  ext: ImageFormat,
  encoders: string[],
): string | null {
  if (encoders.length === 0) return null;
  const set = new Set(encoders);
  if (ext === "webp" && !set.has("libwebp")) {
    return "No WebP encoder (libwebp) in this FFmpeg build.";
  }
  if (ext === "avif" && !set.has("libaom-av1") && !set.has("libsvtav1")) {
    return "No AVIF encoder (libaom-av1 or libsvtav1) in this FFmpeg build.";
  }
  return null;
}

// Container codec compatibility table for stream-copying
export const COPY_OK: Record<
  Exclude<OutputFormat, "mkv">,
  { video: Set<string>; audio: Set<string> }
> = {
  mp4: {
    video: new Set(["h264", "hevc", "av1", "vp9", "mpeg4"]),
    audio: new Set(["aac", "mp3", "opus", "ac3", "eac3", "flac", "alac"]),
  },
  mov: {
    video: new Set(["h264", "hevc", "mpeg4", "prores", "mjpeg"]),
    audio: new Set(["aac", "mp3", "alac", "ac3", "pcm_s16le", "pcm_s24le"]),
  },
  webm: {
    video: new Set(["vp8", "vp9", "av1"]),
    audio: new Set(["opus", "vorbis"]),
  },
  mp3: {
    video: new Set<string>(),
    audio: new Set(["mp3"]),
  },
};

export function getEncoderCapabilities(encoders: string[]): EncoderCapabilities {
  const set = new Set(encoders);
  const hasH264 =
    set.has("libx264") ||
    set.has("libopenh264") ||
    set.has("h264_mf") ||
    set.has("mpeg4");
  const hasHevc = set.has("libx265") || set.has("hevc_mf");
  const hasWebmVideo = set.has("libvpx-vp9") || set.has("libvpx");
  const hasWebmAudio = set.has("libopus") || set.has("libvorbis");
  const hasAac = set.has("aac") || set.has("aac_mf");
  const hasMp3 = set.has("libmp3lame") || set.has("mp3_mf");

  return {
    hasH264,
    hasHevc,
    hasWebmVideo,
    hasWebmAudio,
    hasWebm: hasWebmVideo && hasWebmAudio,
    hasAac,
    hasMp3,
  };
}

/**
 * Returns a human-readable reason why re-encoding into `ext` is disabled
 * by the active FFmpeg build's encoder list, or `null` if supported.
 */
export function getReencodeUnsupportedReason(
  ext: OutputFormat,
  encoders: string[],
): string | null {
  const caps = getEncoderCapabilities(encoders);
  if (ext === "mp3") {
    return caps.hasMp3
      ? null
      : "No MP3 encoder (libmp3lame or mp3_mf) in this FFmpeg build.";
  }
  if (ext === "webm") {
    if (!caps.hasWebmVideo && !caps.hasWebmAudio) {
      return "No WebM video (libvpx-vp9/libvpx) or audio (libopus/libvorbis) encoder in this FFmpeg build.";
    }
    if (!caps.hasWebmVideo) {
      return "No WebM video encoder (libvpx-vp9 or libvpx) in this FFmpeg build.";
    }
    if (!caps.hasWebmAudio) {
      return "No WebM audio encoder (libopus or libvorbis) in this FFmpeg build.";
    }
    return null;
  }
  // mkv, mp4, mov use H.264/MPEG4 + AAC
  if (!caps.hasH264) {
    return "No H.264/MPEG4 video encoder (libx264, libopenh264, h264_mf, or mpeg4) in this FFmpeg build.";
  }
  if (!caps.hasAac) {
    return "No AAC audio encoder in this FFmpeg build.";
  }
  return null;
}

export function fmtTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalMs = Math.round(safe * 1000);
  const h = Math.floor(totalMs / 3_600_000);
  const remH = totalMs % 3_600_000;
  const m = Math.floor(remH / 60_000);
  const remM = remH % 60_000;
  const s = Math.floor(remM / 1000);
  const ms = remM % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

export function fmtShortTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function parseTime(text: string): number | null {
  const parts = text.trim().split(":");
  if (parts.length < 1 || parts.length > 3) return null;
  let total = 0;
  for (const part of parts) {
    if (!part.trim()) return null;
    const val = Number(part);
    if (!Number.isFinite(val) || val < 0) return null;
    total = total * 60 + val;
  }
  return total;
}

export function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function firstStream(info: MediaInfo, kind: "video" | "audio"): StreamInfo | undefined {
  return info.streams.find((s) => s.codecType === kind);
}

export function describeMedia(info: MediaInfo): string {
  if (info.missing) {
    return info.previewSubtitle || "Source file not found";
  }
  const parts: string[] = [];
  const v = firstStream(info, "video");
  if (isImageMedia(info)) {
    if (v) {
      parts.push(`${v.codecName.toUpperCase()} ${v.width}×${v.height}`);
      if (v.pixFmt) parts.push(v.pixFmt);
    } else {
      parts.push(info.ext.toUpperCase() || "IMAGE");
    }
    return parts.join(" · ");
  }
  const a = firstStream(info, "audio");
  if (v) {
    parts.push(`${v.codecName.toUpperCase()} ${v.width}×${v.height}`);
  }
  parts.push(a ? a.codecName.toUpperCase() : "No audio");
  if (info.duration !== null) {
    parts.push(fmtTime(info.duration));
  } else {
    parts.push("Unknown length");
  }
  return parts.join(" · ");
}

export function copyProblems(info: MediaInfo, ext: OutputFormat): string[] {
  if (ext === "mkv") return [];
  const allowed = COPY_OK[ext];
  const bad: string[] = [];
  for (const s of info.streams) {
    if (s.codecType === "video" || s.codecType === "audio") {
      const set = allowed[s.codecType];
      if (set.size > 0 && !set.has(s.codecName)) {
        bad.push(`${s.codecType} codec '${s.codecName}'`);
      }
    }
  }
  if (ext === "mp3") {
    const hasAudio = info.streams.some((s) => s.codecType === "audio");
    if (!hasAudio) {
      return ["no audio track"];
    }
    const isMp3 = info.streams.some((s) => s.codecName === "mp3");
    if (!isMp3) {
      return ["audio is not already MP3"];
    }
  }
  return bad;
}

const WINDOWS_RESERVED = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

export function validateWindowsFilename(stem: string): string | null {
  if (!stem.trim()) {
    return "Filename cannot be empty.";
  }
  const invalidMatch = stem.match(/[<>:"/\\|?*\x00-\x1f]/);
  if (invalidMatch) {
    return `Character '${invalidMatch[0]}' is not allowed in Windows filenames.`;
  }
  if (/[ .]$/.test(stem)) {
    return "Windows filenames cannot end with a space or period.";
  }
  const baseUpper = stem.split(".")[0].toUpperCase();
  if (WINDOWS_RESERVED.has(baseUpper)) {
    return `'${baseUpper}' is a reserved Windows device name.`;
  }
  return null;
}

export function resolveOutputPath(
  folder: string,
  stem: string,
  ext: string,
  existingPaths: Set<string>,
): { fullPath: string; finalStem: string; collisionAdjusted: boolean } {
  const cleanFolder = folder.replace(/[\\/]+$/, "");
  const sep = cleanFolder.includes("/") && !cleanFolder.includes("\\") ? "/" : "\\";
  let candidateStem = stem;
  let candidatePath = `${cleanFolder}${sep}${candidateStem}.${ext}`;
  let n = 2;
  let adjusted = false;
  while (existingPaths.has(candidatePath.toLowerCase())) {
    adjusted = true;
    candidateStem = `${stem}_${n}`;
    candidatePath = `${cleanFolder}${sep}${candidateStem}.${ext}`;
    n += 1;
  }
  return {
    fullPath: candidatePath,
    finalStem: candidateStem,
    collisionAdjusted: adjusted,
  };
}

export function applyBatchPattern(pattern: string, sourceStem: string, index: number): string {
  return pattern
    .replace(/\{name\}/gi, sourceStem)
    .replace(/\{n\}/gi, String(index + 1));
}

export function filterAvailableMedia<T extends MediaInfo>(infos: readonly T[]): T[] {
  return infos.filter((info) => !info.missing);
}

export function analyzeJoin(infos: MediaInfo[]): {
  mismatches: JoinMismatch[];
  rows: JoinCheckRow[];
} {
  const available = filterAvailableMedia(infos);
  if (available.length < 2) {
    return { mismatches: [], rows: [] };
  }
  const base = available[0];
  const baseV = firstStream(base, "video");
  const baseA = firstStream(base, "audio");
  const baseLayout = base.streams
    .filter((s) => s.codecType === "video" || s.codecType === "audio")
    .map((s) => s.codecType)
    .join("+");

  const mismatches: JoinMismatch[] = [];
  const checks: Array<{
    label: string;
    key: string;
    getValue: (info: MediaInfo) => string;
  }> = [
    {
      label: "Track layout",
      key: "layout",
      getValue: (i) =>
        i.streams
          .filter((s) => s.codecType === "video" || s.codecType === "audio")
          .map((s) => s.codecType)
          .join(" + ") || "none",
    },
    {
      label: "Video codec",
      key: "v_codec",
      getValue: (i) => firstStream(i, "video")?.codecName.toUpperCase() ?? "—",
    },
    {
      label: "Profile",
      key: "profile",
      getValue: (i) => firstStream(i, "video")?.profile ?? "—",
    },
    {
      label: "Resolution",
      key: "size",
      getValue: (i) => {
        const v = firstStream(i, "video");
        return v?.width && v?.height ? `${v.width}×${v.height}` : "—";
      },
    },
    {
      label: "Pixel format",
      key: "pix_fmt",
      getValue: (i) => firstStream(i, "video")?.pixFmt ?? "—",
    },
    {
      label: "Frame rate",
      key: "fps",
      getValue: (i) => {
        const raw = firstStream(i, "video")?.fps;
        if (!raw) return "—";
        const [num, den] = raw.split("/").map(Number);
        const value = den ? num / den : num;
        return Number.isFinite(value) ? `${value.toFixed(3)} fps` : "—";
      },
    },
    {
      label: "Audio codec",
      key: "a_codec",
      getValue: (i) => firstStream(i, "audio")?.codecName.toUpperCase() ?? "No audio",
    },
    {
      label: "Sample rate",
      key: "sample_rate",
      getValue: (i) => {
        const a = firstStream(i, "audio");
        return a?.sampleRate ? `${(a.sampleRate / 1000).toFixed(1)} kHz` : "—";
      },
    },
    {
      label: "Channels",
      key: "channels",
      getValue: (i) => {
        const a = firstStream(i, "audio");
        if (!a?.channels) return "—";
        return a.channels === 2 ? "Stereo (2)" : a.channels === 1 ? "Mono (1)" : `${a.channels} ch`;
      },
    },
  ];

  const rows: JoinCheckRow[] = checks.map((chk) => {
    const expected = chk.getValue(base);
    const details: string[] = [];
    let matching = true;
    for (const item of available.slice(1)) {
      const got = chk.getValue(item);
      if (got !== expected) {
        matching = false;
        details.push(`${item.fileName}: ${got} (expected ${expected})`);
      }
    }
    return {
      label: chk.label,
      key: chk.key,
      expected,
      matching,
      details,
    };
  });

  for (const item of available.slice(1)) {
    const layout = item.streams
      .filter((s) => s.codecType === "video" || s.codecType === "audio")
      .map((s) => s.codecType)
      .join("+");
    if (layout !== baseLayout) {
      mismatches.push({
        fileName: item.fileName,
        detail: `${item.fileName}: different number or order of video/audio tracks`,
      });
      continue;
    }
    const v = firstStream(item, "video");
    const a = firstStream(item, "audio");
    if (baseV && v) {
      if (v.codecName !== baseV.codecName)
        mismatches.push({
          fileName: item.fileName,
          detail: `${item.fileName}: video codec is ${v.codecName}, first file has ${baseV.codecName}`,
        });
      if (v.profile !== baseV.profile)
        mismatches.push({
          fileName: item.fileName,
          detail: `${item.fileName}: video profile is ${v.profile ?? "unknown"}, first file has ${baseV.profile ?? "unknown"}`,
        });
      if (v.width !== baseV.width || v.height !== baseV.height)
        mismatches.push({
          fileName: item.fileName,
          detail: `${item.fileName}: resolution is ${v.width}×${v.height}, first file has ${baseV.width}×${baseV.height}`,
        });
      if (v.pixFmt !== baseV.pixFmt)
        mismatches.push({
          fileName: item.fileName,
          detail: `${item.fileName}: pixel format is ${v.pixFmt}, first file has ${baseV.pixFmt}`,
        });
      const fpsValue = (raw?: string) => {
        if (!raw) return 30;
        const [num, den] = raw.split("/").map(Number);
        const value = den ? num / den : num;
        return Number.isFinite(value) && value >= 1 && value <= 120 ? value : 30;
      };
      if (Math.abs(fpsValue(v.fps) - fpsValue(baseV.fps)) > 0.01)
        mismatches.push({
          fileName: item.fileName,
          detail: `${item.fileName}: frame rate is ${fpsValue(v.fps).toFixed(3)} fps, first file has ${fpsValue(baseV.fps).toFixed(3)} fps`,
        });
    }
    if (baseA && a) {
      if (a.codecName !== baseA.codecName)
        mismatches.push({
          fileName: item.fileName,
          detail: `${item.fileName}: audio codec is ${a.codecName}, first file has ${baseA.codecName}`,
        });
      if (a.sampleRate !== baseA.sampleRate)
        mismatches.push({
          fileName: item.fileName,
          detail: `${item.fileName}: sample rate is ${a.sampleRate} Hz, first file has ${baseA.sampleRate} Hz`,
        });
      if (a.channels !== baseA.channels)
        mismatches.push({
          fileName: item.fileName,
          detail: `${item.fileName}: audio channels is ${a.channels}, first file has ${baseA.channels}`,
        });
    }
  }

  return { mismatches, rows };
}

export function findNearestKeyframeBefore(keyframes: number[], time: number): number {
  if (!keyframes.length) return 0;
  let chosen = 0;
  for (const kf of keyframes) {
    if (kf <= time + 0.001) {
      chosen = kf;
    } else {
      break;
    }
  }
  return chosen;
}

const MIN_SEGMENT_SEC = 0.1;

export function makeSegmentId(): string {
  return `seg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function createInitialSegments(start: number, end: number): TrimSegment[] {
  if (!Number.isFinite(end) || end <= start + 0.05) return [];
  return [
    {
      id: makeSegmentId(),
      start: Math.max(0, start),
      end,
      keep: true,
    },
  ];
}

export function buildSegmentsFromRange(
  start: number,
  end: number,
  duration: number,
): { segments: TrimSegment[]; activeId: string | null } {
  const safeDur = Math.max(0, duration);
  if (safeDur <= 0.05) {
    return { segments: [], activeId: null };
  }
  const s = Math.max(0, Math.min(start, safeDur));
  const e = Math.max(s + 0.05, Math.min(end > 0 ? end : safeDur, safeDur));
  const list: TrimSegment[] = [];
  if (s > 0.1) {
    list.push({ id: makeSegmentId(), start: 0, end: s, keep: false });
  }
  const keepId = makeSegmentId();
  list.push({
    id: keepId,
    start: s > 0.1 ? s : 0,
    end: e < safeDur - 0.1 ? e : safeDur,
    keep: true,
  });
  if (e < safeDur - 0.1) {
    list.push({ id: makeSegmentId(), start: e, end: safeDur, keep: false });
  }
  return { segments: list, activeId: keepId };
}

export function sortSegments(segments: TrimSegment[]): TrimSegment[] {
  return [...segments].sort((a, b) => a.start - b.start);
}

export function getKeptSegments(segments: TrimSegment[]): TrimSegment[] {
  return sortSegments(segments).filter(
    (s) => s.keep && s.end - s.start >= MIN_SEGMENT_SEC / 2,
  );
}

export function getTotalKeptDuration(segments: TrimSegment[]): number {
  return getKeptSegments(segments).reduce((sum, s) => sum + Math.max(0, s.end - s.start), 0);
}

export function getCutRegions(
  segments: TrimSegment[],
  duration: number,
): Array<{ start: number; end: number; segmentId?: string }> {
  const safeDur = Math.max(0, duration);
  if (safeDur <= 0) return [];
  const sorted = sortSegments(segments);
  const cuts: Array<{ start: number; end: number; segmentId?: string }> = [];
  let cursor = 0;
  for (const seg of sorted) {
    if (seg.start > cursor + 0.01) {
      cuts.push({ start: cursor, end: Math.min(safeDur, seg.start) });
    }
    if (!seg.keep && seg.end > seg.start + 0.01) {
      cuts.push({
        start: Math.max(0, seg.start),
        end: Math.min(safeDur, seg.end),
        segmentId: seg.id,
      });
    }
    cursor = Math.max(cursor, seg.end);
  }
  if (cursor < safeDur - 0.01) {
    cuts.push({ start: cursor, end: safeDur });
  }
  return cuts;
}

export function isTimeInKeptSegment(segments: TrimSegment[], t: number): boolean {
  return getKeptSegments(segments).some((s) => t >= s.start - 0.01 && t <= s.end + 0.01);
}

export function findSegmentAtTime(segments: TrimSegment[], t: number): TrimSegment | undefined {
  const sorted = sortSegments(segments);
  return sorted.find((s) => t >= s.start - 0.01 && t <= s.end + 0.01);
}

export function splitSegmentsAt(
  segments: TrimSegment[],
  playhead: number,
  duration = 0,
): { segments: TrimSegment[]; activeId: string } | null {
  const sorted = sortSegments(segments);
  const idx = sorted.findIndex(
    (s) => playhead >= s.start + MIN_SEGMENT_SEC && playhead <= s.end - MIN_SEGMENT_SEC,
  );
  if (idx >= 0) {
    const target = sorted[idx];
    const rightId = makeSegmentId();
    const left: TrimSegment = { ...target, end: playhead };
    const right: TrimSegment = {
      id: rightId,
      start: playhead,
      end: target.end,
      keep: target.keep,
    };
    const next = [...sorted];
    next.splice(idx, 1, left, right);
    return { segments: next, activeId: rightId };
  }

  // If playhead falls inside an uncovered gap (e.g., after dragging Start/End inward), turn that gap into split parts
  if (duration > MIN_SEGMENT_SEC * 2 && playhead > MIN_SEGMENT_SEC && playhead < duration - MIN_SEGMENT_SEC) {
    let prevEnd = 0;
    let nextStart = duration;
    for (const s of sorted) {
      if (s.end <= playhead) prevEnd = Math.max(prevEnd, s.end);
      if (s.start >= playhead) {
        nextStart = Math.min(nextStart, s.start);
        break;
      }
    }
    if (playhead - prevEnd >= MIN_SEGMENT_SEC && nextStart - playhead >= MIN_SEGMENT_SEC) {
      const rightId = makeSegmentId();
      const next = sortSegments([
        ...sorted,
        { id: makeSegmentId(), start: prevEnd, end: playhead, keep: true },
        { id: rightId, start: playhead, end: nextStart, keep: true },
      ]);
      return { segments: next, activeId: rightId };
    }
  }

  return null;
}

export function addKeepSegment(
  segments: TrimSegment[],
  playhead: number,
  duration: number,
): { segments: TrimSegment[]; activeId: string } | null {
  const safeDur = Math.max(0, duration);
  if (safeDur < MIN_SEGMENT_SEC * 2) return null;

  const sorted = sortSegments(segments);
  // 1. Check if there is a disabled (cut) segment at playhead or anywhere: re-enable or add in gap
  const cutSeg = sorted.find((s) => !s.keep && s.end - s.start >= MIN_SEGMENT_SEC);
  const gaps = getCutRegions(sorted, safeDur).filter((g) => g.end - g.start >= MIN_SEGMENT_SEC);
  const gapWithPlayhead = gaps.find(
    (g) => playhead >= g.start && playhead <= g.end && !g.segmentId,
  );
  const largestGap = gaps
    .filter((g) => !g.segmentId)
    .sort((a, b) => b.end - b.start - (a.end - a.start))[0];
  const chosenGap = gapWithPlayhead ?? largestGap;

  if (chosenGap) {
    const newId = makeSegmentId();
    const added: TrimSegment = {
      id: newId,
      start: chosenGap.start,
      end: chosenGap.end,
      keep: true,
    };
    return { segments: sortSegments([...sorted, added]), activeId: newId };
  }

  if (cutSeg) {
    return {
      segments: sorted.map((s) => (s.id === cutSeg.id ? { ...s, keep: true } : s)),
      activeId: cutSeg.id,
    };
  }

  // Fallback: split the longest kept segment near playhead (or midpoint) so the user immediately has 2 segments
  const splitDirect = splitSegmentsAt(sorted, playhead, safeDur);
  if (splitDirect) return splitDirect;

  const longest = [...sorted].sort((a, b) => b.end - b.start - (a.end - a.start))[0];
  if (longest && longest.end - longest.start >= MIN_SEGMENT_SEC * 2) {
    return splitSegmentsAt(sorted, (longest.start + longest.end) / 2, safeDur);
  }
  return null;
}

export function updateActiveSegmentBounds(
  segments: TrimSegment[],
  activeId: string,
  nextStart: number | null,
  nextEnd: number | null,
  duration: number,
): { segments: TrimSegment[]; startTime: number; endTime: number } {
  const sorted = sortSegments(segments);
  const idx = sorted.findIndex((s) => s.id === activeId);
  if (idx < 0) {
    return { segments: sorted, startTime: nextStart ?? 0, endTime: nextEnd ?? duration };
  }
  const cur = sorted[idx];
  const safeDur = Math.max(duration, cur.end);

  // Stop at adjacent kept segments, but absorb adjacent cut-out (keep=false) chunks if expanding
  let minStart = 0;
  for (let i = idx - 1; i >= 0; i -= 1) {
    if (sorted[i].keep) {
      minStart = sorted[i].end;
      break;
    }
  }
  let maxEnd = safeDur;
  for (let i = idx + 1; i < sorted.length; i += 1) {
    if (sorted[i].keep) {
      maxEnd = sorted[i].start;
      break;
    }
  }

  let sVal = cur.start;
  let eVal = cur.end;
  if (nextStart !== null) {
    sVal = Math.max(minStart, Math.min(nextStart, eVal - MIN_SEGMENT_SEC));
  }
  if (nextEnd !== null) {
    eVal = Math.min(maxEnd, Math.max(nextEnd, sVal + MIN_SEGMENT_SEC));
  }

  const rebuilt: TrimSegment[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const seg = sorted[i];
    if (i === idx) {
      rebuilt.push({ ...seg, start: sVal, end: eVal });
    } else if (i < idx) {
      if (seg.end > sVal) {
        if (sVal - seg.start >= MIN_SEGMENT_SEC) {
          rebuilt.push({ ...seg, end: sVal });
        }
      } else {
        rebuilt.push(seg);
      }
    } else {
      if (seg.start < eVal) {
        if (seg.end - eVal >= MIN_SEGMENT_SEC) {
          rebuilt.push({ ...seg, start: eVal });
        }
      } else {
        rebuilt.push(seg);
      }
    }
  }

  return { segments: rebuilt, startTime: sVal, endTime: eVal };
}

export function findNextPlaybackStep(
  segments: TrimSegment[],
  currentTime: number,
): { action: "play" } | { action: "jump"; target: number } | { action: "stop"; target: number } {
  const kept = getKeptSegments(segments);
  if (kept.length === 0) return { action: "play" };
  if (kept.some((s) => currentTime >= s.start - 0.03 && currentTime < s.end - 0.03)) {
    return { action: "play" };
  }
  const nextKept = kept.find((s) => s.start > currentTime - 0.03);
  if (nextKept) {
    return { action: "jump", target: nextKept.start };
  }
  return { action: "stop", target: kept[kept.length - 1].end };
}
