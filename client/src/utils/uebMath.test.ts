import { describe, expect, it } from 'vitest';
import katex from 'katex';
import {
  LOUIS_NO_CONTRACT,
  UEB_MATH,
  isSingleItem,
  mathmlToUebLinear,
  parseMathML,
  uebMathTableFor,
} from './uebMath';

const L = String.raw;

function linear(latex: string) {
  const out = mathmlToUebLinear(katex.renderToString(latex, { output: 'mathml', throwOnError: false }));
  if (!out) throw new Error(`no MathML for ${latex}`);
  return out;
}

function node(mathml: string) {
  const math = parseMathML(`<math>${mathml}</math>`);
  if (!math) throw new Error('parse failed');
  return math.children[0];
}

describe('parseMathML', () => {
  it('reads elements, attributes, entities and self-closing tags', () => {
    const math = parseMathML(
      '<span><math xmlns="http://www.w3.org/1998/Math/MathML"><mrow><mo stretchy="false">&lt;</mo>' +
        '<mspace width="1em"/><mi>&#x3B1;</mi></mrow></math></span>',
    );
    expect(math?.tag).toBe('math');
    const row = math!.children[0];
    expect(row.children.map((c) => c.tag)).toEqual(['mo', 'mspace', 'mi']);
    expect(row.children[0].attrs.stretchy).toBe('false');
    expect(row.children[0].text).toBe('<');
    expect(row.children[1].attrs.width).toBe('1em');
    expect(row.children[2].text).toBe('\u03B1');
  });

  it('returns null without a <math> element (KaTeX syntax errors)', () => {
    expect(parseMathML('<span class="katex-error">\\frac{</span>')).toBeNull();
    expect(mathmlToUebLinear(katex.renderToString(L`\frac{`, { output: 'mathml', throwOnError: false }))).toBeNull();
  });
});

describe('isSingleItem (UEB "item")', () => {
  it('treats numbers, single letters, fractions, radicals and bracketed groups as one item', () => {
    expect(isSingleItem(node('<mn>12.5</mn>'))).toBe(true);
    expect(isSingleItem(node('<mi>x</mi>'))).toBe(true);
    expect(isSingleItem(node('<mrow><mi>x</mi></mrow>'))).toBe(true);
    expect(isSingleItem(node('<mfrac><mi>a</mi><mi>b</mi></mfrac>'))).toBe(true);
    expect(isSingleItem(node('<msqrt><mi>x</mi></msqrt>'))).toBe(true);
    expect(isSingleItem(node('<mrow><mo>(</mo><mi>a</mi><mo>+</mo><mi>b</mi><mo>)</mo></mrow>'))).toBe(true);
  });

  it('needs grouping for sums, signed numbers, words and separate bracket pairs', () => {
    expect(isSingleItem(node('<mrow><mi>n</mi><mo>+</mo><mn>1</mn></mrow>'))).toBe(false);
    expect(isSingleItem(node('<mrow><mo>\u2212</mo><mn>1</mn></mrow>'))).toBe(false);
    expect(isSingleItem(node('<mi>sin</mi>'))).toBe(false);
    expect(
      isSingleItem(node('<mrow><mo>(</mo><mi>a</mi><mo>)</mo><mo>(</mo><mi>b</mi><mo>)</mo></mrow>')),
    ).toBe(false);
  });
});

describe('mathmlToUebLinear', () => {
  it('uses the en-ueb-math.ctb markers for general fractions, radicals and grouped scripts', () => {
    expect(linear(L`\frac{x}{y}`).text).toBe(`${UEB_MATH.FRAC_OPEN}x${UEB_MATH.FRAC_LINE}y${UEB_MATH.FRAC_CLOSE}`);
    expect(linear(L`\sqrt{x}`).text).toBe(`${UEB_MATH.ROOT_OPEN}x${UEB_MATH.ROOT_CLOSE}`);
    expect(linear(L`x^{n+1}`).text).toBe(`x${UEB_MATH.SUP_GROUP}n+1\u281C`);
    expect(linear(L`x_{i+1}`).text).toBe(`x${UEB_MATH.SUB_GROUP}i+1\u281C`);
  });

  it('writes one-item scripts and simple numeric fractions as braille cells', () => {
    expect(linear('x^2').text).toBe('x\u28142');
    expect(linear(L`\frac{3}{4}`).text).toBe('\u283C\u2809\u280C\u2819');
  });

  it('adds a grade 1 indicator when a–j follows a numeric fraction', () => {
    expect(linear(L`\frac{1}{2}a`).text).toBe('\u283C\u2801\u280C\u2803\u2830a');
    expect(linear(L`\frac{1}{2}x`).text).toBe('\u283C\u2801\u280C\u2803x');
  });

  it('spaces comparison signs only outside scripts', () => {
    expect(linear('x=1').text).toBe('x = 1');
    expect(linear(L`\sum_{i=1}^n`).text).toBe(`\u2211${UEB_MATH.SUB_GROUP}i=1\u281C\u2814n`);
  });

  it('keeps list commas spaced and thousands commas tight', () => {
    expect(linear('(2,3)').text).toBe('(2, 3)');
    expect(linear('1,000').text).toBe('1,000');
    expect(linear(L`1\,000`).text).toBe('1000');
  });

  it('marks math no_contract but leaves \\text words contractible', () => {
    const out = linear(L`x \text{ and } y`);
    expect(out.text).toBe('x and y');
    expect(out.typeform).toHaveLength(out.text.length);
    expect(out.typeform[0]).toBe(LOUIS_NO_CONTRACT);
    expect(out.typeform.slice(2, 5)).toEqual([0, 0, 0]);
  });
});

describe('uebMathTableFor', () => {
  it('follows a UEB grade 1 document and otherwise uses grade 2', () => {
    expect(uebMathTableFor('en-ueb-g1.ctb')).toBe('en-ueb-g1.ctb');
    expect(uebMathTableFor('en-ueb-g2.ctb')).toBe('en-ueb-g2.ctb');
    expect(uebMathTableFor('en-us-g2.ctb')).toBe('en-ueb-g2.ctb');
  });
});
