import {
  MetadataBatchItem,
  MetadataCleanMode,
  MetadataFileKind,
  MetadataFinding,
} from "../types/video";

const IMAGE_EXTS = new Set([
  "jpg", "jpeg", "png", "webp", "heic", "heif", "avif", "tif", "tiff",
  "gif", "bmp", "dng", "cr2", "cr3", "nef", "arw", "raf", "orf", "rw2",
]);
const VIDEO_EXTS = new Set([
  "mp4", "mkv", "mov", "webm", "avi", "m4v", "ts", "mts", "wmv", "flv",
  "mpg", "mpeg", "3gp",
]);
const AUDIO_EXTS = new Set([
  "mp3", "m4a", "flac", "wav", "ogg", "opus", "aac", "wma", "aiff",
]);
const OFFICE_EXTS = new Set([
  "docx", "xlsx", "pptx", "odt", "ods", "odp", "doc", "xls", "ppt",
]);

export function extFromPath(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function fileNameFromPath(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function kindFromPath(path: string): MetadataFileKind {
  const ext = extFromPath(path);
  if (IMAGE_EXTS.has(ext)) return "image";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (ext === "pdf") return "pdf";
  if (OFFICE_EXTS.has(ext)) return "office";
  return "other";
}

const SENSITIVE_PATTERNS = [
  /gps/i,
  /latitude|longitude|location/i,
  /serial/i,
  /author|creator|artist|owner|by-?line/i,
  /camera|make|model|lens/i,
  /software|history|documentid|instanceid|originaldocumentid/i,
  /comment|description|caption|title|subject|keywords/i,
  /date|time|timestamp/i,
  /email|phone|address|company|manager/i,
];

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_PATTERNS.some((p) => p.test(key));
}

/** Smart suggestion: deep only where light is known to leave leftovers. */
export function suggestMode(
  kind: MetadataFileKind,
  findings: MetadataFinding[] = [],
): MetadataCleanMode {
  if (kind === "pdf" || kind === "office") return "deep";
  const keys = findings.map((f) => f.key).join(" ");
  if (/thumbnail|history|chapter|attachment|subtitle|track/i.test(keys)) {
    return "deep";
  }
  if (kind === "video" && findings.some((f) => f.sensitive)) return "deep";
  return "light";
}

export function limitNoteFor(kind: MetadataFileKind, ext: string): string {
  const e = ext.toLowerCase();
  if (kind === "pdf") {
    return "Deep rebuild removes incremental-save leftovers best-effort; text stays selectable where the rebuild succeeds. Verify sensitive PDFs before sharing.";
  }
  if (e === "tif" || e === "tiff") {
    return "TIFF cleaning can be partial; some IFD tags may remain. Check the after-report.";
  }
  if (e === "avif" || e === "heic" || e === "heif") {
    return "AVIF/HEIC metadata support is partial in ExifTool; check the after-report.";
  }
  if (["raf", "cr2", "cr3", "nef", "arw", "dng"].includes(e)) {
    return "RAW files are cleaned on a copy only and some maker notes may be refused or remain.";
  }
  if (kind === "office") {
    return "Deep rebuild strips core/app properties and tracked-change metadata best-effort; visible document content is unchanged.";
  }
  if (kind === "video") {
    return "Deep removes chapters, stream tags, subtitles and attachments (stream copy, no re-encode). Visible content is unchanged.";
  }
  return "Filename and filesystem timestamps can still identify a file; content itself is never changed.";
}

export function dedupePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    const key = p.replace(/\//g, "\\").toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(p);
    }
  }
  return out;
}

export interface MetadataReportSummary {
  total: number;
  done: number;
  failed: number;
  skipped: number;
  sensitiveBefore: number;
  removedTotal: number;
}

export function summarizeReport(
  items: MetadataBatchItem[],
): MetadataReportSummary {
  return {
    total: items.length,
    done: items.filter((i) => i.status === "done").length,
    failed: items.filter((i) => i.status === "failed").length,
    skipped: items.filter((i) => i.status === "skipped").length,
    sensitiveBefore: items.reduce(
      (n, i) => n + i.findings.filter((f) => f.sensitive).length,
      0,
    ),
    removedTotal: items.reduce((n, i) => n + (i.removedCount ?? 0), 0),
  };
}

export function makeBatchItem(
  path: string,
  sizeBytes = 0,
): MetadataBatchItem {
  const kind = kindFromPath(path);
  return {
    id: `${path}-${Math.random().toString(36).slice(2, 8)}`,
    path,
    fileName: fileNameFromPath(path),
    ext: extFromPath(path),
    sizeBytes,
    kind,
    status: "pending",
    suggestedMode: suggestMode(kind),
    findings: [],
  };
}

export const MOCK_METADATA_ITEMS: MetadataBatchItem[] = [
  {
    id: "mock-photo",
    path: "F:\\Photos\\IMG_2041.jpg",
    fileName: "IMG_2041.jpg",
    ext: "jpg",
    sizeBytes: 4_820_000,
    kind: "image",
    status: "ready",
    suggestedMode: "light",
    findings: [
      { key: "GPSPosition", label: "GPS position", value: "23.8103, 90.4125", sensitive: true },
      { key: "Make", label: "Camera make", value: "SamplePhone", sensitive: true },
      { key: "DateTimeOriginal", label: "Date taken", value: "2026:12:16 21:04:11", sensitive: true },
      { key: "Orientation", label: "Orientation (kept)", value: "Rotate 90 CW", sensitive: false },
    ],
  },
  {
    id: "mock-video",
    path: "F:\\Clips\\screen-recording.mp4",
    fileName: "screen-recording.mp4",
    ext: "mp4",
    sizeBytes: 38_400_000,
    kind: "video",
    status: "ready",
    suggestedMode: "deep",
    findings: [
      { key: "CreateDate", label: "Created", value: "2026:12:16 20:11:02", sensitive: true },
      { key: "Chapter", label: "Chapters", value: "3 chapters", sensitive: true },
    ],
  },
  {
    id: "mock-pdf",
    path: "F:\\Docs\\assignment.pdf",
    fileName: "assignment.pdf",
    ext: "pdf",
    sizeBytes: 912_000,
    kind: "pdf",
    status: "ready",
    suggestedMode: "deep",
    findings: [
      { key: "Author", label: "Author", value: "Sample Author", sensitive: true },
      { key: "Creator", label: "Creator app", value: "Sample Writer", sensitive: true },
    ],
  },
];
