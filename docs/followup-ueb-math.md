# Graham Braille Editor: follow-up work after the UEB math merge

Written 2026-12-12, after checking PR #123 ("Translate UEB math with liblouis en-ueb-math.ctb instead of SRE") on `main`.

**Where things stand:** the merge works. All 680 tests pass (one is marked skip), the production build succeeds, and the live app gives correct UEB for the sample expressions in Grade 1 and Grade 2. Nemeth is unchanged. The items below are follow-ups, not regressions.

The items are in three groups:

- **A. Problems to fix** (clear-cut)
- **B. School-network downloads** (some fixes, one hosting decision)
- **C. Braille decisions for a TVI** (need a ruling against BANA/ICEB guidance before anyone changes code)

---

## A. Problems to fix

### A1. Grade 2: extra grade 1 indicator before punctuation right after math (existed before the merge)

**What happens:** in Grade 2, punctuation right after an inline math expression gets an extra ⠰.

| Source | Output | Expected |
|---|---|---|
| `If \(x\); ok.` (UEB math) | ⠠⠊⠋⠀⠰⠭⠰⠆⠀⠕⠅⠲ | ⠠⠊⠋⠀⠰⠭⠆⠀⠕⠅⠲ |
| `If \(x\); ok.` (Nemeth math) | …⠸⠱⠰⠆⠀⠕⠅⠲ | …⠸⠱⠆⠀⠕⠅⠲ (check what Nemeth-in-UEB wants here) |
| `If x; ok.` (plain text, no math) | ⠠⠊⠋⠀⠰⠭⠆⠀⠕⠅⠲ | (correct) |

**Why:** `client/src/workers/braille.worker.ts` translates the text before a math expression, the math itself, and the text after it as separate liblouis calls, then joins the results. Look for the `remainingText` / `translateTextWithPositionsAndFormFeeds` code near the `translateMath(...)` calls, around lines 600 and 844; there are two code paths. Because the text after the math (`; ok.`) is translated on its own, liblouis sees the `;` as standing alone, and a lone ⠆ would read as the wordsign "be". So liblouis adds ⠰.

**Things to work out:**

- **The approach.** One option is to translate the text after the math with a little of the preceding context, then drop that context from the output. Another is to remove a leading ⠰ when the segment starts with punctuation and directly follows math with no space between. Either way, keep the highlight position mapping (`outputPos`) correct.
- **Other punctuation.** Check every punctuation mark that could pick up an indicator this way (`;` `:` `.` `,` `!` `?` `)` quotes), not just the semicolon.
- **Text joined to the start of the math.** Check the mirror case, where a word runs straight into the math (`word\(x\)`).
- **Where to test it.** Add a test that runs through the real liblouis WASM. `client/src/utils/uebMath.liblouis.test.ts` shows how to load liblouis in Node. The splitting itself lives in the worker, so pulling the join logic into a testable `utils/` function may be the cleanest route. Tests only run on `src/**/*.test.ts` in a Node environment, with no component tests.

### A2. Install fails without access to cdn.jsdelivr.net (developers only, not end users)

**What happens:** `npm install` / `npm ci` fails on networks that block cdn.jsdelivr.net. Restricted cloud workspaces fail this way, and a school IT person building the app on the school network would too.

**Why:** `client/scripts/setup-piper-phonemize.js` (run at postinstall) copies `piper_phonemize.wasm` and `piper_phonemize.data` into `client/public/piper/`. The script looks for them first in the npm package `@diffusionstudio/piper-wasm`. That package isn't a dependency in `client/package.json`, though, so it's never installed, and the script always falls back to downloading from jsDelivr.

**Fix:** add `@diffusionstudio/piper-wasm@1.0.0` to the dependencies in `client/package.json` (devDependencies is fine) and update the lockfile. After that, check:

- `npm ci` works with jsDelivr blocked.
- `client/public/piper/` gets filled.
- Piper speech still works in the app.

Then update the "Installing in a restricted-network sandbox" note in `CLAUDE.md`, which currently describes the manual workaround.

**End users are not affected:** the built app serves these two files from its own site.

### A3. Raised-print font (and Monaco's icon font) missing from the offline cache

Added 2026-12-12, found while testing B1 offline.

**What happens:** with no network (the app installed as a PWA, or a school device offline), raised-print text can't load its font. The console shows `Failed to load raised-print font TypeError: Failed to fetch`. The font is served from the app's own site, not a CDN, so this is only an offline problem. Online, it works even on filtered school networks.

**Why:** the font is `@fontsource/open-sans/files/open-sans-latin-700-normal.woff`, imported with `?url`. Vite emits it as `assets/open-sans-latin-700-normal-*.woff`. The PWA precache patterns in `client/vite.config.ts` (`globPatterns: ['**/*.{js,css,html,ico,png,svg,wasm,ctb,txt}', …]`) don't include `woff`, so the service worker never caches it. Monaco's icon font `assets/codicon-*.ttf` is left out the same way, which probably costs the editor's small UI icons offline (not checked).

**What uses the font:** all three places fetch the same file, so one precache fix covers them.
- `client/src/components/TactileDesignCanvas.tsx` (around line 342): raised-print stamps in Tactile Design.
- `client/src/components/GraphicGeneratorModal.tsx` (line 41, fetched around line 191): the Raised Print Text graphic.
- `client/src/workers/stl.worker.ts` (line 2): print text in 3D-printable STL export.

**Fix to consider:** add `woff` (and `ttf` for the codicons) to `globPatterns`, rebuild, and check that both files appear in `dist/sw.js`. Then test offline: load once online, take the browser offline, reload, and use raised-print text in Tactile Design, the Raised Print Text graphic, and STL export. Both files are small (about 16 KB for the font and 80 KB for the codicons), so precaching costs little.

---

## B. Downloads from outside websites while the app is running (likely blocked at schools)

These have the same shape as the problem PR #122 fixed for the Speech Rule Engine math rules. Each feature fetches files from a third-party site while a teacher or student is using it, and school filters often block those sites. The braille translation itself is not affected; these are side features.

### B1. PDF import in the tactile graphics canvas: pdf.js from cdnjs.cloudflare.com

- **Where:** `client/src/components/TactileDesignCanvas.tsx`, around line 2040 (`loadPdfJs`). It loads `pdf.min.js` and `pdf.worker.min.js` 3.4.120 from cdnjs.
- **Suggested fix:** add the `pdfjs-dist` npm package and let Vite bundle it, with the worker served from the app (for example, `?url` import of the worker). Precache it in the PWA config in `client/vite.config.ts` if it should work offline.
- **Size:** small, so there's no hosting concern.

### B2. "Word document from Python" feature: Pyodide from cdn.jsdelivr.net, plus python-docx from PyPI

Correction to what I said earlier: this feature *generates* a Word file from a python-docx script (for example, one pasted from Gemini). It is not the Word import feature.

- **Where:** `client/src/utils/wordDocPython.ts` (`PYODIDE_INDEX_URL`, Pyodide 314.0.7) and `client/src/workers/wordDocPython.worker.ts`. The worker loads Pyodide from jsDelivr, then `micropip`, then runs `micropip.install("python-docx")`. That last step reaches pypi.org and files.pythonhosted.org, and pulls dependencies such as `lxml` from the Pyodide package site.
- **Hosting decision:** self-hosting means serving the Pyodide core and every package python-docx needs from the app's own site. That's several tens of MB of files to commit or download at build time (check GitHub Pages' size limits).
- **Alternative:** keep the downloads and list the needed sites for school IT (see B4).

### B3. Kitten text-to-speech voice: model files from huggingface.co

- **Where:** `client/src/services/tts/kittenModel.ts` (`hfResolveUrl`, model ids `onnx-community/KittenTTS-Nano-v0.8-ONNX` and `KittenML/kitten-tts-nano-0.8-int8`) and `client/src/services/tts/kitten.ts` (`from_pretrained` fallback).
- **Hosting decision:** self-host the model files on the app's own site, or keep Hugging Face and document it for IT. Check the model file sizes first: GitHub rejects files over 100 MB, and Pages sites have an overall size limit.
- **What still works if it's blocked:** eSpeak NG still works offline, so Kitten failing is not fatal. Piper works offline only after its voice has been downloaded once, and that download also comes from huggingface.co (see B5). Check that the error message tells the user which site was blocked. `client/src/services/tts/errors.ts` already detects huggingface and jsdelivr failures.

### B4. Possibly: a short "sites to allow" note for school IT in README.md

Whatever stays on outside sites after B1–B3 and B5, add a small README section listing the sites and which feature needs each, so a TVI can hand it to IT. Today the README has firewall notes for the Bridge (TCP 8081) but nothing about these sites.

### B5. Piper text-to-speech voice: model files from huggingface.co

Added 2026-12-12, found while testing A2. A2 made Piper's *runtime* (`piper_phonemize.{wasm,data}`, ONNX Runtime) come from the app's own site. The *voice model* still doesn't.

- **What happens:** the first time someone exports an MP3 with Piper, the browser downloads `en_US-lessac-medium.onnx` (about 63 MB) and `en_US-lessac-medium.onnx.json` from `https://huggingface.co/diffusionstudio/piper-voices/resolve/main/en/en_US/lessac/medium/`. If huggingface.co is blocked, Piper export fails on that device.
- **Where:** the voice is chosen in `client/src/services/tts/piperAssets.ts` (`PIPER_VOICE = 'en_US-lessac-medium'`) and loaded in `client/src/services/tts/piper.ts` (`TtsSession.create`). The download address is hard-coded inside the library: `HF_BASE` in `@mintplex-labs/piper-tts-web` (`node_modules/@mintplex-labs/piper-tts-web/dist/piper-tts-web.js`). `TtsSession`'s options take `voiceId`, `progress`, `logger` and `wasmPaths`, but no model URL.
- **Caching today:** after the first download, the library saves the voice in the browser's private storage (OPFS, `navigator.storage.getDirectory()`, folder `piper`). Later exports on that device work offline. Its `readBlob`/`writeBlob` only cache URLs that match `https://huggingface.co`, so moving the voice to another host also turns that caching off, unless it's handled another way (for example, a service worker runtime cache).
- **Hosting decision:** same shape as B3. The model is under GitHub's 100 MB per-file limit but adds about 63 MB to the Pages site. Options:
  - **Self-host the voice:** serve it from the app's own site, which needs a way to point the library at it (an upstream option, a patch, or fetching the voice ourselves) plus the caching above.
  - **Keep Hugging Face:** keep the download and list huggingface.co for school IT in B4.
- **Error message:** check that a blocked download names the site. `client/src/services/tts/errors.ts` already detects huggingface failures.
- **Testing without Hugging Face:** a blocked workspace can test Piper by intercepting the two Hugging Face requests (for example, with Playwright's `context.route`). Serve them from the same `en-us-lessac-medium` voice in Piper's own GitHub release (`rhasspy/piper`, release `v0.0.2`, `voice-en-us-lessac-medium.tar.gz`). That copy's `.json` gives a 16 kHz sample rate, unlike the Hugging Face one, so it's fine for checking the pipeline but not for judging audio quality.

---

## C. Braille decisions for a TVI (the agent's choices, not yet checked against a rulebook)

The UEB math converter is `client/src/utils/uebMath.ts`. Its expected outputs are in `client/src/utils/uebMath.liblouis.test.ts`; add or change a case there whenever a decision changes the output.

1. **Spacing around signs.** Comparison signs (`=` `<` `>` `≤` `≥` `≠` `→` `∈` …) get a space on each side. Operation signs (`+` `−` `×` `÷`) get none. Nothing inside scripts, fractions or radicals is spaced. Example: x = 2 → ⠰⠭⠀⠐⠶⠀⠼⠃. Is this the spacing you teach and expect?
2. **Grade 1 indicator before a letter followed by a level indicator (Grade 2).** x² at the start of a Grade 2 expression comes out ⠭⠔⠼⠃, with no ⠰. A standalone x gets ⠰⠭. Is ⠰ needed in the first case?
3. **`cases` and matrices.** There's no linear UEB form, so they're read row by row with spaces between cells. Is that acceptable, or should these become a transcriber's note, a spatial layout, or an error the transcriber has to handle?
4. **Binomial coefficients.** `\binom{n}{k}` comes out as (n k), with no fraction line. Is that what you'd want?
5. **Symbols with no UEB form in the liblouis tables:** ⇔, ↔, floor and ceiling brackets, ⊕, ⊗, ‰. These are currently **dropped without any warning**, so print content disappears from the braille. Do this even if the rest waits: at minimum, show something visible (a placeholder or a transcriber-defined symbol) or warn the transcriber, and decide which UEB symbols to use for each.
6. **Spot-checks.** The agent's sample outputs (x²+½, x^(n+1), cube root, general fraction, 0.3̄ with bar-over ⠱, sin x) all looked right to me. A TVI pass over the full test corpus in `uebMath.liblouis.test.ts` would be the best final check.

---

## Notes for the next session

- **Installing dependencies in a restricted cloud workspace (until A2 is fixed):**
  1. Fill `client/public/piper/` from the npm package `@diffusionstudio/piper-wasm@1.0.0` (`build/piper_phonemize.{wasm,data}`).
  2. Run `ONNXRUNTIME_NODE_INSTALL=skip npm ci`.
- **Reading braille from the preview with Playwright:** each braille cell in the BRF preview is its own element, and Greek letters and math pieces sit in separate wrapper elements. Read the cells in page order. Grouping them by parent element scrambles the order and makes it look like spaces moved.
- **Checks before you finish:** `npm test` in `client/` and `npm run build` at the root. Lint already fails with about 15 errors that were there before, and CI doesn't run it.
- **New UI text:** any new UI string, such as a warning for A5's dropped symbols, must be added to all nine locale files in `client/src/i18n/locales/`.
