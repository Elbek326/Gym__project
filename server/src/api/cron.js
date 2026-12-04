import { Router } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../http.js';
import { runDue } from '../reports/service.js';
import { runReminders } from '../tg/store.js';
import { pruneLoginFailures } from '../auth/failures.js';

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
  /* two independent jobs: the channel reports and the members' subscription reminders (need only the bot token).
     One failing never stops the other. */
  let report = null, failure = null;
  try { report = await runDue(); } catch (e) { failure = e; }
  let reminders;
  try { reminders = await runReminders(); } catch (e) { reminders = { error: 'failed' }; console.error('Reminders failed:', e && e.name); }
  /* housekeeping: failed sign-ins of unknown usernames older than 30 days */
  let pruned = null;
  try { pruned = await pruneLoginFailures(); } catch (e) { console.error('Pruning login failures failed:', e && e.name); }
  if (failure) throw failure;
  res.json({ ...report, reminders, pruned });
});
