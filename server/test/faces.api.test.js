import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import GYM from '../../client/src/core/gym.js';
import { run, reload, _resetForTests } from '../src/core.js';
import { ensureDefaultAdmin } from './helpers.js';
import { _resetFaceCache, _resetRate } from '../src/faceCache.js';
import { query, closePool } from '../src/db.js';

const hasDb = !!process.env.DATABASE_URL;
const app = createApp();
/* a reproducible unit-length vector per seed, like an SFace feature: two different seeds are about 1.4 apart (the duplicate limit is 0.45) */
const vec = (seed) => {
  let t = (seed + 1) * 0x9e3779b1 >>> 0;
  const rnd = () => { t = (t + 0x6d2b79f5) >>> 0; let x = Math.imul(t ^ (t >>> 15), t | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296 - 0.5; };
  const v = Array.from({ length: 128 }, rnd), n = Math.hypot(...v);
  return v.map((x) => x / n);
};

async function signIn(username, password) {
  const res = await request(app).post('/api/auth/login').send({ username, password });
  return res.headers['set-cookie'].find((c) => c.startsWith('gym_sid=')).split(';')[0];
}
const unit1 = (a, b) => { const v = a.map((x, i) => x + 0.8 * b[i]), n = Math.hypot(...v); return v.map((x) => x / n); };
const as = (cookie) => ({
  get: (u) => request(app).get(u).set('Cookie', cookie),
  post: (u, b = {}) => request(app).post(u).set('Cookie', cookie).send(b),
  put: (u, b = {}) => request(app).put(u).set('Cookie', cookie).send(b),
  del: (u) => request(app).delete(u).set('Cookie', cookie).send({})
});

describe.runIf(hasDb)('face check-in API', () => {
  let admin, owner, member, ali;
  beforeAll(async () => {
    await query('TRUNCATE users, clients, subs, measurements, products, expenses, visits, txns, sales, audit, sessions CASCADE');
    _resetForTests();
    await run(null, ensureDefaultAdmin);
    admin = as(await signIn('admin', 'admin123'));
    /* GET /api/faces (the old template download) is owner-only now: an owner account for it */
    const hash = await GYM.hashPassword('owner-pass-1');
    await query('INSERT INTO users (id, username, password, role, created_at) VALUES ($1, $2, $3, $4, $5)', ['u_own_f', 'faceboss', hash, 'owner', '2026-01-01T00:00:00']);
    await run(null, () => reload());
    owner = as(await signIn('faceboss', 'owner-pass-1'));
    ali = (await admin.post('/api/members', { name: 'Ali', login: 'ali', password: 'ali-pass' })).body.id;
    member = as(await signIn('ali', 'ali-pass'));
  });
  afterAll(closePool);

  it('refuses enrolment without consent or with bad data', async () => {
    expect((await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'sface', descriptors: Array.from({ length: 9 }, (_, i) => vec(i)) })).status).toBe(400);
    expect((await admin.put(`/api/members/${ali}/face`, { descriptors: [vec(1)] })).body.error)
      .toBe('The member must agree to face check-in first.');
    expect((await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'sface', descriptors: [] })).body.error).toBe('Take 1 to 8 face shots.');
    expect((await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'sface', descriptors: [vec(1).slice(1)] })).status).toBe(400);
    expect((await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'sface', descriptors: [[...vec(1).slice(1), 'x']] })).status).toBe(400);
    expect((await admin.put('/api/members/nope/face', { consent: true, model: 'sface', descriptors: [vec(1)] })).status).toBe(404);
  });

  it('requires the face engine tag: only sface is accepted', async () => {
    const ok = [vec(1)];
    expect((await admin.put(`/api/members/${ali}/face`, { consent: true, descriptors: ok })).status).toBe(400);
    expect((await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'faceapi', descriptors: ok })).status).toBe(400);
    expect((await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'SFACE', descriptors: ok })).status).toBe(400);
    expect((await query('SELECT count(*)::int n FROM faces')).rows[0].n).toBe(0);   /* nothing was stored */
  });

  it('enrols, reports status, lists for matching, replaces', async () => {
    const r = await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'sface', descriptors: [vec(1), vec(2), vec(3)] });
    expect(r.body).toEqual({ ok: true, shots: 3 });
    expect((await admin.get(`/api/members/${ali}/face`)).body).toMatchObject({ enrolled: true, shots: 3, model: 'sface' });
    const list = (await owner.get('/api/faces')).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: ali, name: 'Ali' });
    expect(list[0].descriptors[0]).toHaveLength(128);
    await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'sface', descriptors: [vec(9)] });
    expect((await admin.get(`/api/members/${ali}/face`)).body.shots).toBe(1);
    expect((await query("SELECT count(*)::int n FROM audit WHERE action = 'FACE_ENROLLED'")).rows[0].n).toBe(2);
  });

  describe('self-learning', () => {
    const near = (base, k) => base.map((x, i) => (i === 0 ? x + k : x));   /* shifts one number: distance |k|, far below the duplicate limit */
    const learn = (id, d) => admin.post(`/api/members/${id}/face/learn`, { descriptor: d });
    const stored = async (id) => (await query('SELECT descriptors, learned FROM faces WHERE client = $1', [id])).rows[0];
    const r6 = (v) => v.map((x) => Math.round(x * 1e6) / 1e6);
    const unit = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
    /* a view of the member: his enrolment shot blended with another direction, about 0.66 from the shot and far from everybody else */
    const view = (k) => unit(orig[k % 8].map((x, i) => x + 0.8 * vec(1000 + k)[i]));
    /* the "one a day" rule has its own tests: the others start from a fresh day */
    const newDay = () => query('UPDATE faces SET learned_at = NULL WHERE client = $1', [ali]);
    let orig;
    beforeAll(async () => {
      orig = [1, 2, 3, 4, 5, 6, 7, 8].map(vec);   /* 8 shots, so 12 learned ones fit under the cap of 20 */
      await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'sface', descriptors: orig });
    });

    it('is staff only and needs an enrolled face', async () => {
      expect((await member.post(`/api/members/${ali}/face/learn`, { descriptor: view(20) })).status).toBe(403);
      expect((await request(app).post(`/api/members/${ali}/face/learn`).send({ descriptor: view(20) })).status).toBe(401);
      const bob = (await admin.post('/api/members', { name: 'Bob' })).body.id;
      expect((await learn(bob, view(20))).status).toBe(404);
      expect((await learn('nope', view(20))).status).toBe(404);
      expect((await learn(ali, view(20).slice(1))).status).toBe(400);
    });

    it('adds a new view, keeps the enrolment shots, lists both for matching and writes FACE_LEARNED', async () => {
      const r = await learn(ali, view(20));
      expect(r.body).toMatchObject({ ok: true, added: true, learned: 1 });
      const row = await stored(ali);
      expect(row.descriptors).toHaveLength(8); expect(row.learned).toHaveLength(1);
      expect(row.descriptors[0]).toEqual(r6(orig[0]));
      expect((await owner.get('/api/faces')).body.find((f) => f.id === ali).descriptors).toHaveLength(9);
      expect((await admin.get(`/api/members/${ali}/face`)).body).toMatchObject({ shots: 8, learned: 1 });
      expect((await query("SELECT detail FROM audit WHERE action = 'FACE_LEARNED'")).rows).toEqual([{ detail: 'Ali' }]);
    });

    it('accepts at most one view per member per 24 hours (daily)', async () => {
      expect((await learn(ali, view(21))).body).toMatchObject({ added: false, reason: 'daily', learned: 1 });
      expect((await stored(ali)).learned).toHaveLength(1);
      await query("UPDATE faces SET learned_at = now() - interval '25 hours' WHERE client = $1", [ali]);
      expect((await learn(ali, view(21))).body).toMatchObject({ added: true, learned: 2 });
      expect((await query("SELECT count(*)::int n FROM audit WHERE action = 'FACE_LEARNED'")).rows[0].n).toBe(2);
    });

    it('refuses a view that is too far from every enrolment shot (far), and one that matches another member as well (ambiguous)', async () => {
      await newDay();
      expect((await learn(ali, vec(500))).body).toMatchObject({ added: false, reason: 'far' });   /* a stranger: about 1.4 from everything */
      /* the nearest enrolment shot is exactly 0.9 away: allowed; just over: far */
      const at = (dist) => { const o = orig[0], r = vec(700); const w = Math.tan(2 * Math.asin(dist / 2)); return unit(o.map((x, i) => x + w * r[i])); };
      expect((await learn(ali, at(0.95))).body).toMatchObject({ added: false, reason: 'far' });
      const bob = (await admin.post('/api/members', { name: 'Bob' })).body.id;
      const v = view(30);
      await admin.put(`/api/members/${bob}/face`, { consent: true, model: 'sface', descriptors: [near(v, 0.05)] });   /* Bob looks like this view */
      expect((await learn(ali, v)).body).toMatchObject({ added: false, reason: 'ambiguous' });
      /* Bob a little closer than Ali's own shot is still ambiguous; with nobody like it among the others the view is accepted */
      await admin.put(`/api/members/${bob}/face`, { consent: true, model: 'sface', descriptors: [unit(v.map((x, i) => x + 0.7 * vec(31)[i]))] });
      expect((await learn(ali, v)).body).toMatchObject({ added: false, reason: 'ambiguous' });
      await admin.put(`/api/members/${bob}/face`, { consent: true, model: 'sface', descriptors: [vec(31)] });
      expect((await learn(ali, v)).body.added).toBe(true);
      await admin.del(`/api/members/${bob}/face`);
      expect((await stored(ali)).learned).toHaveLength(3);
    });

    it('skips a near-duplicate of a learned or an enrolled view', async () => {
      await newDay();
      expect((await learn(ali, near(view(20), 0.05))).body).toMatchObject({ added: false, reason: 'duplicate', learned: 3 });
      expect((await learn(ali, near(orig[3], 0.05))).body).toMatchObject({ added: false, reason: 'duplicate', learned: 3 });
      expect((await stored(ali)).learned).toHaveLength(3);
    });

    it('stops at 20 views in total and then replaces the oldest learned one, never an enrolment shot', async () => {
      await query("UPDATE faces SET learned = '[]' WHERE client = $1", [ali]);
      expect((await newDay(), await learn(ali, view(40))).body.added).toBe(true);
      const first = (await stored(ali)).learned[0];
      for (let i = 41; i < 51; i++) { await newDay(); expect((await learn(ali, view(i))).body.added).toBe(true); }
      let row = await stored(ali);
      expect(row.descriptors).toHaveLength(8); expect(row.learned).toHaveLength(11);
      await newDay(); expect((await learn(ali, view(51))).body.added).toBe(true);
      row = await stored(ali);
      expect(row.descriptors).toHaveLength(8); expect(row.learned).toHaveLength(12);   /* 8 + 12 = 20 */
      expect(row.learned[0]).toEqual(first);
      const secondOldest = row.learned[1];
      const fresh = view(99);
      await newDay();
      expect((await learn(ali, fresh)).body).toMatchObject({ added: true, learned: 12 });
      row = await stored(ali);
      expect(row.learned).toHaveLength(12);
      expect(row.learned.some((d) => JSON.stringify(d) === JSON.stringify(first))).toBe(false);   /* the oldest is gone */
      expect(row.learned[0]).toEqual(secondOldest);
      expect(row.learned[11]).toEqual(r6(fresh));
      expect(row.descriptors).toEqual(orig.map(r6));
      expect((await owner.get('/api/faces')).body.find((f) => f.id === ali).descriptors).toHaveLength(20);
    });

    it('DELETE .../face/learned forgets the learned views, keeps the enrolment, and is staff only', async () => {
      expect((await member.del(`/api/members/${ali}/face/learned`)).status).toBe(403);
      expect((await request(app).delete(`/api/members/${ali}/face/learned`).send({})).status).toBe(401);
      expect((await admin.del('/api/members/nope/face/learned')).status).toBe(404);
      expect((await admin.del(`/api/members/${ali}/face/learned`)).body).toEqual({ ok: true, removed: 12 });
      const row = await stored(ali);
      expect(row.learned).toEqual([]); expect(row.descriptors).toEqual(orig.map(r6));
      expect((await admin.del(`/api/members/${ali}/face/learned`)).body).toEqual({ ok: true, removed: 0 });
    });

    it('a new enrolment starts the learned views over', async () => {
      await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'sface', descriptors: [vec(9)] });
      expect((await stored(ali)).learned).toEqual([]);
    });
  });

  describe('GET /api/faces?since= (only what changed)', () => {
    const iso = (d) => new Date(d).toISOString();
    let bob;
    beforeAll(async () => {
      bob = (await admin.post('/api/members', { name: 'Bob' })).body.id;
      await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'sface', descriptors: [vec(1)] });
    });
    it('without a query it is still the plain array', async () => {
      expect(Array.isArray((await owner.get('/api/faces')).body)).toBe(true);
    });
    it('returns now, the changed rows, and every enrolled id', async () => {
      const r = (await owner.get('/api/faces?since=1970-01-01T00:00:00Z')).body;
      expect(Object.keys(r).sort()).toEqual(['ids', 'names', 'now', 'rows']);
      expect(r.ids).toEqual([ali]); expect(r.rows.map((x) => x.id)).toEqual([ali]); expect(r.names).toEqual({ [ali]: 'Ali' });
      expect(r.rows[0].descriptors).toHaveLength(1); expect(new Date(r.now).toISOString()).toBe(r.now);
      /* nothing changed after `now`: no rows, but the ids are still all there */
      const again = (await owner.get('/api/faces?since=' + encodeURIComponent(iso(Date.now() + 60000)))).body;
      expect(again.rows).toEqual([]); expect(again.ids).toEqual([ali]);
    });
    it('enrolling, learning and deleting move the cursor', async () => {
      await query("UPDATE faces SET updated_at = '2000-01-01' WHERE client = $1", [ali]);
      const t0 = (await owner.get('/api/faces?since=1970-01-01T00:00:00Z')).body.now;   /* 5 s before the server's clock, on purpose */
      await admin.put(`/api/members/${bob}/face`, { consent: true, model: 'sface', descriptors: [vec(77)] });
      let r = (await owner.get('/api/faces?since=' + encodeURIComponent(t0))).body;
      expect(r.rows.map((x) => x.id)).toEqual([bob]); expect(r.ids.sort()).toEqual([ali, bob].sort());
      await admin.del(`/api/members/${bob}/face`);
      r = (await owner.get('/api/faces?since=' + encodeURIComponent(iso(Date.now() + 1000)))).body;
      expect(r.ids).toEqual([ali]);   /* gone from the list, so the client drops him */
      /* learning (and clearing) set updated_at too */
      await query("UPDATE faces SET updated_at = '2000-01-01', learned_at = NULL WHERE client = $1", [ali]);
      const before = iso(Date.now() - 1000);
      const d = unit1(vec(1), vec(2));
      expect((await admin.post(`/api/members/${ali}/face/learn`, { descriptor: d })).body.added).toBe(true);
      expect((await owner.get('/api/faces?since=' + encodeURIComponent(before))).body.rows[0].descriptors).toHaveLength(2);
      await query("UPDATE faces SET updated_at = '2000-01-01' WHERE client = $1", [ali]);
      await admin.del(`/api/members/${ali}/face/learned`);
      expect((await owner.get('/api/faces?since=' + encodeURIComponent(before))).body.rows[0].descriptors).toHaveLength(1);
    });
    it('only the current engine, staff only, and a bad time is a 400', async () => {
      await query("UPDATE faces SET model = 'faceapi' WHERE client = $1", [ali]);
      const r = (await owner.get('/api/faces?since=1970-01-01T00:00:00Z')).body;
      expect(r.rows).toEqual([]); expect(r.ids).toEqual([]);
      await query("UPDATE faces SET model = 'sface' WHERE client = $1", [ali]);
      expect((await owner.get('/api/faces?since=yesterday')).status).toBe(400);
      expect((await member.get('/api/faces?since=1970-01-01T00:00:00Z')).status).toBe(403);
    });
  });

  describe('old-engine records (model faceapi)', () => {
    beforeAll(async () => {
      await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'sface', descriptors: [vec(1), vec(2)] });
      await query("UPDATE faces SET model = 'faceapi' WHERE client = $1", [ali]);   /* what migration 006 does to the rows that existed before */
    });

    it('are never offered for matching', async () => {
      expect((await owner.get('/api/faces')).body).toEqual([]);
    });

    it('still show up in the profile status, tagged with their model', async () => {
      expect((await admin.get(`/api/members/${ali}/face`)).body).toMatchObject({ enrolled: true, shots: 2, model: 'faceapi' });
    });

    it('refuse self-learning with 409 and change nothing', async () => {
      const r = await admin.post(`/api/members/${ali}/face/learn`, { descriptor: vec(20) });
      expect(r.status).toBe(409);
      expect(r.body.error).toBe('This face was saved with an old version. Enrol the face again.');
      expect((await query('SELECT learned FROM faces WHERE client = $1', [ali])).rows[0].learned).toEqual([]);
    });

    it('come back to matching after a new enrolment', async () => {
      await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'sface', descriptors: [vec(3)] });
      expect((await admin.get(`/api/members/${ali}/face`)).body).toMatchObject({ model: 'sface', shots: 1 });
      expect((await owner.get('/api/faces')).body.map((f) => f.id)).toEqual([ali]);
      expect((await admin.post(`/api/members/${ali}/face/learn`, { descriptor: unit1(vec(3), vec(20)) })).body.added).toBe(true);
    });

    it('a row inserted without a model (the state before the migration) defaults to faceapi', async () => {
      await query("DELETE FROM faces WHERE client = $1", [ali]);
      await query("INSERT INTO faces (client, descriptors, consent_at) VALUES ($1, '[]', now())", [ali]);
      expect((await admin.get(`/api/members/${ali}/face`)).body.model).toBe('faceapi');
      expect((await owner.get('/api/faces')).body).toEqual([]);
    });
  });

  it('members and anonymous users get nothing', async () => {
    expect((await member.get('/api/faces')).status).toBe(403);
    expect((await admin.get('/api/faces')).status).toBe(403);   /* deprecated download: owner only */
    expect((await admin.get('/api/faces?since=1970-01-01T00:00:00Z')).status).toBe(403);
    expect((await member.put(`/api/members/${ali}/face`, { consent: true, model: 'sface', descriptors: [vec(1)] })).status).toBe(403);
    expect((await request(app).get('/api/faces')).status).toBe(401);
  });

  /* ===== POST /api/faces/match: the templates stay on the server ===== */
  describe('POST /api/faces/match (server-side matching)', () => {
    const match = (d) => admin.post('/api/faces/match', { descriptor: d });
    const mix = (a, b) => { const v = a.map((x, i) => x + b[i]), n = Math.hypot(...v); return v.map((x) => x / n); };
    let bob, carol;
    beforeAll(async () => {
      await query('DELETE FROM faces');
      _resetFaceCache();
      bob = (await admin.post('/api/members', { name: 'Bob' })).body.id;
      carol = (await admin.post('/api/members', { name: 'Carol' })).body.id;
      await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'sface', descriptors: [vec(11), vec(12), vec(13)] });
      await admin.put(`/api/members/${bob}/face`, { consent: true, model: 'sface', descriptors: [vec(21), vec(22)] });
    });
    beforeEach(() => _resetRate());

    it('names the member when the face is close and clearly ahead of the others', async () => {
      const r = await match(vec(11));
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ id: ali, name: 'Ali', reason: 'ok' });
      expect(r.body.distance).toBeLessThan(0.01);
      expect(r.body.margin).toBeGreaterThan(1);
      expect(Object.keys(r.body).sort()).toEqual(['distance', 'id', 'margin', 'name', 'reason']);   /* nothing about anybody else */
      expect((await match(vec(21))).body).toMatchObject({ id: bob, name: 'Bob', reason: 'ok' });
    });

    it('uses the mean of the enrolment shots too (a face between the shots still matches)', async () => {
      const m = vec(11).map((x, i) => x + vec(12)[i] + vec(13)[i]), n = Math.hypot(...m);
      expect((await match(m.map((x) => x / n))).body).toMatchObject({ id: ali, reason: 'ok' });
    });

    it('does not match a stranger: id and name are null, the reason is far', async () => {
      const r = await match(vec(99));
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ id: null, name: null, reason: 'far' });
      expect(r.body.distance).toBeGreaterThan(1.1);
    });

    it('does not guess between two look-alikes (close-call)', async () => {
      const r = await match(mix(vec(11), vec(21)));
      expect(r.body).toMatchObject({ id: null, name: null, reason: 'close-call' });
      expect(r.body.margin).toBeLessThan(0.1);
    });

    it('says reason none when nobody is enrolled (distance and margin are null, not Infinity)', async () => {
      await query('DELETE FROM faces'); _resetFaceCache();
      const r = await match(vec(11));
      expect(r.body).toEqual({ id: null, name: null, distance: null, margin: null, reason: 'none' });
      await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'sface', descriptors: [vec(11), vec(12), vec(13)] });
      await admin.put(`/api/members/${bob}/face`, { consent: true, model: 'sface', descriptors: [vec(21), vec(22)] });
    });

    it('is staff only', async () => {
      expect((await request(app).post('/api/faces/match').send({ descriptor: vec(11) })).status).toBe(401);
      expect((await member.post('/api/faces/match', { descriptor: vec(11) })).status).toBe(403);
    });

    it('refuses a descriptor that is not 128 finite numbers of unit length', async () => {
      const bad = [undefined, null, 'x', [], vec(11).slice(1), [...vec(11), 0], vec(11).map((x) => x * 2), vec(11).map(() => 0),
        vec(11).map((x, i) => (i === 0 ? 'a' : x)), vec(11).map((x, i) => (i === 0 ? null : x)), vec(11).map((x) => x * 1.06)];
      for (const d of bad) { _resetRate(); expect((await match(d)).status).toBe(400); }   /* 13 calls: keep under the 10/s limit */
      _resetRate();
      expect((await admin.post('/api/faces/match', {})).status).toBe(400);
      expect((await match(vec(11).map((x) => x * 1.04))).status).toBe(200);   /* inside the +-0.05 */
      expect((await match(vec(11).map((x) => x * 0.96))).status).toBe(200);
    });

    it('limits one session to 10 a second (429 with Retry-After), and other sessions are not affected', async () => {
      const rs = await Promise.all(Array.from({ length: 14 }, () => match(vec(11))));
      const codes = rs.map((r) => r.status);
      expect(codes.filter((c) => c === 200).length).toBe(10);
      expect(codes.filter((c) => c === 429).length).toBe(4);
      expect(rs.find((r) => r.status === 429).headers['retry-after']).toBe('1');
      const other = as(await signIn('admin', 'admin123'));   /* a second login = a second session */
      expect((await other.post('/api/faces/match', { descriptor: vec(11) })).status).toBe(200);
    });

    it('sees an enrolment at once (the cache is refreshed by the write), and a deletion too', async () => {
      expect((await match(vec(31))).body.id).toBe(null);   /* loads the cache without Carol */
      await admin.put(`/api/members/${carol}/face`, { consent: true, model: 'sface', descriptors: [vec(31)] });
      expect((await match(vec(31))).body).toMatchObject({ id: carol, name: 'Carol' });
      await admin.put(`/api/members/${carol}/face`, { consent: true, model: 'sface', descriptors: [vec(32)] });   /* replaced */
      expect((await match(vec(31))).body.id).toBe(null);
      expect((await match(vec(32))).body.id).toBe(carol);
      await admin.del(`/api/members/${carol}/face`);
      expect((await match(vec(32))).body.id).toBe(null);
    });

    it('matches a learned view, and forgets it when the learned views are cleared', async () => {
      const probe = (() => { const v = vec(11).map((x, i) => x + 2.5 * vec(1500)[i]), n = Math.hypot(...v); return v.map((x) => x / n); })();   /* ~1.12 from the shot: too far on its own */
      expect((await match(probe)).body).toMatchObject({ id: null, reason: 'far' });
      await query('UPDATE faces SET learned = $2, updated_at = now() WHERE client = $1', [ali, JSON.stringify([probe])]);
      _resetFaceCache();
      expect((await match(probe)).body).toMatchObject({ id: ali, name: 'Ali', reason: 'ok' });
      expect((await admin.del(`/api/members/${ali}/face/learned`)).body.removed).toBe(1);   /* the route refreshes the cache itself */
      expect((await match(probe)).body).toMatchObject({ id: null, reason: 'far' });
    });

    it('picks up changes made behind its back within a few seconds (a restore, a hand edit)', async () => {
      await match(vec(11));   /* cache loaded */
      await query("DELETE FROM faces WHERE client = $1", [bob]);   /* no invalidateFaces() call: only the periodic stamp check can notice */
      await new Promise((r) => setTimeout(r, 5200));
      expect((await match(vec(21))).body.id).toBe(null);
    }, 15000);
  });

  it('does not block other /api routes for members', async () => {
    expect((await member.get('/api/rankings')).status).toBe(200);
    expect((await request(app).get('/api/health')).status).toBe(200);
  });

  it('face data is not in the backup file', async () => {
    const b = await admin.get('/api/admin/backup');
    expect(b.text).not.toMatch(/descriptors/);
  });

  it('deletes on request, and together with the member', async () => {
    expect((await admin.del(`/api/members/${ali}/face`)).body).toEqual({ ok: true, deleted: true });
    expect((await admin.get(`/api/members/${ali}/face`)).body).toEqual({ enrolled: false });
    await admin.put(`/api/members/${ali}/face`, { consent: true, model: 'sface', descriptors: [vec(1)] });
    await admin.del('/api/members/' + ali);
    expect((await query('SELECT count(*)::int n FROM faces')).rows[0].n).toBe(0);
  });
});
