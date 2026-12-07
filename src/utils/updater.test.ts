import { describe, expect, it } from "vitest";
import {
  compareSemver,
  normalizeVersion,
  shouldRunDailyUpdateCheck,
  UPDATE_CHECK_INTERVAL_MS,
} from "./updater";

describe("updater helpers", () => {
  it("normalizes and compares semantic versions accurately", () => {
    expect(normalizeVersion("v0.2.1")).toBe("0.2.1");
    expect(compareSemver("0.2.1", "0.2.0")).toBe(1);
    expect(compareSemver("0.2.0", "0.2.0")).toBe(0);
    expect(compareSemver("0.2.0", "0.3.0")).toBe(-1);
    expect(compareSemver("0.10.0", "0.2.9")).toBe(1);
  });

  it("enforces the 24-hour daily update check interval", () => {
    const now = 1_800_000_000_000;
    expect(shouldRunDailyUpdateCheck(false, 0, now)).toBe(false);
    expect(shouldRunDailyUpdateCheck(true, 0, now)).toBe(true);
    expect(
      shouldRunDailyUpdateCheck(true, now - UPDATE_CHECK_INTERVAL_MS + 1000, now),
    ).toBe(false);
    expect(
      shouldRunDailyUpdateCheck(true, now - UPDATE_CHECK_INTERVAL_MS, now),
    ).toBe(true);
  });
});
