import { Router } from 'express';
import { requireOwner } from '../auth/middleware.js';
import { HttpError } from '../http.js';
import * as tg from '../telegram.js';
import { lastSent, sendNow, NotConfigured } from '../reports/service.js';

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
  res.json({ token: tg.tokenSet(), channel: tg.channelSet(), cron: !!process.env.CRON_SECRET, last: await lastSent() });
});

telegramRouter.post('/discover', limited, async (req, res) => {
  if (!tg.tokenSet()) throw new HttpError(400, 'The Telegram bot token is not set.');
  res.json({ chats: tg.chatsFromUpdates(await tg.getUpdates()) });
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
