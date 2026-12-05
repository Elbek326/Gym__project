/* The gym's own settings, kept in the `settings` table (migration 014): one row per key. A key with no row has its default.
   Today there is one: the price a day pass starts with. Add a setting by adding it to DEFINITIONS. */
import GYM from '../../client/src/core/gym.js';
import { query } from './db.js';
import { HttpError } from './http.js';

const MAX_PRICE = 1e9;

/* key -> { default, check(value) -> the clean value, or throws HttpError(400) } */
const DEFINITIONS = {
  day_pass_price: {
    default: GYM.DEFAULT_DAY_PASS_PRICE,
    check(v) {
      const n = typeof v === 'string' ? Number(v.trim()) : v;
      if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isInteger(n)) throw new HttpError(400, 'Day pass price must be a whole number.');
      if (n < 1 || n > MAX_PRICE) throw new HttpError(400, 'Day pass price must be between 1 and 1 000 000 000 UZS.');
      return n;
    }
  }
};
export const SETTING_KEYS = Object.keys(DEFINITIONS);

/* every setting, defaults filled in: { day_pass_price: 30000 } */
export async function getSettings() {
  const out = {};
  for (const k of SETTING_KEYS) out[k] = DEFINITIONS[k].default;
  const { rows } = await query('SELECT key, value FROM settings WHERE key = ANY($1::text[])', [SETTING_KEYS]);
  for (const r of rows) {
    try { out[r.key] = DEFINITIONS[r.key].check(r.value); } catch { /* a stored value that no longer passes: keep the default */ }
  }
  return out;
}

/* validates and stores the given keys (unknown keys are refused); returns the settings after the change and what changed */
export async function saveSettings(input, username) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Send the settings as an object.');
  const keys = Object.keys(input);
  if (!keys.length) throw new HttpError(400, 'Nothing to save.');
  const clean = {};
  for (const k of keys) {
    if (!Object.hasOwn(DEFINITIONS, k)) throw new HttpError(400, 'Unknown setting: ' + String(k).slice(0, 40));
    clean[k] = DEFINITIONS[k].check(input[k]);
  }
  const before = await getSettings();
  for (const k of keys) {
    await query(`INSERT INTO settings (key, value, updated_at, updated_by) VALUES ($1, $2::jsonb, now(), $3)
                 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [k, JSON.stringify(clean[k]), String(username || '').slice(0, 60)]);
  }
  const changed = keys.filter((k) => before[k] !== clean[k]).map((k) => `${k}: ${before[k]} -> ${clean[k]}`);
  return { settings: { ...before, ...clean }, changed };
}
