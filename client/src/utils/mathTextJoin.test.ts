import { describe, expect, it } from 'vitest';
import {
  contextAfterMath,
  contextBeforeMath,
  joinDocumentPieces,
  translateTextWithContext,
  type TranslateText,
} from './mathTextJoin';

/** One braille "cell" per character, upper-cased so the test can tell them apart. */
const identity: TranslateText = (text) => ({
  output: text.toUpperCase(),
  outputPos: [...text].map((_, i) => i),
});

describe('contextAfterMath / contextBeforeMath', () => {
  it('uses a letter after Nemeth math and a digit before it', () => {
    expect(contextAfterMath('⠸⠩⠀⠼⠢⠀⠸⠱', 'nemeth')).toBe('x');
    expect(contextBeforeMath('⠸⠩⠀⠭⠀⠸⠱', 'nemeth')).toBe('1');
  });

  it('uses a digit after UEB math that ends in numeric mode', () => {
    expect(contextAfterMath('#e', 'ueb')).toBe('1');
    expect(contextAfterMath('#a/b', 'ueb')).toBe('1');
    expect(contextAfterMath('#a1jjj', 'ueb')).toBe('1');
    expect(contextAfterMath('⠼⠑', 'ueb')).toBe('1');
    expect(contextAfterMath(';x', 'ueb')).toBe('x');
    expect(contextAfterMath('"<#b1 #c">', 'ueb')).toBe('x');
  });

  it('uses a letter before UEB math that starts with a lowercase letter', () => {
    expect(contextBeforeMath(';x', 'ueb')).toBe('x');
    expect(contextBeforeMath('x9#b', 'ueb')).toBe('x');
    expect(contextBeforeMath('#b', 'ueb')).toBe('1');
    expect(contextBeforeMath(',x', 'ueb')).toBe('1');
  });
});

describe('translateTextWithContext', () => {
  it('cuts the stand-in back out and shifts positions', () => {
    expect(translateTextWithContext('; ok', 'x', '', identity)).toEqual({
      output: '; OK',
      outputPos: [0, 1, 2, 3],
    });
    expect(translateTextWithContext('ab', 'x', '1', identity)).toEqual({
      output: 'AB',
      outputPos: [0, 1],
    });
  });

  it('falls back to the text alone when the stand-in merges with the text', () => {
    // A contraction spanning "x" and ";" maps both to the same cell.
    const merging: TranslateText = (text) =>
      text.startsWith('x;')
        ? { output: '@' + text.slice(2), outputPos: [0, 0, ...[...text.slice(2)].map((_, i) => i + 1)] }
        : { output: 'alone:' + text, outputPos: [...text].map((_, i) => i + 6) };
    expect(translateTextWithContext('; ok', 'x', '', merging).output).toBe('alone:; ok');
  });

  it('falls back when nothing in the text has a position', () => {
    const blank: TranslateText = (text) => ({
      output: text,
      outputPos: text.startsWith('x') ? [0, -1, -1] : [-1, -1],
    });
    expect(translateTextWithContext('{}', 'x', '', blank)).toEqual({ output: '{}', outputPos: [-1, -1] });
  });
});

describe('joinDocumentPieces', () => {
  it('passes context only to text that touches math', () => {
    const seen: string[] = [];
    const spy: TranslateText = (text) => {
      seen.push(text);
      return identity(text);
    };
    joinDocumentPieces(
      [
        { kind: 'text', source: 'a ' },
        { kind: 'math', source: '\\(x\\)', braille: ';x' },
        { kind: 'text', source: '; b' },
        { kind: 'block', source: ':::graphic\n:::', braille: '\n\u0001\n' },
        { kind: 'text', source: 'c' },
        { kind: 'math', source: '\\(5\\)', braille: '#e' },
        { kind: 'text', source: 'd' },
      ],
      spy,
      'ueb',
    );
    expect(seen).toEqual(['a ', 'x; b', 'c1', '1d']);
  });

  it('maps positions across text, math and blocks', () => {
    const { result, outputPos } = joinDocumentPieces(
      [
        { kind: 'text', source: 'if ' },
        { kind: 'math', source: '\\(x\\)', braille: ';x' },
        { kind: 'text', source: ';' },
      ],
      identity,
      'ueb',
    );
    expect(result).toBe('IF ;x;');
    expect(outputPos).toEqual([0, 1, 2, 3, 3, 3, 4, 4, 5]);
  });
});
