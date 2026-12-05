/* applies migrations/NNN_*.sql in order, each once, each in its own transaction.
   Applied names are kept in schema_migrations, so running it again does nothing.
   Two instances starting together (a deploy that overlaps the old one) would both see "not applied yet" and apply the
   same file twice. A session-level advisory lock on ONE dedicated connection makes the second wait until the first is
   done; it then re-reads schema_migrations and finds everything applied. The lock goes with the connection, so a crashed
   instance never leaves it held. */
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { getPool } from './db.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const LOCK_KEY = 7340211;   /* any fixed number; only the migrations use it */

export async function runMigrations(log = () => {}) {
  const c = await getPool().connect();
  let broken = null;
  try {
    /* waiting for the other instance's migrations may take longer than the pool's 15 s statement limit */
    await c.query('SET statement_timeout = 0');
    await c.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    try {
      await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
      const done = new Set((await c.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
      const files = (await readdir(dir)).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
      let applied = 0;
      for (const f of files) {
        if (done.has(f)) continue;
        const sql = await readFile(path.join(dir, f), 'utf8');
        try {
          await c.query('BEGIN');
          await c.query(sql);
          await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
          await c.query('COMMIT');
        } catch (err) {
          try { await c.query('ROLLBACK'); } catch (e) { broken = e; }
          throw err;
        }
        log('applied ' + f);
        applied++;
      }
      return applied;
    } finally {
      try { await c.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]); await c.query('SET statement_timeout = 15000'); } catch (e) { broken = broken || e; }
    }
  } finally {
    c.release(broken || undefined);
  }
}
