import {
  applyUnsharpMaskInPlace,
  detectDocumentQuad,
  QuadCorners,
  StraightenOutputRotation,
  warpPerspectiveRgba,
  WarpSampler,
} from "./perspectiveWarp";

export type PerspectiveWorkerRequest =
  | {
      kind: "detect";
      reqId: number;
      width: number;
      height: number;
      buffer: ArrayBuffer;
    }
  | {
      kind: "warp";
      reqId: number;
      srcWidth: number;
      srcHeight: number;
      srcBuffer: ArrayBuffer;
      corners: QuadCorners;
      dstWidth: number;
      dstHeight: number;
      sampler: WarpSampler;
      outputRotation: StraightenOutputRotation;
      sharpenPct: number;
    };

export type PerspectiveWorkerResponse =
  | {
      kind: "detect";
      reqId: number;
      result: ReturnType<typeof detectDocumentQuad>;
    }
  | {
      kind: "warp";
      reqId: number;
      dstWidth: number;
      dstHeight: number;
      dstBuffer: ArrayBuffer;
    }
  | {
      kind: "error";
      reqId: number;
      message: string;
    };

const ctx = self as unknown as {
  onmessage: ((ev: MessageEvent<PerspectiveWorkerRequest>) => void) | null;
  postMessage: (msg: PerspectiveWorkerResponse, transfer?: Transferable[]) => void;
};

ctx.onmessage = (ev) => {
  const req = ev.data;
  try {
    if (req.kind === "detect") {
      const rgba = new Uint8ClampedArray(req.buffer);
      const result = detectDocumentQuad(rgba, req.width, req.height);
      ctx.postMessage({ kind: "detect", reqId: req.reqId, result });
      return;
    }

    const srcRgba = new Uint8ClampedArray(req.srcBuffer);
    const dstRgba = warpPerspectiveRgba(
      srcRgba,
      req.srcWidth,
      req.srcHeight,
      req.corners,
      req.dstWidth,
      req.dstHeight,
      req.sampler,
      req.outputRotation,
    );
    if (req.sharpenPct > 0) {
      applyUnsharpMaskInPlace(dstRgba, req.dstWidth, req.dstHeight, req.sharpenPct);
    }
    const transferBuf = dstRgba.buffer as ArrayBuffer;
    ctx.postMessage(
      {
        kind: "warp",
        reqId: req.reqId,
        dstWidth: req.dstWidth,
        dstHeight: req.dstHeight,
        dstBuffer: transferBuf,
      },
      [transferBuf],
    );
  } catch (err) {
    ctx.postMessage({
      kind: "error",
      reqId: req.reqId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
