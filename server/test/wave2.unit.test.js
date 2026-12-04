import { describe, it, expect, afterAll } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { EventEmitter } from 'node:events';
import express from 'express';
import { precompressed } from '../src/precompressed.js';
import { encryptBackup, decryptBackup, MAGIC } from '../src/backupCrypto.js';
import { weekStart } from '../src/reports/backup.js';
import { requestLog, version, installProcessHandlers } from '../src/obs.js';
import { matches, etagOf } from '../src/etag.js';

describe('encrypted backup file', () => {
  const KEY = 'a-long-secret-key-123';
  const text = JSON.stringify({ app: 'gym-manager-pro', version: 1, tables: { clients: { c1: { id: 'c1', name: 'Ali' } } }, faces: [] });
  it('round-trips, has the BSGB1 header, and never contains the plain text', async () => {
    const enc = await encryptBackup(text, KEY);
    expect(enc.subarray(0, 5).equals(MAGIC)).toBe(true);
    expect(enc.toString('latin1')).not.toContain('gym-manager-pro');
    expect(await decryptBackup(enc, KEY)).toBe(text);
  });
  it('uses a new salt and iv every time', async () => {
    const a = await encryptBackup(text, KEY), b = await encryptBackup(text, KEY);
    expect(a.equals(b)).toBe(false);
    expect(a.subarray(5, 33).equals(b.subarray(5, 33))).toBe(false);
  });
  it('a wrong key, a changed byte or a foreign file fails', async () => {
    const enc = await encryptBackup(text, KEY);
    await expect(decryptBackup(enc, 'another-long-secret-key')).rejects.toThrow('wrong_key');
    const bad = Buffer.from(enc); bad[bad.length - 1] ^= 1;
    await expect(decryptBackup(bad, KEY)).rejects.toThrow('wrong_key');
    await expect(decryptBackup(Buffer.from('hello world, not a backup at all......'), KEY)).rejects.toThrow('not_a_backup');
  });
  it('refuses to encrypt with a short key', async () => {
    await expect(encryptBackup(text, 'short')).rejects.toThrow();
    await expect(encryptBackup(text, '')).rejects.toThrow();
  });
  it('the Monday of a week', () => {
    expect(weekStart('2030-01-07')).toBe('2030-01-07');   /* a Monday */
    expect(weekStart('2030-01-13')).toBe('2030-01-07');   /* the Sunday after it */
    expect(weekStart('2030-01-09')).toBe('2030-01-07');
  });
});

describe('weak ETags', () => {
  const req = (h) => ({ get: (n) => h[n.toLowerCase()] });
  it('match with or without W/, in a list, and * ', () => {
    const e = etagOf('k');
    expect(e.startsWith('W/"')).toBe(true);
    expect(matches(req({ 'if-none-match': e }), e)).toBe(true);
    expect(matches(req({ 'if-none-match': e.slice(2) }), e)).toBe(true);
    expect(matches(req({ 'if-none-match': '"x", ' + e }), e)).toBe(true);
    expect(matches(req({ 'if-none-match': '*' }), e)).toBe(true);
    expect(matches(req({ 'if-none-match': etagOf('other') }), e)).toBe(false);
    expect(matches(req({}), e)).toBe(false);
  });
});

describe('request log and version', () => {
  const run = (status, ms, url = '/api/members?q=secret-name') => {
    const lines = []; let t = 0;
    const mw = requestLog({ log: (l) => lines.push(l), clock: () => t });
    const res = new EventEmitter(); res.statusCode = status;
    mw({ method: 'GET', originalUrl: url }, res, () => {});
    t = ms; res.emit('finish');
    return lines;
  };
  it('logs 5xx and slow requests, without the query', () => {
    expect(run(500, 10)).toEqual(['[req] GET /api/members 500 10ms']);
    expect(run(200, 1501)).toEqual(['[req] GET /api/members 200 1501ms']);
  });
  it('stays quiet for fast, healthy and 4xx requests', () => {
    expect(run(200, 1500)).toEqual([]); expect(run(404, 5)).toEqual([]); expect(run(401, 5)).toEqual([]);
  });
  it('version: first 7 characters of the commit, or dev', () => {
    expect(version({ RENDER_GIT_COMMIT: 'abcdef0123456789' })).toBe('abcdef0');
    expect(version({})).toBe('dev');
  });
  it('process handlers log, and an uncaught exception ends the process', async () => {
    const proc = new EventEmitter(); const logs = []; const codes = [];
    installProcessHandlers(proc, (...a) => logs.push(a.join(' ')), (c) => codes.push(c));
    proc.emit('unhandledRejection', new Error('boom'));
    expect(logs[0]).toContain('Unhandled rejection'); expect(codes).toEqual([]);
    proc.emit('uncaughtException', new Error('bad'));
    expect(logs[1]).toContain('Uncaught exception');
    await new Promise((r) => setTimeout(r, 250));
    expect(codes).toEqual([1]);
  });
});

describe('pre-compressed assets', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsg-assets-'));
  const JS = 'console.log("hello hello hello hello hello");';
  fs.writeFileSync(path.join(dir, 'app.js'), JS);
  fs.writeFileSync(path.join(dir, 'app.js.br'), brotliCompressSync(JS));
  fs.writeFileSync(path.join(dir, 'app.js.gz'), gzipSync(JS));
  fs.writeFileSync(path.join(dir, 'only-gz.css'), 'a{b:c}'); fs.writeFileSync(path.join(dir, 'only-gz.css.gz'), gzipSync('a{b:c}'));
  fs.writeFileSync(path.join(dir, 'plain.txt'), 'plain');
  fs.writeFileSync(path.join(dir, 'orphan.js.br'), brotliCompressSync('x'));   /* a .br without its original: never served for orphan.js */
  fs.mkdirSync(path.join(dir, '..', path.basename(dir) + '-secret'), { recursive: true });
  fs.writeFileSync(path.join(dir, '..', path.basename(dir) + '-secret', 'x.js'), 'SECRET'); fs.writeFileSync(path.join(dir, '..', path.basename(dir) + '-secret', 'x.js.br'), 'SECRET');
  const app = express();
  app.use('/assets', precompressed(dir), express.static(dir, { immutable: true, maxAge: '1y' }));
  const server = http.createServer(app);
  const ready = new Promise((r) => server.listen(0, r));
  afterAll(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(dir + '-secret', { recursive: true, force: true }); });
  /* raw: no automatic decoding, so the bytes and headers are exactly what the server sent */
  const get = async (p, enc) => { await ready; return new Promise((resolve, reject) => {
    http.get({ port: server.address().port, path: p, headers: enc ? { 'Accept-Encoding': enc } : {} }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  }); };

  it('serves .br with the original type, vary and immutable caching', async () => {
    const r = await get('/assets/app.js', 'gzip, br');
    expect(r.status).toBe(200);
    expect(r.headers['content-encoding']).toBe('br');
    expect(r.headers['content-type']).toMatch(/^(text|application)\/javascript/);
    expect(r.headers.vary).toMatch(/Accept-Encoding/i);
    expect(r.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(r.body.toString()).not.toBe(JS);
    expect((await import('node:zlib')).brotliDecompressSync(r.body).toString()).toBe(JS);
  });
  it('falls back to .gz, then to the plain file', async () => {
    const g = await get('/assets/app.js', 'gzip');
    expect(g.headers['content-encoding']).toBe('gzip'); expect((await import('node:zlib')).gunzipSync(g.body).toString()).toBe(JS);
    const css = await get('/assets/only-gz.css', 'br, gzip');
    expect(css.headers['content-encoding']).toBe('gzip'); expect(css.headers['content-type']).toMatch(/text\/css/);
    const plain = await get('/assets/app.js');
    expect(plain.headers['content-encoding']).toBeUndefined(); expect(plain.body.toString()).toBe(JS); expect(plain.headers.vary).toMatch(/Accept-Encoding/i);
    const none = await get('/assets/plain.txt', 'br, gzip');
    expect(none.headers['content-encoding']).toBeUndefined(); expect(none.body.toString()).toBe('plain');
  });
  it('q=0 means not accepted', async () => {
    const r = await get('/assets/app.js', 'br;q=0, gzip');
    expect(r.headers['content-encoding']).toBe('gzip');
  });
  it('a .br without its original is not served, and a missing file is 404', async () => {
    expect((await get('/assets/orphan.js', 'br')).status).toBe(404);
    expect((await get('/assets/nope.js', 'br')).status).toBe(404);
  });
  it('cannot leave the folder', async () => {
    const sec = path.basename(dir) + '-secret';
    for (const p of [`/assets/../${sec}/x.js`, `/assets/%2e%2e/${sec}/x.js`, `/assets/..%2f${sec}/x.js`, '/assets/%00app.js', '/assets/%2e%2e%2f%2e%2e%2fetc%2fpasswd']) {
      const r = await get(p, 'br');
      expect(r.body.toString()).not.toContain('SECRET');
      expect(r.headers['content-encoding']).toBeUndefined();
    }
  });
});
