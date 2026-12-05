import { describe, it, expect } from 'vitest';
import GYM from '../../client/src/core/gym.js';
import { esc } from '../../client/src/core/text.js';
import { sameSecret, dummy } from '../src/auth/secrets.js';
import { requireAdmin, requireStaff } from '../src/auth/middleware.js';
import { escHtml, fmtMoney } from '../src/reports/build.js';
import { deniedReason } from '../src/api/denied.js';

/* the helpers the server shares with the browser: one copy each, in client/src/core */
describe('shared helpers', () => {
  it('round2 rounds to two decimals', () => {
    expect(GYM.round2(1.005 * 100)).toBe(100.5);
    expect(GYM.round2(2.345)).toBe(2.35);
    expect(GYM.round2(0.1 + 0.2)).toBe(0.3);
  });
  it('fmtMoney groups thousands with a non-breaking space on screen and a plain one in the reports', () => {
    expect(GYM.fmtMoney(1234567)).toBe('1\u00a0234\u00a0567');
    expect(GYM.fmtMoney(-5000)).toBe('-5\u00a0000');
    expect(GYM.fmtMoney('abc')).toBe('0');
    expect(fmtMoney(1234567)).toBe('1 234 567');
    expect(fmtMoney(450000.4)).toBe('450 000');
  });
  it('the reports use the core\'s esc: one copy of the escaping', () => {
    expect(escHtml).toBe(esc);
    expect(esc('<b a="1">&\'</b>')).toBe('&lt;b a=&quot;1&quot;&gt;&amp;&#39;&lt;/b&gt;');
    expect(esc(null)).toBe('');
  });
  it('fmtDate is the one date formatter (a dash for a missing date)', () => {
    expect(GYM.fmtDate('2026-03-09')).toBe('09.03.2026');
    expect(GYM.fmtDate('')).toBe('—');
  });
});

describe('shared labels: the codes the server stores', () => {
  it('every denied-arrival code has an English label, and the server accepts exactly those', () => {
    for (const code of Object.keys(GYM.DENIED_LABELS)) expect(deniedReason(code)).toBe(code);
    expect(deniedReason('already_in')).toBe(null);
    expect(deniedReason('nonsense')).toBe(null);
  });
  it('the Uzbek report labels cover the same codes as the English ones', async () => {
    const build = await import('../src/reports/build.js');
    const src = (await import('node:fs')).readFileSync(new URL('../src/reports/build.js', import.meta.url), 'utf8');
    const keysOf = (name) => [...new RegExp(`const ${name} = \\{([^}]*)\\}`).exec(src)[1].matchAll(/(\w+):/g)].map((m) => m[1]);
    expect(keysOf('DENY_UZ').sort()).toEqual(Object.keys(GYM.DENIED_LABELS).sort());
    expect(keysOf('STATUS_UZ').filter((k) => k !== 'none').sort()).toEqual(Object.keys(GYM.STATUS_LABELS).sort());
    expect(typeof build.fmtMoney).toBe('function');
  });
  it('DEFAULT_DAY_PASS_PRICE is 30000', () => {
    expect(GYM.DEFAULT_DAY_PASS_PRICE).toBe(30000);
  });
});

describe('auth helpers', () => {
  it('sameSecret is true only for equal secrets, whatever their length', () => {
    expect(sameSecret('abc', 'abc')).toBe(true);
    expect(sameSecret('abc', 'abd')).toBe(false);
    expect(sameSecret('abc', 'abcd')).toBe(false);
    expect(sameSecret('', 'x')).toBe(false);
  });
  it('dummy() is one real password hash, made once', async () => {
    const a = await dummy();
    expect(a).toMatch(/^pbkdf2_sha256\$/);
    expect(await dummy()).toBe(a);
    expect(await GYM.verifyPassword('not-a-real-password', a)).toBe(true);
  });
  it('requireStaff is requireAdmin (one rule, two names)', () => {
    expect(requireStaff).toBe(requireAdmin);
  });
});
