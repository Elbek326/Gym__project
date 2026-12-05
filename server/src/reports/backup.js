/* The weekly encrypted backup, posted to the private Telegram channel by the cron run (see service.js runDue).
   Content: the core tables in the same JSON the Settings backup writes, plus the `faces` rows (key `faces`, which the
   restore reads too). Gzipped, then AES-256-GCM with BACKUP_KEY (src/backupCrypto.js). A backup is NEVER sent in
   the clear: without a key of 16+ characters nothing is built or sent. */
import GYM from '../../../client/src/core/gym.js';
import { run } from '../core.js';
import { query } from '../db.js';
import { encryptBackup, keyOk } from '../backupCrypto.js';
import * as tg from '../telegram.js';
import { config } from '../config.js';

/* Telegram's bot upload limit is 50 MB; a little room is left for the multipart wrapper */
export const MAX_BYTES = 49 * 1024 * 1024;

/* the Monday of the week that `date` is in: one backup per week, whichever day the cron first runs */
export function weekStart(date) {
  const dow = new Date(date + 'T00:00:00Z').getUTCDay();   /* 0 = Sunday */
  return GYM.addDays(date, -((dow + 6) % 7));
}

export const backupFileName = (date) => `bek-sport-zaxira-${date}.bsgb`;
export const backupCaption = (date) => `🔐 Bek Sport Gym: haftalik shifrlangan zaxira (${date}). Faqat BACKUP_KEY bilan ochiladi.`;

/* the plain JSON text: core tables as the Settings backup, plus the faces rows */
export async function buildBackupText() {
  const core = await run(null, (G) => JSON.stringify({ app: 'gym-manager-pro', version: 1, created_at: G.now().iso, tables: G.S() }));
  const faces = (await query('SELECT client, descriptors, learned, consent_at, created_by, model, updated_at, learned_at FROM faces ORDER BY client')).rows;
  /* splice `faces` into the object without parsing the (large) core text again */
  return core.slice(0, -1) + ',"faces":' + JSON.stringify(faces) + '}';
}

/* claim / finish are the report log's (service.js passes them in, so this file has no import cycle) */
export async function runBackup({ today, claim, finish, maxBytes = MAX_BYTES }) {
  const key = config.backupKey;
  if (!keyOk(key)) return { result: 'skipped', reason: 'no_key' };
  const period = weekStart(today);
  if (!(await claim('backup', period))) return { period, result: 'skipped', reason: 'already_done' };
  let enc;
  try { enc = await encryptBackup(await buildBackupText(), key); } catch (e) {
    await finish('backup', period, e).catch(() => {});
    return { period, result: 'failed' };
  }
  if (enc.length > maxBytes) {
    await finish('backup', period, new Error('too_big')).catch(() => {});   /* logged 'failed': tried again by the next run, which stays too big until the data shrinks */
    return { period, result: 'skipped', reason: 'too_big' };
  }
  try { await tg.sendDocument(tg.channelId(), backupFileName(today), enc, backupCaption(today)); } catch (e) {
    await finish('backup', period, e).catch(() => {});
    return { period, result: 'failed' };
  }
  await finish('backup', period);
  return { period, result: 'sent' };
}
