/**
 * braille.worker.ts — ES module Web Worker (Vite worker format: 'es').
 *
 * Loading strategy
 * ─────────────────
 * Scripts are loaded via fetch() instead of importScripts() so this file
 * can run as a proper ES module worker. On first run the worker:
 *
 *   1. Fetches public/wasm/liblouis.wasm (must be real WASM magic
 *      0x00 0x61 0x73 0x6D) and instantiates it via the Emscripten
 *      MODULARIZE factory from public/wasm/liblouis.js.
 *   2. Fetches and executes public/wasm/easy-api.js.
 *   3. Enables on-demand table loading from public/tables/.
 *
 * Heavy-text chunking
 * ────────────────────
 * Texts above CHUNK_THRESHOLD characters are split into chunks at paragraph
 * boundaries (or by character count as a fallback). Each chunk is translated
 * independently and joined. PROGRESS messages are sent after each chunk so
 * the UI can render a live progress bar.
 *
 * Message protocol  (main → worker):
 *   { type: 'TRANSLATE', text, table?, mathCode?, cellsPerRow? }
 *   { type: 'CONVERT_MATH_ONLY', text, mathCode? }
 *   { type: 'BACK_TRANSLATE', text: brf, table? }
 *
 * Math: LaTeX → KaTeX MathML, then
 *   Nemeth → Speech Rule Engine, wrapped in UEB Nemeth indicators;
 *   UEB    → utils/uebMath linear form → liblouis en-ueb-g1/g2 (en-ueb-math.ctb).
 *
 * Message protocol  (worker → main):
 *   { type: 'READY' }
 *   { type: 'RESULT',   result: string, sourceText: string }
 *   { type: 'CONVERT_MATH_RESULT', result: string }
 *   { type: 'BACK_TRANSLATE_RESULT', plainText: string, brf: string }
 *   { type: 'PROGRESS', percent: number }   // 0–100, during chunked jobs
 *   { type: 'ERROR',    error:  string }
 */

// ─── Type shims for globals set by the loaded scripts ───────────────────────

interface TranslateResult {
  output: string;
  outputPos: number[];
}

interface BackTranslateResult {
  output: string;
  typeform: number[];
}

interface LiblouisEasyApi {
  setLiblouisBuild(capi: object): void;
  translateString(
    table: string,
    text: string,
    backtranslate?: boolean,
    typeform?: number[],
  ): string | null;
  translate(table: string, text: string, typeform?: number[]): TranslateResult | null;
  backTranslate(table: string, brf: string): BackTranslateResult | null;
  backTranslateString(table: string, brf: string): string | null;
  hyphenate?(table: string, text: string): string | null;
  enableOnDemandTableLoading(url: string): void;
  setLogLevel(level: number): void;
}

export interface WordMapData {
  srcToBrf: number[];
  srcToBrfEnd: number[];
}

interface LiblouisModule {
  calledRun?: boolean;
  onRuntimeInitialized?: () => void;
  FS: {
    lookup: unknown;
    createLazyFile: (...args: unknown[]) => unknown;
  };
  ccall: (...args: unknown[]) => unknown;
  addFunction?: (...args: unknown[]) => number;
  removeFunction?: (...args: unknown[]) => void;
}

type LiblouisFactory = (moduleArg?: {
  wasmBinary?: ArrayBuffer;
  locateFile?: (path: string, prefix: string) => string;
}) => Promise<LiblouisModule>;

// ─── Chunking constants ───────────────────────────────────────────────────────

/**
 * Texts shorter than this are translated in a single call (no progress events).
 * Texts at or above this are split for streaming progress feedback.
 * ~5 000 chars ≈ 900 words — a comfortable chunk for liblouis.
 */
const CHUNK_THRESHOLD = 5_000;
const CHUNK_MAX_SIZE = 5_000;

/**
 * Split `text` into chunks no larger than `maxSize`, breaking preferentially
 * at double-newline (paragraph) boundaries, then single-newline boundaries,
 * then at the hard character limit.
 *
 * The BRF separators between chunks are determined by whatever whitespace the
 * source text already contains at the split point — no synthetic newlines are
 * inserted, so the translated output mirrors the source structure.
 */
function splitIntoChunks(text: string, maxSize = CHUNK_MAX_SIZE): string[] {
  if (text.length <= maxSize) return [text];

  const chunks: string[] = [];
  let start = 0;

  while (start < text.length) {
    let end = start + maxSize;

    if (end >= text.length) {
      chunks.push(text.slice(start));
      break;
    }

    // Prefer a paragraph break (double newline) within the window
    const paraBreak = text.lastIndexOf('\n\n', end);
    if (paraBreak > start) {
      end = paraBreak + 2; // include both newline characters
    } else {
      // Fall back to any single newline
      const lineBreak = text.lastIndexOf('\n', end);
      if (lineBreak > start) {
        end = lineBreak + 1;
      }
      // Otherwise accept the hard boundary at maxSize
    }

    chunks.push(text.slice(start, end));
    start = end;
  }

  return chunks;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Fetch a URL and execute the response body as a classic script.
 *
 * Used for UMD wrappers (easy-api) that assign onto `self` themselves.
 * Note: `new Function(src)` does NOT put top-level `var` onto `self` — that
 * only happens for real classic scripts / importScripts. Callers that need a
 * value declared with `var` must return it explicitly (see loadEmscriptenFactory).
 */
async function execRemoteScript(url: string): Promise<void> {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to fetch ${url} — HTTP ${resp.status}`);
  }
  const src = await resp.text();
  new Function(src).call(self);
}

/**
 * Load Emscripten MODULARIZE glue (`var EXPORT_NAME = factory`).
 *
 * The glue's UMD footer only assigns `module.exports` / AMD — there is no
 * `globalThis.EXPORT_NAME = …` fallback. Under `new Function`, the top-level
 * `var` is function-local, so we return it explicitly.
 */
async function loadEmscriptenFactory(
  url: string,
  exportName: string
): Promise<LiblouisFactory> {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to fetch ${url} — HTTP ${resp.status}`);
  }
  const src = await resp.text();
  const factory = new Function(
    `${src}\n; return typeof ${exportName} !== "undefined" ? ${exportName} : undefined;`
  )() as LiblouisFactory | undefined;
  if (typeof factory !== 'function') {
    throw new Error(`${url} did not expose ${exportName} factory`);
  }
  (self as unknown as Record<string, unknown>)[exportName] = factory;
  return factory;
}

// ─── Initialisation ──────────────────────────────────────────────────────────

const BASE = (import.meta.env.BASE_URL as string).replace(/\/$/, '');

let ready = false;
let liblouis: LiblouisEasyApi | undefined;

async function init(): Promise<void> {
  // ── Step 1: load real WASM via MODULARIZE factory ────────────────────────
  const wasmUrl = `${BASE}/wasm/liblouis.wasm`;
  const wasmResp = await fetch(wasmUrl);
  if (!wasmResp.ok) {
    throw new Error(
      `Cannot load liblouis build from ${wasmUrl} (HTTP ${wasmResp.status}). ` +
        `Run "./client/scripts/build-liblouis/build.sh --install" first.`
    );
  }

  const rawBuffer = await wasmResp.arrayBuffer();
  const header = new Uint8Array(rawBuffer, 0, 4);
  const isRealWasm =
    header[0] === 0x00 &&
    header[1] === 0x61 &&
    header[2] === 0x73 &&
    header[3] === 0x6d;

  if (!isRealWasm) {
    throw new Error(
      'public/wasm/liblouis.wasm is not a WebAssembly binary. ' +
        'Rebuild with ./client/scripts/build-liblouis/build.sh --install'
    );
  }

  const factory = await loadEmscriptenFactory(
    `${BASE}/wasm/liblouis.js`,
    'liblouis_emscripten'
  );

  const capi = await factory({
    wasmBinary: rawBuffer,
    locateFile: (path) => `${BASE}/wasm/${path}`,
  });

  // ── Step 2: load the Easy API wrapper ───────────────────────────────────
  await execRemoteScript(`${BASE}/wasm/easy-api.js`);

  // ── Step 3: wire up and configure the Easy API ───────────────────────────
  liblouis = (self as unknown as Record<string, unknown>)['liblouis'] as LiblouisEasyApi;
  if (
    !liblouis ||
    typeof liblouis.translateString !== 'function' ||
    typeof liblouis.backTranslate !== 'function'
  ) {
    throw new Error('easy-api.js did not expose a full liblouis instance on self');
  }

  liblouis.setLiblouisBuild(capi);

  liblouis.setLogLevel(30000); // suppress debug noise; keep WARN+
  liblouis.enableOnDemandTableLoading(`${BASE}/tables/`);

  ready = true;
  self.postMessage({ type: 'READY' });
  console.info('[braille-worker] ready (liblouis WASM)');
}

// ─── KaTeX & SRE Imports ──────────────────────────────────────────────────────
import katex from 'katex';
// Must come before speech-rule-engine: points SRE at public/sre/mathmaps/.
import './sreConfig';
// @ts-expect-error - no types available for speech-rule-engine
import * as sre from 'speech-rule-engine';
import {
  NEMETH_INDICATOR_PAD,
  UEB_NEMETH_CLOSE_ASCII,
  UEB_NEMETH_OPEN_ASCII,
  unicodeBrailleToAscii,
} from '../utils/braille';
import {
  isMathCode,
  NEMETH_BACK_TRANSLATE_TABLE,
  SRE_NEMETH_SETUP,
  wrapMathBrailleForLiteraryContext,
  type MathCode,
} from '../utils/mathBraille';
import { mathmlToUebLinear, uebMathTableFor } from '../utils/uebMath';
import {
  isPrintTableFenceParams,
  parsePrintTableFence,
} from '../types/table';
import { flattenPrintTable, formatTableSpecToBrf } from '../utils/tableBraille';
import { DEFAULT_TABLE } from '../utils/tableRegistry';
import { documentChunkRegex, fenceBodyLines, mathOnlyRegex } from '../utils/blockFences';
import { parseTypeformMarkup, serializeTypeformMarkup } from '../utils/typeformMarkup';
import {
  encodeParagraphIndentBrfPrefix,
  parseParagraphIndentPrefix,
} from '../utils/paragraphIndent';
import { restoreUebOpenQuoteFromHis } from '../utils/uebBackTranslate';

const DEFAULT_CELLS_PER_ROW = 40;

// SRE produces Nemeth only; UEB math goes through liblouis (translateUebMath).
let sreNemethReady = false;

async function ensureSreNemethReady() {
  if (sreNemethReady) return;
  await sre.setupEngine({ ...SRE_NEMETH_SETUP });
  sreNemethReady = true;
}

// ─── Math Pipeline Helpers ──────────────────────────────────────────────────

/**
 * Strips the outer <math> tag namespace and display attributes from MathML
 */
function cleanMathML(mathml: string): string {
  // Isolate just the <math>...</math> block, KaTeX wraps it with HTML spans
  const match = mathml.match(/<math[^>]*>([\s\S]*?)<\/math>/i);
  if (!match) return mathml;

  // Let's preserve the whole math tag but remove namespaces to be safe
  const cleaned = `<math>${match[1]}</math>`;
  return cleaned;
}

/**
 * UEB math: KaTeX MathML → linear form with en-ueb-math.ctb markers →
 * liblouis, using the document's UEB grade so grade 1 indicators match.
 */
function translateUebMath(latex: string, textTable: string): string {
  const mathml = katex.renderToString(latex, { output: 'mathml', throwOnError: false });
  const linear = mathmlToUebLinear(mathml);
  if (!linear) return `[Math Error: ${latex}]`;
  if (!linear.text) return '';
  const braille = liblouis!.translateString(uebMathTableFor(textTable), linear.text, false, linear.typeform);
  return braille ?? `[Math Error: ${latex}]`;
}

/**
 * Translates LaTeX math into Nemeth (KaTeX + SRE) or UEB (KaTeX + liblouis).
 * liblouis `nemeth.ctb` is not used for forward Nemeth (back-translate only).
 */
async function translateMath(latex: string, mathCode: MathCode, textTable: string): Promise<string> {
  try {
    if (mathCode === 'ueb') return translateUebMath(latex, textTable);
    await ensureSreNemethReady();

    // 1. Convert LaTeX to MathML string
    const katexHtml = katex.renderToString(latex, {
      output: 'mathml', // Only give us the MathML
      throwOnError: false,
    });

    // 2. Clean the MathML (KaTeX still mixes some HTML in the output sometimes, or at least wrapper spans)
    const cleanXml = cleanMathML(katexHtml);

    // 3. Translate using Speech Rule Engine (Nemeth), not lou_translate
    const result = sre.toSpeech(cleanXml);
    return wrapMathBrailleForLiteraryContext(result || '', 'nemeth');
  } catch (err) {
    console.warn('[braille-worker] Math translation failed:', err, latex);
    return `[Math Error: ${latex}]`;
  }
}

const SOFT_LINE_BREAK_CR = '\r';
const LEGACY_SOFT_LINE_LS = '\u2028';

// ─── Position-aware translation (for highlight mapping) ──────────────────────

interface TextWithPositions {
  output: string;
  outputPos: number[];
}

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
  line: string,
  table: string,
): { output: string; outputPos: number[] } {
  const { indent, rest, markerLength } = parseParagraphIndentPrefix(line);
  const forTranslate = rest
    .replaceAll(SOFT_LINE_BREAK_CR, ' ')
    .replaceAll(LEGACY_SOFT_LINE_LS, ' ');
  if (!forTranslate) {
    return { output: '', outputPos: new Array<number>(line.length).fill(-1) };
  }

  const parsed = parseTypeformMarkup(forTranslate);
  const result = liblouis!.translate(table, parsed.plain, parsed.typeform);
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

  const translated =
    liblouis!.translateString(table, parsed.plain, false, parsed.typeform) || '';
  return { output: prefix + translated, outputPos: linePos };
}

function translateTextWithPositions(text: string, table: string): TextWithPositions {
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
      const { output, outputPos: linePos } = translateLineWithTypeform(line, table);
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

function translateTextWithPositionsAndFormFeeds(text: string, table: string): TextWithPositions {
  if (!text) return { output: '', outputPos: [] };
  if (!text.includes('\f')) return translateTextWithPositions(text, table);

  const outputPos = new Array<number>(text.length).fill(-1);
  const parts = text.split('\f');
  const resultParts: string[] = [];
  let srcOffset = 0;
  let outOffset = 0;

  for (let pi = 0; pi < parts.length; pi++) {
    const { output, outputPos: partPos } = translateTextWithPositions(parts[pi], table);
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

function prefixPreformattedLines(body: string): string {
  const lines = body.split('\n');
  return '\n' + lines.map((l) => '\u0001' + l).join('\n') + '\n';
}

function translateTableCellText(text: string, textTable: string): string {
  if (!text.trim()) return '';
  try {
    const { rest } = parseParagraphIndentPrefix(text);
    const parsed = parseTypeformMarkup(rest);
    return liblouis!.translateString(textTable, parsed.plain, false, parsed.typeform) || text;
  } catch {
    return text;
  }
}

async function previewTableFence(
  params: string,
  body: string,
  textTable: string,
  cellsPerRow: number,
): Promise<string> {
  if (!isPrintTableFenceParams(params)) {
    return prefixPreformattedLines(body);
  }
  const spec = parsePrintTableFence(params, body);
  if (!spec) {
    return prefixPreformattedLines(body);
  }
  const result = await formatTableSpecToBrf(
    spec,
    (s) => translateTableCellText(s, textTable),
    cellsPerRow,
  );
  const brf = result.brf.replace(/\n+$/, '');
  if (!brf.trim()) {
    return prefixPreformattedLines(
      translateTableCellText(flattenPrintTable(spec.cells), textTable),
    );
  }
  return prefixPreformattedLines(brf);
}

async function translateDocumentWithMathAndPositions(
  text: string,
  textTable: string,
  mathCode: MathCode,
  cellsPerRow: number,
): Promise<{ result: string; outputPos: number[] }> {
  if (!liblouis) return { result: '', outputPos: [] };

  const outputPos = new Array<number>(text.length).fill(-1);
  const chunkRegex = documentChunkRegex();

  let result = '';
  let lastIndex = 0;
  let match;

  while ((match = chunkRegex.exec(text)) !== null) {
    const textBefore = text.slice(lastIndex, match.index);
    if (textBefore) {
      const seg = translateTextWithPositionsAndFormFeeds(textBefore, textTable);
      for (let i = 0; i < textBefore.length; i++) {
        if (seg.outputPos[i] >= 0) {
          outputPos[lastIndex + i] = seg.outputPos[i] + result.length;
        }
      }
      result += seg.output;
    }

    const matchStart = match.index;
    const matchLen = match[0].length;

    if (match[12] !== undefined) {
      // Jumbo / large-print block: translate the inner text to BRF format (ASCII braille),
      // tagged with the jumbo marker + font size so the preview renders it as big print/braille.
      const params = match[13] ?? '';
      const sizeMatch = params.match(/size\s*=\s*(\d+)/);
      const jumboSize = sizeMatch ? sizeMatch[1] : '48';
      const lines = fenceBodyLines(match[14]);
      const translatedLines: string[] = [];
      for (const l of lines) {
        if (!l.trim()) {
          translatedLines.push('');
        } else {
          const parsed = parseTypeformMarkup(l);
          const translated =
            liblouis!.translateString(textTable, parsed.plain, false, parsed.typeform) || '';
          translatedLines.push(translated);
        }
      }
      const jumboContent = '\n' + translatedLines.map(l => '\u0002' + jumboSize + '\u0002' + l).join('\n') + '\n';
      for (let i = 0; i < matchLen; i++) {
        outputPos[matchStart + i] = result.length + Math.floor(i * jumboContent.length / matchLen);
      }
      result += jumboContent;
    } else if (match[9] !== undefined) {
      const tableContent = await previewTableFence(
        match[10] ?? '',
        fenceBodyLines(match[11] ?? '').join('\n'),
        textTable,
        cellsPerRow,
      );
      for (let i = 0; i < matchLen; i++) {
        outputPos[matchStart + i] = result.length + Math.floor(i * tableContent.length / matchLen);
      }
      result += tableContent;
    } else if (match[7] !== undefined) {
      const lines = fenceBodyLines(match[8]);
      const graphicContent = '\n' + lines.map(l => '\u0001' + l).join('\n') + '\n';
      for (let i = 0; i < matchLen; i++) {
        outputPos[matchStart + i] = result.length + Math.floor(i * graphicContent.length / matchLen);
      }
      result += graphicContent;
    } else if (match[5] !== undefined) {
      const lines = fenceBodyLines(match[6]);
      const chartContent = '\n' + lines.map(l => '\u0001' + l).join('\n') + '\n';
      for (let i = 0; i < matchLen; i++) {
        outputPos[matchStart + i] = result.length + Math.floor(i * chartContent.length / matchLen);
      }
      result += chartContent;
    } else {
      const latex = match[2] !== undefined ? match[2] : match[4];
      const mathResult = await translateMath(latex, mathCode, textTable);
      for (let i = 0; i < matchLen; i++) {
        outputPos[matchStart + i] = result.length + Math.floor(i * mathResult.length / matchLen);
      }
      result += mathResult;
    }

    lastIndex = chunkRegex.lastIndex;
  }

  const remainingText = text.slice(lastIndex);
  if (remainingText) {
    const seg = translateTextWithPositionsAndFormFeeds(remainingText, textTable);
    for (let i = 0; i < remainingText.length; i++) {
      if (seg.outputPos[i] >= 0) {
        outputPos[lastIndex + i] = seg.outputPos[i] + result.length;
      }
    }
    result += seg.output;
  }

  return { result: unicodeBrailleToAscii(result), outputPos };
}

function buildWordMap(sourceText: string, brfText: string, outputPos: number[]): WordMapData {
  const srcWords: { start: number; end: number }[] = [];
  const brfWords: { start: number; end: number }[] = [];
  const wordRe = /\S+/g;
  let m: RegExpExecArray | null;

  while ((m = wordRe.exec(sourceText)) !== null) {
    srcWords.push({ start: m.index, end: m.index + m[0].length });
  }
  wordRe.lastIndex = 0;
  while ((m = wordRe.exec(brfText)) !== null) {
    brfWords.push({ start: m.index, end: m.index + m[0].length });
  }

  const N = srcWords.length;
  const M = brfWords.length;

  if (N === 0 || M === 0) {
    return { srcToBrf: [], srcToBrfEnd: [] };
  }

  const srcToBrf = new Array<number>(N);
  const srcToBrfEnd = new Array<number>(N);

  for (let i = 0; i < N; i++) {
    const sw = srcWords[i];
    let minBrfPos = Infinity;
    let maxBrfPos = -1;

    for (let c = sw.start; c < sw.end; c++) {
      if (c < outputPos.length && outputPos[c] >= 0) {
        if (outputPos[c] < minBrfPos) minBrfPos = outputPos[c];
        if (outputPos[c] > maxBrfPos) maxBrfPos = outputPos[c];
      }
    }

    if (minBrfPos === Infinity) {
      const fallback = Math.min(M - 1, Math.floor(i * M / N));
      srcToBrf[i] = fallback;
      srcToBrfEnd[i] = fallback;
      continue;
    }

    let first = -1;
    let last = -1;
    for (let j = 0; j < M; j++) {
      const bw = brfWords[j];
      if (bw.start <= maxBrfPos && bw.end > minBrfPos) {
        if (first === -1) first = j;
        last = j;
      }
      if (bw.start > maxBrfPos) break;
    }

    if (first >= 0) {
      srcToBrf[i] = first;
      srcToBrfEnd[i] = last;
    } else {
      const fallback = Math.min(M - 1, Math.floor(i * M / N));
      srcToBrf[i] = fallback;
      srcToBrfEnd[i] = fallback;
    }
  }

  return { srcToBrf, srcToBrfEnd };
}

/**
 * Back-translates ASCII BRF line-by-line so newlines match the source file.
 * Grade 2 / contractions are not guaranteed to round-trip to the original prose.
 */
/**
 * Cleans up LibLouisUTDML semantic prefixes (like ^#, ^+, ^.K) from Nemeth back-translation.
 */
function cleanNemethBackTranslation(text: string): string {
  if (!text) return '';
  // 1. Convert Nemeth equals sign: ^.K or ^.k -> =
  let result = text.replace(/\^\.[kK]/g, '=');
  // 2. Remove Nemeth numeric indicator: ^#
  result = result.replace(/\^#/g, '');
  // 3. Clean up other standard prefixed operators/symbols (e.g. ^+ -> +, ^- -> -)
  result = result.replace(/\^([+\-*/()<>,'";:!_~`&?{}|=])/g, '$1');
  return result;
}

/**
 * Resolves a table for back-translating standard North American Braille ASCII (BRF).
 * Prepending `en-us-brf.dis` ensures that standard 6-dot Braille ASCII (0x20..0x5F,
 * including uppercase A-Z, [, \, ], @) is decoded without 8-dot computer braille (dot 7)
 * artifacts such as `\124567/`, `\2467/`, `\12567/`, and broken contractions.
 */
function resolveBackTranslateTable(table: string): string {
  if (table.includes('.dis')) return table;
  return `en-us-brf.dis,${table}`;
}

/**
 * Back-translates ASCII BRF line-by-line so newlines match the source file.
 * Grade 2 / contractions are not guaranteed to round-trip to the original prose.
 */
function backTranslateTextPreservingNewlines(brf: string, table: string): string {
  if (!brf) return '';
  if (brf.includes('\f')) {
    return brf
      .split('\f')
      .map(seg => backTranslateTextPreservingNewlines(seg, table))
      .join('\f');
  }
  const resolvedTable = resolveBackTranslateTable(table);
  const lines = brf.split('\n');
  return lines.map(line => {
    if (!line) return '';
    const hasCR = line.endsWith('\r');
    const cleanLine = hasCR ? line.slice(0, -1) : line;
    if (!cleanLine) return hasCR ? '\r' : '';
    const result = liblouis!.backTranslate(resolvedTable, cleanLine);
    let plain = result?.output || '';
    if (table === NEMETH_BACK_TRANSLATE_TABLE) {
      plain = cleanNemethBackTranslation(plain);
    } else {
      if (result?.typeform?.length) {
        plain = serializeTypeformMarkup(plain, result.typeform);
      }
      // In UEB, dots 2-3-6 (`8`) followed by space is an open quote followed by a space,
      // but liblouis's legacy fallback translates standalone 2-3-6 as `his`.
      // If a line starts with `his ` and ends with `"`, restore the opening quote.
      plain = restoreUebOpenQuoteFromHis(plain);
    }
    return hasCR ? plain + '\r' : plain;
  }).join('\n');
}

/**
 * Finds UEB Nemeth passage markers (Unicode or ASCII BRF), splits literary vs Nemeth body,
 * and back-translates each with the appropriate table.
 */
function splitNemethAsciiPassages(asciiBrf: string): Array<{ kind: 'lit' | 'nemeth'; text: string }> {
  const head = UEB_NEMETH_OPEN_ASCII + NEMETH_INDICATOR_PAD;
  const tail = NEMETH_INDICATOR_PAD + UEB_NEMETH_CLOSE_ASCII;
  const segments: Array<{ kind: 'lit' | 'nemeth'; text: string }> = [];
  let i = 0;
  while (i < asciiBrf.length) {
    const start = asciiBrf.indexOf(head, i);
    if (start === -1) {
      if (i < asciiBrf.length) {
        segments.push({ kind: 'lit', text: asciiBrf.slice(i) });
      }
      break;
    }
    if (start > i) {
      segments.push({ kind: 'lit', text: asciiBrf.slice(i, start) });
    }
    const afterOpen = start + head.length;
    const closeIdx = asciiBrf.indexOf(tail, afterOpen);
    if (closeIdx === -1) {
      segments.push({ kind: 'lit', text: asciiBrf.slice(start) });
      break;
    }
    segments.push({ kind: 'nemeth', text: asciiBrf.slice(afterOpen, closeIdx) });
    i = closeIdx + tail.length;
  }
  return segments;
}

function backTranslateBrfRespectingNemethPassages(brf: string, textTable: string): string {
  const ascii = unicodeBrailleToAscii(brf);
  const head = UEB_NEMETH_OPEN_ASCII + NEMETH_INDICATOR_PAD;
  if (ascii.indexOf(head) === -1) {
    return backTranslateTextPreservingNewlines(ascii, textTable);
  }
  const segments = splitNemethAsciiPassages(ascii);
  let plain = '';
  for (const seg of segments) {
    if (seg.kind === 'lit') {
      plain += backTranslateTextPreservingNewlines(seg.text, textTable);
    } else {
      const n = backTranslateTextPreservingNewlines(seg.text, NEMETH_BACK_TRANSLATE_TABLE);
      plain += n || seg.text;
    }
  }
  return plain;
}

/**
 * Extracts math blocks, translates them to Braille ASCII, and replaces the math
 * blocks in the original text, leaving the non-math text untouched.
 */
async function convertMathOnly(text: string, mathCode: MathCode, textTable: string): Promise<string> {
  // Regex to match block math $$...$$, inline math \(...\), and chart/graphic/table/jumbo blocks
  const mathRegex = mathOnlyRegex();

  let result = '';
  let lastIndex = 0;
  let match;

  while ((match = mathRegex.exec(text)) !== null) {
    // Keep the text *before* the math exactly as it is
    result += text.slice(lastIndex, match.index);

    if (match[5] !== undefined) {
      // Just pass the chart block through untouched
      result += match[5];
    } else if (match[6] !== undefined) {
      // Just pass the graphic block through untouched
      result += match[6];
    } else if (match[7] !== undefined) {
      // Just pass the table block through untouched
      result += match[7];
    } else if (match[8] !== undefined) {
      // Just pass the jumbo (large-print) block through untouched
      result += match[8];
    } else {
      // Determine which capture group matched (block is match[2], inline is match[4])
      const latex = match[2] !== undefined ? match[2] : match[4];

      // Translate the math
      const mathResult = await translateMath(latex, mathCode, textTable);
      result += mathResult;
    }

    lastIndex = mathRegex.lastIndex;
  }

  // Append any remaining text after the last math block
  result += text.slice(lastIndex);

  return unicodeBrailleToAscii(result);
}

// ─── Message handler ─────────────────────────────────────────────────────────

self.addEventListener('message', async (event: MessageEvent) => {
  const {
    type,
    text,
    table = DEFAULT_TABLE,
    mathCode: rawMathCode = 'nemeth',
    cellsPerRow: rawCellsPerRow,
  } = event.data as {
    type?: string;
    text: string;
    table?: string;
    mathCode?: string;
    cellsPerRow?: number;
  };
  const mathCode: MathCode = isMathCode(rawMathCode) ? rawMathCode : 'nemeth';
  const cellsPerRow =
    typeof rawCellsPerRow === 'number' && Number.isFinite(rawCellsPerRow) && rawCellsPerRow >= 10
      ? Math.min(100, Math.floor(rawCellsPerRow))
      : DEFAULT_CELLS_PER_ROW;

  if (!ready || !liblouis) {
    self.postMessage({
      type: 'ERROR',
      error: 'liblouis is not ready yet — wait for the READY message.',
    });
    return;
  }

  if (type === 'BACK_TRANSLATE') {
    const brf = text ?? '';
    try {
      if (!brf.trim()) {
        self.postMessage({ type: 'BACK_TRANSLATE_RESULT', plainText: '', brf });
      } else {
        const plainText = backTranslateBrfRespectingNemethPassages(brf, table);
        const asciiBrf = unicodeBrailleToAscii(brf);
        self.postMessage({ type: 'BACK_TRANSLATE_RESULT', plainText, brf: asciiBrf });
      }
    } catch (err) {
      self.postMessage({
        type: 'ERROR',
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (!text || !text.trim()) {
    self.postMessage({ type: 'RESULT', result: '', sourceText: text });
    return;
  }

  try {
    if (type === 'CONVERT_MATH_ONLY') {
      const result = await convertMathOnly(text, mathCode, table);
      self.postMessage({ type: 'CONVERT_MATH_RESULT', result });
    } else if (text.length <= CHUNK_THRESHOLD) {
      const { result, outputPos } = await translateDocumentWithMathAndPositions(text, table, mathCode, cellsPerRow);
      const wordMap = buildWordMap(text, result, outputPos);
      self.postMessage({ type: 'RESULT', result, sourceText: text, wordMap });
    } else {
      const chunks = splitIntoChunks(text);
      const results: string[] = [];
      const globalOutputPos = new Array<number>(text.length).fill(-1);
      let srcOffset = 0;
      let outOffset = 0;

      for (let i = 0; i < chunks.length; i++) {
        const { result, outputPos } = await translateDocumentWithMathAndPositions(chunks[i], table, mathCode, cellsPerRow);
        for (let j = 0; j < chunks[i].length; j++) {
          if (outputPos[j] >= 0) {
            globalOutputPos[srcOffset + j] = outputPos[j] + outOffset;
          }
        }
        srcOffset += chunks[i].length;
        outOffset += result.length;
        results.push(result);

        const percent = Math.round(((i + 1) / chunks.length) * 100);
        self.postMessage({ type: 'PROGRESS', percent });
      }

      const fullResult = results.join('');
      const wordMap = buildWordMap(text, fullResult, globalOutputPos);
      self.postMessage({ type: 'RESULT', result: fullResult, sourceText: text, wordMap });
    }
  } catch (err) {
    self.postMessage({
      type: 'ERROR',
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

// Kick off initialisation immediately on worker start.
init().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error('[braille-worker] init failed:', msg);
  self.postMessage({ type: 'ERROR', error: `Worker init failed: ${msg}` });
});

