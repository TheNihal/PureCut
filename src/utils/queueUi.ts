import {
  PersistedMetadataSession,
  QueuedJobRecord,
  QueueStatePayload,
} from "../types/sessionQueue";
import { ConvertItem, MediaInfo, MetadataBatchItem } from "../types/video";
import { dedupePaths, makeBatchItem } from "./metadata";
import { countFinishedJobs, countPendingJobs } from "./sessionRestore";

export type QueueBadgeTone = "running" | "warning" | "pending" | "idle";

export interface QueueHeaderSummary {
  totalCount: number;
  pendingCount: number;
  runningCount: number;
  failedCount: number;
  finishedCount: number;
  remainingCount: number;
  runningIndex: number;
  isRunning: boolean;
  pauseAfterCurrent: boolean;
  activeJob: QueuedJobRecord | null;
  canStartQueue: boolean;
  canPauseQueue: boolean;
  canStopActive: boolean;
  canClearFinished: boolean;
  statusText: string;
  badgeTone: QueueBadgeTone;
}

export interface ComputeQueueHeaderOptions {
  actionsDisabled?: boolean;
  activeProgress?: number;
  activeEta?: string;
}

/**
 * Checks whether Microsoft Store license expiration locks queue actions.
 */
export function isQueueActionsDisabled(
  distChannel: string,
  storeLicenseStatus?: string | null,
): boolean {
  return distChannel === "msstore" && storeLicenseStatus === "expired";
}

/**
 * Computes queue tab badge state, header status summary, and enabled controls
 * for the bottom drawer.
 */
export function computeQueueHeaderSummary(
  queue: QueueStatePayload | null | undefined,
  options: ComputeQueueHeaderOptions = {},
): QueueHeaderSummary {
  const jobs = queue?.jobs ?? [];
  const totalCount = jobs.length;
  const pendingCount = countPendingJobs(jobs);
  const runningCount = jobs.filter((job) => job.status === "running").length;
  const failedCount = jobs.filter((job) => job.status === "failed").length;
  const finishedCount = countFinishedJobs(jobs);
  const activeJob =
    (queue?.activeJobId
      ? jobs.find((job) => job.id === queue.activeJobId)
      : undefined) ??
    jobs.find((job) => job.status === "running") ??
    null;

  const isRunning = Boolean(queue?.running || runningCount > 0 || activeJob);
  const pauseAfterCurrent = Boolean(queue?.pauseAfterCurrent);
  const remainingJobs = jobs.filter(
    (job) => job.status === "running" || job.status === "pending",
  );
  const remainingCount = remainingJobs.length;
  const activeRemainingIdx = activeJob
    ? remainingJobs.findIndex((job) => job.id === activeJob.id)
    : -1;
  const runningIndex = isRunning
    ? activeRemainingIdx >= 0
      ? activeRemainingIdx + 1
      : 1
    : 0;

  const actionsDisabled = Boolean(options.actionsDisabled);
  const canStartQueue = !isRunning && pendingCount > 0 && !actionsDisabled;
  const canPauseQueue = isRunning && !pauseAfterCurrent && !actionsDisabled;
  const canStopActive = isRunning && !actionsDisabled;
  const canClearFinished = finishedCount > 0;

  let statusText = "";
  if (isRunning) {
    const base = `Running ${runningIndex}/${Math.max(1, remainingCount)}`;
    const progressPart =
      options.activeProgress !== undefined
        ? options.activeProgress < 0
          ? " · …"
          : options.activeEta
            ? ` · ${options.activeProgress}% · ${options.activeEta}`
            : ` · ${options.activeProgress}%`
        : "";
    const pausePart = pauseAfterCurrent ? " · Pausing…" : "";
    statusText = `${base}${progressPart}${pausePart}`;
  } else if (pendingCount > 0) {
    statusText = `${pendingCount} pending`;
  }

  const badgeTone: QueueBadgeTone = isRunning
    ? "running"
    : failedCount > 0
      ? "warning"
      : pendingCount > 0
        ? "pending"
        : "idle";

  return {
    totalCount,
    pendingCount,
    runningCount,
    failedCount,
    finishedCount,
    remainingCount,
    runningIndex,
    isRunning,
    pauseAfterCurrent,
    activeJob,
    canStartQueue,
    canPauseQueue,
    canStopActive,
    canClearFinished,
    statusText,
    badgeTone,
  };
}

/**
 * Determines whether a `pending` job can be moved up (`-1`) or down (`+1`)
 * among pending queue entries.
 */
export function canMovePendingJob(
  jobs: readonly QueuedJobRecord[],
  jobId: string,
  delta: -1 | 1,
): boolean {
  const pending = jobs.filter((job) => job.status === "pending");
  const idx = pending.findIndex((job) => job.id === jobId);
  if (idx < 0) return false;
  const target = idx + delta;
  return target >= 0 && target < pending.length;
}

/**
 * Excludes Convert items whose source file is missing on disk.
 */
export function filterAvailableConvertItems(
  items: readonly ConvertItem[],
): ConvertItem[] {
  return items.filter((item) => !item.media.missing);
}

/**
 * Returns true when Convert has at least one item and no missing files.
 */
export function canExportConvertItems(items: readonly ConvertItem[]): boolean {
  return items.length > 0 && items.every((item) => !item.media.missing);
}

/**
 * Excludes Join clips whose source file is missing on disk.
 */
export function filterAvailableJoinClips(
  clips: readonly MediaInfo[],
): MediaInfo[] {
  return clips.filter((clip) => !clip.missing);
}

/**
 * Returns true when Join has at least two clips and none are missing on disk.
 */
export function canExportJoinClips(clips: readonly MediaInfo[]): boolean {
  return clips.length >= 2 && clips.every((clip) => !clip.missing);
}

/**
 * Returns the inline disable hint for MetadataRemoverView while the export queue runs.
 */
export function getMetadataQueueBusyHint(queueBusy?: boolean): string | null {
  return queueBusy
    ? "Export queue running — wait or pause before cleaning metadata."
    : null;
}

export interface MetadataPersistGuardInput {
  hydratingRestore: boolean;
  skipStaleCommit: boolean;
  restoredConfig?: PersistedMetadataSession;
  nextPersist: PersistedMetadataSession;
  lastEmittedJson: string | null;
  lastAppliedRestoreJson: string | null;
}

/**
 * Guards `MetadataRemoverView`'s `onPersistChange` emission so in-flight session
 * hydration, stale React commit closures, or redundant round-trips never wipe
 * persisted `itemPaths`.
 */
export function shouldEmitMetadataPersist(
  input: MetadataPersistGuardInput,
): { emit: boolean; serialized: string } {
  const serialized = JSON.stringify(input.nextPersist);
  if (input.hydratingRestore || input.skipStaleCommit) {
    return { emit: false, serialized };
  }
  if (input.restoredConfig) {
    const incoming = JSON.stringify(input.restoredConfig);
    if (
      incoming !== input.lastAppliedRestoreJson &&
      incoming !== input.lastEmittedJson
    ) {
      return { emit: false, serialized };
    }
  }
  if (
    serialized === input.lastEmittedJson ||
    serialized === input.lastAppliedRestoreJson
  ) {
    return { emit: false, serialized };
  }
  return { emit: true, serialized };
}

/**
 * Builds deduplicated initial items from restored `itemPaths` so state is
 * populated synchronously while async Tauri expand/inspect runs.
 */
export function buildRestoredMetadataPlaceholderItems(
  itemPaths: readonly string[],
  isLiveTauri: boolean,
): MetadataBatchItem[] {
  return dedupePaths([...itemPaths]).map((path) => ({
    ...makeBatchItem(path, 0),
    status: isLiveTauri ? "inspecting" : "ready",
  }));
}

/**
 * Merges `tauriMetadataExpand` output with restored paths, flagging missing
 * entries without dropping them from `state.items`.
 */
export function mergeExpandedMetadataItems(
  restoredPaths: readonly string[],
  expanded: ReadonlyArray<{ path: string; sizeBytes: number }>,
): { items: MetadataBatchItem[]; inspectPaths: string[] } {
  const deduped = dedupePaths([...restoredPaths]);
  const expandedByLower = new Map(
    expanded.map((f) => [f.path.toLowerCase(), f]),
  );
  const items: MetadataBatchItem[] = [];
  const inspectPaths: string[] = [];

  for (const p of deduped) {
    const hit = expandedByLower.get(p.toLowerCase());
    if (hit) {
      items.push({
        ...makeBatchItem(hit.path, hit.sizeBytes),
        status: "inspecting",
      });
      inspectPaths.push(hit.path);
    } else {
      items.push({
        ...makeBatchItem(p, 0),
        status: "failed",
        error: "Source file not found on disk",
        missing: true,
      });
    }
  }

  for (const f of expanded) {
    if (!items.some((item) => item.path.toLowerCase() === f.path.toLowerCase())) {
      items.push({
        ...makeBatchItem(f.path, f.sizeBytes),
        status: "inspecting",
      });
      inspectPaths.push(f.path);
    }
  }

  return { items, inspectPaths };
}
