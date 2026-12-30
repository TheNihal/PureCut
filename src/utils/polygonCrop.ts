export interface PolygonPoint {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

export type PolygonExportBounds = "original" | "selection";

export interface PolygonConfig {
  points: PolygonPoint[];
  closed: boolean;
  exportBounds: PolygonExportBounds;
}

export const EMPTY_POLYGON_CONFIG: PolygonConfig = {
  points: [],
  closed: false,
  exportBounds: "original",
};

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function clampPolygonPoint(pt: PolygonPoint): PolygonPoint {
  return {
    x: Math.max(0, Math.min(1, pt.x)),
    y: Math.max(0, Math.min(1, pt.y)),
  };
}

/**
 * Constrains a cursor point relative to the previous anchor point to the
 * nearest angle increment (default 45°: horizontal, vertical, and 45° diagonals)
 * in display pixel space so angles look visually straight on non-square images.
 */
export function snapPointWithShift(
  cursor: PolygonPoint,
  anchor: PolygonPoint,
  displayWidth: number,
  displayHeight: number,
  stepDeg = 45,
): PolygonPoint {
  const w = Math.max(1, displayWidth);
  const h = Math.max(1, displayHeight);
  const dx = (cursor.x - anchor.x) * w;
  const dy = (cursor.y - anchor.y) * h;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-6) return clampPolygonPoint(cursor);

  const stepRad = (stepDeg * Math.PI) / 180;
  const angle = Math.atan2(dy, dx);
  const snappedAngle = Math.round(angle / stepRad) * stepRad;
  let ux = Math.cos(snappedAngle);
  let uy = Math.sin(snappedAngle);
  if (Math.abs(ux) < 1e-12) ux = 0;
  if (Math.abs(uy) < 1e-12) uy = 0;

  let maxDist = dist;
  if (ux > 0) maxDist = Math.min(maxDist, ((1 - anchor.x) * w) / ux);
  else if (ux < 0) maxDist = Math.min(maxDist, ((0 - anchor.x) * w) / ux);
  if (uy > 0) maxDist = Math.min(maxDist, ((1 - anchor.y) * h) / uy);
  else if (uy < 0) maxDist = Math.min(maxDist, ((0 - anchor.y) * h) / uy);
  maxDist = Math.max(0, maxDist);

  return clampPolygonPoint({
    x: anchor.x + (ux * maxDist) / w,
    y: anchor.y + (uy * maxDist) / h,
  });
}

export function canClosePolygon(points: readonly PolygonPoint[]): boolean {
  return points.length >= 3;
}

export function isNearStartPoint(
  cursor: PolygonPoint,
  startPoint: PolygonPoint,
  displayWidth: number,
  displayHeight: number,
  thresholdPx = 12,
): boolean {
  const dx = (cursor.x - startPoint.x) * Math.max(1, displayWidth);
  const dy = (cursor.y - startPoint.y) * Math.max(1, displayHeight);
  return Math.hypot(dx, dy) <= thresholdPx;
}

/**
 * Returns the index of the closest polygon vertex within `thresholdPx`
 * (measured in display pixels), or `-1` if no vertex is hit.
 */
export function findNearestPointIndex(
  cursor: PolygonPoint,
  points: readonly PolygonPoint[],
  displayWidth: number,
  displayHeight: number,
  thresholdPx = 12,
): number {
  const w = Math.max(1, displayWidth);
  const h = Math.max(1, displayHeight);
  let bestIdx = -1;
  let bestDist = thresholdPx;
  for (let i = 0; i < points.length; i++) {
    const dx = (cursor.x - points[i].x) * w;
    const dy = (cursor.y - points[i].y) * h;
    const dist = Math.hypot(dx, dy);
    if (dist <= bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Returns the neighboring anchor point used for Shift 0°/45°/90° angle snapping
 * while dragging vertex `index`, or `null` when no neighbor exists.
 */
export function getDragSnapAnchor(
  points: readonly PolygonPoint[],
  index: number,
  closed: boolean,
): PolygonPoint | null {
  if (points.length < 2 || index < 0 || index >= points.length) return null;
  if (index > 0) return points[index - 1];
  return closed ? points[points.length - 1] : points[1];
}

export function movePolygonPoint(
  points: readonly PolygonPoint[],
  index: number,
  nextPoint: PolygonPoint,
): PolygonPoint[] {
  if (index < 0 || index >= points.length) return [...points];
  const clamped = clampPolygonPoint(nextPoint);
  const out = [...points];
  out[index] = clamped;
  return out;
}

export function computePolygonBoundsPx(
  points: readonly PolygonPoint[],
  imgWidth: number,
  imgHeight: number,
): PixelRect {
  const safeW = Math.max(1, imgWidth);
  const safeH = Math.max(1, imgHeight);
  if (points.length === 0) {
    return { x: 0, y: 0, width: safeW, height: safeH };
  }
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const p of points) {
    const cx = Math.max(0, Math.min(1, p.x));
    const cy = Math.max(0, Math.min(1, p.y));
    if (cx < minX) minX = cx;
    if (cy < minY) minY = cy;
    if (cx > maxX) maxX = cx;
    if (cy > maxY) maxY = cy;
  }
  const x = Math.floor(minX * safeW);
  const y = Math.floor(minY * safeH);
  const right = Math.min(safeW, Math.ceil(maxX * safeW));
  const bottom = Math.min(safeH, Math.ceil(maxY * safeH));
  return {
    x,
    y,
    width: Math.max(1, right - x),
    height: Math.max(1, bottom - y),
  };
}

/**
 * Builds a lightweight native Canvas Path2D with straight line segments only.
 */
export function buildPolygonPath2D(
  points: readonly PolygonPoint[],
  canvasWidth: number,
  canvasHeight: number,
  closed: boolean,
): Path2D {
  const path = new Path2D();
  if (points.length === 0) return path;
  path.moveTo(points[0].x * canvasWidth, points[0].y * canvasHeight);
  for (let i = 1; i < points.length; i++) {
    path.lineTo(points[i].x * canvasWidth, points[i].y * canvasHeight);
  }
  if (closed && points.length >= 3) {
    path.closePath();
  }
  return path;
}
