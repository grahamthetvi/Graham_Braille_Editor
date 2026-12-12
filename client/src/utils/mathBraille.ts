/**
 * Math braille path (forward + Nemeth back-translate).
 *
 * Forward math starts as LaTeX → KaTeX MathML, then splits by code:
 *  - Nemeth: Speech Rule Engine (`modality: 'braille'`), wrapped in UEB
 *    Nemeth passage indicators for literary context.
 *  - UEB: `utils/uebMath.ts` turns the MathML into liblouis's "common linear
 *    format" (the private-use markers of `en-ueb-math.ctb`), translated by the
 *    document's UEB table. SRE 5 has no UEB braille rules; its "UEB" path ran
 *    English *speech* rules and produced text like `plusplusx212`.
 *
 * `nemeth.ctb` is used only to back-translate SRE Nemeth passages that were
 * wrapped with UEB Nemeth indicators. See MATH_STRATEGY.md.
 */

import {
  NEMETH_INDICATOR_PAD,
  UEB_NEMETH_CLOSE,
  UEB_NEMETH_OPEN,
} from './braille';

export type MathCode = 'nemeth' | 'ueb';

export type MathForwardEngine = 'sre' | 'liblouis';

/** Forward math engine for a code. Never route Nemeth $$…$$ through lou_translate. */
export function mathForwardEngine(mathCode: MathCode): MathForwardEngine {
  switch (mathCode) {
    case 'nemeth':
      return 'sre';
    case 'ueb':
      return 'liblouis';
    default: {
      const _exhaustive: never = mathCode;
      return _exhaustive;
    }
  }
}

/** Liblouis table for Nemeth *body* back-translation (matches tableRegistry). */
export const NEMETH_BACK_TRANSLATE_TABLE = 'nemeth.ctb';

/** Speech Rule Engine setup for Nemeth braille (the only code SRE produces). */
export const SRE_NEMETH_SETUP = { domain: 'nemeth', modality: 'braille', locale: 'nemeth' } as const;

export function isMathCode(value: string): value is MathCode {
  return value === 'nemeth' || value === 'ueb';
}

/**
 * Wrap SRE Nemeth output in UEB Nemeth passage indicators so literary tables
 * can surround it. UEB math (from liblouis) is already literary-context UEB.
 */
export function wrapMathBrailleForLiteraryContext(braille: string, mathCode: MathCode): string {
  switch (mathCode) {
    case 'ueb':
      return braille;
    case 'nemeth':
      if (!braille) return braille;
      if (braille.startsWith('[Math Error:')) return braille;
      return (
        UEB_NEMETH_OPEN +
        NEMETH_INDICATOR_PAD +
        braille +
        NEMETH_INDICATOR_PAD +
        UEB_NEMETH_CLOSE
      );
    default: {
      const _exhaustive: never = mathCode;
      return _exhaustive;
    }
  }
}
