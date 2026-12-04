import { describe, it, expect } from 'vitest';
import { MAX_AGE_SEC, verifyInitData, signInitData } from '../src/tg/initdata.js';
import { phoneKey, looksLikePhone } from '../src/tg/phone.js';
import { checkInText, deniedText, dueReminders, reminderSubKey, reminderText, remainingText, statusText } from '../src/tg/texts.js';

const TOKEN = '987654:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw_9';
const NOW = Date.parse('2026-06-10T10:00:00Z');
const auth = (ageSec = 60) => Math.floor(NOW / 1000) - ageSec;
const fields = (extra = {}) => ({ query_id: 'AAH123', user: { id: 4242, first_name: 'Ali', username: 'ali' }, auth_date: String(auth()), ...extra });
const ok = (raw, opts) => verifyInitData(raw, TOKEN, { now: NOW, ...opts });

describe('initData verification', () => {
  it('accepts correctly signed, fresh data and returns the Telegram user', () => {
    const r = ok(signInitData(fields(), TOKEN));
    expect(r.user).toEqual({ id: 4242, first_name: 'Ali', username: 'ali' });
  });
  it('rejects tampered data (changed user id, added field, bad hash)', () => {
    const raw = signInitData(fields(), TOKEN);
    expect(ok(raw.replace(encodeURIComponent('"id":4242'), encodeURIComponent('"id":1')))).toBeNull();
    expect(ok(raw + '&extra=1')).toBeNull();
    expect(ok(raw.replace(/hash=[0-9a-f]{4}/, 'hash=0000'))).toBeNull();
    expect(ok(raw.replace(/&hash=[0-9a-f]+/, ''))).toBeNull();
  });
  it('rejects data older than 2 hours, accepts just under, rejects the future', () => {
    expect(MAX_AGE_SEC).toBe(2 * 3600);
    expect(ok(signInitData(fields({ auth_date: String(auth(7200 + 5)) }), TOKEN))).toBeNull();
    expect(ok(signInitData(fields({ auth_date: String(auth(7200 - 60)) }), TOKEN))).not.toBeNull();
    expect(ok(signInitData(fields({ auth_date: String(auth(86400 - 60)) }), TOKEN))).toBeNull();   /* the old 24 h limit is gone */
    expect(ok(signInitData(fields({ auth_date: String(auth(-3600)) }), TOKEN))).toBeNull();
  });
  it('rejects data signed for another bot, and any call without a token or data', () => {
    expect(ok(signInitData(fields(), '111111:OTHER-bot-token-aaaaaaaaaaaaaaaaaaaaaaaa'))).toBeNull();
    expect(verifyInitData(signInitData(fields(), TOKEN), '', { now: NOW })).toBeNull();
    for (const bad of ['', null, undefined, 'hash=abc', 'a=b', 'x'.repeat(9000)]) expect(ok(bad)).toBeNull();
  });
  it('rejects a repeated key and bots', () => {
    const raw = signInitData(fields(), TOKEN);
    expect(ok(raw + '&auth_date=1')).toBeNull();
    expect(ok(signInitData(fields({ user: { id: 5, first_name: 'B', is_bot: true } }), TOKEN))).toBeNull();
  });
});

describe('phone normalisation', () => {
  it('every Uzbek spelling gives the same key', () => {
    for (const p of ['+998 90 123 45 67', '998901234567', '901234567', '90-123-45-67', '+998 (90) 123-45-67', ' 90 123 45 67 ']) expect(phoneKey(p)).toBe('901234567');
  });
  it('keeps other numbers as plain digits and handles empty input', () => {
    expect(phoneKey('+1 202 555 0100')).toBe('025550100'); expect(phoneKey('12345')).toBe('12345');
    expect(phoneKey(null)).toBe(''); expect(phoneKey('abc')).toBe('');
  });
  it('tells a phone from a login', () => {
    expect(looksLikePhone('+998 90 123 45 67')).toBe(true);
    expect(looksLikePhone('ali_vali')).toBe(false);
    expect(looksLikePhone('12')).toBe(false);
  });
});

const days = (end, start = '2026-05-01') => ({ id: 's1', sub_type: 'time', start_date: start, end_date: end, total_sessions: 0, used_sessions: 0 });
const sess = (total, used, end = null) => ({ id: 's2', sub_type: 'sessions', start_date: '2026-05-01', end_date: end, total_sessions: total, used_sessions: used });

describe('notification texts', () => {
  it('check-in: sessions and days plans', () => {
    expect(checkInText('Ali Valiyev', sess(12, 4), 8)).toBe('Xush kelibsiz, Ali Valiyev! 🏋️\n8 ta mashg\'ulot qoldi');
    expect(checkInText('Ali', days('2026-12-31'), 27)).toBe('Xush kelibsiz, Ali! 🏋️\nObuna 31.12.2026 gacha (27 kun qoldi)');
  });
  it('remaining text without a plan', () => { expect(remainingText(null, 0)).toMatch(/obunangiz yo'q/); });
  it('denied reasons are polite and specific', () => {
    expect(deniedText('Ali', 'expired')).toMatch(/Obunangiz tugagan/);
    expect(deniedText('Ali', 'frozen')).toMatch(/muzlatilgan/);
    expect(deniedText('Ali', 'not_training_day')).toMatch(/mashg'ulot kuni emas/);
    expect(deniedText('Ali', 'weird')).toMatch(/ruxsat yo'q/);
  });
  it('status text', () => {
    const t = statusText({ name: 'Ali', status: 'active', sub: days('2026-12-31'), remaining: 27 });
    expect(t).toMatch(/Faol/); expect(t).toMatch(/31\.12\.2026/); expect(t).toMatch(/27 kun/);
    expect(statusText({ name: 'Ali', status: 'frozen', sub: sess(10, 3), remaining: 7 })).toMatch(/Muzlatilgan[\s\S]*7 ta/);
    expect(statusText({ name: 'Ali', status: 'expired', sub: null, remaining: 0 })).toMatch(/Tugagan[\s\S]*obuna yo'q/);
  });
  it('reminder texts exist for every kind and contain no placeholders', () => {
    for (const k of ['days_3', 'days_0', 'sessions_2', 'sessions_0', 'ended']) expect(reminderText(k, 'Ali', days('2026-06-13'))).toMatch(/^Hurmatli Ali/);
    expect(reminderText('days_0', 'Ali', days('2026-06-13'))).toMatch(/bugun tugaydi \(13\.06\.2026\)/);
    expect(reminderText('zzz', 'Ali', days('2026-06-13'))).toBe('');
  });
});

describe('reminder due rules', () => {
  const today = '2026-06-10';
  it('days plan: 3 days before, on the end day, and the days after', () => {
    expect(dueReminders(days('2026-06-13'), today, 'active')).toEqual(['days_3']);
    expect(dueReminders(days('2026-06-10'), today, 'active')).toEqual(['days_0']);
    expect(dueReminders(days('2026-06-09'), today, 'expired')).toEqual(['ended']);
    expect(dueReminders(days('2026-06-07'), today, 'expired')).toEqual(['ended']);
    expect(dueReminders(days('2026-06-06'), today, 'expired')).toEqual([]);   /* long over: no catch-up spam */
    expect(dueReminders(days('2026-06-14'), today, 'active')).toEqual([]);
    expect(dueReminders(days('2026-06-12'), today, 'active')).toEqual([]);
  });
  it('sessions plan: 2 left and 0 left, only after the first visit', () => {
    expect(dueReminders(sess(10, 8), today, 'active')).toEqual(['sessions_2']);
    expect(dueReminders(sess(10, 10), today, 'expired')).toEqual(['sessions_0']);
    expect(dueReminders(sess(10, 5), today, 'active')).toEqual([]);
    expect(dueReminders(sess(2, 0), today, 'active')).toEqual([]);     /* a new 2-session plan is not "running out" */
    expect(dueReminders(sess(10, 1, '2026-06-09'), today, 'expired')).toEqual(['ended']);
  });
  it('frozen members and members without a plan get nothing', () => {
    expect(dueReminders(days('2026-06-13'), today, 'frozen')).toEqual([]);
    expect(dueReminders(null, today, 'expired')).toEqual([]);
  });
  it('the log key changes when a plan is extended, so a new cycle can remind again', () => {
    expect(reminderSubKey(days('2026-06-13'))).not.toBe(reminderSubKey(days('2026-07-13')));
    expect(reminderSubKey(days('2026-06-13'))).toBe(reminderSubKey(days('2026-06-13')));
  });
});
