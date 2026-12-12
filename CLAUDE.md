# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Graham Braille Editor is a fully client-side braille editor (React 19 + TypeScript + Vite 7, deployed as a static PWA to GitHub Pages / grahambrailleeditor.com). It translates text with **liblouis compiled to WASM**, runs translation in a Web Worker, and drives embossers either directly from the browser (WebUSB on ChromeOS) or through an optional local **Go "Bridge"** tray app. The audience is TVIs, transcribers, and school IT, so accessibility and correct braille output matter more than anything cosmetic.

`README.md` (user/IT-facing install + feature docs), `ARCHITECTURE.md` (translation pipeline diagram), and `MATH_STRATEGY.md` are the existing long-form docs.

## Commands

npm workspaces: the root `package.json` proxies to `client/`. `npm install` / `npm ci` runs a `postinstall` in `client/` that copies liblouis, ONNX Runtime, and Piper phonemize assets into `client/public/`.

```bash
npm run dev                 # Vite dev server on :5173 (sends COOP/COEP headers)
npm run build               # tsc -b && vite build  (type errors fail the build)
npm run lint                # eslint in client/

cd client
npm test                                    # vitest run (all src/**/*.test.ts, node env)
npm test -- src/utils/brailleFormat.test.ts # single file
npm test -- -t "name of test"               # single test by name
```

Tests are only `src/**/*.test.ts` (no `.tsx` component tests) and run in the `node` environment, so testable logic is kept in `utils/`, `services/`, and `*Model.ts` files rather than in components.

Bridge (Go 1.25, `bridge/`):

```bash
cd bridge && go test ./...   # brf_layout, inbox, share, update tests
cd bridge && go run .        # or: npm run bridge:dev
```

The bridge uses `fyne.io/systray` (cgo); Linux builds need `libgtk-3-dev` and `libayatana-appindicator3-dev`. Release builds are done by `.github/workflows/build-bridge.yml` on `v*` tags.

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
- **Math**: `$$…$$` (display) and `\(…\)` (inline). Forward math is KaTeX → MathML → Speech Rule Engine → Nemeth/UEB, **not** liblouis MathML tables; `nemeth.ctb` is only used to back-translate. This is a deliberate product decision (see `MATH_STRATEGY.md`); constants live in `utils/mathBraille.ts`.
- **Emphasis**: `{i:…}`, `{b:…}`, `{u:…}`, `{c:…}` and combinations like `{bi:…}`, converted to liblouis typeform (`utils/typeformMarkup.ts`) and restored on back-translation.
- **Soft line breaks**: `SOFT_LINE_BREAK_CHAR` (`\r` alone) in `brailleFormat.ts` marks visual wrap rows; `\n` is a real paragraph break. The worker turns a lone `\r` into a space before liblouis. Be careful when touching line-ending handling: a lone `\r` and CRLF mean different things.

### Feature modules
- `utils/graphicBraille.ts` (largest file) + `utils/shapeCatalog.ts` + `components/TactileDesignCanvas.tsx` / `GraphicGeneratorModal.tsx`: tactile graphics rendered as braille-cell dot grids. `chartBraille.ts` and `tableBraille.ts` do the same for charts and tables.
- `utils/musicBraille*.ts`, `components/MusicPlayer/`, `services/audio/`: braille music parsing, auditing, and playback.
- `services/tts/` (Kitten / eSpeak NG / Piper) + `encodeMp3.ts`: in-browser MP3 export. Multi-threaded ONNX WASM needs COOP/COEP headers, which Vite dev/preview set (`vite.config.ts`) but GitHub Pages cannot.
- `utils/docxImport.ts`, `bbzImport.ts`, `brfIntake.ts`: importers (fixtures in `utils/fixtures/`).
- `utils/brailleStl*.ts` + `workers/stl.worker.ts`: 3D-printable STL export.
- `App.tsx` (~2600 lines) is the root: toolbar tabs, panels, modals, and most app state.

### Printing
- `services/embossers/`: TypeScript drivers implementing `Embosser`, registered in `EmbosserFactory.ts` (Generic text, Enabling Technologies, Index Braille, Braillo, ViewPlus-experimental). They produce the raw byte stream.
- That stream goes either to `services/webusb-client.ts` (ChromeOS WebUSB; it deliberately keeps the USB port open after a grab — see the README) or to `services/bridge-client.ts` → Bridge `POST /print` on `127.0.0.1:8080`.
- **Bridge** (`bridge/`): `main.go` sets up the tray and the localhost HTTP API (`/status`, `/print`, `/printers`, `/settings/*`, `/debug`). CORS is an allowlist of editor origins; `/print` bodies are capped at 5 MB. `share.go`/`peer.go` provide optional LAN Share mode on `:8081` (pair with a 6-digit code → token). `inbox.go` + `brf_layout.go` watch a folder and re-wrap/re-paginate `.brf` files before printing. `update*.go` does self-update from GitHub Releases. Printing is OS-specific in `print_unix.go` / `print_windows.go`.

### i18n
UI strings are in `client/src/i18n/locales/*.json` (en, ar, de, es, fr, pt, ru, ur, zh; ar/ur are RTL). `translations.test.ts` checks every locale has every English key with the same `{{placeholders}}` and formatting tags, so **any new UI string must be added to all nine locale files**. Monaco's built-in UI strings are localized via a Vite transform in `vite.config.ts` plus `src/i18n/monacoNls.ts`. Braille table names stay in English on purpose.

## Repo conventions
- When launching subagents (from `.cursor/rules`): if you would pick Sonnet 4.5, use Sonnet 5.5 instead.
- The committed `bridge/*-amd64*` binaries, `out.log`, `scratch/`, `scratch.html`, `tmp_viewer.css`, and `client/out*.txt` are leftovers, not sources of truth.
