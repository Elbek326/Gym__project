import { randomBytes, createHash } from 'node:crypto';
import { query } from '../db.js';

export const COOKIE = 'gym_sid';
const IDLE_HOURS = 12;   /* a session ends after 12 hours without any request */
const SLIDE_AFTER_S = 300;   /* ...but the expiry is only moved forward when the last move was over 5 minutes ago */
/* absolute lifetime, counted from sign-in, however busy the session is: a stolen cookie cannot live for ever.
   Staff (owner, admin) 24 hours: a desk signs in again each morning. Members 7 days. */
const ABSOLUTE_S = { staff: 24 * 3600, member: 7 * 24 * 3600 };
const absoluteFor = (role) => (role === 'member' ? ABSOLUTE_S.member : ABSOLUTE_S.staff);

function hashToken(t) { return createHash('sha256').update(t).digest('hex'); }

/* new session for a user: returns the raw token for the cookie (only its hash is stored) */
export async function createSession(userId) {
  const token = randomBytes(32).toString('base64url');
  await query(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '${IDLE_HOURS} hours')`,
    [hashToken(token), userId]);
  query('DELETE FROM sessions WHERE expires_at < now()').catch(() => {});   /* tidy up, never blocks the sign-in */
  return token;
}

/* the signed-in user for a token (and the session's state), or null: ONE query reads session and user together.
   Every request used to write to the database to slide the expiry; now that happens at most every 5 minutes
   (`slid: true` then, and `maxAgeMs` is the new lifetime of the cookie, so the browser keeps it as long as the server does). */
export async function findSession(token) {
  if (!token) return null;
  const h = hashToken(token);
  const r = await query(
    `SELECT u.id, u.username, u.password, u.role, u.client, u.created_at,
            extract(epoch FROM now() - s.created_at)::float8 AS age_s, extract(epoch FROM now() - s.last_seen)::float8 AS idle_s
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`, [h]);
  if (!r.rowCount) return null;
  const { age_s, idle_s, ...user } = r.rows[0];
  const abs = absoluteFor(user.role);
  if (age_s > abs) {   /* over its absolute lifetime: gone for good */
    await query('DELETE FROM sessions WHERE token_hash = $1', [h]);
    return null;
  }
  if (idle_s < SLIDE_AFTER_S) return { user, slid: false };
  const idleMs = IDLE_HOURS * 3600 * 1000;
  const maxAgeMs = Math.max(1000, Math.min(idleMs, (abs - age_s) * 1000));
  await query(`UPDATE sessions SET last_seen = now(), expires_at = now() + ($2 * interval '1 millisecond') WHERE token_hash = $1`,
    [h, Math.round(maxAgeMs)]);
  return { user, slid: true, maxAgeMs: Math.round(maxAgeMs) };
}

export async function destroySession(token) {
  if (token) await query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
}

/* after a password change: sign the user out on every other device */
export async function destroyOtherSessions(userId, keepToken) {
  /* inside the Telegram Mini App there is no cookie session to keep: every session of the account ends */
  if (!keepToken) return void (await query('DELETE FROM sessions WHERE user_id = $1', [userId]));
  await query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [userId, hashToken(keepToken)]);
}

/* after somebody else's password was reset: that account is signed out everywhere, and its Telegram links end too
   (a person who knew the old password must not keep a way in) */
export async function endAccess(userId, keepToken = null) {
  await destroyOtherSessions(userId, keepToken);
  await query('DELETE FROM tg_links WHERE user_id = $1', [userId]);
}

export function cookieOptions(isProd, maxAgeMs = IDLE_HOURS * 3600 * 1000) {
  return {
    httpOnly: true,            /* page scripts cannot read it, so an XSS bug cannot steal the session */
    sameSite: 'lax',           /* not sent on cross-site POSTs */
    secure: isProd,            /* HTTPS only in production */
    path: '/',
    maxAge: maxAgeMs
  };
}

/* reads one cookie without an extra dependency */
export function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }
    }
  }
  return null;
}
