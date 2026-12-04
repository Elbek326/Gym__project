import { Router } from 'express';
import GYM from '../../../client/src/core/gym.js';
import { query } from '../db.js';
import { config } from '../config.js';
import { audit } from '../audit.js';
import { recordAccountFailureAudit, recordUnknownFailure } from './failures.js';
import { refreshRecord } from '../core.js';
import { HttpError } from '../http.js';
import { COOKIE, cookieOptions, createSession, destroySession, destroyOtherSessions } from './sessions.js';
import { accountLockedFor, lockedFor, recordAccountFailure, recordAccountSuccess, recordFailure, recordSuccess } from './lockout.js';
import { publicUser, requireUser, signInBlock } from './middleware.js';

export const authRouter = Router();

/* a real hash to compare against when the username does not exist, so a wrong username and a wrong
   password take the same time and an attacker cannot tell which usernames exist */
let dummyHash = null;
async function dummy() { return dummyHash || (dummyHash = await GYM.hashPassword('not-a-real-password')); }

authRouter.post('/login', async (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const ip = req.ip;
  /* the cheap checks come first: a locked address never costs the server a PBKDF2 hash */
  const wait = lockedFor(ip, username);
  if (wait) throw new HttpError(429, `Too many attempts. Wait ${wait} seconds.`);

  const r = await query('SELECT * FROM users WHERE lower(username) = lower($1)', [username]);
  const u = r.rows[0] || null;
  /* the account itself, whatever the address: the same key the Telegram form uses for this user */
  const account = u ? 'uid:' + u.id : 'name:' + username.toLowerCase();
  const waitAccount = accountLockedFor(account);
  if (waitAccount) throw new HttpError(429, `Too many attempts. Wait ${waitAccount} seconds.`);
  const ok = await GYM.verifyPassword(password, u ? u.password : await dummy());
  if (!u || !ok) {
    recordFailure(ip, username);
    recordAccountFailure(account);
    /* people type their password into the username box: text that is not an existing account is never stored as text,
       and neither of the two records can grow without limit (src/auth/failures.js) */
    if (u) await recordAccountFailureAudit(u.id, u.username); else await recordUnknownFailure(ip, username);
    throw new HttpError(401, 'Wrong username or password.');
  }
  recordSuccess(ip, username);
  recordAccountSuccess(account);
  const block = await signInBlock(u);
  if (block) {
    await recordAccountFailureAudit(u.id, u.username);
    throw new HttpError(403, block);
  }
  const token = await createSession(u.id);
  res.cookie(COOKIE, token, cookieOptions(config.env === 'production'));
  /* successful sign-ins and sign-outs are not written to the audit log (only failed attempts are) */
  res.json({ user: publicUser(u) });
});

authRouter.post('/logout', async (req, res) => {
  await destroySession(req.sessionToken);
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

/* who is signed in; the page calls this on load instead of reading sessionStorage */
authRouter.get('/me', (req, res) => {
  res.json({ user: req.user ? publicUser(req.user) : null, ...(req.tg ? { tg: req.tg.state } : {}) });
});

/* same rules and messages as the core's changeOwnPassword() */
authRouter.post('/password', requireUser, async (req, res) => {
  const { current, next, confirm } = req.body || {};
  const u = req.user;
  if (!(await GYM.verifyPassword(String(current || ''), u.password))) throw new HttpError(400, 'Current password is wrong.');
  /* a longer minimum for staff (they can change money and see every member); existing short passwords still sign in */
  const min = u.role === 'member' ? 8 : 10;
  if (String(next || '').length < min) throw new HttpError(400, `New password must be at least ${min} characters.`);
  if (next !== confirm) throw new HttpError(400, 'The new passwords do not match.');
  await query('UPDATE users SET password = $1 WHERE id = $2', [await GYM.hashPassword(String(next)), u.id]);
  await refreshRecord('users', u.id);                   /* the core's copy must not keep the old hash */
  await destroyOtherSessions(u.id, req.sessionToken);   /* a stolen session elsewhere stops working */
  await audit('PASSWORD_CHANGED', u.username, u.id);
  res.json({ ok: true });
});
