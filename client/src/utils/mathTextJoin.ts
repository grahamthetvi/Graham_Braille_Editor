/**
 * Translates a document split into text, math and fenced blocks into one
 * braille string plus a source → braille position map.
 *
 * Math goes through liblouis in the same call as the text around it
 * ──────────────────────────────────────────────────────────────────
 * Punctuation, quotes, wordsigns and capitals next to math depend on what they
 * touch. Translated on its own, the `; ok.` in `If \(x\); ok.` looks like the
 * start of a line, so liblouis reads the `;` as standing alone (a lone ⠆ is
 * "be") and adds a grade 1 indicator: ⠰⠆. So with a UEB text table, each line
 * is one liblouis call with the math in place:
 *
 * - UEB math as its linear form (utils/uebMath.ts), which `en-ueb-g1/g2`
 *   translate themselves. `If \(x\); ok.` is then simply `If x; ok.`
 * - Nemeth as finished Unicode braille cells, which those tables pass through.
 *
 * What the braille looks like where text meets math is liblouis's decision
 * (as in BrailleBlaster); do not add special cases to override it. The two
 * adjustments in positionedTranslation.ts only supply what liblouis cannot see
 * in finished cells: numeric mode after a simple fraction, and quote direction
 * around Nemeth.
 */
import { asciiToUnicodeBraille, unicodeBrailleToAscii } from './braille';
import {
  MATH_PLACEHOLDER,
  type EmbeddedMath,
  type TextWithPositions,
} from './positionedTranslation';
import type { UebMathLinear } from './uebMath';

export type DocumentPiece =
  /** Print text, translated by `translateText`. */
  | { kind: 'text'; source: string }
  /** Math that liblouis translates together with the text around it. */
  | { kind: 'math'; source: string; embed: EmbeddedMath }
  /** Finished braille that liblouis must not see: fenced blocks, math errors, math in a non-UEB document. */
  | { kind: 'braille'; source: string; braille: string };

/** Translates text holding one MATH_PLACEHOLDER per entry of `math`, in order. */
export type TranslateText = (text: string, math: readonly EmbeddedMath[]) => TextWithPositions;

/**
 * Text tables that define the en-ueb-math.ctb characters and pass Unicode
 * braille through. Any other table could silently drop embedded math.
 */
export function canEmbedMath(textTable: string): boolean {
  return textTable === 'en-ueb-g1.ctb' || textTable === 'en-ueb-g2.ctb';
}

/**
 * UEB math for the document's own line. Only runs of two or more letters (`sin`,
 * `xy`) need marking "do not contract", and only in Grade 2. Marking a lone `x`
 * as well makes liblouis treat it as separate from the text it touches: `"x"`
 * loses its closing ⠴ and `x,y` the ⠰ that keeps ⠂ from reading as "ea".
 */
export function embedUebMath(linear: UebMathLinear, textTable: string): EmbeddedMath {
  const typeform = new Array<number>(linear.text.length).fill(0);
  if (textTable !== 'en-ueb-g1.ctb') {
    for (const run of linear.text.matchAll(/[A-Za-z]{2,}/g)) {
      for (let i = run.index; i < run.index + run[0].length; i++) typeform[i] = linear.typeform[i];
    }
  }
  return { text: linear.text, typeform, endsInRawNumeric: linear.endsInRawNumeric, cellsOnly: false };
}

/** Finished Nemeth (with its ⠸⠩ … ⠸⠱) as braille cells, or null if it holds anything else. */
export function embedNemeth(braille: string): EmbeddedMath | null {
  const cells = asciiToUnicodeBraille(unicodeBrailleToAscii(braille)).replaceAll(' ', '\u2800');
  if (!/^[\u2800-\u283F]+$/.test(cells)) return null;
  return {
    text: cells,
    typeform: new Array<number>(cells.length).fill(0),
    endsInRawNumeric: false,
    cellsOnly: true,
  };
}

/**
 * Translates the pieces and concatenates them. `outputPos[i]` is the index in
 * `result` of the braille for source character `i` of the pieces joined
 * together (-1 for none); math and blocks are mapped proportionally across
 * their braille. The result keeps whatever mix of Unicode and ASCII braille
 * the pieces had.
 */
export function joinDocumentPieces(
  pieces: readonly DocumentPiece[],
  translateText: TranslateText,
): { result: string; outputPos: number[] } {
  const totalLength = pieces.reduce((n, p) => n + p.source.length, 0);
  const outputPos = new Array<number>(totalLength).fill(-1);
  let result = '';
  let srcOffset = 0;

  const spread = (srcStart: number, len: number, start: number, cells: number) => {
    for (let i = 0; i < len; i++) outputPos[srcStart + i] = start + Math.floor((i * cells) / len);
  };

  /** Text and embedded math up to the next finished-braille piece. */
  let run: Exclude<DocumentPiece, { kind: 'braille' }>[] = [];
  const flush = () => {
    if (!run.length) return;
    const math: EmbeddedMath[] = [];
    let text = '';
    for (const piece of run) {
      if (piece.kind === 'math') {
        math.push(piece.embed);
        text += MATH_PLACEHOLDER;
      } else {
        // A placeholder typed in the document would be taken for math.
        text += piece.source.replaceAll(MATH_PLACEHOLDER, '\uFFFD');
      }
    }

    const { output, outputPos: pos } = translateText(text, math);
    let at = 0;
    for (const piece of run) {
      const len = piece.source.length;
      if (piece.kind === 'math') {
        const start = pos[at];
        if (start >= 0) {
          let next = at + 1;
          while (next < pos.length && pos[next] < 0) next++;
          const end = next < pos.length ? pos[next] : output.length;
          spread(srcOffset, len, result.length + start, Math.max(1, end - start));
        }
        at += 1;
      } else {
        for (let i = 0; i < len; i++) {
          if (pos[at + i] >= 0) outputPos[srcOffset + i] = result.length + pos[at + i];
        }
        at += len;
      }
      srcOffset += len;
    }
    result += output;
    run = [];
  };

  for (const piece of pieces) {
    if (piece.kind === 'braille') {
      flush();
      spread(srcOffset, piece.source.length, result.length, piece.braille.length);
      result += piece.braille;
      srcOffset += piece.source.length;
    } else if (piece.source) {
      run.push(piece);
    }
  }
  flush();

  return { result, outputPos };
}
