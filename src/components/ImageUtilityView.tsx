import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CheckCircle2,
  FlipHorizontal2,
  FlipVertical2,
  FolderOpen,
  Grid2x2,
  IdCard,
  Image as ImageIcon,
  Images,
  Layers,
  Lock,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  Pentagon,
  RectangleHorizontal,
  RotateCcw,
  RotateCw,
  Scan,
  Sparkles,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import { fmtSize } from "../utils/media";
import {
  BatchImageAction,
  computeCropResizePlan,
  computePrintSheetLayout,
  CropAspectOption,
  CropHandle,
  CropResizeUnit,
  fitCropRectToRatio,
  getEffectiveDimensions,
  getOptionalCropRatio,
  getPassportDimensionsMm,
  getSmartCropRatio,
  ImageUtilityItem,
  ImageUtilityOutputFormat,
  ImageUtilityQuality,
  ImageUtilityState,
  ImageUtilitySubMode,
  mmToPixels,
  NormalizedCropRect,
  PASSPORT_PRESETS,
  PassportBgOption,
  PassportPresetId,
  PRINT_PAPER_PRESETS,
  PrintPaperId,
  pxToMm,
  QUICK_SIZE_PRESETS,
  QuickSizePreset,
  resizeCropRectByHandle,
  ResizeFitMode,
  SMART_CROP_ASPECTS,
  SmartCropAspect,
} from "../utils/imageUtility";
import { analyzeImageSmartCrop, loadImageElement } from "../utils/imageUtilityEngine";
import {
  computePolygonBoundsPx,
  EMPTY_POLYGON_CONFIG,
  PolygonExportBounds,
} from "../utils/polygonCrop";
import { PolygonCropOverlay } from "./PolygonCropOverlay";
import { PerspectiveQuadOverlay } from "./PerspectiveQuadOverlay";
import {
  computeStraightenSize,
  DEFAULT_INSET_QUAD,
  isConvexQuad,
  orderQuadCorners,
  QuadCorners,
  STRAIGHTEN_ASPECT_PRESETS,
  StraightenAspectPreset,
  StraightenOutputRotation,
  StraightenUpscale,
  WarpSampler,
} from "../utils/perspectiveWarp";
import {
  detectQuadFromPreviewUrl,
  renderStraightenedBlob,
} from "../utils/perspectiveWarpClient";

interface ImageUtilityViewProps {
  state: ImageUtilityState;
  onChange: (patch: Partial<ImageUtilityState>) => void;
  onBrowseImages: (append?: boolean) => void;
  onRemoveItem: (id: string) => void;
  onClearAll: () => void;
  onApplyExport?: () => void;
  busy: boolean;
}

const IS_TAURI_RUNTIME =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const SUB_MODES: Array<{
  id: ImageUtilitySubMode;
  label: string;
  sub: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "crop-resize", label: "Crop & Resize", sub: "Crop, resize & cutout", icon: Maximize2 },
  { id: "passport", label: "Passport & ID", sub: "Official mm / in sizes", icon: IdCard },
  { id: "sheet", label: "Print Sheet", sub: "Multi-copy paper grid", icon: Grid2x2 },
  {
    id: "batch",
    label: "Batch Process",
    sub: IS_TAURI_RUNTIME ? "Multiple images at once" : "Multiple images & ZIP",
    icon: Layers,
  },
];

const CROP_HANDLES: Array<{
  id: Exclude<CropHandle, "move">;
  className: string;
  innerClass: string;
  cursor: string;
}> = [
  {
    id: "nw",
    className: "top-0 left-0 -translate-x-1/2 -translate-y-1/2 w-5 h-5",
    innerClass: "w-3 h-3 rounded-full bg-white border-2 border-[var(--accent)] shadow-sm",
    cursor: "nwse-resize",
  },
  {
    id: "ne",
    className: "top-0 right-0 translate-x-1/2 -translate-y-1/2 w-5 h-5",
    innerClass: "w-3 h-3 rounded-full bg-white border-2 border-[var(--accent)] shadow-sm",
    cursor: "nesw-resize",
  },
  {
    id: "sw",
    className: "bottom-0 left-0 -translate-x-1/2 translate-y-1/2 w-5 h-5",
    innerClass: "w-3 h-3 rounded-full bg-white border-2 border-[var(--accent)] shadow-sm",
    cursor: "nesw-resize",
  },
  {
    id: "se",
    className: "bottom-0 right-0 translate-x-1/2 translate-y-1/2 w-5 h-5",
    innerClass: "w-3 h-3 rounded-full bg-white border-2 border-[var(--accent)] shadow-sm",
    cursor: "nwse-resize",
  },
  {
    id: "n",
    className: "top-0 left-1/2 -translate-x-1/2 -translate-y-1/2 w-8 h-4",
    innerClass: "w-5 h-1.5 rounded-full bg-white border border-[var(--accent)] shadow-sm",
    cursor: "ns-resize",
  },
  {
    id: "s",
    className: "bottom-0 left-1/2 -translate-x-1/2 translate-y-1/2 w-8 h-4",
    innerClass: "w-5 h-1.5 rounded-full bg-white border border-[var(--accent)] shadow-sm",
    cursor: "ns-resize",
  },
  {
    id: "w",
    className: "top-1/2 left-0 -translate-x-1/2 -translate-y-1/2 w-4 h-8",
    innerClass: "w-1.5 h-5 rounded-full bg-white border border-[var(--accent)] shadow-sm",
    cursor: "ew-resize",
  },
  {
    id: "e",
    className: "top-1/2 right-0 translate-x-1/2 -translate-y-1/2 w-4 h-8",
    innerClass: "w-1.5 h-5 rounded-full bg-white border border-[var(--accent)] shadow-sm",
    cursor: "ew-resize",
  },
];

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundImage:
    "repeating-conic-gradient(rgba(148,163,184,0.28) 0% 25%, transparent 0% 50%)",
  backgroundSize: "14px 14px",
};

const BG_SWATCHES: Array<{ id: PassportBgOption; label: string; color: string }> = [
  { id: "original", label: "Orig", color: "transparent" },
  { id: "#FFFFFF", label: "White", color: "#FFFFFF" },
  { id: "#F8F7F4", label: "Ivory", color: "#F8F7F4" },
  { id: "#DCEBFF", label: "Blue", color: "#DCEBFF" },
  { id: "#E5E7EB", label: "Gray", color: "#E5E7EB" },
];

function getActiveItem(state: ImageUtilityState): ImageUtilityItem | null {
  if (state.items.length === 0) return null;
  if (state.focusedId) {
    const found = state.items.find((i) => i.id === state.focusedId);
    if (found) return found;
  }
  return state.items[0];
}

export const ImageUtilityView: React.FC<ImageUtilityViewProps> = ({
  state,
  onChange,
  onBrowseImages,
  onRemoveItem,
  onClearAll,
  onApplyExport,
  busy,
}) => {
  const activeItem = getActiveItem(state);
  const { subMode, smartCrop, resize, passport, sheet, batch } = state;

  const [detecting, setDetecting] = useState(false);
  const [energyData, setEnergyData] = useState<{
    grid: Float32Array;
    gridW: number;
    gridH: number;
    itemId: string;
    transformKey: string;
  } | null>(null);
  const heatmapRef = useRef<HTMLCanvasElement | null>(null);
  const [draftCrop, setDraftCrop] = useState<NormalizedCropRect | null>(null);
  const draftCropRef = useRef<NormalizedCropRect | null>(null);
  const [widthInput, setWidthInput] = useState("");
  const [heightInput, setHeightInput] = useState("");
  const [editingDim, setEditingDim] = useState<"w" | "h" | null>(null);
  const [transformedUrl, setTransformedUrl] = useState<string | null>(null);

  // Full-window Focus Mode state (shared across Polygon Crop, Straighten, and Crop & Resize)
  const [focusExpanded, setFocusExpanded] = useState(false);

  // Straighten (CamScanner-style 4-corner perspective flatten) UI state
  const [straightenDetecting, setStraightenDetecting] = useState(false);
  const [straightenMsg, setStraightenMsg] = useState<string | null>(null);
  const [flattenedPreviewUrl, setFlattenedPreviewUrl] = useState<string | null>(null);
  const [flattenedLoading, setFlattenedLoading] = useState(false);
  const flattenSeqRef = useRef(0);
  const smartCropRef = useRef(smartCrop);
  smartCropRef.current = smartCrop;
  const [focusView, setFocusView] = useState<{ zoom: number; panX: number; panY: number }>({
    zoom: 1,
    panX: 0,
    panY: 0,
  });
  const [focusStageSize, setFocusStageSize] = useState<{ w: number; h: number }>({ w: 960, h: 560 });
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const focusStageRef = useRef<HTMLDivElement | null>(null);
  const panDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const transformKey = `${resize.rotation}|${resize.flipH ? 1 : 0}|${resize.flipV ? 1 : 0}`;
  const isTransformed = resize.rotation !== 0 || resize.flipH || resize.flipV;

  const dragRef = useRef<{
    mode: "crop" | "passport-move";
    handle?: CropHandle;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    originCrop?: NormalizedCropRect;
    boxW: number;
    boxH: number;
  } | null>(null);

  // Build lightweight transformed preview only when rotated/flipped so crop handles align 1:1 without clipping
  useEffect(() => {
    if (!activeItem || !isTransformed) {
      setTransformedUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;
    (async () => {
      try {
        const img = await loadImageElement(activeItem.previewUrl);
        if (cancelled) return;
        const naturalW = img.naturalWidth || activeItem.width;
        const naturalH = img.naturalHeight || activeItem.height;
        const maxPreview = focusExpanded ? 2048 : 1280;
        const scale = Math.min(1, maxPreview / Math.max(naturalW, naturalH));
        const sw = Math.max(1, Math.round(naturalW * scale));
        const sh = Math.max(1, Math.round(naturalH * scale));
        const rotated = resize.rotation === 90 || resize.rotation === 270;

        const canvas = document.createElement("canvas");
        canvas.width = rotated ? sh : sw;
        canvas.height = rotated ? sw : sh;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate((resize.rotation * Math.PI) / 180);
        ctx.scale(resize.flipH ? -1 : 1, resize.flipV ? -1 : 1);
        ctx.drawImage(img, -sw / 2, -sh / 2, sw, sh);

        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, "image/png"),
        );
        canvas.width = 0;
        canvas.height = 0;
        if (!blob || cancelled) return;
        createdUrl = URL.createObjectURL(blob);
        setTransformedUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return createdUrl;
        });
      } catch {
        // Ignore transient decode errors
      }
    })();

    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [activeItem?.id, activeItem?.previewUrl, activeItem?.width, activeItem?.height, focusExpanded, isTransformed, resize.rotation, resize.flipH, resize.flipV]);

  // Clear local draft crop & straighten preview when switching images
  useEffect(() => {
    draftCropRef.current = null;
    setDraftCrop(null);
    setStraightenMsg(null);
    setFlattenedPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }, [activeItem?.id]);

  // Run lightweight Auto-Detect once when entering Straighten on a new image
  const runStraightenAutoDetect = async (item: ImageUtilityItem) => {
    setStraightenDetecting(true);
    setStraightenMsg(null);
    try {
      const det = await detectQuadFromPreviewUrl(item.previewUrl, item.width, item.height);
      const curSC = smartCropRef.current;
      if (det && isConvexQuad(det.corners)) {
        onChange({
          smartCrop: {
            ...curSC,
            straighten: {
              ...curSC.straighten,
              corners: det.corners,
              initialized: true,
              autoDetected: true,
            },
          },
        });
        setStraightenMsg(`Auto-detected corners (${Math.round(det.confidence * 100)}% confidence) — drag to fine-tune`);
      } else {
        onChange({
          smartCrop: {
            ...curSC,
            straighten: {
              ...curSC.straighten,
              corners: DEFAULT_INSET_QUAD.map((p) => ({ ...p })) as QuadCorners,
              initialized: true,
              autoDetected: false,
            },
          },
        });
        setStraightenMsg("No clear document edge found — drag the 4 corners onto the edges");
      }
    } catch {
      const curSC = smartCropRef.current;
      onChange({
        smartCrop: {
          ...curSC,
          straighten: {
            ...curSC.straighten,
            corners: DEFAULT_INSET_QUAD.map((p) => ({ ...p })) as QuadCorners,
            initialized: true,
            autoDetected: false,
          },
        },
      });
      setStraightenMsg("Drag the 4 corners onto the edges to straighten");
    } finally {
      setStraightenDetecting(false);
    }
  };

  useEffect(() => {
    if (
      !activeItem ||
      subMode !== "crop-resize" ||
      smartCrop.cropToolMode !== "straighten" ||
      smartCrop.straighten.initialized ||
      straightenDetecting
    ) {
      return;
    }
    void runStraightenAutoDetect(activeItem);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeItem?.id, subMode, smartCrop.cropToolMode, smartCrop.straighten.initialized]);

  // Render live flattened preview in Web Worker (<=1200px) when toggled to "Flattened"
  useEffect(() => {
    const active =
      activeItem &&
      subMode === "crop-resize" &&
      smartCrop.cropToolMode === "straighten" &&
      smartCrop.straighten.previewMode === "flattened" &&
      isConvexQuad(smartCrop.straighten.corners);
    if (!active || !activeItem) {
      setFlattenedLoading(false);
      return;
    }
    const seq = ++flattenSeqRef.current;
    setFlattenedLoading(true);
    const st = smartCrop.straighten;
    const timer = window.setTimeout(() => {
      void renderStraightenedBlob(
        activeItem.previewUrl,
        activeItem.width,
        activeItem.height,
        st,
        "image/jpeg",
        0.88,
        1200,
      )
        .then(({ blob }) => {
          if (flattenSeqRef.current !== seq) return;
          const url = URL.createObjectURL(blob);
          setFlattenedPreviewUrl((prev) => {
            if (prev) URL.revokeObjectURL(prev);
            return url;
          });
        })
        .catch(() => {
          // Keep last preview cleanly on transient errors
        })
        .finally(() => {
          if (flattenSeqRef.current === seq) {
            setFlattenedLoading(false);
          }
        });
    }, 120);
    return () => {
      window.clearTimeout(timer);
    };
  }, [
    activeItem?.id,
    activeItem?.previewUrl,
    activeItem?.width,
    activeItem?.height,
    subMode,
    smartCrop.cropToolMode,
    smartCrop.straighten.previewMode,
    smartCrop.straighten.corners,
    smartCrop.straighten.aspectPreset,
    smartCrop.straighten.sampler,
    smartCrop.straighten.outputRotation,
    smartCrop.straighten.sharpenPct,
  ]);

  useEffect(() => {
    return () => {
      setFlattenedPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    };
  }, []);

  // Auto-close Focus Mode if item cleared or switched to another sub-mode
  useEffect(() => {
    if (!activeItem || subMode !== "crop-resize") {
      setFocusExpanded(false);
    }
  }, [activeItem, subMode]);

  // Reset zoom/pan on Focus Mode open/close & handle Escape + Space pan + body scroll lock
  useEffect(() => {
    if (!focusExpanded) {
      setSpaceHeld(false);
      setIsPanning(false);
      panDragRef.current = null;
      return;
    }
    setFocusView({ zoom: 1, panX: 0, panY: 0 });
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setFocusExpanded(false);
        return;
      }
      if (e.code === "Space" && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        setSpaceHeld(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        setSpaceHeld(false);
        setIsPanning(false);
        panDragRef.current = null;
      }
    };
    const onBlur = () => {
      setSpaceHeld(false);
      setIsPanning(false);
      panDragRef.current = null;
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [focusExpanded]);

  // Measure Focus Mode viewport stage dynamically
  useEffect(() => {
    if (!focusExpanded) return;
    const el = focusStageRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      if (r.width >= 40 && r.height >= 40) {
        setFocusStageSize({ w: r.width, h: r.height });
      }
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [focusExpanded]);

  const effectiveDims = activeItem
    ? getEffectiveDimensions(activeItem.width, activeItem.height, resize.rotation)
    : { width: 1, height: 1 };

  const activeCrop = draftCrop ?? resize.crop;

  const livePlan = useMemo(
    () =>
      computeCropResizePlan(effectiveDims.width, effectiveDims.height, {
        ...resize,
        crop: activeCrop,
      }),
    [effectiveDims.width, effectiveDims.height, resize, activeCrop],
  );

  // Sync W/H text fields when not actively typing inside them
  const displayOutW = resize.outputOverride ? resize.width : livePlan.outputWidth;
  const displayOutH = resize.outputOverride ? resize.height : livePlan.outputHeight;
  useEffect(() => {
    if (editingDim !== "w") {
      setWidthInput(
        resize.unit === "mm"
          ? String(pxToMm(displayOutW, resize.dpi))
          : String(displayOutW),
      );
    }
    if (editingDim !== "h") {
      setHeightInput(
        resize.unit === "mm"
          ? String(pxToMm(displayOutH, resize.dpi))
          : String(displayOutH),
      );
    }
  }, [displayOutW, displayOutH, resize.unit, resize.dpi, editingDim]);

  const runSmartDetect = async (
    item: ImageUtilityItem,
    aspectOpt: CropAspectOption = resize.aspect,
    paddingPct: number = resize.paddingPct,
    overrideResize?: Partial<typeof resize>,
  ) => {
    const effectiveAspect: SmartCropAspect =
      aspectOpt !== "free"
        ? aspectOpt
        : (() => {
            if (resize.outputOverride && resize.height > 0) {
              const r = resize.width / resize.height;
              const best = SMART_CROP_ASPECTS.reduce((prev, cur) =>
                Math.abs(cur.ratio - r) < Math.abs(prev.ratio - r) ? cur : prev,
              );
              return best.id;
            }
            return "1:1";
          })();

    setDetecting(true);
    try {
      const result = await analyzeImageSmartCrop(
        item.previewUrl,
        item.width,
        item.height,
        effectiveAspect,
        paddingPct,
        {
          rotation: resize.rotation,
          flipH: resize.flipH,
          flipV: resize.flipV,
        },
      );
      setEnergyData({
        grid: result.energyGrid,
        gridW: result.gridW,
        gridH: result.gridH,
        itemId: item.id,
        transformKey,
      });
      onChange({
        resize: {
          ...state.resize,
          ...overrideResize,
          aspect: aspectOpt === "free" ? effectiveAspect : aspectOpt,
          paddingPct,
          crop: result.crop,
          autoDetected: true,
        },
      });
    } finally {
      setDetecting(false);
    }
  };

  // Draw saliency heatmap overlay when enabled and aligned with active transform
  useEffect(() => {
    const canvas = heatmapRef.current;
    if (
      !canvas ||
      !resize.showHeatmap ||
      !energyData ||
      energyData.itemId !== activeItem?.id ||
      energyData.transformKey !== transformKey
    ) {
      return;
    }
    canvas.width = energyData.gridW;
    canvas.height = energyData.gridH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const imgData = ctx.createImageData(energyData.gridW, energyData.gridH);
    for (let i = 0; i < energyData.grid.length; i++) {
      const v = Math.max(0, Math.min(1, energyData.grid[i]));
      const idx = i * 4;
      imgData.data[idx] = Math.round(255 * Math.min(1, v * 1.4));
      imgData.data[idx + 1] = Math.round(255 * (1 - Math.abs(v - 0.5) * 1.8));
      imgData.data[idx + 2] = Math.round(255 * (1 - v));
      imgData.data[idx + 3] = Math.round(v * 145);
    }
    ctx.putImageData(imgData, 0, 0);
  }, [activeItem?.id, energyData, focusExpanded, resize.showHeatmap, transformKey]);

  const passportDims = useMemo(() => getPassportDimensionsMm(passport), [passport]);
  const passportPxW = mmToPixels(passportDims.widthMm, passport.dpi);
  const passportPxH = mmToPixels(passportDims.heightMm, passport.dpi);

  const paperPreset =
    PRINT_PAPER_PRESETS.find((p) => p.id === sheet.paperId) ?? PRINT_PAPER_PRESETS[0];
  const sheetLayout = useMemo(
    () =>
      computePrintSheetLayout(
        paperPreset.widthMm,
        paperPreset.heightMm,
        passportDims.widthMm,
        passportDims.heightMm,
        sheet.dpi,
        sheet.marginMm,
        sheet.gapMm,
        sheet.copies,
      ),
    [
      paperPreset.widthMm,
      paperPreset.heightMm,
      passportDims.widthMm,
      passportDims.heightMm,
      sheet.dpi,
      sheet.marginMm,
      sheet.gapMm,
      sheet.copies,
    ],
  );

  const straightenSize = useMemo(
    () =>
      computeStraightenSize(
        activeItem?.width ?? 1000,
        activeItem?.height ?? 1000,
        smartCrop.straighten.corners,
        {
          aspectPreset: smartCrop.straighten.aspectPreset,
          upscale: smartCrop.straighten.upscale,
          outputRotation: smartCrop.straighten.outputRotation,
          hasSharpen: smartCrop.straighten.sharpenPct > 0,
        },
      ),
    [
      activeItem?.width,
      activeItem?.height,
      smartCrop.straighten.corners,
      smartCrop.straighten.aspectPreset,
      smartCrop.straighten.upscale,
      smartCrop.straighten.outputRotation,
      smartCrop.straighten.sharpenPct,
    ],
  );

  if (!activeItem) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 gap-4">
        <button
          type="button"
          onClick={() => onBrowseImages(false)}
          className="w-full max-w-lg rounded-2xl border-2 border-dashed border-[var(--border-strong)] hover:border-[var(--accent)] bg-[var(--bg-surface)]/55 hover:bg-[var(--accent-soft)]/20 p-8 text-center space-y-4 ui-transition cursor-pointer group"
        >
          <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center mx-auto group-hover:scale-105 ui-transition">
            <Images className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              Drop image(s) here for Image Utility
            </h2>
            <p className="text-[13px] text-[var(--text-secondary)]">
              Smart subject crop, exact resize, passport &amp; ID photos, print sheets, and batch processing — all processed locally.
            </p>
          </div>
          <span className="h-9 px-4 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-medium inline-flex items-center gap-2 shadow-xs">
            <Upload className="w-4 h-4" />
            Choose Image(s)…
          </span>
        </button>
      </div>
    );
  }

  const switchSubMode = (nextMode: ImageUtilitySubMode) => {
    const stem =
      nextMode === "crop-resize"
        ? smartCrop.cropToolMode === "polygon"
          ? `${activeItem.stem}_polygon`
          : `${activeItem.stem}_edited`
        : nextMode === "passport"
          ? `${activeItem.stem}_passport`
          : nextMode === "sheet"
            ? `${activeItem.stem}_sheet`
            : `${activeItem.stem}_batch`;
    onChange({ subMode: nextMode, outputStem: stem });
  };

  const applyQuickPreset = (preset: QuickSizePreset) => {
    if (preset.mode === "original") {
      onChange({
        resize: {
          ...resize,
          width: effectiveDims.width,
          height: effectiveDims.height,
          crop: { x: 0, y: 0, w: 1, h: 1 },
          outputOverride: false,
          aspect: "free",
          activePresetId: "orig",
          presetEdge: 0,
          autoDetected: false,
        },
      });
      return;
    }

    if (preset.mode === "long-edge") {
      const ratio = effectiveDims.width / Math.max(1, effectiveDims.height);
      const nextW =
        effectiveDims.width >= effectiveDims.height
          ? preset.width
          : Math.max(1, Math.round(preset.width * ratio));
      const nextH =
        effectiveDims.width >= effectiveDims.height
          ? Math.max(1, Math.round(preset.width / ratio))
          : preset.width;
      onChange({
        resize: {
          ...resize,
          width: nextW,
          height: nextH,
          outputOverride: true,
          lockAspect: true,
          aspect: "free",
          crop: { x: 0, y: 0, w: 1, h: 1 },
          activePresetId: preset.id,
          presetEdge: preset.width,
          autoDetected: false,
        },
      });
      return;
    }

    // Exact preset (e.g. 300×300, 1080×1080, 1080×1350, 1920×1080, 1080×1920)
    const targetRatio = preset.width / Math.max(1, preset.height);
    const srcRatio = effectiveDims.width / Math.max(1, effectiveDims.height);
    const mismatch = Math.abs(srcRatio - targetRatio) > 0.01;
    const cx = resize.crop.x + resize.crop.w / 2;
    const cy = resize.crop.y + resize.crop.h / 2;
    const nextCrop = fitCropRectToRatio(
      effectiveDims.width,
      effectiveDims.height,
      targetRatio,
      cx,
      cy,
    );
    const matchingAspect = SMART_CROP_ASPECTS.find(
      (a) => Math.abs(a.ratio - targetRatio) < 0.01,
    );
    onChange({
      resize: {
        ...resize,
        width: preset.width,
        height: preset.height,
        outputOverride: true,
        lockAspect: true,
        fitMode: mismatch ? "cover" : resize.fitMode,
        aspect: matchingAspect ? matchingAspect.id : "free",
        crop: nextCrop,
        activePresetId: preset.id,
        presetEdge: 0,
      },
    });
  };

  const applyAspectOption = (aspectOpt: CropAspectOption) => {
    if (aspectOpt === "free") {
      onChange({
        resize: {
          ...resize,
          aspect: "free",
          lockAspect: false,
          activePresetId: "custom",
        },
      });
      return;
    }
    const targetRatio = getSmartCropRatio(aspectOpt);
    const cx = resize.crop.x + resize.crop.w / 2;
    const cy = resize.crop.y + resize.crop.h / 2;
    const nextCrop = fitCropRectToRatio(
      effectiveDims.width,
      effectiveDims.height,
      targetRatio,
      cx,
      cy,
    );
    const nextOutW = resize.outputOverride
      ? resize.width
      : Math.max(1, Math.round(nextCrop.w * effectiveDims.width));
    const nextOutH = resize.outputOverride
      ? Math.max(1, Math.round(resize.width / targetRatio))
      : Math.max(1, Math.round(nextCrop.h * effectiveDims.height));

    onChange({
      resize: {
        ...resize,
        aspect: aspectOpt,
        lockAspect: true,
        fitMode: "cover",
        crop: nextCrop,
        width: nextOutW,
        height: nextOutH,
        activePresetId: "custom",
      },
    });
  };

  const commitDimensionInput = (axis: "w" | "h", raw: string) => {
    const parsed = parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    const pxVal =
      resize.unit === "mm"
        ? mmToPixels(Math.max(1, Math.min(2000, parsed)), resize.dpi)
        : Math.max(1, Math.min(10000, Math.round(parsed)));

    const currentW = resize.outputOverride ? resize.width : livePlan.outputWidth;
    const currentH = resize.outputOverride ? resize.height : livePlan.outputHeight;
    const lockedRatioValue =
      resize.aspect !== "free"
        ? getSmartCropRatio(resize.aspect)
        : currentW / Math.max(1, currentH);

    let nextW = currentW;
    let nextH = currentH;
    if (axis === "w") {
      nextW = pxVal;
      if (resize.lockAspect) {
        nextH = Math.max(1, Math.min(10000, Math.round(pxVal / Math.max(0.01, lockedRatioValue))));
      }
    } else {
      nextH = pxVal;
      if (resize.lockAspect) {
        nextW = Math.max(1, Math.min(10000, Math.round(pxVal * lockedRatioValue)));
      }
    }

    const targetRatio = nextW / Math.max(1, nextH);
    const srcRatio = effectiveDims.width / Math.max(1, effectiveDims.height);
    const mismatch = Math.abs(srcRatio - targetRatio) > 0.01;
    const cx = resize.crop.x + resize.crop.w / 2;
    const cy = resize.crop.y + resize.crop.h / 2;
    const nextCrop =
      resize.fitMode === "cover" || mismatch
        ? fitCropRectToRatio(effectiveDims.width, effectiveDims.height, targetRatio, cx, cy)
        : resize.crop;

    const matchingAspect = SMART_CROP_ASPECTS.find(
      (a) => Math.abs(a.ratio - targetRatio) < 0.01,
    );
    onChange({
      resize: {
        ...resize,
        width: nextW,
        height: nextH,
        outputOverride: true,
        fitMode: mismatch && !resize.lockAspect && resize.fitMode === "contain" ? "contain" : resize.fitMode,
        aspect: matchingAspect ? matchingAspect.id : "free",
        crop: resize.fitMode === "cover" ? nextCrop : resize.crop,
        activePresetId: "custom",
        presetEdge: 0,
      },
    });
  };

  const rotateBy = (delta: 90 | 270) => {
    const nextRot = (((resize.rotation + delta) % 360) as 0 | 90 | 180 | 270);
    const nextEff = getEffectiveDimensions(activeItem.width, activeItem.height, nextRot);
    const targetRatio =
      resize.aspect !== "free"
        ? getSmartCropRatio(resize.aspect)
        : resize.outputOverride
          ? resize.width / Math.max(1, resize.height)
          : null;
    const nextCrop = targetRatio
      ? fitCropRectToRatio(nextEff.width, nextEff.height, targetRatio)
      : { x: 0, y: 0, w: 1, h: 1 };
    onChange({
      resize: {
        ...resize,
        rotation: nextRot,
        crop: nextCrop,
        width: resize.outputOverride ? resize.width : nextEff.width,
        height: resize.outputOverride ? resize.height : nextEff.height,
        autoDetected: false,
      },
    });
  };

  const lockedDragRatio = (() => {
    const optRatio = getOptionalCropRatio(resize.aspect);
    if (optRatio) return optRatio;
    if (resize.outputOverride && resize.fitMode === "cover" && resize.height > 0) {
      return resize.width / resize.height;
    }
    return null;
  })();

  const cropPxW = Math.max(1, Math.round(activeCrop.w * effectiveDims.width));
  const cropPxH = Math.max(1, Math.round(activeCrop.h * effectiveDims.height));
  const cropPxX = Math.round(activeCrop.x * effectiveDims.width);
  const cropPxY = Math.round(activeCrop.y * effectiveDims.height);
  const previewImageSrc = isTransformed && transformedUrl ? transformedUrl : activeItem.previewUrl;

  const isTargetFramePreview =
    resize.outputOverride && (resize.fitMode === "contain" || resize.fitMode === "stretch");

  // Compute crisp target frame dimensions inside 480×185 for Contain/Stretch preview
  const targetFrameSize = (() => {
    const maxW = 480;
    const maxH = 185;
    const outRatio = livePlan.outputWidth / Math.max(1, livePlan.outputHeight);
    let w = maxW;
    let h = w / outRatio;
    if (h > maxH) {
      h = maxH;
      w = h * outRatio;
    }
    return { w: Math.max(48, Math.round(w)), h: Math.max(48, Math.round(h)) };
  })();

  const hintLabel = (() => {
    if (resize.unit === "mm") {
      const wMm = pxToMm(livePlan.outputWidth, resize.dpi);
      const hMm = pxToMm(livePlan.outputHeight, resize.dpi);
      return `${wMm} × ${hMm} mm (${livePlan.outputWidth} × ${livePlan.outputHeight} px)`;
    }
    if (draftCrop && resize.outputOverride && (cropPxW !== livePlan.outputWidth || cropPxH !== livePlan.outputHeight)) {
      return `${cropPxW} × ${cropPxH} → ${livePlan.outputWidth} × ${livePlan.outputHeight} px`;
    }
    return `${livePlan.outputWidth} × ${livePlan.outputHeight} px`;
  })();

  const clampZoom = (z: number) => Math.max(1, Math.min(6, Math.round(z * 100) / 100));

  const setZoomByFactor = (factor: number) => {
    setFocusView((prev) => {
      const nextZoom = clampZoom(prev.zoom * factor);
      if (nextZoom <= 1) return { zoom: 1, panX: 0, panY: 0 };
      const ratio = nextZoom / Math.max(1, prev.zoom);
      return { zoom: nextZoom, panX: prev.panX * ratio, panY: prev.panY * ratio };
    });
  };

  const resetFocusView = () => {
    setFocusView({ zoom: 1, panX: 0, panY: 0 });
  };

  // Compute real pixel dimensions for Focus Mode so dots, handles & canvas stay razor sharp at any zoom
  const getFocusDisplaySize = (srcW: number, srcH: number) => {
    const availW = Math.max(160, focusStageSize.w - 64);
    const availH = Math.max(160, focusStageSize.h - 64);
    const ratio = srcW / Math.max(1, srcH);
    const baseW = availW / availH > ratio ? availH * ratio : availW;
    const baseH = baseW / ratio;
    return {
      width: Math.max(48, Math.round(baseW * focusView.zoom)),
      height: Math.max(48, Math.round(baseH * focusView.zoom)),
    };
  };

  const focusImageSize = getFocusDisplaySize(effectiveDims.width, effectiveDims.height);
  const focusPolygonSize = getFocusDisplaySize(activeItem.width, activeItem.height);
  const focusTargetFrameSize = getFocusDisplaySize(livePlan.outputWidth, livePlan.outputHeight);

  const straightenValid = isConvexQuad(smartCrop.straighten.corners);
  const focusFlattenedSize = getFocusDisplaySize(straightenSize.width, straightenSize.height);
  const isPolygonTabActive =
    smartCrop.cropToolMode === "polygon" || smartCrop.cropToolMode === "straighten";
  const isCropTabActive = !isPolygonTabActive;

  const activateStraighten = (source: "rect" | "polygon") => {
    setStraightenMsg(null);
    if (source === "polygon" && smartCrop.polygon.points.length === 4) {
      const seeded = orderQuadCorners(smartCrop.polygon.points);
      onChange({
        smartCrop: {
          ...smartCrop,
          cropToolMode: "straighten",
          straightenHost: "polygon",
          straighten: {
            ...smartCrop.straighten,
            corners: seeded,
            initialized: true,
            autoDetected: false,
          },
        },
        outputStem: `${activeItem.stem}_straightened`,
      });
      setStraightenMsg("Using your 4 polygon points — drag any corner or click Auto-Detect");
      return;
    }
    if (source === "rect") {
      const { x, y, w, h } = resize.crop;
      const rectQuad: QuadCorners = [
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ];
      onChange({
        smartCrop: {
          ...smartCrop,
          cropToolMode: "straighten",
          straightenHost: "polygon",
          straighten: {
            ...smartCrop.straighten,
            corners: rectQuad,
            initialized: true,
            autoDetected: false,
            previewMode: "corners",
          },
        },
        outputStem: `${activeItem.stem}_straightened`,
      });
      setStraightenMsg("Seeded from crop box — drag any corner or click Auto-Detect");
      return;
    }
    onChange({
      smartCrop: {
        ...smartCrop,
        cropToolMode: "straighten",
        straightenHost: "polygon",
      },
      outputStem: `${activeItem.stem}_straightened`,
    });
  };

  const handleFocusWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!focusExpanded) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    const rect = e.currentTarget.getBoundingClientRect();
    const cx = e.clientX - (rect.left + rect.width / 2);
    const cy = e.clientY - (rect.top + rect.height / 2);
    setFocusView((prev) => {
      const nextZoom = clampZoom(prev.zoom * factor);
      if (nextZoom === prev.zoom) return prev;
      if (nextZoom <= 1) return { zoom: 1, panX: 0, panY: 0 };
      const scaleRatio = nextZoom / prev.zoom;
      return {
        zoom: nextZoom,
        panX: cx - (cx - prev.panX) * scaleRatio,
        panY: cy - (cy - prev.panY) * scaleRatio,
      };
    });
  };

  const handleFocusPanDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const isMiddle = e.button === 1;
    const isSpaceDrag = e.button === 0 && spaceHeld;
    if (!isMiddle && !isSpaceDrag) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors
    }
    panDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: focusView.panX,
      originY: focusView.panY,
    };
    setIsPanning(true);
  };

  const handleFocusPanMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    setFocusView((prev) => ({
      ...prev,
      panX: drag.originX + (e.clientX - drag.startX),
      panY: drag.originY + (e.clientY - drag.startY),
    }));
  };

  const handleFocusPanUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore capture errors
    }
    panDragRef.current = null;
    setIsPanning(false);
  };

  const renderTargetFrameBox = (frameW: number, frameH: number) => (
    <div
      className="relative overflow-hidden rounded-lg border-2 border-[var(--accent)] shadow-md"
      style={{
        width: frameW,
        height: frameH,
        ...(state.outputFormat === "jpg"
          ? { backgroundColor: "#FFFFFF" }
          : CHECKERBOARD_STYLE),
      }}
    >
      <div
        className="absolute overflow-hidden"
        style={{
          left: `${(livePlan.dstX / livePlan.outputWidth) * 100}%`,
          top: `${(livePlan.dstY / livePlan.outputHeight) * 100}%`,
          width: `${(livePlan.dstW / livePlan.outputWidth) * 100}%`,
          height: `${(livePlan.dstH / livePlan.outputHeight) * 100}%`,
        }}
      >
        <img
          src={previewImageSrc}
          alt="Output preview"
          draggable={false}
          className="absolute max-w-none pointer-events-none select-none"
          style={{
            left: `${-(livePlan.srcX / livePlan.srcW) * 100}%`,
            top: `${-(livePlan.srcY / livePlan.srcH) * 100}%`,
            width: `${(effectiveDims.width / livePlan.srcW) * 100}%`,
            height: `${(effectiveDims.height / livePlan.srcH) * 100}%`,
          }}
        />
      </div>
      <div className="absolute top-2 right-2 px-2 py-0.5 rounded-md bg-black/70 text-white text-[11px] font-mono tabular-nums backdrop-blur-xs pointer-events-none">
        {hintLabel}
      </div>
    </div>
  );

  const renderCropResizeBox = (explicitSize?: { width: number; height: number }) => (
    <div
      className={`relative inline-block select-none touch-none ${explicitSize ? "" : "max-w-full"}`}
      style={explicitSize ? { width: explicitSize.width, height: explicitSize.height } : undefined}
      onPointerMove={(e) => {
        if (!dragRef.current || dragRef.current.mode !== "crop" || !dragRef.current.originCrop || !dragRef.current.handle) {
          return;
        }
        const dx = (e.clientX - dragRef.current.startX) / Math.max(1, dragRef.current.boxW);
        const dy = (e.clientY - dragRef.current.startY) / Math.max(1, dragRef.current.boxH);
        const next = resizeCropRectByHandle(
          dragRef.current.originCrop,
          dragRef.current.handle,
          dx,
          dy,
          effectiveDims.width,
          effectiveDims.height,
          lockedDragRatio,
        );
        draftCropRef.current = next;
        setDraftCrop(next);
      }}
      onPointerUp={() => {
        if (dragRef.current?.mode === "crop" && draftCropRef.current) {
          const finalCrop = draftCropRef.current;
          draftCropRef.current = null;
          setDraftCrop(null);
          onChange({
            resize: {
              ...resize,
              crop: finalCrop,
              autoDetected: false,
              activePresetId:
                resize.outputOverride ? resize.activePresetId : "custom",
            },
          });
        }
        dragRef.current = null;
      }}
      onPointerCancel={() => {
        draftCropRef.current = null;
        setDraftCrop(null);
        dragRef.current = null;
      }}
    >
      {/* Inner clipped layer: image + heatmap + darkened outside mask */}
      <div className="relative overflow-hidden rounded-lg w-full h-full">
        <img
          src={previewImageSrc}
          alt="Crop and resize preview"
          draggable={false}
          style={explicitSize ? { width: explicitSize.width, height: explicitSize.height } : undefined}
          className={
            explicitSize
              ? "block max-w-none rounded-lg pointer-events-none"
              : "block max-h-[185px] w-auto max-w-full rounded-lg pointer-events-none"
          }
        />
        {resize.showHeatmap && energyData?.transformKey === transformKey && energyData?.itemId === activeItem.id && (
          <canvas
            ref={heatmapRef}
            className="absolute inset-0 w-full h-full rounded-lg pointer-events-none opacity-75"
          />
        )}
        <div
          style={{
            left: `${activeCrop.x * 100}%`,
            top: `${activeCrop.y * 100}%`,
            width: `${activeCrop.w * 100}%`,
            height: `${activeCrop.h * 100}%`,
            boxShadow: "0 0 0 9999px rgba(0, 0, 0, 0.54)",
          }}
          className="absolute pointer-events-none"
        />
      </div>

      {/* Outer unclipped overlay: border, guides, 8 handles, live W × H hint pill */}
      <div
        onPointerDown={(e) => {
          if (busy || (explicitSize && spaceHeld)) return;
          e.stopPropagation();
          const container = e.currentTarget.parentElement;
          if (!container) return;
          const rect = container.getBoundingClientRect();
          container.setPointerCapture(e.pointerId);
          draftCropRef.current = resize.crop;
          setDraftCrop(resize.crop);
          dragRef.current = {
            mode: "crop",
            handle: "move",
            startX: e.clientX,
            startY: e.clientY,
            originX: 0,
            originY: 0,
            originCrop: resize.crop,
            boxW: rect.width,
            boxH: rect.height,
          };
        }}
        style={{
          left: `${activeCrop.x * 100}%`,
          top: `${activeCrop.y * 100}%`,
          width: `${activeCrop.w * 100}%`,
          height: `${activeCrop.h * 100}%`,
        }}
        className={`absolute border-2 border-[var(--accent)] rounded-[2px] ${
          explicitSize && spaceHeld ? "pointer-events-none" : "cursor-move"
        }`}
      >
        {resize.showGuides && (
          <>
            <div className="absolute left-1/3 top-0 bottom-0 border-l border-white/45 pointer-events-none" />
            <div className="absolute left-2/3 top-0 bottom-0 border-l border-white/45 pointer-events-none" />
            <div className="absolute top-1/3 left-0 right-0 border-t border-white/45 pointer-events-none" />
            <div className="absolute top-2/3 left-0 right-0 border-t border-white/45 pointer-events-none" />
          </>
        )}

        {/* Live floating W × H hint pill */}
        <div
          className={`absolute left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-md text-[11px] font-mono tabular-nums whitespace-nowrap pointer-events-none z-20 transition-shadow ${
            activeCrop.y < 0.14 ? "top-2" : "-top-7"
          } ${
            draftCrop
              ? "bg-black/85 text-white ring-1 ring-[var(--accent)] shadow-md"
              : "bg-black/75 text-white/95 backdrop-blur-xs"
          }`}
        >
          {hintLabel}
        </div>

        {/* 8 drag handles */}
        {!busy &&
          !(explicitSize && spaceHeld) &&
          CROP_HANDLES.map((h) => (
            <div
              key={h.id}
              data-crop-handle={h.id}
              style={{ cursor: h.cursor }}
              onPointerDown={(e) => {
                e.stopPropagation();
                const cropBox = e.currentTarget.parentElement;
                const container = cropBox?.parentElement;
                if (!container) return;
                const rect = container.getBoundingClientRect();
                container.setPointerCapture(e.pointerId);
                draftCropRef.current = resize.crop;
                setDraftCrop(resize.crop);
                dragRef.current = {
                  mode: "crop",
                  handle: h.id,
                  startX: e.clientX,
                  startY: e.clientY,
                  originX: 0,
                  originY: 0,
                  originCrop: resize.crop,
                  boxW: rect.width,
                  boxH: rect.height,
                };
              }}
              className={`absolute flex items-center justify-center z-10 ${h.className}`}
            >
              <span className={h.innerClass} />
            </div>
          ))}
      </div>
    </div>
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3 p-3 overflow-y-auto">
      {/* File Strip (matches ToolsView) */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0 overflow-hidden">
            <img
              src={activeItem.previewUrl}
              alt={activeItem.name}
              className="w-full h-full object-cover"
            />
          </div>
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
              {activeItem.name}
              {state.items.length > 1 && (
                <span className="ml-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                  (+{state.items.length - 1} more)
                </span>
              )}
            </div>
            <div className="text-[11px] text-[var(--text-secondary)] tabular-nums truncate">
              {activeItem.width} × {activeItem.height} px · {activeItem.ext.toUpperCase() || "IMG"} · {fmtSize(activeItem.sizeBytes)}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => onBrowseImages(true)}
            className="h-7 px-2.5 rounded-lg text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] flex items-center gap-1 cursor-pointer disabled:opacity-45"
          >
            <Plus className="w-3 h-3" />
            Add…
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onBrowseImages(false)}
            className="h-7 px-2.5 rounded-lg text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] flex items-center gap-1 cursor-pointer disabled:opacity-45"
          >
            <FolderOpen className="w-3 h-3" />
            Change…
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onClearAll}
            className="h-7 px-2.5 rounded-lg text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] flex items-center gap-1 cursor-pointer disabled:opacity-45"
          >
            <Trash2 className="w-3 h-3" />
            Clear
          </button>
        </div>
      </div>

      {/* Sub-tool Selector (matches ToolsView) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 shrink-0">
        {SUB_MODES.map((tab) => {
          const Icon = tab.icon;
          const active = subMode === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              disabled={busy}
              onClick={() => switchSubMode(tab.id)}
              className={`min-w-0 rounded-xl border p-2.5 text-left flex items-start gap-2 ui-transition cursor-pointer disabled:opacity-50 ${
                active
                  ? "bg-[var(--accent-soft)] border-[var(--accent)]/50 ring-1 ring-[var(--accent)]/30"
                  : "bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border-[var(--border-hairline)]"
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  active ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                }`}
              />
              <div className="min-w-0">
                <div className="text-[12.5px] font-semibold text-[var(--text-primary)] leading-snug">
                  {tab.label}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                  {tab.sub}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Active Sub-tool Workspace Card */}
      {subMode === "crop-resize" && (
        <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-3 space-y-2.5">
          {/* Top switcher: 2 clean tabs — Rect / Aspect | Polygon Crop (Cutout | Straighten) */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  onChange({
                    smartCrop: { ...smartCrop, cropToolMode: "aspect" },
                    outputStem: `${activeItem.stem}_edited`,
                  })
                }
                className={`h-7 px-3 rounded-lg text-[11.5px] font-medium flex items-center gap-1.5 cursor-pointer ui-transition ${
                  isCropTabActive
                    ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Scan className="w-3.5 h-3.5" />
                Rect / Aspect
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const nextSub =
                    smartCrop.cropToolMode === "straighten" ? "straighten" : "polygon";
                  onChange({
                    smartCrop: { ...smartCrop, cropToolMode: nextSub, straightenHost: "polygon" },
                    outputFormat:
                      nextSub === "polygon" && state.outputFormat === "jpg"
                        ? "png"
                        : state.outputFormat,
                    outputStem:
                      nextSub === "polygon"
                        ? `${activeItem.stem}_polygon`
                        : `${activeItem.stem}_straightened`,
                  });
                }}
                className={`h-7 px-3 rounded-lg text-[11.5px] font-medium flex items-center gap-1.5 cursor-pointer ui-transition ${
                  isPolygonTabActive
                    ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Pentagon className="w-3.5 h-3.5" />
                Polygon Crop
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              {isPolygonTabActive && (
                <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] text-[11px]">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      onChange({
                        smartCrop: { ...smartCrop, cropToolMode: "polygon", straightenHost: "polygon" },
                        outputFormat: state.outputFormat === "jpg" ? "png" : state.outputFormat,
                        outputStem: `${activeItem.stem}_polygon`,
                      })
                    }
                    className={`h-6 px-2.5 rounded-md font-medium cursor-pointer ui-transition ${
                      smartCrop.cropToolMode === "polygon"
                        ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    Cutout
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => activateStraighten("polygon")}
                    className={`h-6 px-2.5 rounded-md font-medium cursor-pointer ui-transition ${
                      smartCrop.cropToolMode === "straighten"
                        ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    Straighten
                  </button>
                </div>
              )}

              {smartCrop.cropToolMode === "straighten" ? (
                <div className="flex items-center gap-2">
                  <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] text-[11px]">
                    {(
                      [
                        { id: "corners", label: "Corners" },
                        { id: "flattened", label: "Flattened" },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        disabled={busy || (m.id === "flattened" && !straightenValid)}
                        onClick={() =>
                          onChange({
                            smartCrop: {
                              ...smartCrop,
                              straighten: { ...smartCrop.straighten, previewMode: m.id },
                            },
                          })
                        }
                        className={`h-6 px-2.5 rounded-md font-medium cursor-pointer ui-transition disabled:opacity-40 ${
                          smartCrop.straighten.previewMode === m.id
                            ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : smartCrop.cropToolMode === "polygon" ? (
                <div className="text-[11.5px] text-[var(--text-secondary)]">
                  {smartCrop.polygon.closed ? (
                    <span>
                      <span className="font-medium text-[var(--success)]">
                        Selection closed ({smartCrop.polygon.points.length} points)
                      </span>{" "}
                      · Drag any point to adjust
                    </span>
                  ) : smartCrop.polygon.points.length === 0 ? (
                    <span>Click image to place the <strong className="text-[#2563EB]">blue</strong> starting point</span>
                  ) : smartCrop.polygon.points.length < 3 ? (
                    <span>
                      Add at least {3 - smartCrop.polygon.points.length} more point{3 - smartCrop.polygon.points.length === 1 ? "" : "s"} · Drag to adjust · Hold <kbd className="px-1 py-0.5 rounded bg-[var(--bg-input)] border border-[var(--border-hairline)] font-mono text-[10px]">Shift</kbd> for straight lines
                    </span>
                  ) : (
                    <span>
                      Click the <strong className="text-[#2563EB]">blue</strong> start point to close ({smartCrop.polygon.points.length} pts) · Drag any point to adjust
                    </span>
                  )}
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] text-[11px]">
                    {(
                      [
                        { id: "px", label: "px" },
                        { id: "mm", label: "mm" },
                        { id: "ratio", label: "Ratio" },
                      ] as Array<{ id: CropResizeUnit; label: string }>
                    ).map((u) => (
                      <button
                        key={u.id}
                        type="button"
                        disabled={busy}
                        onClick={() => onChange({ resize: { ...resize, unit: u.id } })}
                        className={`h-6 px-2.5 rounded-md font-medium cursor-pointer ui-transition ${
                          resize.unit === u.id
                            ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {u.label}
                      </button>
                    ))}
                  </div>
                  {resize.unit === "mm" && (
                    <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] text-[11px]">
                      {([300, 600] as const).map((dpi) => (
                        <button
                          key={dpi}
                          type="button"
                          disabled={busy}
                          onClick={() => onChange({ resize: { ...resize, dpi } })}
                          className={`h-6 px-2 rounded-md font-mono font-medium cursor-pointer ${
                            resize.dpi === dpi
                              ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                              : "text-[var(--text-secondary)]"
                          }`}
                        >
                          {dpi} DPI
                        </button>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => activateStraighten("rect")}
                    title="Freely drag all 4 corners to straighten perspective into a flat rectangle"
                    className="h-7 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)] text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--accent)] flex items-center gap-1.5 cursor-pointer ui-transition"
                  >
                    <RectangleHorizontal className="w-3.5 h-3.5" />
                    Freeform
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={() => setFocusExpanded(true)}
                title="Expand preview into full-window Focus Mode"
                aria-label="Expand preview"
                className="h-7 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)] text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1.5 cursor-pointer ui-transition shrink-0"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                Expand
              </button>
            </div>
          </div>

          {smartCrop.cropToolMode === "straighten" ? (
            <>
              <div className="flex flex-col items-center gap-1.5 bg-[var(--bg-input)] rounded-xl border border-[var(--border-hairline)] p-2.5 overflow-visible">
                {focusExpanded ? (
                  <div className="h-[220px] flex flex-col items-center justify-center gap-2 text-[12px] text-[var(--text-muted)]">
                    <span>Editing in Focus Mode</span>
                    <button
                      type="button"
                      onClick={() => setFocusExpanded(false)}
                      className="text-[var(--accent)] font-medium hover:underline cursor-pointer"
                    >
                      Return to panel
                    </button>
                  </div>
                ) : smartCrop.straighten.previewMode === "flattened" ? (
                  <div className="relative inline-flex items-center justify-center min-h-[160px]">
                    {flattenedPreviewUrl ? (
                      <img
                        src={flattenedPreviewUrl}
                        alt="Flattened preview"
                        draggable={false}
                        className={`block max-h-[220px] w-auto max-w-full rounded-lg shadow-md transition-opacity ${
                          flattenedLoading ? "opacity-60" : "opacity-100"
                        }`}
                      />
                    ) : (
                      <div className="h-[220px] w-[320px] rounded-lg bg-[var(--bg-surface)] flex items-center justify-center text-[12px] text-[var(--text-muted)]">
                        {flattenedLoading ? "Straightening preview…" : "Adjust corners to preview"}
                      </div>
                    )}
                    {flattenedLoading && (
                      <div className="absolute top-2 right-2 px-2 py-0.5 rounded-md bg-black/75 text-white text-[10.5px] font-medium">
                        Updating…
                      </div>
                    )}
                  </div>
                ) : (
                  <PerspectiveQuadOverlay
                    imageUrl={activeItem.previewUrl}
                    imageAlt="Straighten perspective preview"
                    corners={smartCrop.straighten.corners}
                    disabled={busy || straightenDetecting}
                    maxHeight={220}
                    onChange={(nextCorners) => {
                      setStraightenMsg(null);
                      onChange({
                        smartCrop: {
                          ...smartCrop,
                          straighten: {
                            ...smartCrop.straighten,
                            corners: nextCorners,
                            autoDetected: false,
                          },
                        },
                      });
                    }}
                  />
                )}
                {straightenMsg && (
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    {straightenMsg}
                  </div>
                )}
              </div>

              {/* Compact action & quality strip */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-hairline)]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy || straightenDetecting}
                    onClick={() => void runStraightenAutoDetect(activeItem)}
                    className="h-7 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[11.5px] font-medium text-[var(--text-primary)] flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                    {straightenDetecting ? "Detecting…" : "Auto-Detect"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      onChange({
                        smartCrop: {
                          ...smartCrop,
                          straighten: {
                            ...smartCrop.straighten,
                            outputRotation: (((smartCrop.straighten.outputRotation + 90) % 360) as StraightenOutputRotation),
                          },
                        },
                      })
                    }
                    title="Rotate flattened output 90° clockwise (lossless)"
                    className="h-7 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[11.5px] font-medium text-[var(--text-primary)] flex items-center gap-1 cursor-pointer disabled:opacity-45"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    {smartCrop.straighten.outputRotation}°
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setStraightenMsg(null);
                      onChange({
                        smartCrop: {
                          ...smartCrop,
                          straighten: {
                            ...smartCrop.straighten,
                            corners: DEFAULT_INSET_QUAD.map((p) => ({ ...p })) as QuadCorners,
                            autoDetected: false,
                            outputRotation: 0,
                          },
                        },
                      });
                    }}
                    className="h-7 px-2.5 rounded-lg text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer disabled:opacity-45"
                  >
                    Reset
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                    {(["bicubic", "lanczos3"] as WarpSampler[]).map((s) => (
                      <button
                        key={s}
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          onChange({
                            smartCrop: {
                              ...smartCrop,
                              straighten: { ...smartCrop.straighten, sampler: s },
                            },
                          })
                        }
                        title={
                          s === "lanczos3"
                            ? "Lanczos-3 (6×6 kernel): maximum edge sharpness for text & schematics"
                            : "Catmull-Rom Bicubic (4×4 kernel): crisp & fast"
                        }
                        className={`h-6 px-2 rounded-md font-medium cursor-pointer ${
                          smartCrop.straighten.sampler === s
                            ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {s === "lanczos3" ? "Lanczos-3" : "Bicubic"}
                      </button>
                    ))}
                  </div>

                  <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                    {([1, 1.5, 2] as StraightenUpscale[]).map((u) => (
                      <button
                        key={u}
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          onChange({
                            smartCrop: {
                              ...smartCrop,
                              straighten: { ...smartCrop.straighten, upscale: u },
                            },
                          })
                        }
                        title={`Non-AI ${u}× single-pass upscale`}
                        className={`h-6 px-2 rounded-md font-mono font-medium cursor-pointer ${
                          smartCrop.straighten.upscale === u
                            ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {u}×
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Aspect presets & optional Sharpen */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                  {STRAIGHTEN_ASPECT_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        onChange({
                          smartCrop: {
                            ...smartCrop,
                            straighten: {
                              ...smartCrop.straighten,
                              aspectPreset: p.id as StraightenAspectPreset,
                            },
                          },
                        })
                      }
                      className={`h-6 px-2 rounded-md font-medium cursor-pointer ${
                        smartCrop.straighten.aspectPreset === p.id
                          ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                <label className="flex items-center gap-2 text-[var(--text-secondary)]">
                  <span>Sharpen</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={smartCrop.straighten.sharpenPct}
                    onChange={(e) =>
                      onChange({
                        smartCrop: {
                          ...smartCrop,
                          straighten: {
                            ...smartCrop.straighten,
                            sharpenPct: Number(e.target.value),
                          },
                        },
                      })
                    }
                    className="w-20 accent-[var(--accent)]"
                  />
                  <span className="font-mono tabular-nums w-8 text-right">
                    {smartCrop.straighten.sharpenPct}%
                  </span>
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                <span className="font-mono tabular-nums">
                  {straightenSize.width} × {straightenSize.height} px · est. ~{straightenSize.estimatedPeakMb} MB RAM
                  {straightenSize.capped && (
                    <span className="ml-2 text-amber-500 font-sans font-medium">
                      Upscale capped at {straightenSize.effectiveUpscale}× (safe desktop limit)
                    </span>
                  )}
                </span>
              </div>
            </>
          ) : smartCrop.cropToolMode === "polygon" ? (
            <>
              <div className="flex justify-center bg-[var(--bg-input)] rounded-xl border border-[var(--border-hairline)] p-2.5 overflow-hidden">
                {focusExpanded ? (
                  <div className="h-[220px] flex flex-col items-center justify-center gap-2 text-[12px] text-[var(--text-muted)]">
                    <span>Editing in Focus Mode</span>
                    <button
                      type="button"
                      onClick={() => setFocusExpanded(false)}
                      className="text-[var(--accent)] font-medium hover:underline cursor-pointer"
                    >
                      Return to panel
                    </button>
                  </div>
                ) : (
                  <PolygonCropOverlay
                    imageUrl={activeItem.previewUrl}
                    imageAlt="Polygon crop preview"
                    polygon={smartCrop.polygon}
                    disabled={busy}
                    maxHeight={230}
                    onChange={(nextPoly) =>
                      onChange({ smartCrop: { ...smartCrop, polygon: nextPoly } })
                    }
                  />
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-hairline)]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy || smartCrop.polygon.points.length === 0}
                    onClick={() =>
                      onChange({
                        smartCrop: {
                          ...smartCrop,
                          polygon: {
                            ...smartCrop.polygon,
                            closed: false,
                            points: smartCrop.polygon.points.slice(0, -1),
                          },
                        },
                      })
                    }
                    className="h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[11.5px] font-medium text-[var(--text-primary)] flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                    Undo Last Point
                  </button>
                  <button
                    type="button"
                    disabled={busy || smartCrop.polygon.points.length === 0}
                    onClick={() =>
                      onChange({
                        smartCrop: {
                          ...smartCrop,
                          polygon: {
                            ...EMPTY_POLYGON_CONFIG,
                            exportBounds: smartCrop.polygon.exportBounds,
                          },
                        },
                      })
                    }
                    className="h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer disabled:opacity-40"
                  >
                    Clear Selection
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      onChange({
                        smartCrop: {
                          ...smartCrop,
                          cropToolMode: "aspect",
                          polygon: {
                            ...EMPTY_POLYGON_CONFIG,
                            exportBounds: smartCrop.polygon.exportBounds,
                          },
                        },
                        outputStem: `${activeItem.stem}_edited`,
                      })
                    }
                    className="h-8 px-2.5 rounded-lg text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] text-[11px]">
                    {(
                      [
                        { id: "original", label: "Original Canvas" },
                        { id: "selection", label: "Selection Bounds" },
                      ] as Array<{ id: PolygonExportBounds; label: string }>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          onChange({
                            smartCrop: {
                              ...smartCrop,
                              polygon: { ...smartCrop.polygon, exportBounds: opt.id },
                            },
                          })
                        }
                        className={`h-6 px-2 rounded-md font-medium cursor-pointer ${
                          smartCrop.polygon.exportBounds === opt.id
                            ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <>
              {/* Quick Size Presets OR Aspect Ratio Presets */}
              {resize.unit === "ratio" ? (
                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Aspect Ratio
                  </label>
                  <div className="grid grid-cols-4 sm:grid-cols-7 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => applyAspectOption("free")}
                      className={`h-7 rounded-lg text-[11.5px] font-medium cursor-pointer ui-transition ${
                        resize.aspect === "free"
                          ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      Free
                    </button>
                    {SMART_CROP_ASPECTS.map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        disabled={busy}
                        onClick={() => applyAspectOption(a.id)}
                        className={`h-7 rounded-lg text-[11.5px] font-medium cursor-pointer ui-transition ${
                          resize.aspect === a.id
                            ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {a.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Quick Size Preset
                  </label>
                  <div className="grid grid-cols-4 sm:grid-cols-7 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                    {QUICK_SIZE_PRESETS.map((p) => {
                      const active = resize.activePresetId === p.id;
                      const tooltip =
                        p.mode === "exact"
                          ? `${p.width}×${p.height} px (${pxToMm(p.width, resize.dpi)}×${pxToMm(p.height, resize.dpi)} mm @ ${resize.dpi} DPI)`
                          : p.mode === "long-edge"
                            ? `Scale long edge to ${p.width} px`
                            : `Original ${effectiveDims.width}×${effectiveDims.height} px`;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          title={tooltip}
                          disabled={busy}
                          onClick={() => applyQuickPreset(p)}
                          className={`h-7 px-1 rounded-lg text-[11px] font-medium cursor-pointer ui-transition truncate ${
                            active
                              ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Dimensions + Fit Mode + Transform */}
              <div className="grid grid-cols-1 lg:grid-cols-[1.3fr_1fr_auto] gap-3 items-end">
                <div className="grid grid-cols-[1fr_1fr_auto] gap-2 items-end">
                  <div className="space-y-1">
                    <label className="block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Width ({resize.unit === "mm" ? "mm" : "px"})
                    </label>
                    <input
                      type="number"
                      min={resize.unit === "mm" ? 1 : 1}
                      max={resize.unit === "mm" ? 2000 : 10000}
                      step={resize.unit === "mm" ? 0.1 : 1}
                      disabled={busy}
                      value={widthInput}
                      onFocus={() => setEditingDim("w")}
                      onChange={(e) => {
                        setWidthInput(e.target.value);
                        commitDimensionInput("w", e.target.value);
                      }}
                      onBlur={() => setEditingDim(null)}
                      className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] font-mono text-[12px] text-[var(--text-primary)] tabular-nums"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Height ({resize.unit === "mm" ? "mm" : "px"})
                    </label>
                    <input
                      type="number"
                      min={resize.unit === "mm" ? 1 : 1}
                      max={resize.unit === "mm" ? 2000 : 10000}
                      step={resize.unit === "mm" ? 0.1 : 1}
                      disabled={busy}
                      value={heightInput}
                      onFocus={() => setEditingDim("h")}
                      onChange={(e) => {
                        setHeightInput(e.target.value);
                        commitDimensionInput("h", e.target.value);
                      }}
                      onBlur={() => setEditingDim(null)}
                      className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] font-mono text-[12px] text-[var(--text-primary)] tabular-nums"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    title={resize.lockAspect ? "Aspect ratio locked (click to unlock for free W×H)" : "Free W×H (click to lock ratio)"}
                    onClick={() =>
                      onChange({
                        resize: { ...resize, lockAspect: !resize.lockAspect },
                      })
                    }
                    className={`h-8 px-2.5 rounded-lg border text-[11.5px] font-medium flex items-center gap-1 cursor-pointer ${
                      resize.lockAspect
                        ? "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]"
                        : "bg-[var(--bg-input)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {resize.lockAspect ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                    {resize.lockAspect ? "Lock" : "Free"}
                  </button>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label className="block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Fit Mode
                    </label>
                    {resize.outputOverride && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          onChange({
                            resize: {
                              ...resize,
                              outputOverride: false,
                              width: cropPxW,
                              height: cropPxH,
                              activePresetId:
                                activeCrop.w >= 0.999 && activeCrop.h >= 0.999
                                  ? "orig"
                                  : "custom",
                            },
                          })
                        }
                        className="text-[10.5px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                      >
                        Match crop
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                    {(["cover", "contain", "stretch"] as ResizeFitMode[]).map((fm) => (
                      <button
                        key={fm}
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const nextResize = { ...resize, fitMode: fm };
                          if (fm === "cover" && resize.outputOverride && resize.height > 0) {
                            const r = resize.width / resize.height;
                            const cx = resize.crop.x + resize.crop.w / 2;
                            const cy = resize.crop.y + resize.crop.h / 2;
                            nextResize.crop = fitCropRectToRatio(
                              effectiveDims.width,
                              effectiveDims.height,
                              r,
                              cx,
                              cy,
                            );
                          } else if (fm === "contain" || fm === "stretch") {
                            // Show the full source image letterboxed/stretched instead of keeping a Cover auto-crop
                            nextResize.crop = { x: 0, y: 0, w: 1, h: 1 };
                            nextResize.autoDetected = false;
                          }
                          onChange({ resize: nextResize });
                        }}
                        className={`h-7 rounded-md text-[11.5px] font-medium capitalize cursor-pointer ui-transition ${
                          resize.fitMode === fm
                            ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {fm}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="block text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Transform
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={busy}
                      title="Rotate 90° CCW"
                      onClick={() => rotateBy(270)}
                      className="h-8 w-8 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer flex items-center justify-center"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      title="Rotate 90° CW"
                      onClick={() => rotateBy(90)}
                      className="h-8 w-8 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer flex items-center justify-center"
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      title="Flip Horizontal"
                      onClick={() => onChange({ resize: { ...resize, flipH: !resize.flipH } })}
                      className={`h-8 w-8 rounded-lg border cursor-pointer flex items-center justify-center ${
                        resize.flipH
                          ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]"
                          : "bg-[var(--bg-input)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <FlipHorizontal2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      title="Flip Vertical"
                      onClick={() => onChange({ resize: { ...resize, flipV: !resize.flipV } })}
                      className={`h-8 w-8 rounded-lg border cursor-pointer flex items-center justify-center ${
                        resize.flipV
                          ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]"
                          : "bg-[var(--bg-input)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <FlipVertical2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      title="Reset crop, dimensions & orientation"
                      onClick={() =>
                        onChange({
                          resize: {
                            ...resize,
                            width: activeItem.width,
                            height: activeItem.height,
                            lockAspect: true,
                            fitMode: "cover",
                            aspect: "free",
                            crop: { x: 0, y: 0, w: 1, h: 1 },
                            outputOverride: false,
                            rotation: 0,
                            flipH: false,
                            flipV: false,
                            activePresetId: "orig",
                            presetEdge: 0,
                            autoDetected: false,
                          },
                        })
                      }
                      className="h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      Reset
                    </button>
                  </div>
                </div>
              </div>

              {/* Interactive Live Preview */}
              {focusExpanded ? (
                <div className="h-[220px] flex flex-col items-center justify-center gap-2 bg-[var(--bg-input)] rounded-xl border border-[var(--border-hairline)] p-5 text-[12px] text-[var(--text-muted)]">
                  <span>Editing in Focus Mode</span>
                  <button
                    type="button"
                    onClick={() => setFocusExpanded(false)}
                    className="text-[var(--accent)] font-medium hover:underline cursor-pointer"
                  >
                    Return to panel
                  </button>
                </div>
              ) : isTargetFramePreview ? (
                <div className="flex flex-col items-center justify-center gap-3 bg-[var(--bg-input)] rounded-xl border border-[var(--border-hairline)] p-5 overflow-hidden">
                  {renderTargetFrameBox(targetFrameSize.w, targetFrameSize.h)}
                  <div className="flex flex-wrap items-center justify-center gap-3 text-[11.5px] text-[var(--text-secondary)]">
                    <span className="font-mono tabular-nums">
                      {effectiveDims.width} × {effectiveDims.height} px →{" "}
                      <strong className="text-[var(--text-primary)]">
                        {livePlan.outputWidth} × {livePlan.outputHeight} px
                      </strong>
                    </span>
                    <span className="capitalize">
                      {resize.fitMode === "contain"
                        ? state.outputFormat === "jpg"
                          ? "Contain · white padding"
                          : "Contain · transparent padding"
                        : "Stretch to fill"}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const r = livePlan.outputWidth / Math.max(1, livePlan.outputHeight);
                        onChange({
                          resize: {
                            ...resize,
                            fitMode: "cover",
                            crop: fitCropRectToRatio(effectiveDims.width, effectiveDims.height, r),
                          },
                        });
                      }}
                      className="text-[var(--accent)] font-medium hover:underline cursor-pointer"
                    >
                      Edit crop area
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-1.5 bg-[var(--bg-input)] rounded-xl border border-[var(--border-hairline)] p-2.5 overflow-visible">
                  {renderCropResizeBox()}
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Drag handles to crop freely · drag inside to reposition
                    {lockedDragRatio ? " · ratio locked" : ""}
                  </div>
                </div>
              )}

              {/* Smart Focus & Readout Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-[var(--border-hairline)]">
                <div className="flex flex-wrap items-center gap-3 text-[12px] text-[var(--text-secondary)]">
                  <button
                    type="button"
                    disabled={busy || detecting}
                    onClick={() => void runSmartDetect(activeItem, resize.aspect, resize.paddingPct)}
                    className="h-8 px-3 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[11.5px] font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    {detecting ? "Detecting…" : "Auto-Detect Subject"}
                  </button>

                  <label className="flex items-center gap-2">
                    <span>Padding</span>
                    <input
                      type="range"
                      min={0}
                      max={25}
                      value={resize.paddingPct}
                      onChange={(e) => {
                        const pad = Number(e.target.value);
                        void runSmartDetect(activeItem, resize.aspect, pad);
                      }}
                      className="w-20 accent-[var(--accent)]"
                    />
                    <span className="font-mono tabular-nums text-[var(--text-primary)] w-7">
                      {resize.paddingPct}%
                    </span>
                  </label>

                  <label className="flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={resize.showGuides}
                      onChange={(e) =>
                        onChange({ resize: { ...resize, showGuides: e.target.checked } })
                      }
                      className="accent-[var(--accent)]"
                    />
                    <span>Rule of thirds</span>
                  </label>

                  <label className="flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={resize.showHeatmap}
                      onChange={(e) => {
                        const show = e.target.checked;
                        onChange({ resize: { ...resize, showHeatmap: show } });
                        if (
                          show &&
                          (!energyData ||
                            energyData.itemId !== activeItem.id ||
                            energyData.transformKey !== transformKey)
                        ) {
                          void runSmartDetect(activeItem, resize.aspect, resize.paddingPct);
                        }
                      }}
                      className="accent-[var(--accent)]"
                    />
                    <span>Heatmap</span>
                  </label>
                </div>

                <div className="text-[11.5px] font-mono tabular-nums text-[var(--text-muted)]">
                  {cropPxW} × {cropPxH} @ ({cropPxX}, {cropPxY}) →{" "}
                  <span className="text-[var(--text-primary)] font-medium">
                    {livePlan.outputWidth} × {livePlan.outputHeight} px
                  </span>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {subMode === "passport" && (
        <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-4 space-y-4">
          <div className="space-y-1.5">
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Document Preset
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-1.5">
              {PASSPORT_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() =>
                    onChange({ passport: { ...passport, presetId: p.id as PassportPresetId } })
                  }
                  className={`rounded-xl border p-2 text-left cursor-pointer ui-transition ${
                    passport.presetId === p.id
                      ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)]"
                      : "bg-[var(--bg-input)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                  }`}
                >
                  <div className="text-[11.5px] font-semibold leading-snug">{p.label}</div>
                  <div className="text-[10.5px] text-[var(--text-muted)] leading-snug">{p.region}</div>
                </button>
              ))}
            </div>
          </div>

          {passport.presetId === "custom" && (
            <div className="grid grid-cols-2 gap-3 max-w-xs">
              <label className="space-y-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Width (mm)
                <input
                  type="number"
                  min={10}
                  max={200}
                  value={passport.customWidthMm}
                  onChange={(e) =>
                    onChange({
                      passport: { ...passport, customWidthMm: Number(e.target.value) || 35 },
                    })
                  }
                  className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] font-mono text-[12px] text-[var(--text-primary)]"
                />
              </label>
              <label className="space-y-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Height (mm)
                <input
                  type="number"
                  min={10}
                  max={200}
                  value={passport.customHeightMm}
                  onChange={(e) =>
                    onChange({
                      passport: { ...passport, customHeightMm: Number(e.target.value) || 45 },
                    })
                  }
                  className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] font-mono text-[12px] text-[var(--text-primary)]"
                />
              </label>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-[240px_1fr] gap-4 items-center">
            <div className="flex flex-col items-center gap-2">
              <div
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  dragRef.current = {
                    mode: "passport-move",
                    startX: e.clientX,
                    startY: e.clientY,
                    originX: passport.offsetX,
                    originY: passport.offsetY,
                    boxW: e.currentTarget.clientWidth,
                    boxH: e.currentTarget.clientHeight,
                  };
                }}
                onPointerMove={(e) => {
                  if (!dragRef.current || dragRef.current.mode !== "passport-move") return;
                  const dx = (e.clientX - dragRef.current.startX) / Math.max(1, dragRef.current.boxW);
                  const dy = (e.clientY - dragRef.current.startY) / Math.max(1, dragRef.current.boxH);
                  const maxPan = Math.max(0, (passport.zoom - 1) * 0.5);
                  onChange({
                    passport: {
                      ...passport,
                      offsetX: Math.max(-maxPan, Math.min(maxPan, dragRef.current.originX + dx)),
                      offsetY: Math.max(-maxPan, Math.min(maxPan, dragRef.current.originY + dy)),
                    },
                  });
                }}
                onPointerUp={() => {
                  dragRef.current = null;
                }}
                className="relative overflow-hidden rounded-lg border-2 border-[var(--accent)] cursor-move select-none touch-none shadow-sm"
                style={{
                  width: 210,
                  height: Math.round(210 * (passportDims.heightMm / passportDims.widthMm)),
                  maxHeight: 280,
                  backgroundColor:
                    passport.background === "original" ? "#FFFFFF" : passport.background,
                }}
              >
                <img
                  src={activeItem.previewUrl}
                  alt="Passport preview"
                  draggable={false}
                  style={{
                    transform: `translate(${passport.offsetX * 100}%, ${passport.offsetY * 100}%) scale(${passport.zoom})`,
                  }}
                  className="w-full h-full object-cover pointer-events-none"
                />
                {passport.showHeadGuide && (
                  <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                    <div
                      className="border-2 border-dashed border-[var(--accent)]/80 rounded-full"
                      style={{ width: "62%", height: "68%", marginTop: "-6%" }}
                    />
                  </div>
                )}
              </div>
              <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)] whitespace-nowrap">
                Drag to align · {passportPxW}×{passportPxH} px · {passport.dpi} DPI
              </span>
            </div>

            <div className="space-y-3">
              <div className="space-y-1.5">
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Print Resolution (DPI)
                </label>
                <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] max-w-[200px]">
                  {([300, 600] as const).map((dpi) => (
                    <button
                      key={dpi}
                      type="button"
                      onClick={() => onChange({ passport: { ...passport, dpi } })}
                      className={`h-7 rounded-lg text-[11.5px] font-medium cursor-pointer ${
                        passport.dpi === dpi
                          ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      {dpi} DPI
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Canvas Background Fill
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {BG_SWATCHES.map((sw) => (
                    <button
                      key={sw.id}
                      type="button"
                      onClick={() => onChange({ passport: { ...passport, background: sw.id } })}
                      className={`h-8 px-2.5 rounded-lg border text-[11.5px] font-medium flex items-center gap-1.5 cursor-pointer ${
                        passport.background === sw.id
                          ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)]"
                          : "bg-[var(--bg-input)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <span
                        className="w-3.5 h-3.5 rounded-full border border-black/20"
                        style={{
                          backgroundColor: sw.id === "original" ? "#CBD5E1" : sw.color,
                        }}
                      />
                      {sw.label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-center gap-3 text-[12px] text-[var(--text-secondary)]">
                <span>Zoom</span>
                <input
                  type="range"
                  min={1}
                  max={2.4}
                  step={0.05}
                  value={passport.zoom}
                  onChange={(e) =>
                    onChange({ passport: { ...passport, zoom: Number(e.target.value) } })
                  }
                  className="w-36 accent-[var(--accent)]"
                />
                <span className="font-mono tabular-nums text-[var(--text-primary)]">
                  {passport.zoom.toFixed(2)}×
                </span>
              </label>

              <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={passport.showHeadGuide}
                  onChange={(e) =>
                    onChange({ passport: { ...passport, showHeadGuide: e.target.checked } })
                  }
                  className="accent-[var(--accent)]"
                />
                <span>Show oval head-position guide</span>
              </label>
            </div>
          </div>
        </div>
      )}

      {subMode === "sheet" && (
        <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-3.5 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto] gap-3 items-end">
            <div className="space-y-1.5">
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Paper Size
              </label>
              <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                {PRINT_PAPER_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onChange({ sheet: { ...sheet, paperId: p.id as PrintPaperId } })}
                    className={`h-7 rounded-lg text-[11.5px] font-medium cursor-pointer whitespace-nowrap px-1 ${
                      sheet.paperId === p.id
                        ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    {p.label.split(" (")[0]}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Resolution
              </label>
              <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)] w-[160px]">
                {([300, 600] as const).map((dpi) => (
                  <button
                    key={dpi}
                    type="button"
                    disabled={busy}
                    onClick={() => onChange({ sheet: { ...sheet, dpi } })}
                    className={`h-7 rounded-lg text-[11px] font-mono font-medium cursor-pointer ui-transition ${
                      sheet.dpi === dpi
                        ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {dpi} DPI
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <label className="space-y-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Copies (0 = max)
              <input
                type="number"
                min={0}
                max={Math.max(1, sheetLayout.maxCapacity)}
                value={sheet.copies}
                onChange={(e) =>
                  onChange({ sheet: { ...sheet, copies: Math.max(0, Number(e.target.value) || 0) } })
                }
                className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] font-mono text-[12px] text-[var(--text-primary)]"
              />
            </label>
            <label className="space-y-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Margin (mm)
              <input
                type="number"
                min={0}
                max={25}
                value={sheet.marginMm}
                onChange={(e) =>
                  onChange({ sheet: { ...sheet, marginMm: Math.max(0, Number(e.target.value) || 0) } })
                }
                className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] font-mono text-[12px] text-[var(--text-primary)]"
              />
            </label>
            <label className="space-y-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Gap (mm)
              <input
                type="number"
                min={0}
                max={20}
                value={sheet.gapMm}
                onChange={(e) =>
                  onChange({ sheet: { ...sheet, gapMm: Math.max(0, Number(e.target.value) || 0) } })
                }
                className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] font-mono text-[12px] text-[var(--text-primary)]"
              />
            </label>
          </div>

          <div className="flex flex-col items-center gap-2 bg-[var(--bg-input)] rounded-xl border border-[var(--border-hairline)] p-3">
            <div
              className="relative bg-white shadow-md rounded-[2px] border border-slate-300"
              style={{
                width: sheetLayout.landscape ? 300 : Math.round(230 * (sheetLayout.paperWidthMm / sheetLayout.paperHeightMm)),
                height: sheetLayout.landscape ? Math.round(300 * (sheetLayout.paperHeightMm / sheetLayout.paperWidthMm)) : 230,
              }}
            >
              {sheetLayout.placements.map((p, idx) => (
                <div
                  key={idx}
                  style={{
                    left: `${(p.xMm / sheetLayout.paperWidthMm) * 100}%`,
                    top: `${(p.yMm / sheetLayout.paperHeightMm) * 100}%`,
                    width: `${(p.widthMm / sheetLayout.paperWidthMm) * 100}%`,
                    height: `${(p.heightMm / sheetLayout.paperHeightMm) * 100}%`,
                  }}
                  className={`absolute overflow-hidden ${sheet.cutLines ? "border border-dashed border-slate-400" : ""}`}
                >
                  <img
                    src={activeItem.previewUrl}
                    alt=""
                    className="w-full h-full object-cover"
                  />
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-4 text-[11.5px] text-[var(--text-secondary)]">
              <span className="font-medium text-[var(--text-primary)] tabular-nums">
                {sheetLayout.count} copies ({sheetLayout.cols} × {sheetLayout.rows} grid, max {sheetLayout.maxCapacity})
              </span>
              <span className="font-mono tabular-nums">
                {sheetLayout.paperWidthPx} × {sheetLayout.paperHeightPx} px · {sheet.dpi} DPI
              </span>
              <label className="flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={sheet.cutLines}
                  onChange={(e) => onChange({ sheet: { ...sheet, cutLines: e.target.checked } })}
                  className="accent-[var(--accent)]"
                />
                <span>Cut lines</span>
              </label>
            </div>
          </div>
        </div>
      )}

      {subMode === "batch" && (
        <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-3.5 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Batch Operation
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                {(
                  [
                    { id: "resize", label: "Resize" },
                    { id: "smart-crop", label: "Auto Crop" },
                    { id: "passport", label: "Passport" },
                    { id: "square-pad", label: "Square Pad" },
                  ] as Array<{ id: BatchImageAction; label: string }>
                ).map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => onChange({ batch: { ...batch, action: a.id } })}
                    className={`h-7 rounded-lg text-[11px] font-medium cursor-pointer ${
                      batch.action === a.id
                        ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Output Pattern
              </label>
              <input
                type="text"
                value={batch.pattern}
                onChange={(e) => onChange({ batch: { ...batch, pattern: e.target.value } })}
                placeholder="{name}_{n}"
                className="w-full h-9 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] font-mono text-[12px] text-[var(--text-primary)]"
              />
            </div>
          </div>

          {/* Active operation parameters */}
          <div className="flex flex-wrap items-center gap-3 px-3 py-2 rounded-xl bg-[var(--bg-input)]/70 border border-[var(--border-hairline)] text-[11.5px]">
            {batch.action === "resize" && (
              <>
                <label className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                  <span>W</span>
                  <input
                    type="number"
                    min={1}
                    max={12000}
                    value={resize.width}
                    onChange={(e) => {
                      const w = Math.max(1, Number(e.target.value) || 1);
                      const ratio = activeItem.height / Math.max(1, activeItem.width);
                      onChange({
                        resize: {
                          ...resize,
                          width: w,
                          height: resize.lockAspect ? Math.max(1, Math.round(w * ratio)) : resize.height,
                          outputOverride: true,
                        },
                      });
                    }}
                    className="w-20 h-7 px-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-strong)] font-mono text-[11.5px] text-[var(--text-primary)]"
                  />
                </label>
                <span className="text-[var(--text-muted)]">×</span>
                <label className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                  <span>H</span>
                  <input
                    type="number"
                    min={1}
                    max={12000}
                    value={resize.height}
                    onChange={(e) => {
                      const h = Math.max(1, Number(e.target.value) || 1);
                      const ratio = activeItem.width / Math.max(1, activeItem.height);
                      onChange({
                        resize: {
                          ...resize,
                          height: h,
                          width: resize.lockAspect ? Math.max(1, Math.round(h * ratio)) : resize.width,
                          outputOverride: true,
                        },
                      });
                    }}
                    className="w-20 h-7 px-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-strong)] font-mono text-[11.5px] text-[var(--text-primary)]"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => onChange({ resize: { ...resize, lockAspect: !resize.lockAspect } })}
                  className={`h-7 px-2 rounded-lg border text-[11px] font-medium flex items-center gap-1 cursor-pointer ${
                    resize.lockAspect
                      ? "bg-[var(--accent-soft)] border-[var(--accent)]/50 text-[var(--accent)]"
                      : "bg-[var(--bg-surface)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                  }`}
                >
                  <Lock className="w-3 h-3" />
                  Lock
                </button>
                <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11px]">
                  {(["cover", "contain", "stretch"] as const).map((fm) => (
                    <button
                      key={fm}
                      type="button"
                      onClick={() => onChange({ resize: { ...resize, fitMode: fm } })}
                      className={`h-6 px-2 rounded-md font-medium capitalize cursor-pointer ${
                        resize.fitMode === fm
                          ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      {fm}
                    </button>
                  ))}
                </div>
              </>
            )}

            {batch.action === "smart-crop" && (
              <>
                <span className="text-[var(--text-muted)]">Aspect</span>
                <div className="inline-flex flex-wrap items-center gap-0.5 p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11px]">
                  {SMART_CROP_ASPECTS.map((a) => {
                    const current = resize.aspect === "free" ? smartCrop.aspect : resize.aspect;
                    return (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() =>
                          onChange({
                            resize: { ...resize, aspect: a.id },
                            smartCrop: { ...smartCrop, aspect: a.id },
                          })
                        }
                        className={`h-6 px-2 rounded-md font-medium cursor-pointer ${
                          current === a.id
                            ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {a.label}
                      </button>
                    );
                  })}
                </div>
                <label className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                  <span>Padding</span>
                  <input
                    type="range"
                    min={0}
                    max={25}
                    value={resize.paddingPct}
                    onChange={(e) => onChange({ resize: { ...resize, paddingPct: Number(e.target.value) } })}
                    className="w-16 accent-[var(--accent)]"
                  />
                  <span className="font-mono tabular-nums text-[var(--text-primary)] w-7">
                    {resize.paddingPct}%
                  </span>
                </label>
              </>
            )}

            {batch.action === "passport" && (
              <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                <span className="text-[var(--text-secondary)]">
                  Preset:{" "}
                  <strong className="text-[var(--text-primary)]">
                    {PASSPORT_PRESETS.find((p) => p.id === passport.presetId)?.label ?? "Custom"}
                  </strong>{" "}
                  · <span className="font-mono tabular-nums">{passport.dpi} DPI</span> · Fill:{" "}
                  <strong className="text-[var(--text-primary)] capitalize">{passport.background}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => onChange({ subMode: "passport" })}
                  className="text-[var(--accent)] font-medium hover:underline cursor-pointer"
                >
                  Edit in Passport &amp; ID
                </button>
              </div>
            )}

            {batch.action === "square-pad" && (
              <>
                <span className="text-[var(--text-secondary)]">Pad fill:</span>
                <div className="flex flex-wrap gap-1.5">
                  {BG_SWATCHES.filter((sw) => sw.id !== "original").map((sw) => (
                    <button
                      key={sw.id}
                      type="button"
                      onClick={() => onChange({ passport: { ...passport, background: sw.id } })}
                      className={`h-6 px-2 rounded-md border text-[11px] font-medium flex items-center gap-1 cursor-pointer ${
                        (passport.background === "original" ? "white" : passport.background) === sw.id
                          ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)]"
                          : "bg-[var(--bg-surface)] border-[var(--border-hairline)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full border border-black/20"
                        style={{ backgroundColor: sw.color }}
                      />
                      {sw.label}
                    </button>
                  ))}
                </div>
                <span className="text-[var(--text-muted)] text-[11px]">
                  Centers each image on a square canvas
                </span>
              </>
            )}
          </div>

          <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-input)]/60 overflow-hidden">
            {state.items.map((item) => (
              <div
                key={item.id}
                onClick={() => onChange({ focusedId: item.id })}
                className={`flex items-center justify-between gap-2 px-3 py-2 cursor-pointer ui-transition ${
                  item.id === activeItem.id ? "bg-[var(--accent-soft)]/50" : "hover:bg-[var(--bg-surface-hover)]"
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <img
                    src={item.previewUrl}
                    alt={item.name}
                    className="w-8 h-8 rounded-md object-cover border border-[var(--border-hairline)] shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                      {item.name}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                      {item.width} × {item.height} px · {fmtSize(item.sizeBytes)}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {item.status === "done" && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--success)]">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Done
                    </span>
                  )}
                  {item.status === "error" && (
                    <span className="text-[11px] font-medium text-[var(--danger)]">
                      {item.error || "Failed"}
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label={`Remove ${item.name}`}
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveItem(item.id);
                    }}
                    className="w-6 h-6 rounded-md hover:bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Full-Window Focus Mode Overlay (Polygon Crop & Crop/Resize) */}
      {focusExpanded &&
        subMode === "crop-resize" &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Image Focus Mode"
            className="fixed inset-0 z-[90] flex flex-col bg-[var(--bg-app)]/98 backdrop-blur-md select-none"
          >
            {/* Slim Top Toolbar */}
            <div className="h-12 px-4 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)]/95 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                  {smartCrop.cropToolMode === "straighten"
                    ? "Straighten"
                    : smartCrop.cropToolMode === "polygon"
                      ? "Polygon Crop"
                      : "Crop & Resize"}
                </span>
                <span className="text-[11px] text-[var(--text-muted)] truncate hidden sm:inline">
                  {activeItem.name} ·{" "}
                  {smartCrop.cropToolMode === "straighten"
                    ? `${straightenSize.width} × ${straightenSize.height} px`
                    : smartCrop.cropToolMode === "polygon"
                      ? smartCrop.polygon.closed
                        ? `${smartCrop.polygon.points.length} pts (closed)`
                        : `${smartCrop.polygon.points.length} pts (open)`
                      : hintLabel}
                </span>
              </div>

              {/* Zoom controls */}
              <div className="flex items-center gap-1 bg-[var(--bg-input)] border border-[var(--border-hairline)] rounded-lg p-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setZoomByFactor(1 / 1.25)}
                  disabled={focusView.zoom <= 1}
                  title="Zoom out"
                  aria-label="Zoom out"
                  className="w-6 h-6 rounded-md hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer disabled:opacity-35"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={resetFocusView}
                  title="Reset zoom & pan to Fit"
                  className="h-6 min-w-[46px] px-1.5 rounded-md hover:bg-[var(--bg-surface-hover)] text-[11px] font-mono tabular-nums text-[var(--text-primary)] cursor-pointer"
                >
                  {Math.round(focusView.zoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => setZoomByFactor(1.25)}
                  disabled={focusView.zoom >= 6}
                  title="Zoom in"
                  aria-label="Zoom in"
                  className="w-6 h-6 rounded-md hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer disabled:opacity-35"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={resetFocusView}
                  className="h-6 px-2 rounded-md hover:bg-[var(--bg-surface-hover)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  Fit
                </button>
              </div>

              {/* Right Quick Actions & Done */}
              <div className="flex items-center gap-1.5 shrink-0">
                {smartCrop.cropToolMode === "polygon" && (
                  <>
                    <button
                      type="button"
                      disabled={busy || smartCrop.polygon.points.length === 0}
                      onClick={() =>
                        onChange({
                          smartCrop: {
                            ...smartCrop,
                            polygon: {
                              ...smartCrop.polygon,
                              closed: false,
                              points: smartCrop.polygon.points.slice(0, -1),
                            },
                          },
                        })
                      }
                      className="h-7 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[11.5px] font-medium text-[var(--text-primary)] flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                      <span className="hidden md:inline">Undo Point</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy || smartCrop.polygon.points.length === 0}
                      onClick={() =>
                        onChange({
                          smartCrop: {
                            ...smartCrop,
                            polygon: {
                              ...EMPTY_POLYGON_CONFIG,
                              exportBounds: smartCrop.polygon.exportBounds,
                            },
                          },
                        })
                      }
                      className="h-7 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer disabled:opacity-40 hidden sm:inline-flex items-center"
                    >
                      Clear
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => setFocusExpanded(false)}
                  aria-label="Exit Focus Mode"
                  className="h-7 px-3 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  <Minimize2 className="w-3.5 h-3.5" />
                  Done
                </button>
              </div>
            </div>

            {/* Interactive Zoom & Pan Stage */}
            <div
              ref={focusStageRef}
              onWheel={handleFocusWheel}
              onPointerDown={handleFocusPanDown}
              onPointerMove={handleFocusPanMove}
              onPointerUp={handleFocusPanUp}
              onPointerCancel={handleFocusPanUp}
              className={`flex-1 min-h-0 relative overflow-hidden flex items-center justify-center bg-[#0F172A]/95 ${
                isPanning ? "cursor-grabbing" : spaceHeld ? "cursor-grab" : ""
              }`}
            >
              <div
                style={{
                  transform: `translate(${focusView.panX}px, ${focusView.panY}px)`,
                }}
                className="relative flex items-center justify-center"
              >
                {smartCrop.cropToolMode === "straighten" ? (
                  smartCrop.straighten.previewMode === "flattened" && flattenedPreviewUrl ? (
                    <img
                      src={flattenedPreviewUrl}
                      alt="Flattened focus preview"
                      draggable={false}
                      style={{ width: focusFlattenedSize.width, height: focusFlattenedSize.height }}
                      className="block max-w-none rounded-lg shadow-lg pointer-events-none"
                    />
                  ) : (
                    <PerspectiveQuadOverlay
                      imageUrl={activeItem.previewUrl}
                      imageAlt="Straighten perspective focus preview"
                      corners={smartCrop.straighten.corners}
                      disabled={busy || spaceHeld || isPanning}
                      explicitSize={focusPolygonSize}
                      onChange={(nextCorners) =>
                        onChange({
                          smartCrop: {
                            ...smartCrop,
                            straighten: {
                              ...smartCrop.straighten,
                              corners: nextCorners,
                              autoDetected: false,
                            },
                          },
                        })
                      }
                    />
                  )
                ) : smartCrop.cropToolMode === "polygon" ? (
                  <PolygonCropOverlay
                    imageUrl={activeItem.previewUrl}
                    imageAlt="Polygon crop focus preview"
                    polygon={smartCrop.polygon}
                    disabled={busy || spaceHeld || isPanning}
                    explicitSize={focusPolygonSize}
                    onChange={(nextPoly) =>
                      onChange({ smartCrop: { ...smartCrop, polygon: nextPoly } })
                    }
                  />
                ) : isTargetFramePreview ? (
                  renderTargetFrameBox(focusTargetFrameSize.width, focusTargetFrameSize.height)
                ) : (
                  renderCropResizeBox(focusImageSize)
                )}
              </div>

              {/* Subtle bottom hint pill */}
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-black/60 text-white/85 text-[10.5px] backdrop-blur-xs pointer-events-none whitespace-nowrap">
                Scroll to zoom · Hold <kbd className="px-1 py-0.5 rounded bg-white/15 font-mono text-[10px]">Space</kbd> + drag to pan ·{" "}
                {smartCrop.cropToolMode === "polygon"
                  ? "Shift snaps angles · Drag points anytime · "
                  : ""}
                <kbd className="px-1 py-0.5 rounded bg-white/15 font-mono text-[10px]">Esc</kbd> to exit
              </div>
            </div>

            {/* Sleek Bottom Dock Toolbar with live mode presets & options */}
            <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]/95 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] shrink-0">
              {smartCrop.cropToolMode === "straighten" ? (
                <>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                      {(
                        [
                          { id: "corners", label: "Corners" },
                          { id: "flattened", label: "Flattened" },
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          disabled={busy || (m.id === "flattened" && !straightenValid)}
                          onClick={() =>
                            onChange({
                              smartCrop: {
                                ...smartCrop,
                                straighten: { ...smartCrop.straighten, previewMode: m.id },
                              },
                            })
                          }
                          className={`h-6 px-2.5 rounded-md font-medium cursor-pointer disabled:opacity-40 ${
                            smartCrop.straighten.previewMode === m.id
                              ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                              : "text-[var(--text-secondary)]"
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      disabled={busy || straightenDetecting}
                      onClick={() => void runStraightenAutoDetect(activeItem)}
                      className="h-7 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] font-medium text-[var(--text-primary)] flex items-center gap-1 cursor-pointer disabled:opacity-45"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                      {straightenDetecting ? "Detecting…" : "Auto-Detect"}
                    </button>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        onChange({
                          smartCrop: {
                            ...smartCrop,
                            straighten: {
                              ...smartCrop.straighten,
                              outputRotation: (((smartCrop.straighten.outputRotation + 90) % 360) as StraightenOutputRotation),
                            },
                          },
                        })
                      }
                      className="h-7 px-2 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] font-medium text-[var(--text-primary)] flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                      {smartCrop.straighten.outputRotation}°
                    </button>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setStraightenMsg(null);
                        onChange({
                          smartCrop: {
                            ...smartCrop,
                            straighten: {
                              ...smartCrop.straighten,
                              corners: DEFAULT_INSET_QUAD.map((p) => ({ ...p })) as QuadCorners,
                              autoDetected: false,
                              outputRotation: 0,
                            },
                          },
                        });
                      }}
                      className="h-7 px-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                    >
                      Reset
                    </button>

                    <div className="hidden lg:inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                      {STRAIGHTEN_ASPECT_PRESETS.slice(0, 6).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() =>
                            onChange({
                              smartCrop: {
                                ...smartCrop,
                                straighten: {
                                  ...smartCrop.straighten,
                                  aspectPreset: p.id as StraightenAspectPreset,
                                },
                              },
                            })
                          }
                          className={`h-6 px-2 rounded-md font-medium cursor-pointer ${
                            smartCrop.straighten.aspectPreset === p.id
                              ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                              : "text-[var(--text-secondary)]"
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                      {(["bicubic", "lanczos3"] as WarpSampler[]).map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() =>
                            onChange({
                              smartCrop: {
                                ...smartCrop,
                                straighten: { ...smartCrop.straighten, sampler: s },
                              },
                            })
                          }
                          className={`h-6 px-2 rounded-md font-medium cursor-pointer ${
                            smartCrop.straighten.sampler === s
                              ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                              : "text-[var(--text-secondary)]"
                          }`}
                        >
                          {s === "lanczos3" ? "Lanczos-3" : "Bicubic"}
                        </button>
                      ))}
                    </div>

                    <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                      {([1, 1.5, 2] as StraightenUpscale[]).map((u) => (
                        <button
                          key={u}
                          type="button"
                          onClick={() =>
                            onChange({
                              smartCrop: {
                                ...smartCrop,
                                straighten: { ...smartCrop.straighten, upscale: u },
                              },
                            })
                          }
                          className={`h-6 px-1.5 rounded-md font-mono font-medium cursor-pointer ${
                            smartCrop.straighten.upscale === u
                              ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                              : "text-[var(--text-secondary)]"
                          }`}
                        >
                          {u}×
                        </button>
                      ))}
                    </div>

                    <label className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                      <span>Sharpen</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={smartCrop.straighten.sharpenPct}
                        onChange={(e) =>
                          onChange({
                            smartCrop: {
                              ...smartCrop,
                              straighten: {
                                ...smartCrop.straighten,
                                sharpenPct: Number(e.target.value),
                              },
                            },
                          })
                        }
                        className="w-16 accent-[var(--accent)]"
                      />
                      <span className="font-mono tabular-nums w-7 text-right">
                        {smartCrop.straighten.sharpenPct}%
                      </span>
                    </label>

                    {onApplyExport && (
                      <button
                        type="button"
                        disabled={busy || !straightenValid}
                        onClick={onApplyExport}
                        className="h-7 px-3 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white font-medium cursor-pointer disabled:opacity-45"
                      >
                        Export Straightened
                      </button>
                    )}
                  </div>
                </>
              ) : smartCrop.cropToolMode === "polygon" ? (
                <>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                      <button
                        type="button"
                        className="h-6 px-2.5 rounded-md font-medium bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                      >
                        Cutout
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => activateStraighten("polygon")}
                        className="h-6 px-2.5 rounded-md font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        Straighten
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={busy || smartCrop.polygon.points.length === 0}
                      onClick={() =>
                        onChange({
                          smartCrop: {
                            ...smartCrop,
                            polygon: {
                              ...smartCrop.polygon,
                              closed: false,
                              points: smartCrop.polygon.points.slice(0, -1),
                            },
                          },
                        })
                      }
                      className="h-7 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] font-medium text-[var(--text-primary)] flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                      Undo Point
                    </button>

                    <button
                      type="button"
                      disabled={busy || smartCrop.polygon.points.length === 0}
                      onClick={() =>
                        onChange({
                          smartCrop: {
                            ...smartCrop,
                            polygon: {
                              ...EMPTY_POLYGON_CONFIG,
                              exportBounds: smartCrop.polygon.exportBounds,
                            },
                          },
                        })
                      }
                      className="h-7 px-2.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer disabled:opacity-40"
                    >
                      Clear
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                      {(
                        [
                          { id: "original", label: "Original Canvas" },
                          { id: "selection", label: "Selection Bounds" },
                        ] as Array<{ id: PolygonExportBounds; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() =>
                            onChange({
                              smartCrop: {
                                ...smartCrop,
                                polygon: { ...smartCrop.polygon, exportBounds: opt.id },
                              },
                            })
                          }
                          className={`h-6 px-2 rounded-md font-medium cursor-pointer ${
                            smartCrop.polygon.exportBounds === opt.id
                              ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                              : "text-[var(--text-secondary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    {onApplyExport && (
                      <button
                        type="button"
                        disabled={busy || !smartCrop.polygon.closed}
                        onClick={onApplyExport}
                        className="h-7 px-3 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white font-medium cursor-pointer disabled:opacity-45"
                      >
                        Export Cutout
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy || detecting}
                      onClick={() => void runSmartDetect(activeItem, resize.aspect, resize.paddingPct)}
                      className="h-7 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] font-medium text-[var(--text-primary)] flex items-center gap-1 cursor-pointer disabled:opacity-45"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                      {detecting ? "Detecting…" : "Auto Subject"}
                    </button>

                    <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => rotateBy(270)}
                        title="Rotate 90° CCW"
                        className="w-6 h-6 rounded-md hover:bg-[var(--bg-surface-hover)] flex items-center justify-center cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => rotateBy(90)}
                        title="Rotate 90° CW"
                        className="w-6 h-6 rounded-md hover:bg-[var(--bg-surface-hover)] flex items-center justify-center cursor-pointer"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onChange({ resize: { ...resize, flipH: !resize.flipH, autoDetected: false } })}
                        title="Flip horizontal"
                        className={`w-6 h-6 rounded-md hover:bg-[var(--bg-surface-hover)] flex items-center justify-center cursor-pointer ${
                          resize.flipH ? "text-[var(--accent)]" : ""
                        }`}
                      >
                        <FlipHorizontal2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onChange({ resize: { ...resize, flipV: !resize.flipV, autoDetected: false } })}
                        title="Flip vertical"
                        className={`w-6 h-6 rounded-md hover:bg-[var(--bg-surface-hover)] flex items-center justify-center cursor-pointer ${
                          resize.flipV ? "text-[var(--accent)]" : ""
                        }`}
                      >
                        <FlipVertical2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                      {QUICK_SIZE_PRESETS.filter((p) => p.id !== "300x300").map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={busy}
                          onClick={() => applyQuickPreset(preset)}
                          className={`h-6 px-2 rounded-md font-medium cursor-pointer ${
                            resize.activePresetId === preset.id
                              ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                              : "text-[var(--text-secondary)]"
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)]">
                      {(["cover", "contain", "stretch"] as ResizeFitMode[]).map((fm) => (
                        <button
                          key={fm}
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            onChange({
                              resize: {
                                ...resize,
                                fitMode: fm,
                                crop: fm === "cover" ? resize.crop : { x: 0, y: 0, w: 1, h: 1 },
                              },
                            })
                          }
                          className={`h-6 px-2 rounded-md capitalize font-medium cursor-pointer ${
                            resize.fitMode === fm
                              ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs"
                              : "text-[var(--text-secondary)]"
                          }`}
                        >
                          {fm}
                        </button>
                      ))}
                    </div>

                    <label className="flex items-center gap-1 text-[var(--text-secondary)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={resize.showGuides}
                        onChange={(e) => onChange({ resize: { ...resize, showGuides: e.target.checked } })}
                        className="accent-[var(--accent)]"
                      />
                      <span>Grid</span>
                    </label>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => activateStraighten("rect")}
                      className="h-7 px-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)] font-medium text-[var(--text-secondary)] hover:text-[var(--accent)] flex items-center gap-1 cursor-pointer"
                    >
                      <RectangleHorizontal className="w-3.5 h-3.5" />
                      Freeform
                    </button>

                    {onApplyExport && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={onApplyExport}
                        className="h-7 px-3 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white font-medium cursor-pointer disabled:opacity-45"
                      >
                        Export Image
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};

interface ImageUtilityInspectorProps {
  state: ImageUtilityState;
  onChange: (patch: Partial<ImageUtilityState>) => void;
  busy: boolean;
}

export const ImageUtilityInspector: React.FC<ImageUtilityInspectorProps> = ({
  state,
  onChange,
  busy,
}) => {
  const activeItem = getActiveItem(state);
  if (!activeItem) {
    return (
      <div className="rounded-xl bg-[var(--bg-surface-elevated)]/40 border border-[var(--border-hairline)] p-4 text-center text-[12px] text-[var(--text-muted)]">
        Load image(s) in Image Utility to configure Smart Crop, Resize, Passport, Print Sheet, or Batch export.
      </div>
    );
  }

  const passportDims = getPassportDimensionsMm(state.passport);
  const paper =
    PRINT_PAPER_PRESETS.find((p) => p.id === state.sheet.paperId) ?? PRINT_PAPER_PRESETS[0];
  const sheetLayout = computePrintSheetLayout(
    paper.widthMm,
    paper.heightMm,
    passportDims.widthMm,
    passportDims.heightMm,
    state.sheet.dpi,
    state.sheet.marginMm,
    state.sheet.gapMm,
    state.sheet.copies,
  );

  const isPolygonMode =
    state.subMode === "crop-resize" && state.smartCrop.cropToolMode === "polygon";
  const isStraightenMode =
    state.subMode === "crop-resize" && state.smartCrop.cropToolMode === "straighten";
  const straightenInspectorSize = computeStraightenSize(
    activeItem.width,
    activeItem.height,
    state.smartCrop.straighten.corners,
    {
      aspectPreset: state.smartCrop.straighten.aspectPreset,
      upscale: state.smartCrop.straighten.upscale,
      outputRotation: state.smartCrop.straighten.outputRotation,
      hasSharpen: state.smartCrop.straighten.sharpenPct > 0,
    },
  );

  const effDims = getEffectiveDimensions(
    activeItem.width,
    activeItem.height,
    state.resize.rotation,
  );
  const cropResizePlan = computeCropResizePlan(
    effDims.width,
    effDims.height,
    state.resize,
  );

  const outputSizeLabel = (() => {
    if (isStraightenMode) {
      if (!isConvexQuad(state.smartCrop.straighten.corners)) {
        return "Invalid quad";
      }
      return `${straightenInspectorSize.width} × ${straightenInspectorSize.height} px`;
    }
    if (isPolygonMode) {
      if (!state.smartCrop.polygon.closed) {
        return `${state.smartCrop.polygon.points.length} pts (open)`;
      }
      if (state.smartCrop.polygon.exportBounds === "selection") {
        const b = computePolygonBoundsPx(
          state.smartCrop.polygon.points,
          activeItem.width,
          activeItem.height,
        );
        return `${b.width} × ${b.height} px`;
      }
      return `${activeItem.width} × ${activeItem.height} px`;
    }
    if (state.subMode === "crop-resize") {
      if (state.resize.unit === "mm") {
        const wMm = pxToMm(cropResizePlan.outputWidth, state.resize.dpi);
        const hMm = pxToMm(cropResizePlan.outputHeight, state.resize.dpi);
        return `${wMm} × ${hMm} mm (${cropResizePlan.outputWidth}×${cropResizePlan.outputHeight})`;
      }
      return `${cropResizePlan.outputWidth} × ${cropResizePlan.outputHeight} px`;
    }
    if (state.subMode === "passport") {
      return `${mmToPixels(passportDims.widthMm, state.passport.dpi)} × ${mmToPixels(passportDims.heightMm, state.passport.dpi)} px`;
    }
    if (state.subMode === "sheet") {
      return `${sheetLayout.count} copies · ${sheetLayout.paperWidthPx}×${sheetLayout.paperHeightPx}`;
    }
    return `${state.items.length} file${state.items.length === 1 ? "" : "s"}`;
  })();

  return (
    <div className="space-y-3">
      <div className="rounded-xl bg-[var(--bg-surface-elevated)]/50 border border-[var(--border-hairline)] p-2.5 space-y-1.5 text-[12px]">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          Utility Summary
        </div>
        <div className="flex justify-between">
          <span className="text-[var(--text-secondary)]">Tool</span>
          <span className="font-semibold text-[var(--text-primary)]">
            {isStraightenMode
              ? "Straighten"
              : isPolygonMode
                ? "Polygon Crop"
                : SUB_MODES.find((m) => m.id === state.subMode)?.label}
          </span>
        </div>
        {state.subMode === "crop-resize" && !isPolygonMode && !isStraightenMode && (
          <div className="flex justify-between">
            <span className="text-[var(--text-secondary)]">Fit</span>
            <span className="font-medium capitalize text-[var(--text-primary)]">
              {state.resize.outputOverride ? state.resize.fitMode : "Crop"}
              {state.resize.aspect !== "free" ? ` · ${state.resize.aspect}` : ""}
            </span>
          </div>
        )}
        <div className="flex justify-between">
          <span className="text-[var(--text-secondary)]">Output</span>
          <span className="font-mono tabular-nums font-medium text-[var(--accent)]">
            {outputSizeLabel}
          </span>
        </div>
      </div>

      <div className="space-y-1.5">
        <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          Format
        </label>
        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
          {(["png", "jpg", "webp"] as ImageUtilityOutputFormat[]).map((fmt) => {
            const disabledFmt = busy || (isPolygonMode && fmt === "jpg");
            return (
              <button
                key={fmt}
                type="button"
                disabled={disabledFmt}
                title={isPolygonMode && fmt === "jpg" ? "JPG does not support transparency" : undefined}
                onClick={() => onChange({ outputFormat: fmt })}
                className={`h-7 rounded-lg text-[11.5px] font-medium uppercase cursor-pointer ui-transition disabled:opacity-35 disabled:cursor-not-allowed ${
                  state.outputFormat === fmt
                    ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                    : "text-[var(--text-secondary)]"
                }`}
              >
                {fmt}
              </button>
            );
          })}
        </div>
        {isPolygonMode && (
          <div className="text-[11px] text-[var(--text-muted)]">
            Transparent cutout exports as PNG or WebP.
          </div>
        )}
      </div>

      {state.outputFormat !== "png" && (
        <div className="space-y-1.5">
          <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Quality
          </label>
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
            {(["high", "balanced", "small"] as ImageUtilityQuality[]).map((q) => (
              <button
                key={q}
                type="button"
                disabled={busy}
                onClick={() => onChange({ outputQuality: q })}
                className={`h-7 rounded-lg text-[11.5px] font-medium capitalize cursor-pointer ui-transition ${
                  state.outputQuality === q
                    ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                    : "text-[var(--text-secondary)]"
                }`}
              >
                {q}
              </button>
            ))}
          </div>
        </div>
      )}

      {state.subMode !== "batch" && (
        <div className="space-y-1">
          <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Output name
          </label>
          <div className="flex items-center rounded-lg bg-[var(--bg-input)] border border-[var(--border-strong)] overflow-hidden">
            <input
              type="text"
              disabled={busy}
              value={state.outputStem}
              onChange={(e) => onChange({ outputStem: e.target.value })}
              className="flex-1 min-w-0 h-8 px-2.5 bg-transparent font-mono text-[12px] text-[var(--text-primary)] focus:outline-none"
            />
            <span className="px-2 h-8 flex items-center text-[11px] font-mono uppercase text-[var(--text-muted)] border-l border-[var(--border-hairline)]">
              .{state.outputFormat}
            </span>
          </div>
        </div>
      )}

      <div className="rounded-xl bg-[var(--bg-surface-elevated)]/40 border border-[var(--border-hairline)] p-2.5 text-[11px] text-[var(--text-muted)] flex items-start gap-2">
        <ImageIcon className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[var(--accent)]" />
        <span>
          Processed locally on-device with zero uploads. Originals are never modified.
        </span>
      </div>
    </div>
  );
};
