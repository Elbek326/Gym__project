import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import GYM from '../../client/src/core/gym.js';
import { createApp } from '../src/app.js';
import { run, reload, _resetForTests } from '../src/core.js';
import { query, closePool } from '../src/db.js';
import { applyEnvAdmin, applyEnvOwner, ensureFirstAdmin, revertAutoOwner } from '../src/seed.js';

const hasDb = !!process.env.DATABASE_URL;
const app = createApp();
const PW = 'owner-pass-1';

async function signIn(username, password) {
  const res = await request(app).post('/api/auth/login').send({ username, password });
  return res.headers['set-cookie'].find((c) => c.startsWith('gym_sid=')).split(';')[0];
}
const as = (cookie) => ({
  get: (u) => request(app).get(u).set('Cookie', cookie),
  post: (u, b = {}) => request(app).post(u).set('Cookie', cookie).send(b),
  put: (u, b = {}) => request(app).put(u).set('Cookie', cookie).send(b),
  del: (u) => request(app).delete(u).set('Cookie', cookie).send({})
});
const wipe = () => query('TRUNCATE users, clients, subs, measurements, products, expenses, visits, txns, sales, audit, sessions CASCADE');
async function addAudit(action, detail, by, at) {
  await query('INSERT INTO audit (id, d, action, detail, created_at, by) VALUES ($1, $2, $3, $4, $5, $6)',
    [GYM.uid() + Math.random().toString(36).slice(2, 6), at.slice(0, 10), action, detail, at, by]);
}

describe.runIf(hasDb)('owner role: API', () => {
  let owner, owner2, admin, ownerId, adminId;
  beforeAll(async () => {
    await wipe();
    _resetForTests();
    const hash = await GYM.hashPassword(PW);
    const ins = (id, name, role) => query('INSERT INTO users (id, username, password, role, created_at) VALUES ($1, $2, $3, $4, $5)', [id, name, hash, role, '2026-01-01T00:00:00']);
    await ins('u_own1', 'Boss', 'owner'); await ins('u_adm1', 'manager', 'admin'); await ins('u_own2', 'chief', 'owner');
    ownerId = 'u_own1'; adminId = 'u_adm1';
    await run(null, () => reload());
    owner = as(await signIn('boss', PW)); owner2 = as(await signIn('chief', PW)); admin = as(await signIn('manager', PW));
  });
  afterAll(closePool);

  it('an owner passes the staff and admin routes, and sees himself as an owner', async () => {
    expect((await owner.get('/api/auth/me')).body.user.role).toBe('owner');
    expect((await owner.get('/api/dashboard')).status).toBe(200);
    expect((await owner.get('/api/members')).status).toBe(200);
    expect((await owner.get('/api/finance/summary')).status).not.toBe(403);
    expect((await owner.get('/api/audit')).status).toBe(200);
    expect((await owner.get('/api/admin/users')).status).toBe(200);
    expect((await owner.post('/api/admin/sample')).status).toBe(201);
    expect((await owner.del('/api/admin/sample')).status).toBe(200);
    expect((await owner.get('/api/faces')).status).toBe(200);
  });

  it('an admin never sees an owner in the users list', async () => {
    expect((await owner.get('/api/admin/users')).body.map((u) => u.username).sort()).toEqual(['Boss', 'chief', 'manager']);
    const list = (await admin.get('/api/admin/users')).body;
    expect(list.map((u) => u.username)).toEqual(['manager']);
    expect(JSON.stringify(list)).not.toMatch(/owner|boss|chief/i);
  });

  it('an admin gets "User not found." for owner accounts, the same as for a missing one', async () => {
    const missing = await admin.put('/api/admin/users/nope/role', { role: 'admin' });
    for (const res of [
      await admin.put(`/api/admin/users/${ownerId}/role`, { role: 'admin' }),
      await admin.post(`/api/admin/users/${ownerId}/password`, { password: 'hacked-pass' }),
      await admin.del(`/api/admin/users/${ownerId}`)
    ]) { expect(res.status).toBe(404); expect(res.body.error).toBe('User not found.'); }
    expect(missing.body.error).toBe('User not found.');
    expect((await query("SELECT role FROM users WHERE id = $1", [ownerId])).rows[0].role).toBe('owner');
    await signIn('boss', PW);   /* the old password still works */
  });

  it('an admin cannot hand out the owner role', async () => {
    expect((await admin.post('/api/admin/users', { username: 'sneaky', password: 'abcd1234', role: 'owner' })).body.error).toBe('Choose a valid role.');
    expect((await admin.put(`/api/admin/users/${adminId}/role`, { role: 'owner' })).body.error).toBe('Choose a valid role.');
    expect((await query("SELECT count(*)::int n FROM users WHERE role = 'owner'")).rows[0].n).toBe(2);
  });

  it('an owner can create an owner and manage other owners', async () => {
    const add = await owner.post('/api/admin/users', { username: 'third', password: 'abcd123456', role: 'owner' });
    expect(add.status).toBe(201);
    expect(add.body.role).toBe('owner');
    expect((await owner.put(`/api/admin/users/${add.body.id}/role`, { role: 'admin' })).status).toBe(200);
    expect((await owner.put(`/api/admin/users/${add.body.id}/role`, { role: 'owner' })).status).toBe(200);
    expect((await owner.post(`/api/admin/users/${add.body.id}/password`, { password: 'another-pass' })).status).toBe(200);
    expect((await owner.del(`/api/admin/users/${add.body.id}`)).status).toBe(200);
  });

  it('the last owner cannot be demoted or deleted', async () => {
    expect((await owner.del('/api/admin/users/u_own2')).status).toBe(200);   /* two owners: one may go */
    expect((await owner.put(`/api/admin/users/${ownerId}/role`, { role: 'admin' })).body.error).toBe('The last owner cannot be demoted.');
    expect((await owner.del(`/api/admin/users/${ownerId}`)).body.error).toBe('You cannot delete your own account.');
    expect((await query("SELECT count(*)::int n FROM users WHERE role = 'owner'")).rows[0].n).toBe(1);
    /* bring the second owner back for the next tests */
    expect((await owner.post('/api/admin/users', { username: 'chief', password: PW, role: 'owner' })).status).toBe(201);
    owner2 = as(await signIn('chief', PW));
  });

  describe('audit log', () => {
    const base = '2030-01-01T10:';
    beforeAll(async () => {
      await query('TRUNCATE audit');
      let i = 10;
      const add = (action, detail, by) => addAudit(action, detail, by, base + String(i++).padStart(2, '0') + ':00');
      await add('CHECK_IN', 'Ali', 'manager');                     /* visible */
      await add('CHECK_IN', 'Vali', 'Boss');                       /* by an owner: hidden */
      await add('LOGIN_FAILED', 'Username: boss', 'anonymous');    /* hidden */
      await add('LOGIN_FAILED', 'Username: CHIEF', 'anonymous');   /* hidden, case-insensitive */
      await add('LOGIN_FAILED', 'Username: nobody', 'anonymous'); /* visible */
      await add('LOGIN_FAILED', 'Username: manager', 'anonymous'); /* visible */
      await add('OWNER_PROMOTED', 'Boss', 'system');               /* hidden */
      await add('SHOP_SALE', 'Water boss', 'manager');             /* visible: only the first word of account rows counts */
      await run(null, () => reload());
    });
    it('an owner sees every row', async () => {
      const r = (await owner.get('/api/audit')).body;
      expect(r.total).toBe(8);
    });
    it('an admin does not see owner rows, owner login failures or the promotion', async () => {
      const r = (await admin.get('/api/audit')).body;
      expect(r.items.map((x) => x.detail).sort()).toEqual(['Ali', 'Username: manager', 'Username: nobody', 'Water boss']);
      expect(r.total).toBe(4);
    });
    it('search and pagination counts never leak hidden rows', async () => {
      const q = (await admin.get('/api/audit?q=boss')).body;
      expect(q.total).toBe(1);                       /* only "Water boss"; Boss's own rows and "Username: boss" are gone */
      expect(q.items[0].action).toBe('SHOP_SALE');
      expect((await admin.get('/api/audit?q=chief')).body.total).toBe(0);
      expect((await admin.get('/api/audit?q=owner_promoted')).body.total).toBe(0);
      expect((await owner.get('/api/audit?q=owner_promoted')).body.total).toBe(1);
      expect((await owner.get('/api/audit?q=chief')).body.total).toBe(1);
    });
    it('with more than one page, an admin\'s total and page count only count visible rows', async () => {
      let i = 0;
      for (let k = 0; k < 60; k++) await addAudit('CHECK_IN', 'Member ' + k, k % 2 ? 'Boss' : 'manager', '2031-01-01T10:' + String(Math.floor(i / 60)).padStart(2, '0') + ':' + String(i++ % 60).padStart(2, '0'));
      await run(null, () => reload());
      const a = (await admin.get('/api/audit')).body;
      const o = (await owner.get('/api/audit')).body;
      expect(o.total).toBe(68);
      expect(a.total).toBe(34);
      expect(a.pages).toBe(1);
      expect(o.pages).toBe(2);
      expect(a.items).toHaveLength(34);
      expect(a.items.every((x) => x.by !== 'Boss')).toBe(true);
    });
  });

  it('backup and restore are owner-only', async () => {
    expect((await admin.get('/api/admin/backup')).status).toBe(403);
    expect((await admin.get('/api/admin/backup')).body.error).toBe('Only an owner can do this.');
    expect((await admin.post('/api/admin/backup/restore', { text: '{}' })).status).toBe(403);
    const b = await owner.get('/api/admin/backup');
    expect(b.status).toBe(200);
    const text = b.text;
    expect(JSON.parse(text).tables.users.u_own1.role).toBe('owner');
    const r = await owner.post('/api/admin/backup/restore', { text });
    expect(r.body).toEqual({ ok: true, signedOut: true });
    const again = as(await signIn('boss', PW));
    expect((await again.get('/api/admin/users')).status).toBe(200);
  });

  it('an admin never sees an owner\'s name as the author of a sale; the owner and the admin\'s own name stay', async () => {
    owner = as(await signIn('boss', PW)); admin = as(await signIn('manager', PW));   /* the restore above signed everyone out */
    const p = (await owner.post('/api/shop/products', { name: 'Owner water', price: '3000', stock: '10' })).body.product.id;
    expect((await owner.post(`/api/shop/products/${p}/sales`, { qty: '1' })).status).toBe(201);
    expect((await admin.post(`/api/shop/products/${p}/sales`, { qty: '1' })).status).toBe(201);
    const byOf = async (who) => (await who.get('/api/shop')).body.sales.filter((s) => s.product === p).map((s) => s.by).sort();
    expect(await byOf(owner)).toEqual(['Boss', 'manager']);
    expect(await byOf(admin)).toEqual(['', 'manager']);
    const raw = (await query('SELECT by FROM sales WHERE product = $1 ORDER BY by', [p])).rows.map((r) => r.by);
    expect(raw).toEqual(['Boss', 'manager']);   /* only the answer is masked, never the record */
  });

  it('an unauthenticated caller gets 401, not 403', async () => {
    expect((await request(app).get('/api/admin/backup')).status).toBe(401);
  });
});

describe.runIf(hasDb)('owner account from the environment', () => {
  const owners = async () => (await query("SELECT username FROM users WHERE role = 'owner' ORDER BY username")).rows.map((r) => r.username);
  const roleOf = async (name) => (await query('SELECT role FROM users WHERE lower(username) = lower($1)', [name])).rows[0]?.role;
  const pwOk = async (name, pw) => GYM.verifyPassword(pw, (await query('SELECT password FROM users WHERE lower(username) = lower($1)', [name])).rows[0].password);
  const mk = async (id, name, role) => query('INSERT INTO users (id, username, password, role, created_at) VALUES ($1, $2, $3, $4, now())', [id, name, 'hash-keep', role]);
  const ENV = { ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'admin-pass-1', OWNER_USERNAME: 'Rustam', OWNER_PASSWORD: 'owner-pass-1' };
  afterAll(closePool);

  it('nothing set: no owner is made, and the admin stays an admin', async () => {
    await wipe();
    await ensureFirstAdmin({ random: false });
    expect(await applyEnvOwner({})).toBeNull();
    expect(await revertAutoOwner()).toEqual([]);
    expect(await owners()).toEqual([]);
    expect(await roleOf('admin')).toBe('admin');
  });

  it('OWNER_USERNAME + OWNER_PASSWORD create a separate owner account; the admin account stays an admin', async () => {
    await wipe();
    expect(await applyEnvAdmin(ENV)).toBe('created');
    expect(await applyEnvOwner(ENV)).toBe('created');
    expect(await owners()).toEqual(['Rustam']);
    expect(await roleOf('admin')).toBe('admin');
    expect(await pwOk('rustam', 'owner-pass-1')).toBe(true);
    expect(await pwOk('admin', 'admin-pass-1')).toBe(true);
  });

  it('on a restart the password is reset and the role kept; an existing account of that name becomes the owner', async () => {
    expect(await applyEnvOwner({ ...ENV, OWNER_PASSWORD: 'other-pass-2' })).toBe('reset');
    expect(await pwOk('rustam', 'other-pass-2')).toBe(true);
    await mk('u_bek', 'bek', 'admin');
    expect(await applyEnvOwner({ OWNER_USERNAME: 'BEK', OWNER_PASSWORD: 'bek-pass-12' })).toBe('reset');
    expect(await roleOf('bek')).toBe('owner');
  });

  it('is ignored without a valid username or with a short password', async () => {
    await wipe();
    expect(await applyEnvOwner({ OWNER_PASSWORD: 'long-enough-1' })).toBeNull();
    expect(await applyEnvOwner({ OWNER_USERNAME: 'x', OWNER_PASSWORD: 'long-enough-1' })).toBeNull();
    expect(await applyEnvOwner({ OWNER_USERNAME: 'rustam', OWNER_PASSWORD: 'short' })).toBeNull();
    expect(await owners()).toEqual([]);
  });

  it('the same name in ADMIN_USERNAME and OWNER_USERNAME: the account is the owner', async () => {
    await wipe();
    const env = { ...ENV, ADMIN_USERNAME: 'rustam' };
    expect(await applyEnvAdmin(env)).toBeNull();
    expect(await applyEnvOwner(env)).toBe('created');
    expect(await roleOf('rustam')).toBe('owner');
  });

  it('an admin account an earlier version made owner by itself goes back to admin once the real owner exists', async () => {
    await wipe();
    await mk('u_admin', 'admin', 'owner');
    await query("INSERT INTO audit (id, d, action, detail, created_at, by) VALUES ('a1', '2026-12-03', 'OWNER_PROMOTED', 'admin', '2026-12-03T10:00:00', 'system')");
    expect(await revertAutoOwner()).toEqual([]);              /* no other owner yet: kept, never ownerless */
    expect(await roleOf('admin')).toBe('owner');
    expect(await applyEnvOwner(ENV)).toBe('created');
    expect(await revertAutoOwner()).toEqual(['admin']);
    expect(await owners()).toEqual(['Rustam']);
    expect(await roleOf('admin')).toBe('admin');
    expect(await revertAutoOwner()).toEqual([]);              /* idempotent */
  });

  it('ADMIN_PASSWORD makes the admin account an admin again when the owner is set in the environment', async () => {
    await wipe();
    await mk('u_admin', 'admin', 'owner');
    expect(await applyEnvAdmin(ENV)).toBe('reset');
    expect(await roleOf('admin')).toBe('admin');
    await query("UPDATE users SET role = 'owner' WHERE username = 'admin'");
    expect(await applyEnvAdmin({ ADMIN_PASSWORD: 'admin-pass-1' })).toBe('reset');   /* no owner in the env: kept */
    expect(await roleOf('admin')).toBe('owner');
  });

  it("the owner's environment rows are hidden from admins; the owner sees them", async () => {
    await wipe();
    _resetForTests();
    await applyEnvAdmin(ENV); await applyEnvOwner(ENV); await applyEnvOwner(ENV);
    await run(null, () => reload());
    const ids = (await query('SELECT id, username FROM users')).rows.reduce((o, r) => ({ ...o, [r.username]: r.id }), {});
    /* through the API, as each of them would see it (the audit log is read from SQL, not from the core) */
    const hash = await GYM.hashPassword(PW);
    await query('UPDATE users SET password = $1', [hash]);
    await run(null, () => reload());
    const seen = async (name) => (await as(await signIn(name, PW)).get('/api/audit')).body.items.map((r) => r.detail);
    expect(await seen('Rustam')).toEqual(expect.arrayContaining(['admin (ADMIN_PASSWORD)', 'Rustam (OWNER_PASSWORD)']));
    expect(await seen('admin')).toEqual(['admin (ADMIN_PASSWORD)']);
  });
});
