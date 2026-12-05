import express from 'express';
import helmet from 'helmet';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { query } from './db.js';
import { config } from './config.js';
import { authRouter } from './auth/routes.js';
import { jsonOnlyWrites, loadUser } from './auth/middleware.js';
import { membersRouter } from './api/members.js';
import { measurementsRouter } from './api/measurements.js';
import { shopRouter } from './api/shop.js';
import { financeRouter } from './api/finance.js';
import { reportsRouter } from './api/reports.js';
import { adminRouter } from './api/admin.js';
import { facesRouter } from './api/faces.js';
import { dailyRouter } from './api/daily.js';
import { settingsRouter } from './api/settings.js';
import { cronRouter } from './api/cron.js';
import { telegramRouter } from './api/telegram.js';
import { tgMemberRouter, webhookRouter } from './api/tgbot.js';
import { requestLog, version } from './obs.js';
import { precompressed } from './precompressed.js';

/* Telegram Web (web.telegram.org) shows a Mini App in an iframe, which helmet's default `frame-ancestors 'self'` and
   X-Frame-Options: SAMEORIGIN forbid. Only the HTML of the Mini App address (?tg=1) is opened up, and only to Telegram's
   own origins; every other page, and the API, stay frameable by this site alone. The desktop and mobile Telegram apps
   use a webview and are not affected by either header. X-Frame-Options cannot name an origin, so it is dropped here
   (browsers that know CSP frame-ancestors ignore it anyway, and this CSP is the one that applies). */
function allowTelegramFraming(res) {
  const csp = String(res.getHeader('Content-Security-Policy') || '');
  res.setHeader('Content-Security-Policy', csp.replace(/frame-ancestors [^;]*/, "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org"));
  res.removeHeader('X-Frame-Options');
}

/* The Face ID worker (client/src/face/worker.js, built as assets/face-worker-<hash>.js, see client/vite.config.js). A dedicated
   worker takes its Content-Security-Policy from the response headers of ITS OWN script (CSP3, "initialize a global object's CSP
   list": only blob:/data:/about: workers inherit the page's), so eval is allowed in the worker and nowhere else. The policy
   still pins everything to this origin, and a worker has no DOM to inject into. */
export const WORKER_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'; connect-src 'self'; object-src 'none'; base-uri 'none'";
export const WORKER_FILE = /^face-worker-[\w-]+\.js$/;

export const RESTORE_PATH = '/api/admin/backup/restore';

/* builds the Express app without listening, so tests can use it directly */
export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);   /* behind the host's proxy, req.ip is the real client IP (see config.js) */
  app.use(requestLog());   /* a line for every 5xx and every slow request, nothing else (src/obs.js) */
  /* helmet's default CSP: scripts are 'self' only (no eval, no inline, script-src-attr 'none'). Face ID's OpenCV runs in a Web
     Worker whose script is served with its OWN, looser policy (WORKER_CSP below, applied to that one file only), because
     opencv.js needs 'wasm-unsafe-eval' and 'unsafe-eval' (its Emscripten bindings build functions with new Function()). */
  /* Styles and fonts are the site's own: helmet's defaults also allow any https: origin for both, which nothing needs
     now that the fonts are self-hosted. 'unsafe-inline' stays for style only (the pages set inline style attributes). */
  app.use(helmet({ contentSecurityPolicy: { directives: {
    scriptSrc: ["'self'"],
    styleSrc: ["'self'", "'unsafe-inline'"],
    fontSrc: ["'self'", 'data:']
  } } }));
  /* API answers carry personal data and change at any moment: no browser, proxy or Cloudflare may keep a copy */
  app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  /* keep-alive ping for an outside scheduler (cron-job.org) that stops a free Render instance from going to sleep during
     gym hours. It answers with no database access and no session lookup, so a ping never wakes the Neon database and costs
     nothing; /api/health below does touch the database. Mounted before loadUser for exactly that reason. */
  app.get('/api/ping', (req, res) => res.json({ ok: true }));
  /* secret-authenticated (not cookie-authenticated), may send an empty body: so before the JSON-only CSRF guard */
  app.use('/api/cron', cronRouter);
  /* the Telegram bot's webhook: authorised by its own secret header, reads its own JSON body */
  app.use('/api/telegram/webhook', webhookRouter);
  app.use('/api', jsonOnlyWrites);
  /* request bodies: 1 MB is plenty (a member photo is ~40 KB). The backup restore may be large, but its 50 MB parser is
     attached to that route itself, AFTER the owner check (admin.js), so nobody can make the server buffer 50 MB unsigned. */
  const small = express.json({ limit: '1mb' });
  app.use((req, res, next) => (req.path === RESTORE_PATH ? next() : small(req, res, next)));
  app.use('/api', loadUser);

  app.use('/api/auth', authRouter);
  app.use('/api/members', membersRouter);
  app.use('/api/measurements', measurementsRouter);
  app.use('/api/shop', shopRouter);
  app.use('/api/finance', financeRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api', reportsRouter);   /* /dashboard, /analytics, /rankings, /audit */
  app.use('/api', facesRouter);     /* /faces, /members/:id/face */
  app.use('/api/daily', dailyRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/telegram', tgMemberRouter);   /* /link, /unlink: a member in the Mini App (initData), before the owner-only router */
  app.use('/api/telegram', telegramRouter);

  /* liveness and database check; `version` is the first 7 characters of the deployed commit (Render) or 'dev' */
  app.get('/api/health', async (req, res) => {
    try {
      const r = await query('SELECT 1 AS ok');
      res.json({ ok: true, db: r.rows[0].ok === 1, version: version() });
    } catch (err) {
      res.status(503).json({ ok: false, db: false, version: version(), error: 'database unavailable' });
    }
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  /* the built web app (client/dist): same origin as the API, so the session cookie just works.
     Hashed asset files are cached for a year; index.html is never stored (no-store, not just no-cache), so a new deploy,
     and with it a changed Content-Security-Policy header, reaches the browser at once instead of a cached copy's old one. */
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
  if (existsSync(path.join(dist, 'index.html'))) {
    /* assets: a pre-compressed .br / .gz next to the file is sent when the browser accepts it (src/precompressed.js), else the plain file */
    app.use('/assets', (req, res, next) => { if (WORKER_FILE.test(req.path.slice(1))) res.setHeader('Content-Security-Policy', WORKER_CSP); next(); });
    app.use('/assets', precompressed(path.join(dist, 'assets')), express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y' }));
    /* the face models never change under one file name, and the client asks for models/<file>?v=<hash of the pinned file>,
       so a new model is a new URL: a year-long cache is safe and the models are downloaded once per device */
    app.use('/models', express.static(path.join(dist, 'models'), { immutable: true, maxAge: '1y' }));
    app.use(express.static(dist, { index: false, maxAge: 0 }));
    app.get(/^(?!\/api\/).*/, (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (req.query.tg === '1') allowTelegramFraming(res);
      res.sendFile(path.join(dist, 'index.html'));
    });
  }

  /* last resort: never leak stack traces to the browser */
  app.use((err, req, res, next) => {
    if (!err.status || err.status >= 500) console.error(err);   /* expected 4xx (rule errors) are not logged */
    res.status(err.status || 500).json({ error: err.expose ? err.message : 'Internal server error' });
  });

  return app;
}
