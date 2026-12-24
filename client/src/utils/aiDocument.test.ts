import { describe, expect, it } from 'vitest';
import en from '../i18n/locales/en.json';
import { parsePrintTableFence } from '../types/table';
import {
  AI_EXAMPLE_DOCUMENT,
  buildAiDocument,
  buildAiInstructions,
  buildAiProblemReport,
  cleanAiReply,
  hasAiDocErrors,
  type AiDocIssueCode,
  type AiDocResult,
} from './aiDocument';
import { documentChunkRegex } from './blockFences';
import { loadLiblouisForNode } from './liblouisNode.testHelper';
import { SHAPE_CATALOG } from './shapeCatalog';

/** Uppercase stands in for liblouis: one cell per letter, and easy to find in the BRF. */
const options = { cellsPerRow: 40, linesPerPage: 25, translateLabel: async (s: string) => s.toUpperCase() };
const build = (raw: string) => buildAiDocument(raw, options);
const draw = (objects: unknown[], width = 20, height = 10) =>
  build(`:::draw\n${JSON.stringify({ width, height, objects })}\n:::`);
const codes = (result: AiDocResult) => result.issues.map((i) => i.code);

function rows(result: AiDocResult): string[] {
  return result.drawings[0].brf.split('\n');
}

describe('instructions', () => {
  it('contain an example that the site accepts without any problems', async () => {
    expect(buildAiInstructions(options)).toContain(AI_EXAMPLE_DOCUMENT);
    const lou = await loadLiblouisForNode();
    for (const table of ['en-ueb-g1.ctb', 'en-ueb-g2.ctb']) {
      const result = await buildAiDocument(AI_EXAMPLE_DOCUMENT, {
        cellsPerRow: 28,
        linesPerPage: 25,
        translateLabel: async (s) => lou.translateString(table, s) ?? '',
      });
      expect(result.issues).toEqual([]);
      expect(result.drawings).toHaveLength(1);
      expect(result.text).toContain('\\(2\\frac{1}{2}\\)');
    }
  });

  it('list every shape and the page size in use', () => {
    const text = buildAiInstructions({ cellsPerRow: 32, linesPerPage: 27 });
    for (const shape of SHAPE_CATALOG) expect(text).toMatch(new RegExp(`\\b${shape.kind}\\b`));
    expect(text).toContain('at most 32');
    expect(text).toContain('at most 27');
  });
});

describe('cleaning the reply', () => {
  it('takes the document out of one code block and drops the chat around it', () => {
    expect(cleanAiReply('Here you go!\r\n```text\r\nTitle\r\n\r\nBody\r\n```\r\nEnjoy.')).toBe('Title\n\nBody');
  });

  it('keeps everything when the reply has several code blocks', () => {
    expect(cleanAiReply('Title\n```json\n:::draw\n```\nMore\n```\nx\n```')).toBe('Title\n:::draw\nMore\nx');
  });
});

describe('text', () => {
  it('leaves LaTeX untouched and rewrites \\[ \\] as display math', async () => {
    const result = await build('Solve \\(\\frac{1}{2}\\).\n\n\\[x^2\\]');
    expect(result.text).toBe('Solve \\(\\frac{1}{2}\\).\n\n$$x^2$$\n');
    expect(result.issues).toEqual([]);
  });

  it('turns :::page into a page break without extra blank lines', async () => {
    expect((await build('One\n\n:::page\n\nTwo')).text).toBe('One\fTwo\n');
  });

  it.each([
    ['# Heading', 'markdown'],
    ['Some **bold** text', 'markdown'],
    ['| a | b |', 'markdown'],
    ['Solve $\\frac{1}{2}$ now', 'dollarMath'],
    ['Solve \\frac{1}{2} now', 'latexOutsideMath'],
  ])('warns about %s', async (line, code) => {
    const result = await build(line);
    expect(codes(result)).toEqual([code]);
    expect(hasAiDocErrors(result.issues)).toBe(false);
  });

  it('does not mistake prices or lists for problems', async () => {
    expect((await build('Pens cost $5 and $6.\n1. First\n- item')).issues).toEqual([]);
  });

  it('rejects empty, unclosed and unsupported blocks', async () => {
    expect(codes(await build('  '))).toEqual(['empty']);
    expect(codes(await build(':::draw\n{}'))).toEqual(['unclosedBlock']);
    expect(codes(await build(':::graphic\n===\n:::'))).toEqual(['unknownBlock']);
  });
});

describe('tables', () => {
  async function tableCells(body: string) {
    const result = await build(`:::table\n${body}\n:::`);
    const match = documentChunkRegex().exec(result.text);
    return { result, spec: match?.[9] ? parsePrintTableFence(match[10], match[11]) : null };
  }

  it('marks the table as print text so the worker translates it', async () => {
    const { result, spec } = await tableCells('@title Leaves\nTree | Length\n--- | ---\nOak | 6 inches');
    expect(result.issues).toEqual([]);
    expect(spec?.title).toBe('Leaves');
    expect(spec?.cells).toEqual([['Tree', 'Length'], ['Oak', '6 inches']]);
  });

  it('accepts Markdown-style outer pipes, and keeps a blank last cell', async () => {
    const outer = await tableCells('| a | b |\n|---|---|\n| c | |');
    expect(outer.result.issues).toEqual([]);
    expect(outer.spec?.cells).toEqual([['a', 'b'], ['c', '']]);
  });

  it('keeps commas and quotation marks in cells', async () => {
    const cells = [['City, State, Country', 'Said'], ['Paris', 'He said "hi", twice']];
    const { result, spec } = await tableCells(cells.map((r) => r.join(' | ')).join('\n'));
    expect(result.issues).toEqual([]);
    expect(spec?.cells).toEqual(cells);
  });

  it('reports a table whose cells would move, and math that would not be brailled as math', async () => {
    expect(codes((await tableCells('a | b\nc | d\n | e')).result)).toEqual(['tableUnreadable']);
    expect(codes((await tableCells('a | b\n1 | \\(x^2\\)')).result)).toEqual(['tableMath']);
  });
});

describe('drawings', () => {
  it('puts lines and labels where the instructions say', async () => {
    const result = await draw([
      { type: 'line', from: [0, 0], to: [39, 0] },
      { type: 'label', text: 'top', cellX: 2, cellY: 3 },
    ]);
    expect(result.issues).toEqual([]);
    expect(rows(result)[0]).toBe('C'.repeat(20));
    expect(rows(result)[3]).toBe(`  TOP${' '.repeat(15)}`);
    expect(result.text).toBe(`:::graphic\n${result.drawings[0].brf}\n:::\n`);
  });

  it('draws every kind of item, and every shape in the catalog', async () => {
    const items = [
      { type: 'circle', x: 40, y: 37, size: 8 },
      { type: 'rectangle', x: 5, y: 5, width: 20, height: 10, filled: true },
      { type: 'polygon', points: [[5, 5], [20, 5], [20, 20]] },
      { type: 'arrow', from: [5, 5], to: [30, 5] },
      ...SHAPE_CATALOG.map((s) => ({ type: 'shape', shape: s.kind, x: 40, y: 37, size: 12 })),
    ];
    for (const item of items) {
      const result = await draw([item], 40, 25);
      expect(result.issues, JSON.stringify(item)).toEqual([]);
      expect(result.drawings[0].brf.trim(), JSON.stringify(item)).not.toBe('');
    }
  });

  it('accepts curly quotes, trailing commas and shape names as people write them', async () => {
    const result = await build(
      ':::draw\n{“width”: 20, “height”: 10, “objects”: [{“type”: “shape”, “shape”: “Right Triangle”, “x”: 20, “y”: 15, “size”: 10},]}\n:::',
    );
    expect(result.issues).toEqual([]);
  });

  it('says how far a shape goes past each edge', async () => {
    const result = await draw([{ type: 'circle', x: 5, y: 15, size: 8 }]);
    expect(result.issues).toMatchObject([{ code: 'offLeft', severity: 'warning', params: { dots: 3 } }]);
  });

  it('survives shapes far off the drawing', async () => {
    for (const shape of SHAPE_CATALOG) {
      expect(codes(await draw([{ type: 'shape', shape: shape.kind, x: -150, y: 300, size: 30 }]))).toContain('offBottom');
    }
  });

  it('warns when a line crosses a label or sits right beside it', async () => {
    const label = { type: 'label', text: 'cat', cellX: 5, cellY: 4 };
    const at = async (x: number) => codes(await draw([{ type: 'line', from: [x, 0], to: [x, 29] }, label]));
    expect(await at(12)).toEqual(['labelTouchesLine']);
    expect(await at(8)).toEqual(['labelTouchesLine']);
    expect(await at(17)).toEqual(['labelTouchesLine']);
    expect(await at(7)).toEqual([]);
    expect(await at(18)).toEqual([]);
  });

  it('never mixes drawn dots into the letters of a label', async () => {
    const result = await draw([
      { type: 'label', text: 'cat', cellX: 5, cellY: 4 },
      { type: 'rectangle', x: 0, y: 0, width: 40, height: 30, filled: true },
    ]);
    expect(rows(result)[4].slice(5, 8)).toBe('CAT');
  });

  it('checks labels against each other and against the edge, using their braille length', async () => {
    const label = (text: string, cellX: number) => ({ type: 'label', text, cellX, cellY: 1 });
    expect(codes(await draw([label('cat', 2), label('dog', 4)]))).toEqual(['labelOverlap']);
    expect(codes(await draw([label('cat', 2), label('dog', 5)]))).toEqual(['labelClose']);
    expect(codes(await draw([label('cat', 2), label('dog', 6)]))).toEqual([]);
    expect(codes(await draw([label('cat', 17)]))).toEqual([]);
    expect(codes(await draw([label('cat', 18)]))).toEqual(['labelOffDrawing']);
  });

  it.each([
    [{ type: 'line', from: [0, 0], to: ['a', 5] }, 'badNumbers'],
    [{ type: 'line', from: [0, 0], to: [1e9, 5] }, 'badNumbers'],
    [{ type: 'polygon', points: [[0, 0], [5, 5]] }, 'badNumbers'],
    [{ type: 'circle', x: 20, y: 15 }, 'badNumbers'],
    [{ type: 'shape', shape: 'cat', x: 20, y: 15, size: 6 }, 'tooSmall'],
    [{ type: 'label', text: ' ', cellX: 1, cellY: 1 }, 'emptyLabel'],
    [{ type: 'squiggle' }, 'unknownType'],
    [null, 'unknownType'],
  ])('reports %j as %s', async (item, code) => {
    expect(codes(await draw([item]))).toEqual([code]);
  });

  it('suggests shapes for a name that is not in the catalog', async () => {
    const result = await draw([{ type: 'shape', shape: 'party balloon', x: 20, y: 15, size: 12 }]);
    expect(result.issues[0].code).toBe('unknownShape');
    expect(result.issues[0].params.suggestions).toContain('balloons');
  });

  it('rejects drawings that do not fit the page, and broken JSON', async () => {
    expect(codes(await draw([{ type: 'circle', x: 20, y: 15, size: 8 }], 41, 10))).toEqual(['drawingSize']);
    expect(codes(await draw([{ type: 'circle', x: 20, y: 15, size: 8 }], 40, 26))).toEqual(['drawingSize']);
    expect(codes(await draw([]))).toEqual(['noObjects']);
    expect(codes(await build(':::draw\n{oops\n:::'))).toEqual(['badJson']);
  });

  it('reports a label that liblouis cannot translate', async () => {
    const result = await buildAiDocument(
      ':::draw\n{"width":20,"height":5,"objects":[{"type":"label","text":"a","cellX":1,"cellY":1}]}\n:::',
      { ...options, translateLabel: async () => '' },
    );
    expect(codes(result)).toEqual(['labelFailed']);
  });
});

describe('problem report', () => {
  it('names the drawing and item, in words the AI can act on', async () => {
    const result = await draw([{ type: 'label', text: 'nucleus', cellX: 15, cellY: 1 }]);
    const report = buildAiProblemReport(result.issues);
    expect(report).toContain('nucleus');
    expect(report).toContain('7');
    expect(report).not.toMatch(/\{\{|aiDocument\./);
  });

  it('has a message for every issue code', () => {
    // The type annotation is the check: `tsc` fails if a code has no message.
    const messages: Record<AiDocIssueCode, string> = en.aiDocument.issues;
    expect(Object.values(messages).every(Boolean)).toBe(true);
  });
});
