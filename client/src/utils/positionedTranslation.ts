/**
 * Position-aware liblouis translation of plain document text (no math, no
 * fences): splits on form feeds and newlines, applies paragraph indent
 * markers and `{b:…}` style emphasis, and records where each source character
 * landed in the braille so the editor can highlight the matching cells.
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

const SOFT_LINE_BREAK_CR = '\r';
const LEGACY_SOFT_LINE_LS = ' ';

/** Print line with no letters: Enter, spaces, or a leftover CR / soft break. */
function isBlankSourceLine(line: string): boolean {
  const { rest } = parseParagraphIndentPrefix(line);
  for (const ch of rest) {
    if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== ' ' && ch !== ' ') {
      return false;
    }
  }
  return true;
}

function translateLineWithTypeform(
  lou: PositionedLiblouis,
  line: string,
  table: string,
): TextWithPositions {
  const { indent, rest, markerLength } = parseParagraphIndentPrefix(line);
  const forTranslate = rest
    .replaceAll(SOFT_LINE_BREAK_CR, ' ')
    .replaceAll(LEGACY_SOFT_LINE_LS, ' ');
  if (!forTranslate) {
    return { output: '', outputPos: new Array<number>(line.length).fill(-1) };
  }

  const parsed = parseTypeformMarkup(forTranslate);
  const result = lou.translate(table, parsed.plain, parsed.typeform);
  const linePos = new Array<number>(line.length).fill(-1);
  const prefix = indent ? encodeParagraphIndentBrfPrefix(indent) : '';

  if (result && result.outputPos) {
    const n = Math.min(parsed.plainToSrc.length, result.outputPos.length);
    for (let i = 0; i < n; i++) {
      const srcInRest = parsed.plainToSrc[i];
      const src = srcInRest + markerLength;
      if (src >= 0 && src < line.length) {
        linePos[src] = result.outputPos[i] + prefix.length;
      }
    }
    return { output: prefix + result.output, outputPos: linePos };
  }

  const translated = lou.translateString(table, parsed.plain, false, parsed.typeform) || '';
  return { output: prefix + translated, outputPos: linePos };
}

function translateTextWithPositions(
  lou: PositionedLiblouis,
  text: string,
  table: string,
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
      const { output, outputPos: linePos } = translateLineWithTypeform(lou, line, table);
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

/** Translates plain document text, keeping `\n` and `\f` where the source has them. */
export function translateTextWithPositionsAndFormFeeds(
  lou: PositionedLiblouis,
  text: string,
  table: string,
): TextWithPositions {
  if (!text) return { output: '', outputPos: [] };
  if (!text.includes('\f')) return translateTextWithPositions(lou, text, table);

  const outputPos = new Array<number>(text.length).fill(-1);
  const parts = text.split('\f');
  const resultParts: string[] = [];
  let srcOffset = 0;
  let outOffset = 0;

  for (let pi = 0; pi < parts.length; pi++) {
    const { output, outputPos: partPos } = translateTextWithPositions(lou, parts[pi], table);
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
