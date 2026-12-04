import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import GYM from '../../client/src/core/gym.js';
import { createApp } from '../src/app.js';
import { run, reload, _resetForTests } from '../src/core.js';
import { query, closePool } from '../src/db.js';
import { _resetLimit } from '../src/api/telegram.js';

const hasDb = !!process.env.DATABASE_URL;
const app = createApp();
const PW = 'owner-pass-1';
const TOKEN = '987654:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw_9';
const SECRET = 'cron-secret-for-tests-0123456789';

async function signIn(username, password) {
  const res = await request(app).post('/api/auth/login').send({ username, password });
  return res.headers['set-cookie'].find((c) => c.startsWith('gym_sid=')).split(';')[0];
}
const as = (cookie) => ({
  get: (u) => request(app).get(u).set('Cookie', cookie),
  post: (u, b = {}) => request(app).post(u).set('Cookie', cookie).send(b)
});
const cron = (secret) => { const r = request(app).post('/api/cron/run'); return secret === undefined ? r : r.set('Authorization', 'Bearer ' + secret); };
/* Tashkent noon of a date: 07:00 UTC */
const at = (date) => run(null, (G) => G.setClock(Date.parse(date + 'T07:00:00Z')));

/* a fake Telegram: records the calls, can be told to fail */
let calls, mode;
function fakeFetch(url, init) {
  const method = String(url).split('/').pop();
  const rec = { url: String(url), method, body: init.body };
  calls.push(rec);
  if (mode === 'fail') return Promise.resolve(new Response(JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: chat not found' }), { status: 400 }));
  if (method === 'getUpdates') return Promise.resolve(new Response(JSON.stringify({ ok: true, result: [
    { my_chat_member: { chat: { id: -100123, title: 'Bek Sport', type: 'channel' }, new_chat_member: { status: 'administrator' } } }] })));
  return Promise.resolve(new Response(JSON.stringify({ ok: true, result: { message_id: 1 } })));
}
const docs = () => calls.filter((c) => c.method === 'sendDocument').map((c) => c.body.get('document').name);

describe.runIf(hasDb)('telegram reports: cron and owner card', () => {
  let owner, admin;
  beforeAll(async () => {
    await query('TRUNCATE users, clients, subs, measurements, products, expenses, visits, txns, sales, audit, sessions, report_log CASCADE');
    _resetForTests();
    const hash = await GYM.hashPassword(PW);
    const ins = (id, name, role) => query('INSERT INTO users (id, username, password, role, created_at) VALUES ($1, $2, $3, $4, $5)', [id, name, hash, role, '2026-01-01T00:00:00']);
    await ins('u_own1', 'Boss', 'owner'); await ins('u_adm1', 'manager', 'admin');
    await run(null, () => reload());
    owner = as(await signIn('boss', PW)); admin = as(await signIn('manager', PW));
  });
  afterAll(async () => { await run(null, (G) => G.setClock(null)); await closePool(); });
  beforeEach(async () => {
    calls = []; mode = 'ok'; _resetLimit();
    vi.stubGlobal('fetch', vi.fn(fakeFetch));
    process.env.TELEGRAM_BOT_TOKEN = TOKEN; process.env.TELEGRAM_CHANNEL_ID = '-100999'; process.env.CRON_SECRET = SECRET;
  });
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.TELEGRAM_BOT_TOKEN; delete process.env.TELEGRAM_CHANNEL_ID; delete process.env.CRON_SECRET; });

  it('cron auth: 503 without a secret, 401 for a wrong or missing one', async () => {
    delete process.env.CRON_SECRET;
    expect((await cron(SECRET)).status).toBe(503);
    process.env.CRON_SECRET = SECRET;
    expect((await cron()).status).toBe(401);
    expect((await cron('wrong')).status).toBe(401);
    expect((await cron(SECRET + 'x')).status).toBe(401);
    expect((await request(app).post('/api/cron/run').set('Authorization', 'Basic ' + SECRET)).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('a signed-in owner cookie is not enough for the cron route', async () => {
    const cookie = await signIn('boss', PW);
    expect((await request(app).post('/api/cron/run').set('Cookie', cookie)).status).toBe(401);
  });

  it('answers clearly when Telegram is not set up (nothing else breaks)', async () => {
    delete process.env.TELEGRAM_CHANNEL_ID;
    const r = await cron(SECRET);
    expect(r.status).toBe(503);
    expect(r.body.error).toMatch(/TELEGRAM_CHANNEL_ID/);
    expect((await admin.get('/api/dashboard')).status).toBe(200);
  });

  it('first run (a Thursday): yesterday, last week, and the clients file; the token is never in the answer', async () => {
    await at('2026-12-03');
    const r = await cron(SECRET);
    expect(r.status).toBe(200);
    expect(r.body.daily).toEqual({ sent: ['2026-12-02'], skipped: [], failed: [] });
    expect(r.body.weekly).toEqual({ period: '2026-11-23_2026-11-29', result: 'sent' });
    expect(r.body.clients.result).toBe('sent');
    expect(docs()).toEqual(['bek-sport-kunlik-2026-12-02.xlsx', 'bek-sport-haftalik-2026-11-23_2026-11-29.xlsx', 'bek-sport-klientlar-2026-12-03.xlsx']);
    expect(calls[0].url).toContain('/bot' + TOKEN + '/');
    expect(JSON.stringify(r.body)).not.toContain(TOKEN);
    const doc = calls[0].body;
    expect(doc.get('chat_id')).toBe('-100999');
    expect(doc.get('caption')).toContain('02.12.2026 hisobot');
  });

  it('idempotent: a second and a parallel call send nothing more', async () => {
    const before = (await query('SELECT count(*)::int n FROM report_log')).rows[0].n;
    const [a, b] = await Promise.all([cron(SECRET), cron(SECRET)]);
    expect(a.body.daily.sent).toEqual([]); expect(b.body.daily.sent).toEqual([]);
    expect(a.body.weekly).toBeNull(); expect(a.body.clients).toBeNull();
    expect(calls).toHaveLength(0);
    expect((await query('SELECT count(*)::int n FROM report_log')).rows[0].n).toBe(before);
  });

  it('weekly only when due: a Friday sends yesterday only', async () => {
    await at('2026-12-04');
    const r = await cron(SECRET);
    expect(r.body.daily.sent).toEqual(['2026-12-03']);
    expect(r.body.weekly).toBeNull();
    expect(docs()).toEqual(['bek-sport-kunlik-2026-12-03.xlsx']);
  });

  it('a failure is recorded, nothing is lost, and the next call retries only that report', async () => {
    await at('2026-12-05');
    mode = 'fail';
    let r = await cron(SECRET);
    expect(r.body.daily.failed).toEqual(['2026-12-04']);
    expect(r.body.ok).toBe(false);
    expect(JSON.stringify(r.body)).not.toContain(TOKEN);
    const row = (await query(`SELECT status, error FROM report_log WHERE kind = 'daily' AND period = '2026-12-04'`)).rows[0];
    expect(row.status).toBe('failed'); expect(row.error).toContain('chat not found'); expect(row.error).not.toContain(TOKEN);
    mode = 'ok'; calls = [];
    r = await cron(SECRET);
    expect(r.body.daily).toEqual({ sent: ['2026-12-04'], skipped: [], failed: [] });
    expect(docs()).toEqual(['bek-sport-kunlik-2026-12-04.xlsx']);
    expect((await query(`SELECT status FROM report_log WHERE kind = 'daily' AND period = '2026-12-04'`)).rows[0].status).toBe('sent');
  });

  it('a crashed claim ("sending") is retried after the staleness window, not before', async () => {
    await at('2026-12-06');
    await query(`INSERT INTO report_log (kind, period, status, sent_at) VALUES ('daily', '2026-12-05', 'sending', now())`);
    expect((await cron(SECRET)).body.daily).toEqual({ sent: [], skipped: ['2026-12-05'], failed: [] });
    await query(`UPDATE report_log SET sent_at = now() - interval '30 minutes' WHERE period = '2026-12-05'`);
    expect((await cron(SECRET)).body.daily.sent).toEqual(['2026-12-05']);
  });

  it('Monday after a quiet week: at most 7 days of catch-up, then the week that just ended', async () => {
    await at('2026-12-14');
    const r = await cron(SECRET);
    expect(r.body.daily.sent).toEqual(['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']);
    expect(r.body.weekly).toEqual({ period: '2026-12-07_2026-12-13', result: 'sent' });
    expect(r.body.clients.period).toBe('2026-12-07_2026-12-13');
  });

  it('owner-only card: admins get 403 on every route', async () => {
    for (const [m, u] of [['get', '/api/telegram/status'], ['post', '/api/telegram/discover'], ['post', '/api/telegram/test'], ['post', '/api/telegram/send']]) {
      expect((await admin[m](u)).status, u).toBe(403);
    }
    expect(calls).toHaveLength(0);
  });

  it('status shows booleans and last results only, never the token or channel id', async () => {
    const r = await owner.get('/api/telegram/status');
    expect(r.body).toMatchObject({ token: true, channel: true, cron: true });
    expect(r.body.last.daily.period).toBe('2026-12-13');
    expect(r.body.last.weekly.period).toBe('2026-12-07_2026-12-13');
    const text = JSON.stringify(r.body);
    expect(text).not.toContain(TOKEN); expect(text).not.toContain('-100999');
    delete process.env.TELEGRAM_BOT_TOKEN; delete process.env.TELEGRAM_CHANNEL_ID;
    expect((await owner.get('/api/telegram/status')).body).toMatchObject({ token: false, channel: false });
  });

  it('finds channels, sends a test message, and falls back to stored chats while a webhook is set', async () => {
    const d = await owner.post('/api/telegram/discover');
    expect(d.body.chats).toEqual([{ id: '-100123', title: 'Bek Sport', type: 'channel' }]);
    expect((await owner.post('/api/telegram/test')).status).toBe(200);
    expect(calls.map((c) => c.method)).toEqual(['getUpdates', 'sendMessage']);
    expect(JSON.parse(calls[1].body).chat_id).toBe('-100999');
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ ok: false, error_code: 409, description: 'Conflict: can\'t use getUpdates method while webhook is active' }), { status: 409 }))));
    const w = await owner.post('/api/telegram/discover');
    /* a webhook is set: no error any more, the chats the webhook saw are the answer (none stored here) */
    expect(w.status).toBe(200); expect(w.body.chats).toEqual([]);
  });

  it('manual send ignores "already sent", is logged, and does not block the schedule', async () => {
    const r = await owner.post('/api/telegram/send', { what: 'daily', date: '2026-12-02' });   /* already sent by the schedule */
    expect(r.status).toBe(200);
    expect(docs()).toEqual(['bek-sport-kunlik-2026-12-02.xlsx']);
    expect((await query(`SELECT status FROM report_log WHERE kind = 'manual_daily' AND period = '2026-12-02'`)).rows[0].status).toBe('sent');
    expect((await owner.post('/api/telegram/send', { what: 'clients' })).status).toBe(200);
    expect((await owner.post('/api/telegram/send', { what: 'weekly' })).status).toBe(200);
    expect(docs().slice(1).map((n) => n.split('-').slice(0, 3).join('-'))).toEqual(['bek-sport-klientlar', 'bek-sport-haftalik']);
    expect((await owner.post('/api/telegram/send', { what: 'daily', date: 'nope' })).status).toBe(400);
    expect((await owner.post('/api/telegram/send', { what: 'x' })).status).toBe(400);
    mode = 'fail';
    expect((await owner.post('/api/telegram/send', { what: 'daily', date: '2026-12-01' })).status).toBe(502);
    expect((await query(`SELECT status FROM report_log WHERE kind = 'manual_daily' AND period = '2026-12-01'`)).rows[0].status).toBe('failed');
  });

  it('the manual buttons are lightly rate limited', async () => {
    let last;
    for (let i = 0; i < 9; i++) last = await owner.post('/api/telegram/test');
    expect(last.status).toBe(429);
  });
});
