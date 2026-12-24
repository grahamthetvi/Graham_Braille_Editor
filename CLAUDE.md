# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Graham Braille Editor is a fully client-side braille editor (React 19 + TypeScript + Vite 7, deployed as a static PWA to GitHub Pages / grahambrailleeditor.com). It translates text with **liblouis compiled to WASM**, runs translation in a Web Worker, and drives embossers either directly from the browser (WebUSB on ChromeOS) or through an optional local **Go "Bridge"** tray app. The audience is TVIs, transcribers, and school IT, so accessibility and correct braille output matter more than anything cosmetic.

`README.md` (user/IT-facing install + feature docs), `ARCHITECTURE.md` (translation pipeline diagram), and `MATH_STRATEGY.md` are the existing long-form docs.

## Commands

npm workspaces: the root `package.json` proxies to `client/`. `npm install` / `npm ci` runs a `postinstall` in `client/` that copies liblouis, ONNX Runtime, Piper phonemize, and Speech Rule Engine math-rule assets into `client/public/` (`public/ort/`, `public/piper/`, and `public/sre/` are gitignored and regenerated). The Vite dev server only notices a newly created `public/` folder after a restart.

```bash
npm run dev                 # Vite dev server on :5173 (sends COOP/COEP headers)
npm run build               # tsc -b && vite build  (type errors fail the build)
npm run lint                # eslint in client/

cd client
npm test                                    # vitest run (all src/**/*.test.ts, node env)
npm test -- src/utils/brailleFormat.test.ts # single file
npm test -- -t "name of test"               # tests whose name matches
```

- Don't pass flags through the root scripts (`npm run dev -- --port 1234`): npm swallows them and Vite receives a bare `1234` as its root folder, serving a blank page. Run `npx vite --port 1234` inside `client/` instead.
- `npm run lint` currently fails with ~15 pre-existing errors (`no-explicit-any` in tests, `no-control-regex` in `brailleFormat.ts`/`paragraphIndent.ts`). CI does not run lint; tests and `npm run build` are the real gates.
- Tests are only `src/**/*.test.ts` (no `.tsx` component tests) and run in the `node` environment, so testable logic is kept in `utils/`, `services/`, and `*Model.ts` files rather than in components.

Installing in a restricted-network sandbox: `onnxruntime-node` (transitive, unused by the browser build) tries to download CUDA binaries at install; set `ONNXRUNTIME_NODE_INSTALL=skip`. `scripts/setup-piper-phonemize.js` copies `piper_phonemize.{wasm,data}` into `public/piper/` from the `@diffusionstudio/piper-wasm` devDependency, so no CDN is needed; it only downloads from cdn.jsdelivr.net if that package is missing (e.g. `npm ci --omit=dev`). `pdfjs-dist` 3.x has node-canvas as an optional dependency: its install tries a GitHub binary, then a source build that fails without Cairo, printing `gyp ERR!` lines. npm skips it, and the browser build never uses it.

Bridge (`bridge/`; `go.mod` asks for Go 1.25, and an older `go` auto-downloads that toolchain):

```bash
cd bridge && go test ./...   # brf_layout, inbox, share, update tests
cd bridge && go run .        # or: npm run bridge:dev
```

`fyne.io/systray` talks to the Linux tray over D-Bus, so the bridge builds on Linux without cgo or GTK headers (the RPM still declares GTK/appindicator as runtime deps). Release binaries come only from `.github/workflows/build-bridge.yml` on `v*` tags; build outputs in `bridge/` are gitignored and must not be committed (`build-rpm.sh` packages whatever binary it finds there).

Rebuilding liblouis WASM (needs podman or docker):

```bash
./client/scripts/build-liblouis/build.sh --install   # after bumping client/scripts/build-liblouis/VERSION
npm test --workspace=client -- src/utils/tableRegistry.test.ts src/utils/liblouisVersion.smoke.test.ts
```

Commit `public/wasm/*`, `public/tables/*`, `tableRegistry.ts`, and `VERSION` together — CI (`liblouis-wasm.yml`) rebuilds and fails on drift. Never hand-edit `public/wasm/easy-api.js`; it is generated from `client/scripts/liblouis-easy-api.template.js`.

## Architecture

### Translation pipeline
- `components/Editor.tsx` (Monaco) → debounced → `hooks/useBraille.ts` → `workers/braille.worker.ts`.
- The worker loads `public/wasm/liblouis.{wasm,js}` + `easy-api.js` and enables **on-demand table loading** from `public/tables/`, so any table file there is fetchable by liblouis without preloading. Its message protocol (`TRANSLATE`, `CONVERT_MATH_ONLY`, `BACK_TRANSLATE` → `READY`/`RESULT`/`PROGRESS`/`ERROR`/…) is documented at the top of the worker file; keep that comment in sync when changing messages.
- Long documents are chunked at paragraph boundaries (~5000 chars) with `PROGRESS` events.
- Output is ASCII BRF; `utils/braille.ts` maps it to Unicode braille for display. `utils/brailleFormat.ts` does cell-width wrapping, pagination, and hyphenation.
- Selectable tables live in `utils/tableRegistry.ts` (with `TABLE_RENAMES` for migrating saved localStorage selections). Adding a table file alone does not expose it in the UI.

### Document markup (the editor is plain text)
The source text embeds several mini-languages that the worker and preview must both understand:
- **Fenced blocks** `:::graphic`, `:::chart`, `:::table <params>`, `:::jumbo <params>` … `:::`. The canonical regexes are in `utils/blockFences.ts` — use them rather than writing new fence regexes. Fences must accept `\r\n` (Windows-saved files keep CRLF in the editor).
- **Math**: `$$…$$` (display) and `\(…\)` (inline). Forward math is KaTeX → MathML, then by math code (see `MATH_STRATEGY.md`; constants in `utils/mathBraille.ts`):
  - **Nemeth** → Speech Rule Engine, wrapped in UEB Nemeth indicators. `nemeth.ctb` is only used to back-translate.
  - **UEB** → `utils/uebMath.ts` linearizes the MathML into the private-use markers that liblouis's `en-ueb-math.ctb` defines (fractions, radicals, grouped scripts; included by `en-ueb-g1/g2`), writes the cells the table lacks (grouping close ⠜, one-item level indicators, bar-over, simple numeric fractions) as Unicode braille, and translates with the document's UEB grade using the `no_contract` typeform. `uebMath.liblouis.test.ts` runs a corpus through the real WASM; add a case there when changing UEB math output. SRE's rule files (`mathmaps/*.json`) are served from the app's own `public/sre/mathmaps/` (copied by `scripts/setup-sre-mathmaps.js`) rather than SRE's default cdn.jsdelivr.net, which school networks block. `workers/sreConfig.ts` sets the global `SREfeature` and must stay imported **before** `speech-rule-engine`: SRE starts loading `base.json` on import and never retries a failed load. Only `base`, `en`, and `nemeth` are used and precached for offline use (`vite.config.ts`). SRE 5.0.0-beta.6 ships braille rules only for Nemeth (and Euro), which is why UEB no longer goes through SRE: its English *speech* rules under `modality: 'braille'` gave garbage like `plusplusx212` for `x^2+\frac{1}{2}`.
  - **Text touching math**: with a UEB text table (`en-ueb-g1/g2`), the worker gives liblouis each line in one call with the math in place (`utils/mathTextJoin.ts`): UEB math as its linear form, Nemeth as finished Unicode braille cells that the tables pass through. Translated separately, `; ok.` in `If \(x\); ok.` got a stray grade 1 indicator (⠰⠆) and quotes came out backwards. The braille where text meets math is liblouis's decision, with BrailleBlaster as the reference; don't special-case marks. `utils/positionedTranslation.ts` only supplies what liblouis can't see in finished cells (⠰ for a–j after a simple fraction, quote direction around Nemeth). Other text tables would silently drop embedded math, so there text and math are still translated separately. `mathTextJoin.liblouis.test.ts` lists the expected braille; `liblouisNode.testHelper.ts` loads the real WASM + Easy API in Node.
- **Emphasis**: `{i:…}`, `{b:…}`, `{u:…}`, `{c:…}` and combinations like `{bi:…}`, converted to liblouis typeform (`utils/typeformMarkup.ts`) and restored on back-translation.
- **Soft line breaks**: `SOFT_LINE_BREAK_CHAR` (`\r` alone) in `brailleFormat.ts` marks visual wrap rows; `\n` is a real paragraph break. The worker turns a lone `\r` into a space before liblouis. Be careful when touching line-ending handling: a lone `\r` and CRLF mean different things.

### Feature modules
- `utils/graphicBraille.ts` (largest file) + `utils/shapeCatalog.ts` + `components/TactileDesignCanvas.tsx` / `GraphicGeneratorModal.tsx`: tactile graphics rendered as braille-cell dot grids. `chartBraille.ts` and `tableBraille.ts` do the same for charts and tables.
- `utils/musicBraille*.ts`, `components/MusicPlayer/`, `services/audio/`: braille music parsing, auditing, and playback.
- `services/tts/` (Kitten / eSpeak NG / Piper) + `encodeMp3.ts`: in-browser MP3 export. Multi-threaded ONNX WASM needs COOP/COEP headers, which Vite dev/preview set (`vite.config.ts`) but GitHub Pages cannot.
- `utils/aiDocument.ts` + `components/AiDocumentModal.tsx`: AI Handout. The copied instructions, the parser, and the checker live together in `aiDocument.ts`; the example in the instructions is run through the parser by the tests. `:::draw` (JSON scene, dots for shapes and cells for labels) exists only in pasted AI replies and is converted to `:::graphic` before it reaches the editor, so the worker does not know it. Instructions and the problem report are English on purpose; everything the teacher sees is translated.
- `utils/docxImport.ts`, `bbzImport.ts`, `brfIntake.ts`: importers (fixtures in `utils/fixtures/`).
- `utils/brailleStl*.ts` + `workers/stl.worker.ts`: 3D-printable STL export.
- `App.tsx` (~2600 lines) is the root: toolbar tabs, panels, modals, and most app state.

### Printing
- `services/embossers/`: TypeScript drivers implementing `Embosser`, registered in `EmbosserFactory.ts` (Generic text, Enabling Technologies, Index Braille, Braillo, ViewPlus EmBraille — the README calls ViewPlus support experimental). They produce the raw byte stream.
- That stream goes either to `services/webusb-client.ts` (ChromeOS WebUSB; it deliberately keeps the USB port open after a grab — see the README) or to `services/bridge-client.ts` → Bridge `POST /print` on `127.0.0.1:8080`.
- **Bridge** (`bridge/`): `main.go` sets up the tray and the localhost HTTP API (`/status`, `/print`, `/printers`, `/settings/*`, `/debug`). CORS is an allowlist of editor origins; `/print` bodies are capped at 5 MB. `share.go`/`peer.go` provide optional LAN Share mode on `:8081` (pair with a 6-digit code → token). `inbox.go` + `brf_layout.go` watch a folder and re-wrap/re-paginate `.brf` files before printing. `update*.go` does self-update from GitHub Releases. Printing is OS-specific in `print_unix.go` / `print_windows.go`.

### i18n
UI strings are in `client/src/i18n/locales/*.json` (en, ar, de, es, fr, pt, ru, ur, zh; ar/ur are RTL). `translations.test.ts` checks every locale has every English key with the same `{{placeholders}}` and formatting tags, so **any new UI string must be added to all nine locale files**. Monaco's built-in UI strings are localized via a Vite transform in `vite.config.ts` plus `src/i18n/monacoNls.ts`. Braille table names stay in English on purpose.

## Driving the app in a headless browser
On a fresh profile a welcome guide and then a privacy notice (both `.welcome-overlay`) cover the editor; press Escape until neither is visible. The app polls the Bridge at `127.0.0.1:8080/status` every few seconds, so Playwright's `networkidle` never settles (wait for `load` plus `.monaco-editor .view-lines`), and the resulting `ERR_CONNECTION_REFUSED` console errors are expected when no Bridge is running. Type into the editor by clicking `.monaco-editor .view-lines`; the braille preview appears in the right pane after the debounce.

## Repo conventions
- When launching subagents (from `.cursor/rules`): if you would pick Sonnet 4.5, use Sonnet 5.5 instead.
