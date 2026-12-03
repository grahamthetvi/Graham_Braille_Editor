/**
 * UI locale registry: supported website languages, text direction,
 * and the default liblouis braille table to pair with each locale.
 */

export type UiLocaleId = 'en' | 'ar' | 'fr' | 'de' | 'es' | 'pt' | 'zh' | 'ru' | 'ur';

export type TextDirection = 'ltr' | 'rtl';

export interface UiLocale {
  id: UiLocaleId;
  /** Native-script label shown in the Language select. */
  nativeLabel: string;
  dir: TextDirection;
  /** Default braille table filename when auto-pair is enabled. */
  defaultTable: string;
  /** BCP 47 language tag for <html lang>. */
  htmlLang: string;
}

export const UI_LOCALES: readonly UiLocale[] = [
  { id: 'en', nativeLabel: 'English', dir: 'ltr', defaultTable: 'en-ueb-g1.ctb', htmlLang: 'en' },
  { id: 'ar', nativeLabel: 'العربية', dir: 'rtl', defaultTable: 'ar-ar-g1.utb', htmlLang: 'ar' },
  { id: 'fr', nativeLabel: 'Français', dir: 'ltr', defaultTable: 'fr-bfu-g2.ctb', htmlLang: 'fr' },
  { id: 'de', nativeLabel: 'Deutsch', dir: 'ltr', defaultTable: 'de-g1.ctb', htmlLang: 'de' },
  { id: 'es', nativeLabel: 'Español', dir: 'ltr', defaultTable: 'es-g1.ctb', htmlLang: 'es' },
  { id: 'pt', nativeLabel: 'Português', dir: 'ltr', defaultTable: 'pt-pt-g2.ctb', htmlLang: 'pt' },
  { id: 'zh', nativeLabel: '中文', dir: 'ltr', defaultTable: 'zh-chn.ctb', htmlLang: 'zh-CN' },
  { id: 'ru', nativeLabel: 'Русский', dir: 'ltr', defaultTable: 'ru-litbrl.ctb', htmlLang: 'ru' },
  { id: 'ur', nativeLabel: 'اردو', dir: 'rtl', defaultTable: 'ur-pk-g2.ctb', htmlLang: 'ur' },
] as const;

export const DEFAULT_UI_LOCALE: UiLocaleId = 'en';

export const UI_LOCALE_STORAGE_KEY = 'graham-braille-ui-locale';
export const AUTO_PAIR_TABLE_STORAGE_KEY = 'graham-braille-auto-pair-table';

const localeById = new Map(UI_LOCALES.map((l) => [l.id, l]));

export function isUiLocaleId(value: string): value is UiLocaleId {
  return localeById.has(value as UiLocaleId);
}

export function getUiLocale(id: UiLocaleId): UiLocale {
  return localeById.get(id) ?? UI_LOCALES[0];
}

export function defaultTableForLocale(id: UiLocaleId): string {
  return getUiLocale(id).defaultTable;
}

/**
 * Set only when the user explicitly picks a language in the Languages menu.
 * Older builds wrote the locale on every visit, so a stored "en" without
 * this flag means "never chosen" and browser detection may still apply.
 */
export const UI_LOCALE_CHOSEN_STORAGE_KEY = 'graham-braille-ui-locale-chosen';

/**
 * Pick the first supported UI language from the browser's preference list
 * (navigator.languages), matching on the primary subtag: "es-MX" → es,
 * "pt-BR" → pt, "zh-Hant-TW" → zh. Returns null when none are supported.
 */
export function detectBrowserLocale(languages: readonly string[]): UiLocaleId | null {
  for (const tag of languages) {
    if (!tag) continue;
    const primary = tag.trim().toLowerCase().split(/[-_]/)[0];
    if (isUiLocaleId(primary)) return primary;
  }
  return null;
}

function browserLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    return navigator.languages;
  }
  return navigator.language ? [navigator.language] : [];
}

/**
 * UI language to start with: the user's explicit choice if they made one,
 * otherwise the browser / device language when supported, otherwise English.
 * Does not touch the braille table — that stays on its own saved setting.
 */
export function readStoredUiLocale(): UiLocaleId {
  let stored: string | null = null;
  let chosen = false;
  try {
    stored = localStorage.getItem(UI_LOCALE_STORAGE_KEY);
    chosen = localStorage.getItem(UI_LOCALE_CHOSEN_STORAGE_KEY) === 'true';
  } catch {
    /* ignore */
  }
  if (stored && isUiLocaleId(stored) && (chosen || stored !== DEFAULT_UI_LOCALE)) {
    return stored;
  }
  return detectBrowserLocale(browserLanguages()) ?? DEFAULT_UI_LOCALE;
}

/** Remember a language the user picked themselves. */
export function persistUiLocaleChoice(id: UiLocaleId): void {
  try {
    localStorage.setItem(UI_LOCALE_STORAGE_KEY, id);
    localStorage.setItem(UI_LOCALE_CHOSEN_STORAGE_KEY, 'true');
  } catch {
    /* ignore */
  }
}

/** Auto-pair defaults to ON when unset. */
export function readStoredAutoPairTable(): boolean {
  try {
    const v = localStorage.getItem(AUTO_PAIR_TABLE_STORAGE_KEY);
    if (v === 'false') return false;
    if (v === 'true') return true;
  } catch {
    /* ignore */
  }
  return true;
}

export function applyDocumentLocale(id: UiLocaleId): void {
  // No document when shared code (graphics summaries, music audit) runs in unit tests.
  if (typeof document === 'undefined') return;
  const locale = getUiLocale(id);
  document.documentElement.lang = locale.htmlLang;
  document.documentElement.dir = locale.dir;
}
