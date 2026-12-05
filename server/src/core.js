/* The GYM core on the server.

   The business rules are the same tested code the browser used (client/src/core/gym.js). The core works on an
   in-memory copy of all tables, so the server keeps one: loaded from PostgreSQL at start, and every change the
   core makes is written back in ONE transaction before the next request runs.

   - Calls are queued (one at a time), because the core acts for one signed-in user at a time.
   - If saving fails, or a rule fails half way, memory is reloaded from the database, so it never drifts.
   - The audit log is NOT kept in memory (it is the biggest table and nothing in the rules reads it): the core hands each
     audit row to the saver, which inserts it in the same transaction, and /api/audit reads it from SQL (api/auditlog.js).
   - Second writers (an old instance during a deploy, psql, a script): the mutable tables carry a `version`; every UPDATE is
     `WHERE id = $1 AND version = $2`. If it finds nothing, the whole save is rolled back, memory is reloaded and the job
     runs once more; if that fails too the caller gets a 409. See VERSIONED below and migration 013.
   Trade-off: one server process only. Plenty for one gym; a chain of gyms would need SQL-based rules. */
import GYM from '../../client/src/core/gym.js';
import { query, tx } from './db.js';
import { HttpError } from './http.js';

/* something else changed a row between our read and our write (see run()) */
export class ConflictError extends HttpError {
  constructor() { super(409, 'The data changed elsewhere. Try again.'); this.code = 'conflict'; }
}

/* the columns of each table, in the order of the migrations; anything else on a record is ignored */
export const COLUMNS = {
  users: ['id', 'username', 'password', 'role', 'client', 'created_at'],
  clients: ['id', 'name', 'phone', 'note', 'image', 'created_at', 'status', 'frozen_since', 'days', 'debt', 'sample'],
  subs: ['id', 'client', 'sub_type', 'start_date', 'end_date', 'total_sessions', 'used_sessions', 'price', 'is_active', 'created_at', 'sample'],
  measurements: ['id', 'client', 'created_at', 'note', 'weight', 'height', 'body_fat', 'chest', 'waist', 'bicep', 'sample'],
  products: ['id', 'name', 'category', 'price', 'cost', 'stock', 'created_at', 'sample'],
  expenses: ['id', 'category', 'amount', 'note', 'date', 'created_at', 'sample'],
  visits: ['id', 'd', 'client', 'subscription', 'visit_date', 'visit_time', 'sample'],
  txns: ['id', 'd', 'client', 'txn_type', 'category', 'amount', 'balance_after', 'note', 'created_at', 'by', 'sample'],
  sales: ['id', 'd', 'product', 'product_name', 'client', 'qty', 'unit_price', 'total', 'created_at', 'by', 'sample'],
  audit: ['id', 'd', 'action', 'detail', 'created_at', 'by']
};
/* Per table: how a change is written.
   - VERSIONED (users, clients, subs, measurements, products, expenses): rows are edited in place, so a stale write would
     silently undo somebody else's edit. UPDATE ... WHERE id AND version, version + 1; a new row is INSERT ... DO NOTHING
     (the same id already there = somebody else created it: conflict).
   - the rest (visits, txns, sales, audit): rows are only added. The core changes an existing txn or sale in exactly one
     case (unlinking a deleted member), which is safe to repeat, so INSERT ... ON CONFLICT DO UPDATE is enough: no version. */
const VERSIONED = new Set(['users', 'clients', 'subs', 'measurements', 'products', 'expenses']);
/* tables the core holds in memory: all but the audit log */
const IN_MEMORY = Object.keys(COLUMNS).filter((t) => t !== 'audit');
let versions = emptyVersions();   /* table -> Map(id -> the version we last read or wrote) */
function emptyVersions() { const v = {}; for (const t of VERSIONED) v[t] = new Map(); return v; }

/* tables whose deleted rows make the database delete or unlink other rows */
const CASCADING = new Set(['clients', 'subs', 'users']);
/* parents before children, for inserting a whole state (restore) */
const ORDER = ['clients', 'users', 'subs', 'measurements', 'products', 'expenses', 'visits', 'txns', 'sales', 'audit'];

let loaded = false;
let pending = [];            /* changes the current call made: ['put' | 'del', table, record] or ['all'] */
let queue = Promise.resolve();

GYM.Store.readOnly = false;
GYM.Store.keepAudit = false;   /* audit rows go to the saver only (see above) */
GYM.Store.write = (t, rec) => { pending.push(['put', t, rec]); };
GYM.Store.remove = (t, rec) => { pending.push(['del', t, rec]); };
GYM.Store.replaceAll = (old, now, auditRows) => { pending.push(['all', auditRows]); };

function q(name) { return '"' + name + '"'; }   /* quoted identifier: some columns (by, date) are SQL words */

function rowToRecord(row) {
  const r = { ...row };
  delete r.version;                          /* kept apart (versions), so it never shows in an API answer or a backup */
  if (r.sample === false) delete r.sample;   /* the core marks only sample data */
  return r;
}

/* (re)reads every table into the core */
export async function reload() {
  /* the 9 SELECTs run side by side (one round trip of waiting, not nine: it matters on a Neon database that is far away) */
  const names = IN_MEMORY;
  const results = await Promise.all(names.map((t) => query(`SELECT * FROM ${q(t)}`)));
  const state = {};
  const vers = emptyVersions();
  names.forEach((t, i) => {
    state[t] = {};
    for (const row of results[i].rows) {
      state[t][row.id] = rowToRecord(row);
      if (VERSIONED.has(t)) vers[t].set(row.id, row.version | 0);
    }
  });
  GYM.loadState(state);
  versions = vers;
  loaded = true;
}

/* loads the tables at start, without making anybody wait: the first request finds them already in memory.
   A request that arrives meanwhile waits for this same load instead of starting a second one. */
let warming = null;
export function warm() {
  warming = reload().finally(() => { warming = null; });
  return warming;
}

/* NOT NULL columns that older records may lack (sample data has no `by`, old backups may miss a note):
   they get the same default as the migration gives them. Nullable columns stay null. */
const DEFAULTS = {
  note: '', by: '', detail: '', days: '', status: 'active', debt: 0, sample: false,
  total_sessions: 0, used_sessions: 0, price: 0, cost: 0, stock: 0, is_active: true
};
function values(t, rec) {
  return COLUMNS[t].map((c) => {
    const v = rec[c];
    if (v != null) return v;
    if (c === 'category') return t === 'products' ? 'General' : '';
    return c in DEFAULTS ? DEFAULTS[c] : null;
  });
}

/* a change of a VERSIONED row. `ver` is the version the row should have in the database now (undefined = the row is new).
   Returns the version it has afterwards; throws ConflictError if the database row is not what we last saw. */
async function writeVersioned(db, t, rec, ver) {
  const cols = COLUMNS[t];
  const vals = values(t, rec);
  if (ver == null) {
    const r = await db.query(`INSERT INTO ${q(t)} (${cols.map(q).join(', ')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(', ')})
                              ON CONFLICT (id) DO NOTHING`, vals);
    if (!r.rowCount) throw new ConflictError();
    return 0;
  }
  const sets = cols.slice(1).map((c, i) => `${q(c)} = $${i + 2}`).join(', ');
  const r = await db.query(`UPDATE ${q(t)} SET ${sets}, version = version + 1 WHERE id = $1 AND version = $${cols.length + 1}`, [...vals, ver]);
  if (!r.rowCount) throw new ConflictError();
  return ver + 1;
}

async function upsert(db, t, rec) {
  const cols = COLUMNS[t];
  const sets = cols.slice(1).map((c) => `${q(c)} = EXCLUDED.${q(c)}`).join(', ');
  await db.query(`INSERT INTO ${q(t)} (${cols.map(q).join(', ')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(', ')})
                  ON CONFLICT (id) DO UPDATE SET ${sets}`, values(t, rec));
}

/* many rows of one table in one statement (a restore: a year of visits is thousands of rows). The rows travel as one JSON
   array and PostgreSQL turns them into typed columns itself (json_populate_recordset), so no per-row round trip.
   `values()` has already given every NOT NULL column its default, as the single-row path does. */
const BATCH = 500;
async function upsertMany(db, t, recs) {
  const cols = COLUMNS[t];
  const sets = cols.slice(1).map((c) => `${q(c)} = EXCLUDED.${q(c)}`).join(', ');
  const sql = `INSERT INTO ${q(t)} (${cols.map(q).join(', ')})
               SELECT ${cols.map(q).join(', ')} FROM json_populate_recordset(NULL::${q(t)}, $1::json)
               ON CONFLICT (id) DO UPDATE SET ${sets}`;
  for (let i = 0; i < recs.length; i += BATCH) {
    const rows = recs.slice(i, i + BATCH).map((rec) => Object.fromEntries(values(t, rec).map((v, k) => [cols[k], v])));
    await db.query(sql, [JSON.stringify(rows)]);
  }
}

/* A backup restore replaces the CORE tables only. It does not TRUNCATE ... CASCADE, which would also empty everything
   that hangs off them (faces, denied arrivals, Telegram links...).
   - subs, products, visits, txns... (nothing outside the core points at them): emptied and written again.
   - clients and users: only the rows that are not in the new state are deleted, the rest are updated in place. So a
     member or account that exists in both keeps its faces and Telegram links, and the database itself removes those of
     the members and accounts that are gone (ON DELETE CASCADE).
   - sessions: all end; they belonged to the old accounts and everyone signs in again. */
async function replaceAll(db, auditRows) {
  const S = GYM.S();
  const leaves = ORDER.filter((t) => t !== 'clients' && t !== 'users');   /* parents first */
  await db.query('DELETE FROM sessions');
  for (const t of [...leaves].reverse()) await db.query(`DELETE FROM ${q(t)}`);
  for (const t of ['users', 'clients']) await db.query(`DELETE FROM ${q(t)} WHERE id <> ALL($1::text[])`, [Object.keys(S[t])]);
  for (const t of ORDER) await upsertMany(db, t, t === 'audit' ? Object.values(auditRows || {}) : Object.values(S[t]));
}

/* writes one call's changes, all or nothing */
async function persist(ops) {
  if (!ops.length) return;
  const next = new Map();   /* 'table\0id' -> version after this save (null = deleted); only used once the transaction committed */
  await tx(async (db) => {
    next.clear();   /* tx() may be tried again by nobody, but a failed attempt must leave nothing behind */
    const all = ops.find((o) => o[0] === 'all');
    if (all) {
      await replaceAll(db, all[1]);
      /* the restore replaced everything; audit rows written in the same call (BACKUP_RESTORED) come after it */
      for (const [kind, t, rec] of ops) if (kind === 'put' && t === 'audit') await upsert(db, t, rec);
      return;
    }
    for (const [kind, t, rec] of ops) {
      if (!VERSIONED.has(t)) {
        if (kind === 'put') await upsert(db, t, rec);
        else await db.query(`DELETE FROM ${q(t)} WHERE id = $1`, [rec.id]);
        continue;
      }
      const key = t + '\0' + rec.id;
      const ver = next.has(key) ? next.get(key) : versions[t].get(rec.id);
      if (kind === 'put') next.set(key, await writeVersioned(db, t, rec, ver));
      else {
        const r = ver == null ? await db.query(`DELETE FROM ${q(t)} WHERE id = $1`, [rec.id])
                              : await db.query(`DELETE FROM ${q(t)} WHERE id = $1 AND version = $2`, [rec.id, ver]);
        /* 0 rows: either the row was already gone (deleted by a cascade of an earlier delete in this same save, or by somebody
           else: nothing to lose, the goal is reached) or it is still there with another version (changed elsewhere) */
        if (ver != null && !r.rowCount && (await db.query(`SELECT 1 FROM ${q(t)} WHERE id = $1`, [rec.id])).rowCount) throw new ConflictError();
        next.set(key, null);
      }
    }
  });
  for (const [key, v] of next) {
    const [t, id] = key.split('\0');
    if (v == null) versions[t].delete(id); else versions[t].set(id, v);
  }
}

/* runs fn(GYM) as the given user (null = nobody signed in), then saves what it changed.
   Returns fn's result. Core rule errors (AppError) come through unchanged. */
export function run(userId, fn) {
  const job = queue.then(async () => {
    if (warming) await warming.catch(() => {});   /* a failed warm-up is retried just below */
    /* A save that finds a row changed by somebody else is rolled back as a whole; memory is reloaded and the job runs once
       more on the fresh data. A second conflict is the caller's: a 409 ("try again"). */
    for (let attempt = 0; ; attempt++) {
      if (!loaded) await reload();
      pending = [];
      GYM.setSessionUser(userId);
      try {
        const out = await fn(GYM);
        const cascades = pending.some((o) => o[0] === 'all' || (o[0] === 'del' && CASCADING.has(o[1])));
        await persist(pending);
        /* the database also removed rows that point to a deleted member, plan or user (ON DELETE CASCADE / SET NULL)
           that the core did not delete itself (e.g. a real visit of a sample member), and a restore leaves the database's own normalised state: read the tables
           back so the in-memory copy matches the database again */
        if (cascades) await reload();
        return out;
      } catch (err) {
        if (pending.length) {
          /* memory may now differ from the database. If the reload below fails too, it stays "not loaded", so the NEXT
             call reloads from the database before acting, instead of working on a copy that never got saved */
          loaded = false;
          await reload().catch((e) => console.error('Reload after failure failed:', e.message));
        }
        if (err instanceof ConflictError && attempt === 0) continue;
        throw err;
      } finally {
        pending = [];
        GYM.setSessionUser(null);
      }
    }
  });
  queue = job.catch(() => {});   /* one failure must not block the next request */
  return job;
}

/* after a change made with plain SQL, refresh that one record (and its version) in memory */
export function refreshRecord(t, id) {
  if (t === 'audit') return Promise.resolve();   /* the audit log is not in memory */
  return run(null, async () => {
    const { rows } = await query(`SELECT * FROM ${q(t)} WHERE id = $1`, [id]);
    const S = GYM.S();
    if (rows[0]) S[t][id] = rowToRecord(rows[0]); else delete S[t][id];
    if (VERSIONED.has(t)) { if (rows[0]) versions[t].set(id, rows[0].version | 0); else versions[t].delete(id); }
    GYM.loadState(S);   /* clears the core's derived indexes */
  });
}

export function _resetForTests() { loaded = false; queue = Promise.resolve(); warming = null; versions = emptyVersions(); }
export function _isLoaded() { return loaded; }
