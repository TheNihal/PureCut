import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Code2,
  Coffee,
  ExternalLink,
  Heart,
  Sparkles,
  Store,
  X,
} from "lucide-react";
import {
  CRYPTO_WALLETS,
  DIST_CHANNEL,
  isNonEmptyUrl,
  SUPPORT_LINKS,
  SUPPORT_WIDGET_CONFIG,
} from "../config/support";
import { isTauriRuntime, openExternalUrl } from "../utils/tauriBridge";

if (import.meta.env.VITE_DIST_CHANNEL !== "msstore") {
  void import("./supportWidget.css");
}

const DISMISS_SESSION_KEY = "purecut.supportWidgetDismissed";

interface CrackerParticleSpec {
  left: string;
  top: string;
  dx: string;
  dy: string;
  rot: string;
  delay: string;
  color: string;
  w: number;
  h: number;
  round?: boolean;
}

const COMPACT_CRACKER_PARTICLES: readonly CrackerParticleSpec[] = [
  { left: "50%", top: "4%", dx: "0px", dy: "-22px", rot: "0deg", delay: "0s", color: "#FFDD00", w: 5, h: 5, round: true },
  { left: "82%", top: "14%", dx: "17px", dy: "-17px", rot: "45deg", delay: "0.06s", color: "#FF5F57", w: 7, h: 3 },
  { left: "96%", top: "48%", dx: "23px", dy: "-1px", rot: "90deg", delay: "0.12s", color: "#38BDF8", w: 5, h: 5, round: true },
  { left: "84%", top: "84%", dx: "17px", dy: "16px", rot: "135deg", delay: "0.04s", color: "#34C77B", w: 7, h: 3 },
  { left: "50%", top: "96%", dx: "0px", dy: "22px", rot: "180deg", delay: "0.16s", color: "#A78BFA", w: 5, h: 5, round: true },
  { left: "16%", top: "84%", dx: "-17px", dy: "16px", rot: "225deg", delay: "0.09s", color: "#FF9F0A", w: 7, h: 3 },
  { left: "4%", top: "50%", dx: "-23px", dy: "0px", rot: "270deg", delay: "0.03s", color: "#34C77B", w: 5, h: 5, round: true },
  { left: "16%", top: "14%", dx: "-17px", dy: "-17px", rot: "315deg", delay: "0.14s", color: "#FFDD00", w: 7, h: 3 },
  { left: "32%", top: "6%", dx: "-10px", dy: "-20px", rot: "-20deg", delay: "0.19s", color: "#38BDF8", w: 4, h: 4, round: true },
  { left: "68%", top: "94%", dx: "10px", dy: "20px", rot: "160deg", delay: "0.22s", color: "#FF5F57", w: 4, h: 4, round: true },
];

const PILL_CRACKER_PARTICLES: readonly CrackerParticleSpec[] = [
  { left: "12%", top: "0%", dx: "-12px", dy: "-19px", rot: "-32deg", delay: "0s", color: "#FFDD00", w: 7, h: 3 },
  { left: "34%", top: "0%", dx: "-4px", dy: "-21px", rot: "-10deg", delay: "0.08s", color: "#FF5F57", w: 5, h: 5, round: true },
  { left: "58%", top: "0%", dx: "5px", dy: "-22px", rot: "18deg", delay: "0.15s", color: "#38BDF8", w: 7, h: 3 },
  { left: "84%", top: "0%", dx: "14px", dy: "-18px", rot: "38deg", delay: "0.05s", color: "#34C77B", w: 5, h: 5, round: true },
  { left: "100%", top: "30%", dx: "21px", dy: "-8px", rot: "70deg", delay: "0.11s", color: "#A78BFA", w: 7, h: 3 },
  { left: "100%", top: "74%", dx: "20px", dy: "11px", rot: "115deg", delay: "0.18s", color: "#FF9F0A", w: 5, h: 5, round: true },
  { left: "82%", top: "100%", dx: "13px", dy: "19px", rot: "145deg", delay: "0.04s", color: "#FFDD00", w: 7, h: 3 },
  { left: "54%", top: "100%", dx: "2px", dy: "21px", rot: "175deg", delay: "0.13s", color: "#34C77B", w: 5, h: 5, round: true },
  { left: "28%", top: "100%", dx: "-8px", dy: "20px", rot: "205deg", delay: "0.21s", color: "#FF5F57", w: 7, h: 3 },
  { left: "0%", top: "68%", dx: "-20px", dy: "10px", rot: "245deg", delay: "0.07s", color: "#38BDF8", w: 5, h: 5, round: true },
  { left: "0%", top: "28%", dx: "-21px", dy: "-9px", rot: "295deg", delay: "0.16s", color: "#A78BFA", w: 7, h: 3 },
];

interface FloatingSupportWidgetProps {
  /** Dock cleanly above Tip/Support inside the sidebar without overlapping footer controls. */
  docked?: boolean;
  /** Icon-only circular button when sidebar is collapsed or hidden. */
  compact?: boolean;
}

const FloatingSupportWidgetInner: React.FC<FloatingSupportWidgetProps> = ({
  docked = false,
  compact = false,
}) => {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(DISMISS_SESSION_KEY) === "true";
    } catch {
      return false;
    }
  });
  const [popupAnchor, setPopupAnchor] = useState<{ left: number; bottom: number }>({
    left: 12,
    bottom: 96,
  });
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const updateAnchor = () => {
      if (!buttonRef.current) return;
      const rect = buttonRef.current.getBoundingClientRect();
      setPopupAnchor({
        left: Math.max(12, Math.min(rect.left, window.innerWidth - 332)),
        bottom: Math.max(16, window.innerHeight - rect.top + 8),
      });
    };

    updateAnchor();

    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        popupRef.current?.contains(target) ||
        buttonRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };

    window.addEventListener("resize", updateAnchor);
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("resize", updateAnchor);
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (dismissed) return null;

  const inTauri = isTauriRuntime();
  const hasTip = isNonEmptyUrl(SUPPORT_LINKS.tipUrl);
  const hasSponsors = isNonEmptyUrl(SUPPORT_LINKS.githubSponsors);
  const hasStore = !inTauri && isNonEmptyUrl(SUPPORT_LINKS.msStoreWeb);
  const hasRepo = !inTauri && isNonEmptyUrl(SUPPORT_LINKS.githubRepo);
  const showCrypto = CRYPTO_WALLETS.length > 0;
  if (!hasTip && !hasSponsors && !showCrypto) return null;

  const handleDismiss = (e: React.MouseEvent) => {
    e.stopPropagation();
    setOpen(false);
    setDismissed(true);
    try {
      sessionStorage.setItem(DISMISS_SESSION_KEY, "true");
    } catch {
      // Ignore storage errors
    }
  };

  const particles = compact ? COMPACT_CRACKER_PARTICLES : PILL_CRACKER_PARTICLES;

  const buttonEl = (
    <div
      className={`support-cracker-host relative inline-flex items-center group ${
        compact ? "" : docked ? "w-full" : ""
      } ${!docked ? "pointer-events-auto" : ""}`}
    >
      {!open && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-visible z-10"
        >
          {particles.map((p, idx) => (
            <span
              key={idx}
              className="support-cracker-particle"
              style={
                {
                  left: p.left,
                  top: p.top,
                  width: `${p.w}px`,
                  height: `${p.h}px`,
                  borderRadius: p.round ? "9999px" : "2px",
                  backgroundColor: p.color,
                  animationDelay: p.delay,
                  "--cr-dx": p.dx,
                  "--cr-dy": p.dy,
                  "--cr-rot": p.rot,
                } as React.CSSProperties
              }
            />
          ))}
        </span>
      )}
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label={SUPPORT_WIDGET_CONFIG.label}
        title={compact ? SUPPORT_WIDGET_CONFIG.label : undefined}
        className={`relative z-20 rounded-full shadow-md border border-black/15 inline-flex items-center justify-center font-bold text-[12.5px] hover:brightness-95 active:scale-[0.98] ui-transition cursor-pointer select-none ${
          compact
            ? "w-10 h-10 p-0"
            : docked
              ? "w-full h-8 pl-3.5 pr-7 gap-2"
              : "h-8 pl-3.5 pr-7 gap-2"
        }`}
        style={{
          backgroundColor: SUPPORT_WIDGET_CONFIG.color,
          color: SUPPORT_WIDGET_CONFIG.textColor,
        }}
      >
        <Coffee className="w-4 h-4 shrink-0 stroke-[2.2]" />
        {!compact && <span className="truncate">{SUPPORT_WIDGET_CONFIG.label}</span>}
      </button>

      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Dismiss support button for this session"
        title="Hide for this session"
        className={`z-30 rounded-full flex items-center justify-center text-black/70 hover:text-black hover:bg-black/15 ui-transition cursor-pointer ${
          compact
            ? "absolute -top-1 -right-1 w-4 h-4 bg-[#FFDD00] border border-black/20 shadow-xs opacity-0 group-hover:opacity-100 focus:opacity-100"
            : "absolute right-1.5 w-5 h-5"
        }`}
      >
        <X className="w-3 h-3 stroke-[2.4]" />
      </button>
    </div>
  );

  const popoverPortal =
    open &&
    typeof document !== "undefined" &&
    createPortal(
      <div
        ref={popupRef}
        role="dialog"
        aria-label={SUPPORT_WIDGET_CONFIG.label}
        style={{
          left: `${popupAnchor.left}px`,
          bottom: `${popupAnchor.bottom}px`,
        }}
        className="fixed z-50 w-[320px] max-w-[calc(100vw-24px)] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-[var(--shadow-sheet)] overflow-hidden flex flex-col"
      >
        <div className="h-9 px-3 shrink-0 flex items-center justify-between gap-2 border-b border-black/10 bg-[#FFDD00] text-black select-none">
          <span className="flex items-center gap-1.5 text-[12px] font-bold truncate">
            <Heart className="w-3.5 h-3.5 shrink-0 fill-black/15" />
            <span>{SUPPORT_WIDGET_CONFIG.label}</span>
          </span>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Close Support PureCut dialog"
            title="Close"
            className="w-6 h-6 rounded-md hover:bg-black/10 flex items-center justify-center ui-transition cursor-pointer"
          >
            <X className="w-3.5 h-3.5 stroke-[2.2]" />
          </button>
        </div>

        <div className="p-3.5 space-y-3">
          <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
            {inTauri
              ? "PureCut is free, local, and open-source with zero uploads and no ads. If it saves you time, you can support its development below."
              : "PureCut Web runs 100% locally in your browser with zero uploads and no ads. If it saves you time, you can support its development below."}
          </p>

          <div className="space-y-1.5">
            {hasTip && (
              <button
                type="button"
                onClick={() => void openExternalUrl(SUPPORT_LINKS.tipUrl)}
                className="w-full h-9 px-3 rounded-xl bg-[#FFDD00] hover:brightness-95 border border-black/15 text-[12.5px] font-bold text-black flex items-center justify-between ui-transition cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <Coffee className="w-4 h-4 stroke-[2.2]" />
                  SupportKori
                </span>
                <ExternalLink className="w-3.5 h-3.5 opacity-75" />
              </button>
            )}

            {hasSponsors && (
              <button
                type="button"
                onClick={() => void openExternalUrl(SUPPORT_LINKS.githubSponsors)}
                className="w-full h-9 px-3 rounded-xl bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12.5px] font-medium text-[var(--text-primary)] flex items-center justify-between ui-transition cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <Heart className="w-3.5 h-3.5 text-[var(--accent)]" />
                  GitHub Sponsors
                </span>
                <ExternalLink className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              </button>
            )}

            {showCrypto && (
              <div className="w-full h-8 px-3 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] text-[11.5px] font-medium text-[var(--text-secondary)] flex items-center gap-2">
                <Sparkles className="w-3.5 h-3.5" />
                Crypto
              </div>
            )}
          </div>

          {(hasStore || hasRepo) && (
            <div className="pt-2.5 border-t border-[var(--border-hairline)] space-y-1.5">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                PureCut Desktop (Windows)
              </div>
              {hasStore && (
                <button
                  type="button"
                  onClick={() => void openExternalUrl(SUPPORT_LINKS.msStoreWeb)}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-[var(--bg-input)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[11.5px] text-[var(--text-primary)] ui-transition cursor-pointer"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Store className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span className="truncate">
                      Microsoft Store · <span className="text-[var(--text-muted)]">7-day free trial · $3.99</span>
                    </span>
                  </span>
                  <ExternalLink className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                </button>
              )}
              {hasRepo && (
                <button
                  type="button"
                  onClick={() => void openExternalUrl(SUPPORT_LINKS.githubRepo)}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] ui-transition cursor-pointer"
                >
                  <span className="flex items-center gap-1.5">
                    <Code2 className="w-3.5 h-3.5" />
                    GitHub Free Open-Source
                  </span>
                  <ExternalLink className="w-3 h-3 text-[var(--text-muted)]" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>,
      document.body,
    );

  if (docked) {
    return (
      <div
        data-testid="floating-support-widget"
        className={compact ? "flex justify-center" : "w-full"}
      >
        {buttonEl}
        {popoverPortal}
      </div>
    );
  }

  return (
    <div
      data-testid="floating-support-widget"
      className="fixed left-3 bottom-3 z-40 pointer-events-none"
    >
      {buttonEl}
      {popoverPortal}
    </div>
  );
};

export const FloatingSupportWidget: React.FC<FloatingSupportWidgetProps> = (
  props,
) => {
  if (DIST_CHANNEL !== "github" || !SUPPORT_WIDGET_CONFIG.enabled) {
    return null;
  }
  return <FloatingSupportWidgetInner {...props} />;
};
