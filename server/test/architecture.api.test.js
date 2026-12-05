import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import GYM from '../../client/src/core/gym.js';
import { createApp } from '../src/app.js';
import { run, reload, _resetForTests } from '../src/core.js';
import { query, closePool } from '../src/db.js';
import { runMigrations } from '../src/migrate.js';
import { listAudit } from '../src/auditlog.js';
import { call } from '../src/api/call.js';

/* wave 3, phase 1: audit out of memory (T7), second writers (K1), error codes (K3), migration lock (K7) */
const hasDb = !!process.env.DATABASE_URL;
const app = createApp();
const PW = 'owner-pass-1';
const WIPE = 'TRUNCATE users, clients, subs, measurements, products, expenses, visits, txns, sales, audit, sessions CASCADE';

async function signIn(username, password) {
  const res = await request(app).post('/api/auth/login').send({ username, password });
  return res.headers['set-cookie'].find((c) => c.startsWith('gym_sid=')).split(';')[0];
}
const as = (cookie) => ({
  del: (u) => request(app).delete(u).set('Cookie', cookie).send({}),
  get: (u) => request(app).get(u).set('Cookie', cookie),
  post: (u, b = {}) => request(app).post(u).set('Cookie', cookie).send(b),
  put: (u, b = {}) => request(app).put(u).set('Cookie', cookie).send(b)
});
let seq = 0;
async function addAudit(action, detail, by, at = '2030-01-01T10:00:00') {
  await query('INSERT INTO audit (id, d, action, detail, created_at, by) VALUES ($1, $2, $3, $4, $5, $6)',
    ['t' + String(++seq).padStart(6, '0'), at.slice(0, 10), action, detail, at, by]);
}

describe.runIf(hasDb)('wave 3 architecture', () => {
  let owner, admin;
  beforeAll(async () => {
    await query(WIPE);
    _resetForTests();
    const hash = await GYM.hashPassword(PW);
    const ins = (id, name, role) => query('INSERT INTO users (id, username, password, role, created_at) VALUES ($1, $2, $3, $4, $5)', [id, name, hash, role, '2026-01-01T00:00:00']);
    await ins('u_o', 'Boss', 'owner'); await ins('u_a', 'manager', 'admin');
    await run(null, () => reload());
    owner = as(await signIn('boss', PW)); admin = as(await signIn('manager', PW));
  });
  afterAll(closePool);

  describe('T7: the audit log lives in SQL, not in memory', () => {
    it('the core writes audit rows to the database but keeps none', async () => {
      const m = await admin.post('/api/members', { name: 'Audit Guy', phone: '+998 90 555 00 01' });
      expect(m.status).toBe(201);
      expect((await query(`SELECT count(*)::int n FROM audit WHERE action = 'MEMBER_ADDED' AND detail = 'Audit Guy'`)).rows[0].n).toBe(1);
      expect(await run(null, (G) => G.values('audit').length)).toBe(0);
      const r = (await admin.get('/api/audit?q=audit guy')).body;
      expect(r.items.map((x) => x.action)).toEqual(['MEMBER_ADDED']);
      expect(r.items[0]).toEqual({ id: expect.any(String), d: expect.stringMatching(/^\d{4}-\d\d-\d\d$/), action: 'MEMBER_ADDED', detail: 'Audit Guy', created_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/), by: 'manager' });
    });

    it('SQL hiding gives the same answer as the core rule (auditHidden) for every kind of row', async () => {
      await query('TRUNCATE audit');
      const rows = [
        ['CHECK_IN', 'Ali', 'manager'], ['CHECK_IN', 'Vali', 'BOSS'], ['LOGIN_FAILED', 'Username: boss', 'anonymous'],
        ['LOGIN_FAILED', 'Username: Boss (3 attempts)', 'anonymous'], ['LOGIN_FAILED', 'Username: boss (1 attempt)', 'anonymous'],
        ['LOGIN_FAILED', 'Username:   boss  ', 'anonymous'], ['LOGIN_FAILED', 'Username: nobody', 'anonymous'],
        ['LOGIN_FAILED', 'Username: manager (4 attempts)', 'anonymous'], ['LOGIN_FAILED', 'boss', 'anonymous'], ['OWNER_PROMOTED', 'x', 'system'],
        ['PASSWORD_RESET', 'boss (OWNER_PASSWORD)', 'server'], ['PASSWORD_RESET', 'manager (ADMIN_PASSWORD)', 'server'],
        ['PASSWORD_CHANGED', 'Boss', 'Boss'], ['USER_DELETED', 'boss', 'manager'], ['USER_ADDED', 'nina (owner)', 'x'],
        ['USER_ADDED', 'nina (admin)', 'x'], ['USER_ADDED', 'bossy (admin)', 'x'], ['ROLE_CHANGED', 'nina: admin to owner', 'x'],
        ['ROLE_CHANGED', 'nina: owner to admin', 'x'], ['ROLE_CHANGED', 'nina: member to admin', 'x'], ['ROLE_CHANGED', 'boss: owner to admin', 'x'],
        ['SHOP_SALE', 'Water boss', 'manager'], ['SHOP_SALE', 'boss: x', 'manager'], ['MEMBER_ADDED', 'a % b_c', 'manager'], ['MEMBER_ADDED', 'abc', 'manager']
      ];
      for (let i = 0; i < rows.length; i++) await addAudit(...rows[i], '2030-01-01T10:' + String(10 + i) + ':00');
      const owners = { boss: 1 };
      const expected = (await query('SELECT * FROM audit')).rows.filter((r) => !GYM.auditHidden(r, owners)).map((r) => r.id).sort();
      const seen = (await listAudit({ viewerIsOwner: false })).items.map((r) => r.id).sort();
      expect(seen).toEqual(expected);
      expect(seen.length).toBeGreaterThan(5);
      expect(seen.length).toBeLessThan(rows.length);
      expect((await listAudit({ viewerIsOwner: true })).total).toBe(rows.length);
    });

    it('search is a plain substring (% and _ are not wildcards), newest first, and counts only visible rows', async () => {
      expect((await admin.get('/api/audit?q=' + encodeURIComponent('a % b'))).body.total).toBe(1);
      expect((await admin.get('/api/audit?q=' + encodeURIComponent('%'))).body.total).toBe(1);
      expect((await admin.get('/api/audit?q=' + encodeURIComponent('b_c'))).body.total).toBe(1);
      expect((await admin.get('/api/audit?q=' + encodeURIComponent('a_b'))).body.total).toBe(0);
      expect((await admin.get('/api/audit?q=BOSS')).body.items.every((r) => r.action === 'SHOP_SALE' || r.action === 'USER_ADDED')).toBe(true);
      const all = (await owner.get('/api/audit')).body;
      const times = all.items.map((r) => r.created_at);
      expect(times).toEqual([...times].sort().reverse());
    });

    it('pages of 50, page numbers clamped, totals of an admin only count visible rows', async () => {
      await query('TRUNCATE audit');
      for (let k = 0; k < 120; k++) await addAudit('CHECK_IN', 'M' + k, k % 3 === 0 ? 'Boss' : 'manager', '2031-01-01T10:' + String(Math.floor(k / 60)).padStart(2, '0') + ':' + String(k % 60).padStart(2, '0'));
      const o = (await owner.get('/api/audit?page=3')).body;
      expect([o.total, o.pages, o.page, o.from, o.to, o.items.length]).toEqual([120, 3, 3, 101, 120, 20]);
      const a1 = (await admin.get('/api/audit')).body;
      expect([a1.total, a1.pages, a1.items.length]).toEqual([80, 2, 50]);
      const a9 = (await admin.get('/api/audit?page=99')).body;
      expect([a9.page, a9.from, a9.to, a9.items.length]).toEqual([2, 51, 80, 30]);
      expect(a1.items.concat(a9.items).every((r) => r.by !== 'Boss')).toBe(true);
      expect((await admin.get('/api/audit?page=abc')).body.page).toBe(1);
    });

    it('the backup carries the audit rows from SQL (plus its own BACKUP row) and a restore puts them back', async () => {
      await query('TRUNCATE audit');
      await addAudit('CHECK_IN', 'Backed up', 'manager', '2031-02-01T10:00:00');
      const b = await owner.get('/api/admin/backup');
      expect(b.status).toBe(200);
      const t = JSON.parse(b.text).tables;
      expect(Object.values(t.audit).map((r) => r.action).sort()).toEqual(['BACKUP', 'CHECK_IN']);
      expect(t.clients).toBeTypeOf('object');
      await query('TRUNCATE audit');
      const r = await owner.post('/api/admin/backup/restore', { text: b.text });
      expect(r.status).toBe(200);
      const back = (await query('SELECT action FROM audit ORDER BY action')).rows.map((x) => x.action);
      expect(back).toEqual(['BACKUP', 'BACKUP_RESTORED', 'CHECK_IN']);
      expect(await run(null, (G) => G.values('audit').length)).toBe(0);
      owner = as(await signIn('boss', PW)); admin = as(await signIn('manager', PW));
    });
  });

  describe('K1: a second writer never loses an update', () => {
    let cid;
    beforeAll(async () => {
      cid = (await admin.post('/api/members', { name: 'Race Guy', phone: '+998 90 555 00 02' })).body.id;
    });
    const debtOf = async () => (await query('SELECT debt FROM clients WHERE id = $1', [cid])).rows[0].debt;

    it('an outside UPDATE between two requests survives the second request', async () => {
      await admin.get('/api/members/' + cid);                                       /* memory has the row (debt 0) */
      await query('UPDATE clients SET debt = 777 WHERE id = $1', [cid]);           /* psql: no version set by the writer */
      const r = await admin.put('/api/members/' + cid, { name: 'Race Guy 2', phone: '+998 90 555 00 02' });
      expect(r.status).toBe(200);
      const row = (await query('SELECT name, debt, version FROM clients WHERE id = $1', [cid])).rows[0];
      expect(row.name).toBe('Race Guy 2');
      expect(row.debt).toBe(777);                  /* before the fix this was written back as 0 */
      expect(row.version).toBeGreaterThanOrEqual(2);
      expect((await admin.get('/api/members/' + cid)).body.c.debt).toBe(777);
    });

    it('the database counts every UPDATE, whoever makes it', async () => {
      const v = async () => (await query('SELECT version FROM clients WHERE id = $1', [cid])).rows[0].version;
      const v0 = await v();
      await query('UPDATE clients SET note = $2 WHERE id = $1', [cid, 'x']);
      expect(await v()).toBe(v0 + 1);
      await query('UPDATE clients SET note = $2, version = 100 WHERE id = $1', [cid, 'y']);   /* a writer that sets it itself keeps its value */
      expect(await v()).toBe(100);
      await run(null, () => reload());
    });

    it('two requests at the same time both apply (one retries on fresh data)', async () => {
      await query('UPDATE clients SET debt = 0 WHERE id = $1', [cid]); await run(null, () => reload());
      const [a, b] = await Promise.all([
        admin.post(`/api/members/${cid}/charges`, { amount: '1000' }),
        admin.post(`/api/members/${cid}/charges`, { amount: '2000' })
      ]);
      expect([a.status, b.status]).toEqual([201, 201]);
      expect(await debtOf()).toBe(3000);
    });

    it('a job that conflicts twice answers 409 and changes nothing', async () => {
      const before = (await query('SELECT name FROM clients WHERE id = $1', [cid])).rows[0].name;
      let tries = 0;
      await expect(run('u_a', async (G) => {
        tries++;
        await query('UPDATE clients SET note = $2 WHERE id = $1', [cid, 'outside ' + tries]);   /* a second writer, every time */
        const c = G.S().clients[cid]; c.name = 'Never saved'; G._put('clients', c);
      })).rejects.toMatchObject({ status: 409, message: 'The data changed elsewhere. Try again.' });
      expect(tries).toBe(2);
      expect((await query('SELECT name FROM clients WHERE id = $1', [cid])).rows[0].name).toBe(before);
      expect(await run(null, (G) => G.S().clients[cid].name)).toBe(before);      /* memory was reloaded */
    });

    it('a delete of a row somebody else changed retries on fresh data; of a row already gone it just succeeds', async () => {
      const mk = async (n, ph) => (await admin.post('/api/members', { name: n, phone: ph })).body.id;
      const changed = await mk('Changed Guy', '+998 90 555 00 03');
      const gone = await mk('Gone Guy', '+998 90 555 00 04');
      await query('UPDATE clients SET debt = 5 WHERE id = $1', [changed]);
      await query('DELETE FROM clients WHERE id = $1', [gone]);                    /* memory still has both */
      expect((await admin.del('/api/members/' + gone)).status).toBe(200);          /* nothing left to delete: nothing lost */
      expect((await admin.del('/api/members/' + changed)).status).toBe(200);       /* version differs: reload, retry, delete */
      expect((await query('SELECT count(*)::int n FROM clients WHERE id = ANY($1)', [[changed, gone]])).rows[0].n).toBe(0);
    });

    it('own password change goes through the core: the new hash survives later saves of the same row', async () => {
      const c = as(await signIn('manager', PW));
      const r = await c.post('/api/auth/password', { current: PW, next: 'brand-new-pass-1', confirm: 'brand-new-pass-1' });
      expect(r.status).toBe(200);
      expect((await c.post('/api/auth/password', { current: 'nope', next: 'brand-new-pass-2', confirm: 'brand-new-pass-2' })).body.error).toBe('Current password is wrong.');
      expect((await owner.post('/api/admin/users/u_a/password', { password: 'owner-reset-pass-1' })).status).toBe(200);
      expect((await request(app).post('/api/auth/login').send({ username: 'manager', password: 'owner-reset-pass-1' })).status).toBe(200);
      expect((await query(`SELECT count(*)::int n FROM audit WHERE action = 'PASSWORD_CHANGED' AND detail = 'manager'`)).rows[0].n).toBe(1);
      admin = as(await signIn('manager', 'owner-reset-pass-1'));
    });
  });

  describe('K3: errors carry a stable code', () => {
    it('the core codes', async () => {
      const code = async (user, fn) => run(user, fn).then(() => null, (e) => e.code);
      expect(await code(null, (G) => G.checkIn('x'))).toBe('sign_in');
      expect(await code('u_a', (G) => G.checkIn('nope'))).toBe('not_found');
      expect(await code('u_a', (G) => G.sellProduct('nope', '1'))).toBe('not_found');
      expect(await code('u_a', (G) => G.exportBackup())).toBe('forbidden');
      expect(await code('u_a', (G) => G.createClient({ name: '' }))).toBe('validation');
    });
    it('check-in refusals', async () => {
      const mk = async (name, phone, extra = {}) => (await admin.post('/api/members', { name, phone, ...extra })).body.id;
      const code = (id) => run('u_a', (G) => G.checkIn(id)).then(() => null, (e) => e.code);
      const today = (await run(null, (G) => G.now())).date;
      const plan = (sub_type, start, end, sessions) => ({ sub_type, start_date: start, end_date: end, total_sessions: sessions, price: 0, paid: 0 });
      const addDays = (n) => GYM.addDays(today, n);
      expect(await code(await mk('NoPlan', '+998 90 555 01 01'))).toBe('no_plan');
      const ok = await mk('Active', '+998 90 555 01 02', { plan: plan('time', addDays(-5), addDays(20)) });
      expect(await code(ok)).toBe(null);          /* a plan works... */
      expect(await code(ok)).toBe('already_in');  /* ...once a day */
      const f = await mk('Frozen2', '+998 90 555 01 03', { plan: plan('time', addDays(-5), addDays(20)) });
      await run('u_a', (G) => G.freezeClient(f));
      expect(await code(f)).toBe('frozen');
      expect(await code(await mk('Late', '+998 90 555 01 04', { plan: plan('time', addDays(-20), addDays(-2)) }))).toBe('expired');
      expect(await code(await mk('Soon', '+998 90 555 01 05', { plan: plan('time', addDays(3), addDays(30)) }))).toBe('not_started');
      const d = await mk('Done', '+998 90 555 01 06', { plan: plan('sessions', addDays(-1), null, 1) });
      expect(await code(d)).toBe(null);
      await query('DELETE FROM visits WHERE client = $1', [d]); await run(null, () => reload());   /* used up, and not here today */
      expect(await code(d)).toBe('finished');
    });
    it('call() maps code to status: sign_in 401, forbidden 403, not_found 404, the rest 400; the message is untouched', async () => {
      const st = (user, fn) => call({ user: user && { id: user } }, fn).then(() => null, (e) => [e.status, e.code, e.message]);
      expect(await st(null, (G) => G.checkIn('x'))).toEqual([401, 'sign_in', 'Please sign in first.']);
      expect(await st('u_a', (G) => G.exportBackup())).toEqual([403, 'forbidden', 'Only an owner can do this.']);
      expect(await st('u_a', (G) => G.checkIn('nope'))).toEqual([404, 'not_found', 'Member not found.']);
      expect(await st('u_a', (G) => G.createClient({ name: '' }))).toEqual([400, 'validation', 'Name is required.']);
    });
  });

  describe('K7: migrations', () => {
    beforeEach(() => query(`DELETE FROM schema_migrations WHERE name = '009_indexes.sql'`));
    it('two instances starting at once apply a migration once', async () => {
      const log = [];
      const res = await Promise.all([runMigrations((m) => log.push(m)), runMigrations((m) => log.push(m))]);
      expect(res.reduce((a, b) => a + b, 0)).toBe(1);
      expect(log).toEqual(['applied 009_indexes.sql']);
      expect(await runMigrations()).toBe(0);
    });
  });
});
