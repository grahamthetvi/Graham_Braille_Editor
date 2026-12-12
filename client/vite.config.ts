import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import type { Plugin } from 'vite';

/**
 * Monaco's ESM build always shows its own UI strings (find widget, context
 * menu, screen reader messages) in English. This patches its `localize`
 * helpers to look each English string up in `globalThis._GBE_MONACO_NLS`,
 * which src/i18n/monacoNls.ts fills for the user's language before the
 * editor loads.
 */
function monacoLocalization(): Plugin {
  const lookup = (expr: string) => `(globalThis._GBE_MONACO_NLS?.[${expr}] ?? ${expr})`;
  return {
    name: 'graham-monaco-localization',
    enforce: 'pre',
    transform(code, id) {
      if (!/monaco-editor[\\/]esm[\\/]vs[\\/]nls\.js$/.test(id.split('?')[0])) return null;
      const patched = code
        .replace('return _format(message, args);\n}', `return _format(${lookup('message')}, args);\n}`)
        .replace('message = originalMessage;', `message = ${lookup('originalMessage')};`);
      if (!patched.includes('_GBE_MONACO_NLS?.[message]') || !patched.includes('_GBE_MONACO_NLS?.[originalMessage]')) {
        throw new Error('monacoLocalization: monaco-editor/esm/vs/nls.js changed; update the patch in vite.config.ts');
      }
      return { code: patched, map: null };
    },
  };
}

/**
 * COEP `credentialless` enables SharedArrayBuffer / multi-threaded WASM in
 * Chromium and Firefox 119+ without requiring CORP on every CDN subresource
 * (Hugging Face model fetches). `require-corp` would block
 * those. Safari still needs `require-corp` for isolation; GitHub Pages cannot
 * set these headers at all.
 */
export const crossOriginIsolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

// https://vite.dev/config/
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
  server: {
    headers: crossOriginIsolationHeaders,
  },
  preview: {
    headers: crossOriginIsolationHeaders,
  },
  plugins: [
    monacoLocalization(),
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      workbox: {
        // Math braille rules for the locales the worker uses (UEB = en, Nemeth), so $$…$$ works offline.
        // `**/*.js` also covers pdf.js (the lazy pdfjs-dist chunk and its pdf.worker.min-*.js),
        // so PDF import in the tactile canvas works offline.
        globPatterns: ['**/*.{js,css,html,ico,png,svg,wasm,ctb,txt}', 'sre/mathmaps/{base,en,nemeth}.json'],
        // Large on-demand TTS runtimes — fetched only when exporting MP3.
        globIgnores: ['**/ort-*.wasm', '**/espeak-ng-*.wasm', '**/piper_phonemize*'],
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
      },
      manifest: {
        name: 'Graham Braille Editor',
        short_name: 'Braille Editor',
        description: 'Braille Editing & Embossing Suite',
        theme_color: '#2a0a0d',
        background_color: '#2a0a0d',
        display: 'standalone',
      }
    })
  ],

  // Set base to '/' for custom domain deployments.
  // Override via VITE_BASE_URL env var if needed.
  base: process.env.VITE_BASE_URL ?? '/',

  worker: {
    // ES module workers allow static/dynamic imports and fetch()-based loading
    // instead of importScripts(). Required for the WASM-ready braille worker.
    format: 'es',
  },

  optimizeDeps: {
    // Exclude monaco-editor from pre-bundling — it manages its own workers.
    // ONNX / TTS packages are large and load on demand for MP3 export.
    exclude: ['monaco-editor', 'onnxruntime-web', 'kitten-tts-js', 'espeak-ng'],
    // Mammoth is CommonJS; Vite must pre-bundle it or the browser hits `require is not defined`.
    include: ['mammoth'],
  },
  assetsInclude: ['**/*.wasm'],
  build: {
    rollupOptions: {
      output: {
        // Split monaco into its own chunk to keep the main bundle lean. Only
        // Monaco's own files go in it: the startup code must not import this
        // chunk, so Monaco loads after its translations (see src/main.tsx).
        manualChunks(id) {
          if (/[\\/]node_modules[\\/]monaco-editor[\\/]/.test(id)) return 'monaco-editor';
          // Rollup would otherwise fold Vite's dynamic-import helper into the
          // Monaco chunk (Monaco uses it too), making startup load Monaco.
          if (id.includes('vite/preload-helper')) return 'preload-helper';
        },
      },
    },
  },
});
