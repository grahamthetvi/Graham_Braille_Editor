import type { InventoryShapeKind } from './graphicBraille';
import i18n from '../i18n';

export type ShapeCatalogCategory = 'basics' | 'science' | 'history' | 'math' | 'everyday';

export type GraphicsSection = 'math' | 'shapes' | 'drawing';

export interface ShapeCatalogEntry {
  kind: InventoryShapeKind;
  label: string;
  shortLabel: string;
  category: ShapeCatalogCategory;
  /** Extra terms for search (kind/label are always searched). */
  keywords?: string[];
  /** Optional teaching text; shown only when the user opts in (it can give away worksheet answers). */
  description?: string;
}

/**
 * Public shape catalog for the graphics UI.
 * Shapes may exist in InventoryShapeKind / draw APIs without appearing here (e.g. axe).
 */
export const SHAPE_CATALOG: ShapeCatalogEntry[] = [
  // Basics
  { kind: 'circle', label: 'Circle', shortLabel: 'Circle', category: 'basics' },
  { kind: 'heart', label: 'Heart', shortLabel: 'Heart', category: 'basics' },
  { kind: 'star', label: 'Star (5-Pointed)', shortLabel: 'Star', category: 'basics' },
  { kind: 'cross', label: 'Cross', shortLabel: 'Cross', category: 'basics' },
  { kind: 'moon', label: 'Crescent Moon', shortLabel: 'Moon', category: 'basics', keywords: ['crescent'] },
  { kind: 'cloud', label: 'Cloud', shortLabel: 'Cloud', category: 'basics' },
  { kind: 'cloudLightning', label: 'Cloud with Lightning Bolt', shortLabel: 'Cloud+Lt', category: 'basics', keywords: ['storm', 'weather'] },
  { kind: 'lightning', label: 'Lightning Bolt', shortLabel: 'Lightning', category: 'basics', keywords: ['bolt'] },

  // Science
  { kind: 'atom', label: 'Atom', shortLabel: 'Atom', category: 'science', keywords: ['chemistry', 'nucleus'] },
  { kind: 'dna', label: 'DNA Helix', shortLabel: 'DNA', category: 'science', keywords: ['helix', 'biology', 'gene'] },
  { kind: 'leaf', label: 'Leaf', shortLabel: 'Leaf', category: 'science', keywords: ['plant'] },
  { kind: 'fish', label: 'Fish', shortLabel: 'Fish', category: 'science', keywords: ['animal'] },
  { kind: 'butterfly', label: 'Butterfly', shortLabel: 'Butterfly', category: 'science', keywords: ['insect', 'metamorphosis'] },
  { kind: 'earth', label: 'Earth / Globe', shortLabel: 'Earth', category: 'science', keywords: ['globe', 'planet', 'world'] },
  { kind: 'sun', label: 'Sun', shortLabel: 'Sun', category: 'science', keywords: ['solar'] },
  { kind: 'volcano', label: 'Volcano', shortLabel: 'Volcano', category: 'science', keywords: ['geology', 'eruption'] },
  { kind: 'magnet', label: 'Horseshoe Magnet', shortLabel: 'Magnet', category: 'science', keywords: ['horseshoe', 'magnetism'] },
  { kind: 'thermometer', label: 'Thermometer', shortLabel: 'Therm.', category: 'science', keywords: ['temperature', 'weather'] },
  { kind: 'beaker', label: 'Lab Beaker', shortLabel: 'Beaker', category: 'science', keywords: ['lab', 'flask', 'chemistry'] },
  { kind: 'microscope', label: 'Microscope', shortLabel: 'Micro.', category: 'science', keywords: ['lab'] },
  // Mitosis / cell cycle (in order)
  { kind: 'interphase', label: 'Interphase (Mitosis)', shortLabel: 'Interph.', category: 'science', keywords: ['mitosis', 'cell cycle', 'cell division', 'biology', 'nucleus', 'chromatin'], description: 'Preparation for division - chromosomes make a copy of themselves.' },
  { kind: 'prophase', label: 'Prophase (Mitosis)', shortLabel: 'Prophase', category: 'science', keywords: ['mitosis', 'cell cycle', 'cell division', 'biology', 'chromosomes', 'spindle'], description: 'Chromosomes become visible because the nuclear membrane disappears and the spindle fibers stretch across the cell.' },
  { kind: 'metaphase', label: 'Metaphase (Mitosis)', shortLabel: 'Metaph.', category: 'science', keywords: ['mitosis', 'cell cycle', 'cell division', 'biology', 'chromosomes', 'spindle'], description: 'Chromosomes line up in the middle of the cell and attach to the spindle fibers.' },
  { kind: 'anaphase', label: 'Anaphase (Mitosis)', shortLabel: 'Anaph.', category: 'science', keywords: ['mitosis', 'cell cycle', 'cell division', 'biology', 'chromosomes', 'spindle'], description: 'Spindle fibers pull chromosome pairs apart towards each end of the cell.' },
  { kind: 'telophase', label: 'Telophase (Mitosis)', shortLabel: 'Teloph.', category: 'science', keywords: ['mitosis', 'cell cycle', 'cell division', 'biology', 'nuclear membrane'], description: 'Nuclear membrane reappears around chromosomes and the cell pinches apart in the middle.' },
  { kind: 'cytokinesis', label: 'Cytokinesis (Mitosis)', shortLabel: 'Cytokin.', category: 'science', keywords: ['mitosis', 'cell cycle', 'cell division', 'biology', 'daughter cells'], description: 'The end of the process of cell division where two new daughter cells are present.' },

  // History
  { kind: 'pyramid', label: 'Pyramid', shortLabel: 'Pyramid', category: 'history', keywords: ['egypt'] },
  { kind: 'greekColumn', label: 'Greek Column', shortLabel: 'Column', category: 'history', keywords: ['greece', 'doric'] },
  { kind: 'castle', label: 'Castle', shortLabel: 'Castle', category: 'history', keywords: ['medieval'] },
  { kind: 'shipSail', label: 'Sailing Ship', shortLabel: 'Ship', category: 'history', keywords: ['exploration', 'boat', 'sail'] },
  { kind: 'compassRose', label: 'Compass Rose', shortLabel: 'Compass', category: 'history', keywords: ['navigation', 'map'] },
  { kind: 'scroll', label: 'Scroll', shortLabel: 'Scroll', category: 'history', keywords: ['parchment', 'document'] },
  { kind: 'libertyBell', label: 'Liberty Bell', shortLabel: 'Bell', category: 'history', keywords: ['us', 'america'] },
  { kind: 'flag', label: 'Flag', shortLabel: 'Flag', category: 'history', keywords: ['nation'] },
  { kind: 'timeline', label: 'Timeline', shortLabel: 'Timeline', category: 'history', keywords: ['chronology'] },

  // Math (quick shapes — live under Math section only)
  { kind: 'triangle', label: 'Triangle', shortLabel: 'Triangle', category: 'math', keywords: ['geometry'] },
  { kind: 'square', label: 'Square', shortLabel: 'Square', category: 'math', keywords: ['geometry'] },
  { kind: 'hexagon', label: 'Hexagon', shortLabel: 'Hexagon', category: 'math', keywords: ['geometry', 'polygon'] },
  { kind: 'cube', label: 'Cube', shortLabel: 'Cube', category: 'math', keywords: ['3d', 'solid'] },
  { kind: 'cone', label: 'Cone', shortLabel: 'Cone', category: 'math', keywords: ['3d', 'solid'] },
  { kind: 'cylinder', label: 'Cylinder', shortLabel: 'Cylinder', category: 'math', keywords: ['3d', 'solid'] },
  { kind: 'rightTriangle', label: 'Right Triangle', shortLabel: 'Rt Tri', category: 'math', keywords: ['pythagorean', 'geometry'] },
  { kind: 'angle', label: 'Angle', shortLabel: 'Angle', category: 'math', keywords: ['geometry', 'ray'] },
  { kind: 'coordinateAxes', label: 'Coordinate Axes', shortLabel: 'Axes', category: 'math', keywords: ['graph', 'xy', 'plane'] },
  { kind: 'pieChart', label: 'Pie (shape)', shortLabel: 'Pie', category: 'math', keywords: ['circle graph', 'fraction'] },

  // Everyday (axe intentionally omitted from catalog; draw API retained)
  { kind: 'actingMask', label: 'Acting Mask', shortLabel: 'Mask', category: 'everyday', keywords: ['theater', 'drama'] },
  { kind: 'apple', label: 'Apple', shortLabel: 'Apple', category: 'everyday' },
  { kind: 'balloons', label: 'Balloons', shortLabel: 'Balloons', category: 'everyday', keywords: ['balloon', 'party', 'birthday', 'celebration', 'celebrate'] },
  { kind: 'beach', label: 'Beach', shortLabel: 'Beach', category: 'everyday', keywords: ['sand', 'palm'] },
  { kind: 'bed', label: 'Bed', shortLabel: 'Bed', category: 'everyday' },
  { kind: 'birdHouse', label: 'Bird House', shortLabel: 'Bird H.', category: 'everyday' },
  { kind: 'bowling', label: 'Bowling', shortLabel: 'Bowling', category: 'everyday' },
  { kind: 'candle', label: 'Candle', shortLabel: 'Candle', category: 'everyday' },
  { kind: 'cat', label: 'Cat', shortLabel: 'Cat', category: 'everyday' },
  { kind: 'confetti', label: 'Confetti', shortLabel: 'Confetti', category: 'everyday', keywords: ['party', 'birthday', 'celebration', 'celebrate'] },
  { kind: 'dog', label: 'Dog', shortLabel: 'Dog', category: 'everyday' },
  { kind: 'flower', label: 'Flower', shortLabel: 'Flower', category: 'everyday', keywords: ['daisy'] },
  { kind: 'hiking', label: 'Hiking', shortLabel: 'Hiking', category: 'everyday', keywords: ['trail'] },
  { kind: 'house', label: 'House', shortLabel: 'House', category: 'everyday' },
  { kind: 'iceSkates', label: 'Ice Skating Skates', shortLabel: 'Skates', category: 'everyday' },
  { kind: 'movieProjector', label: 'Movie Projector', shortLabel: 'Proj.', category: 'everyday', keywords: ['film'] },
  { kind: 'mustache', label: 'Mustache', shortLabel: 'Mustache', category: 'everyday' },
  { kind: 'paintbrush', label: 'Paintbrush', shortLabel: 'Brush', category: 'everyday', keywords: ['art'] },
  { kind: 'vampireFangs', label: 'Vampire Fangs', shortLabel: 'Fangs', category: 'everyday' },
];

export const SHAPE_CATEGORY_LABELS: Record<ShapeCatalogCategory, string> = {
  basics: 'Basics',
  science: 'Science',
  history: 'History',
  math: 'Math',
  everyday: 'Everyday',
};

/** Categories shown in the Shapes section (math quick shapes live under Math). */
export const SHAPES_SECTION_CATEGORIES: Array<Exclude<ShapeCatalogCategory, 'math'>> = [
  'basics',
  'science',
  'history',
  'everyday',
];

export function shapesInCategory(category: ShapeCatalogCategory): ShapeCatalogEntry[] {
  return SHAPE_CATALOG.filter(s => s.category === category);
}

/** Append the shape's teaching description to a graphic summary when requested and available. */
export function summaryWithDescription(summary: string, kind: InventoryShapeKind, include: boolean): string {
  const description = include ? shapeDescription(kind) : undefined;
  return description ? `${summary}\n${description}` : summary;
}

/** Shape name in the current UI language (English catalog label as fallback). */
export function shapeLabel(kind: InventoryShapeKind, fallback?: string): string {
  const english = getShapeEntry(kind)?.label ?? fallback ?? kind;
  return i18n.t(`graphics.catalog.${kind}.label`, { defaultValue: english });
}

/** Short button label for a shape in the current UI language. */
export function shapeShortLabel(kind: InventoryShapeKind): string {
  const english = getShapeEntry(kind)?.shortLabel ?? kind;
  return i18n.t(`graphics.catalog.${kind}.short`, { defaultValue: english });
}

/** Teaching description for a shape in the current UI language, if the shape has one. */
export function shapeDescription(kind: InventoryShapeKind): string | undefined {
  const english = getShapeEntry(kind)?.description;
  if (!english) return undefined;
  return i18n.t(`graphics.catalog.${kind}.description`, { defaultValue: english });
}

/** Category name (Basics, Science, …) in the current UI language. */
export function shapeCategoryLabel(category: ShapeCatalogCategory): string {
  return i18n.t(`graphics.frame.categories.${category}`, { defaultValue: SHAPE_CATEGORY_LABELS[category] });
}

/** Math or drawing tool name in the current UI language. */
export function graphicsToolLabel(tool: MathToolEntry | DrawingToolEntry): string {
  return i18n.t(`graphics.frame.tools.${tool.id}`, { defaultValue: tool.label });
}

export function getShapeEntry(kind: InventoryShapeKind): ShapeCatalogEntry | undefined {
  return SHAPE_CATALOG.find(s => s.kind === kind);
}

export interface MathToolEntry {
  id: 'clock' | 'fraction' | 'numberLine' | 'base10' | 'manipulatives' | 'multiplicationChart' | 'graph' | 'chart';
  label: string;
  keywords?: string[];
}

export const MATH_TOOLS: MathToolEntry[] = [
  { id: 'clock', label: 'Clock', keywords: ['time'] },
  { id: 'fraction', label: 'Fraction', keywords: ['pie', 'sector'] },
  { id: 'numberLine', label: 'Number Line', keywords: ['line'] },
  { id: 'base10', label: 'Base-10', keywords: ['blocks', 'place value'] },
  { id: 'manipulatives', label: 'Manipulatives', keywords: ['array', 'grid'] },
  { id: 'multiplicationChart', label: 'Multiplication chart', keywords: ['times', 'times table', 'product', 'multiply'] },
  { id: 'graph', label: 'Graphs', keywords: ['equation', 'function', 'plot'] },
  { id: 'chart', label: 'Charts (data)', keywords: ['bar', 'data', 'table'] },
];

export interface DrawingToolEntry {
  id: 'photo' | 'raisedPrintText';
  label: string;
  keywords?: string[];
}

export const DRAWING_TOOLS: DrawingToolEntry[] = [
  { id: 'photo', label: 'Tactile Design', keywords: ['trace', 'image', 'draw', 'label', 'braille', 'diagram', 'photo', 'overlay', 'stamp', 'inventory', 'shape'] },
  { id: 'raisedPrintText', label: 'Raised Print Text', keywords: ['jumbo', 'large print', 'letters'] },
];

export type SearchHit =
  | { kind: 'mathTool'; tool: MathToolEntry }
  | { kind: 'mathQuickShape'; shape: ShapeCatalogEntry }
  | { kind: 'shape'; shape: ShapeCatalogEntry }
  | { kind: 'customShape' }
  | { kind: 'drawing'; tool: DrawingToolEntry };

function tokenize(text: string): string[] {
  return text
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/**
 * Searchable text for an entry: English names and keywords plus the names in the
 * current UI language, so a Spanish user can type "corazón" and an English user "heart".
 */
function searchBlob(parts: Array<string | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/** Token-aware match so short queries like "axe" do not hit "coordinateAxes". */
function matchesQuery(haystack: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  const tokens = tokenize(haystack);
  if (tokens.some(t => t === q)) return true;
  // Multi-word / phrase (e.g. "pie shape", "number line")
  const norm = tokenize(haystack).join(' ');
  if (q.includes(' ') && norm.includes(q)) return true;
  // Prefix match for longer queries ("volc" → volcano, "tri" skipped at <4)
  if (q.length >= 4 && tokens.some(t => t.startsWith(q))) return true;
  // Scripts without spaces between words (e.g. Chinese) or non-Latin queries:
  // match anywhere once the query is at least two characters.
  const nonAscii = [...q].some((ch) => ch.charCodeAt(0) > 0x7f);
  if (nonAscii && q.length >= 2 && haystack.toLowerCase().includes(q)) return true;
  return false;
}

export function searchGraphicsCatalog(rawQuery: string): SearchHit[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];

  const hits: SearchHit[] = [];

  for (const tool of MATH_TOOLS) {
    const blob = searchBlob([tool.label, graphicsToolLabel(tool), tool.id, ...(tool.keywords ?? [])]);
    if (matchesQuery(blob, q)) hits.push({ kind: 'mathTool', tool });
  }

  for (const shape of shapesInCategory('math')) {
    const blob = searchBlob([
      shape.label, shape.shortLabel, shapeLabel(shape.kind), shapeShortLabel(shape.kind),
      shape.kind, shape.category, ...(shape.keywords ?? []),
    ]);
    if (matchesQuery(blob, q)) hits.push({ kind: 'mathQuickShape', shape });
  }

  for (const shape of SHAPE_CATALOG.filter(s => s.category !== 'math')) {
    const blob = searchBlob([
      shape.label, shape.shortLabel, shapeLabel(shape.kind), shapeShortLabel(shape.kind),
      shape.kind, shape.category, shapeCategoryLabel(shape.category), ...(shape.keywords ?? []),
    ]);
    if (matchesQuery(blob, q)) hits.push({ kind: 'shape', shape });
  }

  if (matchesQuery(searchBlob(['custom shapes polygon sides rotation', i18n.t('graphics.frame.customPolygon')]), q)) {
    hits.push({ kind: 'customShape' });
  }

  for (const tool of DRAWING_TOOLS) {
    const blob = searchBlob([tool.label, graphicsToolLabel(tool), tool.id, ...(tool.keywords ?? [])]);
    if (matchesQuery(blob, q)) hits.push({ kind: 'drawing', tool });
  }

  return hits;
}

export function searchHitLabel(hit: SearchHit): string {
  switch (hit.kind) {
    case 'mathTool':
      return graphicsToolLabel(hit.tool);
    case 'mathQuickShape':
      return shapeLabel(hit.shape.kind);
    case 'shape':
      return shapeLabel(hit.shape.kind);
    case 'customShape':
      return i18n.t('graphics.frame.customPolygon');
    case 'drawing':
      return graphicsToolLabel(hit.tool);
  }
}

export function searchHitChip(hit: SearchHit): string {
  switch (hit.kind) {
    case 'mathTool':
      return i18n.t('graphics.catalogChips.mathTool');
    case 'mathQuickShape':
      return i18n.t('graphics.catalogChips.mathQuickShape');
    case 'shape':
      return i18n.t('graphics.catalogChips.shape', { category: shapeCategoryLabel(hit.shape.category) });
    case 'customShape':
      return i18n.t('graphics.catalogChips.customShape');
    case 'drawing':
      return i18n.t('graphics.frame.sectionDrawing');
  }
}
