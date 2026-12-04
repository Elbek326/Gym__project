/* What a failed sign-in leaves behind, with a bound on both places it could grow.

   1. A username that does NOT exist: one row in the SQL table login_failures (src/../migrations/010), never in the core's
      memory or audit log. Only salted hashes (of the address and of the lowercased name), so the table can count and spot a
      single source but holds no text anybody typed (people type their password into the username box). Pruned by the cron run.
   2. A username that DOES exist: still one core audit row, but at most one per account per 10 minutes. Further failures in
      that window only raise the count in the SAME row ("Username: bek (3 attempts)"). The first part of the detail stays
      "Username: <name>", the form the core's owner-hiding filter reads (see hideOwnerFailures in reports.js). */
import { createHmac } from 'node:crypto';
import { query } from '../db.js';
import { audit } from '../audit.js';
import { refreshRecord } from '../core.js';

const KEEP_DAYS = 30;
const MAX_ROWS = 200000;          /* a hard cap on top of the age limit */
export const WINDOW_MS = 10 * 60 * 1000;

/* a secret that stays the same between restarts but is not in the database: the hashes cannot be reversed by guessing
   usernames from a copy of the table alone */
function salt() { return process.env.LOGIN_LOG_SALT || process.env.CRON_SECRET || process.env.DATABASE_URL || 'bek-sport'; }
export const hashOf = (kind, text) => createHmac('sha256', salt()).update(kind + ':' + String(text).toLowerCase()).digest('hex').slice(0, 32);

export async function recordUnknownFailure(ip, name) {
  await query('INSERT INTO login_failures (ip_hash, name_hash) VALUES ($1, $2)', [hashOf('ip', ip || ''), hashOf('name', String(name || '').slice(0, 200))]);
}

/* userId -> { since, count, id }: one entry per existing account at most, dropped when its window is over */
const windows = new Map();

/* an existing account failed: `username` is the account's own name (from the database), not what was typed */
export async function recordAccountFailureAudit(userId, username, now = Date.now()) {
  for (const [k, w] of windows) if (now - w.since >= WINDOW_MS) windows.delete(k);   /* stays as small as the number of accounts */
  const w = windows.get(userId);
  if (w) {
    w.count++;
    if (w.id) {
      await query(`UPDATE audit SET detail = $2 WHERE id = $1`, [w.id, `Username: ${username} (${w.count} attempts)`]);
      await refreshRecord('audit', w.id);
    }
    return;
  }
  const entry = { since: now, count: 1, id: null };
  windows.set(userId, entry);
  await audit('LOGIN_FAILED', 'Username: ' + username);
  const r = await query(`SELECT id FROM audit WHERE action = 'LOGIN_FAILED' AND detail = $1 ORDER BY created_at DESC, id DESC LIMIT 1`, ['Username: ' + username]);
  if (r.rows[0]) entry.id = r.rows[0].id;
}
export function _resetWindows() { windows.clear(); }

/* the cron run: 30 days, and never more than MAX_ROWS (the newest stay) */
export async function pruneLoginFailures() {
  const a = await query(`DELETE FROM login_failures WHERE at < now() - make_interval(days => $1)`, [KEEP_DAYS]);
  const b = await query(`DELETE FROM login_failures WHERE at < (SELECT at FROM login_failures ORDER BY at DESC OFFSET $1 LIMIT 1)`, [MAX_ROWS]);
  return a.rowCount + b.rowCount;
}
