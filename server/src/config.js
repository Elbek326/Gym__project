/* Every environment variable the server reads, in ONE place. Nothing else in src/ touches process.env.
   .env is loaded by node --env-file-if-exists (see package.json); server/.env.example lists and explains every name.

   The values are read when they are asked for (getters), not once at import: the tests change them between cases, and a
   value that is read later is never stale. validateConfig() runs once at start and fails fast on a value that is set but
   wrong, so a typo shows at deploy time, not at the first request that needs it.

   Optional settings: not set means the feature is off, and describeConfig() says so in the log at start. */

const env = process.env;
const text = (name) => env[name] || '';

const KNOWN_ENVS = ['development', 'production', 'test'];
const nodeEnv = () => env.NODE_ENV || 'development';

/* how many proxies sit in front of the app. On Render (and most hosts) one load balancer adds X-Forwarded-For;
   trusting exactly one hop gives the real client IP for sign-in throttling and cannot be spoofed further. */
function trustProxy() {
  const v = env.TRUST_PROXY;
  if (v === undefined || v === '') return nodeEnv() === 'production' ? 1 : 'loopback';
  return /^\d+$/.test(v) ? Number(v) : v;
}

export const config = {
  /* ---- the server ---- */
  get env() { return nodeEnv(); },
  get port() { return Number(env.PORT) || 3000; },
  get trustProxy() { return trustProxy(); },
  /* required: asked for when the first connection is made (src/db.js) */
  get databaseUrl() {
    if (!env.DATABASE_URL) throw new Error('Missing environment variable DATABASE_URL. Copy server/.env.example to server/.env and fill it in.');
    return env.DATABASE_URL;
  },
  /* the public address of the app (the Telegram Mini App button and webhook), without a trailing slash; '' = take it from the request */
  get publicUrl() { return String(env.PUBLIC_URL || '').trim().replace(/\/+$/, ''); },
  /* the deployed commit (Render sets it); shown, shortened, by /api/health */
  get commit() { return String(env.RENDER_GIT_COMMIT || '').trim(); },

  /* ---- accounts made from the environment at start (src/seed.js); the shape is what seed.js reads ---- */
  get accounts() {
    return { ADMIN_USERNAME: env.ADMIN_USERNAME, ADMIN_PASSWORD: env.ADMIN_PASSWORD, OWNER_USERNAME: env.OWNER_USERNAME, OWNER_PASSWORD: env.OWNER_PASSWORD };
  },

  /* ---- Telegram (optional) ---- */
  get telegramBotToken() { return text('TELEGRAM_BOT_TOKEN'); },
  get telegramChannelId() { return text('TELEGRAM_CHANNEL_ID'); },
  get telegramWebhookSecret() { return text('TELEGRAM_WEBHOOK_SECRET'); },

  /* ---- scheduler and backup (optional) ---- */
  get cronSecret() { return text('CRON_SECRET'); },
  get backupKey() { return text('BACKUP_KEY'); },
  /* mixed into the hashes of failed sign-ins of unknown usernames (src/auth/failures.js); falls back to other secrets */
  get loginLogSalt() { return env.LOGIN_LOG_SALT || env.CRON_SECRET || env.DATABASE_URL || 'bek-sport'; }
};

/* checks every value that is set; throws one Error listing what is wrong. Missing optional values are fine. */
export function validateConfig() {
  const bad = [];
  if (env.PORT !== undefined && env.PORT !== '' && !(Number.isInteger(Number(env.PORT)) && Number(env.PORT) > 0 && Number(env.PORT) < 65536)) bad.push('PORT must be a whole number from 1 to 65535.');
  if (!KNOWN_ENVS.includes(nodeEnv())) bad.push(`NODE_ENV is "${nodeEnv()}": use ${KNOWN_ENVS.join(', ')}.`);
  if (env.PUBLIC_URL && !/^https?:\/\/[^\s/]+/i.test(String(env.PUBLIC_URL).trim())) bad.push('PUBLIC_URL must start with https:// (or http:// for local tests).');
  if (!env.DATABASE_URL) bad.push('DATABASE_URL is not set. Copy server/.env.example to server/.env and fill it in.');
  if (bad.length) throw new Error('Configuration problem:\n  - ' + bad.join('\n  - '));
}

/* one line per optional feature: what is on, and what is missing for it. For the log at start; never prints a value. */
export function describeConfig() {
  const on = (v) => (v ? 'on' : 'off');
  const lines = [];
  lines.push(`Telegram channel reports: ${on(config.telegramBotToken && config.telegramChannelId)}${config.telegramBotToken ? '' : ' (TELEGRAM_BOT_TOKEN not set)'}${config.telegramChannelId ? '' : ' (TELEGRAM_CHANNEL_ID not set)'}`);
  lines.push(`Telegram client bot: ${on(config.telegramBotToken && config.telegramWebhookSecret)}${config.telegramWebhookSecret ? '' : ' (TELEGRAM_WEBHOOK_SECRET not set)'}`);
  lines.push(`Scheduler (POST /api/cron/run): ${on(config.cronSecret)}${config.cronSecret ? '' : ' (CRON_SECRET not set)'}`);
  lines.push(`Weekly encrypted backup: ${on(config.backupKey)}${config.backupKey ? '' : ' (BACKUP_KEY not set)'}`);
  return lines;
}
