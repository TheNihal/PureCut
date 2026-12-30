import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eraser,
  FileSearch,
  FolderOpen,
  Loader2,
  MapPin,
  RotateCcw,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { PersistedSession } from "../types/sessionQueue";
import {
  EMPTY_METADATA_STATE,
  MetadataBatchItem,
  MetadataCleanMode,
  MetadataScreenState,
} from "../types/video";
import { fmtSize } from "../utils/media";
import {
  buildRestoredMetadataPlaceholderItems,
  getMetadataQueueBusyHint,
  mergeExpandedMetadataItems,
  shouldEmitMetadataPersist,
} from "../utils/queueUi";
import {
  dedupePaths,
  inspectImageMetadataBytes,
  limitNoteFor,
  makeBatchItem,
  stripImageMetadataBytes,
  suggestMode,
  summarizeReport,
} from "../utils/metadata";
import { downloadEntriesAsZip } from "../utils/webMediaProbe";
import {
  cancelWasmJob,
  cleanMediaMetadataWasm,
  getBrowserMemoryWarning,
  mimeTypeForExt,
  triggerBrowserDownload,
} from "../utils/wasmBridge";
import {
  MetadataSetupPayload,
  pickExifToolExeDialog,
  pickMetadataFilesDialog,
  pickMetadataFolderDialog,
  pickOutputFolderDialog,
  tauriMetadataCancel,
  tauriMetadataClean,
  tauriMetadataExpand,
  tauriMetadataInspect,
  tauriMetadataInstall,
  tauriMetadataLocate,
  tauriMetadataSetup,
  tauriShowInFolder,
} from "../utils/tauriBridge";

interface Props {
  isLiveTauri: boolean;
  busy: boolean;
  ffmpegPath: string;
  defaultOutputDir: string;
  onBusyChange?: (active: boolean) => void;
  restoredConfig?: PersistedSession["metadata"];
  onPersistChange?: (next: PersistedSession["metadata"]) => void;
  queueBusy?: boolean;
}

const btn =
  "h-8 px-3 rounded-lg text-[12px] font-medium border border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-primary)] flex items-center gap-1.5 cursor-pointer disabled:opacity-45 ui-transition";

export const MetadataRemoverView: React.FC<Props> = ({
  isLiveTauri,
  busy,
  ffmpegPath,
  defaultOutputDir,
  onBusyChange,
  restoredConfig,
  onPersistChange,
  queueBusy = false,
}) => {
  const [state, setState] = useState<MetadataScreenState>(() => {
    if (restoredConfig) {
      return {
        items: buildRestoredMetadataPlaceholderItems(
          restoredConfig.itemPaths,
          isLiveTauri,
        ),
        mode: restoredConfig.mode,
        outputDir: restoredConfig.outputDir,
        preserveOrientation: restoredConfig.preserveOrientation,
        preserveIcc: restoredConfig.preserveIcc,
      };
    }
    return { ...EMPTY_METADATA_STATE, outputDir: isLiveTauri ? defaultOutputDir : "" };
  });
  const [setup, setSetup] = useState<MetadataSetupPayload | null>(null);
  const [limited, setLimited] = useState(false);
  const [running, setRunning] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [zipping, setZipping] = useState(false);

  useEffect(() => {
    onBusyChange?.(running || installing);
  }, [running, installing, onBusyChange]);
  const [smartPerFile, setSmartPerFile] = useState(true);
  const [showRaw, setShowRaw] = useState(false);
  const [tagFilter, setTagFilter] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; current: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const runningRef = useRef(false);
  const itemsRef = useRef(state.items);
  itemsRef.current = state.items;
  const listRef = useRef<HTMLDivElement>(null);
  const webFileInputRef = useRef<HTMLInputElement>(null);
  const webReattachInputRef = useRef<HTMLInputElement>(null);
  const webReattachTargetRef = useRef<string | null>(null);
  const webFilesRef = useRef<Map<string, File>>(new Map());
  const webOutputsRef = useRef<Map<string, { blob: Blob; fileName: string }>>(new Map());
  const lastEmittedPersistRef = useRef<string | null>(null);
  const lastAppliedRestoreRef = useRef<string | null>(null);
  const hydratingRestoreRef = useRef<boolean>(
    Boolean(isLiveTauri && restoredConfig && restoredConfig.itemPaths.length > 0),
  );
  const skipStaleCommitPersistRef = useRef<boolean>(false);
  const showRawRef = useRef(showRaw);
  showRawRef.current = showRaw;
  const ffmpegPathRef = useRef(ffmpegPath);
  ffmpegPathRef.current = ffmpegPath;
  const queueBusyHint = getMetadataQueueBusyHint(queueBusy);

  const inspectWebFile = useCallback(async (file: File, ext: string, kind: MetadataBatchItem["kind"]) => {
    if (kind === "image" && (ext === "jpg" || ext === "jpeg" || ext === "png" || ext === "webp")) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      return inspectImageMetadataBytes(bytes, ext);
    }
    if (kind === "video" || kind === "audio") {
      return [
        {
          key: "ContainerTags",
          group: "Media",
          label: "Container metadata & tags",
          value: `Will strip via ffmpeg.wasm (${file.type || ext.toUpperCase()})`,
          sensitive: true,
        },
      ];
    }
    return [];
  }, []);

  const addWebFiles = useCallback(async (files: FileList | File[]) => {
    if (runningRef.current) return;
    const list = Array.from(files);
    if (!list.length) return;
    setMessage(null);
    const fresh: MetadataBatchItem[] = [];
    for (const file of list) {
      const item = makeBatchItem(file.name, file.size);
      webFilesRef.current.set(item.id, file);
      const memWarn = getBrowserMemoryWarning(file.size);
      const findings = await inspectWebFile(file, item.ext, item.kind);
      fresh.push({
        ...item,
        status: "ready",
        findings,
        suggestedMode: suggestMode(item.kind, findings),
        limitNote:
          memWarn ??
          (item.kind === "image" && ["jpg", "jpeg", "png", "webp"].includes(item.ext)
            ? "Client-side lossless binary strip (EXIF/XMP/IPTC/comments). PureCut Desktop uses native ExifTool for deep hardware/makernote inspection."
            : item.kind === "video" || item.kind === "audio"
              ? "Strips container/stream tags via ffmpeg.wasm (stream copy, zero re-encode). Desktop uses native ExifTool + FFmpeg for multi-GB files."
              : "PDF/Office/RAW deep stripping requires PureCut Desktop (native ExifTool)."),
      });
    }
    setState((p) => ({
      ...p,
      items: [
        ...p.items.filter((i) => !i.id.startsWith("mock-")),
        ...fresh,
      ],
    }));
    if (fresh[0]) setExpandedId(fresh[0].id);
  }, [inspectWebFile]);

  const handleWebReattach = useCallback(async (targetId: string, file: File) => {
    const target = itemsRef.current.find((i) => i.id === targetId);
    if (!target) return;
    webFilesRef.current.set(targetId, file);
    const findings = await inspectWebFile(file, target.ext, target.kind);
    setState((p) => ({
      ...p,
      items: p.items.map((item) =>
        item.id === targetId
          ? {
              ...item,
              sizeBytes: file.size,
              missing: false,
              status: "ready",
              error: undefined,
              findings,
              suggestedMode: suggestMode(item.kind, findings),
            }
          : item,
      ),
    }));
    setExpandedId(targetId);
  }, [inspectWebFile]);

  useEffect(() => {
    if (!restoredConfig) return;
    const serialized = JSON.stringify(restoredConfig);
    if (
      serialized === lastEmittedPersistRef.current ||
      serialized === lastAppliedRestoreRef.current
    ) {
      return;
    }
    lastAppliedRestoreRef.current = serialized;
    skipStaleCommitPersistRef.current = true;
    const restoredPaths = dedupePaths(restoredConfig.itemPaths);
    const placeholderItems = buildRestoredMetadataPlaceholderItems(
      restoredPaths,
      isLiveTauri,
    ).map((item) =>
      !isLiveTauri
        ? {
            ...item,
            missing: !webFilesRef.current.has(item.id),
            error: "Re-attach file to inspect/clean (browsers cannot keep file handles across refreshes).",
          }
        : item,
    );

    setState({
      items: placeholderItems,
      mode: restoredConfig.mode,
      outputDir: restoredConfig.outputDir,
      preserveOrientation: restoredConfig.preserveOrientation,
      preserveIcc: restoredConfig.preserveIcc,
    });

    if (restoredPaths.length === 0 || !isLiveTauri) {
      hydratingRestoreRef.current = false;
      return;
    }

    hydratingRestoreRef.current = true;
    let alive = true;
    let restoreFinished = false;
    void (async () => {
      try {
        const expanded = await tauriMetadataExpand(restoredPaths);
        if (!alive) return;
        const { items: restoredItems, inspectPaths } =
          mergeExpandedMetadataItems(restoredPaths, expanded);

        restoreFinished = true;
        hydratingRestoreRef.current = false;
        setState((p) => ({ ...p, items: restoredItems }));

        if (inspectPaths.length === 0) return;
        const inspected = await tauriMetadataInspect(
          inspectPaths,
          showRawRef.current,
          ffmpegPathRef.current,
        );
        if (!alive) return;
        setState((p) => ({
          ...p,
          items: p.items.map((item) => {
            const hit = inspected.find(
              (x) => x.path.toLowerCase() === item.path.toLowerCase(),
            );
            if (!hit) return item;
            return {
              ...item,
              status: hit.error ? "failed" : "ready",
              findings: hit.findings,
              suggestedMode: suggestMode(item.kind, hit.findings),
              error: hit.error ?? undefined,
              limitNote: limitNoteFor(item.kind, item.ext),
            };
          }),
        }));
      } catch (e) {
        if (alive) {
          restoreFinished = true;
          hydratingRestoreRef.current = false;
          setState((p) => ({
            ...p,
            items: p.items.map((item) =>
              item.status === "inspecting"
                ? {
                    ...item,
                    status: "failed",
                    error: "Could not verify restored file",
                  }
                : item,
            ),
          }));
          setMessage(`Could not restore metadata files: ${String(e)}`);
        }
      }
    })();

    return () => {
      alive = false;
      if (!restoreFinished) {
        lastAppliedRestoreRef.current = null;
      }
    };
  }, [restoredConfig, isLiveTauri]);

  useEffect(() => {
    if (!onPersistChange) return;
    const skipStaleCommit = skipStaleCommitPersistRef.current;
    skipStaleCommitPersistRef.current = false;
    const nextPersist: PersistedSession["metadata"] = {
      itemPaths: state.items.map((item) => item.path),
      mode: state.mode,
      outputDir: state.outputDir,
      preserveOrientation: state.preserveOrientation,
      preserveIcc: state.preserveIcc,
    };
    const decision = shouldEmitMetadataPersist({
      hydratingRestore: hydratingRestoreRef.current,
      skipStaleCommit,
      restoredConfig,
      nextPersist,
      lastEmittedJson: lastEmittedPersistRef.current,
      lastAppliedRestoreJson: lastAppliedRestoreRef.current,
    });
    if (!decision.emit) return;
    lastEmittedPersistRef.current = decision.serialized;
    onPersistChange(nextPersist);
  }, [
    onPersistChange,
    restoredConfig,
    state.items,
    state.mode,
    state.outputDir,
    state.preserveOrientation,
    state.preserveIcc,
  ]);

  const summary = useMemo(() => summarizeReport(state.items), [state.items]);
  const pendingCount = useMemo(
    () => state.items.filter((i) => !i.missing && (i.status === "ready" || i.status === "failed")).length,
    [state.items],
  );
  const sensitiveCount = summary.sensitiveBefore;

  useEffect(() => {
    if (!isLiveTauri) return;
    let alive = true;
    void tauriMetadataSetup()
      .then((s) => { if (alive) setSetup(s); })
      .catch((e) => { if (alive) setMessage(`ExifTool check failed: ${String(e)}`); });
    const onUpdated = (e: Event) => {
      const next = (e as CustomEvent<MetadataSetupPayload>).detail;
      if (next && alive) {
        setSetup(next);
        if (next.exiftool) setLimited(false);
      }
    };
    window.addEventListener("purecut-exiftool-updated", onUpdated);
    return () => {
      alive = false;
      window.removeEventListener("purecut-exiftool-updated", onUpdated);
    };
  }, [isLiveTauri]);

  useEffect(() => {
    if (!isLiveTauri) return;
    let unlisten: (() => void) | undefined;
    let unlistenInstall: (() => void) | undefined;
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      unlisten = await listen<{ done: number; total: number; current: string }>(
        "metadata-progress",
        (e) => setProgress(e.payload),
      );
      unlistenInstall = await listen<{ phase: string; percent: number }>(
        "exiftool-install-progress",
        (e) => setMessage(`Downloading ExifTool… ${e.payload.percent}% (${e.payload.phase})`),
      );
    })();
    return () => { unlisten?.(); unlistenInstall?.(); };
  }, [isLiveTauri]);

  const addPaths = useCallback(async (paths: string[]) => {
    if (runningRef.current) return;
    if (!isLiveTauri) {
      setMessage("Preview only — no files are read or cleaned in the web version.");
      return;
    }
    if (!paths.length) return;
    setMessage(null);
    try {
      const expanded = await tauriMetadataExpand(dedupePaths(paths));
      if (!expanded.length) {
        setMessage("No readable files were found in that selection.");
        return;
      }
      const existing = itemsRef.current;
      const toResetKeys = new Set<string>();
      const fresh: MetadataBatchItem[] = [];
      for (const f of expanded) {
        const lower = f.path.toLowerCase();
        const prev = existing.find((i) => i.path.toLowerCase() === lower);
        if (!prev) {
          fresh.push({ ...makeBatchItem(f.path, f.sizeBytes), status: "inspecting" });
        } else if (prev.status === "done" || prev.status === "failed" || prev.status === "skipped") {
          toResetKeys.add(lower);
        }
      }
      if (!fresh.length && toResetKeys.size === 0) {
        setMessage("Those files are already queued.");
        return;
      }
      const inspectPaths = [
        ...fresh.map((f) => f.path),
        ...existing.filter((i) => toResetKeys.has(i.path.toLowerCase())).map((i) => i.path),
      ];
      setState((p) => ({
        ...p,
        items: [
          ...p.items.map((i) =>
            toResetKeys.has(i.path.toLowerCase())
              ? {
                  ...i,
                  status: "inspecting" as const,
                  outputPath: undefined,
                  removedCount: undefined,
                  remainingFindings: undefined,
                  error: undefined,
                }
              : i,
          ),
          ...fresh,
        ],
      }));
      if (fresh.length > 0) {
        setExpandedId(fresh[0].id);
        requestAnimationFrame(() => {
          if (listRef.current) {
            listRef.current.scrollTop = listRef.current.scrollHeight;
          }
        });
      }
      const inspected = await tauriMetadataInspect(inspectPaths, showRaw, ffmpegPath);
      setState((p) => ({
        ...p,
        items: p.items.map((item) => {
          const hit = inspected.find(
            (x) => x.path.toLowerCase() === item.path.toLowerCase(),
          );
          if (!hit) return item;
          return {
            ...item,
            status: hit.error ? "failed" : "ready",
            findings: hit.findings,
            suggestedMode: suggestMode(item.kind, hit.findings),
            error: hit.error ?? undefined,
            limitNote: limitNoteFor(item.kind, item.ext),
          };
        }),
      }));
    } catch (e) {
      setMessage(`Could not add files: ${String(e)}`);
    }
  }, [ffmpegPath, isLiveTauri, showRaw]);

  const toggleShowRaw = useCallback(
    async (nextRaw: boolean) => {
      setShowRaw(nextRaw);
      const current = itemsRef.current;
      if (!isLiveTauri || current.length === 0 || runningRef.current) return;
      try {
        const beforePaths = current.map((i) => i.path);
        const afterPaths = current
          .filter((i) => i.status === "done" && i.outputPath)
          .map((i) => i.outputPath!);
        const [beforeRes, afterRes] = await Promise.all([
          tauriMetadataInspect(beforePaths, nextRaw, ffmpegPath),
          afterPaths.length
            ? tauriMetadataInspect(afterPaths, nextRaw, ffmpegPath)
            : Promise.resolve([]),
        ]);
        setState((p) => ({
          ...p,
          items: p.items.map((item) => {
            const bHit = beforeRes.find((x) => x.path === item.path);
            const aHit = item.outputPath
              ? afterRes.find((x) => x.path === item.outputPath)
              : undefined;
            return {
              ...item,
              findings: bHit ? bHit.findings : item.findings,
              remainingFindings: aHit
                ? nextRaw
                  ? aHit.findings
                  : aHit.findings.filter((f) => f.sensitive)
                : item.remainingFindings,
            };
          }),
        }));
      } catch (e) {
        setMessage(`Could not refresh metadata view: ${String(e)}`);
      }
    },
    [ffmpegPath, isLiveTauri],
  );

  const handleBrowseFiles = useCallback(async () => {
    if (runningRef.current || busy) return;
    if (!isLiveTauri) {
      webFileInputRef.current?.click();
      return;
    }
    try {
      const picked = await pickMetadataFilesDialog();
      if (picked.length) await addPaths(picked);
    } catch (e) {
      setMessage(`Could not open file picker: ${String(e)}`);
    }
  }, [addPaths, busy, isLiveTauri]);

  const handleBrowseFolder = useCallback(async () => {
    if (runningRef.current || busy || !isLiveTauri) return;
    try {
      const picked = await pickMetadataFolderDialog();
      if (picked) await addPaths([picked]);
    } catch (e) {
      setMessage(`Could not open folder picker: ${String(e)}`);
    }
  }, [addPaths, busy, isLiveTauri]);

  useEffect(() => {
    const handler = (e: Event) => {
      const paths = (e as CustomEvent<string[]>).detail;
      if (Array.isArray(paths)) void addPaths(paths);
    };
    window.addEventListener("purecut-metadata-drop", handler);
    return () => window.removeEventListener("purecut-metadata-drop", handler);
  }, [addPaths]);

  const clean = async (onlyFailed = false) => {
    if (runningRef.current || busy || queueBusy) return;
    const targets = state.items.filter((i) =>
      !i.missing && (onlyFailed ? i.status === "failed" : i.status === "ready" || i.status === "failed"),
    );
    if (!targets.length) {
      setMessage(state.items.length > 0 ? "All files are already cleaned." : "Add files first.");
      return;
    }
    runningRef.current = true;
    setRunning(true);
    setMessage(null);
    setState((p) => ({
      ...p,
      items: p.items.map((i) => targets.some((t) => t.id === i.id) ? { ...i, status: "cleaning", error: undefined } : i),
    }));
    try {
      if (!isLiveTauri) {
        let doneCount = 0;
        for (let idx = 0; idx < targets.length; idx += 1) {
          const item = targets[idx];
          setProgress({ done: idx, total: targets.length, current: item.fileName });
          const file = webFilesRef.current.get(item.id);
          if (!file) {
            setState((p) => ({
              ...p,
              items: p.items.map((x) =>
                x.id === item.id
                  ? {
                      ...x,
                      status: "failed",
                      missing: true,
                      error: "Re-attach this file in the browser to clean it (zero-upload privacy).",
                    }
                  : x,
              ),
            }));
            continue;
          }

          const dot = item.fileName.lastIndexOf(".");
          const stem = dot > 0 ? item.fileName.slice(0, dot) : item.fileName;
          const outName = `${stem}_clean.${item.ext || "bin"}`;
          const effectiveMode: MetadataCleanMode = smartPerFile ? item.suggestedMode : state.mode;

          try {
            if (item.kind === "image" && ["jpg", "jpeg", "png", "webp"].includes(item.ext)) {
              const bytes = new Uint8Array(await file.arrayBuffer());
              const res = stripImageMetadataBytes(bytes, item.ext, {
                preserveIcc: state.preserveIcc,
              });
              const cleanCopy = new Uint8Array(res.cleaned.byteLength);
              cleanCopy.set(res.cleaned);
              const blob = new Blob([cleanCopy], { type: mimeTypeForExt(item.ext) });
              webOutputsRef.current.set(item.id, { blob, fileName: outName });
              doneCount += 1;
              setState((p) => ({
                ...p,
                items: p.items.map((x) =>
                  x.id === item.id
                    ? {
                        ...x,
                        status: "done",
                        removedCount: res.removedCount,
                        remainingFindings: res.remaining,
                        outputPath: outName,
                        limitNote:
                          "Cleaned losslessly in browser. PureCut Desktop uses native ExifTool for deep hardware/makernote inspection.",
                      }
                    : x,
                ),
              }));
            } else if (item.kind === "video" || item.kind === "audio") {
              const res = await cleanMediaMetadataWasm(file, effectiveMode);
              webOutputsRef.current.set(item.id, { blob: res.blob, fileName: res.fileName });
              doneCount += 1;
              setState((p) => ({
                ...p,
                items: p.items.map((x) =>
                  x.id === item.id
                    ? {
                        ...x,
                        status: "done",
                        removedCount: Math.max(1, item.findings.length),
                        remainingFindings: [],
                        outputPath: res.fileName,
                        limitNote:
                          effectiveMode === "deep"
                            ? "Deep clean stripped container, stream, chapter & subtitle tags via ffmpeg.wasm (stream copy)."
                            : "Light clean stripped container tags via ffmpeg.wasm (-map_metadata -1).",
                      }
                    : x,
                ),
              }));
            } else {
              setState((p) => ({
                ...p,
                items: p.items.map((x) =>
                  x.id === item.id
                    ? {
                        ...x,
                        status: "skipped",
                        error:
                          "PDF/Office/RAW deep cleaning requires PureCut Desktop (native ExifTool).",
                      }
                    : x,
                ),
              }));
            }
          } catch (err) {
            setState((p) => ({
              ...p,
              items: p.items.map((x) =>
                x.id === item.id
                  ? {
                      ...x,
                      status: "failed",
                      error: err instanceof Error ? err.message : String(err),
                    }
                  : x,
              ),
            }));
          }
        }
        setProgress({ done: targets.length, total: targets.length, current: "Done" });
        if (doneCount > 0) {
          setMessage(`Cleaned ${doneCount} file${doneCount === 1 ? "" : "s"} locally — click Download on each row to save.`);
        }
        return;
      }
      const groups: Array<{ mode: MetadataCleanMode; items: MetadataBatchItem[] }> = smartPerFile
        ? (["light", "deep"] as const).map((mode) => ({ mode, items: targets.filter((t) => t.suggestedMode === mode) })).filter((g) => g.items.length)
        : [{ mode: state.mode, items: targets }];
      for (const group of groups) {
        const results = await tauriMetadataClean({
          paths: group.items.map((i) => i.path),
          mode: group.mode,
          outputDir: state.outputDir,
          preserveOrientation: state.preserveOrientation,
          preserveIcc: state.preserveIcc,
          ffmpegPath,
          raw: showRaw,
        });
        setState((p) => ({
          ...p,
          items: p.items.map((item) => {
            const r = results.find(
              (x) => x.path.toLowerCase() === item.path.toLowerCase(),
            );
            if (!r) return item;
            return {
              ...item,
              status: r.status === "done" ? "done" : r.status === "skipped" ? "skipped" : "failed",
              outputPath: r.outputPath ?? undefined,
              removedCount: r.removedCount,
              remainingFindings: r.remaining,
              limitNote: r.limitNote,
              error: r.error ?? undefined,
            };
          }),
        }));
      }
    } catch (e) {
      setMessage(`Clean failed: ${String(e)}`);
      setState((p) => ({ ...p, items: p.items.map((i) => i.status === "cleaning" ? { ...i, status: "failed", error: String(e) } : i) }));
    } finally {
      runningRef.current = false;
      setRunning(false);
      setProgress(null);
    }
  };

  const install = async () => {
    if (installing) return;
    setInstalling(true);
    try {
      const s = await tauriMetadataInstall();
      setSetup(s); setLimited(false); setMessage("ExifTool ready.");
    } catch (e) { setMessage(`Download failed: ${String(e)}`); }
    finally { setInstalling(false); }
  };

  const locate = async () => {
    const picked = await pickExifToolExeDialog();
    if (!picked) return;
    try {
      const s = await tauriMetadataLocate(picked);
      setSetup(s); setLimited(false);
      if (!s.exiftool) setMessage(s.rejected.join(" ") || "That ExifTool was rejected.");
    } catch (e) { setMessage(String(e)); }
  };

  const needsSetup = isLiveTauri && setup && !setup.exiftool && !limited;

  return (
    <div
      className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-4 space-y-4"
      onDragOver={(e) => {
        if (!isLiveTauri) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!isLiveTauri && e.dataTransfer?.files?.length) {
          e.preventDefault();
          void addWebFiles(e.dataTransfer.files);
        }
      }}
    >
      <input
        ref={webFileInputRef}
        type="file"
        multiple
        accept="image/*,video/*,audio/*,.pdf,.docx,.xlsx,.pptx"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            void addWebFiles(e.target.files);
          }
          e.target.value = "";
        }}
      />
      <input
        ref={webReattachInputRef}
        type="file"
        accept="image/*,video/*,audio/*,.pdf,.docx,.xlsx,.pptx"
        className="hidden"
        onChange={(e) => {
          const targetId = webReattachTargetRef.current;
          const file = e.target.files?.[0];
          if (targetId && file) {
            void handleWebReattach(targetId, file);
          }
          webReattachTargetRef.current = null;
          e.target.value = "";
        }}
      />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
            <Eraser className="w-4.5 h-4.5" />
          </div>
          <div>
            <div className="text-[14px] font-semibold text-[var(--text-primary)]">Metadata Remover</div>
            <div className="text-[11.5px] text-[var(--text-secondary)]">
              100% client-side, copies only — originals are never changed.
              {!isLiveTauri && " Strips JPG/PNG/WebP EXIF/XMP/IPTC chunks directly & video/audio via ffmpeg.wasm. Desktop uses native ExifTool for deep hardware/makernote inspection."}
              {setup?.exiftool && ` ExifTool ${setup.exiftool.version} (${setup.exiftool.source}).`}
              {limited && " Limited mode: video/audio via FFmpeg only."}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={btn} disabled={running || busy}
            onClick={() => void handleBrowseFiles()}>
            <Upload className="w-3.5 h-3.5" /> Add files
          </button>
          <button type="button" className={btn} disabled={running || busy || !isLiveTauri}
            onClick={() => void handleBrowseFolder()}>
            <FolderOpen className="w-3.5 h-3.5" /> Add folder
          </button>
          {state.items.length > 0 && (
            <button type="button" className={btn} disabled={running}
              onClick={() => {
                webFilesRef.current.clear();
                webOutputsRef.current.clear();
                setState((p) => ({ ...p, items: [] }));
              }}>
              <Trash2 className="w-3.5 h-3.5" /> Clear
            </button>
          )}
        </div>
      </div>

      {needsSetup && (
        <div className="rounded-xl bg-[var(--bg-input)] border border-[var(--border-strong)] p-3 space-y-2.5">
          <div className="text-[12.5px] font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[var(--accent)]" /> ExifTool 13.68+ is needed for photos, PDFs and documents
          </div>
          <p className="text-[11.5px] text-[var(--text-secondary)]">
            Download is the official pinned build, SHA-256 verified, into PureCut's own folder.
            No admin, no PATH or registry changes. Older versions are rejected for security.
            {setup.rejected.length > 0 && ` Rejected: ${setup.rejected.join("; ")}`}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className="h-8 px-3 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-45" disabled={installing} onClick={() => void install()}>
              {installing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              Download ExifTool (recommended)
            </button>
            {installing && (
              <button type="button" className={btn} onClick={() => void tauriMetadataCancel()}>
                <Square className="w-3 h-3" /> Cancel download
              </button>
            )}
            <button type="button" className={btn} disabled={installing} onClick={() => void locate()}>
              <FileSearch className="w-3.5 h-3.5" /> Locate existing…
            </button>
            <button type="button" className={btn} disabled={installing} onClick={() => setLimited(true)}>
              Continue limited (video/audio only)
            </button>
          </div>
        </div>
      )}

      {sensitiveCount > 0 && (
        <div className="rounded-xl bg-[var(--warning-soft)] border border-[var(--warning)]/30 px-3 py-2 text-[12px] text-[var(--text-primary)] flex items-center gap-2">
          <MapPin className="w-4 h-4 text-[var(--warning)] shrink-0" />
          {sensitiveCount} sensitive field{sensitiveCount > 1 ? "s" : ""} found (GPS, author, device, dates). Clean before sharing.
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {(["light", "deep"] as const).map((mode) => (
          <button key={mode} type="button" disabled={running}
            onClick={() => { setState((p) => ({ ...p, mode })); setSmartPerFile(false); }}
            className={`rounded-xl border p-3 text-left cursor-pointer disabled:opacity-50 ui-transition ${state.mode === mode && !smartPerFile ? "bg-[var(--accent-soft)] border-[var(--accent)]/50" : "bg-[var(--bg-input)] border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)]"}`}>
            <div className="text-[12.5px] font-semibold text-[var(--text-primary)] capitalize">{mode} clean</div>
            <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
              {mode === "light"
                ? "Strip EXIF, GPS, author and timestamps. Keeps orientation and colour profile."
                : "Rebuild containers: thumbnails, XMP history, chapters, attachments, PDF/Office leftovers. Tradeoffs shown per file."}
            </div>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] text-[var(--text-secondary)]">
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input type="checkbox" checked={smartPerFile} disabled={running} onChange={(e) => setSmartPerFile(e.target.checked)} />
          Smart: use suggested mode per file
        </label>
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input type="checkbox" checked={state.preserveOrientation} disabled={running} onChange={(e) => setState((p) => ({ ...p, preserveOrientation: e.target.checked }))} />
          Preserve orientation
        </label>
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input type="checkbox" checked={state.preserveIcc} disabled={running} onChange={(e) => setState((p) => ({ ...p, preserveIcc: e.target.checked }))} />
          Preserve ICC colour profile
        </label>
        <label className="flex items-center gap-1.5 cursor-pointer" title="Include group badges (EXIF, XMP, QuickTime, File) and all tags beyond the 120-tag summary">
          <input type="checkbox" checked={showRaw} disabled={running} onChange={(e) => void toggleShowRaw(e.target.checked)} />
          Show all raw tags
        </label>
        <button type="button" className={btn} disabled={running || !isLiveTauri}
          onClick={() => void pickOutputFolderDialog().then((p) => { if (p) setState((s) => ({ ...s, outputDir: p })); })}>
          <FolderOpen className="w-3.5 h-3.5" />
          {state.outputDir ? "Output folder set" : "Output: same folder as source"}
        </button>
        {state.outputDir && (
          <button type="button" className="text-[11px] text-[var(--accent)] cursor-pointer" onClick={() => setState((p) => ({ ...p, outputDir: "" }))}>
            Reset to source folder
          </button>
        )}
      </div>

      {state.items.length === 0 ? (
        <button
          type="button"
          disabled={running || busy}
          onClick={() => void handleBrowseFiles()}
          className="w-full rounded-xl border-2 border-dashed border-[var(--border-strong)] hover:border-[var(--accent)]/60 hover:bg-[var(--bg-surface-hover)]/40 p-6 text-center space-y-1 cursor-pointer disabled:opacity-50 ui-transition"
        >
          <div className="text-[13px] font-semibold text-[var(--text-primary)]">Drop files or folders here, or click to add files</div>
          <div className="text-[11.5px] text-[var(--text-secondary)]">Photos, videos, audio, PDFs, Office documents and more. Folders include subfolders.</div>
        </button>
      ) : (
        <div ref={listRef} className="space-y-1.5 max-h-[420px] overflow-y-auto pr-1">
          {state.items.map((item) => (
            <div key={item.id} className="rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] px-3 py-2">
              <div className="flex items-center gap-2 min-w-0">
                <button type="button" className="flex-1 min-w-0 text-left cursor-pointer" onClick={() => setExpandedId(expandedId === item.id ? null : item.id)}>
                  <div className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">{item.fileName}</div>
                  <div className="text-[11px] text-[var(--text-secondary)] tabular-nums truncate">
                    {item.kind} · {fmtSize(item.sizeBytes)} · suggested {item.suggestedMode}
                    {item.findings.length > 0 && ` · ${item.findings.length} fields found`}
                    {item.status === "done" && ` · removed ${item.removedCount ?? 0}`}
                  </div>
                </button>
                <span className={`text-[10.5px] font-semibold uppercase tracking-wide shrink-0 ${item.status === "done" ? "text-[var(--success)]" : item.status === "failed" ? "text-[var(--danger)]" : "text-[var(--text-muted)]"}`}>
                  {item.status}
                </span>
                {item.missing && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!isLiveTauri) {
                        webReattachTargetRef.current = item.id;
                        webReattachInputRef.current?.click();
                      }
                    }}
                    className="px-2 py-0.5 rounded bg-[var(--warning-soft)] border border-[var(--warning)]/30 text-[var(--warning)] text-[10px] font-semibold shrink-0 cursor-pointer hover:brightness-110"
                  >
                    {isLiveTauri ? "Missing" : "Re-attach"}
                  </button>
                )}
                {item.outputPath && isLiveTauri && (
                  <button type="button" className={btn} onClick={() => void tauriShowInFolder(item.outputPath!)}>
                    <FolderOpen className="w-3.5 h-3.5" /> Show
                  </button>
                )}
                {!isLiveTauri && item.status === "done" && webOutputsRef.current.has(item.id) && (
                  <button
                    type="button"
                    className={btn}
                    onClick={() => {
                      const out = webOutputsRef.current.get(item.id);
                      if (out) triggerBrowserDownload(out.blob, out.fileName);
                    }}
                  >
                    <Download className="w-3.5 h-3.5 text-[var(--accent)]" /> Download
                  </button>
                )}
                <button type="button" aria-label={`Remove ${item.fileName}`} className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer" disabled={running}
                  onClick={() => {
                    webFilesRef.current.delete(item.id);
                    webOutputsRef.current.delete(item.id);
                    setState((p) => ({ ...p, items: p.items.filter((i) => i.id !== item.id) }));
                  }}>
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {item.error && <div className="text-[11px] text-[var(--danger)] mt-1">{item.error}</div>}
              {expandedId === item.id && (() => {
                const needle = tagFilter.trim().toLowerCase();
                const matchesFilter = (f: MetadataBatchItem["findings"][number]) =>
                  !needle ||
                  f.label.toLowerCase().includes(needle) ||
                  (f.group ?? "").toLowerCase().includes(needle) ||
                  f.value.toLowerCase().includes(needle);
                const filteredBefore = item.findings.filter(matchesFilter);
                const filteredAfter = (item.remainingFindings ?? []).filter(matchesFilter);
                const copyValue = (key: string, val: string) => {
                  void navigator.clipboard?.writeText(val).then(() => {
                    setCopiedKey(key);
                    setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1200);
                  }).catch(() => {});
                };
                return (
                <div className="mt-2 pt-2 border-t border-[var(--border-hairline)] space-y-2 text-[11.5px]">
                  <div className="flex items-center justify-between gap-2">
                    <input
                      type="text"
                      value={tagFilter}
                      onChange={(e) => setTagFilter(e.target.value)}
                      placeholder="Filter tags, groups, or values…"
                      aria-label="Filter metadata tags"
                      className="h-7 flex-1 min-w-0 px-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    {tagFilter && (
                      <button
                        type="button"
                        onClick={() => setTagFilter("")}
                        className="text-[11px] text-[var(--accent)] cursor-pointer shrink-0"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <div className="max-h-60 overflow-y-auto pr-1 space-y-0.5">
                    <div className="font-semibold text-[var(--text-primary)] mb-1">
                      Before ({filteredBefore.length}{needle ? `/${item.findings.length}` : ""})
                    </div>
                    {filteredBefore.length === 0 ? (
                      <div className="text-[var(--text-secondary)]">
                        {item.findings.length === 0 ? "No metadata fields reported." : "No matching tags."}
                      </div>
                    ) : (
                      filteredBefore.map((f) => (
                        <div key={f.key} className="flex items-start gap-2 py-0.5">
                          <div className="flex items-center gap-1 w-48 shrink-0 min-w-0">
                            {f.group && (
                              <span className="px-1 py-0.2 rounded bg-[var(--bg-surface-elevated)] border border-[var(--border-hairline)] text-[9.5px] font-mono text-[var(--text-muted)] shrink-0">
                                {f.group}
                              </span>
                            )}
                            <span className={f.sensitive ? "text-[var(--warning)] font-medium truncate" : "text-[var(--text-secondary)] truncate"} title={f.key}>
                              {f.label}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => copyValue(f.key, f.value)}
                            title="Click to copy value"
                            className="text-left text-[var(--text-primary)] hover:text-[var(--accent)] break-all cursor-pointer flex-1 min-w-0"
                          >
                            {f.value}
                            {copiedKey === f.key && (
                              <span className="ml-1.5 text-[10px] text-[var(--success)] font-medium">Copied</span>
                            )}
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                  {item.status === "done" && (
                    <div className="max-h-48 overflow-y-auto pr-1 space-y-0.5">
                      <div className="font-semibold text-[var(--text-primary)] mb-1">
                        After — removed {item.removedCount ?? 0} field(s)
                      </div>
                      {(item.remainingFindings ?? []).length === 0
                        ? <div className="text-[var(--success)] flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> No sensitive fields remain in the cleaned copy.</div>
                        : filteredAfter.map((f) => (
                            <div key={f.key} className="flex items-start gap-2 py-0.5">
                              <div className="flex items-center gap-1 w-48 shrink-0 min-w-0">
                                {f.group && (
                                  <span className="px-1 py-0.2 rounded bg-[var(--bg-surface-elevated)] border border-[var(--border-hairline)] text-[9.5px] font-mono text-[var(--text-muted)] shrink-0">
                                    {f.group}
                                  </span>
                                )}
                                <span className={f.sensitive ? "text-[var(--warning)] truncate" : "text-[var(--text-secondary)] truncate"}>
                                  {f.label}{f.sensitive ? " (remains)" : ""}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => copyValue(`after-${f.key}`, f.value)}
                                title="Click to copy value"
                                className="text-left text-[var(--text-primary)] hover:text-[var(--accent)] break-all cursor-pointer flex-1 min-w-0"
                              >
                                {f.value}
                                {copiedKey === `after-${f.key}` && (
                                  <span className="ml-1.5 text-[10px] text-[var(--success)] font-medium">Copied</span>
                                )}
                              </button>
                            </div>
                          ))}
                      {item.outputPath && <div className="text-[var(--text-secondary)] break-all mt-1">{item.outputPath}</div>}
                    </div>
                  )}
                  <div className="text-[var(--text-secondary)] flex gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{item.limitNote ?? limitNoteFor(item.kind, item.ext)}</span>
                  </div>
                </div>
                );
              })()}
            </div>
          ))}
        </div>
      )}

      {progress && (
        <div className="space-y-1">
          <div className="h-1.5 rounded-full bg-[var(--bg-surface-elevated)] overflow-hidden">
            <div className="h-full bg-[var(--accent)] ui-transition" style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} />
          </div>
          <div className="text-[11px] text-[var(--text-secondary)] tabular-nums">{progress.done}/{progress.total} · {progress.current}</div>
        </div>
      )}
      {message && <div className="text-[12px] text-[var(--text-secondary)]">{message}</div>}

      <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[var(--border-hairline)]">
        <button type="button" disabled={running || busy || queueBusy || pendingCount === 0}
          title={queueBusyHint ?? undefined}
          onClick={() => void clean(false)}
          className="h-9 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-white text-[13px] font-semibold flex items-center gap-2 cursor-pointer ui-transition">
          {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Eraser className="w-4 h-4" />}
          {pendingCount > 0
            ? `Clean ${pendingCount} file${pendingCount === 1 ? "" : "s"} (copies)`
            : state.items.length > 0
              ? "All files cleaned"
              : "Clean files (copies)"}
        </button>
        {running && (
          <button
            type="button"
            className={btn}
            onClick={() => {
              if (isLiveTauri) {
                void tauriMetadataCancel();
              } else {
                cancelWasmJob();
              }
            }}
          >
            <Square className="w-3 h-3" /> Cancel
          </button>
        )}
        {summary.failed > 0 && !running && (
          <button type="button" className={btn} disabled={queueBusy} onClick={() => void clean(true)}>
            <RotateCcw className="w-3.5 h-3.5" /> Retry {summary.failed} failed
          </button>
        )}
        {queueBusyHint && (
          <span className="text-[11.5px] text-[var(--warning)] flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            {queueBusyHint}
          </span>
        )}
        {!isLiveTauri &&
          !running &&
          state.items.filter((i) => i.status === "done" && webOutputsRef.current.has(i.id)).length >= 2 && (
            <button
              type="button"
              className={btn}
              disabled={zipping}
              onClick={async () => {
                const entries = state.items
                  .filter((i) => i.status === "done")
                  .map((i) => webOutputsRef.current.get(i.id))
                  .filter((x): x is { blob: Blob; fileName: string } => Boolean(x));
                if (entries.length < 2) return;
                setZipping(true);
                try {
                  const zipName = await downloadEntriesAsZip(entries, "purecut-cleaned-metadata.zip");
                  setMessage(`Bundled ${entries.length} cleaned files into ${zipName}.`);
                } catch (err) {
                  setMessage(`Could not create ZIP: ${err instanceof Error ? err.message : String(err)}`);
                } finally {
                  setZipping(false);
                }
              }}
            >
              {zipping ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
              )}
              Download All as ZIP
            </button>
          )}
        {summary.done > 0 && (
          <span className="text-[12px] text-[var(--text-secondary)]">
            Report: {summary.done} cleaned · {summary.removedTotal} fields removed · {summary.failed} failed · {summary.skipped} skipped
          </span>
        )}
      </div>
    </div>
  );
};
