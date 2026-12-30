const IS_MSSTORE = import.meta.env.VITE_DIST_CHANNEL === "msstore";

export const DIST_CHANNEL: "github" | "msstore" = IS_MSSTORE
  ? "msstore"
  : "github";

export interface CryptoWalletOption {
  symbol: string;
  network: string;
  address: string;
}

export const SUPPORT_LINKS = {
  githubRepo: "https://github.com/TheNihal/PureCut",
  githubReleases: "https://github.com/TheNihal/PureCut/releases/latest",
  githubSponsors: IS_MSSTORE ? "" : "https://github.com/sponsors/TheNihal",
  tipUrl: IS_MSSTORE ? "" : "https://www.supportkori.com/d4rk",
  supportKoriWidgetUrl: "",
  msStoreWeb:
    "https://apps.microsoft.com/store/detail/9NTMS5G47HLQ?cid=DevShareMCLPCS",
  msStoreReview: IS_MSSTORE
    ? "ms-windows-store://review/?ProductId=9NTMS5G47HLQ"
    : "",
  msStoreProduct: IS_MSSTORE
    ? "ms-windows-store://pdp/?ProductId=9NTMS5G47HLQ"
    : "",
} as const;

/** Future crypto tips placeholder for Settings SupportCard (disabled until configured). */
export const CRYPTO_WALLETS: readonly CryptoWalletOption[] = [];

export const SUPPORT_WIDGET_CONFIG = {
  enabled: !IS_MSSTORE,
  id: "d4rk",
  label: "Support PureCut",
  color: "#FFDD00",
  textColor: "#000000",
  position: "left",
} as const;

export function isNonEmptyUrl(url: string | undefined | null): url is string {
  return typeof url === "string" && url.trim().length > 0;
}
