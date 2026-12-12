import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  GraphicCanvas,
  paintInventoryShape,
  type GraphicResult,
  type InventoryShapeKind,
} from '../utils/graphicBraille';
import {
  SHAPES_SECTION_CATEGORIES,
  getShapeEntry,
  shapeCategoryLabel,
  shapeLabel,
  shapeShortLabel,
  shapesInCategory,
  type ShapeCatalogCategory,
} from '../utils/shapeCatalog';
// pdfjs-dist is pinned to 3.11.174 (client/package.json) on purpose:
// - pdf.js 4.x's default build calls Promise.withResolvers (Chrome 119+), so
//   PDF import would break on school Chromebooks past their update cutoff.
// - pdf.js < 4.2.67 has CVE-2024-4367 (a crafted PDF font can run script).
//   loadPdfJs callers must keep `isEvalSupported: false` in getDocument;
//   that is the advisory's mitigation for 3.x.
// Before upgrading, check old-Chromebook support. Once on >= 4.2.67, the
// flag is no longer needed for the CVE.
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.js?url';
import { asciiToUnicodeBraille } from '../utils/braille';
import { BrailleCell } from './BrailleCell';
import { useBraille, type MathCode } from '../hooks/useBraille';
import { DEFAULT_TABLE } from '../utils/tableRegistry';
import {
  DEFAULT_LINE_COLOR,
  DEFAULT_TEXT_COLOR,
  buildLabelDotMask,
  compositeDesignScene,
  isTextObject,
  objectColor,
  type CanvasObject,
  type RaisedStampObject,
  type StampObject,
} from '../utils/tactileDesign';

export type DesignTool =
  | 'pointer'
  | 'pencil'
  | 'eraser'
  | 'line'
  | 'leader'
  | 'stamp'
  | 'label'
  | 'raisedStamp';

const DRAFT_KEY = 'graham-tactile-design-draft';
const PREVIEW_PREF_KEY = 'graham-tactile-design-preview-visible';

/**
 * Freehand drawing grid, one entry per braille dot. `null` = no dot; a string
 * is the on-screen color the dot was drawn with.
 */
type InkGrid = (string | null)[][];

type PhotoRotation = 0 | 90 | 180 | 270;

/** One undo step: everything that makes up the drawing itself. */
type HistorySnapshot = {
  inkGrid: InkGrid;
  objects: CanvasObject[];
  widthCells: number;
  heightCells: number;
};

const HISTORY_LIMIT = 100;
/** Repeated edits of the same kind within this window become one undo step. */
const HISTORY_MERGE_MS = 1000;

/** True when the keyboard is in a text box, where Ctrl+Z should undo typing instead. */
function isTextEntry(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT') return false;
  const type = (el as HTMLInputElement).type;
  return type === 'text' || type === 'number' || type === 'search';
}

type DraftPayload = {
  widthCells: number;
  heightCells: number;
  /** Legacy (pre-color) drafts stored a plain on/off grid. */
  drawingGrid?: boolean[][];
  drawingInk?: InkGrid;
  objects: CanvasObject[];
  photoImage: string | null;
  photoOpacity: number;
  photoScale: number;
  photoOffsetX: number;
  photoOffsetY: number;
  photoRotation?: PhotoRotation;
  lineColor?: string;
  textColor?: string;
};

/** High-contrast presets; the custom picker covers anything else. */
const COLOR_SWATCHES: { hex: string; nameKey: string }[] = [
  { hex: DEFAULT_LINE_COLOR, nameKey: 'graphics.tactile.colors.blue' },
  { hex: DEFAULT_TEXT_COLOR, nameKey: 'graphics.tactile.colors.green' },
  { hex: '#ffd400', nameKey: 'graphics.tactile.colors.yellow' },
  { hex: '#ff8c00', nameKey: 'graphics.tactile.colors.orange' },
  { hex: '#ff2d2d', nameKey: 'graphics.tactile.colors.red' },
  { hex: '#ff3ec8', nameKey: 'graphics.tactile.colors.pink' },
  { hex: '#a06bff', nameKey: 'graphics.tactile.colors.purple' },
  { hex: '#ffffff', nameKey: 'graphics.tactile.colors.white' },
  { hex: '#000000', nameKey: 'graphics.tactile.colors.black' },
];

function createBlankGrid(wCells: number, hCells: number): InkGrid {
  return Array.from({ length: hCells * 3 }, () => Array<string | null>(wCells * 2).fill(null));
}

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function cloneGrid(grid: InkGrid): InkGrid {
  return grid.map((row) => [...row]);
}

function isPhotoRotation(value: unknown): value is PhotoRotation {
  return value === 0 || value === 90 || value === 180 || value === 270;
}

/** Text that is readable on top of a given swatch color. */
function contrastText(hex: string): string {
  const n = parseInt(hex.replace('#', ''), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#000' : '#fff';
}

/** Returns a copy of the image turned clockwise by `rotation` degrees. */
async function rotateImageDataUrl(src: string, rotation: PhotoRotation): Promise<string> {
  const img = new Image();
  img.src = src;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('image load failed'));
  });
  const quarter = rotation === 90 || rotation === 270;
  const out = document.createElement('canvas');
  out.width = quarter ? img.naturalHeight : img.naturalWidth;
  out.height = quarter ? img.naturalWidth : img.naturalHeight;
  const ctx = out.getContext('2d');
  if (!ctx) return src;
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
  return out.toDataURL('image/png');
}

interface ColorPickerProps {
  label: string;
  value: string;
  onChange: (hex: string) => void;
}

function ColorPicker({ label, value, onChange }: ColorPickerProps) {
  const { t } = useTranslation();
  const current = value.toLowerCase();
  return (
    <div role="group" aria-label={label} style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
      <span style={{ fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '6px' }}>
        <span
          aria-hidden="true"
          style={{
            width: '14px',
            height: '14px',
            borderRadius: '3px',
            background: value,
            border: '1px solid var(--border-color)',
            display: 'inline-block',
          }}
        />
        {label}
      </span>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' }}>
        {COLOR_SWATCHES.map((swatch) => {
          const active = current === swatch.hex.toLowerCase();
          const name = t(swatch.nameKey);
          return (
            <button
              key={swatch.hex}
              type="button"
              title={name}
              aria-label={name}
              aria-pressed={active}
              onClick={() => onChange(swatch.hex)}
              style={{
                width: '24px',
                height: '24px',
                padding: 0,
                borderRadius: '4px',
                background: swatch.hex,
                color: contrastText(swatch.hex),
                border: active ? '2px solid var(--accent)' : '1px solid var(--border-color)',
                boxShadow: active ? '0 0 0 2px var(--bg-card)' : undefined,
                fontSize: '0.8rem',
                fontWeight: 700,
                lineHeight: 1,
                cursor: 'pointer',
              }}
            >
              {active ? '✓' : ''}
            </button>
          );
        })}
        <label
          title={t('graphics.tactile.colors.custom')}
          style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}
        >
          <input
            type="color"
            value={current}
            onChange={(e) => onChange(e.target.value)}
            aria-label={`${label}: ${t('graphics.tactile.colors.custom')}`}
            style={{ width: '32px', height: '26px', padding: 0, border: 'none', background: 'none', cursor: 'pointer' }}
          />
          <span style={{ fontSize: '0.72rem', opacity: 0.85 }}>{t('graphics.tactile.colors.custom')}</span>
        </label>
      </div>
    </div>
  );
}

const sectionStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.5rem',
  border: '1px solid var(--border-color)',
  padding: '0.6rem',
  borderRadius: '6px',
  background: 'var(--bg-card)',
};

const sectionHeadingStyle: React.CSSProperties = {
  margin: 0,
  fontSize: '0.72rem',
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
  opacity: 0.75,
};

const smallBtnStyle: React.CSSProperties = { padding: '3px 8px', fontSize: '0.75rem', textTransform: 'none' };

interface TactileDesignCanvasProps {
  defaultCellsPerRow: number;
  defaultLinesPerPage: number;
  brailleTable?: string;
  mathCode?: MathCode;
  onPreviewChange: (preview: GraphicResult) => void;
}

export function TactileDesignCanvas({
  defaultCellsPerRow,
  defaultLinesPerPage,
  brailleTable = DEFAULT_TABLE,
  mathCode = 'nemeth',
  onPreviewChange,
}: TactileDesignCanvasProps) {
  const { t } = useTranslation();
  const { translateAsync, workerReady } = useBraille();

  const [photoImage, setPhotoImage] = useState<string | null>(null);
  const [photoRotation, setPhotoRotation] = useState<PhotoRotation>(0);
  /** `photoImage` turned by `photoRotation`; this is what is shown and traced. */
  const [displayPhoto, setDisplayPhoto] = useState<string | null>(null);
  const [lineColor, setLineColor] = useState(DEFAULT_LINE_COLOR);
  const [textColor, setTextColor] = useState(DEFAULT_TEXT_COLOR);
  const [previewVisible, setPreviewVisible] = useState(() => {
    try {
      return localStorage.getItem(PREVIEW_PREF_KEY) !== 'false';
    } catch {
      return true;
    }
  });
  const [previewWidth, setPreviewWidth] = useState(0);
  const [widthCells, setWidthCells] = useState(defaultCellsPerRow);
  const [heightCells, setHeightCells] = useState(defaultLinesPerPage);
  const [photoOpacity, setPhotoOpacity] = useState(0.5);
  const [photoScale, setPhotoScale] = useState(100);
  const [photoOffsetX, setPhotoOffsetX] = useState(0);
  const [photoOffsetY, setPhotoOffsetY] = useState(0);
  const [tool, setTool] = useState<DesignTool>('pencil');
  const [brushSize, setBrushSize] = useState(1);
  const [stampShape, setStampShape] = useState<InventoryShapeKind>('flower');
  const [stampCategory, setStampCategory] = useState<ShapeCatalogCategory>('basics');
  const [stampSize, setStampSize] = useState(15);
  const [stampFilled, setStampFilled] = useState(false);
  const [stampCrossParams, setStampCrossParams] = useState({
    lengthHorizontal: 10,
    thicknessVertical: 2,
    thicknessHorizontal: 2,
    heightRatio: 0.35,
  });
  const [gridVisible, setGridVisible] = useState(true);
  const [inkGrid, setInkGrid] = useState<InkGrid>(() =>
    createBlankGrid(defaultCellsPerRow, defaultLinesPerPage),
  );
  const drawingGrid = useMemo(() => inkGrid.map((row) => row.map((c) => c !== null)), [inkGrid]);
  const [objects, setObjects] = useState<CanvasObject[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [labelText, setLabelText] = useState('');
  const [labelPendingBrf, setLabelPendingBrf] = useState<string | null>(null);
  const [labelStatus, setLabelStatus] = useState<string | null>(null);
  const [raisedText, setRaisedText] = useState('ABC');
  const [raisedFontSize, setRaisedFontSize] = useState(18);
  const [thresholdAssist, setThresholdAssist] = useState(140);
  const [isDrawing, setIsDrawing] = useState(false);
  const [drawMode, setDrawMode] = useState(true);
  const [lineStart, setLineStart] = useState<{ x: number; y: number } | null>(null);
  const [mouseHover, setMouseHover] = useState<{ x: number; y: number } | null>(null);
  const [dragOffset, setDragOffset] = useState<{ dx: number; dy: number } | null>(null);
  /** Space available for the drawing page (the page itself keeps square dots). */
  const [areaSize, setAreaSize] = useState({ w: 0, h: 0 });
  const [printFont, setPrintFont] = useState<import('opentype.js').Font | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const areaRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  /**
   * Becomes true in the same render that applies the restored draft, so the
   * save effect never overwrites the stored draft with blank start-up state.
   */
  const [draftLoaded, setDraftLoaded] = useState(false);

  // Load Open Sans for raised-print stamps
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { parse } = await import('opentype.js');
        const fontUrl = (await import('@fontsource/open-sans/files/open-sans-latin-700-normal.woff?url')).default;
        const ab = await fetch(fontUrl).then((r) => r.arrayBuffer());
        if (!cancelled) setPrintFont(parse(ab));
      } catch (err) {
        console.error('Failed to load raised-print font', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Restore draft once
  useEffect(() => {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const draft = JSON.parse(raw) as DraftPayload;
        const ink: InkGrid | null = Array.isArray(draft?.drawingInk)
          ? draft.drawingInk
          : Array.isArray(draft?.drawingGrid)
            ? draft.drawingGrid.map((row) => row.map((on) => (on ? DEFAULT_LINE_COLOR : null)))
            : null;
        if (ink && Array.isArray(draft.objects)) {
          setWidthCells(draft.widthCells || defaultCellsPerRow);
          setHeightCells(draft.heightCells || defaultLinesPerPage);
          setInkGrid(ink);
          setObjects(draft.objects);
          setPhotoImage(draft.photoImage);
          setPhotoOpacity(draft.photoOpacity ?? 0.5);
          setPhotoScale(draft.photoScale ?? 100);
          setPhotoOffsetX(draft.photoOffsetX ?? 0);
          setPhotoOffsetY(draft.photoOffsetY ?? 0);
          setPhotoRotation(isPhotoRotation(draft.photoRotation) ? draft.photoRotation : 0);
          if (draft.lineColor) setLineColor(draft.lineColor);
          if (draft.textColor) setTextColor(draft.textColor);
        }
      }
    } catch {
      /* ignore corrupt draft */
    }
    setDraftLoaded(true);
  }, [defaultCellsPerRow, defaultLinesPerPage]);

  // Persist draft
  useEffect(() => {
    if (!draftLoaded) return;
    const payload: DraftPayload = {
      widthCells,
      heightCells,
      drawingInk: inkGrid,
      objects,
      photoImage,
      photoOpacity,
      photoScale,
      photoOffsetX,
      photoOffsetY,
      photoRotation,
      lineColor,
      textColor,
    };
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
    } catch {
      /* quota */
    }
  }, [
    draftLoaded,
    widthCells,
    heightCells,
    inkGrid,
    objects,
    photoImage,
    photoOpacity,
    photoScale,
    photoOffsetX,
    photoOffsetY,
    photoRotation,
    lineColor,
    textColor,
  ]);

  // Turn the guide photo when its orientation changes.
  useEffect(() => {
    if (!photoImage) {
      setDisplayPhoto(null);
      return;
    }
    if (photoRotation === 0) {
      setDisplayPhoto(photoImage);
      return;
    }
    let cancelled = false;
    rotateImageDataUrl(photoImage, photoRotation)
      .then((url) => {
        if (!cancelled) setDisplayPhoto(url);
      })
      .catch(() => {
        if (!cancelled) setDisplayPhoto(photoImage);
      });
    return () => {
      cancelled = true;
    };
  }, [photoImage, photoRotation]);

  useEffect(() => {
    try {
      localStorage.setItem(PREVIEW_PREF_KEY, String(previewVisible));
    } catch {
      /* storage unavailable */
    }
  }, [previewVisible]);

  useEffect(() => {
    setInkGrid((current) => {
      const newH = heightCells * 3;
      const newW = widthCells * 2;
      const next = createBlankGrid(widthCells, heightCells);
      for (let y = 0; y < Math.min(current.length, newH); y++) {
        for (let x = 0; x < Math.min(current[0]?.length ?? 0, newW); x++) {
          next[y][x] = current[y][x];
        }
      }
      return next;
    });
  }, [widthCells, heightCells]);

  const raisedPaint = useCallback(
    (canvas: GraphicCanvas, obj: RaisedStampObject) => {
      if (!printFont) return;
      canvas.drawVectorPrintTextToDots(
        printFont,
        obj.text,
        obj.x,
        obj.y,
        obj.fontSize,
        obj.letterType === 'thin' ? false : obj.filled,
      );
    },
    [printFont],
  );

  const preview = useMemo(
    () => compositeDesignScene(widthCells, heightCells, drawingGrid, objects, raisedPaint),
    [widthCells, heightCells, drawingGrid, objects, raisedPaint],
  );

  const labelMask = useMemo(
    () => buildLabelDotMask(widthCells, heightCells, objects),
    [widthCells, heightCells, objects],
  );

  useEffect(() => {
    onPreviewChange(preview);
  }, [preview, onPreviewChange]);

  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const updateSize = (width: number, height: number) => {
      const w = Math.floor(width);
      const h = Math.floor(height);
      setAreaSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    updateSize(area.clientWidth, area.clientHeight);
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      updateSize(entry.contentRect.width, entry.contentRect.height);
    });
    ro.observe(area);
    return () => ro.disconnect();
  }, []);

  // Track the preview column width so the braille cells can scale to fit it.
  useEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    setPreviewWidth(el.clientWidth);
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setPreviewWidth(Math.floor(entry.contentRect.width));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [previewVisible]);

  /**
   * The drawing page is sized so every braille dot is square on screen, which
   * keeps the guide photo, the dots and "Trace photo" lined up exactly.
   */
  const pageBox = useMemo(() => {
    const cols = widthCells * 2;
    const rows = heightCells * 3;
    const dot = Math.max(0, Math.min(areaSize.w / cols, areaSize.h / rows));
    return { w: Math.floor(dot * cols), h: Math.floor(dot * rows) };
  }, [areaSize, widthCells, heightCells]);

  const applyBrush = (grid: InkGrid, gridX: number, gridY: number, val: string | null) => {
    const cols = widthCells * 2;
    const rows = heightCells * 3;
    const radius = (brushSize - 1) / 2;
    for (let dy = -Math.ceil(radius); dy <= Math.ceil(radius); dy++) {
      for (let dx = -Math.ceil(radius); dx <= Math.ceil(radius); dx++) {
        if (dx * dx + dy * dy <= radius * radius + 0.1) {
          const tx = gridX + dx;
          const ty = gridY + dy;
          if (tx >= 0 && tx < cols && ty >= 0 && ty < rows) grid[ty][tx] = val;
        }
      }
    }
  };

  const drawLineOnGrid = (
    grid: InkGrid,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    val: string | null,
  ) => {
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;
    let cx = x0;
    let cy = y0;
    while (true) {
      applyBrush(grid, cx, cy, val);
      if (cx === x1 && cy === y1) break;
      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        cx += sx;
      }
      if (e2 < dx) {
        err += dx;
        cy += sy;
      }
    }
  };

  /** Each placed object painted on its own layer so it can carry its own color. */
  const objectLayers = useMemo(() => {
    const graphic: { color: string; data: boolean[][] }[] = [];
    const labels: { color: string; data: boolean[][] }[] = [];
    for (const obj of objects) {
      const c = new GraphicCanvas(widthCells, heightCells);
      if (obj.kind === 'stamp') {
        paintInventoryShape(c, obj.shape, obj.cx, obj.cy, obj.size, obj.filled, obj.crossParams);
      } else if (obj.kind === 'leader') {
        c.drawLine(obj.x0, obj.y0, obj.x1, obj.y1);
      } else if (obj.kind === 'raisedStamp') {
        raisedPaint(c, obj);
      } else if (obj.kind === 'label') {
        c.paintBrailleString(obj.cellX, obj.cellY, obj.brfAscii);
      }
      (obj.kind === 'label' ? labels : graphic).push({ color: objectColor(obj), data: c.data });
    }
    return { graphic, labels };
  }, [objects, widthCells, heightCells, raisedPaint]);

  // HTML canvas paint
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cols = widthCells * 2;
    const rows = heightCells * 3;
    const cellWidth = rect.width / cols;
    const cellHeight = rect.height / rows;

    ctx.clearRect(0, 0, rect.width, rect.height);
    const dotRadius = Math.min(cellWidth, cellHeight) * 0.35;
    const fillDot = (x: number, y: number) => {
      ctx.beginPath();
      ctx.arc((x + 0.5) * cellWidth, (y + 0.5) * cellHeight, dotRadius, 0, 2 * Math.PI);
      ctx.fill();
    };

    if (gridVisible) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          if (!inkGrid[y]?.[x] && !labelMask[y]?.[x]) {
            const cx = (x + 0.5) * cellWidth;
            const cy = (y + 0.5) * cellHeight;
            ctx.beginPath();
            ctx.arc(cx, cy, 1.2, 0, 2 * Math.PI);
            ctx.fill();
          }
        }
      }
    }

    // Freehand dots, each in the color it was drawn with
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const ink = inkGrid[y]?.[x];
        if (ink && !labelMask[y]?.[x]) {
          if (ctx.fillStyle !== ink) ctx.fillStyle = ink;
          fillDot(x, y);
        }
      }
    }

    // Stamps, leader lines and raised print, in placement order
    for (const layer of objectLayers.graphic) {
      ctx.fillStyle = layer.color;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          if (layer.data[y]?.[x] && !labelMask[y]?.[x]) fillDot(x, y);
        }
      }
    }

    // Braille labels on top
    for (const layer of objectLayers.labels) {
      ctx.fillStyle = layer.color;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          if (layer.data[y]?.[x]) fillDot(x, y);
        }
      }
    }

    // Selection highlight for labels / stamps / leaders
    if (selectedId) {
      const sel = objects.find((o) => o.id === selectedId);
      if (sel) {
        ctx.strokeStyle = 'rgba(255, 220, 50, 0.95)';
        ctx.lineWidth = 2;
        if (sel.kind === 'label') {
          const w = Math.max(1, sel.brfAscii.replace(/\n/g, '').length);
          ctx.strokeRect(
            sel.cellX * 2 * cellWidth,
            sel.cellY * 3 * cellHeight,
            w * 2 * cellWidth,
            3 * cellHeight,
          );
        } else if (sel.kind === 'stamp') {
          const r = sel.size + 2;
          ctx.strokeRect(
            (sel.cx - r) * cellWidth,
            (sel.cy - r) * cellHeight,
            r * 2 * cellWidth,
            r * 2 * cellHeight,
          );
        } else if (sel.kind === 'leader') {
          ctx.beginPath();
          ctx.moveTo((sel.x0 + 0.5) * cellWidth, (sel.y0 + 0.5) * cellHeight);
          ctx.lineTo((sel.x1 + 0.5) * cellWidth, (sel.y1 + 0.5) * cellHeight);
          ctx.stroke();
        } else if (sel.kind === 'raisedStamp') {
          ctx.strokeRect(
            sel.x * cellWidth,
            sel.y * cellHeight,
            sel.fontSize * 2 * cellWidth,
            sel.fontSize * cellHeight,
          );
        }
      }
    }

    if ((tool === 'line' || tool === 'leader') && lineStart && mouseHover) {
      ctx.save();
      ctx.globalAlpha = 0.75;
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = tool === 'leader' ? 1.5 : Math.max(1.5, brushSize * dotRadius);
      ctx.beginPath();
      ctx.moveTo((lineStart.x + 0.5) * cellWidth, (lineStart.y + 0.5) * cellHeight);
      ctx.lineTo((mouseHover.x + 0.5) * cellWidth, (mouseHover.y + 0.5) * cellHeight);
      ctx.stroke();
      ctx.restore();
    }

    if (tool === 'stamp' && mouseHover) {
      const previewCanvas = new GraphicCanvas(widthCells, heightCells);
      paintInventoryShape(
        previewCanvas,
        stampShape,
        mouseHover.x,
        mouseHover.y,
        stampSize,
        stampFilled,
        stampCrossParams,
      );
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = lineColor;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          if (previewCanvas.data[y]?.[x]) fillDot(x, y);
        }
      }
      ctx.restore();
    }

    if (tool === 'label' && mouseHover && labelPendingBrf) {
      const previewCanvas = new GraphicCanvas(widthCells, heightCells);
      const cellX = Math.floor(mouseHover.x / 2);
      const cellY = Math.floor(mouseHover.y / 3);
      previewCanvas.paintBrailleString(cellX, cellY, labelPendingBrf);
      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = textColor;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          if (previewCanvas.data[y]?.[x]) fillDot(x, y);
        }
      }
      ctx.restore();
    }
  }, [
    inkGrid,
    widthCells,
    heightCells,
    gridVisible,
    tool,
    lineStart,
    mouseHover,
    stampShape,
    stampSize,
    stampFilled,
    stampCrossParams,
    brushSize,
    pageBox,
    objects,
    objectLayers,
    selectedId,
    labelMask,
    labelPendingBrf,
    lineColor,
    textColor,
  ]);

  const getGridCoords = (
    e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>,
  ) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    let clientX = 0;
    let clientY = 0;
    if ('touches' in e) {
      if (e.touches.length === 0) return null;
      clientX = e.touches[0].clientX - rect.left;
      clientY = e.touches[0].clientY - rect.top;
    } else {
      clientX = e.clientX - rect.left;
      clientY = e.clientY - rect.top;
    }
    const cols = widthCells * 2;
    const rows = heightCells * 3;
    const gridX = Math.floor((clientX / rect.width) * cols);
    const gridY = Math.floor((clientY / rect.height) * rows);
    return {
      x: Math.max(0, Math.min(cols - 1, gridX)),
      y: Math.max(0, Math.min(rows - 1, gridY)),
    };
  };

  const hitTest = (dotX: number, dotY: number): CanvasObject | null => {
    // Prefer later objects (on top)
    for (let i = objects.length - 1; i >= 0; i--) {
      const obj = objects[i];
      if (obj.kind === 'label') {
        const len = Math.max(1, obj.brfAscii.replace(/\n/g, '').length);
        const x0 = obj.cellX * 2;
        const y0 = obj.cellY * 3;
        const x1 = x0 + len * 2 - 1;
        const y1 = y0 + 2;
        if (dotX >= x0 && dotX <= x1 && dotY >= y0 && dotY <= y1) return obj;
      } else if (obj.kind === 'stamp') {
        const r = obj.size + 1;
        if (Math.abs(dotX - obj.cx) <= r && Math.abs(dotY - obj.cy) <= r) return obj;
      } else if (obj.kind === 'leader') {
        // Rough distance to segment
        const dx = obj.x1 - obj.x0;
        const dy = obj.y1 - obj.y0;
        const len2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((dotX - obj.x0) * dx + (dotY - obj.y0) * dy) / len2));
        const px = obj.x0 + t * dx;
        const py = obj.y0 + t * dy;
        if ((dotX - px) ** 2 + (dotY - py) ** 2 <= 9) return obj;
      } else if (obj.kind === 'raisedStamp') {
        if (
          dotX >= obj.x &&
          dotX <= obj.x + obj.fontSize * 2 &&
          dotY >= obj.y &&
          dotY <= obj.y + obj.fontSize
        ) {
          return obj;
        }
      }
    }
    return null;
  };

  const prepareLabel = async () => {
    const text = labelText.trim();
    if (!text) {
      setLabelPendingBrf(null);
      setLabelStatus(t('graphics.tactile.labelEmpty'));
      return;
    }
    if (!workerReady) {
      setLabelStatus(t('graphics.tactile.labelWaiting'));
      return;
    }
    try {
      setLabelStatus(t('graphics.tactile.labelTranslating'));
      const brf = await translateAsync(text, brailleTable, mathCode);
      const singleLine = brf.replace(/\r?\n/g, ' ').trim();
      setLabelPendingBrf(singleLine || text);
      setLabelStatus(t('graphics.tactile.labelReady'));
    } catch (err) {
      console.error(err);
      setLabelStatus(t('graphics.tactile.labelError'));
    }
  };

  useEffect(() => {
    if (tool !== 'label') return;
    const handle = window.setTimeout(() => {
      void prepareLabel();
    }, 350);
    return () => window.clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labelText, tool, brailleTable, mathCode, workerReady]);

  // ── Undo / redo ──────────────────────────────────────────────────────────
  const latestRef = useRef<HistorySnapshot>({ inkGrid, objects, widthCells, heightCells });
  useLayoutEffect(() => {
    latestRef.current = { inkGrid, objects, widthCells, heightCells };
  });
  const undoStackRef = useRef<HistorySnapshot[]>([]);
  const redoStackRef = useRef<HistorySnapshot[]>([]);
  const lastRecordRef = useRef<{ key: string; at: number } | null>(null);
  /** Set while dragging an item with Pointer so the whole drag is one undo step. */
  const dragRecordedRef = useRef(false);
  const [historyCounts, setHistoryCounts] = useState({ undo: 0, redo: 0 });

  const syncHistoryCounts = useCallback(() => {
    setHistoryCounts({ undo: undoStackRef.current.length, redo: redoStackRef.current.length });
  }, []);

  /**
   * Save the drawing as it is right now, before a change is made.
   * Calls that share a `mergeKey` in quick succession (slider drags, arrow-key
   * nudges, typing a grid size) are kept as a single step.
   */
  const recordHistory = useCallback(
    (mergeKey?: string) => {
      const now = Date.now();
      const last = lastRecordRef.current;
      lastRecordRef.current = mergeKey ? { key: mergeKey, at: now } : null;
      if (mergeKey && last && last.key === mergeKey && now - last.at < HISTORY_MERGE_MS) return;
      undoStackRef.current.push(latestRef.current);
      if (undoStackRef.current.length > HISTORY_LIMIT) undoStackRef.current.shift();
      redoStackRef.current = [];
      syncHistoryCounts();
    },
    [syncHistoryCounts],
  );

  const restoreSnapshot = useCallback((snap: HistorySnapshot) => {
    setWidthCells(snap.widthCells);
    setHeightCells(snap.heightCells);
    setInkGrid(snap.inkGrid);
    setObjects(snap.objects);
    setSelectedId((id) => (id && snap.objects.some((o) => o.id === id) ? id : null));
    setLineStart(null);
    setIsDrawing(false);
    setDragOffset(null);
  }, []);

  const undo = useCallback(() => {
    const previous = undoStackRef.current.pop();
    if (!previous) return;
    redoStackRef.current.push(latestRef.current);
    lastRecordRef.current = null;
    restoreSnapshot(previous);
    syncHistoryCounts();
  }, [restoreSnapshot, syncHistoryCounts]);

  const redo = useCallback(() => {
    const next = redoStackRef.current.pop();
    if (!next) return;
    undoStackRef.current.push(latestRef.current);
    lastRecordRef.current = null;
    restoreSnapshot(next);
    syncHistoryCounts();
  }, [restoreSnapshot, syncHistoryCounts]);

  const nudgeSelected = useCallback(
    (dx: number, dy: number) => {
      if (!selectedId) return;
      recordHistory(`nudge-${selectedId}`);
      setObjects((list) =>
        list.map((obj) => {
          if (obj.id !== selectedId) return obj;
          if (obj.kind === 'label') {
            return {
              ...obj,
              cellX: Math.max(0, obj.cellX + dx),
              cellY: Math.max(0, obj.cellY + dy),
            };
          }
          if (obj.kind === 'stamp') {
            return { ...obj, cx: obj.cx + dx * 2, cy: obj.cy + dy * 3 };
          }
          if (obj.kind === 'leader') {
            return {
              ...obj,
              x0: obj.x0 + dx * 2,
              y0: obj.y0 + dy * 3,
              x1: obj.x1 + dx * 2,
              y1: obj.y1 + dy * 3,
            };
          }
          if (obj.kind === 'raisedStamp') {
            return { ...obj, x: obj.x + dx * 2, y: obj.y + dy * 3 };
          }
          return obj;
        }),
      );
    },
    [selectedId, recordHistory],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const key = e.key.toLowerCase();
        const isUndo = key === 'z' && !e.shiftKey;
        const isRedo = (key === 'z' && e.shiftKey) || key === 'y';
        if ((isUndo || isRedo) && !isTextEntry(e.target)) {
          e.preventDefault();
          if (isUndo) undo();
          else redo();
        }
        return;
      }
      // Leave keys alone while a form control (slider, text box, list) has focus.
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedId) {
          e.preventDefault();
          recordHistory();
          setObjects((list) => list.filter((o) => o.id !== selectedId));
          setSelectedId(null);
        }
      } else if (e.key === 'ArrowLeft') {
        if (selectedId && tool === 'pointer') {
          e.preventDefault();
          nudgeSelected(-1, 0);
        }
      } else if (e.key === 'ArrowRight') {
        if (selectedId && tool === 'pointer') {
          e.preventDefault();
          nudgeSelected(1, 0);
        }
      } else if (e.key === 'ArrowUp') {
        if (selectedId && tool === 'pointer') {
          e.preventDefault();
          nudgeSelected(0, -1);
        }
      } else if (e.key === 'ArrowDown') {
        if (selectedId && tool === 'pointer') {
          e.preventDefault();
          nudgeSelected(0, 1);
        }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId, tool, nudgeSelected, recordHistory, undo, redo]);

  const handlePointerDown = (coords: { x: number; y: number }) => {
    if (tool === 'pointer') {
      const hit = hitTest(coords.x, coords.y);
      setSelectedId(hit?.id ?? null);
      dragRecordedRef.current = false;
      if (hit) {
        if (hit.kind === 'label') {
          setDragOffset({
            dx: coords.x - hit.cellX * 2,
            dy: coords.y - hit.cellY * 3,
          });
        } else if (hit.kind === 'stamp') {
          setDragOffset({ dx: coords.x - hit.cx, dy: coords.y - hit.cy });
        } else if (hit.kind === 'raisedStamp') {
          setDragOffset({ dx: coords.x - hit.x, dy: coords.y - hit.y });
        } else if (hit.kind === 'leader') {
          setDragOffset({ dx: coords.x - hit.x0, dy: coords.y - hit.y0 });
        }
        setIsDrawing(true);
      }
      return;
    }

    if (tool === 'stamp') {
      recordHistory();
      setObjects((list) => [
        ...list,
        {
          id: newId(),
          kind: 'stamp',
          shape: stampShape,
          cx: coords.x,
          cy: coords.y,
          size: stampSize,
          filled: stampFilled,
          crossParams: { ...stampCrossParams },
          color: lineColor,
        },
      ]);
      return;
    }

    if (tool === 'label') {
      if (!labelPendingBrf) {
        setLabelStatus(t('graphics.tactile.labelNeedText'));
        return;
      }
      const cellX = Math.floor(coords.x / 2);
      const cellY = Math.floor(coords.y / 3);
      recordHistory();
      setObjects((list) => [
        ...list,
        {
          id: newId(),
          kind: 'label',
          cellX,
          cellY,
          sourceText: labelText.trim(),
          brfAscii: labelPendingBrf,
          table: brailleTable,
          color: textColor,
        },
      ]);
      setSelectedId(null);
      return;
    }

    if (tool === 'raisedStamp') {
      recordHistory();
      setObjects((list) => [
        ...list,
        {
          id: newId(),
          kind: 'raisedStamp',
          text: raisedText || 'A',
          x: coords.x,
          y: coords.y,
          fontSize: raisedFontSize,
          filled: true,
          letterType: 'bubble',
          color: textColor,
        },
      ]);
      return;
    }

    if (tool === 'line' || tool === 'leader') {
      setIsDrawing(true);
      setLineStart(coords);
      return;
    }

    setIsDrawing(true);
    const mode = tool === 'pencil';
    setDrawMode(mode);
    recordHistory();
    setInkGrid((current) => {
      const grid = cloneGrid(current);
      applyBrush(grid, coords.x, coords.y, mode ? lineColor : null);
      return grid;
    });
  };

  const handlePointerMove = (coords: { x: number; y: number }) => {
    setMouseHover(coords);
    if (!isDrawing) return;

    if (tool === 'pointer' && selectedId && dragOffset) {
      if (!dragRecordedRef.current) {
        recordHistory();
        dragRecordedRef.current = true;
      }
      setObjects((list) =>
        list.map((obj) => {
          if (obj.id !== selectedId) return obj;
          if (obj.kind === 'label') {
            return {
              ...obj,
              cellX: Math.max(0, Math.floor((coords.x - dragOffset.dx) / 2)),
              cellY: Math.max(0, Math.floor((coords.y - dragOffset.dy) / 3)),
            };
          }
          if (obj.kind === 'stamp') {
            return {
              ...obj,
              cx: coords.x - dragOffset.dx,
              cy: coords.y - dragOffset.dy,
            };
          }
          if (obj.kind === 'raisedStamp') {
            return {
              ...obj,
              x: coords.x - dragOffset.dx,
              y: coords.y - dragOffset.dy,
            };
          }
          if (obj.kind === 'leader') {
            const ndx = coords.x - dragOffset.dx - obj.x0;
            const ndy = coords.y - dragOffset.dy - obj.y0;
            return {
              ...obj,
              x0: obj.x0 + ndx,
              y0: obj.y0 + ndy,
              x1: obj.x1 + ndx,
              y1: obj.y1 + ndy,
            };
          }
          return obj;
        }),
      );
      return;
    }

    if (tool === 'pencil' || tool === 'eraser') {
      setInkGrid((current) => {
        const grid = cloneGrid(current);
        applyBrush(grid, coords.x, coords.y, drawMode ? lineColor : null);
        return grid;
      });
    }
  };

  const handlePointerUp = (coords: { x: number; y: number } | null) => {
    if (!isDrawing) return;
    if ((tool === 'line' || tool === 'leader') && lineStart && coords) {
      recordHistory();
      if (tool === 'line') {
        setInkGrid((current) => {
          const grid = cloneGrid(current);
          drawLineOnGrid(grid, lineStart.x, lineStart.y, coords.x, coords.y, lineColor);
          return grid;
        });
      } else {
        setObjects((list) => [
          ...list,
          {
            id: newId(),
            kind: 'leader',
            x0: lineStart.x,
            y0: lineStart.y,
            x1: coords.x,
            y1: coords.y,
            color: lineColor,
          },
        ]);
      }
    }
    setIsDrawing(false);
    setLineStart(null);
    setDragOffset(null);
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset so picking the same file again (e.g. after "Clear draft") still loads it.
    e.target.value = '';
    if (!file) return;
    if (file.type === 'application/pdf' || file.name.endsWith('.pdf')) {
      try {
        const pdfjsLib = await loadPdfJs();
        const buffer = await file.arrayBuffer();
        // Keep isEvalSupported: false while on pdfjs-dist 3.x: it closes
        // CVE-2024-4367 (script execution from a crafted font) and only costs
        // some font-rendering speed. See the note at the pdfjs-dist import.
        const pdf = await pdfjsLib.getDocument({ data: buffer, isEvalSupported: false }).promise;
        const page = await pdf.getPage(1);
        const viewport = page.getViewport({ scale: 1.5 });
        const offscreen = document.createElement('canvas');
        offscreen.width = viewport.width;
        offscreen.height = viewport.height;
        const context = offscreen.getContext('2d');
        if (context) {
          await page.render({ canvasContext: context, viewport }).promise;
          setPhotoImage(offscreen.toDataURL('image/png'));
          setPhotoRotation(0);
          setPhotoScale(100);
          setPhotoOffsetX(0);
          setPhotoOffsetY(0);
        }
      } catch (err) {
        console.error(err);
        window.alert(t('graphics.tactile.pdfError'));
      }
      return;
    }
    const reader = new FileReader();
    reader.onload = (event) => {
      if (typeof event.target?.result === 'string') {
        setPhotoImage(event.target.result);
        setPhotoRotation(0);
        setPhotoScale(100);
        setPhotoOffsetX(0);
        setPhotoOffsetY(0);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleClear = () => {
    if (!window.confirm(t('graphics.tactile.clearConfirm'))) return;
    recordHistory();
    setInkGrid(createBlankGrid(widthCells, heightCells));
    setObjects([]);
    setSelectedId(null);
  };

  const handleInvert = () => {
    recordHistory();
    setInkGrid((current) => current.map((row) => row.map((cell) => (cell ? null : lineColor))));
  };

  /** Sample the guide photo into freehand dots using a brightness threshold. */
  const handleTracePhoto = async () => {
    if (!displayPhoto) {
      window.alert(t('graphics.tactile.traceNeedPhoto'));
      return;
    }
    const img = new Image();
    img.src = displayPhoto;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('image load failed'));
    });
    const cols = widthCells * 2;
    const rows = heightCells * 3;
    const off = document.createElement('canvas');
    off.width = cols;
    off.height = rows;
    const ctx = off.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cols, rows);
    // Approximate contain fit
    const scale = Math.min(cols / img.width, rows / img.height) * (photoScale / 100);
    const dw = img.width * scale;
    const dh = img.height * scale;
    const dx = (cols - dw) / 2 + photoOffsetX * (cols / Math.max(1, pageBox.w || cols));
    const dy = (rows - dh) / 2 + photoOffsetY * (rows / Math.max(1, pageBox.h || rows));
    ctx.drawImage(img, dx, dy, dw, dh);
    const data = ctx.getImageData(0, 0, cols, rows).data;
    const next = createBlankGrid(widthCells, heightCells);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = (y * cols + x) * 4;
        const bright = (data[i] + data[i + 1] + data[i + 2]) / 3;
        if (bright < thresholdAssist) next[y][x] = lineColor;
      }
    }
    recordHistory();
    setInkGrid(next);
  };

  const clearDraft = () => {
    localStorage.removeItem(DRAFT_KEY);
    handleClear();
    setPhotoImage(null);
    setPhotoRotation(0);
  };

  const rotatePhoto = (delta: 90 | -90) => {
    setPhotoRotation((r) => ((r + delta + 360) % 360) as PhotoRotation);
  };

  const selectedObject = useMemo(
    () => (selectedId ? objects.find((o) => o.id === selectedId) ?? null : null),
    [objects, selectedId],
  );

  const recolorSelected = (color: string, wantText: boolean) => {
    if (!selectedObject || isTextObject(selectedObject) !== wantText) return;
    recordHistory(`color-${selectedObject.id}`);
    setObjects((list) => list.map((o) => (o.id === selectedObject.id ? { ...o, color } : o)));
  };

  const changeLineColor = (color: string) => {
    setLineColor(color);
    recolorSelected(color, false);
  };

  const changeTextColor = (color: string) => {
    setTextColor(color);
    recolorSelected(color, true);
  };

  // When the pointer picks up an item, show its color in the matching picker.
  useEffect(() => {
    if (!selectedObject) return;
    if (isTextObject(selectedObject)) setTextColor(objectColor(selectedObject));
    else setLineColor(objectColor(selectedObject));
  }, [selectedObject?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const previewCellVars = useMemo(() => {
    // Fit the whole braille line across the preview column (within limits).
    const pitch = Math.max(6, Math.min(24, (previewWidth - 34) / Math.max(1, widthCells)));
    const cellW = pitch * 0.72;
    return {
      '--braille-cell-width': `${cellW.toFixed(2)}px`,
      '--braille-cell-gap': `${(pitch - cellW).toFixed(2)}px`,
      '--braille-cell-height': `${(cellW * 1.55).toFixed(2)}px`,
      '--braille-dot-size-active': `${Math.max(2, pitch * 0.26).toFixed(2)}px`,
      '--braille-dot-size-inactive': `${Math.max(1, pitch * 0.07).toFixed(2)}px`,
      '--braille-line-gap': `${Math.max(3, pitch * 0.4).toFixed(2)}px`,
    } as React.CSSProperties;
  }, [previewWidth, widthCells]);

  const selectedStamp = useMemo(() => {
    if (!selectedId) return null;
    const obj = objects.find((o) => o.id === selectedId);
    return obj?.kind === 'stamp' ? obj : null;
  }, [objects, selectedId]);

  const inventoryShapes = useMemo(() => {
    if (stampCategory === 'math') return shapesInCategory('math');
    return shapesInCategory(stampCategory);
  }, [stampCategory]);

  /** Apply size/fill/cross params to the currently selected stamp object, if any. */
  const updateSelectedStamp = useCallback(
    (patch: Partial<{ size: number; filled: boolean; shape: InventoryShapeKind; crossParams: StampObject['crossParams'] }>) => {
      if (!selectedStamp) return;
      recordHistory(`stamp-${selectedStamp.id}`);
      setObjects((list) =>
        list.map((obj) => {
          if (obj.id !== selectedStamp.id || obj.kind !== 'stamp') return obj;
          return { ...obj, ...patch };
        }),
      );
    },
    [selectedStamp, recordHistory],
  );

  // When pointer selects a stamp, mirror its settings into the inventory controls
  useEffect(() => {
    if (!selectedStamp) return;
    setStampShape(selectedStamp.shape);
    setStampSize(selectedStamp.size);
    setStampFilled(selectedStamp.filled);
    setStampCrossParams({ ...selectedStamp.crossParams });
    const entry = getShapeEntry(selectedStamp.shape);
    if (entry) {
      setStampCategory(entry.category);
    }
  }, [selectedStamp?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const toolOptions: { id: DesignTool; labelKey: string }[] = [
    { id: 'pointer', labelKey: 'graphics.tactile.tools.pointer' },
    { id: 'pencil', labelKey: 'graphics.tactile.tools.pencil' },
    { id: 'eraser', labelKey: 'graphics.tactile.tools.eraser' },
    { id: 'line', labelKey: 'graphics.tactile.tools.line' },
    { id: 'leader', labelKey: 'graphics.tactile.tools.leader' },
    { id: 'stamp', labelKey: 'graphics.tactile.tools.stamp' },
    { id: 'label', labelKey: 'graphics.tactile.tools.label' },
    { id: 'raisedStamp', labelKey: 'graphics.tactile.tools.raisedStamp' },
  ];

  return (
    <div style={{ flex: 1, padding: '0.75rem', display: 'flex', gap: '0.75rem', overflow: 'hidden', minHeight: 0 }}>
      {/* Controls column: scrolls on its own so the drawing page keeps the full height */}
      <div
        style={{
          width: '290px',
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: '0.6rem',
          overflowY: 'auto',
          minHeight: 0,
          fontSize: '0.8rem',
          paddingRight: '2px',
        }}
      >
        <section style={sectionStyle} aria-labelledby="tactile-photo-heading">
          <h3 id="tactile-photo-heading" style={sectionHeadingStyle}>
            {t('graphics.tactile.guidePhoto')}
          </h3>
          <input
            type="file"
            accept="image/*,.pdf"
            onChange={handlePhotoUpload}
            aria-label={t('graphics.tactile.photo')}
            style={{ fontSize: '0.75rem', width: '100%' }}
          />
          {photoImage && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                <button type="button" className="toolbar-btn" style={smallBtnStyle} onClick={() => rotatePhoto(-90)}>
                  ⟲ {t('graphics.tactile.rotateLeft')}
                </button>
                <button type="button" className="toolbar-btn" style={smallBtnStyle} onClick={() => rotatePhoto(90)}>
                  ⟳ {t('graphics.tactile.rotateRight')}
                </button>
                <span aria-live="polite" style={{ fontSize: '0.72rem', opacity: 0.8 }}>
                  {t('graphics.tactile.rotationStatus', { deg: photoRotation })}
                </span>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontWeight: 'bold', minWidth: '62px' }}>{t('graphics.tactile.opacity')}</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={photoOpacity}
                  onChange={(e) => setPhotoOpacity(Number(e.target.value))}
                  style={{ flex: 1 }}
                />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontWeight: 'bold', minWidth: '62px' }}>{t('graphics.tactile.threshold')}</span>
                <input
                  type="range"
                  min={40}
                  max={220}
                  value={thresholdAssist}
                  onChange={(e) => setThresholdAssist(Number(e.target.value))}
                  style={{ flex: 1 }}
                />
                <span style={{ minWidth: '2.2em', textAlign: 'right' }}>{thresholdAssist}</span>
              </label>
            </>
          )}
          <button
            type="button"
            className="toolbar-btn"
            style={{ ...smallBtnStyle, alignSelf: 'flex-start' }}
            onClick={() => void handleTracePhoto()}
          >
            {t('graphics.tactile.tracePhoto')}
          </button>
        </section>

        <section style={sectionStyle} aria-labelledby="tactile-tool-heading">
          <h3 id="tactile-tool-heading" style={sectionHeadingStyle}>
            {t('graphics.tactile.sectionTool')}
          </h3>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontWeight: 'bold' }}>{t('graphics.tactile.tool')}</span>
            <select
              value={tool}
              onChange={(e) => {
                setTool(e.target.value as DesignTool);
                setLineStart(null);
              }}
              style={{ flex: 1, padding: '2px 4px', fontSize: '0.8rem', borderRadius: '4px', border: '1px solid var(--border-color)', background: 'var(--bg-input)' }}
            >
              {toolOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {t(opt.labelKey)}
                </option>
              ))}
            </select>
          </label>

          {(tool === 'pencil' || tool === 'eraser' || tool === 'line') && (
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ fontWeight: 'bold', whiteSpace: 'nowrap' }}>
                {t('graphics.tactile.brush')}: {brushSize}
              </span>
              <input
                type="range"
                min={1}
                max={5}
                value={brushSize}
                onChange={(e) => setBrushSize(parseInt(e.target.value, 10))}
                style={{ flex: 1 }}
              />
            </label>
          )}

          {(tool === 'stamp' || !!selectedStamp) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <div style={{ fontWeight: 700 }}>{t('graphics.tactile.inventoryHeading')}</div>
              <div style={{ fontSize: '0.72rem', opacity: 0.8 }}>{t('graphics.tactile.inventoryHint')}</div>
              {selectedStamp && (
                <div style={{ fontSize: '0.72rem', color: 'var(--accent)' }}>
                  {t('graphics.tactile.editSelectedStamp')}
                </div>
              )}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                {[...SHAPES_SECTION_CATEGORIES, 'math' as const].map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`toolbar-btn${stampCategory === cat ? ' toolbar-btn--active' : ''}`}
                    onClick={() => {
                      setStampCategory(cat);
                      const first = shapesInCategory(cat)[0];
                      if (first && getShapeEntry(stampShape)?.category !== cat) {
                        setStampShape(first.kind);
                        if (selectedStamp) updateSelectedStamp({ shape: first.kind });
                      }
                    }}
                    style={{ padding: '2px 8px', fontSize: '0.75rem', textTransform: 'none' }}
                  >
                    {shapeCategoryLabel(cat)}
                  </button>
                ))}
              </div>
              <div
                role="listbox"
                aria-label={t('graphics.tactile.inventoryHeading')}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(100px, 1fr))',
                  gap: '0.35rem',
                  maxHeight: '180px',
                  overflowY: 'auto',
                  border: '1px solid var(--border-color)',
                  borderRadius: '6px',
                  padding: '0.35rem',
                  background: 'var(--bg-input)',
                }}
              >
                {inventoryShapes.map((shape) => {
                  const active = stampShape === shape.kind;
                  return (
                    <button
                      key={shape.kind}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`toolbar-btn${active ? ' toolbar-btn--active' : ''}`}
                      onClick={() => {
                        setStampShape(shape.kind);
                        if (selectedStamp) updateSelectedStamp({ shape: shape.kind });
                        else if (tool !== 'stamp') setTool('stamp');
                      }}
                      style={{ textTransform: 'none', textAlign: 'center', padding: '0.4rem 0.3rem', fontSize: '0.75rem' }}
                    >
                      {shapeShortLabel(shape.kind)}
                    </button>
                  );
                })}
              </div>
              <div style={{ fontSize: '0.75rem', opacity: 0.85 }}>
                {t('graphics.tactile.selectedShape', {
                  label: shapeLabel(stampShape),
                })}
                {getShapeEntry(stampShape)
                  ? ` · ${shapeCategoryLabel(getShapeEntry(stampShape)!.category)}`
                  : ''}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span style={{ fontWeight: 'bold', whiteSpace: 'nowrap' }}>
                    {t('graphics.tactile.sizeRadius')}:
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={40}
                    value={stampSize}
                    onChange={(e) => {
                      const next = Math.max(1, parseInt(e.target.value, 10) || 1);
                      setStampSize(next);
                      if (selectedStamp) updateSelectedStamp({ size: next });
                    }}
                    style={{ width: '56px', padding: '2px 4px', fontSize: '0.8rem' }}
                  />
                </label>
                <input
                  type="range"
                  min={1}
                  max={40}
                  value={stampSize}
                  onChange={(e) => {
                    const next = parseInt(e.target.value, 10);
                    setStampSize(next);
                    if (selectedStamp) updateSelectedStamp({ size: next });
                  }}
                  style={{ flex: 1, minWidth: '100px' }}
                  aria-label={t('graphics.tactile.sizeRadius')}
                />
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={stampFilled}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setStampFilled(next);
                      if (selectedStamp) updateSelectedStamp({ filled: next });
                    }}
                  />
                  {t('graphics.tactile.filledSolid')}
                </label>
              </div>
              {stampShape === 'cross' && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr',
                    gap: '0.4rem',
                    borderTop: '1px dashed var(--border-color)',
                    paddingTop: '0.5rem',
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: '0.8rem' }}>
                    {t('graphics.tactile.crossParams')}
                  </div>
                  <label>
                    {t('graphics.tactile.crossHLen')}:{' '}
                    <input
                      type="number"
                      min={2}
                      value={stampCrossParams.lengthHorizontal}
                      onChange={(e) => {
                        const next = {
                          ...stampCrossParams,
                          lengthHorizontal: parseInt(e.target.value, 10) || 10,
                        };
                        setStampCrossParams(next);
                        if (selectedStamp) updateSelectedStamp({ crossParams: next });
                      }}
                      style={{ width: '48px', fontSize: '0.75rem' }}
                    />
                  </label>
                  <label>
                    {t('graphics.tactile.crossVThick')}:{' '}
                    <input
                      type="number"
                      min={1}
                      value={stampCrossParams.thicknessVertical}
                      onChange={(e) => {
                        const next = {
                          ...stampCrossParams,
                          thicknessVertical: parseInt(e.target.value, 10) || 2,
                        };
                        setStampCrossParams(next);
                        if (selectedStamp) updateSelectedStamp({ crossParams: next });
                      }}
                      style={{ width: '48px', fontSize: '0.75rem' }}
                    />
                  </label>
                  <label>
                    {t('graphics.tactile.crossHThick')}:{' '}
                    <input
                      type="number"
                      min={1}
                      value={stampCrossParams.thicknessHorizontal}
                      onChange={(e) => {
                        const next = {
                          ...stampCrossParams,
                          thicknessHorizontal: parseInt(e.target.value, 10) || 2,
                        };
                        setStampCrossParams(next);
                        if (selectedStamp) updateSelectedStamp({ crossParams: next });
                      }}
                      style={{ width: '48px', fontSize: '0.75rem' }}
                    />
                  </label>
                  <label>
                    {t('graphics.tactile.crossRatio')}:{' '}
                    <input
                      type="number"
                      step={0.05}
                      min={0.1}
                      max={0.9}
                      value={stampCrossParams.heightRatio}
                      onChange={(e) => {
                        const next = {
                          ...stampCrossParams,
                          heightRatio: parseFloat(e.target.value) || 0.35,
                        };
                        setStampCrossParams(next);
                        if (selectedStamp) updateSelectedStamp({ crossParams: next });
                      }}
                      style={{ width: '56px', fontSize: '0.75rem' }}
                    />
                  </label>
                </div>
              )}
            </div>
          )}

          {tool === 'label' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <span style={{ fontWeight: 'bold' }}>{t('graphics.tactile.labelText')}</span>
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                <input
                  type="text"
                  value={labelText}
                  onChange={(e) => setLabelText(e.target.value)}
                  placeholder={t('graphics.tactile.labelPlaceholder')}
                  aria-label={t('graphics.tactile.labelText')}
                  style={{ flex: 1, minWidth: 0, padding: '2px 6px', fontSize: '0.8rem' }}
                />
                <button type="button" className="toolbar-btn" style={smallBtnStyle} onClick={() => void prepareLabel()}>
                  {t('graphics.tactile.translate')}
                </button>
              </div>
              {labelStatus && <span style={{ fontSize: '0.72rem', opacity: 0.8 }}>{labelStatus}</span>}
            </div>
          )}

          {tool === 'raisedStamp' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
              <input
                type="text"
                value={raisedText}
                onChange={(e) => setRaisedText(e.target.value)}
                aria-label={t('graphics.tactile.tools.raisedStamp')}
                style={{ flex: 1, minWidth: '80px', fontSize: '0.8rem' }}
              />
              <label>
                {t('graphics.tactile.fontSize')}{' '}
                <input
                  type="number"
                  min={8}
                  max={60}
                  value={raisedFontSize}
                  onChange={(e) => setRaisedFontSize(Number(e.target.value) || 18)}
                  style={{ width: '48px', fontSize: '0.75rem' }}
                />
              </label>
            </div>
          )}
        </section>

        <section style={sectionStyle} aria-labelledby="tactile-colors-heading">
          <h3 id="tactile-colors-heading" style={sectionHeadingStyle}>
            {t('graphics.tactile.sectionColors')}
          </h3>
          <ColorPicker label={t('graphics.tactile.lineColor')} value={lineColor} onChange={changeLineColor} />
          <ColorPicker label={t('graphics.tactile.textColor')} value={textColor} onChange={changeTextColor} />
          <span style={{ fontSize: '0.72rem', opacity: 0.8 }}>
            {selectedObject ? t('graphics.tactile.colorsSelectedHint') : t('graphics.tactile.colorsHint')}
          </span>
        </section>

        <section style={sectionStyle} aria-labelledby="tactile-page-heading">
          <h3 id="tactile-page-heading" style={sectionHeadingStyle}>
            {t('graphics.tactile.sectionPage')}
          </h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ fontWeight: 'bold' }}>{t('graphics.tactile.grid')}</span>
            <input
              type="number"
              min={10}
              max={60}
              value={widthCells}
              onChange={(e) => {
                recordHistory('grid-size');
                setWidthCells(parseInt(e.target.value, 10) || 40);
              }}
              aria-label={t('graphics.tactile.gridWidth')}
              style={{ width: '52px', fontSize: '0.75rem' }}
            />
            <span>×</span>
            <input
              type="number"
              min={5}
              max={40}
              value={heightCells}
              onChange={(e) => {
                recordHistory('grid-size');
                setHeightCells(parseInt(e.target.value, 10) || 20);
              }}
              aria-label={t('graphics.tactile.gridHeight')}
              style={{ width: '52px', fontSize: '0.75rem' }}
            />
          </div>
          <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
            <button type="button" className="toolbar-btn" style={smallBtnStyle} onClick={() => setGridVisible((v) => !v)}>
              {gridVisible ? t('graphics.tactile.hideGrid') : t('graphics.tactile.showGrid')}
            </button>
            <button type="button" className="toolbar-btn" style={smallBtnStyle} onClick={handleClear}>
              {t('graphics.tactile.clear')}
            </button>
            <button type="button" className="toolbar-btn" style={smallBtnStyle} onClick={handleInvert}>
              {t('graphics.tactile.invert')}
            </button>
            <button type="button" className="toolbar-btn" style={smallBtnStyle} onClick={clearDraft}>
              {t('graphics.tactile.clearDraft')}
            </button>
          </div>
        </section>

        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
          {t('graphics.tactile.hint')} {t('graphics.tactile.defaultLayout', { cells: defaultCellsPerRow, lines: defaultLinesPerPage })}
        </div>
      </div>

      {/* Drawing page */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '0.4rem', minWidth: 0, minHeight: 0 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.5rem',
            fontSize: '0.78rem',
            color: 'var(--text-muted)',
            flexShrink: 0,
          }}
        >
          <span>
            {widthCells} × {heightCells} · {widthCells * 2} × {heightCells * 3} {t('graphics.tactile.dots')}
          </span>
          <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
            <button
              type="button"
              className="toolbar-btn"
              style={{ ...smallBtnStyle, fontSize: '0.85rem', padding: '4px 12px' }}
              onClick={undo}
              disabled={historyCounts.undo === 0}
              title={t('graphics.tactile.undoTitle')}
              aria-keyshortcuts="Control+Z Meta+Z"
            >
              <span aria-hidden="true">↶ </span>
              {t('graphics.tactile.undo')}
            </button>
            <button
              type="button"
              className="toolbar-btn"
              style={{ ...smallBtnStyle, fontSize: '0.85rem', padding: '4px 12px' }}
              onClick={redo}
              disabled={historyCounts.redo === 0}
              title={t('graphics.tactile.redoTitle')}
              aria-keyshortcuts="Control+Y Control+Shift+Z Meta+Shift+Z"
            >
              <span aria-hidden="true">↷ </span>
              {t('graphics.tactile.redo')}
            </button>
            <button
              type="button"
              className="toolbar-btn"
              style={{ ...smallBtnStyle, marginLeft: '0.5rem' }}
              aria-pressed={previewVisible}
              onClick={() => setPreviewVisible((v) => !v)}
            >
              {previewVisible ? t('graphics.tactile.hidePreview') : t('graphics.tactile.showPreview')}
            </button>
          </div>
        </div>
        <div
          ref={areaRef}
          style={{
            position: 'relative',
            flex: 1,
            minHeight: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
            borderRadius: '6px',
            background: 'var(--bg-input)',
          }}
        >
          <div
            style={{
              position: 'relative',
              width: `${pageBox.w}px`,
              height: `${pageBox.h}px`,
              flexShrink: 0,
              overflow: 'hidden',
              background: '#333',
              border: '1px solid var(--border-color)',
              boxShadow: 'inset 0 0 10px rgba(0,0,0,0.5)',
              boxSizing: 'content-box',
            }}
          >
            {displayPhoto && (
              <img
                src={displayPhoto}
                alt=""
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                  opacity: photoOpacity,
                  transform: `translate(${photoOffsetX}px, ${photoOffsetY}px) scale(${photoScale / 100})`,
                  pointerEvents: 'none',
                  transformOrigin: 'center center',
                }}
              />
            )}
            <canvas
              ref={canvasRef}
              onMouseDown={(e) => {
                const c = getGridCoords(e);
                if (c) handlePointerDown(c);
              }}
              onMouseMove={(e) => {
                const c = getGridCoords(e);
                if (c) handlePointerMove(c);
              }}
              onMouseUp={(e) => handlePointerUp(getGridCoords(e))}
              onMouseLeave={() => handlePointerUp(mouseHover)}
              onTouchStart={(e) => {
                e.preventDefault();
                const c = getGridCoords(e);
                if (c) handlePointerDown(c);
              }}
              onTouchMove={(e) => {
                e.preventDefault();
                const c = getGridCoords(e);
                if (c) handlePointerMove(c);
              }}
              onTouchEnd={() => handlePointerUp(mouseHover)}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                height: '100%',
                cursor: tool === 'pointer' ? 'default' : 'crosshair',
                display: 'block',
              }}
            />
          </div>
        </div>
      </div>

      {previewVisible && (
        <div
          style={{
            width: 'clamp(220px, 22vw, 420px)',
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: '0.4rem',
            minHeight: 0,
          }}
        >
          <h4 style={{ margin: 0, fontWeight: 'bold', fontSize: '0.9rem', flexShrink: 0 }}>
            {t('graphics.tactile.preview')}
          </h4>
          <div
            ref={previewRef}
            style={{
              flex: 1,
              minHeight: 0,
              border: '1px solid var(--border-color)',
              padding: '0.75rem',
              background: '#fff',
              color: '#000',
              overflow: 'auto',
              borderRadius: '6px',
            }}
          >
            <div style={{ fontFamily: 'sans-serif', marginBottom: '0.75rem', fontWeight: 'bold', fontSize: '0.8rem' }}>
              {preview.summary}
            </div>
            <div
              className="brf-pages-container"
              style={{ ...previewCellVars, overflow: 'visible', maxHeight: 'none' }}
            >
              {asciiToUnicodeBraille(preview.brf)
                .split('\n')
                .map((line, lineIdx) => (
                  <div key={lineIdx} className="brf-page-line" style={{ whiteSpace: 'nowrap' }}>
                    {[...line].map((ch, chIdx) => (
                      <BrailleCell key={chIdx} char={ch} showEmptyDots={true} />
                    ))}
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

type PdfJsLib = typeof import('pdfjs-dist');

let pdfJsPromise: Promise<PdfJsLib> | null = null;

/**
 * pdf.js is bundled from the pdfjs-dist package and its worker is served from
 * this site (precached by the service worker), so PDF import works offline and
 * on networks that block CDNs. Loaded on first use to keep it out of startup.
 */
const loadPdfJs = (): Promise<PdfJsLib> => {
  pdfJsPromise ??= import('pdfjs-dist')
    .then((pdfjsLib) => {
      pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
      return pdfjsLib;
    })
    .catch((err: unknown) => {
      pdfJsPromise = null;
      throw err;
    });
  return pdfJsPromise;
};
