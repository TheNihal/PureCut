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

// ---------------------------------------------------------------------------
// Client-side binary metadata inspection & stripping (JPG / PNG / WebP)
// Zero re-encoding, 100% browser-local.
// ---------------------------------------------------------------------------

function asciiSlice(bytes: Uint8Array, start: number, end: number): string {
  const safeEnd = Math.min(bytes.length, end);
  let out = "";
  for (let i = start; i < safeEnd; i += 1) {
    const c = bytes[i];
    out += c >= 32 && c <= 126 ? String.fromCharCode(c) : " ";
  }
  return out.trim();
}

function readU16(bytes: Uint8Array, off: number, littleEndian: boolean): number {
  if (off + 2 > bytes.length) return 0;
  return littleEndian
    ? bytes[off] | (bytes[off + 1] << 8)
    : (bytes[off] << 8) | bytes[off + 1];
}

function readU32(bytes: Uint8Array, off: number, littleEndian: boolean): number {
  if (off + 4 > bytes.length) return 0;
  if (littleEndian) {
    return (
      (bytes[off] |
        (bytes[off + 1] << 8) |
        (bytes[off + 2] << 16) |
        (bytes[off + 3] << 24)) >>>
      0
    );
  }
  return (
    ((bytes[off] << 24) |
      (bytes[off + 1] << 16) |
      (bytes[off + 2] << 8) |
      bytes[off + 3]) >>>
    0
  );
}

function readRational(bytes: Uint8Array, off: number, le: boolean): number | null {
  if (off + 8 > bytes.length) return null;
  const num = readU32(bytes, off, le);
  const den = readU32(bytes, off + 4, le);
  if (den === 0) return null;
  return num / den;
}

function readAsciiTag(
  bytes: Uint8Array,
  entry: number,
  tiffStart: number,
  le: boolean,
): string {
  const valCount = readU32(bytes, entry + 4, le);
  if (valCount <= 0 || valCount >= 256) return "";
  const valOff = valCount <= 4 ? entry + 8 : tiffStart + readU32(bytes, entry + 8, le);
  if (valOff >= bytes.length) return "";
  return asciiSlice(bytes, valOff, valOff + valCount).replace(/\0/g, "").trim();
}

function formatExposureTime(val: number): string {
  if (val <= 0) return "";
  if (val >= 1) return `${Number(val.toFixed(2))}s`;
  const denom = Math.round(1 / val);
  return denom > 0 ? `1/${denom}s` : `${val.toFixed(4)}s`;
}

function parseDmsCoords(
  bytes: Uint8Array,
  offset: number,
  le: boolean,
): number | null {
  const d = readRational(bytes, offset, le);
  const m = readRational(bytes, offset + 8, le);
  const s = readRational(bytes, offset + 16, le);
  if (d === null || m === null || s === null) return null;
  return d + m / 60 + s / 3600;
}

function parseExifIfdFindings(exifBody: Uint8Array): MetadataFinding[] {
  const findings: MetadataFinding[] = [];
  if (exifBody.length < 8) return findings;
  const header = asciiSlice(exifBody, 0, 4);
  const tiffStart = header === "Exif" ? 6 : 0;
  if (tiffStart + 8 > exifBody.length) return findings;
  const endianTag = asciiSlice(exifBody, tiffStart, tiffStart + 2);
  const le = endianTag === "II";
  if (!le && endianTag !== "MM") return findings;

  const magic = readU16(exifBody, tiffStart + 2, le);
  if (magic !== 42) return findings;
  const ifd0Offset = readU32(exifBody, tiffStart + 4, le);
  const ifd0Pos = tiffStart + ifd0Offset;
  if (ifd0Pos + 2 > exifBody.length) return findings;

  const tagLabels: Record<number, { key: string; label: string; sensitive: boolean }> = {
    0x010e: { key: "ImageDescription", label: "Description", sensitive: true },
    0x010f: { key: "Make", label: "Camera make", sensitive: true },
    0x0110: { key: "Model", label: "Camera model", sensitive: true },
    0x0112: { key: "Orientation", label: "Orientation", sensitive: false },
    0x0131: { key: "Software", label: "Software", sensitive: true },
    0x0132: { key: "DateTime", label: "Date modified", sensitive: true },
    0x013b: { key: "Artist", label: "Artist / Author", sensitive: true },
    0x8298: { key: "Copyright", label: "Copyright", sensitive: true },
  };

  let exifSubIfdPos = 0;
  let gpsIfdPos = 0;

  const count = readU16(exifBody, ifd0Pos, le);
  for (let i = 0; i < count && i < 64; i += 1) {
    const entry = ifd0Pos + 2 + i * 12;
    if (entry + 12 > exifBody.length) break;
    const tag = readU16(exifBody, entry, le);
    if (tag === 0x8769) {
      exifSubIfdPos = tiffStart + readU32(exifBody, entry + 8, le);
      continue;
    }
    if (tag === 0x8825) {
      gpsIfdPos = tiffStart + readU32(exifBody, entry + 8, le);
      continue;
    }
    const meta = tagLabels[tag];
    if (!meta) continue;
    const fieldType = readU16(exifBody, entry + 2, le);
    let value = "Present";
    if (fieldType === 2) {
      const parsed = readAsciiTag(exifBody, entry, tiffStart, le);
      if (parsed) value = parsed;
    } else if (tag === 0x0112) {
      const ori = readU16(exifBody, entry + 8, le);
      value = `Tag ${ori}`;
    }
    findings.push({
      key: meta.key,
      group: "EXIF",
      label: meta.label,
      value,
      sensitive: meta.sensitive,
    });
  }

  // Parse Exif Sub-IFD (camera exposure settings, original timestamp, lens)
  if (exifSubIfdPos > tiffStart && exifSubIfdPos + 2 <= exifBody.length) {
    const subCount = readU16(exifBody, exifSubIfdPos, le);
    for (let i = 0; i < subCount && i < 64; i += 1) {
      const entry = exifSubIfdPos + 2 + i * 12;
      if (entry + 12 > exifBody.length) break;
      const tag = readU16(exifBody, entry, le);
      const fieldType = readU16(exifBody, entry + 2, le);

      if (tag === 0x9003 && fieldType === 2) {
        const dt = readAsciiTag(exifBody, entry, tiffStart, le);
        if (dt) {
          findings.push({
            key: "DateTimeOriginal",
            group: "EXIF",
            label: "Date taken",
            value: dt,
            sensitive: true,
          });
        }
      } else if (tag === 0x829a && fieldType === 5) {
        const val = readRational(exifBody, tiffStart + readU32(exifBody, entry + 8, le), le);
        const formatted = val !== null ? formatExposureTime(val) : "";
        if (formatted) {
          findings.push({
            key: "ExposureTime",
            group: "EXIF",
            label: "Shutter speed",
            value: formatted,
            sensitive: false,
          });
        }
      } else if (tag === 0x829d && fieldType === 5) {
        const val = readRational(exifBody, tiffStart + readU32(exifBody, entry + 8, le), le);
        if (val !== null && val > 0) {
          findings.push({
            key: "FNumber",
            group: "EXIF",
            label: "Aperture",
            value: `f/${Number(val.toFixed(1))}`,
            sensitive: false,
          });
        }
      } else if (tag === 0x8827) {
        const iso = readU16(exifBody, entry + 8, le);
        if (iso > 0) {
          findings.push({
            key: "ISO",
            group: "EXIF",
            label: "ISO speed",
            value: `ISO ${iso}`,
            sensitive: false,
          });
        }
      } else if (tag === 0x920a && fieldType === 5) {
        const val = readRational(exifBody, tiffStart + readU32(exifBody, entry + 8, le), le);
        if (val !== null && val > 0) {
          findings.push({
            key: "FocalLength",
            group: "EXIF",
            label: "Focal length",
            value: `${Number(val.toFixed(1))} mm`,
            sensitive: false,
          });
        }
      } else if (tag === 0x9209) {
        const flashVal = readU16(exifBody, entry + 8, le);
        findings.push({
          key: "Flash",
          group: "EXIF",
          label: "Flash",
          value: (flashVal & 1) === 1 ? "Fired" : "Did not fire",
          sensitive: false,
        });
      } else if (tag === 0xa434 && fieldType === 2) {
        const lens = readAsciiTag(exifBody, entry, tiffStart, le);
        if (lens) {
          findings.push({
            key: "LensModel",
            group: "EXIF",
            label: "Lens model",
            value: lens,
            sensitive: true,
          });
        }
      } else if (tag === 0xa431 && fieldType === 2) {
        const serial = readAsciiTag(exifBody, entry, tiffStart, le);
        if (serial) {
          findings.push({
            key: "BodySerialNumber",
            group: "EXIF",
            label: "Camera serial",
            value: serial,
            sensitive: true,
          });
        }
      }
    }
  }

  // Parse GPS IFD (decimal coordinates & altitude)
  if (gpsIfdPos > tiffStart && gpsIfdPos + 2 <= exifBody.length) {
    const gpsCount = readU16(exifBody, gpsIfdPos, le);
    let latRef = "N";
    let lonRef = "E";
    let latDeg: number | null = null;
    let lonDeg: number | null = null;
    let altVal: number | null = null;
    let altRef = 0;

    for (let i = 0; i < gpsCount && i < 32; i += 1) {
      const entry = gpsIfdPos + 2 + i * 12;
      if (entry + 12 > exifBody.length) break;
      const tag = readU16(exifBody, entry, le);
      const fieldType = readU16(exifBody, entry + 2, le);
      const valCount = readU32(exifBody, entry + 4, le);

      if (tag === 0x0001 && fieldType === 2) {
        const ref = readAsciiTag(exifBody, entry, tiffStart, le);
        if (ref === "S" || ref === "N") latRef = ref;
      } else if (tag === 0x0002 && fieldType === 5 && valCount >= 3) {
        latDeg = parseDmsCoords(exifBody, tiffStart + readU32(exifBody, entry + 8, le), le);
      } else if (tag === 0x0003 && fieldType === 2) {
        const ref = readAsciiTag(exifBody, entry, tiffStart, le);
        if (ref === "W" || ref === "E") lonRef = ref;
      } else if (tag === 0x0004 && fieldType === 5 && valCount >= 3) {
        lonDeg = parseDmsCoords(exifBody, tiffStart + readU32(exifBody, entry + 8, le), le);
      } else if (tag === 0x0005) {
        altRef = exifBody[entry + 8] || 0;
      } else if (tag === 0x0006 && fieldType === 5) {
        altVal = readRational(exifBody, tiffStart + readU32(exifBody, entry + 8, le), le);
      }
    }

    if (latDeg !== null && lonDeg !== null) {
      const signedLat = latRef === "S" ? -latDeg : latDeg;
      const signedLon = lonRef === "W" ? -lonDeg : lonDeg;
      findings.push({
        key: "GPSPosition",
        group: "GPS",
        label: "GPS coordinates",
        value: `${signedLat.toFixed(5)}, ${signedLon.toFixed(5)} (${latDeg.toFixed(4)}° ${latRef}, ${lonDeg.toFixed(4)}° ${lonRef})`,
        sensitive: true,
      });
    } else {
      findings.push({
        key: "GPSInfo",
        group: "GPS",
        label: "GPS location block",
        value: "Present",
        sensitive: true,
      });
    }

    if (altVal !== null) {
      const signedAlt = altRef === 1 ? -altVal : altVal;
      findings.push({
        key: "GPSAltitude",
        group: "GPS",
        label: "GPS altitude",
        value: `${signedAlt.toFixed(1)} m`,
        sensitive: true,
      });
    }
  }

  return findings;
}

const PNG_META_CHUNKS = new Set(["tEXt", "iTXt", "zTXt", "eXIf", "tIME"]);
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function isPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  return PNG_SIGNATURE.every((b, idx) => bytes[idx] === b);
}

function isJpegSignature(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8;
}

function isWebpSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    asciiSlice(bytes, 0, 4) === "RIFF" &&
    asciiSlice(bytes, 8, 12) === "WEBP"
  );
}

/**
 * Inspects client-side binary metadata segments in JPG, PNG, and WebP images.
 */
export function inspectImageMetadataBytes(
  bytes: Uint8Array,
  ext: string,
): MetadataFinding[] {
  const e = ext.trim().toLowerCase().replace(/^\./, "");
  const findings: MetadataFinding[] = [];

  if ((e === "jpg" || e === "jpeg") && isJpegSignature(bytes)) {
    let pos = 2;
    while (pos + 4 <= bytes.length) {
      if (bytes[pos] !== 0xff) break;
      while (pos + 1 < bytes.length && bytes[pos + 1] === 0xff) {
        pos += 1;
      }
      if (pos + 2 > bytes.length) break;
      const marker = bytes[pos + 1];
      if (marker === 0xda || marker === 0xd9) break; // SOS or EOI
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
        pos += 2;
        continue;
      }
      const len = readU16(bytes, pos + 2, false);
      if (len < 2 || pos + 2 + len > bytes.length) break;
      const bodyStart = pos + 4;
      const bodyEnd = pos + 2 + len;

      if (marker === 0xe1) {
        const sig = asciiSlice(bytes, bodyStart, bodyStart + 6);
        if (sig.startsWith("Exif")) {
          const parsed = parseExifIfdFindings(bytes.subarray(bodyStart, bodyEnd));
          if (parsed.length > 0) {
            findings.push(...parsed);
          } else {
            findings.push({
              key: "EXIF",
              group: "APP1",
              label: "EXIF metadata segment",
              value: `${len - 2} bytes`,
              sensitive: true,
            });
          }
        } else if (asciiSlice(bytes, bodyStart, bodyStart + 28).includes("adobe.com/xap")) {
          findings.push({
            key: "XMP",
            group: "APP1",
            label: "XMP metadata packet",
            value: `${len - 2} bytes`,
            sensitive: true,
          });
        } else {
          findings.push({
            key: "APP1",
            group: "APP1",
            label: "Application metadata",
            value: `${len - 2} bytes`,
            sensitive: true,
          });
        }
      } else if (marker === 0xe2) {
        const isIcc = asciiSlice(bytes, bodyStart, bodyStart + 11) === "ICC_PROFILE";
        if (isIcc) {
          findings.push({
            key: "ICC_PROFILE",
            group: "APP2",
            label: "Color profile (ICC)",
            value: `${len - 2} bytes`,
            sensitive: false,
          });
        }
      } else if (marker === 0xed) {
        findings.push({
          key: "IPTC",
          group: "APP13",
          label: "IPTC / Photoshop tags",
          value: `${len - 2} bytes`,
          sensitive: true,
        });
      } else if (marker === 0xfe) {
        const comment = asciiSlice(bytes, bodyStart, Math.min(bodyEnd, bodyStart + 120));
        findings.push({
          key: "Comment",
          group: "COM",
          label: "JPEG comment",
          value: comment || `${len - 2} bytes`,
          sensitive: true,
        });
      }

      pos = bodyEnd;
    }
    return findings;
  }

  if (e === "png" && isPngSignature(bytes)) {
    let pos = 8;
    while (pos + 12 <= bytes.length) {
      const length = readU32(bytes, pos, false);
      const type = asciiSlice(bytes, pos + 4, pos + 8);
      const dataStart = pos + 8;
      const dataEnd = dataStart + length;
      if (dataEnd + 4 > bytes.length) break;

      if (type === "tEXt" || type === "iTXt") {
        let sep = dataStart;
        while (sep < dataEnd && bytes[sep] !== 0) sep += 1;
        const kw = asciiSlice(bytes, dataStart, sep) || type;
        const val = asciiSlice(bytes, sep + 1, Math.min(dataEnd, sep + 100));
        findings.push({
          key: kw,
          group: type,
          label: `PNG ${type}: ${kw}`,
          value: val || `${length} bytes`,
          sensitive: isSensitiveKey(kw),
        });
      } else if (type === "eXIf") {
        const parsed = parseExifIfdFindings(bytes.subarray(dataStart, dataEnd));
        if (parsed.length > 0) {
          findings.push(...parsed);
        } else {
          findings.push({
            key: type,
            group: "PNG",
            label: "EXIF chunk",
            value: `${length} bytes`,
            sensitive: true,
          });
        }
      } else if (type === "zTXt" || type === "tIME") {
        findings.push({
          key: type,
          group: "PNG",
          label:
            type === "tIME"
              ? "Last modification timestamp"
              : "Compressed text metadata",
          value: `${length} bytes`,
          sensitive: true,
        });
      } else if (type === "iCCP") {
        findings.push({
          key: "ICC_PROFILE",
          group: "PNG",
          label: "Color profile (ICC)",
          value: `${length} bytes`,
          sensitive: false,
        });
      }

      if (type === "IEND") break;
      pos = dataEnd + 4;
    }
    return findings;
  }

  if (e === "webp" && isWebpSignature(bytes)) {
    let pos = 12;
    while (pos + 8 <= bytes.length) {
      const fourcc = asciiSlice(bytes, pos, pos + 4);
      const chunkLen = readU32(bytes, pos + 4, true);
      const nextPos = pos + 8 + chunkLen + (chunkLen % 2);
      if (nextPos > bytes.length) break;
      if (fourcc === "EXIF") {
        const parsed = parseExifIfdFindings(bytes.subarray(pos + 8, pos + 8 + chunkLen));
        if (parsed.length > 0) {
          findings.push(...parsed);
        } else {
          findings.push({
            key: "EXIF",
            group: "WebP",
            label: "EXIF metadata chunk",
            value: `${chunkLen} bytes`,
            sensitive: true,
          });
        }
      } else if (fourcc === "XMP") {
        findings.push({
          key: "XMP",
          group: "WebP",
          label: "XMP metadata chunk",
          value: `${chunkLen} bytes`,
          sensitive: true,
        });
      } else if (fourcc === "ICCP") {
        findings.push({
          key: "ICC_PROFILE",
          group: "WebP",
          label: "Color profile (ICC)",
          value: `${chunkLen} bytes`,
          sensitive: false,
        });
      }
      pos = nextPos;
    }
  }

  return findings;
}

export interface StripImageMetadataOptions {
  preserveIcc?: boolean;
}

export interface StripImageMetadataResult {
  cleaned: Uint8Array;
  removedCount: number;
  remaining: MetadataFinding[];
}

/**
 * Losslessly strips EXIF/XMP/IPTC/comment metadata chunks from JPG, PNG, and WebP
 * bytes directly in the browser without re-encoding image pixels.
 */
export function stripImageMetadataBytes(
  bytes: Uint8Array,
  ext: string,
  options: StripImageMetadataOptions = {},
): StripImageMetadataResult {
  const e = ext.trim().toLowerCase().replace(/^\./, "");
  const preserveIcc = options.preserveIcc !== false;
  const before = inspectImageMetadataBytes(bytes, e);

  if ((e === "jpg" || e === "jpeg") && isJpegSignature(bytes)) {
    const parts: Uint8Array[] = [bytes.subarray(0, 2)];
    let pos = 2;
    let removedSegments = 0;

    while (pos + 2 <= bytes.length) {
      if (bytes[pos] !== 0xff) {
        parts.push(bytes.subarray(pos));
        break;
      }
      while (pos + 1 < bytes.length && bytes[pos + 1] === 0xff) {
        pos += 1;
      }
      if (pos + 2 > bytes.length) {
        parts.push(bytes.subarray(pos));
        break;
      }
      const marker = bytes[pos + 1];
      if (marker === 0xda) {
        parts.push(bytes.subarray(pos));
        break;
      }
      if (marker === 0xd9) {
        parts.push(bytes.subarray(pos, pos + 2));
        break;
      }
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
        parts.push(bytes.subarray(pos, pos + 2));
        pos += 2;
        continue;
      }
      if (pos + 4 > bytes.length) break;
      const len = readU16(bytes, pos + 2, false);
      const segEnd = pos + 2 + len;
      if (len < 2 || segEnd > bytes.length) {
        parts.push(bytes.subarray(pos));
        break;
      }

      const isIcc =
        marker === 0xe2 &&
        asciiSlice(bytes, pos + 4, pos + 15) === "ICC_PROFILE";
      const shouldDrop =
        marker === 0xe1 ||
        marker === 0xed ||
        marker === 0xfe ||
        (isIcc && !preserveIcc);

      if (shouldDrop) {
        removedSegments += 1;
      } else {
        parts.push(bytes.subarray(pos, segEnd));
      }
      pos = segEnd;
    }

    const totalLen = parts.reduce((sum, p) => sum + p.byteLength, 0);
    const cleaned = new Uint8Array(totalLen);
    let offset = 0;
    for (const p of parts) {
      cleaned.set(p, offset);
      offset += p.byteLength;
    }
    const remaining = inspectImageMetadataBytes(cleaned, e);
    return {
      cleaned,
      removedCount: Math.max(removedSegments, Math.max(0, before.length - remaining.length)),
      remaining,
    };
  }

  if (e === "png" && isPngSignature(bytes)) {
    const parts: Uint8Array[] = [bytes.subarray(0, 8)];
    let pos = 8;
    let removedChunks = 0;
    let sawIend = false;

    while (pos + 12 <= bytes.length) {
      const length = readU32(bytes, pos, false);
      const type = asciiSlice(bytes, pos + 4, pos + 8);
      const chunkEnd = pos + 8 + length + 4;
      if (chunkEnd > bytes.length) {
        // Malformed/truncated PNG: refuse to emit a corrupted file without IEND.
        return { cleaned: bytes, removedCount: 0, remaining: before };
      }

      const shouldDrop =
        PNG_META_CHUNKS.has(type) || (type === "iCCP" && !preserveIcc);
      if (shouldDrop) {
        removedChunks += 1;
      } else {
        parts.push(bytes.subarray(pos, chunkEnd));
      }
      pos = chunkEnd;
      if (type === "IEND") {
        sawIend = true;
        break;
      }
    }

    if (!sawIend) {
      return { cleaned: bytes, removedCount: 0, remaining: before };
    }

    const totalLen = parts.reduce((sum, p) => sum + p.byteLength, 0);
    const cleaned = new Uint8Array(totalLen);
    let offset = 0;
    for (const p of parts) {
      cleaned.set(p, offset);
      offset += p.byteLength;
    }
    const remaining = inspectImageMetadataBytes(cleaned, e);
    return {
      cleaned,
      removedCount: Math.max(removedChunks, Math.max(0, before.length - remaining.length)),
      remaining,
    };
  }

  if (e === "webp" && isWebpSignature(bytes)) {
    const parts: Uint8Array[] = [bytes.slice(0, 12)];
    let pos = 12;
    let removedChunks = 0;

    while (pos + 8 <= bytes.length) {
      const fourcc = asciiSlice(bytes, pos, pos + 4);
      const chunkLen = readU32(bytes, pos + 4, true);
      const paddedEnd = pos + 8 + chunkLen + (chunkLen % 2);
      if (paddedEnd > bytes.length) {
        return { cleaned: bytes, removedCount: 0, remaining: before };
      }

      const shouldDrop =
        fourcc === "EXIF" || fourcc === "XMP" || (fourcc === "ICCP" && !preserveIcc);
      if (shouldDrop) {
        removedChunks += 1;
      } else {
        const chunk = bytes.slice(pos, paddedEnd);
        if (fourcc === "VP8X" && chunk.length >= 10) {
          // Clear EXIF (0x08), XMP (0x04), and optionally ICC (0x20) flags
          let flags = chunk[8];
          flags &= ~0x0c;
          if (!preserveIcc) flags &= ~0x20;
          chunk[8] = flags;
        }
        parts.push(chunk);
      }
      pos = paddedEnd;
    }

    const totalLen = parts.reduce((sum, p) => sum + p.byteLength, 0);
    const cleaned = new Uint8Array(totalLen);
    let offset = 0;
    for (const p of parts) {
      cleaned.set(p, offset);
      offset += p.byteLength;
    }
    // Update RIFF payload length (little-endian uint32 at offset 4)
    const riffPayload = Math.max(0, totalLen - 8);
    cleaned[4] = riffPayload & 0xff;
    cleaned[5] = (riffPayload >>> 8) & 0xff;
    cleaned[6] = (riffPayload >>> 16) & 0xff;
    cleaned[7] = (riffPayload >>> 24) & 0xff;

    const remaining = inspectImageMetadataBytes(cleaned, e);
    return {
      cleaned,
      removedCount: Math.max(removedChunks, Math.max(0, before.length - remaining.length)),
      remaining,
    };
  }

  return { cleaned: bytes, removedCount: 0, remaining: before };
}

