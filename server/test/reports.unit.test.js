import { describe, it, expect, beforeAll } from 'vitest';
import * as XLSX from 'xlsx';
import GYM from '../../client/src/core/gym.js';
import {
  buildClients, buildDaily, buildWeekly, clientsWorkbook, dailyFileName, dailyText, dailyWorkbook, fmtMoney, lastFullWeek,
  weeklyFileName, weeklyText, weeklyWorkbook, weekdayIndex, escHtml
} from '../src/reports/build.js';
import { due } from '../src/reports/service.js';
import { chatsFromUpdates, scrub } from '../src/telegram.js';

/* 2026-12-03 is a Thursday. State: Ali (10 sessions, 9 left), Vali (frozen), Gulya (no plan, owes money) */
function state() {
  const c = (id, name, extra) => ({ id, name, phone: '+998 90 ' + id, note: '', created_at: '2026-11-20T10:00:00', status: 'active', days: '', debt: 0, ...extra });
  return {
    users: {},
    clients: { a: c('a', 'Ali', { created_at: '2026-12-03T09:00:00' }), v: c('v', 'Vali', { status: 'frozen' }), g: c('g', 'Gulya', { debt: 50000 }) },
    subs: {
      s1: { id: 's1', client: 'a', sub_type: 'sessions', start_date: '2026-11-25', end_date: null, total_sessions: 10, used_sessions: 1, price: 0, is_active: true, created_at: '2026-11-25T10:00:00' },
      s2: { id: 's2', client: 'v', sub_type: 'time', start_date: '2026-11-01', end_date: '2026-12-31', total_sessions: 0, used_sessions: 0, price: 0, is_active: true, created_at: '2026-11-01T10:00:00' }
    },
    visits: {
      v1: { id: 'v1', d: '2026-12-03', client: 'a', subscription: 's1', visit_date: '2026-12-03', visit_time: '08:15' },
      v2: { id: 'v2', d: '2026-12-02', client: 'a', subscription: 's1', visit_date: '2026-12-02', visit_time: '19:00' }
    },
    txns: {
      t1: { id: 't1', d: '2026-12-03', client: 'a', txn_type: 'payment', category: 'membership', amount: 300000, note: '', created_at: '2026-12-03T09:05:00', by: 'admin' },
      t2: { id: 't2', d: '2026-12-03', client: null, txn_type: 'income', category: 'day pass', amount: 30000, note: 'Mehmon <b>', created_at: '2026-12-03T11:30:00', by: 'owner1' },
      t3: { id: 't3', d: '2026-12-02', client: null, txn_type: 'income', category: 'day pass', amount: 20000, note: 'X', created_at: '2026-12-02T11:30:00', by: 'admin' },
      /* not money received: a charge and a debt adjustment only change what a member owes */
      t4: { id: 't4', d: '2026-12-03', client: 'g', txn_type: 'charge', category: 'membership', amount: 50000, balance_after: 50000, note: '', created_at: '2026-12-03T10:00:00', by: 'admin' },
      t5: { id: 't5', d: '2026-12-03', client: 'g', txn_type: 'adjustment', category: 'adjustment', amount: 7000, balance_after: 43000, note: 'Debt adjusted', created_at: '2026-12-03T10:30:00', by: 'admin' }
    },
    sales: { s: { id: 's', d: '2026-12-03', product: 'p', product_name: 'Suv', client: null, qty: 2, unit_price: 5000, total: 10000, created_at: '2026-12-03T12:00:00', by: 'admin' } },
    expenses: { e: { id: 'e', category: 'rent', amount: 100000, note: 'ijara', date: '2026-12-03', created_at: '2026-12-03T13:00:00' } },
    products: {}, measurements: {}, audit: {}
  };
}

beforeAll(() => { GYM.loadState(state()); GYM.setClock(Date.UTC(2026, 11, 4, 7, 0, 0)); });

const sheetsOf = (buf) => { const wb = XLSX.read(buf, { type: 'buffer' }); return { names: wb.SheetNames, rows: (n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1 }) }; };

describe('dates and numbers', () => {
  it('weekdays and the last full week', () => {
    expect(weekdayIndex('2026-12-03')).toBe(3);   /* Thursday */
    expect(weekdayIndex('2026-11-30')).toBe(0);   /* Monday */
    expect(lastFullWeek(GYM, '2026-12-07')).toEqual({ from: '2026-11-30', to: '2026-12-06' });   /* Monday */
    expect(lastFullWeek(GYM, '2026-12-03')).toEqual({ from: '2026-11-23', to: '2026-11-29' });
  });
  it('formats money with spaces and escapes HTML', () => {
    expect(fmtMoney(1234567)).toBe('1 234 567');
    expect(fmtMoney(450000)).toBe('450 000');
    expect(fmtMoney(-5000)).toBe('-5 000');
    expect(escHtml('<a & b>')).toBe('&lt;a &amp; b&gt;');
  });
});

describe('daily report', () => {
  it('collects arrivals, day passes and money', () => {
    const D = buildDaily(GYM, '2026-12-03');
    expect(D.visits).toEqual([{ time: '08:15', name: 'Ali', remaining: 9, sub_type: 'sessions' }]);
    expect(D.dayPasses).toEqual([{ time: '11:30', name: 'Mehmon <b>', amount: 30000 }]);
    expect(D.stats).toMatchObject({ newMembers: 1, payments: 300000, income: 30000, sales: 10000, revenue: 340000, expenses: 100000, profit: 240000 });
    expect(JSON.stringify(D)).not.toContain('owner1');   /* nobody's author name travels */
  });
  it('writes the Uzbek text with a comparison and escaping', () => {
    const D = buildDaily(GYM, '2026-12-03');
    D.denied = [{ time: '10:00', reason: 'frozen', name: 'Vali' }];
    const t = dailyText(D);
    expect(t).toContain('📅 <b>03.12.2026 hisobot</b>');
    expect(t).toContain('👥 Kelganlar: 1' + String.fromCharCode(10));
    expect(t).toContain('🎫 Bir kunlik: 1' + String.fromCharCode(10));
    expect(t).toContain('💰 Tushum: 340 000 so\'m (+320 000)');
    expect(t).toContain('💸 Xarajat: 100 000 so\'m');
    expect(t).toContain('📈 Foyda: 240 000 so\'m');
    expect(t).toContain('⛔ Kiritilmagan: 1');
    expect(t).not.toContain('<b>Mehmon');
  });
  it('builds a workbook with Uzbek sheets and rows', () => {
    const D = buildDaily(GYM, '2026-12-03');
    D.denied = [{ time: '10:00', reason: 'frozen', name: 'Vali' }];
    const w = sheetsOf(dailyWorkbook(D));
    expect(w.names).toEqual(['Xulosa', 'Kelganlar', 'Bir kunlik', 'Kiritilmagan']);
    expect(w.rows('Kelganlar')).toEqual([['Vaqt', 'Ism', 'Qolgan'], ['08:15', 'Ali', '9 ta mashg\'ulot']]);
    expect(w.rows('Kiritilmagan')[1]).toEqual(['10:00', 'Vali', 'Muzlatilgan']);
    expect(dailyFileName('2026-12-03')).toBe('bek-sport-kunlik-2026-12-03.xlsx');
  });
});

describe('weekly report', () => {
  it('has a row per day and correct totals', () => {
    const W = buildWeekly(GYM, '2026-11-30', '2026-12-06');
    expect(W.days).toHaveLength(7);
    expect(W.days[2]).toMatchObject({ date: '2026-12-02', visits: 1, dayPasses: 1, revenue: 20000 });
    expect(W.days[3]).toMatchObject({ date: '2026-12-03', visits: 1, dayPasses: 1, newMembers: 1, revenue: 340000, expenses: 100000, profit: 240000 });
    expect(W.totals).toEqual({ visits: 2, dayPasses: 2, newMembers: 1, revenue: 360000, expenses: 100000, profit: 260000 });
    expect(W.transactions.map((x) => x.type)).toEqual(['income', 'payment', 'income', 'sale', 'expense']);   /* no charge, no adjustment */
    expect(W.transactions.map((x) => x.amount).filter((a) => a > 0).reduce((s, a) => s + a, 0)).toBe(360000);   /* = the totals' revenue */
    expect(W.transactions.at(-1).amount).toBe(-100000);
    expect(weeklyText(W)).toContain('Tushum: 360 000 so\'m');
  });
  it('builds a workbook with a totals row', () => {
    const w = sheetsOf(weeklyWorkbook(buildWeekly(GYM, '2026-11-30', '2026-12-06')));
    expect(w.names).toEqual(['Haftalik', 'Operatsiyalar']);
    const rows = w.rows('Haftalik');
    expect(rows[2]).toEqual(['Sana', 'Kelganlar', 'Bir kunlik', 'Yangi a\'zolar', 'Tushum (so\'m)', 'Xarajat (so\'m)', 'Foyda (so\'m)']);
    expect(rows.at(-1)).toEqual(['Jami', 2, 2, 1, 360000, 100000, 260000]);
    /* categories are Uzbek words, not the core's codes; a charge or adjustment row never appears */
    const ops = w.rows('Operatsiyalar');
    expect(ops.slice(1).map((r) => r[3])).toEqual(['Bir kunlik', 'Abonement', 'Bir kunlik', 'Suv', 'Ijara']);
    expect(ops.slice(1).map((r) => r[6]).reduce((s, a) => s + a, 0)).toBe(260000);   /* money in minus money out */
    expect(weeklyFileName('2026-11-30', '2026-12-06')).toBe('bek-sport-haftalik-2026-11-30_2026-12-06.xlsx');
  });
});

describe('clients database', () => {
  it('one row per member, sorted by name, statuses from the core', () => {
    const rows = buildClients(GYM, '2026-12-04');
    expect(rows.map((r) => r.name)).toEqual(['Ali', 'Gulya', 'Vali']);
    expect(rows[0]).toMatchObject({ status: 'active', plan: '10 sessions', remaining: 9, last_visit: '2026-12-03', joined: '2026-12-03', debt: 0 });
    expect(rows[1]).toMatchObject({ status: 'none', plan: '', debt: 50000, last_visit: '' });
    expect(rows[2]).toMatchObject({ status: 'frozen', remaining: 27 });
  });
  it('workbook has the Uzbek headers', () => {
    const w = sheetsOf(clientsWorkbook(buildClients(GYM, '2026-12-04')));
    expect(w.names).toEqual(['Klientlar']);
    expect(w.rows('Klientlar')[0]).toEqual(['Ism', 'Telefon', 'Holat', 'Reja turi', 'Reja', 'Boshlanish', 'Tugash', 'Qolgan', 'Qarz (so\'m)', 'Oxirgi tashrif', 'Qo\'shilgan sana']);
    expect(w.rows('Klientlar')[1][2]).toBe('Faol');
    expect(w.rows('Klientlar')[2][2]).toBe('Reja yo\'q');
  });
});

describe('what is due', () => {
  const base = { addDays: GYM.addDays, weekWindow: (t) => lastFullWeek(GYM, t) };
  it('first run sends only yesterday', () => {
    const d = due({ ...base, today: '2026-12-04', sent: new Set(), firstDaily: null });
    expect(d.days).toEqual(['2026-12-03']);
  });
  it('catches up missed days, at most 7, never before the first logged day', () => {
    const sent = new Set(['daily:2026-12-01']);
    expect(due({ ...base, today: '2026-12-04', sent, firstDaily: '2026-11-30' }).days).toEqual(['2026-11-30', '2026-12-02', '2026-12-03']);
    expect(due({ ...base, today: '2026-12-20', sent: new Set(), firstDaily: '2026-11-30' }).days).toHaveLength(7);
  });
  it('weekly: last full week until sent', () => {
    expect(due({ ...base, today: '2026-12-07', sent: new Set(), firstDaily: null }).week).toMatchObject({ from: '2026-11-30', to: '2026-12-06' });
    expect(due({ ...base, today: '2026-12-09', sent: new Set(['weekly:2026-11-30_2026-12-06']), firstDaily: null }).week).toBeNull();
  });
});

describe('telegram helpers', () => {
  it('scrubs tokens', () => {
    process.env.TELEGRAM_BOT_TOKEN = '123456:ABCdefGhIJKlmNoPQRsTUVwxyZ_0123456789';
    expect(scrub('fail https://api.telegram.org/bot123456:ABCdefGhIJKlmNoPQRsTUVwxyZ_0123456789/sendMessage')).not.toContain('ABCdef');
    delete process.env.TELEGRAM_BOT_TOKEN;
  });
  it('finds channels from updates, drops ones the bot left', () => {
    const u = [
      { my_chat_member: { chat: { id: -1001, title: 'Gym', type: 'channel' }, new_chat_member: { status: 'administrator' } } },
      { my_chat_member: { chat: { id: -1002, title: 'Old', type: 'group' }, new_chat_member: { status: 'member' } } },
      { my_chat_member: { chat: { id: -1002, title: 'Old', type: 'group' }, new_chat_member: { status: 'left' } } },
      { message: { chat: { id: 5, type: 'private' } } },
      { channel_post: { chat: { id: -1001, title: 'Gym', type: 'channel' } } }
    ];
    expect(chatsFromUpdates(u)).toEqual([{ id: '-1001', title: 'Gym', type: 'channel' }]);
  });
});
