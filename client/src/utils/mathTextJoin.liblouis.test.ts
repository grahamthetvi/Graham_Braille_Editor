/**
 * Text that touches inline math, through the real liblouis WASM (and Speech
 * Rule Engine for Nemeth), joined the way braille.worker.ts joins it. The
 * expected braille is liblouis's own choice for the whole line; the TVI ruling
 * is to follow it (as BrailleBlaster does) rather than special-case marks.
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
import {
  canEmbedMath,
  embedNemeth,
  embedUebMath,
  joinDocumentPieces,
  type DocumentPiece,
} from './mathTextJoin';
import { mathmlToUebLinear, uebMathTableFor } from './uebMath';
import { SRE_NEMETH_SETUP, wrapMathBrailleForLiteraryContext, type MathCode } from './mathBraille';
import { asciiToUnicodeBraille, unicodeBrailleToAscii } from './braille';
import { documentChunkRegex } from './blockFences';

const sre = (sreModule as { default?: typeof sreModule }).default ?? sreModule;

let lou: NodeLiblouis;

beforeAll(async () => {
  lou = await loadLiblouisForNode();
  await sre.setupEngine({ ...SRE_NEMETH_SETUP });
}, 60_000);

const G1 = 'en-ueb-g1.ctb';
const G2 = 'en-ueb-g2.ctb';

const mathml = (latex: string) => katex.renderToString(latex, { output: 'mathml', throwOnError: false });

function nemeth(latex: string): string {
  const inner = mathml(latex).match(/<math[^>]*>([\s\S]*?)<\/math>/i);
  if (!inner) throw new Error(`no MathML for ${latex}`);
  return wrapMathBrailleForLiteraryContext(sre.toSpeech(`<math>${inner[1]}</math>`), 'nemeth');
}

/** Same choices as the worker's mathPiece. */
function mathPiece(source: string, latex: string, mathCode: MathCode, table: string): DocumentPiece {
  if (mathCode === 'nemeth') {
    const braille = nemeth(latex);
    const embed = canEmbedMath(table) ? embedNemeth(braille) : null;
    return embed ? { kind: 'math', source, embed } : { kind: 'braille', source, braille };
  }
  const linear = mathmlToUebLinear(mathml(latex));
  if (!linear) throw new Error(`no MathML for ${latex}`);
  if (canEmbedMath(table)) return { kind: 'math', source, embed: embedUebMath(linear, table) };
  const braille = lou.translateString(uebMathTableFor(table), linear.text, false, linear.typeform) ?? '';
  return { kind: 'braille', source, braille };
}

function translateDoc(text: string, mathCode: MathCode, table: string) {
  const re = documentChunkRegex();
  const pieces: DocumentPiece[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) pieces.push({ kind: 'text', source: text.slice(last, m.index) });
    pieces.push(mathPiece(m[0], m[2] ?? m[4], mathCode, table));
    last = re.lastIndex;
  }
  if (last < text.length) pieces.push({ kind: 'text', source: text.slice(last) });
  const { result, outputPos } = joinDocumentPieces(pieces, (s, math) =>
    translateTextWithPositionsAndFormFeeds(lou, s, table, math),
  );
  return { brf: unicodeBrailleToAscii(result), outputPos };
}

const brf = (text: string, mathCode: MathCode, table: string) => translateDoc(text, mathCode, table).brf;

/** Plain text with each `\(…\)` replaced by its LaTeX, e.g. `If x; ok.` */
const plain = (text: string) => text.replace(/\\\((.*?)\\\)/g, '$1');

// ASCII BRF: ; = ⠰ (grade 1 indicator), 2 = ⠆, 3 = ⠒, 4 = ⠲, 1 = ⠂, 6 = ⠖,
// 8 = ⠦ (? or opening "), 0 = ⠴ (closing "), "> = ⠐⠜, ' = ⠄, ,8 / ,0 = ⠠⠦ / ⠠⠴,
// _% x _: = Nemeth opening ⠸⠩, x, terminator ⠸⠱.
/** [mark, document, UEB math G2, UEB math G1, Nemeth G2, Nemeth G1] */
const PUNCTUATION: Array<[string, string, string, string, string, string]> = [
  [';', String.raw`If \(x\); ok.`, ',if ;x2 ok4', ',if x2 ok4', ',if _% x _:2 ok4', ',if _% x _:2 ok4'],
  [':', String.raw`If \(x\): ok.`, ',if ;x3 ok4', ',if x3 ok4', ',if _% x _:3 ok4', ',if _% x _:3 ok4'],
  ['.', String.raw`If \(x\). Ok.`, ',if ;x4 ,ok4', ',if x4 ,ok4', ',if _% x _:4 ,ok4', ',if _% x _:4 ,ok4'],
  [',', String.raw`If \(x\), ok.`, ',if ;x1 ok4', ',if x1 ok4', ',if _% x _:1 ok4', ',if _% x _:1 ok4'],
  ['!', String.raw`If \(x\)! Ok.`, ',if ;x6 ,ok4', ',if x6 ,ok4', ',if _% x _:6 ,ok4', ',if _% x _:6 ,ok4'],
  ['?', String.raw`If \(x\)? Ok.`, ',if ;x8 ,ok4', ',if x8 ,ok4', ',if _% x _:;8 ,ok4', ',if _% x _:;8 ,ok4'],
  [')', String.raw`(If \(x\)) ok.`, '"<,if ;x"> ok4', '"<,if x"> ok4', '"<,if _% x _:"> ok4', '"<,if _% x _:"> ok4'],
  ['"', String.raw`He said "\(x\)" ok.`, ',he sd 8;x0 ok4', ',he said 8x0 ok4', ',he sd 8_% x _:0 ok4', ',he said 8_% x _:0 ok4'],
  ['“ ”', String.raw`He said “\(x\)” ok.`, ',he sd 8;x0 ok4', ',he said 8x0 ok4', ',he sd 8_% x _:0 ok4', ',he said 8_% x _:0 ok4'],
  ["'", String.raw`He said '\(x\)' ok.`, ",he sd ';x' ok4", ",he said 'x' ok4", ",he sd '_% x _:' ok4", ",he said '_% x _:' ok4"],
  ['‘ ’', String.raw`He said ‘\(x\)’ ok.`, ',he sd ,8;x,0 ok4', ',he said ,8x,0 ok4', ',he sd ,8_% x _:,0 ok4', ',he said ,8_% x _:,0 ok4'],
  ['?"', String.raw`Is it \(x\)?" Ok.`, ',is x ;x80 ,ok4', ',is it x80 ,ok4', ',is x _% x _:;80 ,ok4', ',is it _% x _:;80 ,ok4'],
  ['). ', String.raw`If \(x\)). Ok.`, ',if ;x">4 ,ok4', ',if x">4 ,ok4', ',if _% x _:">4 ,ok4', ',if _% x _:">4 ,ok4'],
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

  it('has no grade 1 indicator after the Nemeth terminator except before ?', () => {
    for (const [mark, doc] of PUNCTUATION) {
      if (mark.startsWith('?')) continue;
      for (const table of [G1, G2]) {
        expect(brf(doc, 'nemeth', table)).not.toContain('_:;');
      }
    }
  });

  it('fixes punctuation after every math in a sentence, not only the last', () => {
    const doc = String.raw`Let \(x\), \(y\); ok.`;
    expect(brf(doc, 'ueb', G2)).toBe(',let ;x1 ;y2 ok4');
    expect(brf(doc, 'nemeth', G2)).toBe(',let _% x _:1 _% y _:2 ok4');
  });

  it('works after display math too', () => {
    expect(brf('$$x$$;', 'ueb', G2)).toBe(';x2');
    expect(brf('$$x$$;', 'nemeth', G2)).toBe('_% x _:2');
  });

  it('keeps emphasis on punctuation after math', () => {
    expect(brf(String.raw`If \(x\){b:;} ok.`, 'ueb', G2)).toBe(',if ;x~22 ok4');
  });
});

describe('letters directly after inline math', () => {
  it('no longer treats a following letter as standing alone', () => {
    expect(brf(String.raw`the \(x\)s ok`, 'ueb', G2)).toBe('! ;xs ok');
    expect(brf(String.raw`the \(x\)'s ok`, 'ueb', G2)).toBe("! ;x's ok");
    expect(brf(String.raw`the \(x\)'s ok`, 'nemeth', G2)).toBe("! _% x _:'s ok");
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
    expect(brf(String.raw`can\(x\) ok`, 'ueb', G2)).toBe('canx ok');
    expect(brf(String.raw`can\(x\) ok`, 'nemeth', G2)).toBe('can_% x _: ok');
    expect(brf(String.raw`can \(x\) ok`, 'ueb', G2)).toBe('c ;x ok');
  });

  it('keeps contractions that are allowed inside a word', () => {
    expect(brf(String.raw`word\(x\) ok`, 'ueb', G2)).toBe('~wx ok');
  });

  it('uses an opening quote before math', () => {
    expect(brf(String.raw`He said "\(2\)`, 'ueb', G2)).toBe(',he sd 8#b');
    expect(brf(String.raw`He said "\(x\)`, 'nemeth', G2)).toBe(',he sd 8_% x _:');
  });

  it('adds the capitals terminator only where plain text would', () => {
    expect(brf(String.raw`ABC\(x\) ok`, 'ueb', G2)).toBe(",,abc,'x ok");
    expect(brf(String.raw`ABC\(2\) ok`, 'ueb', G2)).toBe(',,abc#b ok');
    expect(brf(String.raw`ABC\(x\) ok`, 'nemeth', G2)).toBe(',,abc_% x _: ok');
  });

  it('leaves text separated from math by a space or line break alone', () => {
    expect(brf(String.raw`If \(x\) ; ok`, 'ueb', G2)).toBe(',if ;x ;2 ok');
    expect(brf('If \\(x\\)\n; ok', 'ueb', G2)).toBe(',if ;x\n;2 ok');
  });
});

describe('comma, period or colon between text and math', () => {
  // Regression: a stand-in digit for the math once left its ⠼ behind (⠁⠂⠼⠼⠃).
  it('never adds a numeric indicator', () => {
    for (const table of [G1, G2]) {
      expect(brf(String.raw`a,\(2\) ok`, 'ueb', table)).toBe('a1#b ok');
      expect(brf(String.raw`a.\(2\) ok`, 'ueb', table)).toBe('a4#b ok');
      expect(brf(String.raw`a,\(x\) ok`, 'nemeth', table)).toBe('a1_% x _: ok');
      expect(brf(String.raw`a.\(2\) ok`, 'nemeth', table)).toBe('a4_% #2 _: ok');
      expect(brf(String.raw`\(x\),\(y\)`, 'nemeth', table)).toBe('_% x _:1_% y _:');
      expect(brf(String.raw`\(5\),\(6\)`, 'nemeth', table)).toBe('_% #5 _:1_% #6 _:');
    }
  });

  it('reads UEB math like the plain text', () => {
    expect(brf(String.raw`\(x\),\(y\)`, 'ueb', G2)).toBe('x;1y');
    expect(brf(String.raw`\(5\),\(6\)`, 'ueb', G2)).toBe('#e1f');
    for (const doc of [
      String.raw`a,\(x\) ok`, String.raw`see:\(x\) ok`, String.raw`\(x\),\(y\)`, String.raw`\(5\),\(6\)`,
      String.raw`He said "\(2\)" ok.`, String.raw`can\(x\) ok`, String.raw`ABC\(x\) ok`, String.raw`the \(n\)th`,
      String.raw`\(x\)-axis`, String.raw`\(5\)b ok`, String.raw`so \(xy\) can`,
    ]) {
      for (const table of [G1, G2]) expect(brf(doc, 'ueb', table), doc).toBe(brf(plain(doc), 'ueb', table));
    }
  });

  it('leaves the closing quote after a UEB number to liblouis', () => {
    expect(brf(String.raw`"\(2\)" ok`, 'ueb', G2)).toBe('8#b,7 ok');
    expect(brf(String.raw`"\(2\)" ok`, 'nemeth', G2)).toBe('8_% #2 _:0 ok');
  });
});

describe('straight quotes around Nemeth math', () => {
  // liblouis alone gives ⠦ or ⠠⠶ depending on unrelated words in the line.
  it('always open with ⠦ and close with ⠴', () => {
    const Q = String.raw`"\(x\)"`;
    for (const table of [G1, G2]) {
      for (const [doc, expected] of [
        [Q, '8_% x _:0'],
        [`${Q} x`, '8_% x _:0'],
        [`a ${Q}.`, 'a 8_% x _:04'],
        [`(${Q})`, '"<8_% x _:0">'],
        [String.raw`"(\(x\))"`, '8"<_% x _:">0'],
        [String.raw`"\(x\)?"`, '8_% x _:;80'],
        [String.raw`"\(x\)," "\(y\)"`, '8_% x _:10 8_% y _:0'],
      ]) {
        expect(brf(doc, 'nemeth', table), doc).toContain(expected);
      }
    }
  });

  it('leaves quotes that do not touch the math to liblouis', () => {
    expect(brf(String.raw`"a" \(x\) "5"`, 'nemeth', G1)).toBe('8a0 _% x _: 8#e,7');
  });
});

describe('structured math in a line', () => {
  it('gives the same math braille as translating the math alone', () => {
    for (const latex of ['x^2+\\frac{1}{2}', '\\sqrt{x+1}=3', '\\frac{x+1}{y}', 'x^{n+1}', '0.\\bar{3}', '\\sin x', 'A=\\pi', 'a_1+a_2\\le 10', '\\text{area}=st']) {
      for (const table of [G1, G2]) {
        const linear = mathmlToUebLinear(mathml(latex))!;
        const alone = unicodeBrailleToAscii(lou.translateString(table, linear.text, false, linear.typeform) ?? '');
        expect(brf(`go \\(${latex}\\) go`, 'ueb', table), latex).toBe(`g ${alone} g`.replaceAll(/\bg\b(?= |$)/g, table === G1 ? 'go' : 'g'));
      }
    }
  });

  it('keeps every Nemeth cell as Speech Rule Engine wrote it', () => {
    for (const latex of ['x^2+\\frac{1}{2}', '\\sqrt{x+1}=3', 'x^{n+1}', '\\sin x', '\\alpha\\le 10']) {
      const cells = (s: string) => asciiToUnicodeBraille(unicodeBrailleToAscii(s));
      for (const table of [G1, G2]) {
        expect(cells(brf(`so \\(${latex}\\).`, 'nemeth', table)), latex).toContain(cells(` ${nemeth(latex)}4`));
      }
    }
  });
});

describe('document structure around math', () => {
  const MATH = String.raw`\(x\)`;
  it('keeps emphasis next to and around math', () => {
    expect(brf(`{b:see}${MATH} ok`, 'ueb', G2)).toBe("~1see~'x ok");
    const out = brf(`{b:see ${MATH} ok}`, 'ueb', G2);
    expect(out).toBe(brf('{b:see x ok}', 'ueb', G2));
  });

  it('keeps line, soft-line and page breaks', () => {
    expect(brf(`a ${MATH}\nb ${MATH}`, 'ueb', G1)).toBe('a x\nb x');
    expect(brf(`a ${MATH}\r\nb`, 'ueb', G1)).toBe(brf('a x\r\nb', 'ueb', G1));
    expect(brf(`a ${MATH}\rb`, 'ueb', G1)).toBe('a x b');
    expect(brf(`a ${MATH}\f${MATH};`, 'ueb', G1)).toBe('a x\fx2');
    expect(brf('a $$x\n+y$$ b', 'ueb', G1)).toBe('a x"6y b');
  });

  it('keeps a paragraph indent marker directly before math', () => {
    expect(brf(`{p:3-5}${MATH} is`, 'ueb', G1)).toBe(brf('{p:3-5}x is', 'ueb', G1));
  });

  it('does not mistake a typed placeholder character for math', () => {
    expect(brf(`a\uF8F0 ${MATH}`, 'ueb', G1)).toBe('a x');
  });

  it('translates text and math separately for a non-UEB table', () => {
    const US = 'en-us-g2.ctb';
    for (const code of ['ueb', 'nemeth'] as MathCode[]) {
      const math = mathPiece(MATH, 'x', code, US);
      if (math.kind !== 'braille') throw new Error('math must stay out of a non-UEB table');
      const text = (s: string) => translateTextWithPositionsAndFormFeeds(lou, s, US).output;
      expect(brf(`If ${MATH}; ok.`, code, US)).toBe(
        unicodeBrailleToAscii(text('If ') + math.braille + text('; ok.')),
      );
    }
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
