/* A small Telegram Bot API helper: one token (TELEGRAM_BOT_TOKEN), Node's own fetch / FormData / Blob.
   Reused later by a client bot (same token). The token is read at call time and NEVER put in an error or a log:
   Telegram URLs contain it, so every message passes through scrub(). */

import { config } from './config.js';

const API = 'https://api.telegram.org';

export class TelegramError extends Error {
  constructor(message, code) { super(message); this.name = 'TelegramError'; this.code = code || null; this.status = 502; this.expose = true; }
}

export const botToken = () => config.telegramBotToken;
export const channelId = () => config.telegramChannelId;
export const tokenSet = () => !!botToken();
export const channelSet = () => !!channelId();

/* removes the token, and anything shaped like one, from a text */
export function scrub(text) {
  let s = String(text == null ? '' : text);
  const t = botToken();
  if (t) s = s.split(t).join('***');
  return s.replace(/bot\d{5,}:[A-Za-z0-9_-]{20,}/g, 'bot***').replace(/\d{5,}:[A-Za-z0-9_-]{30,}/g, '***');
}

/* calls one Bot API method; resolves with `result`, throws a TelegramError with a readable, token-free message */
export async function call(method, { json, form, timeoutMs = 20000 } = {}) {
  const token = botToken();
  if (!token) throw new TelegramError('The Telegram bot token is not set.');
  const init = { method: 'POST', signal: AbortSignal.timeout(timeoutMs) };
  if (form) init.body = form;
  else { init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(json || {}); }
  let res, body;
  try {
    res = await fetch(`${API}/bot${token}/${method}`, init);
    const text = await res.text();
    try { body = JSON.parse(text); } catch { body = null; }
  } catch (e) {
    const timedOut = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
    throw new TelegramError(timedOut ? 'Telegram did not answer in time.' : 'Could not reach Telegram.');
  }
  if (body && body.ok) return body.result;
  const code = body && body.error_code ? body.error_code : res.status;
  const desc = body && body.description ? scrub(body.description) : 'HTTP ' + res.status;
  throw new TelegramError('Telegram: ' + desc, code);
}

export function sendMessage(chatId, text, opts = {}) {
  return call('sendMessage', { json: { chat_id: chatId, text, disable_web_page_preview: true, ...opts } });
}

const MIME = { xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
export function sendDocument(chatId, filename, buffer, caption, opts = {}) {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  if (caption) form.append('caption', caption);
  for (const [k, v] of Object.entries(opts)) if (v != null) form.append(k, String(v));
  const ext = String(filename).split('.').pop().toLowerCase();
  form.append('document', new Blob([buffer], { type: MIME[ext] || 'application/octet-stream' }), filename);
  return call('sendDocument', { form, timeoutMs: 45000 });
}

/* recent updates the bot received. Does not work while a webhook is set (Telegram answers 409). */
export async function getUpdates(opts = {}) {
  try {
    return await call('getUpdates', { json: { limit: 100, timeout: 0, allowed_updates: ['my_chat_member', 'channel_post', 'message'], ...opts } });
  } catch (e) {
    if (e.code === 409) throw new TelegramError('A webhook is set for this bot, so channels cannot be found this way. Take the channel id from the webhook updates instead.', 409);
    throw e;
  }
}

/* channels and groups the bot was added to, from a getUpdates result: [{ id, title, type }] */
export function chatsFromUpdates(updates) {
  const found = new Map();
  for (const u of updates || []) {
    const m = u.my_chat_member;
    const chat = m ? m.chat : (u.channel_post || u.message || {}).chat;
    if (!chat || chat.type === 'private') continue;
    if (m && ['left', 'kicked'].includes(m.new_chat_member && m.new_chat_member.status)) { found.delete(chat.id); continue; }
    found.set(chat.id, { id: String(chat.id), title: chat.title || chat.username || '', type: chat.type });
  }
  return [...found.values()];
}
