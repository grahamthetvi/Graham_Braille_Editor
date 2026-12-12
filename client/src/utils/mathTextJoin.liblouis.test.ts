/**
 * Text that touches inline math, through the real liblouis WASM (and Speech
 * Rule Engine for Nemeth), joined the way braille.worker.ts joins it.
 *
 * Regression: the text after math was translated on its own, so in Grade 2
 * `If \(x\); ok.` gave ⠰⠭⠰⠆ (a lone ⠆ reads as "be"), and quotes around math
 * came out backwards.
 */
import { describe, expect, it, beforeAll } from 'vitest';
import katex from 'katex';
// @ts-expect-error - no types available for speech-rule-engine
import * as sreModule from 'speech-rule-engine';
import { loadLiblouisForNode, type NodeLiblouis } from './liblouisNode.testHelper';
import { translateTextWithPositionsAndFormFeeds } from './positionedTranslation';
import { joinDocumentPieces, type DocumentPiece } from './mathTextJoin';
import { mathmlToUebLinear, uebMathTableFor } from './uebMath';
import { SRE_NEMETH_SETUP, wrapMathBrailleForLiteraryContext, type MathCode } from './mathBraille';
import { unicodeBrailleToAscii } from './braille';
import { documentChunkRegex } from './blockFences';

const sre = (sreModule as { default?: typeof sreModule }).default ?? sreModule;

let lou: NodeLiblouis;

beforeAll(async () => {
  lou = await loadLiblouisForNode();
  await sre.setupEngine({ ...SRE_NEMETH_SETUP });
}, 60_000);

const G1 = 'en-ueb-g1.ctb';
const G2 = 'en-ueb-g2.ctb';

/** Same math pipeline as the worker's translateMath. */
function translateMath(latex: string, mathCode: MathCode, table: string): string {
  const mathml = katex.renderToString(latex, { output: 'mathml', throwOnError: false });
  if (mathCode === 'ueb') {
    const linear = mathmlToUebLinear(mathml);
    if (!linear) throw new Error(`no MathML for ${latex}`);
    return lou.translateString(uebMathTableFor(table), linear.text, false, linear.typeform) ?? '';
  }
  const inner = mathml.match(/<math[^>]*>([\s\S]*?)<\/math>/i);
  if (!inner) throw new Error(`no MathML for ${latex}`);
  return wrapMathBrailleForLiteraryContext(sre.toSpeech(`<math>${inner[1]}</math>`), 'nemeth');
}

function pieces(text: string, mathCode: MathCode, table: string): DocumentPiece[] {
  const re = documentChunkRegex();
  const out: DocumentPiece[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ kind: 'text', source: text.slice(last, m.index) });
    out.push({ kind: 'math', source: m[0], braille: translateMath(m[2] ?? m[4], mathCode, table) });
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ kind: 'text', source: text.slice(last) });
  return out;
}

function translateDoc(text: string, mathCode: MathCode, table: string) {
  const { result, outputPos } = joinDocumentPieces(
    pieces(text, mathCode, table),
    (s) => translateTextWithPositionsAndFormFeeds(lou, s, table),
    mathCode,
  );
  return { brf: unicodeBrailleToAscii(result), outputPos };
}

const brf = (text: string, mathCode: MathCode, table: string) => translateDoc(text, mathCode, table).brf;

/** Plain text with each `\(…\)` replaced by its LaTeX, e.g. `If x; ok.` */
const plain = (text: string) => text.replace(/\\\((.*?)\\\)/g, '$1');

// ASCII BRF: ; = ⠰ (grade 1 indicator), 2 = ⠆, 3 = ⠒, 4 = ⠲, 1 = ⠂, 6 = ⠖,
// 8 = ⠦ (? or opening "), 0 = ⠴ (closing "), "> = ⠐⠜, ' = ⠄, ,8 / ,0 = ⠠⠦ / ⠠⠴,
// _% X _: = Nemeth opening ⠸⠩, x, terminator ⠸⠱.
/** [mark, document, UEB math G2, UEB math G1, Nemeth G2, Nemeth G1] */
const PUNCTUATION: Array<[string, string, string, string, string, string]> = [
  [';', String.raw`If \(x\); ok.`, ',if ;x2 ok4', ',if x2 ok4', ',if _% X _:2 ok4', ',if _% X _:2 ok4'],
  [':', String.raw`If \(x\): ok.`, ',if ;x3 ok4', ',if x3 ok4', ',if _% X _:3 ok4', ',if _% X _:3 ok4'],
  ['.', String.raw`If \(x\). Ok.`, ',if ;x4 ,ok4', ',if x4 ,ok4', ',if _% X _:4 ,ok4', ',if _% X _:4 ,ok4'],
  [',', String.raw`If \(x\), ok.`, ',if ;x1 ok4', ',if x1 ok4', ',if _% X _:1 ok4', ',if _% X _:1 ok4'],
  ['!', String.raw`If \(x\)! Ok.`, ',if ;x6 ,ok4', ',if x6 ,ok4', ',if _% X _:6 ,ok4', ',if _% X _:6 ,ok4'],
  ['?', String.raw`If \(x\)? Ok.`, ',if ;x8 ,ok4', ',if x8 ,ok4', ',if _% X _:8 ,ok4', ',if _% X _:8 ,ok4'],
  [')', String.raw`(If \(x\)) ok.`, '"<,if ;x"> ok4', '"<,if x"> ok4', '"<,if _% X _:"> ok4', '"<,if _% X _:"> ok4'],
  ['"', String.raw`He said "\(x\)" ok.`, ',he sd 8;x0 ok4', ',he said 8x0 ok4', ',he sd 8_% X _:0 ok4', ',he said 8_% X _:0 ok4'],
  ['“ ”', String.raw`He said “\(x\)” ok.`, ',he sd 8;x0 ok4', ',he said 8x0 ok4', ',he sd 8_% X _:0 ok4', ',he said 8_% X _:0 ok4'],
  ["'", String.raw`He said '\(x\)' ok.`, ",he sd ';x' ok4", ",he said 'x' ok4", ",he sd '_% X _:' ok4", ",he said '_% X _:' ok4"],
  ['‘ ’', String.raw`He said ‘\(x\)’ ok.`, ',he sd ,8;x,0 ok4', ',he said ,8x,0 ok4', ',he sd ,8_% X _:,0 ok4', ',he said ,8_% X _:,0 ok4'],
  ['?"', String.raw`Is it \(x\)?" Ok.`, ',is x ;x80 ,ok4', ',is it x80 ,ok4', ',is x _% X _:80 ,ok4', ',is it _% X _:80 ,ok4'],
  ['). ', String.raw`If \(x\)). Ok.`, ',if ;x">4 ,ok4', ',if x">4 ,ok4', ',if _% X _:">4 ,ok4', ',if _% X _:">4 ,ok4'],
];

describe('punctuation directly after inline math', () => {
  for (const [mark, doc, uebG2, uebG1, nemG2, nemG1] of PUNCTUATION) {
    it(`${mark}  ${doc}`, () => {
      expect(brf(doc, 'ueb', G2)).toBe(uebG2);
      expect(brf(doc, 'ueb', G1)).toBe(uebG1);
      expect(brf(doc, 'nemeth', G2)).toBe(nemG2);
      expect(brf(doc, 'nemeth', G1)).toBe(nemG1);
    });

    it(`${mark}  UEB math matches the plain text ${plain(doc)}`, () => {
      for (const table of [G1, G2]) {
        expect(brf(doc, 'ueb', table)).toBe(brf(plain(doc), 'ueb', table));
      }
    });
  }

  it('has no grade 1 indicator before punctuation after the Nemeth terminator', () => {
    for (const [, doc] of PUNCTUATION) {
      for (const table of [G1, G2]) {
        expect(brf(doc, 'nemeth', table)).not.toContain('_:;');
      }
    }
  });

  it('fixes punctuation after every math in a sentence, not only the last', () => {
    const doc = String.raw`Let \(x\), \(y\); ok.`;
    expect(brf(doc, 'ueb', G2)).toBe(',let ;x1 ;y2 ok4');
    expect(brf(doc, 'nemeth', G2)).toBe(',let _% X _:1 _% Y _:2 ok4');
  });

  it('works after display math too', () => {
    expect(brf('$$x$$;', 'ueb', G2)).toBe(';x2');
    expect(brf('$$x$$;', 'nemeth', G2)).toBe('_% X _:2');
  });

  it('keeps emphasis on punctuation after math', () => {
    expect(brf(String.raw`If \(x\){b:;} ok.`, 'ueb', G2)).toBe(',if ;x~22 ok4');
  });
});

describe('letters directly after inline math', () => {
  it('no longer treats a following letter as standing alone', () => {
    expect(brf(String.raw`the \(x\)s ok`, 'ueb', G2)).toBe('! ;xs ok');
    expect(brf(String.raw`the \(x\)'s ok`, 'ueb', G2)).toBe("! ;x's ok");
    expect(brf(String.raw`the \(x\)'s ok`, 'nemeth', G2)).toBe("! _% X _:'s ok");
  });

  it('keeps ⠰ before a–j after UEB math that ends in a number', () => {
    // Without ⠰, ⠼⠑⠃ would read as 52.
    expect(brf(String.raw`If \(5\)b ok`, 'ueb', G2)).toBe(',if #e;b ok');
    expect(brf(String.raw`If \(5\)b ok`, 'ueb', G1)).toBe(',if #e;b ok');
    expect(brf(String.raw`\(\frac{1}{2}\)b`, 'ueb', G2)).toBe('#a/b;b');
    expect(brf(String.raw`If \(5\); ok.`, 'ueb', G2)).toBe(',if #e2 ok4');
  });

  it('does not add ⠰ to a letter after the Nemeth terminator', () => {
    expect(brf(String.raw`If \(5\)b ok`, 'nemeth', G2)).toBe(',if _% #5 _:b ok');
  });
});

describe('text running directly into math (mirror case)', () => {
  it('spells out a word that does not stand alone instead of using its wordsign', () => {
    expect(brf(String.raw`can\(x\) ok`, 'ueb', G2)).toBe('can;x ok');
    expect(brf(String.raw`can\(x\) ok`, 'nemeth', G2)).toBe('can_% X _: ok');
    expect(brf(String.raw`can \(x\) ok`, 'ueb', G2)).toBe('c ;x ok');
  });

  it('keeps contractions that are allowed inside a word', () => {
    expect(brf(String.raw`word\(x\) ok`, 'ueb', G2)).toBe('~w;x ok');
  });

  it('uses an opening quote before math', () => {
    expect(brf(String.raw`He said "\(2\)`, 'ueb', G2)).toBe(',he sd 8#b');
    expect(brf(String.raw`He said "\(x\)`, 'nemeth', G2)).toBe(',he sd 8_% X _:');
  });

  it('adds the capitals terminator only where plain text would', () => {
    expect(brf(String.raw`ABC\(x\) ok`, 'ueb', G2)).toBe(",,abc,';x ok");
    expect(brf(String.raw`ABC\(2\) ok`, 'ueb', G2)).toBe(',,abc#b ok');
    expect(brf(String.raw`ABC\(x\) ok`, 'nemeth', G2)).toBe(',,abc_% X _: ok');
  });

  it('leaves text separated from math by a space or line break alone', () => {
    expect(brf(String.raw`If \(x\) ; ok`, 'ueb', G2)).toBe(',if ;x ;2 ok');
    expect(brf('If \\(x\\)\n; ok', 'ueb', G2)).toBe(',if ;x\n;2 ok');
  });
});

describe('highlight positions next to math', () => {
  it('maps each source character to its own braille cell', () => {
    const doc = String.raw`If \(x\); ok.`;
    const { brf: out, outputPos } = translateDoc(doc, 'ueb', G2);
    expect(out).toBe(',if ;x2 ok4');
    const semi = doc.indexOf(';');
    expect(out[outputPos[semi]]).toBe('2');
    expect(out.slice(outputPos[semi + 2], outputPos[semi + 2] + 2)).toBe('ok');
    expect(out[outputPos[doc.length - 1]]).toBe('4');
  });

  it('maps text after Nemeth math past the terminator', () => {
    const doc = String.raw`If \(x\); ok.`;
    const { brf: out, outputPos } = translateDoc(doc, 'nemeth', G2);
    const semi = doc.indexOf(';');
    expect(out[outputPos[semi]]).toBe('2');
    expect(out[outputPos[semi - 1]]).not.toBe('2');
  });

  it('maps the mirror case and keeps positions in order', () => {
    const doc = String.raw`He said "\(x\)" ok.`;
    for (const code of ['ueb', 'nemeth'] as MathCode[]) {
      const { brf: out, outputPos } = translateDoc(doc, code, G2);
      expect(out[outputPos[doc.indexOf('"')]]).toBe('8');
      expect(out[outputPos[doc.lastIndexOf('"')]]).toBe('0');
      const mapped = outputPos.filter((p) => p >= 0);
      expect(mapped).toEqual([...mapped].sort((a, b) => a - b));
      expect(Math.max(...mapped)).toBeLessThan(out.length);
    }
  });
});
