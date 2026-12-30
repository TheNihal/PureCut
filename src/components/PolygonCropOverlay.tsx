import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  buildPolygonPath2D,
  canClosePolygon,
  clampPolygonPoint,
  findNearestPointIndex,
  getDragSnapAnchor,
  isNearStartPoint,
  movePolygonPoint,
  PolygonConfig,
  PolygonPoint,
  snapPointWithShift,
} from "../utils/polygonCrop";

const HIT_RADIUS_PX = 13;
const DRAG_THRESHOLD_PX = 4;
const CANVAS_PAD_PX = 14;
const MAX_CANVAS_DIM = 4096;

interface DragState {
  pointerId: number;
  index: number;
  startClientX: number;
  startClientY: number;
  lastRawPt: PolygonPoint;
  displayWidth: number;
  displayHeight: number;
  moved: boolean;
  basePoints: PolygonPoint[];
}

interface PolygonCropOverlayProps {
  imageUrl: string;
  imageAlt: string;
  polygon: PolygonConfig;
  disabled?: boolean;
  maxHeight?: number;
  explicitSize?: { width: number; height: number };
  onChange: (next: PolygonConfig) => void;
}

/**
 * Lightweight point-to-point Polygon Crop overlay using native Canvas Path2D.
 * - Straight line segments only (no Bézier curves, no AI, no full-res re-rendering).
 * - First point is BLUE and acts as the Close Selection target when clicked again.
 * - Subsequent points are GRAY; no fixed point limit.
 * - Drag any existing point (open or closed) to refine it without undoing.
 * - Hold Shift to constrain segments to straight 0°/45°/90° angles.
 */
export const PolygonCropOverlay: React.FC<PolygonCropOverlayProps> = ({
  imageUrl,
  imageAlt,
  polygon,
  disabled = false,
  maxHeight = 290,
  explicitSize,
  onChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const [cursor, setCursor] = useState<PolygonPoint | null>(null);
  const [hoverStart, setHoverStart] = useState(false);
  const [hoveredIndex, setHoveredIndex] = useState(-1);
  const [draggingIndex, setDraggingIndex] = useState(-1);
  const [draftPoints, setDraftPoints] = useState<PolygonPoint[] | null>(null);
  const [shiftHeld, setShiftHeld] = useState(false);

  const activePoints = draftPoints ?? polygon.points;

  const resolveDragPoints = useCallback(
    (drag: DragState, rawPt: PolygonPoint, useShift: boolean): PolygonPoint[] => {
      const anchor = useShift
        ? getDragSnapAnchor(drag.basePoints, drag.index, polygon.closed)
        : null;
      const target = anchor
        ? snapPointWithShift(rawPt, anchor, drag.displayWidth, drag.displayHeight)
        : rawPt;
      return movePolygonPoint(drag.basePoints, drag.index, target);
    },
    [polygon.closed],
  );

  // Track Shift press/release/blur so preview & active drag snap immediately even without moving the mouse.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Shift") setShiftHeld(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Shift") setShiftHeld(false);
    };
    const onBlur = () => setShiftHeld(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  // Re-evaluate active vertex drag immediately when Shift is pressed/released mid-drag.
  useEffect(() => {
    const drag = dragRef.current;
    if (!drag || !drag.moved) return;
    setDraftPoints(resolveDragPoints(drag, drag.lastRawPt, shiftHeld));
  }, [resolveDragPoints, shiftHeld]);

  // Clear local drag preview if parent polygon changes externally while not dragging.
  useEffect(() => {
    if (!dragRef.current && draftPoints !== null) {
      setDraftPoints(null);
    }
  }, [draftPoints, polygon.points]);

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
    const maxScale = Math.min(rawDpr, MAX_CANVAS_DIM / Math.max(logicalW, logicalH));
    const dpr = Math.max(0.5, maxScale);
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

    const pts = activePoints;
    if (pts.length === 0) return;

    const drawSnapBadge = (anchor: PolygonPoint, target: PolygonPoint) => {
      const sx = target.x * w;
      const sy = target.y * h;
      const dx = (target.x - anchor.x) * w;
      const dy = (target.y - anchor.y) * h;
      if (Math.hypot(dx, dy) < 6) return;
      const deg = Math.round((Math.atan2(-dy, dx) * 180) / Math.PI);
      const normDeg = Math.abs(deg) === 180 ? 180 : deg;
      const label = `${normDeg}°`;
      ctx.save();
      ctx.beginPath();
      ctx.arc(sx, sy, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = "#2563EB";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#FFFFFF";
      ctx.stroke();

      ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      const tw = ctx.measureText(label).width;
      const bx = Math.min(w - tw - 12, Math.max(4, sx + 8));
      const by = Math.max(20, Math.min(h - 6, sy - 8));
      ctx.fillStyle = "rgba(37, 99, 235, 0.92)";
      ctx.fillRect(bx - 3, by - 11, tw + 6, 14);
      ctx.fillStyle = "#FFFFFF";
      ctx.fillText(label, bx, by);
      ctx.restore();
    };

    // When closed, dim everything outside the polygon using even-odd fill (instant preview!)
    if (polygon.closed && pts.length >= 3) {
      const mask = new Path2D();
      if (typeof mask.roundRect === "function") {
        mask.roundRect(0, 0, w, h, 8);
      } else {
        mask.rect(0, 0, w, h);
      }
      mask.addPath(buildPolygonPath2D(pts, w, h, true));
      ctx.fillStyle = "rgba(15, 23, 42, 0.56)";
      ctx.fill(mask, "evenodd");
    }

    // Draw straight polygon segments using native Path2D
    const linePath = buildPolygonPath2D(pts, w, h, polygon.closed);
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.stroke(linePath);
    ctx.strokeStyle = "#2563EB";
    ctx.lineWidth = 1.25;
    ctx.stroke(linePath);
    ctx.restore();

    // Live straight preview line from last placed point to cursor (suppressed while dragging or hovering another vertex)
    if (
      !polygon.closed &&
      draggingIndex === -1 &&
      cursor &&
      pts.length > 0 &&
      (hoveredIndex === -1 || hoverStart)
    ) {
      const last = pts[pts.length - 1];
      const useSnap = shiftHeld && !hoverStart;
      const targetPt = useSnap ? snapPointWithShift(cursor, last, w, h) : cursor;
      const previewPath = new Path2D();
      previewPath.moveTo(last.x * w, last.y * h);
      previewPath.lineTo(targetPt.x * w, targetPt.y * h);
      ctx.save();
      ctx.setLineDash(useSnap ? [6, 3] : [5, 4]);
      ctx.strokeStyle = hoverStart || useSnap ? "#2563EB" : "rgba(255, 255, 255, 0.9)";
      ctx.lineWidth = hoverStart || useSnap ? 2.2 : 1.6;
      ctx.stroke(previewPath);
      ctx.restore();

      if (useSnap) {
        drawSnapBadge(last, targetPt);
      }
    }

    // Show Shift snap angle badge while actively dragging a vertex
    if (draggingIndex !== -1 && shiftHeld) {
      const dragAnchor = getDragSnapAnchor(pts, draggingIndex, polygon.closed);
      if (dragAnchor) {
        drawSnapBadge(dragAnchor, pts[draggingIndex]);
      }
    }

    // Render placed points: index 0 is BLUE starting/close point, others are GRAY
    for (let i = 0; i < pts.length; i++) {
      const px = pts[i].x * w;
      const py = pts[i].y * h;
      const isStart = i === 0;
      const isDragging = i === draggingIndex;
      const isHovered = i === hoveredIndex && draggingIndex === -1;
      const isCloseHover =
        isStart && !polygon.closed && hoverStart && draggingIndex === -1 && canClosePolygon(pts);

      ctx.save();
      if (isCloseHover || isDragging || isHovered) {
        const ringRadius = isCloseHover ? 12 : isDragging ? 11.5 : 10;
        ctx.beginPath();
        ctx.arc(px, py, ringRadius, 0, Math.PI * 2);
        ctx.fillStyle =
          isStart || isDragging
            ? "rgba(37, 99, 235, 0.26)"
            : "rgba(100, 116, 139, 0.28)";
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = isStart || isDragging ? "#2563EB" : "#FFFFFF";
        ctx.stroke();
      }

      const dotRadius = isStart
        ? isCloseHover || isDragging
          ? 7.5
          : 6.5
        : isDragging || isHovered
          ? 5.5
          : 4.5;
      ctx.beginPath();
      ctx.arc(px, py, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = isStart ? "#2563EB" : isDragging ? "#2563EB" : "#64748B";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#FFFFFF";
      ctx.stroke();
      ctx.restore();
    }
  }, [activePoints, cursor, draggingIndex, hoverStart, hoveredIndex, polygon.closed, shiftHeld]);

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

  const toNormPoint = (e: React.PointerEvent<HTMLCanvasElement>): PolygonPoint => {
    const rect = getImageRect();
    return clampPolygonPoint({
      x: (e.clientX - rect.left) / Math.max(1, rect.width),
      y: (e.clientY - rect.top) / Math.max(1, rect.height),
    });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || e.button !== 0) return;
    const rect = getImageRect();
    const rawPt = toNormPoint(e);
    if (e.shiftKey !== shiftHeld) setShiftHeld(e.shiftKey);

    const hitIdx = findNearestPointIndex(
      rawPt,
      polygon.points,
      rect.width,
      rect.height,
      HIT_RADIUS_PX,
    );

    if (hitIdx !== -1) {
      e.preventDefault();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable
      }
      dragRef.current = {
        pointerId: e.pointerId,
        index: hitIdx,
        startClientX: e.clientX,
        startClientY: e.clientY,
        lastRawPt: rawPt,
        displayWidth: rect.width,
        displayHeight: rect.height,
        moved: false,
        basePoints: polygon.points,
      };
      setHoveredIndex(hitIdx);
      return;
    }

    // Empty area click while open places a new point immediately (ignore clicks in outer canvas bleed padding)
    if (polygon.closed) return;
    if (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    ) {
      return;
    }
    const useShift = e.shiftKey || shiftHeld;
    const nextPt =
      useShift && polygon.points.length > 0
        ? snapPointWithShift(
            rawPt,
            polygon.points[polygon.points.length - 1],
            rect.width,
            rect.height,
          )
        : rawPt;

    onChange({
      ...polygon,
      points: [...polygon.points, nextPt],
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled) {
      if (hoverStart) setHoverStart(false);
      if (hoveredIndex !== -1) setHoveredIndex(-1);
      return;
    }
    if (e.shiftKey !== shiftHeld) setShiftHeld(e.shiftKey);

    const rect = getImageRect();
    const pt = toNormPoint(e);

    const drag = dragRef.current;
    if (drag && drag.pointerId === e.pointerId) {
      drag.lastRawPt = pt;
      drag.displayWidth = rect.width;
      drag.displayHeight = rect.height;
      const dist = Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY);
      if (!drag.moved && dist < DRAG_THRESHOLD_PX) return;
      if (!drag.moved) {
        drag.moved = true;
        setDraggingIndex(drag.index);
        setHoverStart(false);
        setCursor(null);
      }
      const nextPoints = resolveDragPoints(drag, pt, e.shiftKey || shiftHeld);
      setDraftPoints(nextPoints);
      return;
    }

    const hitIdx = findNearestPointIndex(
      pt,
      activePoints,
      rect.width,
      rect.height,
      HIT_RADIUS_PX,
    );
    if (hitIdx !== hoveredIndex) setHoveredIndex(hitIdx);

    if (polygon.closed) {
      if (hoverStart) setHoverStart(false);
      if (cursor !== null) setCursor(null);
      return;
    }

    const nearStart =
      canClosePolygon(activePoints) &&
      isNearStartPoint(pt, activePoints[0], rect.width, rect.height, HIT_RADIUS_PX);
    if (nearStart !== hoverStart) setHoverStart(nearStart);
    setCursor(pt);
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

    if (commit) {
      if (drag.moved) {
        const finalPoints = resolveDragPoints(drag, drag.lastRawPt, e.shiftKey || shiftHeld);
        onChange({
          ...polygon,
          points: finalPoints,
        });
      } else if (!polygon.closed && drag.index === 0 && canClosePolygon(drag.basePoints)) {
        setHoverStart(false);
        setCursor(null);
        setHoveredIndex(-1);
        onChange({
          ...polygon,
          closed: true,
        });
      }
    }
    setDraftPoints(null);
  };

  const handlePointerLeave = () => {
    if (dragRef.current) return;
    setCursor(null);
    setHoverStart(false);
    setHoveredIndex(-1);
  };

  const isHoverClose =
    hoverStart && !polygon.closed && draggingIndex === -1 && canClosePolygon(activePoints);

  const cursorClass = disabled
    ? "cursor-default"
    : draggingIndex !== -1
      ? "cursor-grabbing"
      : isHoverClose
        ? "cursor-pointer"
        : hoveredIndex !== -1
          ? "cursor-grab"
          : polygon.closed
            ? "cursor-default"
            : "cursor-crosshair";

  return (
    <div
      ref={containerRef}
      className="relative inline-block rounded-lg select-none"
      style={{
        width: explicitSize ? explicitSize.width : undefined,
        height: explicitSize ? explicitSize.height : undefined,
        maxWidth: explicitSize ? undefined : "100%",
        maxHeight: explicitSize ? undefined : maxHeight,
        backgroundImage: polygon.closed
          ? "linear-gradient(45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(-45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(148,163,184,0.22) 75%), linear-gradient(-45deg, transparent 75%, rgba(148,163,184,0.22) 75%)"
          : undefined,
        backgroundSize: "14px 14px",
        backgroundPosition: "0 0, 0 7px, 7px -7px, -7px 0",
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
        aria-label="Polygon crop canvas"
        title={
          isHoverClose
            ? "Click blue start point to close selection, or drag to move"
            : hoveredIndex !== -1 && draggingIndex === -1
              ? "Drag point to adjust (hold Shift to snap angles)"
              : undefined
        }
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishDrag(e, true)}
        onPointerCancel={(e) => finishDrag(e, false)}
        onPointerLeave={handlePointerLeave}
        style={{
          left: -CANVAS_PAD_PX,
          top: -CANVAS_PAD_PX,
          width: `calc(100% + ${CANVAS_PAD_PX * 2}px)`,
          height: `calc(100% + ${CANVAS_PAD_PX * 2}px)`,
        }}
        className={`absolute touch-none ${cursorClass}`}
      />
      {isHoverClose && activePoints[0] && (
        <div
          className="absolute pointer-events-none px-2 py-0.5 rounded-md bg-[#2563EB] text-white text-[10.5px] font-medium shadow-sm whitespace-nowrap -translate-x-1/2 -translate-y-full"
          style={{
            left: `${activePoints[0].x * 100}%`,
            top: `max(24px, calc(${activePoints[0].y * 100}% - 12px))`,
          }}
        >
          Click to close · Drag to move
        </div>
      )}
    </div>
  );
};
