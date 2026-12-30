import React from "react";
import { Coffee, ExternalLink, Heart, Sparkles, Star } from "lucide-react";
import {
  CRYPTO_WALLETS,
  DIST_CHANNEL,
  isNonEmptyUrl,
  SUPPORT_LINKS,
} from "../config/support";
import { isTauriRuntime, openExternalUrl, StoreLicenseStatus } from "../utils/tauriBridge";

interface SupportCardProps {
  storeLicense?: StoreLicenseStatus | null;
  onPurchaseStore?: () => void;
}

export const SupportCard: React.FC<SupportCardProps> = ({
  storeLicense,
  onPurchaseStore,
}) => {
  if (DIST_CHANNEL === "msstore") {
    const isTrialOrExpired =
      storeLicense?.status === "trial" || storeLicense?.status === "expired";
    const canReview =
      isNonEmptyUrl(SUPPORT_LINKS.msStoreReview) &&
      SUPPORT_LINKS.msStoreReview.startsWith("ms-windows-store://review/?ProductId=");

    return (
      <div className="rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-3.5 space-y-2.5">
        <div className="flex items-center gap-2">
          <Heart className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">
            {storeLicense?.status === "expired"
              ? "Free Trial Ended"
              : storeLicense?.status === "trial"
                ? `Free Trial Active${
                    storeLicense.daysRemaining !== null
                      ? ` (${storeLicense.daysRemaining}d left)`
                      : ""
                  }`
                : "Thank you for supporting PureCut!"}
          </h3>
        </div>
        <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
          {isTrialOrExpired
            ? "Purchase the full version on Microsoft Store to keep PureCut unlocked with automatic Store updates."
            : "Your Microsoft Store purchase keeps PureCut fast, local, and ad-free."}
        </p>
        <div className="pt-0.5 flex flex-wrap items-center gap-2">
          {isTrialOrExpired && onPurchaseStore && (
            <button
              type="button"
              onClick={onPurchaseStore}
              className="h-8 px-3 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-semibold inline-flex items-center gap-1.5 ui-transition cursor-pointer"
            >
              Buy Full Version
            </button>
          )}
          {canReview && (
            <button
              type="button"
              onClick={() => void openExternalUrl(SUPPORT_LINKS.msStoreReview)}
              className="h-8 px-3 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 ui-transition cursor-pointer"
            >
              <Star className="w-3.5 h-3.5 text-[var(--warning)]" />
              Rate on Microsoft Store
            </button>
          )}
        </div>
      </div>
    );
  }

  const hasTip = isNonEmptyUrl(SUPPORT_LINKS.tipUrl);
  const hasSponsors = isNonEmptyUrl(SUPPORT_LINKS.githubSponsors);
  const showCrypto = CRYPTO_WALLETS.length > 0;
  if (!hasTip && !hasSponsors && !showCrypto) return null;

  return (
    <div className="rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] p-3.5 space-y-2.5">
      <div className="flex items-center gap-2">
        <Heart className="w-4 h-4 text-[var(--accent)] shrink-0" />
        <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">
          Support PureCut
        </h3>
      </div>
      <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
        PureCut is free, local, and open-source. If it saves you time, consider
        supporting its development.
      </p>
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {hasTip && (
          <button
            type="button"
            onClick={() => void openExternalUrl(SUPPORT_LINKS.tipUrl)}
            className="h-8 px-3 rounded-lg bg-[#FFDD00] hover:brightness-95 border border-black/15 text-[12px] font-semibold text-black inline-flex items-center gap-1.5 ui-transition cursor-pointer"
          >
            <Coffee className="w-3.5 h-3.5" />
            SupportKori
            <ExternalLink className="w-3 h-3 opacity-75" />
          </button>
        )}
        {hasSponsors && (
          <button
            type="button"
            onClick={() => void openExternalUrl(SUPPORT_LINKS.githubSponsors)}
            className="h-8 px-3 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 ui-transition cursor-pointer"
          >
            GitHub Sponsors
            <ExternalLink className="w-3 h-3 text-[var(--text-muted)]" />
          </button>
        )}
        {showCrypto && (
          <span className="h-8 px-3 rounded-lg bg-[var(--bg-surface-elevated)] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-secondary)] inline-flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5" />
            Crypto
          </span>
        )}
      </div>
      {!isTauriRuntime() &&
        (isNonEmptyUrl(SUPPORT_LINKS.msStoreWeb) ||
          isNonEmptyUrl(SUPPORT_LINKS.githubRepo)) && (
        <div className="pt-2.5 mt-1 border-t border-[var(--border-hairline)] space-y-1.5 text-[11.5px]">
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Desktop Edition (Large Multi-GB Files + Native ExifTool)
          </div>
          {isNonEmptyUrl(SUPPORT_LINKS.msStoreWeb) && (
            <button
              type="button"
              onClick={() => void openExternalUrl(SUPPORT_LINKS.msStoreWeb)}
              className="w-full flex items-center justify-between gap-2 text-left text-[var(--text-secondary)] hover:text-[var(--text-primary)] ui-transition cursor-pointer"
            >
              <span>
                Microsoft Store{" "}
                <span className="text-[var(--text-muted)]">
                  (7-day free trial · $3.99, signed, zero SmartScreen)
                </span>
              </span>
              <ExternalLink className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
            </button>
          )}
          {isNonEmptyUrl(SUPPORT_LINKS.githubRepo) && (
            <button
              type="button"
              onClick={() => void openExternalUrl(SUPPORT_LINKS.githubRepo)}
              className="w-full flex items-center justify-between gap-2 text-left text-[var(--text-secondary)] hover:text-[var(--text-primary)] ui-transition cursor-pointer"
            >
              <span>GitHub Free Open-Source</span>
              <ExternalLink className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
            </button>
          )}
        </div>
      )}
    </div>
  );
};
