/* Sends the reports to the Telegram channel and keeps report_log, so nothing is posted twice.
   `due()` is pure (tested on its own); the rest talks to the database and Telegram. */
import GYM from '../../../client/src/core/gym.js';
import { run } from '../core.js';
import { query } from '../db.js';
import { deniedOn } from '../api/denied.js';
import * as tg from '../telegram.js';
import { runBackup } from './backup.js';
import {
  buildClients, buildDaily, buildWeekly, clientsFileName, clientsText, clientsWorkbook, dailyFileName, dailyText, dailyWorkbook,
  lastFullWeek, weeklyFileName, weeklyText, weeklyWorkbook
} from './build.js';

const STALE_MIN = 10;      /* a 'sending' claim older than this is a crashed attempt and may be taken again */
const BACKFILL_DAYS = 7;

export class NotConfigured extends Error {
  constructor() { super('Telegram is not set up: TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL_ID are needed.'); this.expose = true; this.status = 503; }
}
export const configured = () => tg.tokenSet() && tg.channelSet();

/* what is due on `today`. `addDays(date, n)` is the core's; `sent` = Set of 'kind:period' that are already sent;
   `firstDaily` = the earliest period ever logged for 'daily' (null = never ran).
   daily: yesterday back to 7 days ago, but never before the first logged day (no history dump on day one).
   weekly (+ clients file): the last full Monday..Sunday week, from Monday on, until it is sent. */
export function due({ today, addDays, weekWindow, sent, firstDaily }) {
  const yesterday = addDays(today, -1);
  const floor = firstDaily && firstDaily > addDays(today, -BACKFILL_DAYS) ? firstDaily : addDays(today, -BACKFILL_DAYS);
  const days = [];
  if (!firstDaily) days.push(yesterday);
  else for (let d = floor; d <= yesterday; d = addDays(d, 1)) days.push(d);
  const w = weekWindow(today), key = w.from + '_' + w.to;
  return {
    days: days.filter((d) => !sent.has('daily:' + d)),
    week: sent.has('weekly:' + key) ? null : { ...w, key },
    clients: sent.has('clients:' + key) ? null : { key }
  };
}

/* ---------- the three reports: build and post (no logging here) ---------- */
export async function postDaily(date) {
  const D = await run(null, (G) => buildDaily(G, date));
  D.denied = (await deniedOn(date)).map((x) => ({ time: x.time, reason: x.reason, name: x.member.name }));
  return tg.sendDocument(tg.channelId(), dailyFileName(date), dailyWorkbook(D), dailyText(D), { parse_mode: 'HTML' });
}
export async function postWeekly(from, to) {
  const W = await run(null, (G) => buildWeekly(G, from, to));
  return tg.sendDocument(tg.channelId(), weeklyFileName(from, to), weeklyWorkbook(W), weeklyText(W), { parse_mode: 'HTML' });
}
export async function postClients() {
  const { rows, date } = await run(null, (G) => { const date = G.now().date; return { date, rows: buildClients(G, date) }; });
  return tg.sendDocument(tg.channelId(), clientsFileName(date), clientsWorkbook(rows), clientsText(rows, date), { parse_mode: 'HTML' });
}

/* ---------- the log ---------- */
/* takes the (kind, period) row for this attempt; false if it is already sent or another call is working on it */
async function claim(kind, period) {
  const r = await query(
    `INSERT INTO report_log (kind, period, status) VALUES ($1, $2, 'sending')
     ON CONFLICT (kind, period) DO UPDATE SET status = 'sending', sent_at = now(), error = NULL
       WHERE report_log.status = 'failed' OR (report_log.status = 'sending' AND report_log.sent_at < now() - make_interval(mins => $3))
     RETURNING 1`, [kind, period, STALE_MIN]);
  return r.rowCount > 0;
}
const finish = (kind, period, error) => query(
  `UPDATE report_log SET status = $3, sent_at = now(), error = $4 WHERE kind = $1 AND period = $2`,
  [kind, period, error ? 'failed' : 'sent', error ? String(error.message || error).slice(0, 300) : null]);

/* claim, post, mark. Returns 'sent' | 'skipped' | 'failed'. A failure is recorded and retried by a later call. */
async function once(kind, period, post) {
  if (!(await claim(kind, period))) return 'skipped';
  try { await post(); } catch (e) {
    await finish(kind, period, e).catch(() => {});
    return 'failed';
  }
  await finish(kind, period);
  return 'sent';
}

/* POST /api/cron/run: work out what is due, send it. Response has dates and counts only. */
export async function runDue() {
  if (!configured()) throw new NotConfigured();
  const logged = await query(`SELECT kind, period FROM report_log WHERE status = 'sent'`);
  const sent = new Set(logged.rows.map((r) => r.kind + ':' + r.period));
  const first = await query(`SELECT min(period) AS p FROM report_log WHERE kind = 'daily'`);
  const today = GYM.now().date;
  const plan = due({ today, addDays: GYM.addDays, weekWindow: (t) => lastFullWeek(GYM, t), sent, firstDaily: first.rows[0].p });

  const out = { today, daily: { sent: [], skipped: [], failed: [] }, weekly: null, clients: null };
  for (const d of plan.days) out.daily[(await once('daily', d, () => postDaily(d))) + ''].push(d);
  if (plan.week) out.weekly = { period: plan.week.key, result: await once('weekly', plan.week.key, () => postWeekly(plan.week.from, plan.week.to)) };
  if (plan.clients) out.clients = { period: plan.clients.key, result: await once('clients', plan.clients.key, () => postClients()) };
  /* the weekly encrypted backup (own try: a backup problem never stops the reports above, and the other way round) */
  try { out.backup = await runBackup({ today, claim, finish }); } catch (e) { out.backup = { result: 'failed' }; console.error('Backup failed:', tg.scrub(e && e.message)); }
  out.ok = !out.daily.failed.length && (!out.weekly || out.weekly.result !== 'failed') && (!out.clients || out.clients.result !== 'failed') && out.backup.result !== 'failed';
  return out;
}

/* a manual send from the Settings card: ignores 'already sent', still logged (own kinds, so it never blocks the schedule) */
export async function sendNow(what, date) {
  if (!configured()) throw new NotConfigured();
  const G = GYM;
  let kind, period, post;
  if (what === 'daily') {
    if (!G.isDate(date)) { const e = new Error('Date is not valid.'); e.status = 400; e.expose = true; throw e; }
    kind = 'manual_daily'; period = date; post = () => postDaily(date);
  } else if (what === 'weekly') {
    const w = await run(null, (G2) => lastFullWeek(G2, G2.now().date));
    kind = 'manual_weekly'; period = w.from + '_' + w.to; post = () => postWeekly(w.from, w.to);
  } else if (what === 'clients') {
    kind = 'manual_clients'; period = await run(null, (G2) => G2.now().date); post = () => postClients();
  } else { const e = new Error('Unknown report.'); e.status = 400; e.expose = true; throw e; }
  await query(`INSERT INTO report_log (kind, period, status) VALUES ($1, $2, 'sending')
               ON CONFLICT (kind, period) DO UPDATE SET status = 'sending', sent_at = now(), error = NULL`, [kind, period]);
  try { await post(); } catch (e) { await finish(kind, period, e); throw e; }
  await finish(kind, period);
  return { kind, period };
}

/* last sent daily and weekly report, for the status card (no ids, no secrets) */
export async function lastSent() {
  const r = await query(`SELECT DISTINCT ON (k) k, period, sent_at FROM (
      SELECT CASE WHEN kind LIKE '%daily' THEN 'daily' WHEN kind LIKE '%weekly' THEN 'weekly' WHEN kind = 'backup' THEN 'backup' ELSE 'clients' END AS k, period, sent_at
        FROM report_log WHERE status = 'sent') x ORDER BY k, sent_at DESC`);
  const by = Object.fromEntries(r.rows.map((x) => [x.k, { period: x.period, at: x.sent_at }]));
  return { daily: by.daily || null, weekly: by.weekly || null, clients: by.clients || null, backup: by.backup || null };
}
