/* The audit log, read from SQL. The core keeps no audit rows in memory (src/core.js): it hands each one to the saver, and
   everything that READS the log (the page, the backup) comes through here.

   Hiding owners. Nobody but an owner may learn that an owner exists, so for an admin these rows are left out (an owner
   sees every row). This is the SQL form of `auditHidden` in client/src/core/gym.js; the unit test auditlog.test.js feeds
   both the same rows and requires the same answer, so they cannot drift apart. A row is hidden when:
     - it is OWNER_PROMOTED, or its author (`by`) is an owner;
     - it is LOGIN_FAILED and the name in "Username: <name>" (without a trailing "(3 attempts)") is an owner;
     - it is an account change (PASSWORD_RESET, PASSWORD_CHANGED, USER_DELETED, USER_ADDED, ROLE_CHANGED) whose detail starts
       with an owner's name, or that makes someone an owner (USER_ADDED "... (owner)", ROLE_CHANGED "... to owner" / "owner to ...").
   The hiding is part of the WHERE of both the count and the page, so totals and page numbers only ever count visible rows. */
import { query } from './db.js';

export const PER_PAGE = 50;

const HIDDEN = String.raw`(
     action = 'OWNER_PROMOTED' OR lower("by") = ANY($1::text[])
  OR (action = 'LOGIN_FAILED' AND regexp_replace(regexp_replace(regexp_replace(lower(detail),
        '^username:\s*', ''), '\s*\(\d+ attempts?\)\s*$', ''), '^\s+|\s+$', '', 'g') = ANY($1::text[]))
  OR (action IN ('PASSWORD_RESET', 'PASSWORD_CHANGED', 'USER_DELETED', 'USER_ADDED', 'ROLE_CHANGED') AND (
        lower(substring(detail from '^[^\s:]*')) = ANY($1::text[])
     OR (action = 'USER_ADDED' AND detail ~ '\(owner\)$')
     OR (action = 'ROLE_CHANGED' AND detail ~ '\yto owner$|: owner to ')))
)`;

/* lowercased usernames of all owners */
export async function ownerNames() {
  return (await query(`SELECT lower(username) AS n FROM users WHERE role = 'owner'`)).rows.map((r) => r.n);
}

/* GET /api/audit: newest first, 50 per page, `q` searches action, detail and author. { items, page, pages, total, from, to } */
export async function listAudit({ q = '', page = 1, viewerIsOwner = false } = {}) {
  const params = [];
  const where = [];
  if (!viewerIsOwner) { params.push(await ownerNames()); where.push(`NOT ${HIDDEN}`); }
  const text = String(q || '').trim();
  if (text) {
    params.push('%' + text.replace(/[\\%_]/g, (ch) => '\\' + ch) + '%');   /* % _ and \ are plain text, not wildcards */
    where.push(`(action || ' ' || detail || ' ' || "by") ILIKE $${params.length}`);
  }
  /* with an owner viewing and no search there is no $1 at all: the HIDDEN text is only added when it is used */
  const sql = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = (await query(`SELECT count(*)::int AS n FROM audit ${sql}`, params)).rows[0].n;
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  let p = parseInt(page, 10);
  if (!isFinite(p) || p < 1) p = 1;
  if (p > pages) p = pages;
  const start = (p - 1) * PER_PAGE;
  const items = (await query(
    `SELECT id, d, action, detail, created_at, "by" FROM audit ${sql}
      ORDER BY created_at DESC, id DESC LIMIT ${PER_PAGE} OFFSET ${start}`, params)).rows;
  return { items, page: p, pages, total, from: total ? start + 1 : 0, to: Math.min(total, start + PER_PAGE) };
}

/* every row, as { id: row }: the backup file's `audit` table */
export async function auditTable() {
  const rows = (await query(`SELECT id, d, action, detail, created_at, "by" FROM audit`)).rows;
  const out = {};
  for (const r of rows) out[r.id] = r;
  return out;
}
