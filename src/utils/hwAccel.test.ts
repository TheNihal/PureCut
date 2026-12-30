import { describe, expect, it } from "vitest";
import {
  buildHwEncoderArgs,
  detectHwEncoders,
  formatQueueCompleteSummary,
  resolveH264Encoder,
} from "./hwAccel";

describe("hwAccel planner", () => {
  it("detects NVENC, QSV, AMF and CPU encoder availability", () => {
    const avail = detectHwEncoders(["libx264", "h264_nvenc", "hevc_qsv", "h264_amf"]);
    expect(avail.nvenc).toEqual({ h264: true, hevc: false });
    expect(avail.qsv).toEqual({ h264: false, hevc: true });
    expect(avail.amf).toEqual({ h264: true, hevc: false });
    expect(avail.cpu).toEqual({ h264: true, hevc: false });
  });

  it("prioritizes NVENC -> QSV -> AMF -> CPU in auto mode", () => {
    expect(resolveH264Encoder(["libx264", "h264_amf", "h264_qsv", "h264_nvenc"], "auto").encoder).toBe(
      "h264_nvenc",
    );
    expect(resolveH264Encoder(["libx264", "h264_amf", "h264_qsv"], "auto").encoder).toBe("h264_qsv");
    expect(resolveH264Encoder(["libx264", "h264_amf"], "auto").encoder).toBe("h264_amf");
    expect(resolveH264Encoder(["libx264"], "auto")).toMatchObject({
      encoder: "libx264",
      backend: "cpu",
      isHardware: false,
      fellBackToCpu: false,
    });
  });

  it("falls back to CPU when a requested GPU encoder is unavailable", () => {
    const res = resolveH264Encoder(["libx264"], "nvenc");
    expect(res.encoder).toBe("libx264");
    expect(res.backend).toBe("cpu");
    expect(res.isHardware).toBe(false);
    expect(res.fellBackToCpu).toBe(true);
  });

  it("builds valid backend-specific FFmpeg args", () => {
    expect(
      buildHwEncoderArgs(resolveH264Encoder(["h264_nvenc"], "nvenc"), 21),
    ).toEqual(["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "21", "-b:v", "0"]);

    expect(buildHwEncoderArgs(resolveH264Encoder(["h264_qsv"], "qsv"), 23)).toEqual([
      "-c:v",
      "h264_qsv",
      "-preset",
      "medium",
      "-global_quality",
      "23",
    ]);

    expect(buildHwEncoderArgs(resolveH264Encoder(["h264_amf"], "amf"), 22)).toEqual([
      "-c:v",
      "h264_amf",
      "-quality",
      "balanced",
      "-rc",
      "cqp",
      "-qp_i",
      "22",
      "-qp_p",
      "22",
    ]);

    expect(buildHwEncoderArgs(resolveH264Encoder(["libx264"], "cpu"), 20)).toEqual([
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "20",
    ]);
  });

  it("formats queue completion notifications cleanly", () => {
    expect(formatQueueCompleteSummary({ completed: 3, failed: 0, cancelled: 0 })).toEqual({
      title: "PureCut queue finished",
      body: "3 completed",
    });
    expect(formatQueueCompleteSummary({ completed: 2, failed: 1, cancelled: 0 })).toEqual({
      title: "PureCut queue finished with errors",
      body: "2 completed · 1 failed",
    });
    expect(formatQueueCompleteSummary({ completed: 0, failed: 0, cancelled: 2 })).toEqual({
      title: "PureCut queue cancelled",
      body: "2 cancelled",
    });
  });
});
