export type HwAccelMode = "auto" | "nvenc" | "qsv" | "amf" | "cpu";
export type HwBackend = "nvenc" | "qsv" | "amf" | "cpu";

export interface HwEncoderAvailability {
  nvenc: { h264: boolean; hevc: boolean };
  qsv: { h264: boolean; hevc: boolean };
  amf: { h264: boolean; hevc: boolean };
  cpu: { h264: boolean; hevc: boolean };
}

export interface ResolvedVideoEncoder {
  encoder: string;
  backend: HwBackend;
  label: string;
  isHardware: boolean;
  fellBackToCpu: boolean;
}

export const HW_ACCEL_OPTIONS: ReadonlyArray<{
  id: HwAccelMode;
  label: string;
  shortLabel: string;
}> = [
  { id: "auto", label: "Auto (GPU first)", shortLabel: "Auto" },
  { id: "nvenc", label: "NVIDIA NVENC", shortLabel: "NVENC" },
  { id: "qsv", label: "Intel Quick Sync", shortLabel: "QSV" },
  { id: "amf", label: "AMD AMF", shortLabel: "AMF" },
  { id: "cpu", label: "Software (CPU)", shortLabel: "CPU" },
];

const BACKEND_LABELS: Record<HwBackend, string> = {
  nvenc: "NVIDIA NVENC",
  qsv: "Intel Quick Sync",
  amf: "AMD AMF",
  cpu: "Software (CPU)",
};

export function detectHwEncoders(encoders: readonly string[]): HwEncoderAvailability {
  const set = new Set(encoders);
  return {
    nvenc: {
      h264: set.has("h264_nvenc"),
      hevc: set.has("hevc_nvenc"),
    },
    qsv: {
      h264: set.has("h264_qsv"),
      hevc: set.has("hevc_qsv"),
    },
    amf: {
      h264: set.has("h264_amf"),
      hevc: set.has("hevc_amf"),
    },
    cpu: {
      h264: set.has("libx264") || set.has("libopenh264") || set.has("h264_mf") || set.has("mpeg4"),
      hevc: set.has("libx265"),
    },
  };
}

function pickCpuH264(set: ReadonlySet<string>): string {
  if (set.has("libx264")) return "libx264";
  if (set.has("libopenh264")) return "libopenh264";
  if (set.has("h264_mf")) return "h264_mf";
  if (set.has("mpeg4")) return "mpeg4";
  return "libx264";
}

export function resolveH264Encoder(
  encoders: readonly string[],
  mode: HwAccelMode,
): ResolvedVideoEncoder {
  const set = new Set(encoders);
  const avail = detectHwEncoders(encoders);

  const tryBackend = (backend: Exclude<HwBackend, "cpu">): ResolvedVideoEncoder | null => {
    if (!avail[backend].h264) return null;
    const encoder = `h264_${backend}`;
    return {
      encoder,
      backend,
      label: BACKEND_LABELS[backend],
      isHardware: true,
      fellBackToCpu: false,
    };
  };

  if (mode === "auto") {
    for (const backend of ["nvenc", "qsv", "amf"] as const) {
      const hit = tryBackend(backend);
      if (hit) return hit;
    }
    return {
      encoder: pickCpuH264(set),
      backend: "cpu",
      label: BACKEND_LABELS.cpu,
      isHardware: false,
      fellBackToCpu: false,
    };
  }

  if (mode === "cpu") {
    return {
      encoder: pickCpuH264(set),
      backend: "cpu",
      label: BACKEND_LABELS.cpu,
      isHardware: false,
      fellBackToCpu: false,
    };
  }

  const requested = tryBackend(mode);
  if (requested) return requested;

  return {
    encoder: pickCpuH264(set),
    backend: "cpu",
    label: BACKEND_LABELS.cpu,
    isHardware: false,
    fellBackToCpu: true,
  };
}

export function buildHwEncoderArgs(resolved: ResolvedVideoEncoder, crf = 22): string[] {
  const q = Math.max(14, Math.min(38, Math.round(crf)));
  switch (resolved.backend) {
    case "nvenc":
      return [
        "-c:v",
        resolved.encoder,
        "-preset",
        "p4",
        "-rc",
        "vbr",
        "-cq",
        String(q),
        "-b:v",
        "0",
      ];
    case "qsv":
      return [
        "-c:v",
        resolved.encoder,
        "-preset",
        "medium",
        "-global_quality",
        String(q),
      ];
    case "amf":
      return [
        "-c:v",
        resolved.encoder,
        "-quality",
        "balanced",
        "-rc",
        "cqp",
        "-qp_i",
        String(q),
        "-qp_p",
        String(q),
      ];
    case "cpu":
    default:
      if (resolved.encoder === "libx264") {
        return ["-c:v", "libx264", "-preset", "veryfast", "-crf", String(q)];
      }
      return ["-c:v", resolved.encoder];
  }
}

export interface QueueCompletionStats {
  completed: number;
  failed: number;
  cancelled: number;
}

export function formatQueueCompleteSummary(stats: QueueCompletionStats): {
  title: string;
  body: string;
} {
  const parts: string[] = [];
  if (stats.completed > 0) {
    parts.push(`${stats.completed} completed`);
  }
  if (stats.failed > 0) {
    parts.push(`${stats.failed} failed`);
  }
  if (stats.cancelled > 0) {
    parts.push(`${stats.cancelled} cancelled`);
  }

  const title =
    stats.failed > 0
      ? "PureCut queue finished with errors"
      : stats.cancelled > 0 && stats.completed === 0
        ? "PureCut queue cancelled"
        : "PureCut queue finished";

  const body =
    parts.length > 0 ? parts.join(" · ") : "All queued exports have finished.";

  return { title, body };
}
