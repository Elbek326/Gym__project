import { Router, json } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import GYM from '../../../client/src/core/gym.js';
import { query } from '../db.js';
import { audit } from '../audit.js';
import { HttpError } from '../http.js';
import { publicUser, requireUser, signInBlock } from '../auth/middleware.js';
import { accountLockedFor, lockedFor, recordAccountFailure, recordAccountSuccess, recordFailure, recordSuccess } from '../auth/lockout.js';
import { looksLikePhone, phoneKey } from '../tg/phone.js';
import { clientNameOfUser, linkOf, notifyReplaced, removeLink, saveLink } from '../tg/store.js';
import { handleUpdate, publicBase } from '../tg/bot.js';

/* ---------- POST /api/telegram/webhook: Telegram calls this ----------
   Authorised only by the secret Telegram echoes in X-Telegram-Bot-Api-Secret-Token (set with setWebhook).
   No cookie, no session: so it sits before the JSON-only CSRF guard and reads its own JSON body. */
export const webhookRouter = Router();
const same = (a, b) => { const h = (x) => createHash('sha256').update(String(x)).digest(); return timingSafeEqual(h(a), h(b)); };

webhookRouter.post('/', json({ limit: '256kb' }), async (req, res) => {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret) throw new HttpError(503, 'TELEGRAM_WEBHOOK_SECRET is not set on the server.');
  const given = req.get('x-telegram-bot-api-secret-token');
  if (!given || !same(given, secret)) throw new HttpError(401, 'Unauthorized.');
  try { await handleUpdate(req.body, publicBase(req)); }
  catch (e) { console.error('Telegram update failed:', e && e.name, e && e.code || ''); }   /* never a 5xx: Telegram would retry the same update */
  res.json({ ok: true });
});

/* ---------- member linking (the Mini App's sign-in form) ---------- */
export const tgMemberRouter = Router();

let dummyHash = null;
const dummy = async () => dummyHash || (dummyHash = await GYM.hashPassword('not-a-real-password'));

/* member accounts that the typed text could mean: a login name, or the phone of a member who has an account */
async function candidates(id) {
  const out = new Map();
  const byName = await query(`SELECT * FROM users WHERE role = 'member' AND lower(username) = lower($1)`, [id]);
  for (const u of byName.rows) out.set(u.id, u);
  const key = phoneKey(id);
  if (key.length >= 7) {
    const all = await query(`SELECT u.*, c.phone FROM users u JOIN clients c ON c.id = u.client WHERE u.role = 'member' AND c.phone IS NOT NULL`);
    for (const u of all.rows) if (phoneKey(u.phone) === key) out.set(u.id, u);
  }
  return [...out.values()].slice(0, 5);
}

tgMemberRouter.post('/link', async (req, res) => {
  const tgUser = req.tg && req.tg.tgUser;
  if (!tgUser) throw new HttpError(401, 'Open this page from the Telegram bot.');
  const id = String((req.body || {}).id || '').trim().slice(0, 80);
  const password = String((req.body || {}).password || '');
  const ip = req.ip, who = 'tg:' + tgUser.id;
  /* what the person typed, as one key: every way of writing the same phone number (+998 90 123 45 67, 901234567...)
     counts against the same limit, instead of each spelling getting a fresh 5 tries */
  const idKey = looksLikePhone(id) ? 'ph:' + phoneKey(id) : id.toLowerCase();
  const wait = Math.max(lockedFor(ip, idKey), lockedFor(ip, who), lockedFor('telegram', who));
  if (wait) throw new HttpError(429, `Too many attempts. Wait ${wait} seconds.`);

  /* every candidate is checked and a dummy hash is used when there is none, so the time never tells whether the phone exists */
  let found = null;
  const list = id ? await candidates(id) : [];
  /* the accounts the guess is aimed at (shared with the web sign-in form), checked BEFORE any PBKDF2 work */
  const accounts = !id ? [] : list.length ? list.map((u) => 'uid:' + u.id) : ['name:' + idKey];
  const waitAccount = Math.max(0, ...accounts.map((a) => accountLockedFor(a)));
  if (waitAccount) throw new HttpError(429, `Too many attempts. Wait ${waitAccount} seconds.`);
  if (!list.length) await GYM.verifyPassword(password, await dummy());
  for (const u of list) if (!found && (await GYM.verifyPassword(password, u.password)) && !(await signInBlock(u))) found = u;
  if (!found) {
    recordFailure(ip, idKey); recordFailure(ip, who); recordFailure('telegram', who);
    accounts.forEach((a) => recordAccountFailure(a));
    await audit('TG_LINK_FAILED', 'Telegram sign-in failed');   /* no phone, no login: they may be someone else's */
    throw new HttpError(401, 'Wrong username or password.');
  }
  recordSuccess(ip, idKey); recordSuccess(ip, who); recordSuccess('telegram', who);
  recordAccountSuccess('uid:' + found.id);

  const old = await linkOf(tgUser.id);
  if (old && old.user_id !== found.id) await audit('TG_UNLINKED', await clientNameOfUser(old.user_id), old.user_id);
  const replaced = await saveLink(tgUser.id, found.id, tgUser.id);   /* a private chat has the same number as the user */
  await audit('TG_LINKED', await clientNameOfUser(found.id), found.id);
  if (replaced.length) await notifyReplaced(replaced);   /* the member's earlier Telegram account is told it lost the cabinet */
  res.json({ user: publicUser(found) });
});

tgMemberRouter.post('/unlink', requireUser, async (req, res) => {
  const tgUser = req.tg && req.tg.tgUser;
  if (!tgUser) throw new HttpError(401, 'Open this page from the Telegram bot.');
  const userId = await removeLink(tgUser.id);
  if (userId) await audit('TG_UNLINKED', await clientNameOfUser(userId), userId);
  res.json({ ok: true });
});
