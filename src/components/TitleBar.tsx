import React from "react";
import {
  ArrowLeftRight,
  Combine,
  DownloadCloud,
  Eraser,
  ExternalLink,
  FolderOpen,
  Images,
  Loader2,
  Maximize2,
  Minus,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Redo2,
  RotateCw,
  Scissors,
  Settings,
  Sun,
  Terminal,
  Undo2,
  Wrench,
  X,
} from "lucide-react";
import { DIST_CHANNEL } from "../config/support";
import { NavTab, ThemeMode } from "../types/video";
import { StoreLicenseStatus } from "../utils/tauriBridge";
import { AppUpdateState } from "../utils/updater";

interface TitleBarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  subtitle: string;
  theme: ThemeMode;
  onCycleTheme: () => void;
  showLosslessCut: boolean;
  onOpenLosslessCut: () => void;
  onOpenSettings: () => void;
  logOpen: boolean;
  logCount: number;
  onToggleLog: () => void;
  outputDir: string;
  onChooseOutputDir: () => void;
  showSidebarToggle: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  showInspectorToggle: boolean;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  updateState?: AppUpdateState;
  onUpdateAction?: () => void;
  storeLicense?: StoreLicenseStatus | null;
  onPurchaseStore?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
}

const TAB_TITLES: Record<NavTab, string> = {
  trim: "Trim Video",
  convert: "Convert & Remux",
  join: "Join Clips",
  tools: "Video Utility",
  "image-utility": "Image Utility",
  metadata: "Metadata Remover",
};

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  activeTab,
  onSelectTab,
  subtitle,
  theme,
  onCycleTheme,
  showLosslessCut,
  onOpenLosslessCut,
  onOpenSettings,
  logOpen,
  logCount,
  onToggleLog,
  outputDir,
  onChooseOutputDir,
  showSidebarToggle,
  sidebarOpen,
  onToggleSidebar,
  showInspectorToggle,
  inspectorOpen,
  onToggleInspector,
  updateState,
  onUpdateAction,
  storeLicense,
  onPurchaseStore,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
}) => {
  const handleWindowAction = async (action: "close" | "minimize" | "maximize") => {
    if (!isTauriRuntime()) return;
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      if (action === "close") await win.close();
      else if (action === "minimize") await win.minimize();
      else await win.toggleMaximize();
    } catch {
      // Ignore outside Tauri runtime
    }
  };

  const ThemeIcon = theme === "dark" ? Moon : theme === "light" ? Sun : Monitor;
  const themeLabel =
    theme === "dark" ? "Dark" : theme === "light" ? "Light" : "System";

  return (
    <header
      data-tauri-drag-region
      onDoubleClick={() => void handleWindowAction("maximize")}
      className="h-11 shrink-0 flex items-center justify-between px-3.5 border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] backdrop-blur-2xl select-none"
    >
      {/* Left: macOS-style traffic-light controls + active screen title */}
      <div className="flex items-center gap-3.5 min-w-0">
        <div
          className="group flex items-center gap-2 py-1 pr-1 shrink-0"
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            aria-label="Close window"
            title="Close"
            onClick={() => void handleWindowAction("close")}
            className="w-3 h-3 rounded-full bg-[#FF5F57] border border-black/15 flex items-center justify-center text-black/75 hover:brightness-95 active:scale-95 ui-transition cursor-pointer"
          >
            <X className="w-2 h-2 opacity-0 group-hover:opacity-100 stroke-[2.6]" />
          </button>
          <button
            type="button"
            aria-label="Minimize window"
            title="Minimize"
            onClick={() => void handleWindowAction("minimize")}
            className="w-3 h-3 rounded-full bg-[#FEBC2E] border border-black/15 flex items-center justify-center text-black/75 hover:brightness-95 active:scale-95 ui-transition cursor-pointer"
          >
            <Minus className="w-2 h-2 opacity-0 group-hover:opacity-100 stroke-[2.6]" />
          </button>
          <button
            type="button"
            aria-label="Maximize or restore window"
            title="Maximize / Restore"
            onClick={() => void handleWindowAction("maximize")}
            className="w-3 h-3 rounded-full bg-[#28C840] border border-black/15 flex items-center justify-center text-black/75 hover:brightness-95 active:scale-95 ui-transition cursor-pointer"
          >
            <Maximize2 className="w-1.5 h-1.5 opacity-0 group-hover:opacity-100 stroke-[2.6]" />
          </button>
        </div>

        {showSidebarToggle && (
          <div
            className="flex items-center gap-1.5 shrink-0"
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={onToggleSidebar}
              aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
              title={`${sidebarOpen ? "Hide" : "Show"} Sidebar (Ctrl+B)`}
              className={`h-7 px-2 rounded-lg text-[12px] font-medium border flex items-center gap-1.5 ui-transition cursor-pointer ${
                !sidebarOpen
                  ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/30"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] border-[var(--border-hairline)]"
              }`}
            >
              {sidebarOpen ? (
                <PanelLeftClose className="w-3.5 h-3.5" />
              ) : (
                <PanelLeftOpen className="w-3.5 h-3.5" />
              )}
            </button>

            {!sidebarOpen && (
              <div className="flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                {(
                  [
                    { id: "trim", label: "Trim", icon: Scissors },
                    { id: "convert", label: "Convert", icon: ArrowLeftRight },
                    { id: "join", label: "Join", icon: Combine },
                    { id: "tools", label: "Video", icon: Wrench },
                    { id: "image-utility", label: "Images", icon: Images },
                    { id: "metadata", label: "Metadata", icon: Eraser },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelectTab(item.id)}
                      className={`h-6 px-2 rounded-md text-[11.5px] font-medium flex items-center gap-1 ui-transition cursor-pointer ${
                        isActive
                          ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Icon
                        className={`w-3 h-3 ${
                          isActive ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                        }`}
                      />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div data-tauri-drag-region className="flex items-baseline gap-2 min-w-0">
          <h1
            data-tauri-drag-region
            className="text-[13px] font-semibold tracking-tight text-[var(--text-primary)] whitespace-nowrap"
          >
            {TAB_TITLES[activeTab]}
          </h1>
          <span
            data-tauri-drag-region
            className={`text-[12px] text-[var(--text-muted)] truncate ${
              !sidebarOpen ? "hidden xl:inline" : "hidden md:inline"
            }`}
          >
            {subtitle}
          </span>
        </div>
      </div>

      {/* Right: Unified toolbar actions */}
      <div
        className="flex items-center gap-1.5 shrink-0"
        onMouseDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {DIST_CHANNEL === "msstore" &&
          onPurchaseStore &&
          storeLicense &&
          (storeLicense.status === "trial" || storeLicense.status === "expired") && (
            <button
              type="button"
              onClick={onPurchaseStore}
              title={
                storeLicense.status === "expired"
                  ? "Your free trial has ended — buy PureCut on Microsoft Store"
                  : "Buy the full version on Microsoft Store"
              }
              className={`h-7 px-2.5 rounded-lg text-[11.5px] font-semibold border flex items-center gap-1.5 ui-transition cursor-pointer ${
                storeLicense.status === "expired"
                  ? "bg-[var(--danger-soft)] text-[var(--danger)] border-[var(--danger)]/35 hover:brightness-110"
                  : "bg-[var(--warning-soft)] text-[var(--warning)] border-[var(--warning)]/35 hover:brightness-110"
              }`}
            >
              <span>
                {storeLicense.status === "expired"
                  ? "Trial Ended · Buy"
                  : storeLicense.daysRemaining !== null
                    ? `Trial (${storeLicense.daysRemaining}d left) · Buy`
                    : "Free Trial · Buy"}
              </span>
            </button>
          )}
        {DIST_CHANNEL === "github" &&
          updateState &&
          onUpdateAction &&
          (updateState.status === "available" ||
            updateState.status === "downloading" ||
            updateState.status === "waiting_for_job" ||
            updateState.status === "ready") && (
            <button
              type="button"
              onClick={onUpdateAction}
              disabled={updateState.status === "downloading"}
              title={
                updateState.isPortable
                  ? `Open GitHub Releases for PureCut v${updateState.availableVersion}`
                  : updateState.status === "waiting_for_job"
                    ? "Update downloaded — waiting for active job to finish before restarting"
                    : updateState.status === "ready"
                      ? `Restart PureCut to finish installing v${updateState.availableVersion}`
                      : `Download and install PureCut v${updateState.availableVersion}`
              }
              className={`h-7 px-2.5 rounded-lg text-[11.5px] font-semibold border flex items-center gap-1.5 ui-transition cursor-pointer disabled:cursor-default ${
                updateState.status === "ready"
                  ? "bg-[var(--success)]/15 text-[var(--success)] border-[var(--success)]/35 hover:brightness-110"
                  : updateState.status === "waiting_for_job"
                    ? "bg-[var(--warning-soft)] text-[var(--warning)] border-[var(--warning)]/35"
                    : "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/35 hover:brightness-110"
              }`}
            >
              {updateState.status === "downloading" ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span className="tabular-nums">
                    Downloading{" "}
                    {updateState.downloadPercent !== null
                      ? `${updateState.downloadPercent}%`
                      : "…"}
                  </span>
                </>
              ) : updateState.status === "waiting_for_job" ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Finishing job…</span>
                </>
              ) : updateState.status === "ready" ? (
                <>
                  <RotateCw className="w-3.5 h-3.5" />
                  <span>Restart to apply v{updateState.availableVersion}</span>
                </>
              ) : (
                <>
                  <DownloadCloud className="w-3.5 h-3.5" />
                  <span>Update v{updateState.availableVersion}</span>
                </>
              )}
            </button>
          )}

        {activeTab === "trim" && showLosslessCut && (
          <button
            type="button"
            onClick={onOpenLosslessCut}
            className="h-7 px-2.5 rounded-lg text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] flex items-center gap-1.5 ui-transition cursor-pointer"
            title="Open current video in LosslessCut"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">Open in LosslessCut</span>
          </button>
        )}

        {onUndo && onRedo && (
          <div className="flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              aria-label="Undo"
              title="Undo (Ctrl+Z)"
              className="w-6 h-6 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-not-allowed ui-transition cursor-pointer"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              aria-label="Redo"
              title="Redo (Ctrl+Y / Ctrl+Shift+Z)"
              className="w-6 h-6 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-not-allowed ui-transition cursor-pointer"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={onChooseOutputDir}
          className="h-7 px-2.5 rounded-lg text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] flex items-center gap-1.5 ui-transition cursor-pointer max-w-[165px]"
          title={outputDir ? `Saving to: ${outputDir}` : "Saving to same folder as source"}
        >
          <FolderOpen className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" />
          <span className="truncate">
            {outputDir ? outputDir.split(/[\\/]/).pop() || outputDir : "Same as source"}
          </span>
        </button>

        <button
          type="button"
          onClick={onToggleLog}
          className={`h-7 px-2.5 rounded-lg text-[12px] font-medium border flex items-center gap-1.5 ui-transition cursor-pointer ${
            logOpen
              ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/30"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] border-[var(--border-hairline)]"
          }`}
          title="Toggle FFmpeg Log Drawer"
        >
          <Terminal className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Log</span>
          <span className="tabular-nums text-[11px] px-1.5 rounded-full bg-black/10 dark:bg-white/10">
            {logCount}
          </span>
        </button>

        <button
          type="button"
          onClick={onCycleTheme}
          className="h-7 px-2 rounded-lg text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] flex items-center gap-1.5 ui-transition cursor-pointer"
          title={`Appearance: ${themeLabel} (click to switch)`}
        >
          <ThemeIcon className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">{themeLabel}</span>
        </button>

        {showInspectorToggle && (
          <button
            type="button"
            onClick={onToggleInspector}
            aria-label={inspectorOpen ? "Hide inspector" : "Show inspector"}
            title={`${inspectorOpen ? "Hide" : "Show"} Inspector (Ctrl+I)`}
            className={`h-7 px-2 rounded-lg text-[12px] font-medium border flex items-center gap-1.5 ui-transition cursor-pointer ${
              inspectorOpen
                ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/30"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] border-[var(--border-hairline)]"
            }`}
          >
            {inspectorOpen ? (
              <PanelRightClose className="w-3.5 h-3.5" />
            ) : (
              <PanelRightOpen className="w-3.5 h-3.5" />
            )}
            <span className="hidden xl:inline">Inspector</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Settings"
          title="Settings"
          className="w-7 h-7 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] flex items-center justify-center ui-transition cursor-pointer"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
};
