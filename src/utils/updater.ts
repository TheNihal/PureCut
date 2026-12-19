import { DIST_CHANNEL, SUPPORT_LINKS } from "../config/support";
import { APP_VERSION } from "../config/version";
import { isTauriRuntime, tauriGetUpdaterStatus } from "./tauriBridge";

export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const GITHUB_LATEST_RELEASE_API =
  "https://api.github.com/repos/TheNihal/PureCut/releases/latest";

export type UpdateStatus =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "waiting_for_job"
  | "ready"
  | "error";

export interface AppUpdateState {
  status: UpdateStatus;
  currentVersion: string;
  availableVersion: string | null;
  releaseUrl: string | null;
  releaseNotes: string | null;
  downloadPercent: number | null;
  isPortable: boolean;
  pubkeyConfigured: boolean;
  error: string | null;
}

export const INITIAL_UPDATE_STATE: AppUpdateState = {
  status: "idle",
  currentVersion: APP_VERSION,
  availableVersion: null,
  releaseUrl: null,
  releaseNotes: null,
  downloadPercent: null,
  isPortable: false,
  pubkeyConfigured: false,
  error: null,
};

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, "").split("-")[0] ?? "0.0.0";
}

export function compareSemver(aRaw: string, bRaw: string): number {
  const aParts = normalizeVersion(aRaw)
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
  const bParts = normalizeVersion(bRaw)
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(3, aParts.length, bParts.length);
  for (let i = 0; i < len; i += 1) {
    const a = aParts[i] ?? 0;
    const b = bParts[i] ?? 0;
    if (a > b) return 1;
    if (a < b) return -1;
  }
  return 0;
}

export function shouldRunDailyUpdateCheck(
  autoCheckUpdates: boolean,
  lastCheckMs: number | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!autoCheckUpdates) return false;
  if (!lastCheckMs || lastCheckMs <= 0) return true;
  return nowMs - lastCheckMs >= UPDATE_CHECK_INTERVAL_MS;
}

export function formatLastUpdateCheck(ms: number | undefined): string {
  if (!ms || ms <= 0) return "Never checked";
  const diffMs = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(ms).toLocaleDateString();
}

export type TauriUpdateHandle = import("@tauri-apps/plugin-updater").Update;

async function readCurrentAppVersion(): Promise<string> {
  if (DIST_CHANNEL !== "github" || !isTauriRuntime()) return APP_VERSION;
  try {
    const { getVersion } = await import("@tauri-apps/api/app");
    return await getVersion();
  } catch {
    return APP_VERSION;
  }
}

async function checkLatestReleaseFallback(currentVersion: string): Promise<{
  availableVersion: string | null;
  releaseUrl: string | null;
  releaseNotes: string | null;
}> {
  const resp = await fetch(GITHUB_LATEST_RELEASE_API, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!resp.ok) {
    throw new Error(`GitHub release check failed (HTTP ${resp.status})`);
  }
  const data = (await resp.json()) as {
    tag_name?: string;
    html_url?: string;
    body?: string;
  };
  const tag = typeof data.tag_name === "string" ? data.tag_name : "";
  const version = normalizeVersion(tag);
  if (!tag || compareSemver(version, currentVersion) <= 0) {
    return { availableVersion: null, releaseUrl: null, releaseNotes: null };
  }
  return {
    availableVersion: version,
    releaseUrl:
      typeof data.html_url === "string" && data.html_url
        ? data.html_url
        : SUPPORT_LINKS.githubReleases,
    releaseNotes: typeof data.body === "string" ? data.body : null,
  };
}

export async function runUpdateCheck(params: {
  silent: boolean;
  onState: (patch: Partial<AppUpdateState>) => void;
  onUpdateHandle: (handle: TauriUpdateHandle | null) => void;
  onCheckedAt: (ms: number) => void;
}): Promise<{
  handle: TauriUpdateHandle | null;
  state: Partial<AppUpdateState>;
}> {
  if (DIST_CHANNEL !== "github" || !isTauriRuntime()) {
    return { handle: null, state: { status: "idle" } };
  }

  params.onState({ status: "checking", error: null });

  try {
    const [statusInfo, currentVersion] = await Promise.all([
      tauriGetUpdaterStatus(),
      readCurrentAppVersion(),
    ]);

    if (!statusInfo.updaterEnabled) {
      const next: Partial<AppUpdateState> = {
        status: "idle",
        currentVersion,
        isPortable: statusInfo.installKind === "portable",
        pubkeyConfigured: statusInfo.pubkeyConfigured,
      };
      params.onState(next);
      return { handle: null, state: next };
    }

    const isPortable = statusInfo.installKind === "portable";

    if (isPortable || !statusInfo.pubkeyConfigured) {
      const fallback = await checkLatestReleaseFallback(currentVersion);
      params.onCheckedAt(Date.now());
      params.onUpdateHandle(null);
      const next: Partial<AppUpdateState> = fallback.availableVersion
        ? {
            status: "available",
            currentVersion,
            availableVersion: fallback.availableVersion,
            releaseUrl: fallback.releaseUrl,
            releaseNotes: fallback.releaseNotes,
            downloadPercent: null,
            isPortable,
            pubkeyConfigured: statusInfo.pubkeyConfigured,
            error: null,
          }
        : {
            status: params.silent ? "idle" : "up_to_date",
            currentVersion,
            availableVersion: null,
            releaseUrl: null,
            releaseNotes: null,
            downloadPercent: null,
            isPortable,
            pubkeyConfigured: statusInfo.pubkeyConfigured,
            error: null,
          };
      params.onState(next);
      return { handle: null, state: next };
    }

    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check({ timeout: 15_000 });
    params.onCheckedAt(Date.now());

    if (!update) {
      params.onUpdateHandle(null);
      const next: Partial<AppUpdateState> = {
        status: params.silent ? "idle" : "up_to_date",
        currentVersion,
        availableVersion: null,
        releaseUrl: null,
        releaseNotes: null,
        downloadPercent: null,
        isPortable: false,
        pubkeyConfigured: true,
        error: null,
      };
      params.onState(next);
      return { handle: null, state: next };
    }

    params.onUpdateHandle(update);
    const next: Partial<AppUpdateState> = {
      status: "available",
      currentVersion,
      availableVersion: normalizeVersion(update.version),
      releaseUrl: SUPPORT_LINKS.githubReleases,
      releaseNotes: update.body ?? null,
      downloadPercent: null,
      isPortable: false,
      pubkeyConfigured: true,
      error: null,
    };
    params.onState(next);
    return { handle: update, state: next };
  } catch (err) {
    if (params.silent) {
      const next: Partial<AppUpdateState> = { status: "idle", error: null };
      params.onState(next);
      return { handle: null, state: next };
    }
    const next: Partial<AppUpdateState> = {
      status: "error",
      error: err instanceof Error ? err.message : String(err),
    };
    params.onState(next);
    return { handle: null, state: next };
  }
}

export async function downloadSignedUpdate(params: {
  handle: TauriUpdateHandle;
  onProgress: (percent: number | null) => void;
}): Promise<void> {
  if (DIST_CHANNEL !== "github" || !isTauriRuntime()) return;
  let totalBytes = 0;
  let downloadedBytes = 0;
  params.onProgress(0);
  await params.handle.download((event) => {
    if (event.event === "Started") {
      totalBytes = event.data.contentLength ?? 0;
      downloadedBytes = 0;
      params.onProgress(totalBytes > 0 ? 0 : null);
    } else if (event.event === "Progress") {
      downloadedBytes += event.data.chunkLength;
      if (totalBytes > 0) {
        const pct = Math.min(100, Math.round((downloadedBytes / totalBytes) * 100));
        params.onProgress(pct);
      }
    } else if (event.event === "Finished") {
      params.onProgress(100);
    }
  });
}

export async function installDownloadedUpdateAndRelaunch(
  handle: TauriUpdateHandle,
): Promise<void> {
  if (DIST_CHANNEL !== "github" || !isTauriRuntime()) return;
  await handle.install();
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
}
