import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import request from 'supertest';
import GYM from '../../client/src/core/gym.js';
import { createApp } from '../src/app.js';
import { run, reload, _resetForTests } from '../src/core.js';
import { query, closePool } from '../src/db.js';
import { _resetLockouts } from '../src/auth/lockout.js';
import { signInitData } from '../src/tg/initdata.js';

/* wave 1 hardening, server side: body limits, caching headers, ids, sessions, brute force, resets */
const hasDb = !!process.env.DATABASE_URL;
const app = createApp();
const BOSS_PW = 'owner-pass-12', ADMIN_PW = 'admin-pass-1234';
const TOKEN = '987654:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw_9';

const sidOf = (res) => { const c = (res.headers['set-cookie'] || []).find((x) => x.startsWith('gym_sid=')); return c ? c.split(';')[0] : null; };
const login = (username, password, ip = '10.0.0.1') => request(app).post('/api/auth/login').set('X-Forwarded-For', ip).send({ username, password });
async function signIn(username, password, ip) { const r = await login(username, password, ip); expect(r.status).toBe(200); return sidOf(r); }
const as = (cookie) => ({
  get: (u) => request(app).get(u).set('Cookie', cookie),
  post: (u, b = {}) => request(app).post(u).set('Cookie', cookie).send(b),
  put: (u, b = {}) => request(app).put(u).set('Cookie', cookie).send(b),
  del: (u) => request(app).delete(u).set('Cookie', cookie).send({})
});
const me = async (cookie) => (await request(app).get('/api/auth/me').set('Cookie', cookie)).body.user;
const initFor = (id) => signInitData({ query_id: 'AA' + id, user: { id, first_name: 'T' + id }, auth_date: String(Math.floor(Date.now() / 1000)) }, TOKEN);

describe.runIf(hasDb)('wave 1: server hardening', () => {
  let owner, admin, aliId;
  beforeAll(async () => {
    await query('TRUNCATE users, clients, subs, measurements, products, expenses, visits, txns, sales, audit, sessions, tg_chats CASCADE');
    _resetForTests();
    const ins = async (id, name, pw, role) => query('INSERT INTO users (id, username, password, role, created_at) VALUES ($1, $2, $3, $4, $5)', [id, name, await GYM.hashPassword(pw), role, '2026-01-01T00:00:00']);
    await ins('u_own1', 'Boss', BOSS_PW, 'owner');
    await ins('u_admin', 'admin', ADMIN_PW, 'admin');
    await run(null, () => reload());
    admin = as(await signIn('admin', ADMIN_PW));
    owner = as(await signIn('boss', BOSS_PW));
    aliId = (await admin.post('/api/members', { name: 'Ali Valiyev', phone: '+998 90 111 22 33', login: 'ali', password: 'ali-pass-12' })).body.id;
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
  });
  afterAll(async () => { delete process.env.TELEGRAM_BOT_TOKEN; await closePool(); });
  beforeEach(() => _resetLockouts());
  afterEach(() => vi.restoreAllMocks());

  /* ---------- S2: the 50 MB parser sits behind the owner check ---------- */
  describe('backup restore body', () => {
    const big = { text: 'x'.repeat(2 * 1024 * 1024) };   /* 2 MB: over the 1 MB global limit, far under the 50 MB restore limit */
    /* a server that answers before it has read a large body may close the socket while the client is still sending:
       supertest then reports ECONNRESET instead of the status. Both mean the same: the body was not buffered. */
    const status = (p) => p.then((r) => r.status, (e) => (e && e.code === 'ECONNRESET' ? 'reset' : Promise.reject(e)));
    it('refuses an unsigned oversize body with 401, without parsing it', async () => {
      expect([401, 'reset']).toContain(await status(request(app).post('/api/admin/backup/restore').send(big)));
    });
    it('does not even wait for the body: a 50 MB Content-Length with nothing sent is answered 401 at once', async () => {
      const server = app.listen(0);
      try {
        const out = await new Promise((resolve, reject) => {
          const req = http.request({ port: server.address().port, method: 'POST', path: '/api/admin/backup/restore',
            headers: { 'content-type': 'application/json', 'content-length': String(50 * 1024 * 1024) } }, (res) => { resolve(res.statusCode); res.resume(); req.destroy(); });
          req.on('error', (e) => (e.code === 'ECONNRESET' ? undefined : reject(e)));
          req.write('{"text":"');   /* a few bytes only; the parser, if it ran, would wait for the other 50 MB */
          setTimeout(() => reject(new Error('no answer: the body is being waited for')), 3000);
        });
        expect(out).toBe(401);
      } finally { server.close(); }
    });
    it('a signed-in admin (not owner) gets 403', async () => {
      expect([403, 'reset']).toContain(await status(admin.post('/api/admin/backup/restore', big)));
    });
    it('the owner may send a large body (not 413): the core then refuses the garbage', async () => {
      const res = await owner.post('/api/admin/backup/restore', big);
      expect(res.status).toBe(400);
    });
    it('every other route still has the 1 MB limit', async () => {
      const res = await admin.post('/api/members', { name: 'x', note: 'y'.repeat(2 * 1024 * 1024) });
      expect(res.status).toBe(413);
    });
  });

  /* ---------- S16 ---------- */
  it('every /api answer is Cache-Control: no-store', async () => {
    for (const url of ['/api/health', '/api/auth/me', '/api/does-not-exist']) {
      expect((await request(app).get(url)).headers['cache-control'], url).toBe('no-store');
    }
    expect((await admin.get('/api/members')).headers['cache-control']).toBe('no-store');
    expect((await request(app).post('/api/auth/login').send({})).headers['cache-control']).toBe('no-store');
  });

  /* ---------- S10: ids ---------- */
  describe('route ids', () => {
    it('__proto__, prototype and constructor are 404, and nothing is polluted', async () => {
      const before = Object.getOwnPropertyNames(Object.prototype).sort();
      for (const id of ['__proto__', 'prototype', 'constructor', 'toString', 'a.b', 'x'.repeat(65), '%20']) {
        const put = await admin.put('/api/members/' + id, { name: 'Hacker', note: 'x', __proto__: { polluted: 1 } });
        expect(put.status, id).toBe(404);
        expect(put.body, id).toEqual({ error: 'Not found' });
      }
      expect((await admin.del('/api/members/__proto__')).status).toBe(404);
      expect((await admin.get('/api/members/constructor')).status).toBe(404);
      expect((await admin.post('/api/members/__proto__/checkin', {})).status).toBe(404);
      expect((await admin.post('/api/admin/users/__proto__/password', { password: 'abcdefghijkl' })).status).toBe(404);
      expect((await admin.put('/api/shop/products/__proto__', { name: 'x' })).status).toBe(404);
      expect((await admin.del('/api/finance/expenses/constructor')).status).toBe(404);
      expect((await admin.get('/api/members/__proto__/face')).status).toBe(404);
      expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(before);
      expect({}.polluted).toBeUndefined();
      expect({}.name).toBeUndefined();
    });
    it('a normal id still works', async () => {
      expect((await admin.get('/api/members/' + aliId)).status).toBe(200);
      expect((await admin.get('/api/members/nope-1234')).status).toBe(404);
    });
  });

  /* ---------- T8 / B12 / S17: sessions ---------- */
  describe('sessions', () => {
    /* the session just created by signIn(): the newest of that user; the others (used by later tests) stay untouched */
    const newest = (uid) => `token_hash = (SELECT token_hash FROM sessions WHERE user_id = '${uid}' ORDER BY created_at DESC LIMIT 1)`;
    const row = async (uid) => (await query('SELECT created_at, last_seen, expires_at FROM sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [uid])).rows[0];
    it('a busy session does not write on every request, and slides (with its cookie) after 5 minutes', async () => {
      const c = await signIn('admin', ADMIN_PW);
      await me(c);
      const a = await row('u_admin');
      const r2 = await request(app).get('/api/auth/me').set('Cookie', c);
      expect(r2.headers['set-cookie']).toBeUndefined();            /* nothing slid: no new cookie */
      const b = await row('u_admin');
      expect(b.expires_at).toEqual(a.expires_at); expect(b.last_seen).toEqual(a.last_seen);

      await query(`UPDATE sessions SET last_seen = now() - interval '10 minutes', expires_at = now() + interval '1 hour' WHERE ${newest('u_admin')}`);
      const r3 = await request(app).get('/api/auth/me').set('Cookie', c);
      const cookie = r3.headers['set-cookie'].find((x) => x.startsWith('gym_sid='));
      expect(cookie).toMatch(/Max-Age=4[0-3]\d\d\d/);              /* about 12 hours again */
      expect(cookie).toMatch(/HttpOnly/i);
      const s = await query(`SELECT extract(epoch FROM expires_at - now()) AS left FROM sessions WHERE user_id = 'u_admin' ORDER BY created_at DESC LIMIT 1`);
      expect(s.rows[0].left).toBeGreaterThan(11.9 * 3600);
    });
    it('staff sessions end 24 hours after sign-in however busy they are', async () => {
      const c = await signIn('admin', ADMIN_PW);
      const before = (await query(`SELECT 1 FROM sessions WHERE user_id = 'u_admin'`)).rowCount;
      await query(`UPDATE sessions SET created_at = now() - interval '25 hours' WHERE ${newest('u_admin')}`);
      expect(await me(c)).toBeNull();
      expect((await query(`SELECT 1 FROM sessions WHERE user_id = 'u_admin'`)).rowCount).toBe(before - 1);   /* and the row is deleted */
      const d = await signIn('boss', BOSS_PW);
      await query(`UPDATE sessions SET created_at = now() - interval '23 hours' WHERE ${newest('u_own1')}`);
      expect((await me(d)).username).toBe('Boss');
    });
    it('members get 7 days, and the cookie never outlives that', async () => {
      const c = await signIn('ali', 'ali-pass-12');
      const uid = (await query(`SELECT id FROM users WHERE username = 'ali'`)).rows[0].id;
      await query(`UPDATE sessions SET created_at = now() - interval '6 days 22 hours', last_seen = now() - interval '10 minutes' WHERE ${newest(uid)}`);
      const r = await request(app).get('/api/auth/me').set('Cookie', c);
      expect(r.body.user.username).toBe('ali');
      const age = +/Max-Age=(\d+)/.exec(r.headers['set-cookie'].find((x) => x.startsWith('gym_sid=')))[1];
      expect(age).toBeLessThanOrEqual(2 * 3600 + 5);               /* about 2 hours left of the 7 days, not 12 */
      await query(`UPDATE sessions SET created_at = now() - interval '8 days' WHERE ${newest(uid)}`);
      expect(await me(c)).toBeNull();
    });
  });

  /* ---------- S1: brute force ---------- */
  describe('brute force', () => {
    it('one account is locked across several IP addresses, before any hashing', async () => {
      for (let i = 1; i <= 5; i++) expect((await login('admin', 'wrong-pass', '9.9.9.' + i)).status).toBe(401);
      const spy = vi.spyOn(GYM, 'verifyPassword');
      const res = await login('admin', ADMIN_PW, '9.9.9.77');     /* a sixth address, the right password */
      expect(res.status).toBe(429);
      expect(res.body.error).toMatch(/^Too many attempts\. Wait \d+ seconds\.$/);
      expect(spy).not.toHaveBeenCalled();
    });
    it('a locked address costs no PBKDF2 work', async () => {
      for (let i = 0; i < 5; i++) await login('ali', 'wrong', '8.8.8.8');
      const spy = vi.spyOn(GYM, 'verifyPassword');
      expect((await login('ali', 'wrong', '8.8.8.8')).status).toBe(429);
      expect(spy).not.toHaveBeenCalled();
    });
    it('the Telegram form counts every spelling of one phone number together', async () => {
      const link = (id) => request(app).post('/api/telegram/link').set('X-Forwarded-For', '7.7.7.7').set('X-Telegram-Init-Data', initFor(555001)).send({ id, password: 'nope' });
      const spellings = ['+998 90 999 88 77', '998909998877', '909998877', '90-999-88-77', '(90) 999 88 77'];
      for (const s of spellings) expect((await link(s)).status, s).toBe(401);
      const sixth = await link('+998909998877');                   /* yet another spelling: already locked */
      expect(sixth.status).toBe(429);
    });
    it('the Telegram form and the web form share one counter per account', async () => {
      const link = (id) => request(app).post('/api/telegram/link').set('X-Forwarded-For', '6.6.6.' + Math.floor(Math.random() * 200)).set('X-Telegram-Init-Data', initFor(555002 + Math.floor(Math.random() * 1e6))).send({ id, password: 'nope' });
      for (let i = 0; i < 3; i++) await link('ali');
      for (let i = 0; i < 2; i++) await login('ali', 'nope', '5.5.5.' + i);
      expect((await login('ali', 'ali-pass-12', '4.4.4.4')).status).toBe(429);
    });
  });

  /* ---------- S1: password length ---------- */
  describe('own password length', () => {
    const change = (cookie, next) => request(app).post('/api/auth/password').set('Cookie', cookie).send({ current: ADMIN_PW, next, confirm: next });
    it('staff need 10 characters, with exactly that message', async () => {
      const c = await signIn('admin', ADMIN_PW);
      const res = await change(c, '123456789');
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('New password must be at least 10 characters.');
      expect((await change(c, ADMIN_PW)).status).toBe(200);   /* 10+ is fine (same value keeps the other tests simple) */
      admin = as(await signIn('admin', ADMIN_PW));              /* a password change signs the other sessions out, this file's `admin` too */
    });
    it('members need 8', async () => {
      const c = await signIn('ali', 'ali-pass-12');
      const send = (next) => request(app).post('/api/auth/password').set('Cookie', c).send({ current: 'ali-pass-12', next, confirm: next });
      expect((await send('1234567')).body.error).toBe('New password must be at least 8 characters.');
      expect((await send('12345678')).status).toBe(200);
      await admin.post(`/api/members/${aliId}/login/password`, { password: 'ali-pass-12' });
    });
  });

  /* ---------- S13 ---------- */
  it('a failed sign-in stores no text that is not an existing account', async () => {
    await login('my secret passw0rd typed here', 'x');
    await login('ADMIN', 'wrong-pass');
    const rows = (await query(`SELECT detail FROM audit WHERE action = 'LOGIN_FAILED' ORDER BY created_at, id`)).rows.map((r) => r.detail);
    expect(rows.join('|')).toContain('Username: admin');
    expect(rows.join('|')).not.toContain('secret');
    expect(rows.join('|')).not.toContain('(unknown)');   /* an unknown name is not in the audit log at all (S3) */
  });

  /* ---------- S4 ---------- */
  describe('a password reset ends the old access', () => {
    const link = (tgId, userId) => query(`INSERT INTO tg_links (tg_user_id, user_id, chat_id) VALUES ($1, $2, $1) ON CONFLICT (tg_user_id) DO UPDATE SET user_id = $2`, [tgId, userId]);
    const aliUser = async () => (await query(`SELECT id FROM users WHERE username = 'ali'`)).rows[0].id;

    it('resetting a staff password signs that account out and removes its Telegram links', async () => {
      const add = await owner.post('/api/admin/users', { username: 'staff2', password: 'staff2-pass-12', role: 'admin' });
      expect(add.status).toBe(201);
      const old = await signIn('staff2', 'staff2-pass-12');
      await link(880001, add.body.id);
      const mine = await signIn('admin', ADMIN_PW);
      expect((await as(mine).post(`/api/admin/users/${add.body.id}/password`, { password: 'staff2-new-pass-1' })).status).toBe(200);
      expect(await me(old)).toBeNull();
      expect((await query('SELECT 1 FROM tg_links WHERE user_id = $1', [add.body.id])).rowCount).toBe(0);
      expect((await me(mine)).username).toBe('admin');           /* the caller is untouched */
      await signIn('staff2', 'staff2-new-pass-1');
    });
    it('resetting a member login password does the same', async () => {
      const ali = await signIn('ali', 'ali-pass-12');
      await link(880002, await aliUser());
      expect((await admin.post(`/api/members/${aliId}/login/password`, { password: 'ali-pass-34' })).status).toBe(200);
      expect(await me(ali)).toBeNull();
      expect((await query('SELECT 1 FROM tg_links WHERE user_id = $1', [await aliUser()])).rowCount).toBe(0);
    });
    it('so does setting the password in the member form', async () => {
      const ali = await signIn('ali', 'ali-pass-34');
      await link(880003, await aliUser());
      expect((await admin.put('/api/members/' + aliId, { name: 'Ali Valiyev', phone: '+998 90 111 22 33', login: 'ali', password: 'ali-pass-56' })).status).toBe(200);
      expect(await me(ali)).toBeNull();
      expect((await query('SELECT 1 FROM tg_links WHERE user_id = $1', [await aliUser()])).rowCount).toBe(0);
    });
    it('saving the form without a new password keeps the member signed in', async () => {
      const ali = await signIn('ali', 'ali-pass-56');
      await link(880004, await aliUser());
      expect((await admin.put('/api/members/' + aliId, { name: 'Ali Valiyev', phone: '+998 90 111 22 33', login: 'ali', password: '' })).status).toBe(200);
      expect((await me(ali)).username).toBe('ali');
      expect((await query('SELECT 1 FROM tg_links WHERE user_id = $1', [await aliUser()])).rowCount).toBe(1);
    });
  });
});
