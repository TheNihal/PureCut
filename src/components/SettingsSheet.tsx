import React, { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  CheckCircle2,
  DownloadCloud,
  FolderOpen,
  Keyboard,
  Loader2,
  Monitor,
  Moon,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Sun,
  Wrench,
  X,
} from "lucide-react";
import { AppSettings, ThemeMode } from "../types/video";
import { getEncoderCapabilities } from "../utils/media";
import {
  isTauriRuntime,
  MetadataSetupPayload,
  pickExifToolExeDialog,
  tauriMetadataInstall,
  tauriMetadataLocate,
  tauriMetadataSetup,
} from "../utils/tauriBridge";

interface SettingsSheetProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onDetectAgain: () => void;
  onChooseManual: () => void;
  onReinstallOrUpdate: () => void;
  onSimulateNoFfmpeg: () => void;
  onToggleLimitedEncoders: () => void;
  isLimitedEncoders: boolean;
  onChooseDefaultDir: () => void;
  ffmpegError?: string | null;
}

export const SettingsSheet: React.FC<SettingsSheetProps> = ({
  open,
  onClose,
  settings,
  onUpdateSettings,
  onDetectAgain,
  onChooseManual,
  onReinstallOrUpdate,
  onSimulateNoFfmpeg,
  onToggleLimitedEncoders,
  isLimitedEncoders,
  onChooseDefaultDir,
  ffmpegError,
}) => {
  const inTauri = isTauriRuntime();
  const [exifSetup, setExifSetup] = useState<MetadataSetupPayload | null>(null);
  const [exifBusy, setExifBusy] = useState(false);
  const [exifError, setExifError] = useState<string | null>(null);
  const [exifProgress, setExifProgress] = useState<string | null>(null);

  const refreshExifTool = useCallback(async () => {
    if (!inTauri) return;
    setExifBusy(true);
    setExifError(null);
    try {
      const s = await tauriMetadataSetup();
      setExifSetup(s);
      window.dispatchEvent(new CustomEvent("purecut-exiftool-updated", { detail: s }));
    } catch (e) {
      setExifError(`ExifTool detection failed: ${String(e)}`);
    } finally {
      setExifBusy(false);
    }
  }, [inTauri]);

  useEffect(() => {
    if (open && inTauri) {
      void refreshExifTool();
    }
  }, [open, inTauri, refreshExifTool]);

  useEffect(() => {
    if (!open || !inTauri) return;
    let unlisten: (() => void) | undefined;
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      unlisten = await listen<{ phase: string; percent: number }>(
        "exiftool-install-progress",
        (e) => setExifProgress(`${e.payload.phase} (${e.payload.percent}%)`),
      );
    })();
    return () => {
      unlisten?.();
    };
  }, [open, inTauri]);

  const handleChooseExifTool = async () => {
    if (!inTauri || exifBusy) return;
    try {
      const picked = await pickExifToolExeDialog();
      if (!picked) return;
      setExifBusy(true);
      setExifError(null);
      const s = await tauriMetadataLocate(picked);
      setExifSetup(s);
      window.dispatchEvent(new CustomEvent("purecut-exiftool-updated", { detail: s }));
      if (!s.exiftool) {
        setExifError(s.rejected.join("; ") || "Selected ExifTool was rejected.");
      }
    } catch (e) {
      setExifError(String(e));
    } finally {
      setExifBusy(false);
    }
  };

  const handleInstallExifTool = async () => {
    if (!inTauri || exifBusy) return;
    setExifBusy(true);
    setExifError(null);
    setExifProgress("starting…");
    try {
      const s = await tauriMetadataInstall();
      setExifSetup(s);
      window.dispatchEvent(new CustomEvent("purecut-exiftool-updated", { detail: s }));
    } catch (e) {
      setExifError(`ExifTool install failed: ${String(e)}`);
    } finally {
      setExifBusy(false);
      setExifProgress(null);
    }
  };

  if (!open) return null;

  const caps = getEncoderCapabilities(settings.encoders);

  const themes: Array<{
    value: ThemeMode;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { value: "dark", label: "Dark", icon: Moon },
    { value: "light", label: "Light", icon: Sun },
    { value: "system", label: "Follow System", icon: Monitor },
  ];

  const encoderSummary = [
    { label: "H.264", supported: caps.hasH264 },
    { label: "HEVC", supported: caps.hasHevc },
    { label: "WebM (VP9/Opus)", supported: caps.hasWebm },
    { label: "AAC", supported: caps.hasAac },
    { label: "MP3", supported: caps.hasMp3 },
  ];

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl max-h-[calc(100vh-2rem)] flex flex-col rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-[var(--shadow-sheet)] overflow-hidden"
      >
        {/* Sheet Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)]/60 shrink-0">
          <div className="flex items-center gap-2.5">
            <Wrench className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
              Settings
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] ui-transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sheet Body */}
        <div className="p-5 space-y-5 flex-1 min-h-0 overflow-y-auto">
          {/* FFmpeg & Tools */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-[12px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                FFmpeg Installation
              </label>
              {settings.ffmpegPath && settings.ffprobeFound ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--success)]">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  ffmpeg + ffprobe verified
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--warning)]">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Not configured
                </span>
              )}
            </div>

            {/* Current Path, Version, Source */}
            <div className="rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-3 space-y-2 text-[12px]">
              <div className="flex items-start justify-between gap-3">
                <span className="text-[var(--text-muted)] shrink-0">Path</span>
                <span
                  className="font-mono text-[11px] text-[var(--text-primary)] text-right break-all"
                  title={settings.ffmpegPath || "None"}
                >
                  {settings.ffmpegPath || "No valid FFmpeg active"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[var(--text-muted)]">Version</span>
                <span className="font-mono text-[11px] text-[var(--text-primary)]">
                  {settings.ffmpegVersion || "—"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[var(--text-muted)]">Source</span>
                <span className="text-[12px] font-medium text-[var(--text-primary)]">
                  {settings.ffmpegSource || "—"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[var(--text-muted)]">LosslessCut</span>
                <span className="text-[11px] text-[var(--text-secondary)]">
                  {settings.losslessCutPath ? "Detected" : "Not found"}
                </span>
              </div>
            </div>

            {ffmpegError && (
              <div className="rounded-lg bg-[var(--danger-soft)] border border-[var(--danger)]/30 px-3 py-2 text-[11.5px] text-[var(--danger)] font-medium">
                {ffmpegError}
              </div>
            )}

            {/* Required Settings Actions */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onDetectAgain}
                className="h-8 px-3 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] flex items-center gap-1.5 ui-transition cursor-pointer"
              >
                <Search className="w-3.5 h-3.5 text-[var(--accent)]" />
                Detect again
              </button>
              <button
                type="button"
                onClick={onChooseManual}
                className="h-8 px-3 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] flex items-center gap-1.5 ui-transition cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Choose manually
              </button>
              <button
                type="button"
                onClick={onReinstallOrUpdate}
                className="h-8 px-3 rounded-lg bg-[var(--accent-soft)] hover:brightness-110 border border-[var(--accent)]/30 text-[12px] font-medium text-[var(--accent)] flex items-center gap-1.5 ui-transition cursor-pointer"
              >
                <DownloadCloud className="w-3.5 h-3.5" />
                Reinstall / Update
              </button>
            </div>

            {/* Encoder Capabilities (disables unsupported options across UI) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  Detected encoder capabilities
                </span>
                <span className="text-[11px] text-[var(--text-muted)]">
                  Unsupported options are disabled automatically
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {encoderSummary.map((enc) => (
                  <span
                    key={enc.label}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-medium border ${
                      enc.supported
                        ? "bg-[var(--success-soft)] border-[var(--success)]/25 text-[var(--success)]"
                        : "bg-[var(--bg-input)] border-[var(--border-hairline)] text-[var(--text-muted)] line-through"
                    }`}
                  >
                    {enc.label}
                  </span>
                ))}
              </div>
            </div>

            {/* Browser-preview Mockup Helpers */}
            {!isTauriRuntime() && (
              <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px]">
                <span className="text-[var(--text-muted)]">Preview test states:</span>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onSimulateNoFfmpeg();
                  }}
                  className="px-2 py-0.5 rounded bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[var(--text-secondary)] cursor-pointer"
                >
                  Preview Setup Screen (no FFmpeg)
                </button>
                <button
                  type="button"
                  onClick={onToggleLimitedEncoders}
                  className={`px-2 py-0.5 rounded border cursor-pointer ${
                    isLimitedEncoders
                      ? "bg-[var(--warning-soft)] border-[var(--warning)]/30 text-[var(--warning)]"
                      : "bg-[var(--bg-surface-elevated)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                  }`}
                >
                  <RefreshCw className="w-3 h-3 inline mr-1" />
                  {isLimitedEncoders
                    ? "Limited build active (no MP3/WebM)"
                    : "Simulate limited FFmpeg build"}
                </button>
              </div>
            )}
          </section>

          {/* ExifTool Installation (Metadata Remover) */}
          <section className="space-y-3 pt-4 border-t border-[var(--border-hairline)]">
            <div className="flex items-center justify-between">
              <label className="text-[12px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                ExifTool Installation (Metadata)
              </label>
              {!inTauri ? (
                <span className="text-[11px] text-[var(--text-muted)]">Desktop only</span>
              ) : exifSetup?.exiftool ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--success)]">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  ExifTool {exifSetup.exiftool.version} verified
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--warning)]">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Not configured (Limited mode)
                </span>
              )}
            </div>

            <div className="rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-3 space-y-2 text-[12px]">
              <div className="flex items-start justify-between gap-3">
                <span className="text-[var(--text-muted)] shrink-0">Path</span>
                <span
                  className="font-mono text-[11px] text-[var(--text-primary)] text-right break-all"
                  title={exifSetup?.exiftool?.path || "None"}
                >
                  {exifSetup?.exiftool?.path || "No valid ExifTool 13.68+ active"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[var(--text-muted)]">Version</span>
                <span className="font-mono text-[11px] text-[var(--text-primary)]">
                  {exifSetup?.exiftool?.version || "—"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[var(--text-muted)]">Source</span>
                <span className="text-[12px] font-medium text-[var(--text-primary)]">
                  {exifSetup?.exiftool?.source || "—"}
                </span>
              </div>
            </div>

            {(exifError || (exifSetup?.rejected && exifSetup.rejected.length > 0 && !exifSetup.exiftool)) && (
              <div className="rounded-lg bg-[var(--danger-soft)] border border-[var(--danger)]/30 px-3 py-2 text-[11.5px] text-[var(--danger)] font-medium">
                {exifError || exifSetup?.rejected.join("; ")}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!inTauri || exifBusy}
                onClick={() => void refreshExifTool()}
                className="h-8 px-3 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-45 border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] flex items-center gap-1.5 ui-transition cursor-pointer"
              >
                <Search className="w-3.5 h-3.5 text-[var(--accent)]" />
                Detect again
              </button>
              <button
                type="button"
                disabled={!inTauri || exifBusy}
                onClick={() => void handleChooseExifTool()}
                className="h-8 px-3 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-45 border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] flex items-center gap-1.5 ui-transition cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Choose manually
              </button>
              <button
                type="button"
                disabled={!inTauri || exifBusy}
                onClick={() => void handleInstallExifTool()}
                className="h-8 px-3 rounded-lg bg-[var(--accent-soft)] hover:brightness-110 disabled:opacity-45 border border-[var(--accent)]/30 text-[12px] font-medium text-[var(--accent)] flex items-center gap-1.5 ui-transition cursor-pointer"
              >
                {exifBusy && exifProgress ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <DownloadCloud className="w-3.5 h-3.5" />
                )}
                {exifProgress ? `Installing: ${exifProgress}` : "Reinstall / Update"}
              </button>
            </div>
          </section>

          {/* Appearance */}
          <section className="space-y-2 pt-4 border-t border-[var(--border-hairline)]">
            <label className="block text-[12px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Appearance
            </label>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
              {themes.map((item) => {
                const Icon = item.icon;
                const active = settings.theme === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => onUpdateSettings({ theme: item.value })}
                    className={`h-8 rounded-lg text-[12px] font-medium flex items-center justify-center gap-1.5 ui-transition cursor-pointer ${
                      active
                        ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {item.label}
                  </button>
                );
              })}
            </div>
            <label className="flex items-center justify-between pt-1 cursor-pointer">
              <span className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                <Sparkles className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                Reduce motion (also respects Windows Reduce Motion)
              </span>
              <input
                type="checkbox"
                checked={settings.reduceMotion}
                onChange={(e) => onUpdateSettings({ reduceMotion: e.target.checked })}
                className="w-4 h-4 accent-[var(--accent)] rounded cursor-pointer"
              />
            </label>
          </section>

          {/* Default Output Location */}
          <section className="space-y-2 pt-4 border-t border-[var(--border-hairline)]">
            <label className="block text-[12px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Default Output Location
            </label>
            <div className="flex items-center gap-2">
              <div className="flex-1 h-9 px-3 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] flex items-center text-[12px] text-[var(--text-secondary)] truncate">
                {settings.defaultOutputDir || "Same folder as source file (recommended)"}
              </div>
              <button
                type="button"
                onClick={onChooseDefaultDir}
                className="h-9 px-3 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] cursor-pointer ui-transition"
              >
                Choose…
              </button>
              {settings.defaultOutputDir && (
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ defaultOutputDir: "" })}
                  className="h-9 px-2.5 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] text-[var(--text-secondary)] cursor-pointer ui-transition"
                  title="Reset to same folder as source"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </section>

          {/* Trim Shortcuts Reference */}
          <section className="space-y-2 pt-4 border-t border-[var(--border-hairline)]">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <Keyboard className="w-3.5 h-3.5" />
              Trim Keyboard Shortcuts
            </div>
            <div className="grid grid-cols-2 gap-2 text-[12px]">
              {[
                ["Space", "Play / Pause"],
                ["I / O", "Set Start / End"],
                ["← / →", "Seek -5s / +5s"],
                ["Shift + ← / →", "Fine seek -1s / +1s"],
              ].map(([keys, desc]) => (
                <div
                  key={keys}
                  className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-[var(--bg-surface-elevated)]/50 border border-[var(--border-hairline)]"
                >
                  <span className="text-[var(--text-secondary)]">{desc}</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-[var(--bg-input)] border border-[var(--border-strong)] font-mono text-[11px] text-[var(--text-primary)]">
                    {keys}
                  </kbd>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Sheet Footer */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)]/40 shrink-0">
          <span className="text-[11px] text-[var(--text-muted)]">
            PureCut by <span className="font-semibold text-[var(--text-secondary)]">D4rk</span> · v0.1.0
          </span>
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-4 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium ui-transition cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
