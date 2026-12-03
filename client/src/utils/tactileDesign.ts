import {
  GraphicCanvas,
  paintInventoryShape,
  type GraphicResult,
  type InventoryShapeKind,
} from './graphicBraille';
import i18n from '../i18n';

/**
 * On-screen colors for the drawing canvas. These only affect what the teacher
 * sees while drawing (e.g. picking a color that stands out over a photo);
 * the embossed braille output has no color.
 */
export const DEFAULT_LINE_COLOR = '#00a8ff';
export const DEFAULT_TEXT_COLOR = '#7cfc00';

export type StampObject = {
  id: string;
  kind: 'stamp';
  /** Screen color (CSS hex). Falls back to the line/text default. */
  color?: string;
  shape: InventoryShapeKind;
  cx: number;
  cy: number;
  size: number;
  filled: boolean;
  crossParams: {
    lengthHorizontal: number;
    thicknessVertical: number;
    thicknessHorizontal: number;
    heightRatio: number;
  };
};

export type LabelObject = {
  id: string;
  kind: 'label';
  /** Screen color (CSS hex). Falls back to the line/text default. */
  color?: string;
  cellX: number;
  cellY: number;
  sourceText: string;
  brfAscii: string;
  table: string;
};

export type LeaderObject = {
  id: string;
  kind: 'leader';
  /** Screen color (CSS hex). Falls back to the line/text default. */
  color?: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
};

export type RaisedStampObject = {
  id: string;
  kind: 'raisedStamp';
  /** Screen color (CSS hex). Falls back to the line/text default. */
  color?: string;
  text: string;
  x: number;
  y: number;
  fontSize: number;
  filled: boolean;
  letterType: 'bubble' | 'thin';
};

export type CanvasObject = StampObject | LabelObject | LeaderObject | RaisedStampObject;

/** Braille labels and raised print are "text"; everything else is a drawn line/shape. */
export function isTextObject(obj: CanvasObject): obj is LabelObject | RaisedStampObject {
  return obj.kind === 'label' || obj.kind === 'raisedStamp';
}

export function objectColor(obj: CanvasObject): string {
  return obj.color ?? (isTextObject(obj) ? DEFAULT_TEXT_COLOR : DEFAULT_LINE_COLOR);
}

export function compositeDesignScene(
  widthCells: number,
  heightCells: number,
  drawingGrid: boolean[][],
  objects: CanvasObject[],
  raisedPaint?: (canvas: GraphicCanvas, obj: RaisedStampObject) => void,
): GraphicResult {
  const canvas = new GraphicCanvas(widthCells, heightCells);
  const rows = heightCells * 3;
  const cols = widthCells * 2;

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (drawingGrid[y]?.[x]) canvas.setPoint(x, y);
    }
  }

  for (const obj of objects) {
    if (obj.kind === 'stamp') {
      paintInventoryShape(
        canvas,
        obj.shape,
        obj.cx,
        obj.cy,
        obj.size,
        obj.filled,
        obj.crossParams,
      );
    } else if (obj.kind === 'leader') {
      canvas.drawLine(obj.x0, obj.y0, obj.x1, obj.y1);
    } else if (obj.kind === 'label') {
      canvas.paintBrailleString(obj.cellX, obj.cellY, obj.brfAscii);
    } else if (obj.kind === 'raisedStamp' && raisedPaint) {
      raisedPaint(canvas, obj);
    }
  }

  return {
    brf: canvas.renderToBRF(),
    summary: i18n.t('graphics.tactile.summary', { cells: widthCells, lines: heightCells }),
  };
}

/** Mask of dots that belong to braille label cells (for preview coloring). */
export function buildLabelDotMask(
  widthCells: number,
  heightCells: number,
  objects: CanvasObject[],
): boolean[][] {
  const canvas = new GraphicCanvas(widthCells, heightCells);
  for (const obj of objects) {
    if (obj.kind === 'label') {
      canvas.paintBrailleString(obj.cellX, obj.cellY, obj.brfAscii);
    }
  }
  return canvas.data.map((row) => row.map((v) => v));
}
