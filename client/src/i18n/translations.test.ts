import { describe, expect, it } from 'vitest';
import en from './locales/en.json';
import ar from './locales/ar.json';
import de from './locales/de.json';
import es from './locales/es.json';
import fr from './locales/fr.json';
import pt from './locales/pt.json';
import ru from './locales/ru.json';
import ur from './locales/ur.json';
import zh from './locales/zh.json';

type Tree = { [key: string]: unknown };

function flatten(tree: Tree, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out[path] = value;
    else if (Array.isArray(value)) value.forEach((item, i) => flatten({ [i]: item }, path, out));
    else if (value && typeof value === 'object') flatten(value as Tree, path, out);
  }
  return out;
}

const placeholders = (s: string) => (s.match(/\{\{\s*\w+\s*\}\}/g) ?? []).map((p) => p.replace(/\s/g, '')).sort();
/** Formatting tags such as <strong> and <a> that the app turns into bold text or links. */
const tags = (s: string) => (s.match(/<\/?(strong|code|kbd|a)>/g) ?? []).sort();

const english = flatten(en);
const locales: Record<string, Tree> = { ar, de, es, fr, pt, ru, ur, zh };

/** English plural keys (`x_one` / `x_other`) may be a single count-neutral `x` elsewhere. */
function lookup(strings: Record<string, string>, key: string): string | undefined {
  if (key in strings) return strings[key];
  const plural = key.match(/^(.*)_(one|other)$/);
  return plural ? strings[plural[1]] : undefined;
}

describe.each(Object.entries(locales))('%s translations', (_lang, tree) => {
  const strings = flatten(tree);

  it('has every English string, so screen readers never fall back to English', () => {
    const missing = Object.keys(english).filter((key) => lookup(strings, key) === undefined);
    expect(missing).toEqual([]);
  });

  it('keeps every {{placeholder}} from English', () => {
    const mismatched = Object.keys(english).filter((key) => {
      const value = lookup(strings, key);
      return value !== undefined && placeholders(value).join() !== placeholders(english[key]).join();
    });
    expect(mismatched).toEqual([]);
  });

  it('keeps every formatting tag such as <strong> or <a> from English', () => {
    const mismatched = Object.keys(english).filter((key) => {
      const value = lookup(strings, key);
      return value !== undefined && tags(value).join() !== tags(english[key]).join();
    });
    expect(mismatched).toEqual([]);
  });
});
