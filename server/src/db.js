import pg from 'pg';
import { config } from './config.js';

/* DATE columns come back as 'YYYY-MM-DD' strings, the same shape the GYM core uses, instead of JS Dates
   (a JS Date would shift the day by the server's time zone) */
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);
/* TIMESTAMP (no zone) columns hold Tashkent local time; give them back in the core's own shape
   'YYYY-MM-DDTHH:MM:SS' instead of a JS Date that would be read in the server's time zone */
pg.types.setTypeParser(pg.types.builtins.TIMESTAMP, (v) => (v == null ? null : v.replace(' ', 'T').slice(0, 19)));
/* NUMERIC money columns come back as numbers; amounts stay far below 2^53 */
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => (v == null ? null : Number(v)));

let pool = null;
const STATEMENT_TIMEOUT_MS = 15000;    /* no single statement may run longer than 15 s */
const IDLE_TX_TIMEOUT_MS = 30000;      /* a transaction left open (a crashed request) is ended by the database after 30 s */

export function getPool() {
  if (!pool) {
    pool = new pg.Pool({
      connectionString: config.databaseUrl, max: 10,
      idleTimeoutMillis: 300000,        /* an unused connection is closed after 5 minutes (Neon also closes idle ones itself) */
      connectionTimeoutMillis: 10000,   /* a request waits at most 10 s for a connection (a Neon database waking up), not for ever */
      keepAlive: true                   /* TCP keep-alive: a dead connection is noticed instead of hanging a request */
    });
    pool.on('error', (err) => console.error('PostgreSQL pool error:', err.message));
    /* limits per connection. Set with SET, not as startup options: a pooled (pgbouncer) Neon endpoint refuses unknown
       startup parameters. The SET is the first thing the new connection sends, so it runs before any query. */
    pool.on('connect', (client) => {
      client.query(`SET statement_timeout = ${STATEMENT_TIMEOUT_MS}; SET idle_in_transaction_session_timeout = ${IDLE_TX_TIMEOUT_MS}`)
        .catch((err) => console.error('PostgreSQL timeouts not set:', err.message));
    });
  }
  return pool;
}

export function query(text, params) {
  return getPool().query(text, params);
}

/* runs fn(client) inside one transaction: all of it is saved, or none of it */
export async function tx(fn) {
  const client = await getPool().connect();
  let broken = null;
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    /* if the ROLLBACK fails too (the connection is gone), the caller must still see the ORIGINAL error, and the broken
       connection must not go back into the pool: release(err) destroys it */
    try { await client.query('ROLLBACK'); } catch (rollbackErr) { broken = rollbackErr; console.error('ROLLBACK failed:', rollbackErr.message); }
    throw err;
  } finally {
    client.release(broken || undefined);
  }
}

export function _setPoolForTests(p) { pool = p; }   /* tests: a fake pool */

export async function closePool() {
  if (pool) { await pool.end(); pool = null; }
}
