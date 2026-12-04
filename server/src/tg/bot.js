/* The bot's side of a Telegram update (sent to POST /api/telegram/webhook). Only private chats get answers;
   groups and channels are just remembered, so the owner's "Find channels" keeps working while a webhook is set. */
import { run } from '../core.js';
import { audit } from '../audit.js';
import * as tg from '../telegram.js';
import { forgetChat, linkOf, rememberChat, removeLink, safeSend, setActive, setChatActive, clientNameOfUser } from './store.js';
import { HELP_TEXT, WELCOME_TEXT, remainingText, statusText } from './texts.js';

/* the public address of this app: PUBLIC_URL if set, else what the request says (honours `trust proxy`) */
export function publicBase(req) {
  const env = String(process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (env) return env;
  return req ? `${req.protocol}://${req.get('host')}` : '';
}
export const miniAppUrl = (base) => (base ? base + '/?tg=1' : '');

const openButton = (base) => (base ? { reply_markup: { inline_keyboard: [[{ text: 'Kabinetni ochish', web_app: { url: miniAppUrl(base) } }]] } } : {});

/* the member's status for /holat, from the core */
async function statusFor(clientId) {
  return run(null, (G) => {
    const c = G.S().clients[clientId]; if (!c) return null;
    const today = G.now().date, sub = G.activeSub(c.id);
    return { name: c.name, status: G.clientStatus(c, today), sub: sub ? { ...sub } : null, remaining: sub ? G.subRemaining(sub, today) : 0 };
  });
}

async function onCommand(cmd, m, base) {
  const chatId = m.chat.id, from = m.from && m.from.id;
  const link = from ? await linkOf(from) : null;
  const reply = (text, opts) => safeSend({ chat_id: chatId, tg_user_id: from }, text, opts);
  if (link && cmd === 'start' && !link.active) await setActive(from, true);   /* they came back: writing is welcome again */
  if (cmd === 'start') return reply(WELCOME_TEXT, openButton(base));
  if (cmd === 'holat') {
    const s = link && link.client ? await statusFor(link.client) : null;
    return s ? reply(statusText(s) + '\n\n' + remainingText(s.sub, s.remaining)) : reply('Avval kabinetga kiring: pastdagi tugmani bosing.', openButton(base));
  }
  if (cmd === 'chiqish') {
    if (!link) return reply('Telegram hisobingiz hech narsaga ulanmagan.', openButton(base));
    const name = await clientNameOfUser(link.user_id);
    await removeLink(from);
    await audit('TG_UNLINKED', name, link.user_id).catch(() => {});
    return reply('Telegram hisobingiz uzildi. Qayta ulash uchun /start bosing.');
  }
  return reply(HELP_TEXT);
}

export async function handleUpdate(u, base) {
  if (!u || typeof u !== 'object') return;
  const m = u.message;
  if (m && m.chat && m.chat.type === 'private' && m.from && !m.from.is_bot) {
    const t = /^\/(\w+)(?:@\w+)?(?:\s|$)/.exec(typeof m.text === 'string' ? m.text : '');
    return onCommand(t ? t[1].toLowerCase() : 'help', m, base);
  }
  const mc = u.my_chat_member;
  if (mc && mc.chat) {
    const status = mc.new_chat_member && mc.new_chat_member.status;
    if (mc.chat.type === 'private') return setChatActive(mc.chat.id, status !== 'kicked' && status !== 'left');   /* blocked / unblocked the bot */
    return ['left', 'kicked'].includes(status) ? forgetChat(mc.chat.id) : rememberChat(mc.chat);
  }
  if (u.channel_post && u.channel_post.chat) return rememberChat(u.channel_post.chat);
}

/* ---------- the owner's "Botni sozlash" ---------- */
export const COMMANDS = [
  { command: 'start', description: 'Kabinetni ochish' },
  { command: 'holat', description: 'Obuna holati' },
  { command: 'chiqish', description: 'Telegram hisobini uzish' }
];
export async function setupBot(base, secret) {
  const url = base + '/api/telegram/webhook';
  await tg.call('setWebhook', { json: { url, secret_token: secret, allowed_updates: ['message', 'my_chat_member', 'channel_post'], max_connections: 10 } });
  await tg.call('setMyCommands', { json: { commands: COMMANDS } });
  await tg.call('setChatMenuButton', { json: { menu_button: { type: 'web_app', text: 'Kabinet', web_app: { url: miniAppUrl(base) } } } });
  return { webhook: url };
}
