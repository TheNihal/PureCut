import { describe, expect, it } from "vitest";
import {
  canClosePolygon,
  clampPolygonPoint,
  computePolygonBoundsPx,
  findNearestPointIndex,
  getDragSnapAnchor,
  isNearStartPoint,
  movePolygonPoint,
  snapPointWithShift,
} from "./polygonCrop";
import {
  createHistoryStack,
  pushHistory,
  redoHistory,
  undoHistory,
} from "./undoHistory";

describe("polygonCrop helpers", () => {
  it("supports unlimited polygon points and requires at least 3 to close", () => {
    expect(canClosePolygon([])).toBe(false);
    expect(canClosePolygon([{ x: 0.1, y: 0.1 }, { x: 0.5, y: 0.1 }])).toBe(false);

    // 25-point polygon (well past any fixed 6-point limit)
    const many = Array.from({ length: 25 }, (_, i) => ({
      x: 0.5 + 0.35 * Math.cos((i / 25) * Math.PI * 2),
      y: 0.5 + 0.35 * Math.sin((i / 25) * Math.PI * 2),
    }));
    expect(canClosePolygon(many)).toBe(true);
    const bounds = computePolygonBoundsPx(many, 1000, 800);
    expect(bounds.x).toBeGreaterThan(100);
    expect(bounds.y).toBeGreaterThan(80);
    expect(bounds.width).toBeGreaterThan(600);
    expect(bounds.height).toBeGreaterThan(500);
  });

  it("detects hover/click proximity on the blue starting point in display pixels", () => {
    const start = { x: 0.25, y: 0.25 };
    expect(isNearStartPoint({ x: 0.26, y: 0.25 }, start, 400, 400, 12)).toBe(true);
    expect(isNearStartPoint({ x: 0.35, y: 0.25 }, start, 400, 400, 12)).toBe(false);
  });

  it("clamps polygon coordinates inside 0..1 bounds", () => {
    expect(clampPolygonPoint({ x: -0.3, y: 1.4 })).toEqual({ x: 0, y: 1 });
  });

  it("snaps polygon segments with Shift to horizontal, vertical, and 45° angles in pixel space", () => {
    const anchor = { x: 0.2, y: 0.3 };
    // Slightly tilted horizontal line on 800x400 image -> perfectly horizontal
    const horiz = snapPointWithShift({ x: 0.6, y: 0.33 }, anchor, 800, 400);
    expect(horiz.y).toBeCloseTo(anchor.y, 10);
    expect(horiz.x).toBeGreaterThan(anchor.x);

    // Slightly tilted vertical line -> perfectly vertical
    const vert = snapPointWithShift({ x: 0.21, y: 0.8 }, anchor, 800, 400);
    expect(vert.x).toBeCloseTo(anchor.x, 10);
    expect(vert.y).toBeGreaterThan(anchor.y);

    // Diagonal near 45° on non-square 800x400 image -> exact 45° in display pixels (dxPx === dyPx)
    const diag = snapPointWithShift({ x: 0.45, y: 0.72 }, anchor, 800, 400);
    const dxPx = (diag.x - anchor.x) * 800;
    const dyPx = (diag.y - anchor.y) * 400;
    expect(Math.abs(dxPx - dyPx)).toBeLessThan(1e-6);

    // Diagonal reaching image edge stays strictly 45° in pixel space
    const edgeDiag = snapPointWithShift({ x: 0.9, y: 1.0 }, { x: 0.6, y: 0.7 }, 500, 500);
    expect(edgeDiag.y).toBeCloseTo(1, 10);
    expect(edgeDiag.x).toBeCloseTo(0.9, 6);
  });

  it("finds nearest vertex within threshold in display pixels", () => {
    const pts = [
      { x: 0.1, y: 0.1 },
      { x: 0.5, y: 0.5 },
      { x: 0.52, y: 0.5 },
    ];
    // Closest to index 2 (4px away on 400x400) vs index 1 (4px away) - slightly right picks 2
    expect(findNearestPointIndex({ x: 0.525, y: 0.5 }, pts, 400, 400, 12)).toBe(2);
    // Start point hit
    expect(findNearestPointIndex({ x: 0.11, y: 0.1 }, pts, 400, 400, 12)).toBe(0);
    // Outside threshold
    expect(findNearestPointIndex({ x: 0.9, y: 0.9 }, pts, 400, 400, 12)).toBe(-1);
  });

  it("picks the expected snap anchor while dragging open or closed polygons", () => {
    const pts = [
      { x: 0.1, y: 0.1 },
      { x: 0.5, y: 0.1 },
      { x: 0.5, y: 0.6 },
    ];
    expect(getDragSnapAnchor(pts, 1, false)).toEqual(pts[0]);
    expect(getDragSnapAnchor(pts, 2, true)).toEqual(pts[1]);
    expect(getDragSnapAnchor(pts, 0, true)).toEqual(pts[2]);
    expect(getDragSnapAnchor(pts, 0, false)).toEqual(pts[1]);
    expect(getDragSnapAnchor([pts[0]], 0, false)).toBeNull();
    expect(getDragSnapAnchor(pts, -1, false)).toBeNull();
  });

  it("moves a polygon vertex immutably and clamps to 0..1", () => {
    const pts = [
      { x: 0.2, y: 0.2 },
      { x: 0.8, y: 0.2 },
    ];
    const next = movePolygonPoint(pts, 1, { x: 1.4, y: -0.2 });
    expect(next).toEqual([
      { x: 0.2, y: 0.2 },
      { x: 1, y: 0 },
    ]);
    // Original array untouched
    expect(pts[1]).toEqual({ x: 0.8, y: 0.2 });
  });
});

describe("universal undoHistory helpers", () => {
  it("pushes, undoes, redoes, clears future on branch, and honors max depth", () => {
    let stack = createHistoryStack<string>();
    stack = pushHistory(stack, "v1", 3);
    stack = pushHistory(stack, "v2", 3);
    stack = pushHistory(stack, "v3", 3);
    stack = pushHistory(stack, "v4", 3);
    // Max depth 3 keeps v2, v3, v4
    expect(stack.past).toEqual(["v2", "v3", "v4"]);

    const u1 = undoHistory(stack, "v5");
    expect(u1.value).toBe("v4");
    expect(u1.stack.future).toEqual(["v5"]);

    const r1 = redoHistory(u1.stack, "v4");
    expect(r1.value).toBe("v5");
    expect(r1.stack.past).toEqual(["v2", "v3", "v4"]);

    const u2 = undoHistory(r1.stack, "v5");
    const branched = pushHistory(u2.stack, "v4-edit", 3);
    expect(branched.future).toEqual([]);
  });
});
