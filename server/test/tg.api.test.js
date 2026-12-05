import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { existsSync } from 'node:fs';
import GYM from '../../client/src/core/gym.js';
import { createApp } from '../src/app.js';
import { run, reload, _resetForTests } from '../src/core.js';
import { query, closePool } from '../src/db.js';
import { _resetLockouts } from '../src/auth/lockout.js';
import { _resetLimit } from '../src/api/telegram.js';
import { signInitData } from '../src/tg/initdata.js';

const hasDb = !!process.env.DATABASE_URL;
const app = createApp();
const TOKEN = '987654:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw_9';
const WH = 'webhook-secret-for-tests-0123456789';
const CRON = 'cron-secret-for-tests-0123456789';
const BOSS_PW = 'owner-pass-1';
const ALI_TG = 111001, DANA_TG = 111002, OLD_TG = 111003, STAFF_TG = 111004;
const at = (date) => run(null, (G) => G.setClock(Date.parse(date + 'T07:00:00Z')));   /* Tashkent noon */

const initFor = (id, extra = {}) => signInitData({ query_id: 'AA' + id, user: { id, first_name: 'T' + id }, auth_date: String(Math.floor(Date.now() / 1000)), ...extra }, TOKEN);
const tgGet = (id, url) => request(app).get(url).set('X-Telegram-Init-Data', initFor(id));
const tgPost = (id, url, body = {}) => request(app).post(url).set('X-Telegram-Init-Data', initFor(id)).send(body);
const hook = (update, secret = WH) => { const r = request(app).post('/api/telegram/webhook'); if (secret !== null) r.set('X-Telegram-Bot-Api-Secret-Token', secret); return r.send(update); };
const priv = (id, text) => ({ update_id: 1, message: { message_id: 1, from: { id, is_bot: false, first_name: 'x' }, chat: { id, type: 'private' }, text } });
const pause = (ms = 60) => new Promise((r) => setTimeout(r, ms));

/* a fake Telegram that records every call; `mode` can make sendMessage fail (403 = the user blocked the bot) */
let calls, mode;
function fakeFetch(url, init) {
  const method = String(url).split('/').pop();
  const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
  calls.push({ url: String(url), method, body });
  const reply = (obj, status = 200) => Promise.resolve(new Response(JSON.stringify(obj), { status }));
  if (method === 'sendMessage' && mode === 'blocked') return reply({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }, 403);
  if (method === 'sendMessage' && mode === 'down') return reply({ ok: false, error_code: 502, description: 'Bad Gateway' }, 502);
  if (method === 'getUpdates') return reply({ ok: false, error_code: 409, description: 'Conflict: webhook is active' }, 409);
  if (method === 'getWebhookInfo') return reply({ ok: true, result: { url: 'https://gym.example/api/telegram/webhook', pending_update_count: 2, last_error_message: 'Wrong response from the webhook: 500', last_error_date: 1780000000 } });
  return reply({ ok: true, result: true });
}
const sent = (chat) => calls.filter((c) => c.method === 'sendMessage' && (chat == null || String(c.body.chat_id) === String(chat)));
const waitSent = (chat, n = 1) => vi.waitFor(() => expect(sent(chat).length).toBeGreaterThanOrEqual(n));
const GENERIC = 'Wrong username or password.';

describe.runIf(hasDb)('telegram bot for members', () => {
  let admin, adminCookie, boss, ids = {};
  beforeAll(async () => {
    await query('TRUNCATE users, clients, subs, measurements, products, expenses, visits, txns, sales, audit, sessions, report_log, tg_chats CASCADE');
    _resetForTests();
    const hash = await GYM.hashPassword(BOSS_PW);
    await query('INSERT INTO users (id, username, password, role, created_at) VALUES ($1, $2, $3, $4, $5)', ['u_own1', 'Boss', hash, 'owner', '2026-01-01T00:00:00']);
    await query('INSERT INTO users (id, username, password, role, created_at) VALUES ($1, $2, $3, $4, $5)', ['u_admin', 'admin', await GYM.hashPassword('admin123'), 'admin', '2026-01-01T00:00:00']);
    await run(null, () => reload());
    await at('2026-06-10');
    const login = async (u, p) => request(app).post('/api/auth/login').send({ username: u, password: p }).then((r) => r.headers['set-cookie'].find((c) => c.startsWith('gym_sid=')).split(';')[0]);
    const as = (cookie) => ({ get: (u) => request(app).get(u).set('Cookie', cookie), post: (u, b = {}) => request(app).post(u).set('Cookie', cookie).send(b) });
    adminCookie = await login('admin', 'admin123');
    admin = as(adminCookie); boss = as(await login('boss', BOSS_PW));
    const mk = async (name, phone, lg, plan) => (await admin.post('/api/members', { name, phone, login: lg, password: lg + '-pass', plan })).body.id;
    ids.ali = await mk('Ali Valiyev', '+998 90 111 22 33', 'ali', { sub_type: 'sessions', start_date: '2026-06-01', total_sessions: '12', price: '100', paid: '100' });
    ids.dana = await mk('Dana Karimova', '+998 91 222 33 44', 'dana', { sub_type: 'time', start_date: '2026-06-01', end_date: '2026-06-13', price: '100', paid: '100' });
    ids.old = await mk('Olim Sobirov', '93 333 44 55', 'olim', { sub_type: 'time', start_date: '2026-05-01', end_date: '2026-06-01', price: '100', paid: '100' });
  });
  afterAll(async () => { await query('TRUNCATE tg_chats'); await run(null, (G) => G.setClock(null)); await closePool(); });
  beforeEach(async () => {
    calls = []; mode = 'ok'; _resetLockouts(); _resetLimit();
    vi.stubGlobal('fetch', vi.fn(fakeFetch));
    process.env.TELEGRAM_BOT_TOKEN = TOKEN; process.env.TELEGRAM_WEBHOOK_SECRET = WH; process.env.CRON_SECRET = CRON; process.env.TELEGRAM_CHANNEL_ID = '-100999';
  });
  afterEach(() => { vi.unstubAllGlobals(); for (const k of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'CRON_SECRET', 'TELEGRAM_CHANNEL_ID', 'PUBLIC_URL']) delete process.env[k]; });

  /* ---------- webhook ---------- */
  describe('webhook', () => {
    it('503 without a configured secret, 401 for a missing or wrong one, nothing is handled', async () => {
      delete process.env.TELEGRAM_WEBHOOK_SECRET;
      expect((await hook(priv(ALI_TG, '/start'))).status).toBe(503);
      process.env.TELEGRAM_WEBHOOK_SECRET = WH;
      expect((await hook(priv(ALI_TG, '/start'), null)).status).toBe(401);
      expect((await hook(priv(ALI_TG, '/start'), 'nope')).status).toBe(401);
      expect((await hook(priv(ALI_TG, '/start'), WH + 'x')).status).toBe(401);
      expect(calls).toHaveLength(0);
    });

    it('/start: a welcome with the Mini App button; the address comes from the request, or PUBLIC_URL', async () => {
      expect((await hook(priv(ALI_TG, '/start'))).status).toBe(200);
      const m = sent(ALI_TG)[0].body;
      expect(m.text).toMatch(/xush kelibsiz/i);
      const btn = m.reply_markup.inline_keyboard[0][0];
      expect(btn.text).toBe('Kabinetni ochish');
      expect(btn.web_app.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?tg=1$/);
      process.env.PUBLIC_URL = 'https://gym.example/';
      calls = [];
      await hook(priv(ALI_TG, '/start@BekSportBot'));
      expect(sent(ALI_TG)[0].body.reply_markup.inline_keyboard[0][0].web_app.url).toBe('https://gym.example/?tg=1');
    });

    it('/holat when not linked asks to sign in; other text gets the help; /chiqish when not linked says so', async () => {
      await query('DELETE FROM tg_links');
      await hook(priv(ALI_TG, '/holat'));
      expect(sent(ALI_TG)[0].body.text).toMatch(/kabinetga kiring/);
      expect(sent(ALI_TG)[0].body.reply_markup).toBeTruthy();
      await hook(priv(ALI_TG, 'salom'));
      expect(sent(ALI_TG)[1].body.text).toMatch(/\/holat/);
      await hook(priv(ALI_TG, '/chiqish'));
      expect(sent(ALI_TG)[2].body.text).toMatch(/ulanmagan/);
    });

    it('ignores commands in groups and channels, but remembers where the bot was added', async () => {
      const r = await hook({ update_id: 2, message: { message_id: 1, from: { id: ALI_TG, is_bot: false }, chat: { id: -500, type: 'supergroup', title: 'G' }, text: '/start' } });
      expect(r.status).toBe(200); expect(calls).toHaveLength(0);
      await hook({ update_id: 3, my_chat_member: { chat: { id: -100777, title: 'Bek Sport', type: 'channel' }, new_chat_member: { status: 'administrator' } } });
      await hook({ update_id: 4, channel_post: { chat: { id: -100888, title: 'Other', type: 'channel' }, message_id: 5 } });
      const d = await boss.post('/api/telegram/discover');   /* getUpdates answers 409 while a webhook is set */
      expect(d.status).toBe(200);
      expect(d.body.chats.map((c) => c.id).sort()).toEqual(['-100777', '-100888']);
      await hook({ update_id: 5, my_chat_member: { chat: { id: -100888, type: 'channel' }, new_chat_member: { status: 'kicked' } } });
      expect((await boss.post('/api/telegram/discover')).body.chats.map((c) => c.id)).toEqual(['-100777']);
    });

    it('answers 200 even when handling fails (Telegram must not retry the same update)', async () => {
      mode = 'down';
      expect((await hook(priv(ALI_TG, '/start'))).status).toBe(200);
      expect((await hook({ weird: true })).status).toBe(200);
    });
  });

  /* ---------- linking ---------- */
  describe('linking in the Mini App', () => {
    beforeEach(async () => { await query('DELETE FROM tg_links'); });

    it('needs valid initData', async () => {
      expect((await request(app).post('/api/telegram/link').send({ id: 'ali', password: 'ali-pass' })).status).toBe(401);
      const bad = await request(app).post('/api/telegram/link').set('X-Telegram-Init-Data', initFor(ALI_TG).replace(/hash=[0-9a-f]{3}/, 'hash=000')).send({ id: 'ali', password: 'ali-pass' });
      expect(bad.status).toBe(401);
      const expired = await request(app).post('/api/telegram/link').set('X-Telegram-Init-Data', initFor(ALI_TG, { auth_date: String(Math.floor(Date.now() / 1000) - 90000) })).send({ id: 'ali', password: 'ali-pass' });
      expect(expired.status).toBe(401);
    });

    it('/api/auth/me reports the state: unlinked before, the member after', async () => {
      const before = await tgGet(ALI_TG, '/api/auth/me');
      expect(before.body).toEqual({ user: null, tg: 'unlinked' });
      const r = await tgPost(ALI_TG, '/api/telegram/link', { id: 'ALI', password: 'ali-pass' });   /* login, any case */
      expect(r.status).toBe(200);
      expect(r.body.user).toMatchObject({ username: 'ali', role: 'member', client: ids.ali });
      expect(JSON.stringify(r.body)).not.toMatch(/password|pbkdf2/);
      const after = await tgGet(ALI_TG, '/api/auth/me');
      expect(after.body.tg).toBe('linked'); expect(after.body.user.client).toBe(ids.ali);
      const row = (await query('SELECT * FROM tg_links WHERE tg_user_id = $1', [ALI_TG])).rows[0];
      expect(row.active).toBe(true); expect(String(row.chat_id)).toBe(String(ALI_TG));
      expect((await request(app).get('/api/auth/me').set('X-Telegram-Init-Data', 'garbage')).body).toEqual({ user: null, tg: 'invalid' });
    });

    it('links by phone in any spelling', async () => {
      for (const p of ['+998 91 222 33 44', '998912223344', '912223344', '91-222-33-44']) {
        await query('DELETE FROM tg_links WHERE tg_user_id = $1', [DANA_TG]);
        const r = await tgPost(DANA_TG, '/api/telegram/link', { id: p, password: 'dana-pass' });
        expect(r.status, p).toBe(200);
        expect(r.body.user.client).toBe(ids.dana);
      }
      expect((await tgPost(OLD_TG, '/api/telegram/link', { id: '+998 93 333 44 55', password: 'olim-pass' })).status).toBe(200);   /* stored without a country code */
    });

    it('a wrong password, an unknown phone or login, a staff account: all the same answer', async () => {
      const bad = [
        { id: 'ali', password: 'wrong' }, { id: '+998 90 111 22 33', password: 'wrong' }, { id: '+998 99 000 00 00', password: 'x' },
        { id: 'nobody', password: 'ali-pass' }, { id: '', password: '' },
        { id: 'admin', password: 'admin123' }, { id: 'boss', password: BOSS_PW }
      ];
      for (const b of bad) {
        _resetLockouts();
        const r = await tgPost(STAFF_TG, '/api/telegram/link', b);
        expect(r.status, JSON.stringify(b)).toBe(401);
        expect(r.body.error).toBe(GENERIC);
      }
      expect((await query('SELECT 1 FROM tg_links WHERE tg_user_id = $1', [STAFF_TG])).rowCount).toBe(0);
      const log = (await query(`SELECT detail FROM audit WHERE action = 'TG_LINK_FAILED'`)).rows.map((x) => x.detail).join('|');
      expect(log).not.toMatch(/998|ali|boss|admin/i);
    });

    it('locks out after repeated failures (same limiter), even for the right password', async () => {
      for (let i = 0; i < 5; i++) expect((await tgPost(STAFF_TG, '/api/telegram/link', { id: 'ali', password: 'bad' + i })).status).toBe(401);
      const r = await tgPost(STAFF_TG, '/api/telegram/link', { id: 'ali', password: 'ali-pass' });
      expect(r.status).toBe(429); expect(r.body.error).toMatch(/Too many attempts/);
    });

    it('re-linking replaces the old link; audit names the member, never the phone', async () => {
      await tgPost(ALI_TG, '/api/telegram/link', { id: 'ali', password: 'ali-pass' });
      const r = await tgPost(ALI_TG, '/api/telegram/link', { id: '+998 91 222 33 44', password: 'dana-pass' });
      expect(r.body.user.client).toBe(ids.dana);
      expect((await query('SELECT user_id FROM tg_links WHERE tg_user_id = $1', [ALI_TG])).rows).toHaveLength(1);
      expect((await tgGet(ALI_TG, '/api/auth/me')).body.user.client).toBe(ids.dana);
      const log = (await query(`SELECT action, detail FROM audit WHERE action IN ('TG_LINKED','TG_UNLINKED')`)).rows;
      expect(log.some((x) => x.action === 'TG_LINKED' && x.detail === 'Dana Karimova')).toBe(true);
      expect(log.some((x) => x.action === 'TG_UNLINKED' && x.detail === 'Ali Valiyev')).toBe(true);
      expect(log.map((x) => x.detail).join('|')).not.toMatch(/\+?998|\d{7}/);
    });

    it('/holat and /chiqish for a linked member; unlink from the Mini App', async () => {
      await tgPost(ALI_TG, '/api/telegram/link', { id: 'ali', password: 'ali-pass' });
      await hook(priv(ALI_TG, '/holat'));
      const t = sent(ALI_TG)[0].body.text;
      expect(t).toMatch(/Ali Valiyev/); expect(t).toMatch(/Faol/); expect(t).toMatch(/12 ta/);
      await hook(priv(ALI_TG, '/chiqish'));
      expect(sent(ALI_TG)[1].body.text).toMatch(/uzildi/);
      expect((await query('SELECT 1 FROM tg_links WHERE tg_user_id = $1', [ALI_TG])).rowCount).toBe(0);
      expect((await query(`SELECT 1 FROM audit WHERE action = 'TG_UNLINKED' AND detail = 'Ali Valiyev'`)).rowCount).toBeGreaterThan(0);

      await tgPost(ALI_TG, '/api/telegram/link', { id: 'ali', password: 'ali-pass' });
      expect((await tgPost(ALI_TG, '/api/telegram/unlink')).status).toBe(200);
      expect((await tgGet(ALI_TG, '/api/auth/me')).body.tg).toBe('unlinked');
      expect((await request(app).post('/api/telegram/unlink').send({})).status).toBe(401);
    });
  });

  /* ---------- what initData may do ---------- */
  describe('initData acts as the member, never as staff', () => {
    beforeEach(async () => {
      await query('DELETE FROM tg_links');
      await tgPost(ALI_TG, '/api/telegram/link', { id: 'ali', password: 'ali-pass' });
      calls = [];
    });

    it('own profile yes; another member, lists and every staff route no', async () => {
      const own = await tgGet(ALI_TG, '/api/members/' + ids.ali);
      expect(own.status).toBe(200); expect(own.body.c.name).toBe('Ali Valiyev'); expect(own.body.own).toBe(true);
      expect((await tgGet(ALI_TG, '/api/members/' + ids.dana)).status).toBe(403);
      for (const u of ['/api/members', '/api/admin/users', '/api/telegram/status', '/api/dashboard']) expect((await tgGet(ALI_TG, u)).status, u).toBe(403);
      expect((await tgPost(ALI_TG, '/api/members/' + ids.ali + '/checkin')).status).toBe(403);
      expect((await tgPost(ALI_TG, '/api/telegram/setup')).status).toBe(403);
      expect((await tgGet(ALI_TG, '/api/rankings')).status).toBe(200);
    });

    it('never an admin or owner: a staff account linked by hand stays "unlinked"; the header beats a staff cookie', async () => {
      const adminId = (await query(`SELECT id FROM users WHERE username = 'admin'`)).rows[0].id;
      await query('INSERT INTO tg_links (tg_user_id, user_id, chat_id) VALUES ($1, $2, $1)', [STAFF_TG, adminId]);
      expect((await tgGet(STAFF_TG, '/api/auth/me')).body).toEqual({ user: null, tg: 'unlinked' });
      expect((await tgGet(STAFF_TG, '/api/members')).status).toBe(401);
      const cookie = (await request(app).post('/api/auth/login').send({ username: 'admin', password: 'admin123' })).headers['set-cookie'][0].split(';')[0];
      const both = await request(app).get('/api/members').set('Cookie', cookie).set('X-Telegram-Init-Data', initFor(ALI_TG));
      expect(both.status).toBe(403);   /* acts as the member Ali, the admin cookie is ignored */
      expect((await request(app).get('/api/members').set('Cookie', cookie)).status).toBe(200);
    });

    it('a deleted member account stops working at once', async () => {
      const tmp = (await admin.post('/api/members', { name: 'Temp', login: 'temp', password: 'temp-pass' })).body.id;
      await tgPost(STAFF_TG, '/api/telegram/link', { id: 'temp', password: 'temp-pass' });
      expect((await tgGet(STAFF_TG, '/api/members/' + tmp)).status).toBe(200);
      expect((await request(app).delete('/api/members/' + tmp).set('Cookie', adminCookie).send({})).status).toBe(200);
      expect((await tgGet(STAFF_TG, '/api/members/' + tmp)).status).toBe(401);
      expect((await query('SELECT 1 FROM tg_links WHERE tg_user_id = $1', [STAFF_TG])).rowCount).toBe(0);   /* ON DELETE CASCADE */
    });

    it('a member can change their password from the Mini App (no cookie session to keep)', async () => {
      const r = await tgPost(ALI_TG, '/api/auth/password', { current: 'ali-pass', next: 'ali-pass2', confirm: 'ali-pass2' });
      expect(r.status).toBe(200);
      expect((await request(app).post('/api/auth/login').send({ username: 'ali', password: 'ali-pass2' })).status).toBe(200);
      await tgPost(ALI_TG, '/api/auth/password', { current: 'ali-pass2', next: 'ali-pass', confirm: 'ali-pass' });
    });

    it('owner names stay hidden in member answers (same code path as the website)', async () => {
      const r = await tgGet(ALI_TG, '/api/members/' + ids.ali);
      expect(JSON.stringify(r.body).toLowerCase()).not.toContain('boss');
    });
  });

  /* ---------- notifications ---------- */
  describe('check-in and denied notices', () => {
    beforeEach(async () => {
      await query('DELETE FROM tg_links');
      await tgPost(ALI_TG, '/api/telegram/link', { id: 'ali', password: 'ali-pass' });
      await tgPost(DANA_TG, '/api/telegram/link', { id: 'dana', password: 'dana-pass' });
      await tgPost(OLD_TG, '/api/telegram/link', { id: 'olim', password: 'olim-pass' });
      await query('DELETE FROM visits'); await query('DELETE FROM denied_arrivals');
      await query('UPDATE subs SET used_sessions = 0 WHERE client = $1', [ids.ali]);
      await run(null, () => reload());
      calls = [];
    });

    it('a check-in tells the member what is left (sessions, then days plan)', async () => {
      const a = await admin.post('/api/members/' + ids.ali + '/checkin');
      expect(a.status).toBe(201);
      await waitSent(ALI_TG);
      expect(sent(ALI_TG)[0].body.text).toBe('Xush kelibsiz, Ali Valiyev! 🏋️\n11 ta mashg\'ulot qoldi');
      expect(sent(ALI_TG)[0].body.parse_mode).toBeUndefined();
      await admin.post('/api/members/' + ids.dana + '/checkin');
      await waitSent(DANA_TG);
      expect(sent(DANA_TG)[0].body.text).toBe('Xush kelibsiz, Dana Karimova! 🏋️\nObuna 13.06.2026 gacha (3 kun qoldi)');
      expect(sent(ALI_TG)).toHaveLength(1);   /* each only their own */
    });

    it('with the bot token unset, the member is checked in silently', async () => {
      delete process.env.TELEGRAM_BOT_TOKEN;
      expect((await admin.post('/api/members/' + ids.ali + '/checkin')).status).toBe(201);
      await pause();
      expect(calls).toHaveLength(0);
    });

    it('the check-in still succeeds when Telegram is down (and a 5xx is not a block)', async () => {
      mode = 'down';
      const r = await admin.post('/api/members/' + ids.ali + '/checkin');
      expect(r.status).toBe(201);
      await waitSent(ALI_TG);
      expect((await query('SELECT 1 FROM visits WHERE client = $1', [ids.ali])).rowCount).toBe(1);
      expect((await query('SELECT active FROM tg_links WHERE tg_user_id = $1', [ALI_TG])).rows[0].active).toBe(true);
    });

    it('a 403 (the member blocked the bot) deactivates the link and nothing more is sent; /start brings it back', async () => {
      mode = 'blocked';
      expect((await admin.post('/api/members/' + ids.ali + '/checkin')).status).toBe(201);
      await vi.waitFor(async () => expect((await query('SELECT active FROM tg_links WHERE tg_user_id = $1', [ALI_TG])).rows[0].active).toBe(false));
      expect(sent(ALI_TG)).toHaveLength(1);
      mode = 'ok'; calls = [];
      await query('DELETE FROM visits WHERE client = $1', [ids.ali]);
      await run(null, () => reload());
      await admin.post('/api/members/' + ids.ali + '/checkin');
      await pause();
      expect(sent(ALI_TG)).toHaveLength(0);
      await hook(priv(ALI_TG, '/start'));
      expect((await query('SELECT active FROM tg_links WHERE tg_user_id = $1', [ALI_TG])).rows[0].active).toBe(true);
    });

    it('a blocked/unblocked event for the private chat toggles the link', async () => {
      await hook({ update_id: 9, my_chat_member: { chat: { id: ALI_TG, type: 'private' }, new_chat_member: { status: 'kicked' } } });
      expect((await query('SELECT active FROM tg_links WHERE tg_user_id = $1', [ALI_TG])).rows[0].active).toBe(false);
      await hook({ update_id: 10, my_chat_member: { chat: { id: ALI_TG, type: 'private' }, new_chat_member: { status: 'member' } } });
      expect((await query('SELECT active FROM tg_links WHERE tg_user_id = $1', [ALI_TG])).rows[0].active).toBe(true);
    });

    it('a refused face arrival gets one polite reason per day; a manual refusal sends nothing', async () => {
      const r = await admin.post('/api/members/' + ids.old + '/checkin', { source: 'face' });
      expect(r.status).toBe(400); expect(r.body.denied).toBe('expired');
      await waitSent(OLD_TG);
      expect(sent(OLD_TG)[0].body.text).toMatch(/Olim Sobirov/); expect(sent(OLD_TG)[0].body.text).toMatch(/Obunangiz tugagan/);
      await admin.post('/api/members/' + ids.old + '/checkin', { source: 'face' });
      await pause();
      expect(sent(OLD_TG)).toHaveLength(1);
      await query('DELETE FROM denied_arrivals');
      calls = [];
      await admin.post('/api/members/' + ids.old + '/checkin');   /* the desk pressed the button: no camera, no arrival record */
      await pause();
      expect(sent(OLD_TG)).toHaveLength(0);
    });
  });

  /* ---------- reminders (daily cron) ---------- */
  describe('subscription reminders', () => {
    const cron = () => request(app).post('/api/cron/run').set('Authorization', 'Bearer ' + CRON);
    beforeEach(async () => {
      await query('DELETE FROM tg_links'); await query('DELETE FROM tg_reminders'); await query('DELETE FROM report_log');
      await tgPost(ALI_TG, '/api/telegram/link', { id: 'ali', password: 'ali-pass' });
      await tgPost(DANA_TG, '/api/telegram/link', { id: 'dana', password: 'dana-pass' });
      await tgPost(OLD_TG, '/api/telegram/link', { id: 'olim', password: 'olim-pass' });
      await query('UPDATE subs SET used_sessions = 10 WHERE client = $1', [ids.ali]);   /* 2 left */
      await query(`UPDATE subs SET end_date = '2026-06-13' WHERE client = $1`, [ids.dana]);   /* 3 days */
      await query(`UPDATE subs SET end_date = '2026-06-09' WHERE client = $1`, [ids.old]);    /* ended yesterday */
      await at('2026-06-10'); await run(null, () => reload());
      calls = [];
    });

    it('sends each due reminder once; a repeat call, or the backup call, sends nothing more', async () => {
      const r1 = await cron();
      expect(r1.status).toBe(200);
      expect(r1.body.reminders).toEqual({ sent: 3, skipped: 0, failed: 0, blocked: 0 });
      expect(sent(ALI_TG)[0].body.text).toMatch(/2 ta mashg'ulot qoldi/);
      expect(sent(DANA_TG)[0].body.text).toMatch(/3 kundan keyin \(13\.06\.2026\) tugaydi/);
      expect(sent(OLD_TG)[0].body.text).toMatch(/obunangiz tugadi/);
      const n = sent().length;
      const r2 = await cron();
      expect(r2.body.reminders).toEqual({ sent: 0, skipped: 3, failed: 0, blocked: 0 });
      expect(sent()).toHaveLength(n);
      expect((await query('SELECT kind FROM tg_reminders ORDER BY kind')).rows.map((x) => x.kind)).toEqual(['days_3', 'ended', 'sessions_2']);
    });

    it('later days bring the next steps: end day for days plans, 0 sessions left', async () => {
      await cron();
      await at('2026-06-13'); calls = [];
      await query('UPDATE subs SET used_sessions = 12 WHERE client = $1', [ids.ali]); await run(null, () => reload());
      const r = await cron();
      expect(r.body.reminders.sent).toBe(2);
      expect(sent(DANA_TG)[0].body.text).toMatch(/bugun tugaydi/);
      expect(sent(ALI_TG)[0].body.text).toMatch(/mashg'ulotlar tugadi/);
      expect(sent(OLD_TG)).toHaveLength(0);   /* ended 4 days ago: outside the catch-up window */
    });

    it('a failed send is retried by the next run; a block is not', async () => {
      mode = 'down';
      expect((await cron()).body.reminders).toEqual({ sent: 0, skipped: 0, failed: 3, blocked: 0 });
      mode = 'ok'; calls = [];
      expect((await cron()).body.reminders).toEqual({ sent: 3, skipped: 0, failed: 0, blocked: 0 });
      await query('DELETE FROM tg_reminders'); mode = 'blocked';
      expect((await cron()).body.reminders.blocked).toBe(3);
      expect((await query('SELECT count(*)::int AS n FROM tg_links WHERE active')).rows[0].n).toBe(0);
      calls = []; mode = 'ok';
      expect((await cron()).body.reminders).toEqual({ sent: 0, skipped: 0, failed: 0, blocked: 0 });   /* inactive links get nothing */
      expect(sent()).toHaveLength(0);
    });

    it('frozen members get no reminder', async () => {
      await admin.post('/api/members/' + ids.dana + '/freeze');
      const r = await cron();
      expect(r.body.reminders.sent).toBe(2);
      expect(sent(DANA_TG)).toHaveLength(0);
      await admin.post('/api/members/' + ids.dana + '/unfreeze');
    });

    it('reminders still run when the reports channel is not configured', async () => {
      delete process.env.TELEGRAM_CHANNEL_ID;
      const r = await cron();
      expect(r.status).toBe(503);
      expect(sent().length).toBe(3);
    });
  });

  /* ---------- owner card ---------- */
  describe('owner card: Botni sozlash', () => {
    it('only the owner (not admin, member, or a stranger)', async () => {
      expect((await admin.post('/api/telegram/setup')).status).toBe(403);
      expect((await admin.get('/api/telegram/webhook-info')).status).toBe(403);
      expect((await request(app).post('/api/telegram/setup').send({})).status).toBe(401);
      expect((await request(app).get('/api/telegram/webhook-info')).status).toBe(401);
    });

    it('sets the webhook with the secret, the three commands and the Mini App menu button', async () => {
      process.env.PUBLIC_URL = 'https://gym.example';
      const r = await boss.post('/api/telegram/setup');
      expect(r.status).toBe(200);
      expect(calls.map((c) => c.method)).toEqual(['setWebhook', 'setMyCommands', 'setChatMenuButton']);
      expect(calls[0].body).toMatchObject({ url: 'https://gym.example/api/telegram/webhook', secret_token: WH, allowed_updates: ['message', 'my_chat_member', 'channel_post'] });
      expect(calls[1].body.commands.map((c) => c.command)).toEqual(['start', 'holat', 'chiqish']);
      expect(calls[2].body.menu_button).toEqual({ type: 'web_app', text: 'Kabinet', web_app: { url: 'https://gym.example/?tg=1' } });
      expect(JSON.stringify(r.body)).not.toContain(WH); expect(JSON.stringify(r.body)).not.toContain(TOKEN);
    });

    it('refuses without the secret, with a weak secret, without https, or without a token', async () => {
      process.env.PUBLIC_URL = 'https://gym.example';
      delete process.env.TELEGRAM_WEBHOOK_SECRET;
      expect((await boss.post('/api/telegram/setup')).status).toBe(400);
      process.env.TELEGRAM_WEBHOOK_SECRET = 'short';
      expect((await boss.post('/api/telegram/setup')).status).toBe(400);
      process.env.TELEGRAM_WEBHOOK_SECRET = WH; delete process.env.PUBLIC_URL;
      expect((await boss.post('/api/telegram/setup')).body.error).toMatch(/https/);   /* the test request is plain http */
      delete process.env.TELEGRAM_BOT_TOKEN;
      expect((await boss.post('/api/telegram/setup')).status).toBe(400);
      expect(calls).toHaveLength(0);
    });

    it('shows the webhook status without any secret; the status card says whether the secret is set', async () => {
      process.env.PUBLIC_URL = 'https://gym.example';
      const r = await boss.get('/api/telegram/webhook-info');
      expect(r.body).toMatchObject({ token: true, secret: true, set: true, current: true, pending: 2 });
      expect(r.body.last_error).toMatch(/Wrong response/);
      expect(JSON.stringify(r.body)).not.toContain(WH); expect(JSON.stringify(r.body)).not.toContain(TOKEN);
      expect((await boss.get('/api/telegram/status')).body.webhook_secret).toBe(true);
    });
  });

  /* ---------- framing ---------- */
  describe.runIf(existsSync(new URL('../../client/dist/index.html', import.meta.url)))('who may frame the page', () => {
    it('only the Mini App address allows Telegram Web; everything else stays self-only', async () => {
      const tgPage = await request(app).get('/?tg=1');
      expect(tgPage.headers['content-security-policy']).toContain("frame-ancestors 'self' https://web.telegram.org https://*.telegram.org");
      expect(tgPage.headers['x-frame-options']).toBeUndefined();
      expect(tgPage.headers['content-security-policy']).toContain("script-src 'self';");   /* OpenCV's eval lives in the face worker's own CSP now */
      const plain = await request(app).get('/');
      expect(plain.headers['content-security-policy']).toContain("frame-ancestors 'self'");
      expect(plain.headers['content-security-policy']).not.toContain('telegram');
      expect(plain.headers['x-frame-options']).toBe('SAMEORIGIN');
      const api = await request(app).get('/api/health');
      expect(api.headers['content-security-policy']).not.toContain('telegram');
    });
    it('styles and fonts come from this site only (no https: wildcard); inline styles stay', async () => {
      const csp = (await request(app).get('/')).headers['content-security-policy'];
      expect(csp).toContain("style-src 'self' 'unsafe-inline'");
      expect(csp).toContain("font-src 'self' data:");
      expect(csp).not.toMatch(/(style|font)-src[^;]*https:/);
      expect(csp).toContain("script-src 'self';");
      expect(csp).not.toContain('unsafe-eval');
    });
    it('face models are cached for a year and immutable; other root files are not', async () => {
      const m = await request(app).get('/models/face_detection_yunet_2023mar.onnx?v=abcdef012345');
      expect(m.status).toBe(200);
      expect(m.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      expect((await request(app).get('/favicon.png')).headers['cache-control']).toBe('public, max-age=0');
      expect((await request(app).get('/')).headers['cache-control']).toBe('no-store');
    });
  });
});
