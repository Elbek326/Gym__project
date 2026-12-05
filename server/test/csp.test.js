import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { createApp, WORKER_CSP, WORKER_FILE } from '../src/app.js';

/* The page's Content-Security-Policy has no eval of any kind; only the Face ID worker script (assets/face-worker-<hash>.js)
   is served with 'unsafe-eval' and 'wasm-unsafe-eval'. No database is needed: these are headers.
   The built client (client/dist) is needed for the asset checks; they are skipped when it was not built. */
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
const built = existsSync(path.join(dist, 'index.html'));
const worker = built && existsSync(path.join(dist, 'assets')) ? readdirSync(path.join(dist, 'assets')).find((f) => WORKER_FILE.test(f)) : null;
const app = createApp();
const directive = (csp, name) => (csp.split(';').map((x) => x.trim()).find((x) => x.startsWith(name + ' ')) || '');

describe('Content-Security-Policy', () => {
  it('the API and the page have no eval in script-src', async () => {
    const csp = (await request(app).get('/api/ping')).headers['content-security-policy'];
    expect(directive(csp, 'script-src')).toBe("script-src 'self'");
    expect(csp).not.toMatch(/unsafe-eval/);
    expect(directive(csp, 'script-src-attr')).toBe("script-src-attr 'none'");
  });
  it('the worker policy allows eval for its own script only and stays on this origin', () => {
    expect(directive(WORKER_CSP, 'script-src')).toBe("script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'");
    expect(directive(WORKER_CSP, 'default-src')).toBe("default-src 'self'");
    expect(directive(WORKER_CSP, 'connect-src')).toBe("connect-src 'self'");
  });
  it('only a face-worker-<hash>.js file name gets the worker policy', () => {
    expect(WORKER_FILE.test('face-worker-DKNOI1rX.js')).toBe(true);
    for (const n of ['face-worker-.js', 'face-worker-x.js.map', 'index-abc.js', 'opencv-AjJB4fSW.js', '../face-worker-x.js', 'face-worker-x/y.js']) expect(WORKER_FILE.test(n)).toBe(false);
  });
  it.runIf(built)('the HTML page has no eval, and ?tg=1 still opens frame-ancestors to Telegram only', async () => {
    const plain = (await request(app).get('/')).headers['content-security-policy'];
    expect(plain).not.toMatch(/unsafe-eval/);
    expect(directive(plain, 'frame-ancestors')).toBe("frame-ancestors 'self'");
    const tg = (await request(app).get('/?tg=1')).headers['content-security-policy'];
    expect(directive(tg, 'frame-ancestors')).toBe("frame-ancestors 'self' https://web.telegram.org https://*.telegram.org");
    expect(tg).not.toMatch(/unsafe-eval/);
  });
  it.runIf(worker)('the built worker script is served with the worker policy, other assets with the page policy', async () => {
    for (const enc of ['identity', 'br']) {
      const r = await request(app).get('/assets/' + worker).set('Accept-Encoding', enc);
      expect(r.status).toBe(200);
      expect(r.headers['content-security-policy']).toBe(WORKER_CSP);
    }
    const other = readdirSync(path.join(dist, 'assets')).find((f) => /^index-.*\.js$/.test(f));
    const o = await request(app).get('/assets/' + other);
    expect(o.headers['content-security-policy']).not.toMatch(/unsafe-eval/);
  });
});
