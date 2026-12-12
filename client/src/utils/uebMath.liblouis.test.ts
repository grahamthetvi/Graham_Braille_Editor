/**
 * UEB math end to end: LaTeX → KaTeX MathML → uebMath linear form → real
 * liblouis WASM (en-ueb-g1/g2, which include en-ueb-math.ctb) → ASCII BRF.
 */
import { describe, expect, it, beforeAll } from 'vitest';
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'fs';
import { resolve, dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import katex from 'katex';
import { mathmlToUebLinear } from './uebMath';
import { unicodeBrailleToAscii } from './braille';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const wasmDir = resolve(root, 'public/wasm');
const tablesDir = resolve(root, 'public/tables');

interface LiblouisModule {
  ccall: (name: string, ret: string, types: string[], args: unknown[]) => unknown;
  _malloc: (n: number) => number;
  _free: (p: number) => void;
  stringToUTF16: (s: string, ptr: number, max: number) => void;
  setValue: (ptr: number, value: number, type: string) => void;
  getValue: (ptr: number, type: string) => number;
  HEAP16: Int16Array;
  FS: { writeFile: (path: string, data: Uint8Array) => void };
}

let capi: LiblouisModule;

beforeAll(async () => {
  const tmpDir = resolve(root, 'node_modules/.cache/liblouis-ueb-math');
  mkdirSync(tmpDir, { recursive: true });
  const loaderPath = join(tmpDir, 'liblouis-loader.cjs');
  writeFileSync(
    loaderPath,
    readFileSync(resolve(wasmDir, 'liblouis.js'), 'utf8') +
      '\nmodule.exports = (typeof liblouis_emscripten !== "undefined") ? liblouis_emscripten : module.exports;\n',
  );
  const factory = createRequire(import.meta.url)(loaderPath) as (arg: {
    wasmBinary: Buffer;
    locateFile: (p: string) => string;
  }) => Promise<LiblouisModule>;
  capi = await factory({
    wasmBinary: readFileSync(resolve(wasmDir, 'liblouis.wasm')),
    locateFile: (p) => resolve(wasmDir, p),
  });
  for (const name of readdirSync(tablesDir)) {
    capi.FS.writeFile('/' + name, new Uint8Array(readFileSync(join(tablesDir, name))));
  }
}, 60_000);

const NO_UNDEFINED = 128;

/** lou_translateString with a typeform array; the worker's easy-api uses noUndefined. */
function louTranslate(table: string, text: string, typeform: number[], mode = NO_UNDEFINED): string {
  const L = text.length;
  const maxOut = Math.max(100, L * 10);
  const inPtr = capi._malloc((L + 1) * 2);
  const outPtr = capi._malloc(maxOut * 2);
  const tfPtr = capi._malloc(maxOut * 2);
  const inLen = capi._malloc(4);
  const outLen = capi._malloc(4);
  try {
    capi.stringToUTF16(text, inPtr, (L + 1) * 2);
    for (let i = 0; i < maxOut; i++) capi.setValue(tfPtr + i * 2, i < L ? typeform[i] : 0, 'i16');
    capi.setValue(inLen, L, 'i32');
    capi.setValue(outLen, maxOut, 'i32');
    const ok = capi.ccall(
      'lou_translateString',
      'number',
      ['string', 'number', 'number', 'number', 'number', 'number', 'number', 'number'],
      [table, inPtr, inLen, outPtr, outLen, tfPtr, 0, mode],
    );
    if (!ok) throw new Error(`lou_translateString failed for ${JSON.stringify(text)}`);
    const n = capi.getValue(outLen, 'i32');
    return String.fromCharCode(...Array.from(capi.HEAP16.subarray(outPtr >> 1, (outPtr >> 1) + n)));
  } finally {
    for (const p of [inPtr, outPtr, tfPtr, inLen, outLen]) capi._free(p);
  }
}

function ueb(latex: string, table = 'en-ueb-g2.ctb', mode = NO_UNDEFINED): string {
  const mathml = katex.renderToString(latex, { output: 'mathml', throwOnError: false });
  const linear = mathmlToUebLinear(mathml);
  if (!linear) throw new Error(`no MathML for ${latex}`);
  return unicodeBrailleToAscii(louTranslate(table, linear.text, linear.typeform, mode));
}

const L = String.raw;

/** [LaTeX, Grade 2 BRF, Grade 1 BRF when it differs] */
const CASES: Array<[string, string, string?]> = [
  // Numbers, operation signs (unspaced) and comparison signs (spaced)
  [L`x^2+\frac{1}{2}`, 'x9#b"6#a/b'],
  [L`x = 2`, ';x "7 #b', 'x "7 #b'],
  [L`y=mx+b`, ';y "7 mx"6b', 'y "7 mx"6b'],
  [L`2 \times 3 \div 4`, '#b"8#c"/#d'],
  [L`x \leq y`, ';x _`< ;y', 'x _`< y'],
  [L`-3`, '"-#c'],
  [L`3.14`, '#c4ad'],
  [L`1,000`, '#a1jjj'],
  [L`(2, 3)`, '"<#b1 #c">'],
  [L`50\%`, '#ej.0'],
  // Fractions: simple numeric ⠼⠁⠌⠃, general ⠷…⠨⠌…⠾ (en-ueb-math.ctb)
  [L`\frac{x+1}{y}`, '(x"6#a./y)'],
  [L`2\frac{1}{2}`, '#b#a/b'],
  [L`\frac{1}{2}a`, '#a/b;a'],
  [L`\frac{-b\pm\sqrt{b^2-4ac}}{2a}`, '("-b_6%b9#b"-#d;ac+./#b;a)'],
  // Radicals ⠩…⠬, with index as a superscript
  [L`\sqrt{x+1}`, '%x"6#a+'],
  [L`\sqrt[3]{x}`, '%9#cx+'],
  [L`\sqrt[n+1]{x}`, '%9<n"6#a>x+'],
  // Level indicators cover one item; longer scripts are grouped ⠣…⠜
  [L`x^{n+1}`, 'x9<n"6#a>'],
  [L`e^{-x}`, 'e9<"-x>'],
  [L`x_1^2`, 'x5#a9#b'],
  [L`a^2+b^2=c^2`, 'a9#b"6b9#b "7 c9#b'],
  [L`f'(x)`, 'f7"<x">'],
  [L`x^\circ`, 'x~j'],
  // Function names stay uncontracted and are followed by a space
  [L`\sin x`, 'sin ;x', 'sin x'],
  [L`\sin(x)`, 'sin"<x">'],
  [L`\log_2 8 = 3`, 'log5#b #h "7 #c'],
  [L`\lim_{x\to 0} f(x)`, 'lim5<x;|o#j> f"<x">'],
  // Large operators; display limits use directly-below/above ⠨⠢ ⠨⠔
  [L`\int_0^1 x\,dx`, '!5#j9#ax dx'],
  [L`\displaystyle\sum_{i=1}^{n} i`, ',.s.5<i"7#a>.9ni'],
  // Bar over the previous item ⠱
  [L`0.\overline{3}`, '#j4c:'],
  [L`\overline{AB}`, '<,,ab>:'],
  // Text inside math keeps normal contraction
  [L`\text{if } x > 0`, 'if ;x `> #j', 'if x `> #j'],
];

describe('UEB math through liblouis en-ueb-math.ctb', () => {
  for (const [latex, g2, g1] of CASES) {
    it(`${latex}`, () => {
      expect(ueb(latex, 'en-ueb-g2.ctb')).toBe(g2);
      expect(ueb(latex, 'en-ueb-g1.ctb')).toBe(g1 ?? g2);
    });
  }

  it('leaves no symbol undefined in the tables (nothing silently dropped)', () => {
    const extra = [
      L`\vec{v}`, L`\hat{x}`, L`\left|x\right|`, L`\{1,2\}`, L`a \neq b`, L`a \cdot b`, L`\pm 5`,
      L`\infty`, L`\pi r^2`, L`\alpha+\beta`, L`\angle ABC`, L`\triangle ABC`, L`AB \parallel CD`,
      L`AB \perp CD`, L`\therefore x=1`, L`\mathbb{R}`, L`\langle u, v\rangle`, L`1+2+\cdots+n`,
      L`\|v\|`, L`x \in A \cup B`, L`A \subseteq B`, L`\emptyset`, L`\theta`, L`\Delta x`,
      L`\binom{n}{k}`, L`\begin{cases}a & x>0\\b & x\le 0\end{cases}`, L`f''(x)`, L`\$5`,
    ];
    for (const latex of [...CASES.map((c) => c[0]), ...extra]) {
      expect(ueb(latex, 'en-ueb-g2.ctb', 0), latex).not.toMatch(/\\x[0-9a-f]{4}/);
    }
  });

  it('never produces SRE English speech words', () => {
    expect(ueb(L`x^2+\frac{1}{2}`)).not.toMatch(/plus|squared/);
  });
});
