/**
 * Loads the app's real liblouis WASM and its Easy API wrapper
 * (public/wasm/liblouis.{js,wasm} + easy-api.js) in Node for tests, with every
 * table from public/tables/ written into the WASM file system.
 *
 * Not a test file itself (vitest only runs *.test.ts).
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'fs';
import { resolve, dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import type { PositionedLiblouis } from './positionedTranslation';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const wasmDir = resolve(root, 'public/wasm');
const tablesDir = resolve(root, 'public/tables');

interface LiblouisModule {
  FS: { writeFile: (path: string, data: Uint8Array) => void };
}

export interface NodeLiblouis extends PositionedLiblouis {
  setLiblouisBuild(capi: object): void;
  setLogLevel(level: number): void;
}

export async function loadLiblouisForNode(): Promise<NodeLiblouis> {
  const tmpDir = resolve(root, 'node_modules/.cache/liblouis-node');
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
  const capi = await factory({
    wasmBinary: readFileSync(resolve(wasmDir, 'liblouis.wasm')),
    locateFile: (p) => resolve(wasmDir, p),
  });
  for (const name of readdirSync(tablesDir)) {
    capi.FS.writeFile('/' + name, new Uint8Array(readFileSync(join(tablesDir, name))));
  }

  // easy-api.js is a UMD wrapper. Under Node it would mount public/tables with
  // NODEFS, which this WASM build lacks; a `window` parameter makes it take the
  // browser path, and the tables are already in the file system above.
  const lou = {} as NodeLiblouis;
  new Function('exports', 'window', readFileSync(resolve(wasmDir, 'easy-api.js'), 'utf8'))(lou, {});
  lou.setLiblouisBuild(capi);
  lou.setLogLevel(30000);
  return lou;
}
