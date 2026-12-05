import React from "react";
import { AlertCircle, CheckCircle2, FolderOpen, RotateCcw } from "lucide-react";
import { resolveOutputPath, validateWindowsFilename } from "../utils/media";

interface OutputNameBarProps {
  stem: string;
  onChangeStem: (value: string) => void;
  ext: string;
  sourceFolder: string;
  customOutputDir: string;
  onChooseFolder: () => void;
  onResetFolder: () => void;
  existingFiles: Set<string>;
  disabled?: boolean;
  label?: string;
  badgeText?: string;
  resolvedOverride?: {
    fullPath: string;
    finalStem: string;
    collisionAdjusted: boolean;
  } | null;
}

export const OutputNameBar: React.FC<OutputNameBarProps> = ({
  stem,
  onChangeStem,
  ext,
  sourceFolder,
  customOutputDir,
  onChooseFolder,
  onResetFolder,
  existingFiles,
  disabled = false,
  label = "Output name",
  badgeText,
  resolvedOverride,
}) => {
  const targetFolder = customOutputDir || sourceFolder;
  const validationError = validateWindowsFilename(stem);
  const resolved =
    resolvedOverride ??
    resolveOutputPath(targetFolder, stem || "output", ext, existingFiles);

  return (
    <div className="rounded-xl bg-[var(--bg-surface-elevated)]/50 border border-[var(--border-hairline)] p-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          {label}
        </label>
        {badgeText && (
          <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[10px] font-semibold">
            {badgeText}
          </span>
        )}
      </div>

      <div
        className={`flex items-center rounded-lg bg-[var(--bg-input)] border ui-transition ${
          validationError
            ? "border-[var(--danger)] ring-1 ring-[var(--danger)]/30"
            : "border-[var(--border-strong)] focus-within:border-[var(--accent)] focus-within:ring-1 focus-within:ring-[var(--accent)]/30"
        } ${disabled ? "opacity-60" : ""}`}
      >
        <input
          type="text"
          disabled={disabled}
          value={stem}
          onChange={(e) => onChangeStem(e.target.value)}
          placeholder="Enter output filename"
          className="w-full min-w-0 bg-transparent px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none disabled:cursor-not-allowed"
        />
        <span className="px-2 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] bg-[var(--bg-surface-elevated)] border-l border-[var(--border-hairline)] rounded-r-lg shrink-0 uppercase">
          .{ext}
        </span>
      </div>

      {/* Destination Folder Buttons */}
      <div className="flex items-center justify-between gap-1.5">
        <button
          type="button"
          disabled={disabled}
          onClick={onChooseFolder}
          className="h-7 px-2 rounded-lg text-[11px] font-medium bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50 text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-hairline)] flex items-center gap-1.5 ui-transition cursor-pointer disabled:cursor-not-allowed"
        >
          <FolderOpen className="w-3 h-3 text-[var(--accent)]" />
          {customOutputDir ? "Change folder…" : "Save folder…"}
        </button>
        {customOutputDir && (
          <button
            type="button"
            disabled={disabled}
            onClick={onResetFolder}
            title="Reset to same folder as source"
            className="h-7 px-2 rounded-lg text-[11px] font-medium bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50 text-[var(--text-secondary)] border border-[var(--border-hairline)] flex items-center gap-1 ui-transition cursor-pointer disabled:cursor-not-allowed"
          >
            <RotateCcw className="w-3 h-3" />
            Same as source
          </button>
        )}
      </div>

      {/* Full Output Path Preview & Validation */}
      <div className="space-y-1 text-[11px]">
        {validationError ? (
          <div className="flex items-start gap-1.5 text-[var(--danger)] font-medium">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{validationError}</span>
          </div>
        ) : (
          <div className="flex items-start gap-1.5 text-[var(--text-secondary)] min-w-0">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[var(--success)] mt-0.5" />
            <span
              className="font-mono text-[10.5px] text-[var(--text-primary)] break-all leading-snug"
              title={resolved.fullPath}
            >
              {resolved.fullPath}
            </span>
          </div>
        )}

        {!validationError && resolved.collisionAdjusted && (
          <div className="px-2 py-0.5 rounded bg-[var(--warning-soft)] text-[var(--warning)] font-medium inline-block text-[10.5px]">
            Exists — auto-numbered to {resolved.finalStem}.{ext}
          </div>
        )}
      </div>
    </div>
  );
};
