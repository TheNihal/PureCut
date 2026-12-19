import React from "react";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Loader2,
  RefreshCw,
  Scale,
  ShieldCheck,
  Square,
} from "lucide-react";
import { FfmpegInstallState } from "../types/video";
import { DETECTION_ORDER, FFMPEG_RELEASE_META } from "../data/mockData";
import { fmtSize } from "../utils/media";
import { PureCutLogo } from "./PureCutLogo";
import { isTauriRuntime } from "../utils/tauriBridge";

interface SetupScreenProps {
  installState: FfmpegInstallState;
  onInstall: () => void;
  onCancelInstall: () => void;
  onRetryInstall: () => void;
  onChooseManual: () => void;
  onSimulateError: (kind: "checksum" | "offline" | "disk_full") => void;
  onSimulateAlreadyInstalled: () => void;
}

const PHASE_LABELS: Record<FfmpegInstallState["phase"], string> = {
  idle: "Ready to install",
  fetching_checksum: "Fetching published SHA-256 over HTTPS…",
  downloading: "Downloading release essentials zip from gyan.dev…",
  verifying: "Verifying SHA-256 checksum…",
  extracting: "Extracting ffmpeg.exe & ffprobe.exe to %LOCALAPPDATA%…",
  validating: "Validating ffmpeg -version and ffprobe -version…",
  error: "Installation failed",
  cancelled: "Download cancelled",
};

export const SetupScreen: React.FC<SetupScreenProps> = ({
  installState,
  onInstall,
  onCancelInstall,
  onRetryInstall,
  onChooseManual,
  onSimulateError,
  onSimulateAlreadyInstalled,
}) => {
  const isBusy =
    installState.phase === "fetching_checksum" ||
    installState.phase === "downloading" ||
    installState.phase === "verifying" ||
    installState.phase === "extracting" ||
    installState.phase === "validating";

  return (
    <div className="flex-1 min-h-0 flex items-center justify-center p-6 overflow-y-auto">
      <div className="w-full max-w-xl rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-[var(--shadow-card)] p-6 space-y-5">
        {/* Header */}
        <div className="flex items-start gap-3.5">
          <PureCutLogo className="w-11 h-11 rounded-2xl shadow-sm shrink-0" />
          <div className="space-y-1">
            <h2 className="text-[16px] font-semibold tracking-tight text-[var(--text-primary)]">
              FFmpeg Setup Required
            </h2>
            <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">
              PureCut checked your saved path, app folder, executable folder, PATH, and
              common package managers, and could not find a working{" "}
              <code className="font-mono text-[12px] text-[var(--text-primary)]">
                ffmpeg.exe
              </code>{" "}
              +{" "}
              <code className="font-mono text-[12px] text-[var(--text-primary)]">
                ffprobe.exe
              </code>{" "}
              pair.
            </p>
          </div>
        </div>

        {/* Source, Size, License Metadata Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="rounded-xl bg-[var(--bg-surface-elevated)]/65 border border-[var(--border-hairline)] p-3 space-y-1">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--accent)]" />
              Source
            </div>
            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              {FFMPEG_RELEASE_META.provider}
            </div>
            <div className="text-[11px] text-[var(--text-secondary)] flex items-center gap-1">
              <span>Linked from ffmpeg.org · HTTPS + SHA-256</span>
              <ExternalLink className="w-3 h-3 shrink-0" />
            </div>
          </div>

          <div className="rounded-xl bg-[var(--bg-surface-elevated)]/65 border border-[var(--border-hairline)] p-3 space-y-1">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <HardDrive className="w-3.5 h-3.5 text-[var(--accent)]" />
              Download Size & Version
            </div>
            <div className="text-[13px] font-medium text-[var(--text-primary)] tabular-nums">
              {FFMPEG_RELEASE_META.downloadSizeLabel} · FFmpeg {FFMPEG_RELEASE_META.version}
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              64-bit Windows release essentials (.zip)
            </div>
          </div>

          <div className="rounded-xl bg-[var(--bg-surface-elevated)]/65 border border-[var(--border-hairline)] p-3 space-y-1">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <Scale className="w-3.5 h-3.5 text-[var(--accent)]" />
              Licence
            </div>
            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              {FFMPEG_RELEASE_META.license}
            </div>
          </div>

          <div className="rounded-xl bg-[var(--bg-surface-elevated)]/65 border border-[var(--border-hairline)] p-3 space-y-1">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <CheckCircle2 className="w-3.5 h-3.5 text-[var(--success)]" />
              Install Location
            </div>
            <div
              className="text-[12px] font-mono text-[var(--text-primary)] truncate"
              title={FFMPEG_RELEASE_META.installTargetDisplay}
            >
              {FFMPEG_RELEASE_META.installTargetDisplay}
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              No admin rights · No PATH changes
            </div>
          </div>
        </div>

        {/* Active Progress / Error / Cancelled Card */}
        {installState.phase !== "idle" && (
          <div
            className={`rounded-xl border p-3.5 space-y-2 ${
              installState.phase === "error"
                ? "bg-[var(--danger-soft)] border-[var(--danger)]/35"
                : installState.phase === "cancelled"
                  ? "bg-[var(--warning-soft)] border-[var(--warning)]/35"
                  : "bg-[var(--bg-input)] border-[var(--border-strong)]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {isBusy ? (
                  <Loader2 className="w-4 h-4 text-[var(--accent)] animate-spin shrink-0" />
                ) : (
                  <AlertCircle
                    className={`w-4 h-4 shrink-0 ${
                      installState.phase === "error"
                        ? "text-[var(--danger)]"
                        : "text-[var(--warning)]"
                    }`}
                  />
                )}
                <span className="text-[12px] font-semibold text-[var(--text-primary)] truncate">
                  {installState.errorTitle || PHASE_LABELS[installState.phase]}
                </span>
              </div>

              {isBusy && (
                <span className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)] shrink-0">
                  {installState.phase === "downloading" && installState.totalBytes > 0
                    ? `${fmtSize(installState.downloadedBytes)} / ${fmtSize(installState.totalBytes)} (${installState.percent}%)`
                    : `${installState.percent}%`}
                </span>
              )}
            </div>

            {isBusy && (
              <div className="h-2 w-full rounded-full bg-[var(--bg-surface-elevated)] overflow-hidden">
                <div
                  style={{ width: `${installState.percent}%` }}
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-150"
                />
              </div>
            )}

            {installState.errorDetail && (
              <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
                {installState.errorDetail}
              </p>
            )}
          </div>
        )}

        {/* Actions: One primary Install FFmpeg button + Choose manually (or Cancel / Retry) */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-2">
            {isBusy ? (
              <button
                type="button"
                onClick={onCancelInstall}
                className="h-9 px-4 rounded-xl bg-[var(--danger-soft)] text-[var(--danger)] hover:brightness-110 text-[13px] font-semibold flex items-center gap-2 ui-transition cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                Cancel
              </button>
            ) : installState.phase === "error" || installState.phase === "cancelled" ? (
              <button
                type="button"
                onClick={onRetryInstall}
                className="h-9 px-5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold flex items-center gap-2 shadow-sm ui-transition cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                Retry Install
              </button>
            ) : (
              <button
                type="button"
                onClick={onInstall}
                className="h-9 px-5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold flex items-center gap-2 shadow-sm ui-transition cursor-pointer"
              >
                <Download className="w-4 h-4" />
                Install FFmpeg
              </button>
            )}

            <button
              type="button"
              disabled={isBusy}
              onClick={onChooseManual}
              className="h-9 px-3.5 rounded-xl bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-45 border border-[var(--border-hairline)] text-[13px] font-medium text-[var(--text-primary)] flex items-center gap-2 ui-transition cursor-pointer"
            >
              <FolderOpen className="w-4 h-4 text-[var(--text-secondary)]" />
              Choose manually
            </button>
          </div>
        </div>

        {/* Checked locations summary + Phase 1 mockup error simulation strip */}
        <div className="pt-3 border-t border-[var(--border-hairline)] space-y-2">
          <details className="text-[11px] text-[var(--text-muted)]">
            <summary className="cursor-pointer hover:text-[var(--text-secondary)]">
              Startup detection order (no whole-drive scanning)
            </summary>
            <ul className="mt-1.5 space-y-0.5 pl-3">
              {DETECTION_ORDER.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          </details>

          {!isTauriRuntime() && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-[var(--text-muted)] mr-1">Preview test states:</span>
              <button
                type="button"
                onClick={() => onSimulateError("checksum")}
                className="px-2 py-0.5 rounded bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[var(--text-secondary)] cursor-pointer"
              >
                Checksum mismatch
              </button>
              <button
                type="button"
                onClick={() => onSimulateError("offline")}
                className="px-2 py-0.5 rounded bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[var(--text-secondary)] cursor-pointer"
              >
                Offline
              </button>
              <button
                type="button"
                onClick={() => onSimulateError("disk_full")}
                className="px-2 py-0.5 rounded bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[var(--text-secondary)] cursor-pointer"
              >
                Disk full
              </button>
              <button
                type="button"
                onClick={onSimulateAlreadyInstalled}
                className="px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] font-medium cursor-pointer"
              >
                Restore detected FFmpeg
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
