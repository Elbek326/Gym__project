/* Report builders: pure functions. Data builders take the GYM core (inside run()), the rest take plain data.
   Dates are the core's Asia/Tashkent 'YYYY-MM-DD' strings; nothing here reads the server's own clock or timezone.
   Names and phone numbers go into the files on purpose (private channel). The author of a record ("by") never does:
   owner names stay hidden. */
import * as XLSX from 'xlsx';
import GYM from '../../../client/src/core/gym.js';
import { esc } from '../../../client/src/core/text.js';
import { dayStats, isDayPass } from './daystats.js';

/* one copy of each helper, from the core (client/src/core). The reports are plain text for Telegram and Excel: a plain space
   groups the thousands (the screens use a non-breaking one) and an empty date stays empty (the screens show a dash). */
const r2 = GYM.round2;
const dmy = (d) => (d ? GYM.fmtDate(d) : '');
export const fmtMoney = (n) => GYM.fmtMoney(n, ' ');
export const escHtml = esc;

/* ---------- dates ---------- */
/* 0 = Monday ... 6 = Sunday */
export function weekdayIndex(date) { return (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7; }
/* the Monday..Sunday week that ended before `today` (the last full week) */
export function lastFullWeek(G, today) {
  const thisMonday = G.addDays(today, -weekdayIndex(today));
  return { from: G.addDays(thisMonday, -7), to: G.addDays(thisMonday, -1) };
}
export function datesBetween(G, from, to) {
  const out = [];
  for (let d = from; d <= to; d = G.addDays(d, 1)) out.push(d);
  return out;
}

/* ---------- file names ---------- */
export const dailyFileName = (date) => `bek-sport-kunlik-${date}.xlsx`;
export const weeklyFileName = (from, to) => `bek-sport-haftalik-${from}_${to}.xlsx`;
export const clientsFileName = (date) => `bek-sport-klientlar-${date}.xlsx`;

/* ---------- labels ---------- */
const DENY_UZ = { frozen: 'Muzlatilgan', no_plan: 'Reja yo\'q', finished: 'Mashg\'ulotlar tugagan', expired: 'Muddati tugagan', not_training_day: 'Mashg\'ulot kuni emas', not_started: 'Obuna hali boshlanmagan' };
const STATUS_UZ = { active: 'Faol', frozen: 'Muzlatilgan', expired: 'Muddati tugagan', none: 'Reja yo\'q' };
const TYPE_UZ = { sessions: 'Mashg\'ulotlar soni', days: 'Muddatli' };
/* the core's English category codes (PAY_CATS, INCOME_CATS, EXPENSE_CATS in client/src/core/gym.js), as the Uzbek words the gym uses */
const CAT_UZ = {
  membership: 'Abonement', 'personal training': 'Shaxsiy trener', shop: "Do'kon", other: 'Boshqa',
  'day pass': 'Bir kunlik', 'locker rental': 'Shkaf ijarasi',
  rent: 'Ijara', salary: 'Maosh', repair: "Ta'mirlash", equipment: 'Jihozlar', utilities: "Kommunal to'lovlar", marketing: 'Marketing', 'shop stock': "Do'kon tovari"
};
const catUz = (c) => CAT_UZ[c] || c;
const TXN_UZ = { payment: 'To\'lov', income: 'Kirim', sale: 'Sotuv', expense: 'Xarajat' };
function leftText(remaining, subType) {
  if (remaining == null) return '';
  return subType === 'sessions' ? remaining + ' ta mashg\'ulot' : remaining + ' kun';
}

/* ---------- data from the core ---------- */
/* one day: who came, day passes, money, comparison with the day before. `denied` is filled in by the caller (SQL). */
export function buildDaily(G, date) {
  const S = G.S();
  const visits = G.values('visits').filter((v) => v.visit_date === date)
    .sort((a, b) => a.visit_time.localeCompare(b.visit_time))
    .map((v) => {
      const c = S.clients[v.client] || null, sub = c ? G.activeSub(c.id) : null;
      return { time: v.visit_time, name: c ? c.name : '', remaining: sub ? G.subRemaining(sub, date) : null, sub_type: sub ? sub.sub_type : null };
    });
  const dayPasses = G.values('txns').filter((t) => isDayPass(t) && t.d === date)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((t) => ({ time: t.created_at.slice(11, 16), name: t.note || '', amount: t.amount }));
  const stats = dayStats(G, date);
  return { date, visits, dayPasses, denied: [], stats: { ...stats, byHour: undefined } };
}

/* a week: one row per day, totals, and every money transaction of the week */
export function buildWeekly(G, from, to) {
  const S = G.S();
  const days = datesBetween(G, from, to).map((date) => {
    const s = dayStats(G, date);
    return {
      date, visits: s.byHour.reduce((n, h) => n + h.visits, 0), dayPasses: s.byHour.reduce((n, h) => n + h.dayPasses, 0),
      newMembers: s.newMembers, revenue: s.revenue, expenses: s.expenses, profit: s.profit
    };
  });
  const totals = days.reduce((t, d) => ({
    visits: t.visits + d.visits, dayPasses: t.dayPasses + d.dayPasses, newMembers: t.newMembers + d.newMembers,
    revenue: r2(t.revenue + d.revenue), expenses: r2(t.expenses + d.expenses), profit: r2(t.profit + d.profit)
  }), { visits: 0, dayPasses: 0, newMembers: 0, revenue: 0, expenses: 0, profit: 0 });
  const inWeek = (d) => d >= from && d <= to;
  const who = (id) => (id && S.clients[id] ? S.clients[id].name : '');
  const tx = [];
  /* money RECEIVED only, the same rule as dayStats: a charge or a debt adjustment moves what a member owes, it is not income */
  G.values('txns').filter((t) => inWeek(t.d) && (t.txn_type === 'payment' || t.txn_type === 'income')).forEach((t) => tx.push({
    date: t.d, time: (t.created_at || '').slice(11, 16), type: t.txn_type,
    category: t.category || '', name: who(t.client) || (isDayPass(t) ? t.note || '' : ''), note: t.note || '', amount: t.amount
  }));
  G.values('sales').filter((s) => inWeek(s.d)).forEach((s) => tx.push({
    date: s.d, time: (s.created_at || '').slice(11, 16), type: 'sale', category: s.product_name || '', name: who(s.client), note: s.qty + ' x', amount: s.total
  }));
  G.values('expenses').filter((e) => inWeek(e.date)).forEach((e) => tx.push({
    date: e.date, time: (e.created_at || '').slice(11, 16), type: 'expense', category: e.category || '', name: '', note: e.note || '', amount: -Math.abs(e.amount)
  }));
  tx.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  return { from, to, days, totals, transactions: tx };
}

/* the clients database: one row per member, sorted by name. Status and plan come from the core's own helpers. */
export function buildClients(G, today) {
  const rows = G.values('clients').map((c) => {
    const sub = G.activeSub(c.id);
    const status = c.status === 'frozen' ? 'frozen' : (!sub ? 'none' : G.clientStatus(c, today));
    const last = G.visitsOf(c.id).reduce((m, v) => (v.visit_date > m ? v.visit_date : m), '');
    return {
      name: c.name, phone: c.phone || '', status,
      sub_type: sub ? sub.sub_type : '', plan: sub ? G.planLabel(sub) : '',
      start: sub ? sub.start_date : '', end: sub ? sub.end_date || '' : '',
      remaining: sub ? G.subRemaining(sub, today) : null, debt: c.debt || 0,
      last_visit: last, joined: (c.created_at || '').slice(0, 10)
    };
  });
  rows.sort((a, b) => a.name.localeCompare(b.name, 'uz'));
  return rows;
}

/* ---------- Uzbek text for the channel (HTML parse mode) ---------- */
function vs(now, before, fmt) {
  const d = r2(now - before);
  if (!d) return '';
  return ' (' + (d > 0 ? '+' : '−') + (fmt ? fmt(Math.abs(d)) : Math.abs(d)) + ')';
}
export function dailyText(D) {
  const s = D.stats, y = s.yesterday;
  const lines = [
    `📅 <b>${escHtml(dmy(D.date))} hisobot</b>`,
    `👥 Kelganlar: ${D.visits.length}${vs(D.visits.length, y.visits)}`,
    `🎫 Bir kunlik: ${D.dayPasses.length}${vs(D.dayPasses.length, y.dayPasses)}`,
    `🆕 Yangi a'zolar: ${s.newMembers}`,
    `💰 Tushum: ${fmtMoney(s.revenue)} so'm${vs(s.revenue, y.revenue, fmtMoney)}`,
    `💸 Xarajat: ${fmtMoney(s.expenses)} so'm`,
    `📈 Foyda: ${fmtMoney(s.profit)} so'm`
  ];
  if (s.sales) lines.splice(5, 0, `🛒 Do'kon: ${fmtMoney(s.sales)} so'm`);
  if (D.denied.length) lines.push(`⛔ Kiritilmagan: ${D.denied.length}`);
  lines.push('<i>Kechagiga nisbatan o\'zgarish qavs ichida.</i>');
  return lines.join('\n');
}
export function weeklyText(W) {
  const t = W.totals;
  return [
    `📊 <b>Haftalik hisobot: ${escHtml(dmy(W.from))} – ${escHtml(dmy(W.to))}</b>`,
    `👥 Kelganlar: ${t.visits}`, `🎫 Bir kunlik: ${t.dayPasses}`, `🆕 Yangi a'zolar: ${t.newMembers}`,
    `💰 Tushum: ${fmtMoney(t.revenue)} so'm`, `💸 Xarajat: ${fmtMoney(t.expenses)} so'm`, `📈 Foyda: ${fmtMoney(t.profit)} so'm`
  ].join('\n');
}
export function clientsText(rows, date) {
  const n = (st) => rows.filter((r) => r.status === st).length;
  return `🗂 <b>Klientlar bazasi, ${escHtml(dmy(date))}</b>\nJami: ${rows.length} (faol ${n('active')}, muzlatilgan ${n('frozen')}, muddati tugagan ${n('expired')}, rejasiz ${n('none')})`;
}

/* ---------- Excel ---------- */
function sheet(rows, widths) {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = widths.map((w) => ({ wch: w }));
  return ws;
}
function book(sheets) {
  const wb = XLSX.utils.book_new();
  sheets.forEach((s) => XLSX.utils.book_append_sheet(wb, sheet(s.rows, s.widths), s.name));
  return Buffer.from(XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' }));
}

export function dailyWorkbook(D) {
  const s = D.stats;
  return book([
    { name: 'Xulosa', widths: [28, 20], rows: [
      ['Bek Sport Gym: kunlik hisobot', dmy(D.date)],
      ['Kelganlar', D.visits.length], ['Bir kunlik', D.dayPasses.length], ['Yangi a\'zolar', s.newMembers],
      ['A\'zolik to\'lovlari (so\'m)', s.payments], ['Boshqa kirim (so\'m)', s.income], ['Do\'kon sotuvi (so\'m)', s.sales],
      ['Tushum (so\'m)', s.revenue], ['Xarajat (so\'m)', s.expenses], ['Foyda (so\'m)', s.profit], ['Kiritilmagan', D.denied.length],
      ['Kecha: kelganlar', s.yesterday.visits], ['Kecha: bir kunlik', s.yesterday.dayPasses], ['Kecha: tushum (so\'m)', s.yesterday.revenue]
    ] },
    { name: 'Kelganlar', widths: [8, 30, 22], rows: [['Vaqt', 'Ism', 'Qolgan']].concat(D.visits.map((v) => [v.time, v.name, leftText(v.remaining, v.sub_type)])) },
    { name: 'Bir kunlik', widths: [8, 36, 16], rows: [['Vaqt', 'Ism', 'Summa (so\'m)']].concat(D.dayPasses.map((p) => [p.time, p.name, p.amount])) },
    { name: 'Kiritilmagan', widths: [8, 30, 26], rows: [['Vaqt', 'Ism', 'Sabab']].concat(D.denied.map((d) => [d.time, d.name, DENY_UZ[d.reason] || 'Kiritilmagan'])) }
  ]);
}

export function weeklyWorkbook(W) {
  const t = W.totals;
  const head = ['Sana', 'Kelganlar', 'Bir kunlik', 'Yangi a\'zolar', 'Tushum (so\'m)', 'Xarajat (so\'m)', 'Foyda (so\'m)'];
  const days = W.days.map((d) => [dmy(d.date), d.visits, d.dayPasses, d.newMembers, d.revenue, d.expenses, d.profit]);
  const total = ['Jami', t.visits, t.dayPasses, t.newMembers, t.revenue, t.expenses, t.profit];
  return book([
    { name: 'Haftalik', widths: [14, 12, 12, 14, 16, 16, 16], rows: [['Bek Sport Gym: haftalik hisobot', dmy(W.from) + ' – ' + dmy(W.to)], [], head, ...days, total] },
    { name: 'Operatsiyalar', widths: [12, 8, 12, 24, 28, 26, 16], rows: [['Sana', 'Vaqt', 'Tur', 'Toifa', 'Ism', 'Izoh', 'Summa (so\'m)']]
      .concat(W.transactions.map((x) => [dmy(x.date), x.time, TXN_UZ[x.type] || x.type, x.type === 'sale' ? x.category : catUz(x.category), x.name, x.note, x.amount])) }
  ]);
}

export function clientsWorkbook(rows) {
  const head = ['Ism', 'Telefon', 'Holat', 'Reja turi', 'Reja', 'Boshlanish', 'Tugash', 'Qolgan', 'Qarz (so\'m)', 'Oxirgi tashrif', 'Qo\'shilgan sana'];
  return book([{ name: 'Klientlar', widths: [28, 18, 18, 20, 18, 12, 12, 18, 14, 14, 14], rows: [head].concat(rows.map((r) => [
    r.name, r.phone, STATUS_UZ[r.status] || r.status, TYPE_UZ[r.sub_type] || (r.sub_type ? 'Muddatli' : ''),
    r.plan ? r.plan.replace(/ sessions$/, ' ta mashg\'ulot').replace(/ days$/, ' kun') : '', dmy(r.start), dmy(r.end),
    leftText(r.remaining, r.sub_type), r.debt, dmy(r.last_visit), dmy(r.joined)
  ])) }]);
}
