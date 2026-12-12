/**
 * Joins translated document pieces (plain text, inline/display math, fenced
 * blocks) into one braille string plus a source → braille position map.
 *
 * Why text next to math needs context
 * ────────────────────────────────────
 * Text and math are translated by separate liblouis calls. Text that touches
 * math with no space, such as `; ok.` in `If \(x\); ok.`, would otherwise be
 * translated as if it started a line, so liblouis treats the `;` as standing
 * alone (a lone ⠆ reads as "be") and adds a grade 1 indicator: ⠰⠆. The same
 * thing turns a closing `"` after math into an opening ⠦, and the mirror case
 * (`He said "\(x\)`, `can\(x\)`) gets a closing ⠴ or the wordsign ⠉.
 *
 * So text that touches math is translated with a one-character stand-in for
 * the math on that side (see contextAfterMath / contextBeforeMath), and the
 * stand-in's braille is then cut back out using liblouis's outputPos. For UEB math this gives the same braille as the plain text
 * `If x; ok.`; after the Nemeth terminator ⠸⠱ the punctuation is likewise
 * written without a grade 1 indicator (⠸⠱⠆).
 */
import { unicodeBrailleToAscii } from './braille';
import type { MathCode } from './mathBraille';
import type { TextWithPositions } from './positionedTranslation';

export type DocumentPiece =
  /** Print text, translated by `translateText` when joined. */
  | { kind: 'text'; source: string }
  /** `$$…$$` or `\(…\)`, already translated (Unicode or ASCII braille). */
  | { kind: 'math'; source: string; braille: string }
  /** A fenced block (graphic, chart, table, jumbo), already rendered. */
  | { kind: 'block'; source: string; braille: string };

export type TranslateText = (text: string) => TextWithPositions;

/** Stand-in for a letter: after Nemeth math and most UEB math. */
const LETTER_CONTEXT = 'x';
/** Stand-in for a number: after UEB math ending in numeric mode, and before math. */
const DIGIT_CONTEXT = '1';

/**
 * UEB math braille ending in numeric mode: ⠼ followed only by digits a–j,
 * the decimal point ⠲, the comma ⠂ and the simple-fraction line ⠌. A letter
 * a–j after it then needs ⠰ (`\(5\)b` → ⠼⠑⠰⠃), as in plain `5b`.
 */
const ENDS_IN_NUMERIC_MODE = /#[a-j14/]*[a-j]$/i;

/** Text that liblouis should read as coming right after this math. */
export function contextAfterMath(mathBraille: string, mathCode: MathCode): string {
  if (mathCode !== 'ueb') return LETTER_CONTEXT;
  return ENDS_IN_NUMERIC_MODE.test(unicodeBrailleToAscii(mathBraille))
    ? DIGIT_CONTEXT
    : LETTER_CONTEXT;
}

/**
 * Text that liblouis should read as coming right before this math.
 *
 * A digit is the neutral choice: like any symbol it keeps the preceding word
 * from standing alone (`can\(x\)` spells c-a-n, not the wordsign ⠉) and makes a
 * `"` before it an opening quote, but it does not end a capitals word, which
 * the Nemeth opening indicator ⠸⠩ or a UEB number already does. Only UEB math
 * that starts with a lowercase letter uses `x`, so `ABC\(x\)` gets the
 * capitals terminator ⠠⠄ exactly as plain `ABCx` does.
 */
export function contextBeforeMath(mathBraille: string, mathCode: MathCode): string {
  if (mathCode !== 'ueb') return DIGIT_CONTEXT;
  return /^;*[a-z]/.test(unicodeBrailleToAscii(mathBraille)) ? LETTER_CONTEXT : DIGIT_CONTEXT;
}

function touchesAtStart(text: string): boolean {
  return text.length > 0 && !/\s/.test(text[0]);
}

function touchesAtEnd(text: string): boolean {
  return text.length > 0 && !/\s/.test(text[text.length - 1]);
}

/**
 * Translates `text` as if `before` came directly before it and `after`
 * directly after it, returning only the braille for `text`. Falls back to
 * translating `text` alone when liblouis's output cannot be split cleanly
 * (for example, a contraction spanning the stand-in and the text).
 */
export function translateTextWithContext(
  text: string,
  before: string,
  after: string,
  translateText: TranslateText,
): TextWithPositions {
  if (!text || (!before && !after)) return translateText(text);

  const full = translateText(before + text + after);
  const lo = before.length;
  const hi = lo + text.length;
  const pos = full.outputPos;
  const fallback = () => translateText(text);

  let firstTextCell = Infinity;
  let lastTextCell = -1;
  for (let i = lo; i < hi; i++) {
    if (pos[i] >= 0) {
      firstTextCell = Math.min(firstTextCell, pos[i]);
      lastTextCell = Math.max(lastTextCell, pos[i]);
    }
  }

  let start = 0;
  if (before) {
    if (firstTextCell === Infinity) return fallback();
    for (let i = 0; i < lo; i++) {
      if (pos[i] >= firstTextCell) return fallback();
    }
    start = firstTextCell;
  }

  let end = full.output.length;
  if (after) {
    end = pos[hi] ?? -1;
    if (end < start || lastTextCell >= end) return fallback();
    for (let i = hi + 1; i < pos.length; i++) {
      if (pos[i] >= 0 && pos[i] < end) return fallback();
    }
  }

  const outputPos = new Array<number>(text.length).fill(-1);
  for (let i = 0; i < text.length; i++) {
    const p = pos[lo + i];
    if (p >= 0) outputPos[i] = p - start;
  }
  return { output: full.output.slice(start, end), outputPos };
}

/**
 * Translates the text pieces (with math context where they touch math) and
 * concatenates everything. `outputPos[i]` is the index in `result` of the
 * braille for source character `i` of the pieces joined together; math and
 * block pieces are mapped proportionally across their braille. The result
 * keeps whatever mix of Unicode and ASCII braille the pieces had.
 */
export function joinDocumentPieces(
  pieces: readonly DocumentPiece[],
  translateText: TranslateText,
  mathCode: MathCode,
): { result: string; outputPos: number[] } {
  const totalLength = pieces.reduce((n, p) => n + p.source.length, 0);
  const outputPos = new Array<number>(totalLength).fill(-1);
  let result = '';
  let srcOffset = 0;

  for (let k = 0; k < pieces.length; k++) {
    const piece = pieces[k];
    const len = piece.source.length;

    if (piece.kind === 'text') {
      if (len) {
        const prev = pieces[k - 1];
        const next = pieces[k + 1];
        const before =
          prev?.kind === 'math' && prev.braille && touchesAtStart(piece.source)
            ? contextAfterMath(prev.braille, mathCode)
            : '';
        const after =
          next?.kind === 'math' && next.braille && touchesAtEnd(piece.source)
            ? contextBeforeMath(next.braille, mathCode)
            : '';
        const seg = translateTextWithContext(piece.source, before, after, translateText);
        for (let i = 0; i < len; i++) {
          if (seg.outputPos[i] >= 0) outputPos[srcOffset + i] = seg.outputPos[i] + result.length;
        }
        result += seg.output;
      }
    } else {
      for (let i = 0; i < len; i++) {
        outputPos[srcOffset + i] = result.length + Math.floor((i * piece.braille.length) / len);
      }
      result += piece.braille;
    }

    srcOffset += len;
  }

  return { result, outputPos };
}
