/**
 * Position-aware liblouis translation of document text (no fences; math only
 * as placeholders, see MATH_PLACEHOLDER): splits on form feeds and newlines,
 * applies paragraph indent markers and `{b:…}` style emphasis, and records
 * where each source character landed in the braille so the editor can
 * highlight the matching cells.
 *
 * Takes the liblouis Easy API as a parameter so the worker and Node tests
 * (which load the same WASM) share one implementation.
 */
import { parseTypeformMarkup } from './typeformMarkup';
import {
  encodeParagraphIndentBrfPrefix,
  parseParagraphIndentPrefix,
} from './paragraphIndent';

/** The two Easy API calls this module needs (see public/wasm/easy-api.js). */
export interface PositionedLiblouis {
  translate(
    table: string,
    text: string,
    typeform?: number[],
  ): { output: string; outputPos: number[] } | null;
  translateString(
    table: string,
    text: string,
    backtranslate?: boolean,
    typeform?: number[],
  ): string | null;
}

/**
 * Braille plus, for each source character, the index of its first braille
 * cell in `output` (-1 when the character produced no cells of its own, such
 * as emphasis markup).
 */
export interface TextWithPositions {
  output: string;
  outputPos: number[];
}

/** Stands for one math expression in the text; replaced by its EmbeddedMath just before liblouis. */
export const MATH_PLACEHOLDER = '\uF8F0';

/** Math in a form the document's own text table translates (see utils/mathTextJoin). */
export interface EmbeddedMath {
  text: string;
  /** One liblouis typeform value per character of `text`. */
  typeform: number[];
  /** Ends in digits written as cells, so liblouis does not know numeric mode is on. */
  endsInRawNumeric: boolean;
  /** Finished cells (Nemeth), in which liblouis sees no letters or digits. */
  cellsOnly: boolean;
}

/** ⠰ grade 1 symbol indicator. */
const GRADE1_CELL = '\u2830';

/**
 * liblouis finds the direction of a straight `"` by looking for the nearest
 * letter or digit. It finds none in finished cells, so the result would depend
 * on unrelated words further along the line. A `"` that touches such math (or
 * is parted from it only by punctuation, as in `?"`) is written as “ before
 * and ” after, which are never ambiguous.
 */
function directQuotesAroundCells(plain: string, embeds: readonly (EmbeddedMath | undefined)[]): string {
  if (!plain.includes('"') || !embeds.some((e) => e?.cellsOnly)) return plain;
  const chars = plain.split('');
  const direct = (from: number, step: 1 | -1, quote: string) => {
    let i = from + step;
    while (i >= 0 && i < chars.length && !embeds[i] && /[^\s\p{L}\p{N}"]/u.test(chars[i])) i += step;
    if (chars[i] === '"') chars[i] = quote;
  };
  embeds.forEach((embed, i) => {
    if (!embed?.cellsOnly) return;
    direct(i, -1, '\u201C');
    direct(i, 1, '\u201D');
  });
  return chars.join('');
}

/**
 * Puts the next expressions from `math` in place of the placeholders in `plain`.
 * `index[i]` is where character `i` of `plain` starts in the expanded text.
 */
function expandMath(
  plain: string,
  typeform: number[],
  math: Iterator<EmbeddedMath>,
): { text: string; typeform: number[]; index: number[] } {
  const embeds = plain.split('').map((ch) => {
    const next = ch === MATH_PLACEHOLDER ? math.next() : undefined;
    return next && !next.done ? next.value : undefined;
  });
  const print = directQuotesAroundCells(plain, embeds);
  let text = '';
  const expanded: number[] = [];
  const index: number[] = [];
  let rawNumeric = false;
  for (let i = 0; i < plain.length; i++) {
    const embed = embeds[i];
    const piece = embed ? embed.text : print[i];
    if (rawNumeric && /^[a-j]/.test(piece)) {
      // A letter a–j after a number would read as a digit.
      text += GRADE1_CELL;
      expanded.push(typeform[i]);
    }
    index.push(text.length);
    text += piece;
    for (let k = 0; k < piece.length; k++) {
      // Emphasis around the math covers it, so one span stays one span.
      expanded.push(typeform[i] | (embed ? embed.typeform[k] : 0));
    }
    rawNumeric = embed ? embed.endsInRawNumeric : false;
  }
  return { text, typeform: expanded, index };
}

const SOFT_LINE_BREAK_CR = '\r';
const LEGACY_SOFT_LINE_LS = '\u2028';

/** Print line with no letters: Enter, spaces, or a leftover CR / soft break. */
function isBlankSourceLine(line: string): boolean {
  const { rest } = parseParagraphIndentPrefix(line);
  for (const ch of rest) {
    if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\u2028' && ch !== '\u00a0') {
      return false;
    }
  }
  return true;
}

function translateLineWithTypeform(
  lou: PositionedLiblouis,
  line: string,
  table: string,
  math: Iterator<EmbeddedMath>,
): TextWithPositions {
  const { indent, rest, markerLength } = parseParagraphIndentPrefix(line);
  const forTranslate = rest
    .replaceAll(SOFT_LINE_BREAK_CR, ' ')
    .replaceAll(LEGACY_SOFT_LINE_LS, ' ');
  if (!forTranslate) {
    return { output: '', outputPos: new Array<number>(line.length).fill(-1) };
  }

  const parsed = parseTypeformMarkup(forTranslate);
  const input = expandMath(parsed.plain, parsed.typeform, math);
  const result = lou.translate(table, input.text, input.typeform);
  const linePos = new Array<number>(line.length).fill(-1);
  const prefix = indent ? encodeParagraphIndentBrfPrefix(indent) : '';

  if (result && result.outputPos) {
    for (let i = 0; i < parsed.plainToSrc.length; i++) {
      const cell = result.outputPos[input.index[i]];
      if (cell === undefined) continue;
      const srcInRest = parsed.plainToSrc[i];
      const src = srcInRest + markerLength;
      if (src >= 0 && src < line.length) {
        linePos[src] = cell + prefix.length;
      }
    }
    return { output: prefix + result.output, outputPos: linePos };
  }

  const translated = lou.translateString(table, input.text, false, input.typeform) || '';
  return { output: prefix + translated, outputPos: linePos };
}

function translateTextWithPositions(
  lou: PositionedLiblouis,
  text: string,
  table: string,
  math: Iterator<EmbeddedMath>,
): TextWithPositions {
  if (!text) return { output: '', outputPos: [] };

  const outputPos = new Array<number>(text.length).fill(-1);
  const lines = text.split('\n');
  const resultLines: string[] = [];
  let srcOffset = 0;
  let outOffset = 0;

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];

    // A row of spaces, or a CR-only row from CRLF, is a blank line. Translating
    // it to a single space lets literary 3-5 wrapping delete the row.
    if (isBlankSourceLine(line)) {
      resultLines.push('');
    } else {
      const { output, outputPos: linePos } = translateLineWithTypeform(lou, line, table, math);
      resultLines.push(output);
      const len = Math.min(line.length, linePos.length);
      for (let i = 0; i < len; i++) {
        if (linePos[i] >= 0) {
          outputPos[srcOffset + i] = linePos[i] + outOffset;
        }
      }
      outOffset += output.length;
    }

    if (li < lines.length - 1) {
      outputPos[srcOffset + line.length] = outOffset;
      srcOffset += line.length + 1;
      outOffset += 1;
    } else {
      srcOffset += line.length;
    }
  }

  return { output: resultLines.join('\n'), outputPos };
}

/**
 * Translates document text, keeping `\n` and `\f` where the source has them.
 * `math` holds one entry per MATH_PLACEHOLDER in `text`, in order.
 */
export function translateTextWithPositionsAndFormFeeds(
  lou: PositionedLiblouis,
  text: string,
  table: string,
  math: readonly EmbeddedMath[] = [],
): TextWithPositions {
  if (!text) return { output: '', outputPos: [] };
  const queue = math[Symbol.iterator]();
  if (!text.includes('\f')) return translateTextWithPositions(lou, text, table, queue);

  const outputPos = new Array<number>(text.length).fill(-1);
  const parts = text.split('\f');
  const resultParts: string[] = [];
  let srcOffset = 0;
  let outOffset = 0;

  for (let pi = 0; pi < parts.length; pi++) {
    const { output, outputPos: partPos } = translateTextWithPositions(lou, parts[pi], table, queue);
    for (let i = 0; i < parts[pi].length; i++) {
      if (partPos[i] >= 0) {
        outputPos[srcOffset + i] = partPos[i] + outOffset;
      }
    }
    resultParts.push(output);

    if (pi < parts.length - 1) {
      outputPos[srcOffset + parts[pi].length] = outOffset + output.length;
      srcOffset += parts[pi].length + 1;
      outOffset += output.length + 1;
    } else {
      srcOffset += parts[pi].length;
      outOffset += output.length;
    }
  }

  return { output: resultParts.join('\f'), outputPos };
}
