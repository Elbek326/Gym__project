import { Router } from 'express';
import { requireOwner } from '../auth/middleware.js';
import { HttpError } from '../http.js';
import * as tg from '../telegram.js';
import { config } from '../config.js';
import { lastSent, sendNow, NotConfigured } from '../reports/service.js';
import { publicBase, setupBot } from '../tg/bot.js';
import { storedChats } from '../tg/store.js';

/* the Telegram card in Settings: owner only. The token and the channel id never leave the server:
   the browser learns only whether they are set (and the ids of channels it asks to discover, to copy into Render). */
export const telegramRouter = Router();
telegramRouter.use(requireOwner);

/* a light limit for the buttons that post or call Telegram: 8 per minute for the whole app (one owner) */
const hits = [];
function limited(req, res, next) {
  const now = Date.now();
  while (hits.length && now - hits[0] > 60000) hits.shift();
  if (hits.length >= 8) return next(new HttpError(429, 'Too many requests. Wait a minute.'));
  hits.push(now);
  next();
}
export function _resetLimit() { hits.length = 0; }

telegramRouter.get('/status', async (req, res) => {
  res.json({ token: tg.tokenSet(), channel: tg.channelSet(), cron: !!config.cronSecret, webhook_secret: !!config.telegramWebhookSecret, last: await lastSent() });
});

telegramRouter.post('/discover', limited, async (req, res) => {
  if (!tg.tokenSet()) throw new HttpError(400, 'The Telegram bot token is not set.');
  /* with a webhook set Telegram refuses getUpdates (409): then the groups and channels the webhook saw are the answer */
  let chats = [];
  try { chats = tg.chatsFromUpdates(await tg.getUpdates()); } catch (e) { if (e.code !== 409) throw e; }
  const known = new Set(chats.map((c) => c.id));
  res.json({ chats: chats.concat((await storedChats()).filter((c) => !known.has(c.id))) });
});

/* the webhook as Telegram sees it: set or not, and its last error. Never the token or the secret. */
telegramRouter.get('/webhook-info', async (req, res) => {
  const secret = !!config.telegramWebhookSecret;
  if (!tg.tokenSet()) return res.json({ token: false, secret, set: false });
  const i = await tg.call('getWebhookInfo', { timeoutMs: 8000 });
  res.json({
    token: true, secret, set: !!i.url, current: !!i.url && i.url === publicBase(req) + '/api/telegram/webhook',
    pending: i.pending_update_count || 0, last_error: i.last_error_message ? tg.scrub(i.last_error_message).slice(0, 200) : '',
    last_error_at: i.last_error_date ? new Date(i.last_error_date * 1000).toISOString() : null
  });
});

/* "Botni sozlash": webhook + commands + menu button */
telegramRouter.post('/setup', limited, async (req, res) => {
  if (!tg.tokenSet()) throw new HttpError(400, 'The Telegram bot token is not set.');
  const secret = config.telegramWebhookSecret;
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(secret)) throw new HttpError(400, 'TELEGRAM_WEBHOOK_SECRET must be set: 16 to 256 letters, digits, _ or -.');
  const base = publicBase(req);
  if (!/^https:\/\//.test(base)) throw new HttpError(400, 'The bot needs a public https address. Set PUBLIC_URL.');
  await setupBot(base, secret);
  res.json({ ok: true });
});

telegramRouter.post('/test', limited, async (req, res) => {
  if (!tg.tokenSet() || !tg.channelSet()) throw new NotConfigured();
  await tg.sendMessage(tg.channelId(), '✅ Bek Sport Gym: sinov xabari. Hisobotlar shu kanalga keladi.');
  res.json({ ok: true });
});

telegramRouter.post('/send', limited, async (req, res) => {
  const b = req.body || {};
  const out = await sendNow(String(b.what || ''), b.date ? String(b.date) : undefined);
  res.json({ ok: true, ...out });
});
