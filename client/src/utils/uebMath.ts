/**
 * UEB math: KaTeX MathML → liblouis "common linear format" → UEB braille.
 *
 * liblouis's `en-ueb-g1.ctb` / `en-ueb-g2.ctb` include `en-ueb-math.ctb`
 * ("UEB math from common linear format"). That table defines private-use
 * characters for the *openers* of UEB technical structures:
 *
 *   U+F500 … U+F503 … U+F501   general fraction  ⠷ … ⠨⠌ … ⠾
 *   U+F32A … U+F32B            radical           ⠩ … ⠬
 *   U+F32C                     radical with index  ⠩⠔⠣ (index group)
 *   U+F321 / U+F320            grouped superscript / subscript  ⠔⠣ / ⠢⠣
 *   U+F323 / U+F322            grouped directly-above / below   ⠨⠔⠣ / ⠨⠢⠣
 *   U+F326                     grouping open  ⠣
 *
 * Its closing-group rule is commented out and its "drop unneeded grouping"
 * passes expect a different internal form, so this module decides grouping
 * itself (UEB: a level indicator covers the next *item*; anything longer is
 * grouped) and writes the few cells the table lacks — the grouping close ⠜,
 * the ungrouped level indicators ⠔ ⠢ ⠨⠔ ⠨⠢, bar-over ⠱, simple numeric
 * fractions — as Unicode braille, which the same tables pass through via
 * `braille-patterns.cti`.
 *
 * Everything else (numbers and numeric indicators, operators like ⠐⠖ ⠐⠶,
 * Greek letters, capitals, grade 1 indicators in contracted text) is left to
 * liblouis, so it stays consistent with the literary translation around it.
 *
 * Output is `{ text, typeform }` for `translateString(table, text, false,
 * typeform)`. Math is marked `no_contract` so a Grade 2 table does not
 * contract variable or function names (`sin` stays s-i-n) while still adding
 * grade 1 indicators (`x` alone → ⠰⠭); `\text{…}` keeps the table's normal
 * contraction.
 */

/** liblouis typeform bit: translate uncontracted (grade 1) inside a contracted table. */
export const LOUIS_NO_CONTRACT = 0x1000;

/** Opener characters defined in liblouis `en-ueb-math.ctb`. */
export const UEB_MATH = {
  FRAC_OPEN: '\uF500',
  FRAC_LINE: '\uF503',
  FRAC_CLOSE: '\uF501',
  ROOT_OPEN: '\uF32A',
  ROOT_CLOSE: '\uF32B',
  ROOT_INDEX_OPEN: '\uF32C',
  SUB_GROUP: '\uF320',
  SUP_GROUP: '\uF321',
  UNDER_GROUP: '\uF322',
  OVER_GROUP: '\uF323',
  GROUP_OPEN: '\uF326',
} as const;

/** UEB cells the table does not define, as Unicode braille. */
const CELL = {
  GROUP_CLOSE: '\u281C', // ⠜ dots 345
  SUP: '\u2814', // ⠔ dots 35
  SUB: '\u2822', // ⠢ dots 26
  OVER: '\u2828\u2814', // ⠨⠔ directly above
  UNDER: '\u2828\u2822', // ⠨⠢ directly below
  BAR_OVER: '\u2831', // ⠱ horizontal line over previous item
  NUMERIC: '\u283C', // ⠼
  FRACTION_LINE: '\u280C', // ⠌ simple numeric fraction line
  GRADE1: '\u2830', // ⠰
} as const;

/** Digits 1–9, 0 as braille cells a–j (for simple numeric fractions). */
const DIGIT_CELLS: Record<string, string> = {
  '1': '\u2801', '2': '\u2803', '3': '\u2809', '4': '\u2819', '5': '\u2811',
  '6': '\u280B', '7': '\u281B', '8': '\u2813', '9': '\u280A', '0': '\u281A',
};

// \u2500\u2500\u2500 Minimal MathML parser (KaTeX output is small and well-formed) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500

export interface MathNode {
  tag: string;
  attrs: Record<string, string>;
  children: MathNode[];
  /** Text content for token elements (mi, mn, mo, mtext, ms). */
  text: string;
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00A0' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITY[body] ?? whole;
  });
}

/** Parse the first `<math>` element of a MathML string. Returns null when none. */
export function parseMathML(xml: string): MathNode | null {
  const start = xml.search(/<math[\s>]/i);
  if (start < 0) return null;
  const root: MathNode = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack: MathNode[] = [root];
  const tagRe = /<(\/?)([a-zA-Z][\w:.-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>|<!--[\s\S]*?-->/g;
  tagRe.lastIndex = start;
  let last = start;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xml)) !== null) {
    const top = stack[stack.length - 1];
    if (m.index > last) top.text += decodeEntities(xml.slice(last, m.index));
    last = tagRe.lastIndex;
    if (m[2] === undefined) continue; // comment
    const name = m[2].toLowerCase().replace(/^.*:/, '');
    if (m[1]) {
      // Close tag: pop to the matching element.
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === name) {
          stack.length = i;
          break;
        }
      }
      if (name === 'math' && stack.length === 1) break;
      continue;
    }
    const attrs: Record<string, string> = {};
    const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;
    let a: RegExpExecArray | null;
    while ((a = attrRe.exec(m[3] ?? '')) !== null) {
      attrs[a[1].toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? '');
    }
    const node: MathNode = { tag: name, attrs, children: [], text: '' };
    top.children.push(node);
    if (!m[4]) stack.push(node);
  }
  return root.children.find((n) => n.tag === 'math') ?? null;
}

// \u2500\u2500\u2500 Linearizer \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500

export interface UebMathLinear {
  /** Input string for liblouis (print chars + en-ueb-math.ctb markers + braille cells). */
  text: string;
  /** One liblouis typeform value per UTF-16 code unit of `text`. */
  typeform: number[];
  /** `text` ends in a raw ⠼…⠌… fraction, so a letter a–j right after it needs ⠰. */
  endsInRawNumeric: boolean;
}

/**
 * Print characters the UEB tables do not define (liblouis would drop them)
 * or spell under another code point, mapped to the character they do define.
 */
const CHAR_NORMALIZE: Record<string, string> = {
  '\u2223': '|', // ∣ divides / \left| → vertical bar ⠸⠳
  '\u2016': '||', // ‖ norm → two vertical bars
  '\u22C5': '\u00B7', // ⋅ dot operator → middle dot ⠈⠡
  '\u2217': '*', // ∗ asterisk operator
  '\u22C6': '*', // ⋆ star operator
  '\u2758': '|',
  '\u2034': '\u2032\u2032\u2032', // ‴ triple prime
  '\u20D7': '\u2192', // combining vector arrow (\vec) → right arrow ⠳⠕
  '\u02DC': '~', // ˜ tilde accent
  '\u02C9': '\u00AF', // ˉ macron (\bar) when not handled as bar-over
  '\u203E': '\u00AF', // ‾ overline
  '\u22EF': '\u2026', // ⋯ midline ellipsis → ellipsis ⠲⠲⠲
  '\u22EE': '\u2026',
  '\u22F1': '\u2026',
  '\u27E8': '<', // ⟨ ⟩ angle brackets share ⠈⠣ ⠈⠜ with < >
  '\u27E9': '>',
  '\u211D': 'R', // ℝ ℕ ℤ ℚ ℂ typed directly (KaTeX's \mathbb gives plain letters)
  '\u2115': 'N',
  '\u2124': 'Z',
  '\u211A': 'Q',
  '\u2102': 'C',
  '\u2113': 'l', // ℓ script l
  '\u00A0': ' ',
};

/** Invisible operators: function application, invisible times/separator/plus. */
const INVISIBLE = new Set(['\u2061', '\u2062', '\u2063', '\u2064']);

/** Comparison signs: spaced on both sides at the top level (BANA UEB math guidance). */
const COMPARISON = new Set([
  '=', '\u2260', '<', '>', '\u2264', '\u2265', '\u2266', '\u2267', '\u2248', '\u2261', '\u223C',
  '\u2245', '\u2243', '\u221D', '\u226A', '\u226B', '\u2192', '\u2190', '\u2194', '\u21D2',
  '\u21D0', '\u21D4', '\u27F9', '\u27F8', '\u27FA', '\u2208', '\u2209', '\u220B', '\u2282',
  '\u2283', '\u2286', '\u2287', '\u2284', '\u2285', '\u2234', '\u2235', '\u2225', '\u22A5',
]);

const OPEN_FENCE = new Set(['(', '[', '{', '\u27E8', '\u2329', '\u230A', '\u2308']);
const CLOSE_FOR: Record<string, string> = {
  '(': ')', '[': ']', '{': '}', '\u27E8': '\u27E9', '\u2329': '\u232A', '\u230A': '\u230B', '\u2308': '\u2309',
  '|': '|', '\u2016': '\u2016',
};

const PRIMES = /^[\u2032\u2033\u2034\u2057']+$/;
const BAR_ACCENTS = new Set(['\u00AF', '\u02C9', '\u203E', '\u0305', '_', '\u2015', '\u2014']);

/** Elements whose content is laid out like an mrow. */
const ROW_LIKE = new Set(['math', 'mrow', 'mstyle', 'mpadded', 'semantics', 'menclose', 'mtd', 'merror', 'mfenced']);

function normalizeChars(s: string): string {
  let out = '';
  for (const ch of s) out += CHAR_NORMALIZE[ch] ?? ch;
  return out;
}

/** Element children, ignoring `<annotation>` (KaTeX puts the TeX source there). */
function kids(node: MathNode): MathNode[] {
  return node.children.filter((c) => c.tag !== 'annotation' && c.tag !== 'annotation-xml');
}

/** Unwrap single-child rows so `<mrow><mi>x</mi></mrow>` is treated as `x`. */
function unwrap(node: MathNode): MathNode {
  let n = node;
  while (ROW_LIKE.has(n.tag)) {
    const k = kids(n).filter((c) => !isIgnorable(c));
    if (k.length !== 1) break;
    n = k[0];
  }
  return n;
}

function tokenText(node: MathNode): string {
  return normalizeChars(node.text).trim();
}

function isIgnorable(node: MathNode): boolean {
  if (node.tag === 'mphantom' || node.tag === 'none' || node.tag === 'mprescripts') return true;
  // Invisible times/separator/plus carry no braille; function application (U+2061) marks a space.
  return node.tag === 'mo' && INVISIBLE.has(node.text) && node.text !== '\u2061';
}

function isFunctionApplication(node: MathNode): boolean {
  return node.tag === 'mo' && node.text === '\u2061';
}

/** Function-like base: `sin` + U+2061, or a script/under/over whose base is one (`lim` with a subscript). */
function endsWithFunctionApplication(node: MathNode): boolean {
  if (ROW_LIKE.has(node.tag)) {
    const k = kids(node).filter((c) => !isIgnorable(c));
    return k.length > 0 && (isFunctionApplication(k[k.length - 1]) || endsWithFunctionApplication(k[k.length - 1]));
  }
  if (['msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover'].includes(node.tag)) {
    const base = kids(node)[0];
    return !!base && endsWithFunctionApplication(base);
  }
  return false;
}

function isWholeNumber(node: MathNode): string | null {
  const n = unwrap(node);
  if (n.tag !== 'mn') return null;
  const t = tokenText(n);
  return /^\d+$/.test(t) ? t : null;
}

function isFencedRow(node: MathNode): boolean {
  const k = kids(node).filter((c) => !isIgnorable(c));
  if (k.length < 2) return false;
  const first = k[0];
  const lastNode = k[k.length - 1];
  if (first.tag !== 'mo' || lastNode.tag !== 'mo') return false;
  const open = tokenText(first);
  const close = tokenText(lastNode);
  if (CLOSE_FOR[open] !== close) return false;
  // The opening fence must close only at the end: (a)(b) is two items.
  let depth = 0;
  for (let i = 0; i < k.length; i++) {
    const c = k[i];
    if (c.tag !== 'mo') continue;
    const t = tokenText(c);
    if (t === open && (open !== close || i === 0)) depth++;
    else if (t === close) depth--;
    if (depth === 0 && i < k.length - 1) return false;
  }
  return true;
}

/**
 * UEB "item": a number, a single letter or symbol, a fraction, a radical, or
 * an expression wholly enclosed in brackets. A level indicator (or ⠨⠔ / ⠨⠢)
 * applies to exactly one item; anything else needs grouping ⠣ … ⠜.
 */
export function isSingleItem(node: MathNode): boolean {
  const n = unwrap(node);
  switch (n.tag) {
    case 'mn':
      return /^[\d.,]+$/.test(tokenText(n));
    case 'mi':
    case 'mo':
    case 'mtext':
    case 'ms':
      return [...tokenText(n)].length === 1;
    case 'mfrac':
      return n.attrs.linethickness === undefined || !/^0/.test(n.attrs.linethickness);
    case 'msqrt':
    case 'mroot':
      return true;
    default:
      return ROW_LIKE.has(n.tag) && isFencedRow(n);
  }
}

class Builder {
  text = '';
  typeform: number[] = [];
  /** A raw ⠼…⠌… numeric fraction was just written; liblouis cannot see that numeric mode is on. */
  rawNumeric = false;

  push(s: string, tf: number): void {
    if (!s) return;
    if (this.rawNumeric && /^[a-j]/.test(s)) {
      // Letters a–j after a number would read as digits: grade 1 symbol indicator.
      this.append(CELL.GRADE1, LOUIS_NO_CONTRACT);
    }
    this.rawNumeric = false;
    this.append(s, tf);
  }

  pushRawNumeric(s: string): void {
    this.push(s, LOUIS_NO_CONTRACT);
    this.rawNumeric = true;
  }

  space(): void {
    if (this.text.length === 0 || this.text.endsWith(' ')) return;
    this.push(' ', LOUIS_NO_CONTRACT);
  }

  private append(s: string, tf: number): void {
    this.text += s;
    for (let i = 0; i < s.length; i++) this.typeform.push(tf);
  }
}

interface Ctx {
  /** Inside a script, fraction, radical or under/over: no spacing around signs. */
  nested: boolean;
}

function emit(node: MathNode, b: Builder, ctx: Ctx): void {
  if (isIgnorable(node)) return;
  switch (node.tag) {
    case 'mi':
    case 'mn':
    case 'ms':
      b.push(tokenText(node), LOUIS_NO_CONTRACT);
      return;
    case 'mo':
      emitOperator(node, b, ctx);
      return;
    case 'mtext': {
      const raw = normalizeChars(node.text);
      if (!raw.trim()) {
        // \, \: \; \  between items (x\,dx): a space, except inside scripts.
        // emitRow drops a thin space used as a digit separator (1\,000).
        if (!ctx.nested) b.space();
        return;
      }
      // Ordinary words inside math keep the table's normal contraction.
      if (/^\s/.test(raw) && !ctx.nested) b.space();
      b.push(raw.trim(), 0);
      if (/\s$/.test(raw) && !ctx.nested) b.space();
      return;
    }
    case 'mspace': {
      const w = parseFloat(node.attrs.width ?? '0');
      if (!ctx.nested && w >= 0.5) b.space();
      return;
    }
    case 'mfrac':
      emitFraction(node, b);
      return;
    case 'msqrt':
      b.push(UEB_MATH.ROOT_OPEN, LOUIS_NO_CONTRACT);
      emitRow(kids(node), b, { nested: true });
      b.push(UEB_MATH.ROOT_CLOSE, LOUIS_NO_CONTRACT);
      return;
    case 'mroot': {
      const [radicand, index] = kids(node);
      if (index && isSingleItem(index)) {
        b.push(UEB_MATH.ROOT_OPEN + CELL.SUP, LOUIS_NO_CONTRACT);
        emit(index, b, { nested: true });
      } else {
        b.push(UEB_MATH.ROOT_INDEX_OPEN, LOUIS_NO_CONTRACT);
        if (index) emit(index, b, { nested: true });
        b.push(CELL.GROUP_CLOSE, LOUIS_NO_CONTRACT);
      }
      if (radicand) emit(radicand, b, { nested: true });
      b.push(UEB_MATH.ROOT_CLOSE, LOUIS_NO_CONTRACT);
      return;
    }
    case 'msup':
    case 'msub':
    case 'msubsup': {
      const [base, a, c] = kids(node);
      emitBase(base, b, ctx);
      const sub = node.tag === 'msup' ? undefined : a;
      const sup = node.tag === 'msup' ? a : node.tag === 'msubsup' ? c : undefined;
      if (sub) emitScript(sub, CELL.SUB, UEB_MATH.SUB_GROUP, b);
      if (sup) {
        const supText = unwrap(sup).tag === 'mo' ? tokenText(unwrap(sup)) : '';
        if (PRIMES.test(supText)) b.push(supText.replace(/'/g, '\u2032'), LOUIS_NO_CONTRACT);
        else if (supText === '\u2218' || supText === '\u00B0') b.push('\u00B0', LOUIS_NO_CONTRACT);
        else emitScript(sup, CELL.SUP, UEB_MATH.SUP_GROUP, b);
      }
      return;
    }
    case 'munder':
    case 'mover':
    case 'munderover': {
      const [base, a, c] = kids(node);
      const under = node.tag === 'mover' ? undefined : a;
      const over = node.tag === 'mover' ? a : node.tag === 'munderover' ? c : undefined;
      const overText = over && unwrap(over).tag === 'mo' ? tokenText(unwrap(over)) : '';
      if (over && !under && BAR_ACCENTS.has(overText)) {
        // Bar over: ⠱ follows the item it covers (repeating decimals, line segments).
        emitGroupedIfNeeded(base, b);
        b.push(CELL.BAR_OVER, LOUIS_NO_CONTRACT);
        return;
      }
      emitBase(base, b, ctx);
      if (under) emitScript(under, CELL.UNDER, UEB_MATH.UNDER_GROUP, b);
      if (over) emitScript(over, CELL.OVER, UEB_MATH.OVER_GROUP, b);
      return;
    }
    case 'mmultiscripts': {
      const [base, ...rest] = kids(node);
      emitBase(base, b, ctx);
      for (let i = 0; i + 1 < rest.length; i += 2) {
        if (rest[i].tag === 'mprescripts') break;
        if (rest[i].tag !== 'none') emitScript(rest[i], CELL.SUB, UEB_MATH.SUB_GROUP, b);
        if (rest[i + 1].tag !== 'none') emitScript(rest[i + 1], CELL.SUP, UEB_MATH.SUP_GROUP, b);
      }
      return;
    }
    case 'mtable':
      emitTable(node, b, ctx);
      return;
    case 'mphantom':
      return;
    default:
      emitRow(kids(node), b, ctx);
  }
}

function emitBase(base: MathNode | undefined, b: Builder, ctx: Ctx): void {
  if (!base) return;
  emit(base, b, ctx);
}

/** Write a level indicator + one item, or the table's grouped opener + content + ⠜. */
function emitScript(script: MathNode, cell: string, groupOpen: string, b: Builder): void {
  if (isSingleItem(script)) {
    b.push(cell, LOUIS_NO_CONTRACT);
    emit(script, b, { nested: true });
  } else {
    b.push(groupOpen, LOUIS_NO_CONTRACT);
    emit(script, b, { nested: true });
    b.push(CELL.GROUP_CLOSE, LOUIS_NO_CONTRACT);
  }
}

function emitGroupedIfNeeded(node: MathNode | undefined, b: Builder): void {
  if (!node) return;
  if (isSingleItem(node)) {
    emit(node, b, { nested: true });
    return;
  }
  b.push(UEB_MATH.GROUP_OPEN, LOUIS_NO_CONTRACT);
  emit(node, b, { nested: true });
  b.push(CELL.GROUP_CLOSE, LOUIS_NO_CONTRACT);
}

function emitFraction(node: MathNode, b: Builder): void {
  const [num, den] = kids(node);
  if (!num || !den) return;
  if (node.attrs.linethickness !== undefined && /^0/.test(node.attrs.linethickness)) {
    // No fraction line (binomial coefficient): the two parts side by side.
    emit(num, b, { nested: true });
    b.push(' ', LOUIS_NO_CONTRACT);
    emit(den, b, { nested: true });
    return;
  }
  const n = isWholeNumber(num);
  const d = isWholeNumber(den);
  if (n && d) {
    // Simple numeric fraction: one numeric indicator, ⠌ line (⠼⠁⠌⠃).
    const cells = (s: string) => [...s].map((c) => DIGIT_CELLS[c]).join('');
    b.pushRawNumeric(CELL.NUMERIC + cells(n) + CELL.FRACTION_LINE + cells(d));
    return;
  }
  b.push(UEB_MATH.FRAC_OPEN, LOUIS_NO_CONTRACT);
  emit(num, b, { nested: true });
  b.push(UEB_MATH.FRAC_LINE, LOUIS_NO_CONTRACT);
  emit(den, b, { nested: true });
  b.push(UEB_MATH.FRAC_CLOSE, LOUIS_NO_CONTRACT);
}

function emitOperator(node: MathNode, b: Builder, ctx: Ctx): void {
  const t = tokenText(node);
  if (!t) return;
  // Check the print sign before normalizing: ⟨ ⟩ become < > but are brackets, not comparisons.
  if (!ctx.nested && COMPARISON.has(node.text.trim())) {
    b.space();
    b.push(t, LOUIS_NO_CONTRACT);
    b.push(' ', LOUIS_NO_CONTRACT);
    return;
  }
  b.push(t, LOUIS_NO_CONTRACT);
}

function emitRow(children: MathNode[], b: Builder, ctx: Ctx): void {
  const k = children.filter((c) => !isIgnorable(c));
  for (let i = 0; i < k.length; i++) {
    const c = k[i];
    const next = k[i + 1];
    if (isFunctionApplication(c)) continue;
    if (isWhitespace(c) && k[i - 1] && next && isWholeNumber(k[i - 1]) && isWholeNumber(next)) {
      continue; // 1\,000: thin space as a digit-group separator
    }
    if (c.tag === 'mo' && tokenText(c) === ',' && !ctx.nested) {
      // 1,000 keeps its numeric comma; a list comma (x, y) is followed by a space.
      const prev = k[i - 1];
      const nextDigits = next ? isWholeNumber(next) : null;
      const thousands = prev && isWholeNumber(prev) && nextDigits && nextDigits.length === 3;
      b.push(',', LOUIS_NO_CONTRACT);
      if (!thousands && next) b.push(' ', LOUIS_NO_CONTRACT);
      continue;
    }
    emit(c, b, ctx);
    // sin x, log x: a space after a function name unless brackets follow.
    if (next && (isFunctionApplication(next) || endsWithFunctionApplication(c))) {
      const after = isFunctionApplication(next) ? k[i + 2] : next;
      const afterText = after && after.tag === 'mo' ? tokenText(after) : '';
      if (after && !OPEN_FENCE.has(afterText) && !ctx.nested) b.space();
    }
  }
}

function emitTable(node: MathNode, b: Builder, ctx: Ctx): void {
  // Spatial arrays have no linear UEB form; read row by row, cells separated by spaces.
  const rows = kids(node).filter((r) => r.tag === 'mtr' || r.tag === 'mlabeledtr');
  rows.forEach((row, ri) => {
    const cells = kids(row).filter((c) => c.tag === 'mtd');
    const nonEmpty = cells.filter((c) => kids(c).some((k) => !isEmptyRow(k)));
    if (nonEmpty.length === 0) return;
    if (ri > 0) b.space();
    nonEmpty.forEach((cell, ci) => {
      if (ci > 0) b.space();
      emitRow(kids(cell), b, ctx);
    });
  });
}

function isWhitespace(node: MathNode): boolean {
  return (node.tag === 'mtext' && !node.text.trim()) || node.tag === 'mspace';
}

function isEmptyRow(node: MathNode): boolean {
  if (ROW_LIKE.has(node.tag)) return kids(node).every(isEmptyRow);
  return isIgnorable(node);
}

/** Linearize a parsed `<math>` tree for liblouis UEB translation. */
export function mathNodeToUebLinear(math: MathNode): UebMathLinear {
  const b = new Builder();
  emitRow(kids(math), b, { nested: false });
  // Trim spaces a comparison sign may have left at the ends.
  let start = 0;
  let end = b.text.length;
  while (start < end && b.text[start] === ' ') start++;
  while (end > start && b.text[end - 1] === ' ') end--;
  return {
    text: b.text.slice(start, end),
    typeform: b.typeform.slice(start, end),
    endsInRawNumeric: b.rawNumeric,
  };
}

/**
 * Linearize a MathML string (e.g. KaTeX `output: 'mathml'`). Null when it has
 * no `<math>` element (KaTeX renders a TeX syntax error as an HTML span).
 */
export function mathmlToUebLinear(mathml: string): UebMathLinear | null {
  const math = parseMathML(mathml);
  return math ? mathNodeToUebLinear(math) : null;
}

/**
 * liblouis table for UEB math: the document's UEB table when it is one, so
 * grade 1 indicators match the surrounding text; otherwise Grade 2 (whose
 * extra grade 1 indicators are never wrong in either grade).
 */
export function uebMathTableFor(textTable: string): string {
  return textTable === 'en-ueb-g1.ctb' ? 'en-ueb-g1.ctb' : 'en-ueb-g2.ctb';
}
