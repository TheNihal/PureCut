import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Coffee, ExternalLink, X } from "lucide-react";
import {
  DIST_CHANNEL,
  isNonEmptyUrl,
  SUPPORT_LINKS,
  SUPPORT_WIDGET_CONFIG,
} from "../config/support";
import { openExternalUrl } from "../utils/tauriBridge";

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
  const [popupAnchor, setPopupAnchor] = useState<{ left: number; bottom: number }>({
    left: 12,
    bottom: 96,
  });
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);

  const iframeSrc = useMemo(() => {
    if (!isNonEmptyUrl(SUPPORT_LINKS.supportKoriWidgetUrl)) {
      return "";
    }
    const parentUrl =
      typeof window !== "undefined" ? window.location.origin + window.location.pathname : "";
    return `${SUPPORT_LINKS.supportKoriWidgetUrl}?parent=${encodeURIComponent(parentUrl)}`;
  }, []);

  useEffect(() => {
    if (!open) return;

    const updateAnchor = () => {
      if (!buttonRef.current) return;
      const rect = buttonRef.current.getBoundingClientRect();
      setPopupAnchor({
        left: Math.max(12, rect.left),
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

    const onMessage = (e: MessageEvent) => {
      if (e.data === "close-sk-widget") {
        setOpen(false);
      }
    };

    window.addEventListener("resize", updateAnchor);
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("resize", updateAnchor);
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("message", onMessage);
    };
  }, [open]);

  if (!iframeSrc) return null;

  const particles = compact ? COMPACT_CRACKER_PARTICLES : PILL_CRACKER_PARTICLES;

  const buttonEl = (
    <div
      className={`support-cracker-host relative inline-flex ${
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
              ? "w-full h-8 px-3.5 gap-2"
              : "h-8 px-3.5 gap-2"
        }`}
        style={{
          backgroundColor: SUPPORT_WIDGET_CONFIG.color,
          color: SUPPORT_WIDGET_CONFIG.textColor,
        }}
      >
        <Coffee className="w-4 h-4 shrink-0 stroke-[2.2]" />
        {!compact && <span className="truncate">{SUPPORT_WIDGET_CONFIG.label}</span>}
      </button>
    </div>
  );

  const iframePortal =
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
        className="fixed z-50 w-[350px] max-w-[calc(100vw-24px)] h-[min(550px,calc(100vh-140px))] rounded-2xl bg-white dark:bg-[#1e1f24] border border-black/15 dark:border-white/15 shadow-2xl overflow-hidden flex flex-col"
      >
        <div className="h-8 px-2.5 shrink-0 flex items-center justify-between gap-2 border-b border-black/10 bg-[#FFDD00] text-black select-none">
          <span className="flex items-center gap-1.5 text-[11.5px] font-bold truncate">
            <Coffee className="w-3.5 h-3.5 shrink-0" />
            <span>{SUPPORT_WIDGET_CONFIG.label}</span>
          </span>
          <div className="flex items-center gap-1 shrink-0">
            {isNonEmptyUrl(SUPPORT_LINKS.tipUrl) && (
              <button
                type="button"
                onClick={() => void openExternalUrl(SUPPORT_LINKS.tipUrl)}
                title="Open SupportKori in browser"
                className="h-6 px-1.5 rounded-md text-[10.5px] font-semibold hover:bg-black/10 inline-flex items-center gap-1 ui-transition cursor-pointer"
              >
                <span>Browser</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close Support PureCut widget"
              title="Close"
              className="w-6 h-6 rounded-md hover:bg-black/10 flex items-center justify-center ui-transition cursor-pointer"
            >
              <X className="w-3.5 h-3.5 stroke-[2.2]" />
            </button>
          </div>
        </div>
        <iframe
          src={iframeSrc}
          title={SUPPORT_WIDGET_CONFIG.label}
          className="w-full flex-1 border-0 bg-white"
        />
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
        {iframePortal}
      </div>
    );
  }

  return (
    <div
      data-testid="floating-support-widget"
      className="fixed left-3 bottom-3 z-40 pointer-events-none"
    >
      {buttonEl}
      {iframePortal}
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
