import React from "react";
import { AlertTriangle, RotateCcw, X } from "lucide-react";

interface MissingSourceNoticeProps {
  missingPath: string | null | undefined;
  title?: string;
  actionLabel?: string;
  onRetry?: () => void;
  onClear?: () => void;
  className?: string;
}

/**
 * Compact inline amber notice shown when a restored session file is missing on disk
 * or needs re-selection in the browser.
 */
export const MissingSourceNotice: React.FC<MissingSourceNoticeProps> = ({
  missingPath,
  title = "Missing file from last session",
  actionLabel = "Retry Check",
  onRetry,
  onClear,
  className = "",
}) => {
  if (!missingPath) return null;

  return (
    <div
      role="status"
      className={`rounded-xl bg-[var(--warning-soft)] border border-[var(--warning)]/30 px-3 py-2 flex items-center justify-between gap-2.5 text-[12px] ${className}`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <AlertTriangle className="w-4 h-4 text-[var(--warning)] shrink-0" />
        <div className="min-w-0">
          <div className="font-semibold text-[var(--text-primary)] leading-snug">
            {title}
          </div>
          <div
            className="text-[11px] font-mono text-[var(--text-secondary)] truncate"
            title={missingPath}
          >
            {missingPath}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="h-7 px-2.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-strong)] text-[11px] font-medium text-[var(--text-primary)] flex items-center gap-1 ui-transition cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            {actionLabel}
          </button>
        )}
        {onClear && (
          <button
            type="button"
            onClick={onClear}
            aria-label="Clear missing file notice"
            className="h-7 px-2 rounded-lg text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] flex items-center gap-1 ui-transition cursor-pointer"
          >
            <X className="w-3 h-3" />
            Clear
          </button>
        )}
      </div>
    </div>
  );
};
