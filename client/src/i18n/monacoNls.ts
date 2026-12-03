import type { UiLocaleId } from './locales';

/**
 * Translations for the code editor's built-in strings (find and replace, the
 * right-click menu, Go to Line, and what screen readers hear in the editor).
 *
 * Each file maps Monaco's English text to the translated text. German,
 * Spanish, French, Russian and Chinese come from Monaco's own language packs
 * (see scripts/build-monaco-nls.cjs); Monaco has no Arabic, Portuguese or
 * Urdu pack, so those files hold a smaller hand-written set covering the
 * find widget, the editing menu and the screen reader messages.
 *
 * vite.config.ts (monacoLocalization) makes Monaco look strings up here.
 */
type Messages = Record<string, string>;

const LOADERS: Partial<Record<UiLocaleId, () => Promise<{ default: Messages }>>> = {
  ar: () => import('./monaco/ar.json'),
  de: () => import('./monaco/de.json'),
  es: () => import('./monaco/es.json'),
  fr: () => import('./monaco/fr.json'),
  pt: () => import('./monaco/pt.json'),
  ru: () => import('./monaco/ru.json'),
  ur: () => import('./monaco/ur.json'),
  zh: () => import('./monaco/zh.json'),
};

declare global {
  var _GBE_MONACO_NLS: Messages | undefined;
}

/**
 * Load the editor strings for `locale`. Call before Monaco is first imported:
 * Monaco reads most of its labels once, when it loads, so after a language
 * change some editor labels only switch on the next page load.
 */
export async function loadMonacoMessages(locale: UiLocaleId): Promise<void> {
  const load = LOADERS[locale];
  if (!load) {
    globalThis._GBE_MONACO_NLS = undefined;
    return;
  }
  try {
    globalThis._GBE_MONACO_NLS = (await load()).default;
  } catch (err) {
    // Offline or a failed chunk: the editor still works, in English.
    console.warn('Could not load editor translations', err);
    globalThis._GBE_MONACO_NLS = undefined;
  }
}
