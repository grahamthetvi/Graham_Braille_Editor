/**
 * Turns a document written by an AI chat into editor text.
 *
 * The AI writes the editor's own plain-text markup (prose, math, tables) plus `:::draw` blocks: small
 * JSON lists of shapes, lines and braille labels. Only drawings are JSON, because LaTeX inside a JSON
 * string breaks silently (`\f` in `\frac` is a valid JSON escape). Nothing in the document is executed.
 *
 * `:::draw` exists only here: it becomes an ordinary `:::graphic` block, so the editor, worker and
 * preview never see it. The AI cannot see its own drawing, so anything that would be hard to read by
 * touch is reported as an issue that the teacher can send back to the AI.
 */

import i18n from '../i18n';
import { formatPrintTableInsertBlock, parsePrintTableFence, parseTableCsv, type TableSpec } from '../types/table';
import { GraphicCanvas, paintInventoryShape, type InventoryShapeKind } from './graphicBraille';
import { SHAPE_CATALOG, searchGraphicsCatalog, type ShapeCatalogEntry } from './shapeCatalog';

export const AI_DOC_MAX_CHARS = 200_000;
export const AI_DRAWING_LIMITS = {
  minWidth: 4,
  minHeight: 3,
  maxObjects: 100,
  /** Dot coordinates outside this range are treated as mistakes, not as clipped drawings. */
  minCoord: -200,
  maxCoord: 400,
  maxSize: 100,
  maxPoints: 100,
} as const;

/** Below these sizes (center to edge, in dots) a shape stops being recognizable by touch. */
const MIN_PICTURE_SIZE = 10;
const MIN_SIMPLE_SIZE = 4;

const MAX_TEXT_ISSUES = 10;

export type AiDocIssueCode =
  // Whole document
  | 'empty'
  | 'tooLong'
  | 'unclosedBlock'
  | 'unknownBlock'
  | 'markdown'
  | 'dollarMath'
  | 'latexOutsideMath'
  // Tables
  | 'tableUnreadable'
  | 'tableMath'
  // Drawings
  | 'badJson'
  | 'drawingSize'
  | 'noObjects'
  | 'tooManyObjects'
  // Things in a drawing
  | 'unknownType'
  | 'unknownShape'
  | 'badNumbers'
  | 'emptyLabel'
  | 'labelFailed'
  | 'labelOffDrawing'
  | 'labelOverlap'
  | 'labelClose'
  | 'labelTouchesLine'
  | 'tooSmall'
  | 'offLeft'
  | 'offRight'
  | 'offTop'
  | 'offBottom';

export type AiDocPlace =
  | { kind: 'document' }
  | { kind: 'table'; table: number }
  | { kind: 'drawing'; drawing: number }
  | { kind: 'item'; drawing: number; item: number; name: string };

export interface AiDocIssue {
  /** Errors must be fixed before the document can be added; warnings are the teacher's call. */
  severity: 'error' | 'warning';
  code: AiDocIssueCode;
  place: AiDocPlace;
  params: Record<string, string | number>;
}

export interface AiDrawing {
  drawing: number;
  widthCells: number;
  heightCells: number;
  brf: string;
}

export interface AiDocResult {
  /** Editor text; only meaningful when no issue is an error. */
  text: string;
  drawings: AiDrawing[];
  issues: AiDocIssue[];
}

export interface AiDocOptions {
  cellsPerRow: number;
  linesPerPage: number;
  /** Print label → ASCII BRF, using the document's braille table. */
  translateLabel: (text: string) => Promise<string>;
}

type Report = (
  severity: AiDocIssue['severity'],
  code: AiDocIssueCode,
  place: AiDocPlace,
  params?: Record<string, string | number>,
) => void;

const DOCUMENT: AiDocPlace = { kind: 'document' };

export function hasAiDocErrors(issues: AiDocIssue[]): boolean {
  return issues.some((issue) => issue.severity === 'error');
}

// ─── Reading the pasted reply ───────────────────────────────────────────────

/** Removes what chat windows add around the document, without touching its content. */
export function cleanAiReply(raw: string): string {
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200B\u2060\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ');
  // One code block holding the document: drop the chat's remarks around it.
  const fences = [...text.matchAll(/^[ \t]*`{3,}[^`\n]*$/gm)];
  if (fences.length === 2) {
    const start = fences[0].index + fences[0][0].length + 1;
    return text.slice(start, Math.max(start, fences[1].index)).trim();
  }
  // Several code blocks (e.g. one per drawing): keep everything except the fence lines.
  return text.replace(/^[ \t]*`{3,}[^`\n]*(?:\n|$)/gm, '').trim();
}

type Segment = { kind: 'text'; lines: string[] } | { kind: 'block'; name: string; params: string; body: string };

function splitBlocks(text: string, report: Report): Segment[] {
  const segments: Segment[] = [];
  let lines: string[] = [];
  let open: { name: string; params: string; body: string[] } | null = null;

  const flushText = () => {
    if (lines.length) segments.push({ kind: 'text', lines });
    lines = [];
  };

  for (const line of text.split('\n')) {
    const opener = line.match(/^\s*:::\s*([A-Za-z]+)(.*)$/);
    if (open) {
      if (line.trim() === ':::') {
        segments.push({ kind: 'block', name: open.name, params: open.params, body: open.body.join('\n') });
        open = null;
        continue;
      }
      if (!opener) {
        open.body.push(line);
        continue;
      }
      report('error', 'unclosedBlock', DOCUMENT, { block: `:::${open.name}` });
      open = null;
    }
    if (!opener) {
      lines.push(line);
      continue;
    }
    flushText();
    const name = opener[1].toLowerCase();
    if (name === 'page') segments.push({ kind: 'block', name, params: '', body: '' });
    else open = { name, params: opener[2].trim(), body: [] };
  }
  if (open) report('error', 'unclosedBlock', DOCUMENT, { block: `:::${open.name}` });
  flushText();
  return segments;
}

function snippet(line: string): string {
  const trimmed = line.trim();
  return trimmed.length > 60 ? `${trimmed.slice(0, 57)}...` : trimmed;
}

/** Leftover chat formatting would be brailled as literal symbols. */
function checkText(text: string, report: Report): void {
  let found = 0;
  const flag = (code: AiDocIssueCode, line: string) => {
    if (found < MAX_TEXT_ISSUES) report('warning', code, DOCUMENT, { text: snippet(line) });
    found += 1;
  };
  const prose = text.replace(/\$\$[\s\S]*?\$\$|\\\([\s\S]*?\\\)/g, ' ');
  for (const line of prose.split('\n')) {
    if (/(^|[^$\\])\$[^$\n]*\\[a-zA-Z]+[^$\n]*\$/.test(line)) flag('dollarMath', line);
    else if (/\\[a-zA-Z]{2,}/.test(line)) flag('latexOutsideMath', line);
    else if (
      /^\s{0,3}#{1,6}\s/.test(line) ||
      /\*\*[^*\n]+\*\*/.test(line) ||
      /`/.test(line) ||
      /^\s*\*\s+\S/.test(line) ||
      /^\s*\|.*\|\s*$/.test(line) ||
      /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)
    ) {
      flag('markdown', line);
    }
  }
}

// ─── Tables ─────────────────────────────────────────────────────────────────

/** Rows written as `a | b | c`, with or without outer pipes and a Markdown `---|---` rule. */
function parsePipeRows(lines: string[]): string[][] {
  // A pipe at the edge is decoration only if every row has it; otherwise it marks a blank first or last cell.
  const outerStart = lines.every((line) => line.trim().startsWith('|'));
  const outerEnd = lines.every((line) => line.trim().endsWith('|'));
  const rows = lines
    .map((line) => {
      const row = line.split('|').map((cell) => cell.trim());
      return row.slice(outerStart ? 1 : 0, outerEnd ? -1 : undefined);
    })
    .filter((row) => !row.every((cell) => /^:?-{2,}:?$/.test(cell)));
  const columns = Math.max(0, ...rows.map((row) => row.length));
  return rows.map((row) => [...row, ...Array<string>(columns - row.length).fill('')]);
}

function convertTable(params: string, body: string, place: AiDocPlace, report: Report): string {
  const lines = body.split('\n').filter((line) => line.trim());
  const meta = lines.filter((line) => /^@(title|tn|blank) /.test(line));
  const rows = lines.filter((line) => !meta.includes(line));
  if (lines.some((line) => /\\\(|\\\[|\$\$/.test(line))) {
    // The worker translates table cells as plain text, so LaTeX would be brailled letter by letter.
    report('error', 'tableMath', place);
    return '';
  }

  const cells = rows.length && rows.every((row) => row.includes('|')) ? parsePipeRows(rows) : parseTableCsv(rows.join('\n')).cells;
  // `print` marks the cells as print text; without it the worker treats them as finished braille.
  const base = parsePrintTableFence(`print ${params}`, [...meta, 'a\tb', 'c\td'].join('\n'));
  if (!base || cells.length === 0) {
    report('error', 'tableUnreadable', place);
    return '';
  }

  // The block stores cells as tab-separated text, where commas, quotes and blanks can shift cells.
  // Read the block back and use it only if every cell survived.
  const quoted = cells.map((row) => row.map((cell) => (/[",;]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)));
  for (const candidate of [cells, quoted]) {
    const spec: TableSpec = { ...base, cells: candidate };
    const block = formatPrintTableInsertBlock(spec);
    const parts = block.match(/^:::table([^\n]*)\n([\s\S]*)\n:::\n$/);
    const readBack = parts && parsePrintTableFence(parts[1], parts[2]);
    if (readBack && JSON.stringify(readBack.cells) === JSON.stringify(cells)) return block.trimEnd();
  }
  report('error', 'tableUnreadable', place);
  return '';
}

// ─── Drawings ───────────────────────────────────────────────────────────────

type Json = Record<string, unknown>;
type Point = { x: number; y: number };

export const AI_ITEM_TYPES = ['shape', 'circle', 'rectangle', 'polygon', 'line', 'arrow', 'label'] as const;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseLenientJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    // Chat windows curl quotation marks, and AIs often leave a comma after the last item.
    return JSON.parse(body.replace(/[\u201C\u201D]/g, '"').replace(/,(\s*[}\]])/g, '$1'));
  }
}

function readNumber(value: unknown, min: number, max: number): number | null {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) return null;
  return Math.round(n);
}

const readCoord = (value: unknown) => readNumber(value, AI_DRAWING_LIMITS.minCoord, AI_DRAWING_LIMITS.maxCoord);

function readPoint(value: unknown): Point | null {
  const [rawX, rawY] = Array.isArray(value) ? value : isObject(value) ? [value.x, value.y] : [null, null];
  const x = readCoord(rawX);
  const y = readCoord(rawY);
  return x === null || y === null ? null : { x, y };
}

function findShape(name: unknown): ShapeCatalogEntry | undefined {
  if (typeof name !== 'string') return undefined;
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return SHAPE_CATALOG.find(
    (entry) => entry.kind.toLowerCase() === key || entry.label.toLowerCase().replace(/[^a-z0-9]/g, '') === key,
  );
}

function suggestShapes(name: unknown): string {
  if (typeof name !== 'string') return '';
  const kinds = new Set<InventoryShapeKind>();
  for (const word of [name, ...name.split(/[^A-Za-z]+/)]) {
    if (word.trim().length < 3) continue;
    for (const hit of searchGraphicsCatalog(word)) if ('shape' in hit) kinds.add(hit.shape.kind);
  }
  return [...kinds].slice(0, 5).join(', ');
}

/**
 * Dots drawn by `paint`, in drawing coordinates. Painting happens on a scratch canvas with `margin`
 * dots of room around `box`, so nothing is clipped and shapes that erase dots stay on the canvas.
 */
function collectDots(box: Point[], margin: number, paint: (canvas: GraphicCanvas, at: (p: Point) => Point) => void): Point[] {
  const left = Math.min(...box.map((p) => p.x)) - margin;
  const top = Math.min(...box.map((p) => p.y)) - margin;
  const width = Math.max(...box.map((p) => p.x)) + margin - left + 1;
  const height = Math.max(...box.map((p) => p.y)) + margin - top + 1;
  const canvas = new GraphicCanvas(Math.ceil(width / 2), Math.ceil(height / 3));
  paint(canvas, (p) => ({ x: p.x - left, y: p.y - top }));
  const dots: Point[] = [];
  canvas.data.forEach((row, y) => row.forEach((on, x) => on && dots.push({ x: x + left, y: y + top })));
  return dots;
}

function polygonDots(points: Point[], closed: boolean, filled: boolean): Point[] {
  return collectDots(points, 1, (canvas, at) => {
    const local = points.map(at);
    if (closed && filled) canvas.fillPolygonInterior(local);
    const last = closed ? local.length : local.length - 1;
    for (let i = 0; i < last; i++) {
      const next = local[(i + 1) % local.length];
      canvas.drawLine(local[i].x, local[i].y, next.x, next.y);
    }
  });
}

function arrowDots(from: Point, to: Point): Point[] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const head = Math.min(5, Math.max(3, Math.hypot(to.x - from.x, to.y - from.y) / 3));
  const barb = (turn: number): Point => ({
    x: Math.round(to.x - head * Math.cos(angle + turn)),
    y: Math.round(to.y - head * Math.sin(angle + turn)),
  });
  return [from, barb(0.65), barb(-0.65)].flatMap((start) => polygonDots([start, to], false, false));
}

type PlacedLabel = { place: AiDocPlace; cellX: number; cellY: number; brf: string; text: string };

function itemName(item: unknown): string {
  if (!isObject(item)) return '?';
  const type = typeof item.type === 'string' ? item.type : '?';
  const detail = type === 'label' ? item.text : type === 'shape' ? item.shape : undefined;
  return typeof detail === 'string' && detail.trim() ? `${type} "${snippet(detail)}"` : type;
}

/** Dots for one non-label item, or null after reporting why it cannot be drawn. */
function drawItem(item: Json, place: AiDocPlace, report: Report): Point[] | null {
  const { maxSize, maxPoints } = AI_DRAWING_LIMITS;
  const bad = (fields: string) => {
    report('error', 'badNumbers', place, { fields });
    return null;
  };
  const filled = item.filled === true;

  switch (item.type) {
    case 'shape':
    case 'circle': {
      const shape = findShape(item.type === 'circle' ? 'circle' : item.shape);
      if (!shape) {
        report('error', 'unknownShape', place, {
          shape: String(item.shape ?? '?'),
          suggestions: suggestShapes(item.shape) || '-',
        });
        return null;
      }
      const center = readPoint([item.x, item.y]);
      const size = readNumber(item.size ?? item.radius, 1, maxSize);
      if (!center || size === null) return bad('x, y, size');
      const simple = shape.category === 'basics' || shape.category === 'math';
      const min = simple ? MIN_SIMPLE_SIZE : MIN_PICTURE_SIZE;
      if (size < min) report('warning', 'tooSmall', place, { size, min });
      return collectDots([center], size * 3 + 4, (canvas, at) => {
        const p = at(center);
        paintInventoryShape(canvas, shape.kind, p.x, p.y, size, filled, {
          lengthHorizontal: Math.round(size * 1.3),
          thicknessVertical: Math.max(2, Math.round(size / 3)),
          thicknessHorizontal: Math.max(2, Math.round(size / 3)),
          heightRatio: 0.35,
        });
      });
    }
    case 'rectangle': {
      const corner = readPoint([item.x, item.y]);
      const width = readNumber(item.width, 2, AI_DRAWING_LIMITS.maxCoord);
      const height = readNumber(item.height, 2, AI_DRAWING_LIMITS.maxCoord);
      if (!corner || width === null || height === null) return bad('x, y, width, height');
      const right = corner.x + width - 1;
      const bottom = corner.y + height - 1;
      const corners = [corner, { x: right, y: corner.y }, { x: right, y: bottom }, { x: corner.x, y: bottom }];
      return polygonDots(corners, true, filled);
    }
    case 'polygon': {
      const raw: unknown[] = Array.isArray(item.points) ? item.points : [];
      const points = raw.slice(0, maxPoints + 1).map(readPoint);
      if (points.length < 3 || points.length > maxPoints || points.includes(null)) return bad('points');
      return polygonDots(points as Point[], true, filled);
    }
    case 'line':
    case 'arrow': {
      const from = readPoint(item.from);
      const to = readPoint(item.to);
      if (!from || !to || (from.x === to.x && from.y === to.y)) return bad('from, to');
      return item.type === 'arrow' ? arrowDots(from, to) : polygonDots([from, to], false, false);
    }
    default:
      report('error', 'unknownType', place, { type: String(item.type ?? '?'), types: AI_ITEM_TYPES.join(', ') });
      return null;
  }
}

async function readLabel(
  item: Json,
  place: AiDocPlace,
  report: Report,
  translateLabel: AiDocOptions['translateLabel'],
): Promise<PlacedLabel | null> {
  const text = typeof item.text === 'string' || typeof item.text === 'number' ? String(item.text).replace(/\s+/g, ' ').trim() : '';
  if (!text) {
    report('error', 'emptyLabel', place);
    return null;
  }
  const cellX = readCoord(item.cellX);
  const cellY = readCoord(item.cellY);
  if (cellX === null || cellY === null) {
    report('error', 'badNumbers', place, { fields: 'cellX, cellY' });
    return null;
  }
  let brf = '';
  try {
    brf = (await translateLabel(text)).replace(/\s*\n\s*/g, ' ').trim();
  } catch (err) {
    console.error('AI document label translation failed', err);
  }
  if (!brf) {
    report('error', 'labelFailed', place);
    return null;
  }
  return { place, cellX, cellY, brf, text };
}

function checkEdges(dots: Point[], width: number, height: number, place: AiDocPlace, report: Report): void {
  const over = { offLeft: 0, offRight: 0, offTop: 0, offBottom: 0 };
  for (const { x, y } of dots) {
    over.offLeft = Math.max(over.offLeft, -x);
    over.offRight = Math.max(over.offRight, x - (width - 1));
    over.offTop = Math.max(over.offTop, -y);
    over.offBottom = Math.max(over.offBottom, y - (height - 1));
  }
  for (const code of ['offLeft', 'offRight', 'offTop', 'offBottom'] as const) {
    if (over[code] > 0) report('warning', code, place, { dots: over[code] });
  }
}

function checkLabels(labels: PlacedLabel[], drawn: boolean[][], widthCells: number, heightCells: number, report: Report): void {
  labels.forEach((label, i) => {
    const { place, cellX, cellY, brf } = label;
    const cells = brf.length;
    if (cellX < 0 || cellY < 0 || cellY >= heightCells || cellX + cells > widthCells) {
      report('error', 'labelOffDrawing', place, { cells, cellX, cellY, width: widthCells, height: heightCells });
      return;
    }
    // One blank cell on each side, so drawn dots are not read as part of the word.
    let touches = false;
    for (let y = cellY * 3; y < cellY * 3 + 3; y++) {
      for (let x = (cellX - 1) * 2; x < (cellX + cells + 1) * 2; x++) if (drawn[y]?.[x]) touches = true;
    }
    if (touches) report('warning', 'labelTouchesLine', place, { cells });

    for (const other of labels.slice(0, i)) {
      if (other.cellY !== cellY) continue;
      const gap = Math.max(cellX - (other.cellX + other.brf.length), other.cellX - (cellX + cells));
      if (gap < 0) report('error', 'labelOverlap', place, { other: other.text });
      else if (gap === 0) report('warning', 'labelClose', place, { other: other.text });
    }
  });
}

async function convertDrawing(body: string, drawing: number, options: AiDocOptions, report: Report): Promise<AiDrawing | null> {
  const place: AiDocPlace = { kind: 'drawing', drawing };
  let scene: unknown;
  try {
    scene = parseLenientJson(body);
  } catch (err) {
    report('error', 'badJson', place, { detail: err instanceof Error ? err.message : String(err) });
    return null;
  }
  if (!isObject(scene)) {
    report('error', 'badJson', place, { detail: '{ "width": ..., "height": ..., "objects": [...] }' });
    return null;
  }

  const { minWidth, minHeight, maxObjects } = AI_DRAWING_LIMITS;
  const widthCells = readNumber(scene.width, minWidth, options.cellsPerRow);
  const heightCells = readNumber(scene.height, minHeight, options.linesPerPage);
  if (widthCells === null || heightCells === null) {
    report('error', 'drawingSize', place, { minWidth, maxWidth: options.cellsPerRow, minHeight, maxHeight: options.linesPerPage });
    return null;
  }
  const items: unknown[] = Array.isArray(scene.objects) ? scene.objects : [];
  if (items.length === 0) {
    report('error', 'noObjects', place);
    return null;
  }
  if (items.length > maxObjects) {
    report('error', 'tooManyObjects', place, { max: maxObjects });
    return null;
  }

  const canvas = new GraphicCanvas(widthCells, heightCells);
  const labels: PlacedLabel[] = [];
  for (const [index, item] of items.entries()) {
    const itemPlace: AiDocPlace = { kind: 'item', drawing, item: index + 1, name: itemName(item) };
    if (!isObject(item)) {
      report('error', 'unknownType', itemPlace, { type: '?', types: AI_ITEM_TYPES.join(', ') });
    } else if (item.type === 'label') {
      const label = await readLabel(item, itemPlace, report, options.translateLabel);
      if (label) labels.push(label);
    } else {
      const dots = drawItem(item, itemPlace, report);
      if (!dots) continue;
      checkEdges(dots, canvas.width, canvas.height, itemPlace, report);
      for (const { x, y } of dots) canvas.setPoint(x, y);
    }
  }

  checkLabels(labels, canvas.data, widthCells, heightCells, report);
  // Labels go on last: each one clears its own cells, so its letters are never mixed with drawn dots.
  for (const label of labels) {
    canvas.paintBrailleString(label.cellX, label.cellY, label.brf, { maxCells: label.brf.length });
  }
  return { drawing, widthCells, heightCells, brf: canvas.renderToBRF() };
}

// ─── Whole document ─────────────────────────────────────────────────────────

export async function buildAiDocument(raw: string, options: AiDocOptions): Promise<AiDocResult> {
  const issues: AiDocIssue[] = [];
  const drawings: AiDrawing[] = [];
  const report: Report = (severity, code, place, params = {}) => issues.push({ severity, code, place, params });

  if (raw.length > AI_DOC_MAX_CHARS) {
    report('error', 'tooLong', DOCUMENT, { limit: AI_DOC_MAX_CHARS });
    return { text: '', drawings, issues };
  }
  const reply = cleanAiReply(raw);
  if (!reply) {
    report('error', 'empty', DOCUMENT);
    return { text: '', drawings, issues };
  }

  const parts: string[] = [];
  let tableCount = 0;
  let drawingCount = 0;
  for (const segment of splitBlocks(reply, report)) {
    if (segment.kind === 'text') {
      // AIs often write display math as \[ ... \]; the editor's form is $$ ... $$.
      const text = segment.lines.join('\n').replace(/\\\[([\s\S]*?)\\\]/g, (_, math: string) => `$$${math}$$`);
      checkText(text, report);
      parts.push(text);
      continue;
    }
    switch (segment.name) {
      case 'page':
        parts.push('\f');
        break;
      case 'jumbo':
        parts.push(`:::jumbo${segment.params ? ` ${segment.params}` : ''}\n${segment.body}\n:::`);
        break;
      case 'table':
        tableCount += 1;
        parts.push(convertTable(segment.params, segment.body, { kind: 'table', table: tableCount }, report));
        break;
      case 'draw': {
        drawingCount += 1;
        const drawing = await convertDrawing(segment.body, drawingCount, options, report);
        if (drawing) {
          drawings.push(drawing);
          parts.push(`:::graphic\n${drawing.brf}\n:::`);
        }
        break;
      }
      default:
        report('error', 'unknownBlock', DOCUMENT, { block: `:::${segment.name}` });
    }
  }

  // The page break itself moves to the next page, so blank lines around it would add empty lines.
  const text = parts.join('\n').replace(/\n*\f\n*/g, '\f').replace(/^\f+/, '').trimEnd();
  issues.sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'));
  return { text: `${text}\n`, drawings, issues };
}

// ─── Text for people and for the AI ─────────────────────────────────────────

type Translate = (key: string, params?: Record<string, string | number>) => string;

export function describeAiDocIssue(issue: AiDocIssue, t: Translate): string {
  const message = t(`aiDocument.issues.${issue.code}`, issue.params);
  const { place } = issue;
  switch (place.kind) {
    case 'document':
      return message;
    case 'table':
      return `${t('aiDocument.places.table', { table: place.table })}: ${message}`;
    case 'drawing':
      return `${t('aiDocument.places.drawing', { drawing: place.drawing })}: ${message}`;
    case 'item':
      return `${t('aiDocument.places.item', { drawing: place.drawing, item: place.item, name: place.name })}: ${message}`;
  }
}

/** Always English, like the instructions, whatever language the app is in. */
export function buildAiProblemReport(issues: AiDocIssue[]): string {
  const t = i18n.getFixedT('en') as unknown as Translate;
  return [
    'The braille editor checked your document and found these problems:',
    '',
    ...issues.map((issue) => `- ${describeAiDocIssue(issue, t)}`),
    '',
    'Fix them and send the whole corrected document again, in one code block, following the same instructions.',
  ].join('\n');
}

export const AI_EXAMPLE_DOCUMENT = String.raw`Parts of a Leaf

Find the blade and the stem in the drawing.

:::draw
{
  "width": 26,
  "height": 11,
  "objects": [
    { "type": "shape", "shape": "leaf", "x": 15, "y": 14, "size": 13 },
    { "type": "label", "text": "blade", "cellX": 19, "cellY": 1 },
    { "type": "line", "from": [35, 5], "to": [26, 10] },
    { "type": "label", "text": "stem", "cellX": 14, "cellY": 9 },
    { "type": "line", "from": [25, 28], "to": [16, 27] }
  ]
}
:::

1. A leaf is \(2\frac{1}{2}\) inches long. How long are two leaves?

:::table
@title Leaf Sizes
Tree | Length
Oak | 6 inches
Maple | 5 inches
:::`;

/** What the teacher pastes into an AI chat. English on purpose: it is read by the AI, not by people. */
export function buildAiInstructions({ cellsPerRow, linesPerPage }: { cellsPerRow: number; linesPerPage: number }): string {
  const shapes = (['basics', 'math', 'science', 'history', 'everyday'] as const)
    .map((category) => `- ${category}: ${SHAPE_CATALOG.filter((s) => s.category === category).map((s) => s.kind).join(', ')}`)
    .join('\n');

  return String.raw`You are writing a handout for a student who reads braille. I will paste your reply into Graham Braille Editor, a website that translates it to braille and turns drawing descriptions into raised-dot (tactile) graphics. Write normal print text. Never write braille characters yourself.

HOW TO REPLY
- Put the whole document in ONE code block, so symbols such as backslashes survive copying. Put no other code blocks inside it.
- Do not use Markdown: no #, no **, no backticks, no --- lines. Put a heading on its own line with a blank line after it.
- Do not include student names or other private information.
- If I send back a list of problems, fix them and send the whole document again.

TEXT AND MATH
- Leave a blank line between paragraphs.
- Write ALL math in LaTeX: \( ... \) inside a sentence, $$ ... $$ on its own line. Never use single dollar signs for math.
- Emphasis, only where it matters: {b:bold words} or {i:italic words}.
- Start a new page with a line that says only :::page

TABLES
:::table
@title Optional title
Heading 1 | Heading 2
cell | cell
:::
The first row is the headings. Do not start a row with a blank cell. Do not put LaTeX in a table.

DRAWINGS
:::draw
{ "width": 30, "height": 12, "objects": [ ... ] }
:::
The content is JSON. "width" is in braille cells (at most ${cellsPerRow}) and "height" is in braille lines (at most ${linesPerPage}). Each cell is 2 dots wide and 3 dots tall, so this drawing has 60 by 36 dots.
Everything except labels is placed in DOTS: x counts from 0 at the left edge, y counts from 0 at the top edge and grows downward.
Labels are placed in CELLS: cellX is the cell where the label starts and cellY is the line, both counted from 0. Cell (cellX, cellY) covers dots x = cellX*2 to cellX*2+1 and y = cellY*3 to cellY*3+2.

Objects you can use:
- { "type": "shape", "shape": "leaf", "x": 20, "y": 18, "size": 14 }   x, y is the center; size is about the distance in dots from the center to the edge
- { "type": "circle", "x": 20, "y": 18, "size": 10 }
- { "type": "rectangle", "x": 4, "y": 3, "width": 20, "height": 12 }   x, y is the top left corner
- { "type": "polygon", "points": [[4, 30], [20, 5], [36, 30]] }
- { "type": "line", "from": [10, 5], "to": [30, 5] }
- { "type": "arrow", "from": [10, 5], "to": [30, 5] }   the point of the arrow is at "to"
- { "type": "label", "text": "roots", "cellX": 20, "cellY": 8 }
Shapes, circles, rectangles and polygons can also have "filled": true.

The only names allowed for "shape":
${shapes}

MAKING DRAWINGS READABLE BY TOUCH
- Fingers cannot take in much detail. Draw only what the student needs, with few objects and plenty of empty space. Use two simple drawings instead of one crowded one.
- Pictures (science, history, everyday) need a size of at least 12. Simple shapes need at least 5. Keep separate lines at least 4 dots apart.
- Braille labels are large: allow one cell per letter plus 2 extra. Use one or two short words, or a letter with a key written in the text below the drawing.
- Leave at least one empty cell to the left and right of every label, and never draw through a label. Put labels outside shapes, and connect them with a line that stops 2 dots before the label.
- Before each drawing, write a sentence that says what it shows, without giving away an answer.
- If a drawing is taller than ${Math.floor(linesPerPage / 2)} lines, put :::page before it so that it is not split across two pages.

EXAMPLE
${AI_EXAMPLE_DOCUMENT}

If I have not described the handout yet, ask me what it should cover. What I need:
`;
}
