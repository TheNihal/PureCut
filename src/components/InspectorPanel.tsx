import React from "react";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Edit3,
  FolderOpen,
  ListPlus,
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  Square,
  X,
} from "lucide-react";
import { JobStatus } from "../types/video";

interface InspectorPanelProps {
  title: string;
  open: boolean;
  overlay: boolean;
  onClose: () => void;
  job: JobStatus;
  onCancelJob: () => void;
  onDismissJob: () => void;
  onOpenRename: () => void;
  onShowInFolder: (path: string) => void;
  exportLabel: string;
  exportIcon: React.ReactNode;
  exportDisabled: boolean;
  exportDisabledReason?: string;
  onExport: () => void;
  allowExportWhileRunning?: boolean;
  onQueueAdd?: () => void;
  queueAddDisabled?: boolean;
  queueAddTooltip?: string;
  onDownloadBatchZip?: () => void;
  batchZipCount?: number;
  children: React.ReactNode;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  title,
  open,
  overlay,
  onClose,
  job,
  onCancelJob,
  onDismissJob,
  onOpenRename,
  onShowInFolder,
  exportLabel,
  exportIcon,
  exportDisabled,
  exportDisabledReason,
  onExport,
  allowExportWhileRunning = false,
  onQueueAdd,
  queueAddDisabled = false,
  queueAddTooltip,
  onDownloadBatchZip,
  batchZipCount = 0,
  children,
}) => {
  if (!open) return null;

  const primaryDisabled =
    exportDisabled || (!allowExportWhileRunning && job.state === "running");

  const panel = (
    <aside
      aria-label={title}
      className={`w-80 max-w-[88vw] shrink-0 flex flex-col min-h-0 border-l border-[var(--border-hairline)] bg-[var(--bg-sidebar)] backdrop-blur-2xl ${
        overlay
          ? "absolute inset-y-0 right-0 z-40 shadow-[var(--shadow-sheet)] bg-[var(--bg-surface)]"
          : "h-full"
      }`}
    >
      {/* Inspector Header */}
      <div className="h-10 shrink-0 px-3.5 flex items-center justify-between border-b border-[var(--border-hairline)]">
        <span className="text-[12px] font-semibold tracking-tight text-[var(--text-primary)]">
          {title}
        </span>
        <button
          type="button"
          onClick={onClose}
          title="Hide Inspector (Ctrl+I)"
          aria-label="Hide Inspector"
          className="w-6 h-6 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] ui-transition cursor-pointer"
        >
          <PanelRightClose className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Scrollable Inspector Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
        {children}
      </div>

      {/* Pinned Footer: Progress/Cancel, Persistent Success, Error/Cancel, Export CTA */}
      <div className="shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]/90 p-3 space-y-2.5">
        {job.state === "running" && (
          <div className="rounded-xl bg-[var(--bg-input)] border border-[var(--border-strong)] p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Loader2 className="w-3.5 h-3.5 text-[var(--accent)] animate-spin shrink-0" />
                <span className="text-[12px] font-medium text-[var(--text-primary)] truncate">
                  {job.label}
                </span>
              </div>
              <span className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)] shrink-0">
                {job.progress < 0
                  ? "Working…"
                  : job.etaText
                    ? `${job.progress}% · ${job.etaText}`
                    : `${job.progress}%`}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface-elevated)] overflow-hidden">
              <div
                style={{ width: `${job.progress < 0 ? 45 : job.progress}%` }}
                className={`h-full rounded-full bg-[var(--accent)] transition-all duration-150 ${
                  job.progress < 0 ? "animate-pulse" : ""
                }`}
              />
            </div>
            <button
              type="button"
              onClick={onCancelJob}
              className="w-full h-7 rounded-lg bg-[var(--danger-soft)] text-[var(--danger)] hover:brightness-110 text-[12px] font-semibold flex items-center justify-center gap-1.5 ui-transition cursor-pointer"
            >
              <Square className="w-3 h-3 fill-current" />
              Cancel Export
            </button>
          </div>
        )}

        {job.state === "success" && job.outputPath && (
          <div className="rounded-xl bg-[var(--success-soft)] border border-[var(--success)]/25 p-2.5 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2 min-w-0">
                <CheckCircle2 className="w-4 h-4 text-[var(--success)] shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                    {job.outputCount && job.outputCount > 1
                      ? `Saved ${job.outputCount} files`
                      : "Saved"}
                  </div>
                  <div
                    className="text-[11px] font-mono text-[var(--text-secondary)] truncate"
                    title={job.outputPath}
                  >
                    {job.outputCount && job.outputCount > 1
                      ? `${job.outputPath.split(/[\\/]/).pop()} (+${job.outputCount - 1} more)`
                      : job.outputPath.split(/[\\/]/).pop()}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onDismissJob}
                aria-label="Dismiss notification"
                title="Dismiss"
                className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div
              className={`grid gap-1.5 ${
                onDownloadBatchZip && batchZipCount >= 2
                  ? "grid-cols-2"
                  : job.outputCount && job.outputCount > 1
                    ? "grid-cols-1"
                    : "grid-cols-2"
              }`}
            >
              {!(job.outputCount && job.outputCount > 1) && (
                <button
                  type="button"
                  onClick={onOpenRename}
                  className="h-7 px-2 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-strong)] text-[11px] font-medium text-[var(--text-primary)] flex items-center justify-center gap-1 ui-transition cursor-pointer"
                >
                  <Edit3 className="w-3 h-3" />
                  Rename
                </button>
              )}
              {onDownloadBatchZip && batchZipCount >= 2 && (
                <button
                  type="button"
                  onClick={onDownloadBatchZip}
                  className="h-7 px-2 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[11px] font-semibold flex items-center justify-center gap-1 ui-transition cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  Download ZIP
                </button>
              )}
              <button
                type="button"
                onClick={() => onShowInFolder(job.outputPath!)}
                className="h-7 px-2 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-strong)] text-[11px] font-medium text-[var(--text-primary)] flex items-center justify-center gap-1 ui-transition cursor-pointer"
              >
                <FolderOpen className="w-3 h-3 text-[var(--accent)]" />
                Show in folder
              </button>
            </div>
          </div>
        )}

        {(job.state === "cancelled" || job.state === "error") && (
          <div className="rounded-xl bg-[var(--danger-soft)] border border-[var(--danger)]/25 p-2.5 flex items-start justify-between gap-2 text-[11px] text-[var(--danger)]">
            <div className="flex items-start gap-1.5 min-w-0">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span className="font-medium leading-snug">
                {job.state === "cancelled"
                  ? "Cancelled — partial output cleaned up"
                  : job.errorMessage || "Export failed (see log)"}
              </span>
            </div>
            <button
              type="button"
              onClick={onDismissJob}
              aria-label="Dismiss error"
              className="p-0.5 rounded hover:bg-black/10 cursor-pointer shrink-0"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        {onQueueAdd ? (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={primaryDisabled}
              title={exportDisabledReason}
              onClick={onExport}
              className="flex-1 min-w-0 h-9 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-white text-[13px] font-semibold flex items-center justify-center gap-2 shadow-sm ui-transition cursor-pointer"
            >
              {exportIcon}
              <span className="truncate">{exportLabel}</span>
            </button>
            <button
              type="button"
              disabled={queueAddDisabled}
              title={queueAddTooltip ?? "Add to queue without starting"}
              aria-label="Add to queue without starting"
              onClick={onQueueAdd}
              className="h-9 px-3 shrink-0 rounded-xl bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed border border-[var(--border-strong)] text-[12px] font-semibold text-[var(--text-primary)] flex items-center justify-center gap-1 ui-transition cursor-pointer"
            >
              <ListPlus className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>+Q</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={primaryDisabled}
            title={exportDisabledReason}
            onClick={onExport}
            className="w-full h-9 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-white text-[13px] font-semibold flex items-center justify-center gap-2 shadow-sm ui-transition cursor-pointer"
          >
            {exportIcon}
            {exportLabel}
          </button>
        )}
      </div>
    </aside>
  );

  if (overlay) {
    return (
      <>
        <div
          onClick={onClose}
          className="absolute inset-0 z-30 bg-black/30 backdrop-blur-[1px]"
          aria-hidden="true"
        />
        {panel}
      </>
    );
  }

  return panel;
};

interface SlimBottomBarProps {
  summary: string;
  job: JobStatus;
  onCancelJob: () => void;
  onDismissJob: () => void;
  onOpenRename: () => void;
  onShowInFolder: (path: string) => void;
  onOpenInspector: () => void;
  exportLabel: string;
  exportIcon: React.ReactNode;
  exportDisabled: boolean;
  exportDisabledReason?: string;
  onExport: () => void;
  allowExportWhileRunning?: boolean;
  onQueueAdd?: () => void;
  queueAddDisabled?: boolean;
  queueAddTooltip?: string;
  onDownloadBatchZip?: () => void;
  batchZipCount?: number;
}

export const SlimBottomBar: React.FC<SlimBottomBarProps> = ({
  summary,
  job,
  onCancelJob,
  onDismissJob,
  onOpenRename,
  onShowInFolder,
  onOpenInspector,
  exportLabel,
  exportIcon,
  exportDisabled,
  exportDisabledReason,
  onExport,
  allowExportWhileRunning = false,
  onQueueAdd,
  queueAddDisabled = false,
  queueAddTooltip,
  onDownloadBatchZip,
  batchZipCount = 0,
}) => {
  const primaryDisabled =
    exportDisabled || (!allowExportWhileRunning && job.state === "running");
  return (
    <div className="shrink-0 min-h-[44px] px-3.5 py-1.5 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]/90 flex flex-wrap items-center justify-between gap-2.5">
      {/* Left: Active Progress / Success / Summary */}
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        {job.state === "running" ? (
          <div className="flex items-center gap-2.5 min-w-0 flex-1 max-w-md">
            <Loader2 className="w-3.5 h-3.5 text-[var(--accent)] animate-spin shrink-0" />
            <span className="text-[12px] font-medium text-[var(--text-primary)] truncate">
              {job.label}
            </span>
            <div className="flex-1 min-w-[80px] h-1.5 rounded-full bg-[var(--bg-input)] overflow-hidden">
              <div
                style={{ width: `${job.progress < 0 ? 45 : job.progress}%` }}
                className="h-full rounded-full bg-[var(--accent)] transition-all duration-150"
              />
            </div>
            <span className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)] shrink-0">
              {job.progress < 0
                ? "…"
                : job.etaText
                  ? `${job.progress}% · ${job.etaText}`
                  : `${job.progress}%`}
            </span>
            <button
              type="button"
              onClick={onCancelJob}
              className="h-7 px-2.5 rounded-lg bg-[var(--danger-soft)] text-[var(--danger)] text-[11px] font-semibold flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Square className="w-3 h-3 fill-current" />
              Cancel
            </button>
          </div>
        ) : job.state === "success" && job.outputPath ? (
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <CheckCircle2 className="w-4 h-4 text-[var(--success)] shrink-0" />
            <span className="text-[12px] font-semibold text-[var(--text-primary)]">
              {job.outputCount && job.outputCount > 1
                ? `Saved ${job.outputCount} files`
                : "Saved"}
            </span>
            <span
              className="text-[11px] font-mono text-[var(--text-secondary)] truncate max-w-[200px]"
              title={job.outputPath}
            >
              {job.outputPath.split(/[\\/]/).pop()}
            </span>
            {!(job.outputCount && job.outputCount > 1) && (
              <button
                type="button"
                onClick={onOpenRename}
                className="h-6 px-2 rounded-md bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-strong)] text-[11px] font-medium text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
              >
                <Edit3 className="w-3 h-3" />
                Rename
              </button>
            )}
            {onDownloadBatchZip && batchZipCount >= 2 && (
              <button
                type="button"
                onClick={onDownloadBatchZip}
                className="h-6 px-2 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3 h-3" />
                Download ZIP
              </button>
            )}
            <button
              type="button"
              onClick={() => onShowInFolder(job.outputPath!)}
              className="h-6 px-2 rounded-md bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-strong)] text-[11px] font-medium text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
            >
              <FolderOpen className="w-3 h-3 text-[var(--accent)]" />
              Show in folder
            </button>
            <button
              type="button"
              onClick={onDismissJob}
              aria-label="Dismiss notification"
              className="w-6 h-6 rounded flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : job.state === "cancelled" || job.state === "error" ? (
          <div className="flex items-center gap-2 text-[12px] text-[var(--danger)] min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="truncate font-medium">
              {job.state === "cancelled"
                ? "Cancelled — partial output cleaned up"
                : job.errorMessage || "Export failed"}
            </span>
            <button
              type="button"
              onClick={onDismissJob}
              aria-label="Dismiss"
              className="p-0.5 rounded hover:bg-black/10 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <span className="text-[12px] text-[var(--text-secondary)] truncate">
            {summary}
          </span>
        )}
      </div>

      {/* Right: Reopen Inspector + Compact Export CTA */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onOpenInspector}
          title="Show Inspector (Ctrl+I)"
          className="h-8 px-2.5 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] flex items-center gap-1.5 ui-transition cursor-pointer"
        >
          <PanelRightOpen className="w-3.5 h-3.5 text-[var(--accent)]" />
          Inspector
        </button>

        {onQueueAdd ? (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={primaryDisabled}
              title={exportDisabledReason}
              onClick={onExport}
              className="h-8 px-3.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-white text-[12px] font-semibold flex items-center gap-1.5 shadow-sm ui-transition cursor-pointer"
            >
              {exportIcon}
              {exportLabel}
            </button>
            <button
              type="button"
              disabled={queueAddDisabled}
              title={queueAddTooltip ?? "Add to queue without starting"}
              aria-label="Add to queue without starting"
              onClick={onQueueAdd}
              className="h-8 px-2.5 shrink-0 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-45 disabled:cursor-not-allowed border border-[var(--border-strong)] text-[12px] font-semibold text-[var(--text-primary)] flex items-center justify-center gap-1 ui-transition cursor-pointer"
            >
              <ListPlus className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>+Q</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={primaryDisabled}
            title={exportDisabledReason}
            onClick={onExport}
            className="h-8 px-3.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed text-white text-[12px] font-semibold flex items-center gap-1.5 shadow-sm ui-transition cursor-pointer"
          >
            {exportIcon}
            {exportLabel}
          </button>
        )}
      </div>
    </div>
  );
};
