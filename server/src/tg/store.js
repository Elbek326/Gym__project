/* Telegram links, the initData sign-in, and everything the bot sends to a member.
   Sending is best effort: every function here catches its own errors, so a Telegram outage can never fail a
   check-in or a cron run. Logs carry no personal data (no names, phones or message texts). */
import { query, tx } from '../db.js';
import { run } from '../core.js';
import * as tg from '../telegram.js';
import { verifyInitData } from './initdata.js';
import { checkInText, deniedText, dueReminders, reminderSubKey, reminderText } from './texts.js';

/* ---------- sign in with initData (used by loadUser) ---------- */
/* -> { state: 'invalid' | 'unlinked' | 'linked', tgUser?, user? }. `user` is only ever a MEMBER account. Never throws. */
export async function telegramAuth(raw) {
  try {
    const v = verifyInitData(raw, tg.botToken());
    if (!v) return { state: 'invalid' };
    const r = await query(
      `SELECT u.id, u.username, u.password, u.role, u.client, u.created_at
         FROM tg_links l JOIN users u ON u.id = l.user_id WHERE l.tg_user_id = $1`, [v.user.id]);
    const u = r.rows[0];
    if (!u || u.role !== 'member') return { state: 'unlinked', tgUser: v.user };   /* a staff account is never reachable this way */
    return { state: 'linked', tgUser: v.user, user: u };
  } catch (e) {
    console.error('Telegram sign-in check failed:', tg.scrub(e.message));
    return { state: 'invalid' };
  }
}

/* ---------- links ---------- */
export async function linkOf(tgUserId) {
  const r = await query(`SELECT l.tg_user_id, l.chat_id, l.active, u.id AS user_id, u.client
                           FROM tg_links l JOIN users u ON u.id = l.user_id WHERE l.tg_user_id = $1`, [tgUserId]);
  return r.rows[0] || null;
}
/* One Telegram account per member account (UNIQUE(user_id), migration 011): linking replaces whatever link the member
   account had to ANOTHER Telegram account. Returns the replaced links ({ tg_user_id, chat_id }), so the caller can tell
   those chats; [] when nothing was replaced. */
export async function saveLink(tgUserId, userId, chatId) {
  return tx(async (db) => {
    const gone = await db.query('DELETE FROM tg_links WHERE user_id = $1 AND tg_user_id <> $2 RETURNING tg_user_id, chat_id', [userId, tgUserId]);
    await db.query(`INSERT INTO tg_links (tg_user_id, user_id, chat_id, active) VALUES ($1, $2, $3, true)
                    ON CONFLICT (tg_user_id) DO UPDATE SET user_id = $2, chat_id = $3, active = true, linked_at = now()`, [tgUserId, userId, chatId]);
    return gone.rows;
  });
}

/* tells the Telegram account that lost its link (best effort, never throws) */
export async function notifyReplaced(links) {
  await Promise.all(links.map((l) => safeSend(l, REPLACED_TEXT)));
}
const REPLACED_TEXT = "Kabinetingiz boshqa Telegram akkauntga ulandi. Bu siz bo'lmasangiz, administratorga murojaat qiling.";

/* what staff see about a member's Telegram link: never the Telegram user id or name */
export async function linkStatusOfClient(clientId) {
  const r = await query(`SELECT l.linked_at, l.active FROM tg_links l JOIN users u ON u.id = l.user_id
                          WHERE u.client = $1 AND u.role = 'member' LIMIT 1`, [clientId]);
  return r.rows[0] ? { linked: true, linked_at: r.rows[0].linked_at.toISOString(), active: r.rows[0].active } : { linked: false, linked_at: null, active: false };
}
/* staff unlink: true when there was a link */
export async function unlinkClient(clientId) {
  const r = await query(`DELETE FROM tg_links WHERE user_id IN (SELECT id FROM users WHERE client = $1 AND role = 'member') RETURNING 1`, [clientId]);
  return r.rowCount > 0;
}

export async function removeLink(tgUserId) {
  const r = await query('DELETE FROM tg_links WHERE tg_user_id = $1 RETURNING user_id', [tgUserId]);
  return r.rows[0] ? r.rows[0].user_id : null;
}
export const setActive = (tgUserId, active) => query('UPDATE tg_links SET active = $2 WHERE tg_user_id = $1', [tgUserId, active]);
export const setChatActive = (chatId, active) => query('UPDATE tg_links SET active = $2 WHERE chat_id = $1', [chatId, active]);

/* the member's name for the audit log (never the phone) */
export async function clientNameOfUser(userId) {
  const r = await query('SELECT c.name FROM users u JOIN clients c ON c.id = u.client WHERE u.id = $1', [userId]);
  return r.rows[0] ? r.rows[0].name : '';
}

/* the Telegram chats of a member's account: active links only */
async function activeLinksOfClient(clientId) {
  const r = await query(`SELECT l.tg_user_id, l.chat_id, u.id AS user_id
                           FROM tg_links l JOIN users u ON u.id = l.user_id
                          WHERE u.client = $1 AND u.role = 'member' AND l.active`, [clientId]);
  return r.rows;
}

/* ---------- sending ---------- */
/* 'sent' | 'blocked' | 'failed'. Telegram 403 = the user blocked the bot: the link goes inactive and we stop writing. */
export async function safeSend(link, text, opts) {
  if (!tg.tokenSet()) return 'failed';
  try {
    await tg.sendMessage(link.chat_id, text, opts);
    return 'sent';
  } catch (e) {
    if (e && e.code === 403) { await setActive(link.tg_user_id, false).catch(() => {}); return 'blocked'; }
    console.error('Telegram send failed:', tg.scrub(e && e.message));
    return 'failed';
  }
}

async function sendToClient(clientId, text) {
  const links = await activeLinksOfClient(clientId);
  return Promise.all(links.map((l) => safeSend(l, text)));
}

/* a successful check-in: `r` is the core's check-in answer ({ client, sub, remaining }). Fire and forget. */
export function notifyCheckIn(r) {
  if (!tg.tokenSet() || !r || !r.client) return Promise.resolve();
  return sendToClient(r.client.id, checkInText(r.client.name, r.sub, r.remaining)).catch((e) => console.error('Check-in notice failed:', tg.scrub(e && e.message)));
}

/* a refused arrival, only the first one of the day (the caller passes `first`) */
export function notifyDenied(clientId, reason) {
  if (!tg.tokenSet()) return Promise.resolve();
  return (async () => {
    const name = await query('SELECT name FROM clients WHERE id = $1', [clientId]);
    if (!name.rows[0]) return;
    await sendToClient(clientId, deniedText(name.rows[0].name, reason));
  })().catch((e) => console.error('Denied notice failed:', tg.scrub(e && e.message)));
}

/* ---------- subscription reminders (daily cron) ---------- */
export async function runReminders() {
  const out = { sent: 0, skipped: 0, failed: 0, blocked: 0 };
  if (!tg.tokenSet()) return out;
  const r = await query(`SELECT l.tg_user_id, l.chat_id, u.id AS user_id, u.client
                           FROM tg_links l JOIN users u ON u.id = l.user_id
                          WHERE l.active AND u.role = 'member' AND u.client IS NOT NULL`);
  if (!r.rowCount) return out;
  const byUser = new Map();
  for (const l of r.rows) { if (!byUser.has(l.user_id)) byUser.set(l.user_id, { client: l.client, links: [] }); byUser.get(l.user_id).links.push(l); }

  /* what is due, worked out inside the core's queue (it owns the data) */
  const plan = await run(null, (G) => {
    const today = G.now().date, S = G.S(), list = [];
    for (const [userId, m] of byUser) {
      const c = S.clients[m.client]; if (!c) continue;
      const sub = G.activeSub(c.id);
      for (const kind of dueReminders(sub, today, G.clientStatus(c, today))) list.push({ userId, name: c.name, kind, sub: { ...sub } });
    }
    return list;
  });

  for (const d of plan) {
    const key = reminderSubKey(d.sub);
    const claim = await query(`INSERT INTO tg_reminders (user_id, sub_id, kind) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING 1`, [d.userId, key, d.kind]);
    if (!claim.rowCount) { out.skipped++; continue; }
    const results = await Promise.all(byUser.get(d.userId).links.map((l) => safeSend(l, reminderText(d.kind, d.name, d.sub))));
    if (results.includes('sent')) out.sent++;
    else if (results.includes('failed')) {
      out.failed++;
      await query('DELETE FROM tg_reminders WHERE user_id = $1 AND sub_id = $2 AND kind = $3', [d.userId, key, d.kind]).catch(() => {});   /* retried by the next run */
    } else out.blocked++;
  }
  return out;
}

/* ---------- groups and channels seen through the webhook ---------- */
export async function rememberChat(chat) {
  await query(`INSERT INTO tg_chats (chat_id, title, type) VALUES ($1, $2, $3)
               ON CONFLICT (chat_id) DO UPDATE SET title = $2, type = $3, seen_at = now()`, [chat.id, String(chat.title || chat.username || '').slice(0, 200), chat.type]);
}
export const forgetChat = (chatId) => query('DELETE FROM tg_chats WHERE chat_id = $1', [chatId]);
export async function storedChats() {
  const r = await query('SELECT chat_id, title, type FROM tg_chats ORDER BY seen_at DESC LIMIT 50');
  return r.rows.map((x) => ({ id: String(x.chat_id), title: x.title, type: x.type }));
}
