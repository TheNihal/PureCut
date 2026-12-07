import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronUp, Copy, Terminal, Trash2 } from "lucide-react";
import { LogEntry } from "../types/video";
import { resolveOutputPath, validateWindowsFilename } from "../utils/media";
import { isTauriRuntime, tauriResolveOutputPaths } from "../utils/tauriBridge";

interface LogDrawerProps {
  logOpen: boolean;
  onToggleLog: () => void;
  logs: LogEntry[];
  onClearLogs: () => void;
}

export const LogDrawer: React.FC<LogDrawerProps> = ({
  logOpen,
  onToggleLog,
  logs,
  onClearLogs,
}) => {
  const [copied, setCopied] = useState(false);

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

  return (
    <div className="shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-sidebar)] backdrop-blur-2xl">
      <div className="h-8 px-4 flex items-center justify-between text-[11px]">
        <button
          type="button"
          onClick={onToggleLog}
          className="flex items-center gap-2 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <Terminal className="w-3.5 h-3.5 text-[var(--text-muted)]" />
          <span className="font-medium">FFmpeg Log</span>
          <span className="text-[var(--text-muted)] tabular-nums">
            ({logs.length} {logs.length === 1 ? "entry" : "entries"})
          </span>
          {logOpen ? (
            <ChevronDown className="w-3.5 h-3.5" />
          ) : (
            <ChevronUp className="w-3.5 h-3.5" />
          )}
        </button>

        {logOpen && (
          <div className="flex items-center gap-2">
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
      </div>

      {logOpen && (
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
    </div>
  );
};

interface RenameSheetProps {
  open: boolean;
  outputPath: string | undefined;
  existingFiles: Set<string>;
  onClose: () => void;
  onRename: (oldPath: string, newStem: string) => Promise<void> | void;
}

export const RenameSheet: React.FC<RenameSheetProps> = ({
  open,
  outputPath,
  existingFiles,
  onClose,
  onRename,
}) => {
  const [renameStem, setRenameStem] = useState("");
  const [diskResolved, setDiskResolved] = useState<{
    fullPath: string;
    finalStem: string;
    collisionAdjusted: boolean;
  } | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !outputPath) return;
    const fileName = outputPath.split(/[\\/]/).pop() || "";
    const dot = fileName.lastIndexOf(".");
    setRenameStem(dot > 0 ? fileName.slice(0, dot) : fileName);
    setServerError(null);
  }, [open, outputPath]);

  const idx = outputPath
    ? Math.max(outputPath.lastIndexOf("\\"), outputPath.lastIndexOf("/"))
    : -1;
  const folder = outputPath && idx >= 0 ? outputPath.slice(0, idx) : "";
  const fileName =
    outputPath && idx >= 0 ? outputPath.slice(idx + 1) : outputPath || "";
  const dot = fileName.lastIndexOf(".");
  const ext = dot > 0 ? fileName.slice(dot + 1) : "mkv";
  const currentStem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const renameError = validateWindowsFilename(renameStem);

  useEffect(() => {
    if (!open || !outputPath || renameError || !isTauriRuntime()) {
      setDiskResolved(null);
      return;
    }
    if (renameStem.trim().toLowerCase() === currentStem.toLowerCase()) {
      setDiskResolved({
        fullPath: outputPath,
        finalStem: currentStem,
        collisionAdjusted: false,
      });
      return;
    }
    let cancelled = false;
    void tauriResolveOutputPaths([{ folder, stem: renameStem, ext }])
      .then((res) => {
        if (!cancelled && res[0]) setDiskResolved(res[0]);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, outputPath, folder, ext, renameStem, currentStem, renameError]);

  if (!open || !outputPath) return null;

  const resolvedRename =
    diskResolved ??
    (!renameError
      ? resolveOutputPath(folder, renameStem, ext, existingFiles)
      : null);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Rename exported file"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md max-h-[calc(100vh-2rem)] flex flex-col rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-[var(--shadow-sheet)] overflow-hidden"
      >
        <div className="p-5 space-y-3 overflow-y-auto">
          <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
            Rename output file
          </h3>
          <div className="flex items-center rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] focus-within:border-[var(--accent)]">
            <input
              type="text"
              autoFocus
              value={renameStem}
              onChange={(e) => setRenameStem(e.target.value)}
              className="flex-1 bg-transparent px-3 py-2 text-[13px] text-[var(--text-primary)] focus:outline-none"
            />
            <span className="px-3 py-2 text-[12px] font-medium uppercase text-[var(--text-secondary)] bg-[var(--bg-surface-elevated)] border-l border-[var(--border-hairline)] rounded-r-lg">
              .{ext}
            </span>
          </div>

          {renameError ? (
            <div className="text-[11px] text-[var(--danger)] font-medium">
              {renameError}
            </div>
          ) : (
            resolvedRename && (
              <div className="space-y-1 text-[11px]">
                <div className="font-mono text-[var(--text-secondary)] break-all">
                  {resolvedRename.fullPath}
                </div>
                {resolvedRename.collisionAdjusted && (
                  <div className="text-[var(--warning)] font-medium">
                    Name already exists — will save as {resolvedRename.finalStem}.{ext}
                  </div>
                )}
              </div>
            )
          )}
          {serverError && (
            <div className="text-[11px] text-[var(--danger)] font-medium">
              {serverError}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 px-5 py-3 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)]/40 shrink-0">
          <button
            type="button"
            disabled={renameBusy}
            onClick={onClose}
            className="h-8 px-3.5 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={renameBusy || Boolean(renameError) || !resolvedRename}
            onClick={async () => {
              if (!resolvedRename) return;
              setRenameBusy(true);
              setServerError(null);
              try {
                await onRename(outputPath, renameStem.trim());
                onClose();
              } catch (err) {
                setServerError(
                  err instanceof Error ? err.message : String(err),
                );
              } finally {
                setRenameBusy(false);
              }
            }}
            className="h-8 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 text-white text-[12px] font-semibold cursor-pointer"
          >
            {renameBusy ? "Renaming…" : "Save Name"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
