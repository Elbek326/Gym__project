import { query } from '../db.js';
import { HttpError } from '../http.js';
import { COOKIE, cookieOptions, findSession, readCookie } from './sessions.js';
import { config } from '../config.js';
import { telegramAuth } from '../tg/store.js';

/* the same rules as the core's roleOk() and loginBlock(): only owner, admin and member exist,
   and a member account must still be linked to an existing member */
export async function signInBlock(u) {
  if (u.role === 'admin' || u.role === 'owner') return null;
  if (u.role === 'member') {
    const r = await query('SELECT 1 FROM clients WHERE id = $1', [u.client]);
    return r.rowCount ? null : 'This account is no longer linked to a member. Ask an admin.';
  }
  return 'This role no longer exists. Ask an admin.';
}

/* what the browser may know about a user: never the password hash */
export function publicUser(u) {
  return { id: u.id, username: u.username, role: u.role, client: u.client || null };
}

/* attaches req.user (or null) on every request.
   Inside the Telegram Mini App the request carries X-Telegram-Init-Data (signed by Telegram; cookies are unreliable in
   Telegram Web's cross-site iframe). When that header is present it is the ONLY credential: it acts as the MEMBER account
   the Telegram user linked, and never as an admin or an owner (telegramAuth only returns member accounts).
   Otherwise the session cookie is used, as before. */
export async function loadUser(req, res, next) {
  req.sessionToken = readCookie(req, COOKIE);
  req.user = null;
  req.tg = null;
  const init = req.get('x-telegram-init-data');
  if (init) {
    req.tg = await telegramAuth(init);
    if (req.tg.user && !(await signInBlock(req.tg.user))) req.user = req.tg.user;
    return next();
  }
  if (req.sessionToken) {
    const s = await findSession(req.sessionToken);
    if (s && !(await signInBlock(s.user))) {
      req.user = s.user;
      /* the server just slid the session forward: slide the cookie with it, or an always-open desk tab would be signed
         out 12 hours after login even though it was in use all day */
      if (s.slid) res.cookie(COOKIE, req.sessionToken, cookieOptions(config.env === 'production', s.maxAgeMs));
    }
  }
  next();
}

export function requireUser(req, res, next) {
  if (!req.user) return next(new HttpError(401, 'Please sign in first.'));
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.user) return next(new HttpError(401, 'Please sign in first.'));
  if (req.user.role !== 'admin' && req.user.role !== 'owner') return next(new HttpError(403, 'Only an admin can do this.'));
  next();
}

/* staff = admin or owner; kept separate so a future staff role only changes this line */
export const requireStaff = requireAdmin;

/* the gym owner only: backup and restore (the backup lists every account, including owners) */
export function requireOwner(req, res, next) {
  if (!req.user) return next(new HttpError(401, 'Please sign in first.'));
  if (req.user.role !== 'owner') return next(new HttpError(403, 'Only an owner can do this.'));
  next();
}

/* CSRF guard: a request that changes data must be JSON. A plain HTML form on another site cannot send
   application/json without a CORS preflight, which this API never allows. Together with SameSite=Lax this
   stops cross-site requests from acting with the user's cookie. */
export function jsonOnlyWrites(req, res, next) {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !req.is('application/json')) {
    return next(new HttpError(415, 'Send the request as JSON.'));
  }
  next();
}
