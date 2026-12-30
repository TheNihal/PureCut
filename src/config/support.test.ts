import { describe, expect, it } from "vitest";
import {
  CRYPTO_WALLETS,
  DIST_CHANNEL,
  isNonEmptyUrl,
  SUPPORT_LINKS,
  SUPPORT_WIDGET_CONFIG,
} from "./support";

describe("distribution channel & support config", () => {
  it("matches the configured distribution channel and support rules", () => {
    const expected =
      import.meta.env.VITE_DIST_CHANNEL === "msstore" ? "msstore" : "github";
    expect(DIST_CHANNEL).toBe(expected);
    expect(SUPPORT_WIDGET_CONFIG.id).toBe("d4rk");
    expect(SUPPORT_WIDGET_CONFIG.color).toBe("#FFDD00");
    expect(SUPPORT_WIDGET_CONFIG.position).toBe("left");
    expect(CRYPTO_WALLETS).toHaveLength(0);

    if (expected === "msstore") {
      expect(SUPPORT_WIDGET_CONFIG.enabled).toBe(false);
      expect(SUPPORT_LINKS.tipUrl).toBe("");
      expect(SUPPORT_LINKS.supportKoriWidgetUrl).toBe("");
      expect(SUPPORT_LINKS.githubSponsors).toBe("");
      expect(SUPPORT_LINKS.msStoreReview).toBe(
        "ms-windows-store://review/?ProductId=9NTMS5G47HLQ",
      );
      expect(SUPPORT_LINKS.msStoreProduct).toBe(
        "ms-windows-store://pdp/?ProductId=9NTMS5G47HLQ",
      );
    } else {
      expect(SUPPORT_WIDGET_CONFIG.enabled).toBe(true);
      expect(SUPPORT_LINKS.tipUrl).toBe("https://www.supportkori.com/d4rk");
      expect(SUPPORT_LINKS.supportKoriWidgetUrl).toBe("");
      expect(isNonEmptyUrl(SUPPORT_LINKS.githubSponsors)).toBe(true);
      expect(SUPPORT_LINKS.msStoreWeb).toBe(
        "https://apps.microsoft.com/store/detail/9NTMS5G47HLQ?cid=DevShareMCLPCS",
      );
      expect(SUPPORT_LINKS.msStoreReview).toBe("");
      expect(SUPPORT_LINKS.msStoreProduct).toBe("");
    }
  });

  it("handles empty or whitespace URLs safely", () => {
    expect(isNonEmptyUrl("")).toBe(false);
    expect(isNonEmptyUrl("   ")).toBe(false);
    expect(isNonEmptyUrl(null)).toBe(false);
    expect(isNonEmptyUrl(undefined)).toBe(false);
  });
});
