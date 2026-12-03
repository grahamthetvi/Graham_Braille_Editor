import { describe, expect, it } from 'vitest';
import { detectBrowserLocale } from './locales';

describe('detectBrowserLocale', () => {
  it('matches on the primary language subtag', () => {
    expect(detectBrowserLocale(['es-MX'])).toBe('es');
    expect(detectBrowserLocale(['pt-BR'])).toBe('pt');
    expect(detectBrowserLocale(['zh-Hant-TW'])).toBe('zh');
    expect(detectBrowserLocale(['ar'])).toBe('ar');
    expect(detectBrowserLocale(['UR_pk'])).toBe('ur');
  });

  it('uses the first supported language in preference order', () => {
    expect(detectBrowserLocale(['ja-JP', 'fr-CA', 'en-US'])).toBe('fr');
    expect(detectBrowserLocale(['en-GB', 'de-DE'])).toBe('en');
  });

  it('returns null when no preferred language is supported', () => {
    expect(detectBrowserLocale(['ja-JP', 'ko'])).toBeNull();
    expect(detectBrowserLocale([])).toBeNull();
    expect(detectBrowserLocale([''])).toBeNull();
  });
});
