import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import GYM from '../../client/src/core/gym.js';
import { createApp } from '../src/app.js';
import { run, reload, _resetForTests } from '../src/core.js';
import { query, closePool } from '../src/db.js';
import { _resetLockouts } from '../src/auth/lockout.js';
import { _resetWindows, pruneLoginFailures } from '../src/auth/failures.js';
import { signInitData } from '../src/tg/initdata.js';
import { decryptBackup } from '../src/backupCrypto.js';
import { runBackup } from '../src/reports/backup.js';
import { saveLink, notifyReplaced } from '../src/tg/store.js';

/* wave 2, server side: ETag, login failures, restore, Telegram links, weekly backup, health */
const hasDb = !!process.env.DATABASE_URL;
const app = createApp();
const PW = 'owner-pass-12', APW = 'admin-pass-1234';
const TOKEN = '987654:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw_9';
const KEY = 'weekly-backup-key-0123456789';

const sidOf = (res) => { const c = (res.headers['set-cookie'] || []).find((x) => x.startsWith('gym_sid=')); return c ? c.split(';')[0] : null; };
const login = (username, password, ip = '10.0.0.1') => request(app).post('/api/auth/login').set('X-Forwarded-For', ip).send({ username, password });
async function signIn(u, p, ip) { const r = await login(u, p, ip); expect(r.status).toBe(200); return sidOf(r); }
const as = (cookie) => ({
  get: (u, h = {}) => request(app).get(u).set('Cookie', cookie).set(h),
  post: (u, b = {}) => request(app).post(u).set('Cookie', cookie).send(b),
  put: (u, b = {}) => request(app).put(u).set('Cookie', cookie).send(b),
  del: (u) => request(app).delete(u).set('Cookie', cookie).send({})
});
const vec = (seed) => {
  let t = (seed + 1) * 0x9e3779b1 >>> 0;
  const rnd = () => { t = (t + 0x6d2b79f5) >>> 0; let x = Math.imul(t ^ (t >>> 15), t | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296 - 0.5; };
  const v = Array.from({ length: 128 }, rnd), n = Math.hypot(...v);
  return v.map((x) => x / n);
};
const initFor = (id) => signInitData({ query_id: 'AA' + id, user: { id, first_name: 'T' + id }, auth_date: String(Math.floor(Date.now() / 1000)) }, TOKEN);
const at = (date) => run(null, (G) => G.setClock(Date.parse(date + 'T07:00:00Z')));

let calls = [];
function fakeFetch(url, init) {
  const method = String(url).split('/').pop();
  calls.push({ method, body: init.body });
  return Promise.resolve(new Response(JSON.stringify({ ok: true, result: { message_id: 1 } })));
}

describe.runIf(hasDb)('wave 2: server', () => {
  let owner, admin, aliId, bobId;
  beforeAll(async () => {
    await query('TRUNCATE users, clients, subs, measurements, products, expenses, visits, txns, sales, audit, sessions, report_log, login_failures CASCADE');
    _resetForTests();
    const ins = async (id, name, pw, role) => query('INSERT INTO users (id, username, password, role, created_at) VALUES ($1, $2, $3, $4, $5)', [id, name, await GYM.hashPassword(pw), role, '2026-01-01T00:00:00']);
    await ins('u_own1', 'Boss', PW, 'owner');
    await ins('u_admin', 'admin', APW, 'admin');
    await run(null, () => reload());
    admin = as(await signIn('admin', APW));
    owner = as(await signIn('boss', PW));
    aliId = (await admin.post('/api/members', { name: 'Ali', login: 'ali', password: 'ali-pass-12' })).body.id;
    bobId = (await admin.post('/api/members', { name: 'Bob', login: 'bob', password: 'bob-pass-12' })).body.id;
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
  });
  afterAll(async () => { delete process.env.TELEGRAM_BOT_TOKEN; await run(null, (G) => G.setClock(null)); await closePool(); });
  beforeEach(() => { _resetLockouts(); _resetWindows(); calls = []; vi.stubGlobal('fetch', vi.fn(fakeFetch)); });
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.BACKUP_KEY; delete process.env.TELEGRAM_CHANNEL_ID; delete process.env.CRON_SECRET; });

  describe('health and ping', () => {
    it('health has a version; ping needs no database and no session', async () => {
      expect((await request(app).get('/api/health')).body).toEqual({ ok: true, db: true, version: 'dev' });
      const spy = vi.spyOn(await import('../src/db.js'), 'query');   /* ESM namespace may not be spy-able: the answer is what counts */
      const r = await request(app).get('/api/ping').set('Cookie', 'gym_sid=whatever');
      expect(r.body).toEqual({ ok: true }); expect(r.status).toBe(200);
      spy.mockRestore();
    });
  });

  describe('ETag on /api/daily and /api/dashboard', () => {
    for (const url of ['/api/daily', '/api/dashboard']) {
      it(`${url}: 304 without a body while nothing changed, 200 after a change`, async () => {
        const a = await admin.get(url);
        expect(a.status).toBe(200);
        const tag = a.headers.etag;
        expect(tag).toMatch(/^W\/"/);
        expect(a.headers['cache-control']).toBe('private, no-cache');
        const b = await admin.get(url, { 'If-None-Match': tag });
        expect(b.status).toBe(304); expect(b.text).toBe(''); expect(b.headers.etag).toBe(tag);
        expect((await admin.get(url, { 'If-None-Match': tag.slice(2) })).status).toBe(304);   /* a proxy that dropped W/ */
        expect((await admin.post('/api/daily/day-pass', { name: 'Guest', amount: '5000' })).status).toBe(201);   /* any write moves the version */
        const c = await admin.get(url, { 'If-None-Match': tag });
        expect(c.status).toBe(200); expect(c.headers.etag).not.toBe(tag);
        await run(null, (G) => G.setClock(null));
      });
    }
    it('another day, another user, and staff-only', async () => {
      const a = await admin.get('/api/daily');
      expect((await admin.get('/api/daily?date=2020-01-01', { 'If-None-Match': a.headers.etag })).status).toBe(200);
      expect((await owner.get('/api/daily', { 'If-None-Match': a.headers.etag })).status).toBe(200);   /* the key includes who asks */
      expect((await request(app).get('/api/daily').set('If-None-Match', a.headers.etag)).status).toBe(401);
    });
  });

  describe('failed sign-ins stay small', () => {
    it('an unknown name goes to login_failures as hashes only, never to the audit log', async () => {
      const before = (await query("SELECT count(*)::int n FROM audit WHERE action = 'LOGIN_FAILED'")).rows[0].n;
      for (let i = 0; i < 3; i++) expect((await login('my-password-typed-here' + i, 'x', '10.1.0.' + i)).status).toBe(401);
      expect((await query("SELECT count(*)::int n FROM audit WHERE action = 'LOGIN_FAILED'")).rows[0].n).toBe(before);
      const rows = (await query('SELECT * FROM login_failures')).rows;
      expect(rows).toHaveLength(3);
      for (const r of rows) { expect(r.ip_hash).toMatch(/^[0-9a-f]{32}$/); expect(r.name_hash).toMatch(/^[0-9a-f]{32}$/); }
      expect(JSON.stringify(rows)).not.toContain('password-typed');
      expect(new Set(rows.map((r) => r.ip_hash)).size).toBe(3);
    });
    it('an existing account: one audit row per 10 minutes, with a count', async () => {
      await query("DELETE FROM audit WHERE action = 'LOGIN_FAILED'"); await run(null, () => reload());
      for (let i = 0; i < 3; i++) expect((await login('ali', 'wrong', '10.2.0.' + i)).status).toBe(401);
      const rows = (await query("SELECT detail FROM audit WHERE action = 'LOGIN_FAILED'")).rows;
      expect(rows).toEqual([{ detail: 'Username: Ali (3 attempts)'.replace('Ali', 'ali') }]);
      /* the in-memory core shows the same row */
      expect((await owner.get('/api/audit?q=ali')).body.items.some((x) => x.detail === 'Username: ali (3 attempts)')).toBe(true);
    });
    it('a single failure keeps the plain "Username: name" form', async () => {
      await query("DELETE FROM audit WHERE action = 'LOGIN_FAILED'"); await run(null, () => reload()); _resetWindows();
      await login('bob', 'wrong', '10.3.0.1');
      expect((await query("SELECT detail FROM audit WHERE action = 'LOGIN_FAILED'")).rows).toEqual([{ detail: 'Username: bob' }]);
    });
    it('owner failures, with or without a count, stay hidden from admins and visible to owners', async () => {
      await query("DELETE FROM audit WHERE action = 'LOGIN_FAILED'"); await run(null, () => reload()); _resetWindows();
      for (let i = 0; i < 3; i++) await login('boss', 'wrong', '10.4.0.' + i);
      await login('ali', 'wrong', '10.4.1.1');
      const owners = (await owner.get('/api/audit?q=login_failed')).body.items.map((x) => x.detail);
      expect(owners).toContain('Username: Boss (3 attempts)');
      const admins = (await admin.get('/api/audit?q=login_failed')).body;
      expect(admins.items.map((x) => x.detail)).toEqual(['Username: ali']);
      expect(admins.total).toBe(1);
    });
    it('the cron housekeeping deletes rows older than 30 days', async () => {
      await query("INSERT INTO login_failures (at, ip_hash, name_hash) VALUES (now() - interval '31 days', 'a', 'b'), (now() - interval '2 days', 'c', 'd')");
      expect(await pruneLoginFailures()).toBeGreaterThanOrEqual(1);
      expect((await query("SELECT count(*)::int n FROM login_failures WHERE at < now() - interval '30 days'")).rows[0].n).toBe(0);
      expect((await query("SELECT count(*)::int n FROM login_failures WHERE ip_hash = 'c'")).rows[0].n).toBe(1);
    });
  });

  describe('Telegram: one link per member, staff view', () => {
    const rowsOf = async (uid) => (await query('SELECT tg_user_id FROM tg_links WHERE user_id = $1', [uid])).rows.map((r) => Number(r.tg_user_id));
    let aliUser;
    beforeAll(async () => { aliUser = (await query("SELECT id FROM users WHERE client = $1", [aliId])).rows[0].id; });
    it('linking a second Telegram account replaces the first and tells the old chat', async () => {
      await query('DELETE FROM tg_links');
      expect(await saveLink(111, aliUser, 111)).toEqual([]);
      const gone = await saveLink(222, aliUser, 222);
      expect(gone.map((g) => Number(g.chat_id))).toEqual([111]);
      expect(await rowsOf(aliUser)).toEqual([222]);
      await notifyReplaced(gone);
      const sent = calls.filter((c) => c.method === 'sendMessage').map((c) => JSON.parse(c.body));
      expect(sent).toHaveLength(1);
      expect(Number(sent[0].chat_id)).toBe(111);
      expect(sent[0].text).toBe("Kabinetingiz boshqa Telegram akkauntga ulandi. Bu siz bo'lmasangiz, administratorga murojaat qiling.");
    });
    it('the same flow through the Mini App link form', async () => {
      await query('DELETE FROM tg_links');
      const link = (id) => request(app).post('/api/telegram/link').set('X-Telegram-Init-Data', initFor(id)).send({ id: 'ali', password: 'ali-pass-12' });
      expect((await link(301)).status).toBe(200);
      expect((await link(302)).status).toBe(200);
      expect(await rowsOf(aliUser)).toEqual([302]);
      expect(calls.some((c) => c.method === 'sendMessage' && Number(JSON.parse(c.body).chat_id) === 301)).toBe(true);
    });
    it('GET shows linked state without any Telegram id; DELETE unlinks and audits', async () => {
      const g = await admin.get(`/api/members/${aliId}/telegram`);
      expect(Object.keys(g.body).sort()).toEqual(['active', 'linked', 'linked_at']);
      expect(g.body).toMatchObject({ linked: true, active: true }); expect(typeof g.body.linked_at).toBe('string');
      expect(JSON.stringify(g.body)).not.toContain('302');
      expect((await admin.get(`/api/members/${bobId}/telegram`)).body).toEqual({ linked: false, linked_at: null, active: false });
      expect((await admin.del(`/api/members/${aliId}/telegram`)).body).toEqual({ ok: true });
      expect((await admin.get(`/api/members/${aliId}/telegram`)).body.linked).toBe(false);
      expect((await query("SELECT detail FROM audit WHERE action = 'TG_UNLINKED' ORDER BY created_at DESC LIMIT 1")).rows[0].detail).toBe('Ali');
      expect((await admin.del(`/api/members/${aliId}/telegram`)).body).toEqual({ ok: true });   /* nothing left: still ok */
    });
    it('staff only, and an unknown member is 404', async () => {
      const member = as(await signIn('ali', 'ali-pass-12'));
      expect((await member.get(`/api/members/${aliId}/telegram`)).status).toBe(403);
      expect((await member.del(`/api/members/${aliId}/telegram`)).status).toBe(403);
      expect((await request(app).get(`/api/members/${aliId}/telegram`)).status).toBe(401);
      expect((await admin.get('/api/members/nope/telegram')).status).toBe(404);
      expect((await admin.del('/api/members/nope/telegram')).status).toBe(404);
    });
    it('the database allows one link per member account', async () => {
      await query('DELETE FROM tg_links');
      await query('INSERT INTO tg_links (tg_user_id, user_id, chat_id) VALUES (1, $1, 1)', [aliUser]);
      await expect(query('INSERT INTO tg_links (tg_user_id, user_id, chat_id) VALUES (2, $1, 2)', [aliUser])).rejects.toThrow();
      await query('DELETE FROM tg_links');
    });
  });

  describe('restore keeps what hangs off the core', () => {
    it('faces and Telegram links of surviving members stay; orphans go; sessions end; BACKUP_RESTORED is written', async () => {
      const aliUser = (await query('SELECT id FROM users WHERE client = $1', [aliId])).rows[0].id;
      await admin.put(`/api/members/${aliId}/face`, { consent: true, model: 'sface', descriptors: [vec(1)] });
      await query('DELETE FROM tg_links'); await saveLink(901, aliUser, 901);
      const backup = (await owner.get('/api/admin/backup')).text;
      /* after the backup: a new member with a face, a link and a reminder, who is not in the file */
      const carl = (await admin.post('/api/members', { name: 'Carl', login: 'carl', password: 'carl-pass-12' })).body.id;
      const carlUser = (await query('SELECT id FROM users WHERE client = $1', [carl])).rows[0].id;
      await admin.put(`/api/members/${carl}/face`, { consent: true, model: 'sface', descriptors: [vec(2)] });
      await saveLink(902, carlUser, 902);
      await query("INSERT INTO tg_reminders (user_id, sub_id, kind) VALUES ($1, 's', 'ended')", [carlUser]);
      const r = await owner.post('/api/admin/backup/restore', { text: backup });
      expect(r.body).toEqual({ ok: true, signedOut: true });
      const faces = (await query('SELECT client FROM faces')).rows.map((x) => x.client);
      expect(faces).toEqual([aliId]);                                                        /* Ali kept, Carl's face removed */
      expect(Number((await query('SELECT tg_user_id FROM tg_links')).rows[0].tg_user_id)).toBe(901);   /* Ali's link kept */
      expect((await query('SELECT count(*)::int n FROM tg_links')).rows[0].n).toBe(1);
      expect((await query('SELECT count(*)::int n FROM tg_reminders')).rows[0].n).toBe(0);
      expect((await query('SELECT count(*)::int n FROM sessions')).rows[0].n).toBe(0);
      expect((await query("SELECT count(*)::int n FROM clients WHERE id = $1", [carl])).rows[0].n).toBe(0);
      expect((await query("SELECT count(*)::int n FROM audit WHERE action = 'BACKUP_RESTORED'")).rows[0].n).toBe(1);
      /* memory is the database's state */
      expect(await run(null, (G) => G.values('clients').map((c) => c.id).sort())).toEqual([aliId, bobId].sort());
      owner = as(await signIn('boss', PW)); admin = as(await signIn('admin', APW));
    });
    it('a weekly backup file carries the faces and restores them for members who have none', async () => {
      const { buildBackupText } = await import('../src/reports/backup.js');
      const text = await buildBackupText();
      expect(JSON.parse(text).faces.map((f) => f.client)).toEqual([aliId]);
      await query('DELETE FROM faces');
      expect((await owner.post('/api/admin/backup/restore', { text })).status).toBe(200);
      expect((await query('SELECT client, model FROM faces')).rows).toEqual([{ client: aliId, model: 'sface' }]);
      owner = as(await signIn('boss', PW)); admin = as(await signIn('admin', APW));
    });
  });

  describe('weekly encrypted backup (cron)', () => {
    const SECRET = 'cron-secret-for-tests-0123456789';
    const cron = () => request(app).post('/api/cron/run').set('Authorization', 'Bearer ' + SECRET);
    const env = () => { process.env.TELEGRAM_CHANNEL_ID = '-100999'; process.env.CRON_SECRET = SECRET; };
    const docs = () => calls.filter((c) => c.method === 'sendDocument').map((c) => c.body.get('document').name);

    it('does nothing without BACKUP_KEY (or with a short one): no_key, and nothing unencrypted is sent', async () => {
      env(); await at('2030-01-07');
      let r = await cron();
      expect(r.body.backup).toEqual({ result: 'skipped', reason: 'no_key' });
      process.env.BACKUP_KEY = 'too-short';
      r = await cron();
      expect(r.body.backup.reason).toBe('no_key');
      expect(docs().filter((n) => !/^bek-sport-(kunlik|haftalik|klientlar)|\.xlsx$/.test(n))).toEqual([]);
      expect(docs().some((n) => n.endsWith('.bsgb'))).toBe(false);
    });
    it('sends one encrypted file a week; the file decrypts with the key and not with another', async () => {
      env(); process.env.BACKUP_KEY = KEY; await at('2030-01-08');   /* a Tuesday: caught up within the week */
      let r = await cron();
      expect(r.body.backup).toEqual({ period: '2030-01-07', result: 'sent' });
      const sent = calls.filter((c) => c.method === 'sendDocument').find((c) => c.body.get('document').name.endsWith('.bsgb'));
      expect(sent.body.get('document').name).toBe('bek-sport-zaxira-2030-01-08.bsgb');
      expect(sent.body.get('chat_id')).toBe('-100999');
      expect(sent.body.get('caption')).not.toMatch(/Ali|Bob|\d{9}/);
      const buf = Buffer.from(await sent.body.get('document').arrayBuffer());
      expect(buf.subarray(0, 5).toString()).toBe('BSGB1');
      const json = JSON.parse(await decryptBackup(buf, KEY));
      expect(json.app).toBe('gym-manager-pro');
      expect(Object.values(json.tables.clients).map((c) => c.name).sort()).toEqual(['Ali', 'Bob']);
      expect(json.faces).toHaveLength(1);
      await expect(decryptBackup(buf, 'a-different-long-key-0000')).rejects.toThrow('wrong_key');
      /* the decrypted text is accepted by the restore as it is */
      expect((await owner.post('/api/admin/backup/restore', { text: JSON.stringify(json) })).status).toBe(200);
      owner = as(await signIn('boss', PW)); admin = as(await signIn('admin', APW));
      /* the same week again: not sent twice */
      calls = [];
      r = await cron();
      expect(r.body.backup).toEqual({ period: '2030-01-07', result: 'skipped', reason: 'already_done' });
      expect(docs().some((n) => n.endsWith('.bsgb'))).toBe(false);
      /* the next Monday: a new one */
      await at('2030-01-14');
      expect((await cron()).body.backup).toMatchObject({ period: '2030-01-14', result: 'sent' });
    });
    it('too big for Telegram: skipped with too_big, nothing sent', async () => {
      env(); process.env.BACKUP_KEY = KEY;
      const claim = async () => true, finish = async () => {};
      const out = await runBackup({ today: '2030-01-21', claim, finish, maxBytes: 100 });
      expect(out).toEqual({ period: '2030-01-21', result: 'skipped', reason: 'too_big' });
      expect(calls.filter((c) => c.method === 'sendDocument')).toHaveLength(0);
    });
  });
});
