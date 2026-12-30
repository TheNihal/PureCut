import React, { useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  FolderOpen,
  ListOrdered,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Square,
  Terminal,
  Trash2,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import { QueuedJobRecord, QueueStatePayload } from "../types/sessionQueue";
import { LogEntry } from "../types/video";
import { canMovePendingJob, computeQueueHeaderSummary } from "../utils/queueUi";

export interface LogDrawerProps {
  logOpen: boolean;
  onToggleLog: () => void;
  logs: LogEntry[];
  onClearLogs: () => void;
  queue?: QueueStatePayload | null;
  queueTabActive?: boolean;
  onSelectDrawerTab?: (tab: "log" | "queue") => void;
  onStartQueue?: () => void;
  onPauseQueue?: () => void;
  onCancelActiveJob?: () => void;
  onRetryJob?: (id: string) => void;
  onMoveJob?: (id: string, delta: -1 | 1) => void;
  onRemoveJob?: (id: string) => void;
  onClearFinished?: () => void;
  onShowInFolder?: (path: string) => void;
  onReattachQueueJob?: (id: string, missingPaths: string[]) => void;
  queueActionsDisabled?: boolean;
  activeJobProgress?: number;
  activeJobEta?: string;
}

function renderJobStatusIcon(status: QueuedJobRecord["status"]) {
  switch (status) {
    case "running":
      return <Loader2 className="w-3.5 h-3.5 text-[var(--accent)] animate-spin shrink-0" />;
    case "pending":
      return <Clock className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />;
    case "completed":
      return <CheckCircle2 className="w-3.5 h-3.5 text-[var(--success)] shrink-0" />;
    case "failed":
      return <AlertCircle className="w-3.5 h-3.5 text-[var(--danger)] shrink-0" />;
    case "cancelled":
      return <XCircle className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />;
  }
}

export const LogDrawer: React.FC<LogDrawerProps> = ({
  logOpen,
  onToggleLog,
  logs,
  onClearLogs,
  queue,
  queueTabActive,
  onSelectDrawerTab,
  onStartQueue,
  onPauseQueue,
  onCancelActiveJob,
  onRetryJob,
  onMoveJob,
  onRemoveJob,
  onClearFinished,
  onShowInFolder,
  onReattachQueueJob,
  queueActionsDisabled = false,
  activeJobProgress,
  activeJobEta,
}) => {
  const [copied, setCopied] = useState(false);
  const [internalTab, setInternalTab] = useState<"log" | "queue">("log");

  const activeTab: "log" | "queue" =
    queueTabActive !== undefined ? (queueTabActive ? "queue" : "log") : internalTab;

  const summary = computeQueueHeaderSummary(queue, {
    actionsDisabled: queueActionsDisabled,
    activeProgress: activeJobProgress,
    activeEta: activeJobEta,
  });

  const jobs = queue?.jobs ?? [];

  const selectTab = (next: "log" | "queue") => {
    if (next === activeTab) {
      onToggleLog();
      return;
    }
    if (onSelectDrawerTab) {
      onSelectDrawerTab(next);
    } else {
      setInternalTab(next);
    }
    if (!logOpen) {
      onToggleLog();
    }
  };

  const copyLogs = async () => {
    try {
      await navigator.clipboard.writeText(
        logs.map((l) => `[${l.time}] ${l.text}`).join("\n"),
      );
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failure
    }
  };

  const showHeaderQueueControls =
    Boolean(queue) && (summary.isRunning || summary.pendingCount > 0);

  return (
    <div className="shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-sidebar)] backdrop-blur-2xl">
      <div className="h-8 px-4 flex items-center justify-between gap-3 text-[11px]">
        <div className="flex items-center gap-1.5 min-w-0">
          <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-input)]/80 border border-[var(--border-hairline)] gap-0.5">
            <button
              type="button"
              onClick={() => selectTab("log")}
              className={`h-5 px-2 rounded-md flex items-center gap-1.5 ui-transition cursor-pointer ${
                activeTab === "log"
                  ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] font-medium shadow-xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Terminal className="w-3 h-3 text-[var(--text-muted)]" />
              <span>FFmpeg Log</span>
              <span className="text-[var(--text-muted)] tabular-nums">
                ({logs.length})
              </span>
            </button>

            <button
              type="button"
              onClick={() => selectTab("queue")}
              className={`h-5 px-2 rounded-md flex items-center gap-1.5 ui-transition cursor-pointer ${
                activeTab === "queue"
                  ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] font-medium shadow-xs"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <ListOrdered className="w-3 h-3 text-[var(--text-muted)]" />
              <span>Queue</span>
              <span className="text-[var(--text-muted)] tabular-nums">
                ({summary.totalCount})
              </span>
              {summary.badgeTone !== "idle" && (
                <span
                  aria-hidden="true"
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    summary.badgeTone === "running"
                      ? "bg-[var(--accent)] animate-pulse"
                      : summary.badgeTone === "warning"
                        ? "bg-[var(--warning)]"
                        : "bg-[var(--accent)]"
                  }`}
                />
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={onToggleLog}
            title="Toggle bottom drawer (Ctrl+L)"
            aria-label={logOpen ? "Collapse drawer" : "Expand drawer"}
            className="w-6 h-6 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] ui-transition cursor-pointer"
          >
            {logOpen ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronUp className="w-3.5 h-3.5" />
            )}
          </button>
        </div>

        <div className="flex items-center gap-2 shrink-0 min-w-0">
          {showHeaderQueueControls && (
            <div className="flex items-center gap-1.5 min-w-0">
              {summary.statusText && (
                <span className="text-[var(--text-secondary)] tabular-nums truncate max-w-[200px] hidden sm:inline">
                  {summary.statusText}
                </span>
              )}

              {summary.isRunning ? (
                <>
                  {onPauseQueue && (
                    <button
                      type="button"
                      disabled={!summary.canPauseQueue}
                      onClick={onPauseQueue}
                      title={
                        summary.pauseAfterCurrent
                          ? "Will pause after current job finishes"
                          : "Pause queue after current job"
                      }
                      className="h-5 px-2 rounded-md bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed border border-[var(--border-strong)] text-[10.5px] font-medium text-[var(--text-primary)] flex items-center gap-1 ui-transition cursor-pointer"
                    >
                      <Pause className="w-2.5 h-2.5" />
                      {summary.pauseAfterCurrent ? "Pausing" : "Pause"}
                    </button>
                  )}
                  {onCancelActiveJob && (
                    <button
                      type="button"
                      disabled={!summary.canStopActive}
                      onClick={onCancelActiveJob}
                      title="Cancel active export and clean up partial output"
                      className="h-5 px-2 rounded-md bg-[var(--danger-soft)] hover:brightness-110 disabled:opacity-45 disabled:cursor-not-allowed text-[10.5px] font-semibold text-[var(--danger)] flex items-center gap-1 ui-transition cursor-pointer"
                    >
                      <Square className="w-2.5 h-2.5 fill-current" />
                      Stop
                    </button>
                  )}
                </>
              ) : (
                onStartQueue && (
                  <button
                    type="button"
                    disabled={!summary.canStartQueue}
                    onClick={onStartQueue}
                    title={
                      queueActionsDisabled
                        ? "Queue actions unavailable"
                        : "Run all pending queued jobs"
                    }
                    className="h-5 px-2 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-white text-[10.5px] font-semibold flex items-center gap-1 ui-transition cursor-pointer"
                  >
                    <Play className="w-2.5 h-2.5 fill-current" />
                    Start Queue
                  </button>
                )
              )}
            </div>
          )}

          {logOpen && activeTab === "log" && (
            <div className="flex items-center gap-2">
              {showHeaderQueueControls && (
                <span className="w-px h-3.5 bg-[var(--border-hairline)]" />
              )}
              <button
                type="button"
                onClick={() => void copyLogs()}
                className="flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                {copied ? "Copied" : "Copy"}
              </button>
              <button
                type="button"
                onClick={onClearLogs}
                className="flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                Clear
              </button>
            </div>
          )}

          {logOpen &&
            activeTab === "queue" &&
            summary.canClearFinished &&
            onClearFinished && (
              <div className="flex items-center gap-2">
                {showHeaderQueueControls && (
                  <span className="w-px h-3.5 bg-[var(--border-hairline)]" />
                )}
                <button
                  type="button"
                  disabled={queueActionsDisabled}
                  onClick={onClearFinished}
                  className="flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  Clear Done
                </button>
              </div>
            )}
        </div>
      </div>

      {logOpen && activeTab === "log" && (
        <div className="h-28 px-4 pb-2.5 overflow-y-auto font-mono text-[11px] leading-relaxed space-y-0.5 bg-[var(--bg-input)]/75 border-t border-[var(--border-hairline)] pt-2 select-text">
          {logs.length === 0 ? (
            <div className="text-[var(--text-muted)]">No log entries yet.</div>
          ) : (
            logs.map((entry) => (
              <div key={entry.id} className="flex items-start gap-2">
                <span className="text-[var(--text-muted)] shrink-0 tabular-nums">
                  {entry.time}
                </span>
                <span
                  className={
                    entry.level === "error"
                      ? "text-[var(--danger)]"
                      : entry.level === "warn"
                        ? "text-[var(--warning)]"
                        : entry.level === "success"
                          ? "text-[var(--success)]"
                          : entry.level === "cmd"
                            ? "text-[var(--accent)]"
                            : "text-[var(--text-secondary)]"
                  }
                >
                  {entry.text}
                </span>
              </div>
            ))
          )}
        </div>
      )}

      {logOpen && activeTab === "queue" && (
        <div className="h-36 px-3 py-2 overflow-y-auto space-y-1.5 bg-[var(--bg-input)]/75 border-t border-[var(--border-hairline)]">
          {jobs.length === 0 ? (
            <div className="h-full flex items-center justify-center text-[11.5px] text-[var(--text-muted)]">
              No queued exports yet. Click +Q next to Export to queue jobs without starting.
            </div>
          ) : (
            jobs.map((job) => {
              const isJobRunning = job.status === "running";
              const isPending = job.status === "pending";
              const canUp =
                isPending && Boolean(onMoveJob) && canMovePendingJob(jobs, job.id, -1);
              const canDown =
                isPending && Boolean(onMoveJob) && canMovePendingJob(jobs, job.id, 1);
              const partialFailures =
                job.itemResults?.filter((r) => r.status === "failed").length ?? 0;
              const pct = isJobRunning ? (activeJobProgress ?? -1) : 0;

              return (
                <div
                  key={job.id}
                  className={`h-8 px-2.5 rounded-lg border flex items-center gap-2 text-[11.5px] ui-transition ${
                    isJobRunning
                      ? "bg-[var(--accent-soft)]/35 border-[var(--accent)]/40"
                      : "bg-[var(--bg-surface)]/90 border-[var(--border-hairline)]"
                  }`}
                >
                  {renderJobStatusIcon(job.status)}

                  <div className="min-w-0 flex-1 flex items-center gap-2">
                    <span
                      className="font-medium text-[var(--text-primary)] truncate"
                      title={job.title}
                    >
                      {job.title}
                    </span>
                    {job.subtitle && (
                      <span
                        className="text-[11px] text-[var(--text-muted)] truncate hidden sm:inline"
                        title={job.subtitle}
                      >
                        {job.subtitle}
                      </span>
                    )}
                    {job.missingSources.length > 0 && (
                      <span
                        title={`Missing file(s): ${job.missingSources.join(", ")}`}
                        className="px-1.5 py-0.5 rounded bg-[var(--warning-soft)] text-[var(--warning)] text-[10px] font-medium flex items-center gap-1 shrink-0"
                      >
                        <AlertTriangle className="w-2.5 h-2.5" />
                        Missing
                      </span>
                    )}
                    {job.missingSources.length > 0 && onReattachQueueJob && (
                      <button
                        type="button"
                        disabled={queueActionsDisabled || isJobRunning}
                        onClick={() => onReattachQueueJob(job.id, job.missingSources)}
                        title={`Re-attach missing source file(s): ${job.missingSources.join(", ")}`}
                        aria-label={`Re-attach ${job.title}`}
                        className="h-5 px-2 rounded bg-[var(--warning-soft)] hover:brightness-110 border border-[var(--warning)]/35 text-[var(--warning)] text-[10px] font-semibold flex items-center gap-1 shrink-0 disabled:opacity-45 cursor-pointer ui-transition"
                      >
                        <Upload className="w-2.5 h-2.5" />
                        Re-attach
                      </button>
                    )}
                    {partialFailures > 0 && job.status === "completed" && (
                      <span
                        title="Some items in this batch failed; Retry will re-run only failed items"
                        className="px-1.5 py-0.5 rounded bg-[var(--warning-soft)] text-[var(--warning)] text-[10px] font-medium shrink-0"
                      >
                        {partialFailures} failed
                      </span>
                    )}
                    {job.status === "failed" && job.errorMessage && (
                      <span
                        title={job.errorMessage}
                        className="text-[10.5px] text-[var(--danger)] truncate max-w-[160px] hidden md:inline"
                      >
                        {job.errorMessage}
                      </span>
                    )}
                  </div>

                  {isJobRunning && (
                    <div className="w-24 sm:w-32 shrink-0 flex items-center gap-1.5">
                      <div className="flex-1 h-1.5 rounded-full bg-[var(--bg-surface-elevated)] overflow-hidden">
                        <div
                          style={{ width: `${pct < 0 ? 45 : pct}%` }}
                          className={`h-full rounded-full bg-[var(--accent)] transition-all duration-150 ${
                            pct < 0 ? "animate-pulse" : ""
                          }`}
                        />
                      </div>
                      <span className="text-[10.5px] font-mono tabular-nums text-[var(--text-secondary)] shrink-0">
                        {pct < 0 ? "…" : activeJobEta ? `${pct}% · ${activeJobEta}` : `${pct}%`}
                      </span>
                    </div>
                  )}

                  <div className="flex items-center gap-0.5 shrink-0">
                    {isPending && onMoveJob && (
                      <>
                        <button
                          type="button"
                          disabled={queueActionsDisabled || !canUp}
                          onClick={() => onMoveJob(job.id, -1)}
                          title="Move up in queue"
                          aria-label={`Move ${job.title} up`}
                          className="w-6 h-6 rounded flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={queueActionsDisabled || !canDown}
                          onClick={() => onMoveJob(job.id, 1)}
                          title="Move down in queue"
                          aria-label={`Move ${job.title} down`}
                          className="w-6 h-6 rounded flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <ArrowDown className="w-3 h-3" />
                        </button>
                      </>
                    )}

                    {job.status === "completed" && job.outputPath && onShowInFolder && (
                      <button
                        type="button"
                        onClick={() => onShowInFolder(job.outputPath!)}
                        title="Reveal output in folder"
                        aria-label={`Reveal ${job.title}`}
                        className="h-6 px-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-input)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--accent)] flex items-center gap-1 text-[10.5px] font-medium text-[var(--text-secondary)] cursor-pointer ui-transition whitespace-nowrap shrink-0"
                      >
                        <FolderOpen className="w-3 h-3" />
                        Reveal
                      </button>
                    )}

                    {(job.status === "failed" ||
                      job.status === "cancelled" ||
                      (job.status === "completed" && partialFailures > 0)) &&
                      onRetryJob && (
                        <button
                          type="button"
                          disabled={queueActionsDisabled}
                          onClick={() => onRetryJob(job.id)}
                          title={
                            partialFailures > 0
                              ? "Retry failed items"
                              : "Retry job"
                          }
                          aria-label={`Retry ${job.title}`}
                          className="h-6 px-1.5 rounded flex items-center gap-1 text-[10.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-35 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span className="hidden sm:inline">Retry</span>
                        </button>
                      )}

                    {isJobRunning && onCancelActiveJob && (
                      <button
                        type="button"
                        disabled={queueActionsDisabled}
                        onClick={onCancelActiveJob}
                        title="Stop running export"
                        aria-label={`Stop ${job.title}`}
                        className="w-6 h-6 rounded flex items-center justify-center text-[var(--danger)] hover:bg-[var(--danger-soft)] disabled:opacity-35 cursor-pointer"
                      >
                        <Square className="w-3 h-3 fill-current" />
                      </button>
                    )}

                    {!isJobRunning && onRemoveJob && (
                      <button
                        type="button"
                        disabled={queueActionsDisabled}
                        onClick={() => onRemoveJob(job.id)}
                        title="Remove from queue"
                        aria-label={`Remove ${job.title}`}
                        className="w-6 h-6 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] disabled:opacity-35 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
