import { randomBytes } from 'node:crypto';
import GYM from '../../client/src/core/gym.js';
import { query, tx } from './db.js';
import { config } from './config.js';

/* creates the first admin when there are no users at all. Returns the password it set, or null.
   - random: true (production): a new random password, shown once in the log. Nobody can guess it.
   - random: false (local development): the well-known admin / admin123. */
export async function ensureFirstAdmin({ random }) {
  const { rows } = await query('SELECT count(*)::int AS n FROM users');
  if (rows[0].n > 0) return null;
  const password = random ? randomBytes(12).toString('base64url') : 'admin123';
  await query('INSERT INTO users (id, username, password, role, created_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
    ['u_admin', 'admin', await GYM.hashPassword(password), 'admin', GYM.now().iso]);
  return password;
}

const NAME_RE = /^[A-Za-z0-9_.-]{3,30}$/;

/* OWNER_USERNAME + OWNER_PASSWORD, when both are set and valid: the username, else null (with a log line) */
export function envOwner(env = config.accounts) {
  if (!env.OWNER_PASSWORD) return null;
  const username = String(env.OWNER_USERNAME || '').trim();
  if (!NAME_RE.test(username)) { console.error('OWNER_USERNAME missing or not valid: use 3 to 30 letters, digits, dots, dashes or underscores.'); return null; }
  if (env.OWNER_PASSWORD.length < 8) { console.error('OWNER_PASSWORD ignored: it must be at least 8 characters.'); return null; }
  return username;
}

/* makes sure the account exists with this role and password (old sign-ins end); writes one audit row by "server".
   Returns 'created' or 'reset'. The password itself is never logged. */
async function putEnvAccount(username, password, role, tag) {
  const hash = await GYM.hashPassword(password);
  const n = GYM.now();
  const found = await query('SELECT id FROM users WHERE lower(username) = lower($1)', [username]);
  if (found.rowCount) {
    await query('UPDATE users SET password = $1, role = $2, client = NULL WHERE id = $3', [hash, role, found.rows[0].id]);
    await query('DELETE FROM sessions WHERE user_id = $1', [found.rows[0].id]);   /* old sign-ins end */
  } else {
    await query('INSERT INTO users (id, username, password, role, created_at) VALUES ($1, $2, $3, $4, $5)',
      ['u' + GYM.uid(), username, hash, role, n.iso]);
  }
  /* the detail names the account first, so for an owner the core hides the row from admins */
  await query('INSERT INTO audit (id, d, action, detail, created_at, by) VALUES ($1, $2, $3, $4, $5, $6)',
    [GYM.uid(), n.date, 'PASSWORD_RESET', username + ' (' + tag + ')', n.iso, 'server']);
  return found.rowCount ? 'reset' : 'created';
}

/* ADMIN_PASSWORD (and optional ADMIN_USERNAME, default "admin") set in the environment: makes sure that account
   exists, is staff and has this password. It is how the first login is picked, or how to get back in after
   forgetting the password. Remove the variable after signing in: while it is set, every restart resets the
   password to this value. Returns 'created', 'reset' or null (not set or not valid).
   The account is an admin; it stays an owner only if it already is one and no owner is set in the environment
   (OWNER_USERNAME + OWNER_PASSWORD name the owner then, and the admin account is an admin again). */
export async function applyEnvAdmin(env = config.accounts) {
  const password = env.ADMIN_PASSWORD;
  if (!password) return null;
  const username = String(env.ADMIN_USERNAME || 'admin').trim();
  if (!NAME_RE.test(username)) {
    console.error('ADMIN_USERNAME ignored: use 3 to 30 letters, digits, dots, dashes or underscores.');
    return null;
  }
  if (password.length < 8) {
    console.error('ADMIN_PASSWORD ignored: it must be at least 8 characters.');
    return null;
  }
  const owner = envOwner(env);
  if (owner && owner.toLowerCase() === username.toLowerCase()) return null;   /* the same account: applyEnvOwner sets it */
  const cur = await query('SELECT role FROM users WHERE lower(username) = lower($1)', [username]);
  const role = !owner && cur.rowCount && cur.rows[0].role === 'owner' ? 'owner' : 'admin';
  return putEnvAccount(username, password, role, 'ADMIN_PASSWORD');
}

/* OWNER_USERNAME + OWNER_PASSWORD set in the environment: makes sure that account exists, is an owner and has this
   password (created if missing). Same rules as ADMIN_PASSWORD: remove OWNER_PASSWORD after signing in, or every
   restart resets the password. Its audit rows are hidden from admins. Returns 'created', 'reset' or null. */
export async function applyEnvOwner(env = config.accounts) {
  const username = envOwner(env);
  if (!username) return null;
  return putEnvAccount(username, env.OWNER_PASSWORD, 'owner', 'OWNER_PASSWORD');
}

/* an earlier version made the main admin account the owner by itself on start (audit OWNER_PROMOTED by "system").
   The gym wants that account to stay an admin and the owner to be an account of its own (OWNER_USERNAME and
   OWNER_PASSWORD). So such an account goes back to admin, but only once another owner exists: the gym is never left
   without one. The ROLE_CHANGED row says "owner", so admins do not see it. Returns the usernames changed back. */
export async function revertAutoOwner() {
  const auto = (await query(`SELECT id, username FROM users WHERE role = 'owner' AND lower(username) IN
                               (SELECT lower(detail) FROM audit WHERE action = 'OWNER_PROMOTED' AND by = 'system')`)).rows;
  if (!auto.length) return [];
  const all = (await query(`SELECT count(*)::int AS n FROM users WHERE role = 'owner'`)).rows[0].n;
  if (all - auto.length < 1) return [];
  const n = GYM.now();
  await tx(async (db) => {
    for (const u of auto) {
      await db.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [u.id]);
      await db.query('INSERT INTO audit (id, d, action, detail, created_at, by) VALUES ($1, $2, $3, $4, $5, $6)',
        [GYM.uid(), n.date, 'ROLE_CHANGED', u.username + ': owner to admin', n.iso, 'server']);
    }
  });
  return auto.map((u) => u.username);
}
