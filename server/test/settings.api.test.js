import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { run, _resetForTests } from '../src/core.js';
import { ensureDefaultAdmin } from './helpers.js';
import { query, closePool } from '../src/db.js';

const hasDb = !!process.env.DATABASE_URL;
const app = createApp();

async function signIn(username, password) {
  const res = await request(app).post('/api/auth/login').send({ username, password });
  return res.headers['set-cookie'].find((c) => c.startsWith('gym_sid=')).split(';')[0];
}
const as = (cookie) => ({
  get: (u) => request(app).get(u).set('Cookie', cookie),
  put: (u, b = {}) => request(app).put(u).set('Cookie', cookie).send(b)
});

describe.runIf(hasDb)('gym settings API (day-pass price)', () => {
  let admin, owner, member;
  beforeAll(async () => {
    await query('TRUNCATE users, clients, subs, measurements, products, expenses, visits, txns, sales, audit, sessions CASCADE');
    await query('DELETE FROM settings');
    _resetForTests();
    await run(null, ensureDefaultAdmin);
    const today = (await run(null, (G) => G.now())).date;
    const adminCookie = await signIn('admin', 'admin123');
    admin = as(adminCookie);
    /* a second account with the owner role, same password as the admin */
    await run(null, (G) => G._put('users', { id: 'u_boss', username: 'boss', password: '', role: 'owner', created_at: G.now().iso }));
    await query('UPDATE users SET password = (SELECT password FROM users WHERE id = $1) WHERE id = $2', ['u_admin', 'u_boss']);
    owner = as(await signIn('boss', 'admin123'));
    const made = await request(app).post('/api/members').set('Cookie', adminCookie).send({
      name: 'Ali', login: 'ali', password: 'ali-pass', plan: { sub_type: 'sessions', start_date: today, total_sessions: '10', price: '0' }
    });
    expect(made.status).toBe(201);
    member = as(await signIn('ali', 'ali-pass'));
  });
  afterAll(async () => { await query('DELETE FROM settings'); await closePool(); });

  it('defaults to 30000 until the gym sets its own price', async () => {
    const r = await admin.get('/api/settings');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ day_pass_price: 30000 });
  });

  it('an admin changes the price; staff read it; the change is audited', async () => {
    const r = await admin.put('/api/settings', { day_pass_price: '45000' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ day_pass_price: 45000 });
    expect((await owner.get('/api/settings')).body).toEqual({ day_pass_price: 45000 });
    const rows = (await query(`SELECT detail, by FROM audit WHERE action = 'SETTINGS_CHANGED'`)).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ detail: 'day_pass_price: 30000 -> 45000', by: 'admin' });
  });

  it('an owner may change it too; saving the same value writes no audit row', async () => {
    expect((await owner.put('/api/settings', { day_pass_price: 50000 })).body).toEqual({ day_pass_price: 50000 });
    await owner.put('/api/settings', { day_pass_price: 50000 });
    expect((await query(`SELECT count(*)::int AS n FROM audit WHERE action = 'SETTINGS_CHANGED'`)).rows[0].n).toBe(2);
  });

  it('refuses a bad price and an unknown setting', async () => {
    for (const bad of [0, -5, 1.5, 'abc', '', null, 2e9, [1]]) {
      const r = await admin.put('/api/settings', { day_pass_price: bad });
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await admin.put('/api/settings', { nope: 1 })).status).toBe(400);
    expect((await admin.put('/api/settings', {})).status).toBe(400);
    expect((await admin.get('/api/settings')).body).toEqual({ day_pass_price: 50000 });
  });

  it('a member and a signed-out visitor are refused', async () => {
    expect((await member.get('/api/settings')).status).toBe(403);
    expect((await member.put('/api/settings', { day_pass_price: 1 })).status).toBe(403);
    expect((await request(app).get('/api/settings')).status).toBe(401);
  });

  it('a stored value that no longer passes the check falls back to the default', async () => {
    await query(`UPDATE settings SET value = '"junk"'::jsonb WHERE key = 'day_pass_price'`);
    expect((await admin.get('/api/settings')).body).toEqual({ day_pass_price: 30000 });
  });
});
