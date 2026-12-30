import React from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Combine,
  Eraser,
  FolderCog,
  Heart,
  Images,
  Scissors,
  Settings,
  Wrench,
} from "lucide-react";
import { DIST_CHANNEL } from "../config/support";
import { AppSettings, NavTab } from "../types/video";
import { FloatingSupportWidget } from "./FloatingSupportWidget";
import { PureCutLogo, PureCutWordmark } from "./PureCutLogo";

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  settings: AppSettings;
  onOpenSettings: () => void;
  onOpenSupport?: () => void;
  convertCount: number;
  joinCount: number;
  hasTrimVideo: boolean;
  hasToolsVideo: boolean;
  imageUtilityCount?: number;
  collapsed: boolean;
  setupActive: boolean;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  settings,
  onOpenSettings,
  onOpenSupport,
  convertCount,
  joinCount,
  hasTrimVideo,
  hasToolsVideo,
  imageUtilityCount = 0,
  collapsed,
  setupActive,
}) => {
  const navItems: Array<{
    id: NavTab;
    label: string;
    subtitle: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: string;
  }> = [
    {
      id: "trim",
      label: "Trim",
      subtitle: "Lossless cut & scrub",
      icon: Scissors,
      badge: hasTrimVideo ? "1" : undefined,
    },
    {
      id: "convert",
      label: "Convert",
      subtitle: "Remux or re-encode",
      icon: ArrowLeftRight,
      badge: convertCount > 0 ? String(convertCount) : undefined,
    },
    {
      id: "join",
      label: "Join",
      subtitle: "Merge multiple clips",
      icon: Combine,
      badge: joinCount > 0 ? String(joinCount) : undefined,
    },
    {
      id: "tools",
      label: "Video Utility",
      subtitle: "Compress, Crop & GIF",
      icon: Wrench,
      badge: hasToolsVideo ? "1" : undefined,
    },
    {
      id: "image-utility",
      label: "Image Utility",
      subtitle: "Crop, ID & Sheet",
      icon: Images,
      badge: imageUtilityCount > 0 ? String(imageUtilityCount) : undefined,
    },
    {
      id: "metadata",
      label: "Metadata Remover",
      subtitle: "Light / Deep clean, batch",
      icon: Eraser,
    },
  ];

  const engineOk = Boolean(settings.ffmpegPath && settings.ffprobeFound);

  return (
    <aside
      className={`shrink-0 flex flex-col justify-between border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)] backdrop-blur-2xl select-none ui-transition ${
        collapsed ? "w-14 p-2 items-center" : "w-52 p-3"
      }`}
    >
      <div className={`space-y-4 ${collapsed ? "w-full flex flex-col items-center" : ""}`}>
        {/* App Brand Header */}
        <div
          className={`flex items-center ${
            collapsed ? "justify-center py-1" : "px-1.5 pt-1 pb-1"
          }`}
          title="PureCut by D4rk — Lossless FFmpeg Utility"
        >
          {collapsed ? (
            <PureCutLogo className="w-8 h-8 rounded-xl shadow-xs shrink-0" />
          ) : (
            <PureCutWordmark className="h-9 w-auto max-w-full" />
          )}
        </div>

        {/* Workspace Navigation */}
        <div className={collapsed ? "w-full space-y-1.5" : "space-y-1"}>
          {!collapsed && (
            <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Tools
            </div>
          )}
          <nav className="space-y-1" aria-label="Primary tools">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = !setupActive && activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={setupActive}
                  onClick={() => onSelectTab(item.id)}
                  title={collapsed ? `${item.label} — ${item.subtitle}` : undefined}
                  aria-label={item.label}
                  className={`relative w-full flex items-center rounded-xl text-left ui-transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                    collapsed ? "justify-center h-10 px-0" : "justify-between px-2.5 py-2"
                  } ${
                    active
                      ? "bg-[var(--accent-soft)] text-[var(--text-primary)] ring-1 ring-[var(--accent)]/35 shadow-xs"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <div className={`flex items-center ${collapsed ? "justify-center" : "gap-2.5 min-w-0"}`}>
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        active ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                      }`}
                    />
                    {!collapsed && (
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium leading-tight">
                          {item.label}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)] leading-tight mt-0.5">
                          {item.subtitle}
                        </div>
                      </div>
                    )}
                  </div>
                  {!collapsed && item.badge && (
                    <span
                      className={`tabular-nums text-[11px] font-medium px-1.5 py-0.5 rounded-full ${
                        active
                          ? "bg-[var(--accent)] text-white"
                          : "bg-[var(--bg-surface-elevated)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                  {collapsed && item.badge && (
                    <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[var(--accent)]" />
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </div>

      {/* Bottom Status & Settings */}
      <div
        className={`pt-3 border-t border-[var(--border-hairline)] ${
          collapsed ? "w-full flex flex-col items-center gap-2" : "space-y-2"
        }`}
      >
        {collapsed ? (
          <button
            type="button"
            onClick={onOpenSettings}
            title={
              engineOk
                ? `FFmpeg Ready (${settings.ffmpegVersion || "verified"})`
                : "FFmpeg Missing — Click for Settings"
            }
            className="w-10 h-8 rounded-xl bg-[var(--bg-surface)]/70 border border-[var(--border-hairline)] flex items-center justify-center cursor-pointer"
          >
            {engineOk ? (
              <CheckCircle2 className="w-4 h-4 text-[var(--success)]" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-[var(--warning)]" />
            )}
          </button>
        ) : (
          <div className="px-2.5 py-2 rounded-xl bg-[var(--bg-surface)]/70 border border-[var(--border-hairline)] space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                FFmpeg
              </span>
              {engineOk ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--success)]">
                  <CheckCircle2 className="w-3 h-3" />
                  Ready
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--warning)]">
                  <AlertTriangle className="w-3 h-3" />
                  Missing
                </span>
              )}
            </div>
            <div
              className="text-[11px] text-[var(--text-muted)] truncate"
              title={settings.ffmpegPath || "Not configured"}
            >
              {settings.ffmpegPath
                ? settings.ffmpegVersion || settings.ffmpegPath.split(/[\\/]/).pop()
                : "Setup required"}
            </div>
          </div>
        )}

        {DIST_CHANNEL === "github" && (
          <FloatingSupportWidget docked compact={collapsed} />
        )}

        {DIST_CHANNEL === "github" && !collapsed && onOpenSupport && (
          <button
            type="button"
            onClick={onOpenSupport}
            className="w-full px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] flex items-center gap-1.5 ui-transition cursor-pointer"
          >
            <Heart className="w-3 h-3 text-[var(--accent)] shrink-0" />
            <span className="truncate">Tip / Support PureCut</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          title={collapsed ? "Settings & Paths" : undefined}
          aria-label="Settings & Paths"
          className={`flex items-center rounded-xl text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] ui-transition cursor-pointer ${
            collapsed ? "w-10 h-10 justify-center" : "w-full justify-between px-2.5 py-2"
          }`}
        >
          {collapsed ? (
            <Settings className="w-4 h-4" />
          ) : (
            <>
              <span className="flex items-center gap-2">
                <Settings className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                Settings
              </span>
              <FolderCog className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            </>
          )}
        </button>
      </div>
    </aside>
  );
};
