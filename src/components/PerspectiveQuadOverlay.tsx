import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  clampQuadPoint,
  isConvexQuad,
  QuadCorners,
  QuadPoint,
} from "../utils/perspectiveWarp";

const HIT_RADIUS_PX = 18;
const CANVAS_PAD_PX = 16;
const MAX_CANVAS_DIM = 4096;
const LOUPE_SIZE_PX = 92;
const LOUPE_ZOOM = 2.6;
const CORNER_LABELS = ["TL", "TR", "BR", "BL"] as const;

interface DragState {
  pointerId: number;
  index: number;
  baseCorners: QuadCorners;
}

interface PerspectiveQuadOverlayProps {
  imageUrl: string;
  imageAlt: string;
  corners: QuadCorners;
  disabled?: boolean;
  maxHeight?: number;
  explicitSize?: { width: number; height: number };
  onChange: (next: QuadCorners) => void;
}

/**
 * Interactive 4-corner perspective quad overlay (CamScanner-style Straighten):
 * - 4 draggable corner handles (never auto-reordered mid-drag so labels stay locked).
 * - Unclipped outer canvas bleed so corners placed at image edges stay crisp.
 * - Live magnifier loupe (~92px, 2.6x zoom) shown strictly while dragging a corner.
 * - Amber/red warning outline if corners form a crossing/concave quad.
 */
export const PerspectiveQuadOverlay: React.FC<PerspectiveQuadOverlayProps> = ({
  imageUrl,
  imageAlt,
  corners,
  disabled = false,
  maxHeight = 290,
  explicitSize,
  onChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const [hoveredIndex, setHoveredIndex] = useState(-1);
  const [draggingIndex, setDraggingIndex] = useState(-1);
  const [draftCorners, setDraftCorners] = useState<QuadCorners | null>(null);

  const activeCorners = draftCorners ?? corners;
  const validQuad = isConvexQuad(activeCorners);

  useEffect(() => {
    if (!dragRef.current && draftCorners !== null) {
      setDraftCorners(null);
    }
  }, [corners, draftCorners]);

  const drawOverlay = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const w = container.clientWidth;
    const h = container.clientHeight;
    if (w < 2 || h < 2) return;

    const logicalW = w + CANVAS_PAD_PX * 2;
    const logicalH = h + CANVAS_PAD_PX * 2;
    const rawDpr = Math.min(2, window.devicePixelRatio || 1);
    const dpr = Math.max(0.5, Math.min(rawDpr, MAX_CANVAS_DIM / Math.max(logicalW, logicalH)));
    const targetW = Math.round(logicalW * dpr);
    const targetH = Math.round(logicalH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, logicalW, logicalH);
    ctx.translate(CANVAS_PAD_PX, CANVAS_PAD_PX);

    const pts = activeCorners.map((p) => ({ x: p.x * w, y: p.y * h }));
    const quadPath = new Path2D();
    quadPath.moveTo(pts[0].x, pts[0].y);
    quadPath.lineTo(pts[1].x, pts[1].y);
    quadPath.lineTo(pts[2].x, pts[2].y);
    quadPath.lineTo(pts[3].x, pts[3].y);
    quadPath.closePath();

    // Dim outside area when convex
    if (validQuad) {
      const mask = new Path2D();
      if (typeof mask.roundRect === "function") mask.roundRect(0, 0, w, h, 8);
      else mask.rect(0, 0, w, h);
      mask.addPath(quadPath);
      ctx.fillStyle = "rgba(15, 23, 42, 0.54)";
      ctx.fill(mask, "evenodd");
    }

    // Subtle interior 3x3 alignment grid so users visually gauge perspective straightness
    if (validQuad) {
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
      ctx.lineWidth = 1;
      for (const t of [1 / 3, 2 / 3]) {
        const lx = pts[0].x + (pts[3].x - pts[0].x) * t;
        const ly = pts[0].y + (pts[3].y - pts[0].y) * t;
        const rx = pts[1].x + (pts[2].x - pts[1].x) * t;
        const ry = pts[1].y + (pts[2].y - pts[1].y) * t;
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.lineTo(rx, ry);
        ctx.stroke();

        const tx = pts[0].x + (pts[1].x - pts[0].x) * t;
        const ty = pts[0].y + (pts[1].y - pts[0].y) * t;
        const bx = pts[3].x + (pts[2].x - pts[3].x) * t;
        const by = pts[3].y + (pts[2].y - pts[3].y) * t;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Crisp outer quad edges
    const strokeAccent = validQuad ? "#2563EB" : "#EF4444";
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
    ctx.lineWidth = 2.8;
    ctx.lineJoin = "round";
    ctx.stroke(quadPath);
    ctx.strokeStyle = strokeAccent;
    ctx.lineWidth = 1.6;
    ctx.stroke(quadPath);
    ctx.restore();

    // Draw 4 draggable corner handles
    for (let i = 0; i < 4; i++) {
      const p = pts[i];
      const isDragging = i === draggingIndex;
      const isHovered = i === hoveredIndex && draggingIndex === -1;

      ctx.save();
      if (isDragging || isHovered) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, isDragging ? 13 : 11.5, 0, Math.PI * 2);
        ctx.fillStyle = validQuad ? "rgba(37, 99, 235, 0.28)" : "rgba(239, 68, 68, 0.28)";
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = strokeAccent;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(p.x, p.y, isDragging ? 8 : isHovered ? 7.5 : 6.5, 0, Math.PI * 2);
      ctx.fillStyle = isDragging || isHovered ? strokeAccent : "#FFFFFF";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = isDragging || isHovered ? "#FFFFFF" : strokeAccent;
      ctx.stroke();

      // Subtle corner label tag when hovered or dragged
      if (isHovered || isDragging) {
        const tag = CORNER_LABELS[i];
        ctx.font = "600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        const tw = ctx.measureText(tag).width;
        const bx = Math.min(w - tw - 8, Math.max(4, p.x - tw / 2));
        const by = p.y > 26 ? p.y - 14 : p.y + 22;
        ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
        ctx.fillRect(bx - 3, by - 9, tw + 6, 13);
        ctx.fillStyle = "#FFFFFF";
        ctx.fillText(tag, bx, by);
      }
      ctx.restore();
    }

    // Floating magnifier loupe while actively dragging a corner (zero idle cost)
    const imgEl = imgRef.current;
    if (draggingIndex !== -1 && imgEl && imgEl.complete && imgEl.naturalWidth > 0) {
      const activePt = activeCorners[draggingIndex];
      const px = pts[draggingIndex].x;
      const py = pts[draggingIndex].y;
      const r = LOUPE_SIZE_PX / 2;
      const lx = Math.max(r + 6, Math.min(w - r - 6, px + (px > w * 0.5 ? -(r + 24) : r + 24)));
      const ly = Math.max(r + 6, Math.min(h - r - 6, py > h * 0.45 ? py - r - 20 : py + r + 20));

      const srcW = imgEl.naturalWidth;
      const srcH = imgEl.naturalHeight;
      const sampleSpanW = (w / LOUPE_ZOOM) * (srcW / w);
      const sampleSpanH = (h / LOUPE_ZOOM) * (srcH / h);
      const box = Math.min(sampleSpanW, sampleSpanH) * 0.45;
      const sx = activePt.x * srcW - box / 2;
      const sy = activePt.y * srcH - box / 2;

      ctx.save();
      ctx.beginPath();
      ctx.arc(lx, ly, r, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = "#0F172A";
      ctx.fillRect(lx - r, ly - r, LOUPE_SIZE_PX, LOUPE_SIZE_PX);
      ctx.drawImage(imgEl, sx, sy, box, box, lx - r, ly - r, LOUPE_SIZE_PX, LOUPE_SIZE_PX);

      // Crosshair at exact corner pixel
      ctx.strokeStyle = "rgba(37, 99, 235, 0.95)";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(lx - 10, ly);
      ctx.lineTo(lx + 10, ly);
      ctx.moveTo(lx, ly - 10);
      ctx.lineTo(lx, ly + 10);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.arc(lx, ly, r, 0, Math.PI * 2);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "#FFFFFF";
      ctx.stroke();
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = strokeAccent;
      ctx.stroke();
      ctx.restore();
    }
  }, [activeCorners, draggingIndex, hoveredIndex, validQuad]);

  useEffect(() => {
    drawOverlay();
  }, [drawOverlay]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => drawOverlay());
    ro.observe(el);
    return () => ro.disconnect();
  }, [drawOverlay]);

  const getImageRect = () =>
    (containerRef.current ?? canvasRef.current)?.getBoundingClientRect() ??
    new DOMRect(0, 0, 1, 1);

  const toNormPoint = (e: React.PointerEvent<HTMLCanvasElement>): QuadPoint => {
    const rect = getImageRect();
    return clampQuadPoint({
      x: (e.clientX - rect.left) / Math.max(1, rect.width),
      y: (e.clientY - rect.top) / Math.max(1, rect.height),
    });
  };

  const hitTestCorner = (pt: QuadPoint, width: number, height: number): number => {
    let best = -1;
    let bestDist = HIT_RADIUS_PX;
    for (let i = 0; i < 4; i++) {
      const dx = (pt.x - activeCorners[i].x) * Math.max(1, width);
      const dy = (pt.y - activeCorners[i].y) * Math.max(1, height);
      const d = Math.hypot(dx, dy);
      if (d <= bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || e.button !== 0) return;
    const rect = getImageRect();
    const pt = toNormPoint(e);
    const hit = hitTestCorner(pt, rect.width, rect.height);
    if (hit === -1) return;

    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors
    }
    dragRef.current = {
      pointerId: e.pointerId,
      index: hit,
      baseCorners: [...corners] as QuadCorners,
    };
    setDraggingIndex(hit);
    setHoveredIndex(hit);
    const next = [...corners] as QuadCorners;
    next[hit] = pt;
    setDraftCorners(next);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled) {
      if (hoveredIndex !== -1) setHoveredIndex(-1);
      return;
    }
    const rect = getImageRect();
    const pt = toNormPoint(e);
    const drag = dragRef.current;
    if (drag && drag.pointerId === e.pointerId) {
      const next = [...drag.baseCorners] as QuadCorners;
      next[drag.index] = pt;
      setDraftCorners(next);
      return;
    }
    const hit = hitTestCorner(pt, rect.width, rect.height);
    if (hit !== hoveredIndex) setHoveredIndex(hit);
  };

  const finishDrag = (e: React.PointerEvent<HTMLCanvasElement>, commit: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }
    dragRef.current = null;
    setDraggingIndex(-1);
    if (commit && draftCorners) {
      onChange(draftCorners);
    }
    setDraftCorners(null);
  };

  const cursorClass = disabled
    ? "cursor-default"
    : draggingIndex !== -1
      ? "cursor-grabbing"
      : hoveredIndex !== -1
        ? "cursor-grab"
        : "cursor-default";

  return (
    <div
      ref={containerRef}
      className="relative inline-block rounded-lg select-none"
      style={{
        width: explicitSize ? explicitSize.width : undefined,
        height: explicitSize ? explicitSize.height : undefined,
        maxWidth: explicitSize ? undefined : "100%",
        maxHeight: explicitSize ? undefined : maxHeight,
      }}
    >
      <img
        ref={imgRef}
        src={imageUrl}
        alt={imageAlt}
        draggable={false}
        onLoad={drawOverlay}
        style={
          explicitSize
            ? { width: explicitSize.width, height: explicitSize.height }
            : { maxHeight }
        }
        className={
          explicitSize
            ? "block max-w-none rounded-lg pointer-events-none"
            : "block w-auto max-w-full rounded-lg pointer-events-none"
        }
      />
      <canvas
        ref={canvasRef}
        aria-label="Perspective straighten canvas"
        title={
          hoveredIndex !== -1
            ? `Drag ${CORNER_LABELS[hoveredIndex]} corner to align edge`
            : undefined
        }
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishDrag(e, true)}
        onPointerCancel={(e) => finishDrag(e, false)}
        onPointerLeave={() => {
          if (!dragRef.current) setHoveredIndex(-1);
        }}
        style={{
          left: -CANVAS_PAD_PX,
          top: -CANVAS_PAD_PX,
          width: `calc(100% + ${CANVAS_PAD_PX * 2}px)`,
          height: `calc(100% + ${CANVAS_PAD_PX * 2}px)`,
        }}
        className={`absolute touch-none ${cursorClass}`}
      />
      {!validQuad && (
        <div className="absolute bottom-2 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-md bg-red-600/95 text-white text-[11px] font-medium shadow-md whitespace-nowrap pointer-events-none">
          Corners cross — drag into a valid rectangle
        </div>
      )}
    </div>
  );
};
