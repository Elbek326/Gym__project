/* A little observability, with no dependency and no personal data. */
import { config } from './config.js';

/* One line for every request that failed on the server (5xx) or was slow (> 1500 ms): method, path WITHOUT the query
   string, status, milliseconds. No body, no headers, no cookies, no query (a query can hold a name or a date). */
export const SLOW_MS = 1500;
export function requestLog({ log = console.warn, slowMs = SLOW_MS, clock = () => Number(process.hrtime.bigint() / 1000000n) } = {}) {
  return (req, res, next) => {
    const t0 = clock();
    res.on('finish', () => {
      const ms = clock() - t0;
      if (res.statusCode >= 500 || ms > slowMs) {
        log(`[req] ${req.method} ${String(req.originalUrl || req.url).split('?')[0]} ${res.statusCode} ${ms}ms`);
      }
    });
    next();
  };
}

/* the build the server runs, for /api/health: Render sets RENDER_GIT_COMMIT; elsewhere 'dev' */
export function version(env = null) {
  const c = String((env ? env.RENDER_GIT_COMMIT : config.commit) || '').trim();
  return c ? c.slice(0, 7) : 'dev';
}

/* errors nobody caught: written to the log with their stack (the stack is the server's own text, never sent to a browser).
   A promise that nobody awaited is only logged; the server keeps serving. An uncaught exception leaves the process in an
   unknown state (the in-memory core may be half-changed), so it is logged and the process exits: the host starts a fresh one,
   which reloads everything from the database. */
export function installProcessHandlers(proc = process, log = console.error, exit = (code) => process.exit(code)) {
  proc.on('unhandledRejection', (reason) => log('Unhandled rejection:', reason && reason.stack ? reason.stack : reason));
  proc.on('uncaughtException', (err) => {
    log('Uncaught exception:', err && err.stack ? err.stack : err);
    setTimeout(() => exit(1), 100).unref();   /* a moment for the log line to be written */
  });
}
