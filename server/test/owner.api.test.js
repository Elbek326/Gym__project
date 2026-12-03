import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import GYM from '../../client/src/core/gym.js';
import { createApp } from '../src/app.js';
import { run, reload, _resetForTests } from '../src/core.js';
import { query, closePool } from '../src/db.js';
import { applyEnvAdmin, ensureFirstAdmin, ensureOwner } from '../src/seed.js';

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
    const add = await owner.post('/api/admin/users', { username: 'third', password: 'abcd1234', role: 'owner' });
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

describe.runIf(hasDb)('owner promotion at start', () => {
  const owners = async () => (await query("SELECT username FROM users WHERE role = 'owner' ORDER BY username")).rows.map((r) => r.username);
  const audits = async () => (await query("SELECT detail, by FROM audit WHERE action = 'OWNER_PROMOTED'")).rows;
  const mk = async (id, name, role) => query('INSERT INTO users (id, username, password, role, created_at) VALUES ($1, $2, $3, $4, now())', [id, name, 'hash-keep', role]);
  afterAll(closePool);

  it('does nothing on an empty database, and creates no account', async () => {
    await wipe();
    expect(await ensureOwner({})).toBeNull();
    expect((await query('SELECT count(*)::int n FROM users')).rows[0].n).toBe(0);
  });

  it('promotes "admin" by default, once, writing one audit row by "system" and keeping the password', async () => {
    await wipe();
    await mk('u_admin', 'admin', 'admin'); await mk('u2', 'other', 'admin');
    expect(await ensureOwner({})).toBe('admin');
    expect(await owners()).toEqual(['admin']);
    expect(await audits()).toEqual([{ detail: 'admin', by: 'system' }]);
    expect((await query("SELECT password FROM users WHERE id = 'u_admin'")).rows[0].password).toBe('hash-keep');
    expect(await ensureOwner({})).toBeNull();            /* idempotent */
    expect((await audits())).toHaveLength(1);
  });

  it('prefers OWNER_USERNAME, then ADMIN_USERNAME, case-insensitively', async () => {
    await wipe();
    await mk('u1', 'Bek', 'admin'); await mk('u2', 'Rustam', 'admin'); await mk('u3', 'admin', 'admin');
    expect(await ensureOwner({ OWNER_USERNAME: 'RUSTAM', ADMIN_USERNAME: 'bek' })).toBe('Rustam');
    await wipe();
    await mk('u1', 'Bek', 'admin'); await mk('u3', 'admin', 'admin');
    expect(await ensureOwner({ ADMIN_USERNAME: 'bek' })).toBe('Bek');
    expect(await owners()).toEqual(['Bek']);
  });

  it('does nothing when an owner exists already, or when the named account does not exist or is a member', async () => {
    await wipe();
    await mk('u1', 'admin', 'admin'); await mk('u2', 'chief', 'owner');
    expect(await ensureOwner({})).toBeNull();
    expect(await owners()).toEqual(['chief']);
    expect(await audits()).toEqual([]);
    await wipe();
    await mk('u1', 'someone', 'admin'); await mk('u3', 'admin', 'member');
    expect(await ensureOwner({})).toBeNull();
    expect(await ensureOwner({ OWNER_USERNAME: 'ghost' })).toBeNull();
    expect(await owners()).toEqual([]);
  });

  it('ADMIN_PASSWORD no longer demotes the owner back to admin', async () => {
    await wipe();
    await ensureFirstAdmin({ random: false });
    expect(await ensureOwner({})).toBe('admin');
    expect(await applyEnvAdmin({ ADMIN_PASSWORD: 'new-password-9' })).toBe('reset');
    expect(await owners()).toEqual(['admin']);
    expect(await GYM.verifyPassword('new-password-9', (await query("SELECT password FROM users WHERE id = 'u_admin'")).rows[0].password)).toBe(true);
  });

  it('a fresh deployment: ADMIN_PASSWORD creates the account, then it becomes the owner', async () => {
    await wipe();
    expect(await applyEnvAdmin({ ADMIN_USERNAME: 'bek', ADMIN_PASSWORD: 'long-enough-1' })).toBe('created');
    expect(await ensureOwner({ ADMIN_USERNAME: 'bek' })).toBe('bek');
    expect(await owners()).toEqual(['bek']);
  });

  it('the promotion and the ADMIN_PASSWORD rows are hidden from admins', async () => {
    await wipe();
    _resetForTests();
    await mk('u1', 'bek', 'admin'); await mk('u2', 'mgr', 'admin');
    await applyEnvAdmin({ ADMIN_USERNAME: 'bek', ADMIN_PASSWORD: 'long-enough-1' });
    await ensureOwner({ ADMIN_USERNAME: 'bek' });
    await run(null, () => reload());
    const seen = async (id) => run(id, (G) => G.listAudit().map((r) => r.action));
    expect(await seen('u1')).toEqual(expect.arrayContaining(['OWNER_PROMOTED', 'PASSWORD_RESET']));
    expect(await seen('u2')).toEqual([]);
  });
});
