import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Cpu,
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
import { DIST_CHANNEL } from "../config/support";
import { APP_VERSION } from "../config/version";
import { AppSettings, ThemeMode } from "../types/video";
import {
  detectHwEncoders,
  HW_ACCEL_OPTIONS,
  HwAccelMode,
  resolveH264Encoder,
} from "../utils/hwAccel";
import { getEncoderCapabilities } from "../utils/media";
import { AppUpdateState, formatLastUpdateCheck } from "../utils/updater";
import {
  isTauriRuntime,
  MetadataSetupPayload,
  pickExifToolExeDialog,
  StoreLicenseStatus,
  tauriMetadataInstall,
  tauriMetadataLocate,
  tauriMetadataSetup,
} from "../utils/tauriBridge";
import { SupportCard } from "./SupportCard";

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
  focusSection?: "support" | null;
  updateState?: AppUpdateState;
  onManualUpdateCheck?: () => void;
  onApplyUpdate?: () => void;
  storeLicense?: StoreLicenseStatus | null;
  onPurchaseStore?: () => void;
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
  focusSection,
  updateState,
  onManualUpdateCheck,
  onApplyUpdate,
  storeLicense,
  onPurchaseStore,
}) => {
  const supportSectionRef = useRef<HTMLElement | null>(null);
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
    if (open && focusSection === "support") {
      requestAnimationFrame(() => {
        supportSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }
  }, [open, focusSection]);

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
  const hwAvail = detectHwEncoders(settings.encoders);
  const hwMode: HwAccelMode = settings.hwAccelMode ?? "auto";
  const resolvedHw = resolveH264Encoder(settings.encoders, hwMode);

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

            {/* Hardware Acceleration Mode */}
            <div className="space-y-1.5 pt-2 border-t border-[var(--border-hairline)]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--text-secondary)] inline-flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5 text-[var(--accent)]" />
                  Hardware Encoding Acceleration
                </span>
                <span className="text-[11px] font-mono text-[var(--text-muted)] truncate">
                  {inTauri
                    ? `${resolvedHw.encoder}${resolvedHw.isHardware ? " (GPU)" : " (CPU)"}`
                    : "Desktop GPU preference"}
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                {HW_ACCEL_OPTIONS.map((opt) => {
                  const unavailable =
                    inTauri &&
                    (opt.id === "nvenc" || opt.id === "qsv" || opt.id === "amf") &&
                    !hwAvail[opt.id].h264;
                  const active = hwMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={unavailable}
                      title={
                        unavailable
                          ? `${opt.label} not found in active FFmpeg build`
                          : opt.label
                      }
                      onClick={() => onUpdateSettings({ hwAccelMode: opt.id })}
                      className={`h-7 rounded-lg text-[11px] font-medium ui-transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed whitespace-nowrap shrink-0 ${
                        active
                          ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.shortLabel}
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-[var(--text-muted)] leading-snug">
                {inTauri
                  ? "Auto prioritizes NVENC → QSV → AMF and retries safely on software libx264 if a GPU encoder fails."
                  : "In browser mode exports run locally on CPU WebAssembly. This preference applies on PureCut Desktop."}
              </p>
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
                Reduce motion (also respects OS setting)
              </span>
              <input
                type="checkbox"
                checked={settings.reduceMotion}
                onChange={(e) => onUpdateSettings({ reduceMotion: e.target.checked })}
                className="w-4 h-4 accent-[var(--accent)] rounded cursor-pointer"
              />
            </label>
            <label className="flex items-center justify-between pt-1 cursor-pointer">
              <span className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                <Bell className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                Notify when queue finishes
              </span>
              <input
                type="checkbox"
                checked={settings.notifyOnQueueComplete !== false}
                onChange={(e) =>
                  onUpdateSettings({ notifyOnQueueComplete: e.target.checked })
                }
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

          {/* App Updates (GitHub desktop builds only; Microsoft Store updates via Store client) */}
          {DIST_CHANNEL === "github" && inTauri && updateState && (
            <section className="space-y-3 pt-4 border-t border-[var(--border-hairline)]">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-[12px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    App Updates
                  </h3>
                  <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                    Current: v{updateState.currentVersion} ·{" "}
                    {updateState.isPortable ? "Portable build" : "Installed"} ·{" "}
                    Last checked: {formatLastUpdateCheck(settings.lastUpdateCheckMs)}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {onManualUpdateCheck && (
                    <button
                      type="button"
                      disabled={
                        updateState.status === "checking" ||
                        updateState.status === "downloading"
                      }
                      onClick={onManualUpdateCheck}
                      className="h-8 px-3 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ui-transition"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${
                          updateState.status === "checking" ? "animate-spin" : ""
                        }`}
                      />
                      {updateState.status === "checking" ? "Checking…" : "Check Now"}
                    </button>
                  )}
                  {onApplyUpdate &&
                    (updateState.status === "available" ||
                      updateState.status === "ready" ||
                      updateState.status === "waiting_for_job") && (
                      <button
                        type="button"
                        onClick={onApplyUpdate}
                        className="h-8 px-3 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer ui-transition"
                      >
                        <DownloadCloud className="w-3.5 h-3.5" />
                        {updateState.isPortable || !updateState.pubkeyConfigured
                          ? `Download v${updateState.availableVersion}`
                          : updateState.status === "ready"
                            ? `Restart & Apply v${updateState.availableVersion}`
                            : `Update to v${updateState.availableVersion}`}
                      </button>
                    )}
                </div>
              </div>

              {updateState.status === "up_to_date" && (
                <div className="px-3 py-2 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] text-[12px] text-[var(--success)] flex items-center gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>You are on the latest version (v{updateState.currentVersion}).</span>
                </div>
              )}

              {updateState.status === "downloading" && (
                <div className="px-3 py-2 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent)]/30 text-[12px] text-[var(--text-primary)] flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)] shrink-0" />
                  <span>
                    Downloading signed update v{updateState.availableVersion}…{" "}
                    {updateState.downloadPercent !== null
                      ? `${updateState.downloadPercent}%`
                      : ""}
                  </span>
                </div>
              )}

              {updateState.status === "waiting_for_job" && (
                <div className="px-3 py-2 rounded-lg bg-[var(--warning-soft)] border border-[var(--warning)]/30 text-[12px] text-[var(--text-primary)]">
                  Update v{updateState.availableVersion} is ready and will install automatically once the active job finishes.
                </div>
              )}

              {updateState.status === "error" && updateState.error && (
                <div className="px-3 py-2 rounded-lg bg-[var(--warning-soft)] border border-[var(--warning)]/30 text-[12px] text-[var(--text-primary)]">
                  Update check error: {updateState.error}
                </div>
              )}

              <label className="flex items-center justify-between p-3 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] cursor-pointer">
                <div>
                  <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                    Check for updates daily
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Checks GitHub Releases every 24 hours without blocking startup
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.autoCheckUpdates !== false}
                  onChange={(e) =>
                    onUpdateSettings({ autoCheckUpdates: e.target.checked })
                  }
                  className="accent-[var(--accent)] w-4 h-4 cursor-pointer"
                />
              </label>

              {!updateState.isPortable && (
                <label className="flex items-center justify-between p-3 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] cursor-pointer">
                  <div>
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      Automatically download updates in background
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Verifies signature in background; never interrupts active FFmpeg or metadata jobs
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(settings.autoDownloadUpdates)}
                    onChange={(e) =>
                      onUpdateSettings({ autoDownloadUpdates: e.target.checked })
                    }
                    className="accent-[var(--accent)] w-4 h-4 cursor-pointer"
                  />
                </label>
              )}
            </section>
          )}

          {/* Support & About */}
          <section
            ref={supportSectionRef}
            className="space-y-2 pt-4 border-t border-[var(--border-hairline)]"
          >
            <SupportCard
              storeLicense={storeLicense}
              onPurchaseStore={onPurchaseStore}
            />
          </section>
        </div>

        {/* Sheet Footer */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)]/40 shrink-0">
          <span className="text-[11px] text-[var(--text-muted)]">
            PureCut by <span className="font-semibold text-[var(--text-secondary)]">D4rk</span> · v{updateState?.currentVersion ?? APP_VERSION}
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
