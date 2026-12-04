/* Verifies Telegram Mini App initData, exactly as Telegram documents it (core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app):
   secret = HMAC_SHA256(key = "WebAppData", message = bot token); hash = HMAC_SHA256(key = secret, message = data-check-string),
   where the data-check-string is every field except `hash`, as "key=value" lines sorted by key, joined with "\n".
   Pure: no I/O. Returns { user, authDate } or null. Nothing here trusts a user id that is not covered by the hash. */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const MAX_AGE_SEC = 2 * 3600;   /* a Mini App session opens a fresh initData each time; two hours is plenty and shortens the life of a leaked one */

export function verifyInitData(raw, botToken, { now = Date.now(), maxAgeSec = MAX_AGE_SEC } = {}) {
  if (typeof raw !== 'string' || !raw || raw.length > 8192 || !botToken) return null;
  let params;
  try { params = new URLSearchParams(raw); } catch { return null; }
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return null;
  const pairs = [];
  const seen = new Set();
  for (const [k, v] of params) {
    if (k === 'hash') continue;
    if (seen.has(k)) return null;               /* a repeated key is never legitimate */
    seen.add(k);
    pairs.push([k, v]);
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const check = pairs.map(([k, v]) => k + '=' + v).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = createHmac('sha256', secret).update(check).digest();
  const given = Buffer.from(hash, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  const authDate = Number(params.get('auth_date'));
  if (!Number.isInteger(authDate) || authDate <= 0) return null;
  const ageSec = now / 1000 - authDate;
  if (ageSec > maxAgeSec || ageSec < -60) return null;   /* too old, or from the future (allow a minute of clock skew) */

  let user;
  try { user = JSON.parse(params.get('user') || ''); } catch { return null; }
  if (!user || !Number.isSafeInteger(user.id) || user.id <= 0 || user.is_bot) return null;
  return { user: { id: user.id, first_name: String(user.first_name || ''), username: user.username ? String(user.username) : null }, authDate };
}

/* test helper: builds a correctly signed initData string (the real thing comes from Telegram) */
export function signInitData(fields, botToken) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) params.set(k, typeof v === 'string' ? v : JSON.stringify(v));
  const check = [...params].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => k + '=' + v).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  params.set('hash', createHmac('sha256', secret).update(check).digest('hex'));
  return params.toString();
}
