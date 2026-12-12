#!/usr/bin/env node
/**
 * Copies Speech Rule Engine's math rule files (lib/mathmaps/*.json) into
 * public/sre/mathmaps/ so live $$…$$ math braille loads them from the app
 * origin. SRE's browser default is cdn.jsdelivr.net, which school networks
 * often block; without these files math braille comes out blank.
 * The worker points SRE here in src/workers/sreConfig.ts.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'fs';
import { dirname, resolve, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

function findSre() {
  const candidates = [
    resolve(__dirname, '..', 'node_modules', 'speech-rule-engine'),
    resolve(__dirname, '..', '..', 'node_modules', 'speech-rule-engine'),
  ];
  for (const c of candidates) {
    if (existsSync(join(c, 'package.json'))) return c;
  }
  throw new Error('speech-rule-engine not found — run npm install first');
}

const srcDir = join(findSre(), 'lib', 'mathmaps');
const outDir = resolve(__dirname, '..', 'public', 'sre', 'mathmaps');
mkdirSync(outDir, { recursive: true });

let copied = 0;
for (const name of readdirSync(srcDir)) {
  if (!name.endsWith('.json')) continue;
  copyFileSync(join(srcDir, name), join(outDir, name));
  copied++;
}

// The worker uses these three (see sreSetupForMathCode in src/utils/mathBraille.ts).
for (const required of ['base.json', 'en.json', 'nemeth.json']) {
  if (!existsSync(join(outDir, required))) {
    throw new Error(`setup-sre-mathmaps: ${required} missing from ${srcDir}`);
  }
}

console.log(`setup-sre-mathmaps: copied ${copied} file(s) to public/sre/mathmaps/`);
