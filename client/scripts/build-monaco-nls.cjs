#!/usr/bin/env node
/**
 * Regenerates src/i18n/monaco/{de,es,fr,ru,zh}.json from the language packs
 * that ship with monaco-editor. Run after upgrading monaco-editor:
 *
 *   node scripts/build-monaco-nls.cjs
 *
 * Monaco's packs are arrays indexed by message number, which only its AMD
 * build uses. The ESM build (what Vite bundles) calls localize() with the
 * English text, so this pairs each number with its English text from the AMD
 * build and writes English → translation maps, keeping only strings the ESM
 * build uses.
 *
 * ar.json, pt.json and ur.json are written by hand (Monaco has no packs for
 * them) and are not touched by this script.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const MONACO = path.dirname(require.resolve('monaco-editor/package.json'));
const OUT = path.join(__dirname, '..', 'src', 'i18n', 'monaco');
// Our UI locale id → Monaco's pack name
const LANGS = { de: 'de', es: 'es', fr: 'fr', ru: 'ru', zh: 'zh-cn' };

const STRING_LITERAL = String.raw`("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\x60(?:[^\x60\\$]|\\.)*\x60)`;
const evalLiteral = (source) => vm.runInNewContext(source);

// 1. Message number → English, from the AMD build.
const amd = fs.readFileSync(path.join(MONACO, 'dev/vs/editor/editor.main.js'), 'utf8');
const english = new Map();
for (const m of amd.matchAll(new RegExp(String.raw`\blocalize2?\((\d+),\s*` + STRING_LITERAL, 'g'))) {
  english.set(Number(m[1]), evalLiteral(m[2]));
}

// 2. English strings the ESM build passes to localize() / localize2().
const used = new Set();
const esmCall = new RegExp(String.raw`\blocalize2?\(\s*(?:'[^']*'|"[^"]*"|\{[^}]*\})\s*,\s*` + STRING_LITERAL, 'g');
(function walk(dir) {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isDirectory()) walk(file);
    else if (file.endsWith('.js')) {
      for (const m of fs.readFileSync(file, 'utf8').matchAll(esmCall)) used.add(evalLiteral(m[1]));
    }
  }
})(path.join(MONACO, 'esm/vs'));

if (english.size === 0 || used.size === 0) {
  throw new Error('No Monaco messages found; the monaco-editor build layout may have changed.');
}

// 3. One English → translation map per language.
for (const [ours, theirs] of Object.entries(LANGS)) {
  const sandbox = { globalThis: {} };
  sandbox.define = (_deps, factory) => factory();
  vm.runInNewContext(fs.readFileSync(path.join(MONACO, `dev/vs/nls.messages.${theirs}.js`), 'utf8'), sandbox);
  const translated = sandbox.globalThis._VSCODE_NLS_MESSAGES;
  const map = {};
  for (const [index, source] of english) {
    const text = translated[index];
    if (!used.has(source) || typeof text !== 'string' || text === source || source in map) continue;
    map[source] = text;
  }
  fs.writeFileSync(path.join(OUT, `${ours}.json`), JSON.stringify(map) + '\n');
  console.log(`${ours}.json: ${Object.keys(map).length} strings`);
}
