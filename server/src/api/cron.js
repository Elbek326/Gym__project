import { Router } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../http.js';
import { runDue } from '../reports/service.js';

/* POST /api/cron/run: the outside scheduler (cron-job.org) calls this once a day. Authorised ONLY by the header
   "Authorization: Bearer <CRON_SECRET>" (no cookie, no session), which is why it is mounted before the JSON-only
   CSRF guard: a cross-site form cannot know the secret. The server decides what is due, so extra calls are harmless. */
export const cronRouter = Router();

/* constant-time compare: hash both sides first so the lengths are equal and nothing leaks */
function sameSecret(a, b) {
  const h = (x) => createHash('sha256').update(String(x)).digest();
  return timingSafeEqual(h(a), h(b));
}

cronRouter.post('/run', async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) throw new HttpError(503, 'CRON_SECRET is not set on the server.');
  const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
  if (!m || !sameSecret(m[1], secret)) throw new HttpError(401, 'Unauthorized.');
  res.json(await runDue());
});
