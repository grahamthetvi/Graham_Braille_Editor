/**
 * Points Speech Rule Engine at the app's own copy of its math rule files
 * (public/sre/mathmaps/, copied by scripts/setup-sre-mathmaps.js) instead of
 * cdn.jsdelivr.net, which school networks often block.
 *
 * Import this module before 'speech-rule-engine'. SRE starts loading its base
 * rules as soon as it is imported, never retries a failed load, and applies the
 * global `SREfeature` object on every setup, so the global must exist first.
 */

const BASE = (import.meta.env.BASE_URL as string).replace(/\/$/, '');

/** Absolute URL of the folder holding base.json, en.json, nemeth.json, … */
export const SRE_MATHMAPS_URL = new URL(`${BASE}/sre/mathmaps/`, self.location.href).href;

(globalThis as { SREfeature?: Record<string, unknown> }).SREfeature = { json: SRE_MATHMAPS_URL };
