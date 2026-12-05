// @vitest-environment happy-dom
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import I18N from '../i18n/i18n.js';
import '../i18n/uz.js';

const SRC = join(__dirname, '..');
function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { if (f !== '__tests__' && f !== 'i18n' && f !== 'styles' && f !== 'assets') walk(p, out); }
    else if (p.endsWith('.js')) out.push(p);
  }
  return out;
}

beforeAll(() => { I18N.setLang('uz'); });

/* The UI is written in English; the MutationObserver in i18n.js translates every text node and a few attributes, looking each
   one up in uz.js. This test finds the static English texts the code puts into HTML ("<b>Text</b>", title="Text", ...) and
   asserts each one has a translation, so a new button cannot ship untranslated. It reads the source, so it needs no data. */
describe('i18n completeness (static texts in the UI source)', () => {
  const files = [...walk(SRC), join(SRC, '..', 'index.html')];
  const found = new Map();   /* text -> first file that has it */
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    const rel = relative(SRC, f).split(sep).join('/');
    /* text between a tag's > and the next <: starts with a capital letter, letters/spaces/simple punctuation only */
    for (const m of src.matchAll(/>([A-Z][A-Za-z0-9 ,.'’?!:()+\-–—/%]{2,80})</g)) if (!found.has(m[1].trim())) found.set(m[1].trim(), rel);
    for (const m of src.matchAll(/\b(?:placeholder|title|aria-label)="([A-Z][A-Za-z0-9 ,.'’?!:()+\-–—/%]{2,80})"/g)) if (!found.has(m[1])) found.set(m[1], rel);
  }

  /* texts that are not words for people: names, units, brand, symbols */
  const KEEP = new Set(['UZS', 'Excel', 'CSV', 'Admin', 'Bek Sport Gym', 'Face ID', 'Bek Sport', 'Gym', 'Til / Language']);   /* brand, units, the bilingual language heading */

  it('finds a sensible number of texts (the scan itself works)', () => {
    expect(found.size).toBeGreaterThan(100);
  });

  it('every static English text has an Uzbek translation', () => {
    const missing = [];
    for (const [text, file] of found) {
      if (KEEP.has(text) || text.includes("' +")) continue;   /* a text cut out of a string concatenation is covered by the dynamic patterns */
      /* known = an exact entry (a word that is the same in Uzbek has one too), or a pattern, or a translation that differs */
      const known = Object.hasOwn(I18N.DICT, text.replace(/:$/, '')) || Object.hasOwn(I18N.DICT, text) || I18N.tr(text) !== text;
      if (!known) missing.push(`${text}  (${file})`);
    }
    expect(missing, 'texts with no entry in client/src/i18n/uz.js:\n' + missing.join('\n')).toEqual([]);
  });
});

describe('i18n: texts of a rendered page', () => {
  it('a rendered dashboard leaves no untranslated text behind (the _trackMisses hook)', async () => {
    const { pDashboard } = await import('../pages/dashboard.js');
    const { session } = await import('../state.js');
    session.user = { id: 'u', username: 'admin', role: 'admin' };
    const misses = I18N._trackMisses(true);
    document.body.innerHTML = '<div id="view"></div>';
    document.getElementById('view').innerHTML = pDashboard({
      counts: { total: 3, active: 2, frozen: 1, expired: 0 }, todays: [], expiring: [], members_total: 3, has_sample: false, today: '2026-03-10',
      month: { revenue: 1000, expenses: 500 }, debt: 0, series: [{ d: '2026-03-10', label: '10', value: 1 }]
    });
    I18N._scan();
    I18N._trackMisses(false);
    expect(Object.keys(misses)).toEqual([]);
  });
});
