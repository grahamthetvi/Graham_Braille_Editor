import { describe, expect, it } from 'vitest';
import { canEmbedMath, embedNemeth, embedUebMath, joinDocumentPieces, type DocumentPiece } from './mathTextJoin';
import {
  MATH_PLACEHOLDER,
  translateTextWithPositionsAndFormFeeds,
  type EmbeddedMath,
  type PositionedLiblouis,
} from './positionedTranslation';
import { LOUIS_NO_CONTRACT } from './uebMath';

/** One "cell" per character; records what liblouis was given. */
function fakeLou(seen: string[]): PositionedLiblouis {
  return {
    translate: (_table, text) => {
      seen.push(text);
      return { output: text.toUpperCase(), outputPos: [...text].map((_, i) => i) };
    },
    translateString: () => null,
  };
}

const embed = (text: string, endsInRawNumeric = false): EmbeddedMath => ({
  text,
  typeform: new Array<number>(text.length).fill(0),
  endsInRawNumeric,
  cellsOnly: false,
});

function join(pieces: DocumentPiece[]) {
  const seen: string[] = [];
  const lou = fakeLou(seen);
  return {
    ...joinDocumentPieces(pieces, (s, math) => translateTextWithPositionsAndFormFeeds(lou, s, 'any', math)),
    seen,
  };
}

describe('joinDocumentPieces', () => {
  it('gives liblouis each line whole, and keeps finished braille out of it', () => {
    const { seen, result } = join([
      { kind: 'text', source: 'if ' },
      { kind: 'math', source: '\\(x\\)', embed: embed('x') },
      { kind: 'text', source: '; b\nc' },
      { kind: 'math', source: '\\(5\\)', embed: embed('5') },
      { kind: 'braille', source: ':::graphic\n:::', braille: '\n\u0001\n' },
      { kind: 'text', source: 'd' },
    ]);
    expect(seen).toEqual(['if x; b', 'c5', 'd']);
    expect(result).toBe('IF X; B\nC5\n\u0001\nD');
  });

  it('maps math across its braille and text to its own cells', () => {
    const { result, outputPos } = join([
      { kind: 'text', source: 'if ' },
      { kind: 'math', source: '\\(x\\)', embed: embed('xyz') },
      { kind: 'text', source: ';' },
    ]);
    expect(result).toBe('IF XYZ;');
    expect(outputPos).toEqual([0, 1, 2, 3, 3, 4, 4, 5, 6]);
  });

  it('writes ⠰ between a raw numeric fraction and a letter a–j only', () => {
    const doc = (after: string): DocumentPiece[] => [
      { kind: 'math', source: '\\(f\\)', embed: embed('⠼⠁⠌⠃', true) },
      { kind: 'text', source: after },
    ];
    expect(join(doc('b')).seen).toEqual(['⠼⠁⠌⠃⠰b']);
    expect(join(doc('s')).seen).toEqual(['⠼⠁⠌⠃s']);
    expect(join(doc(' b')).seen).toEqual(['⠼⠁⠌⠃ b']);
  });

  it('does not let a placeholder in the document take the place of math', () => {
    const { seen } = join([
      { kind: 'text', source: `a${MATH_PLACEHOLDER}` },
      { kind: 'math', source: '\\(x\\)', embed: embed('x') },
    ]);
    expect(seen).toEqual(['a\uFFFDx']);
  });
});

describe('embedding math', () => {
  it('only embeds in the UEB tables that define the math characters', () => {
    expect(canEmbedMath('en-ueb-g1.ctb')).toBe(true);
    expect(canEmbedMath('en-ueb-g2.ctb')).toBe(true);
    expect(canEmbedMath('en-us-g2.ctb')).toBe(false);
  });

  it('marks only runs of letters as uncontracted, and only in Grade 2', () => {
    const linear = {
      text: 'x+sin y',
      typeform: new Array<number>(7).fill(LOUIS_NO_CONTRACT),
      endsInRawNumeric: false,
    };
    const N = LOUIS_NO_CONTRACT;
    expect(embedUebMath(linear, 'en-ueb-g2.ctb').typeform).toEqual([0, 0, N, N, N, 0, 0]);
    expect(embedUebMath(linear, 'en-ueb-g1.ctb').typeform).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it('turns Nemeth into cells and refuses anything else', () => {
    expect(embedNemeth('⠸⠩ ⠭ ⠸⠱')?.text).toBe('⠸⠩⠀⠭⠀⠸⠱');
    expect(embedNemeth('⠸⠩ §\n ⠸⠱')).toBeNull();
    expect(embedNemeth('')).toBeNull();
  });
});
