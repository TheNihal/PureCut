export const BROWSER_WARN_BYTES = 250 * 1024 * 1024; // 250 MB
export const BROWSER_HIGH_MEM_BYTES = 500 * 1024 * 1024; // 500 MB

export function getBrowserMemoryWarning(sizeBytes: number): string | null {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return null;
  if (sizeBytes >= BROWSER_HIGH_MEM_BYTES) {
    return "Very large file (>500 MB) — browser WASM memory (~2 GB heap limit) may run out on this file. PureCut Desktop handles multi-GB files natively.";
  }
  if (sizeBytes >= BROWSER_WARN_BYTES) {
    return "Large file (>250 MB) — processing in browser memory can be slow and use significant RAM. Close heavy tabs before exporting.";
  }
  return null;
}

/**
 * Ensures duplicate output filenames never overwrite each other by appending _2, _3, ...
 */
export function resolveUniqueFilename(
  stem: string,
  ext: string,
  takenLower: Set<string>,
): { finalStem: string; fileName: string; collisionAdjusted: boolean } {
  const cleanStem = (stem || "output").trim() || "output";
  const cleanExt = ext.trim().toLowerCase().replace(/^\./, "");
  let candidateStem = cleanStem;
  let candidateName = cleanExt ? `${candidateStem}.${cleanExt}` : candidateStem;
  let counter = 2;
  let adjusted = false;
  while (takenLower.has(candidateName.toLowerCase())) {
    adjusted = true;
    candidateStem = `${cleanStem}_${counter}`;
    candidateName = cleanExt ? `${candidateStem}.${cleanExt}` : candidateStem;
    counter += 1;
  }
  takenLower.add(candidateName.toLowerCase());
  return {
    finalStem: candidateStem,
    fileName: candidateName,
    collisionAdjusted: adjusted,
  };
}

export function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
