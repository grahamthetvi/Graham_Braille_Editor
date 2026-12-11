import { describe, expect, it } from 'vitest';
import { documentChunkRegex, fenceBodyLines, mathOnlyRegex } from './blockFences';

const graphicDoc = (eol: string) =>
  ['Balloons (size 15, outline)', '', ':::graphic', '', '   -68\'', '  ;C @:_', ':::', 'After.'].join(eol);

describe('block fences', () => {
  it('finds a graphic block whether lines end in \\n or Windows \\r\\n', () => {
    for (const eol of ['\n', '\r\n']) {
      const text = graphicDoc(eol);
      const m = documentChunkRegex().exec(text);
      expect(m?.[7]).toBeDefined();
      expect(fenceBodyLines(m![8])).toEqual(['', '   -68\'', '  ;C @:_']);
      expect(text.slice(m!.index, m!.index + m![0].length).startsWith(':::graphic')).toBe(true);
    }
  });

  it('finds chart, table and jumbo blocks with Windows line endings', () => {
    const text = [':::chart', 'a', ':::', ':::table cols=2', 'x|y', ':::', ':::jumbo size=36', 'Hi', ':::'].join('\r\n');
    const re = documentChunkRegex();
    const found: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m[5]) found.push('chart:' + fenceBodyLines(m[6]).join('|'));
      if (m[9]) found.push('table:' + m[10].trim() + ':' + fenceBodyLines(m[11]).join('|'));
      if (m[12]) found.push('jumbo:' + m[13].trim() + ':' + fenceBodyLines(m[14]).join('|'));
    }
    expect(found).toEqual(['chart:a', 'table:cols=2:x|y', 'jumbo:size=36:Hi']);
  });

  it('passes Windows-ending graphic blocks through math-only conversion untouched', () => {
    const m = mathOnlyRegex().exec(graphicDoc('\r\n'));
    expect(m?.[6]).toBeDefined();
  });
});
