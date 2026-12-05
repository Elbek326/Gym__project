import { query } from './db.js';
import { matchFace, prepareMembers } from '../../client/src/face/match.js';

/* ===== server-side face matching: the enrolled templates never leave the server =====
   The reception browser sends ONE live descriptor (POST /api/faces/match) and gets back who it is, instead of downloading every
   member's templates. The templates (enrolment shots + learned views, model 'sface') sit in memory here, with the mean of the
   shots precomputed (prepareMembers), and are matched with the same pure functions the browser used (client/src/face/match.js),
   so THRESHOLD, MARGIN and the "best of shots, mean and learned views" rule are unchanged.

   Freshness, from cheapest to most thorough:
     invalidateFaces()  called by every route that writes faces (enrol, learn, clear learned, delete): the next match reloads;
     every STAMP_MS     one tiny query (row count + newest updated_at) catches changes nobody announced: a backup restore, a
                        deleted member (cascade), a row edited by hand;
     every FULL_MS      a full reload anyway, which also picks up renamed members (a rename does not touch the faces table). */
const MODEL = 'sface';
const STAMP_MS = 5000;
const FULL_MS = 60000;

let cache = null;      /* { members, names, gen, stamp, loadedAt, checkedAt } */
let gen = 0;           /* bumped by invalidateFaces(); a cache built under an older number is stale */
let pending = null;    /* the load in flight, shared by concurrent requests */

export function invalidateFaces() { gen++; }
export function _resetFaceCache() { cache = null; pending = null; gen++; }

async function stamp() {
  const r = await query('SELECT count(*)::int AS n, max(updated_at)::text AS t FROM faces WHERE model = $1', [MODEL]);
  return r.rows[0].n + '|' + r.rows[0].t;
}

async function load(g, now) {
  const st = await stamp();   /* read first: a write between the two queries makes the next stamp differ and reloads once more */
  const r = await query(`SELECT c.id, c.name, f.descriptors || f.learned AS descriptors
                           FROM faces f JOIN clients c ON c.id = f.client WHERE f.model = $1`, [MODEL]);
  const names = new Map(r.rows.map((x) => [x.id, x.name]));
  cache = { members: prepareMembers(r.rows), names, gen: g, stamp: st, loadedAt: now, checkedAt: now };
  return cache;
}

async function current() {
  const now = Date.now(), g = gen;
  if (cache && cache.gen === g && now - cache.checkedAt < STAMP_MS) return cache;
  if (pending) return pending;
  pending = (async () => {
    try {
      if (cache && cache.gen === g && now - cache.loadedAt < FULL_MS && (await stamp()) === cache.stamp) { cache.checkedAt = now; return cache; }
      return await load(g, now);
    } finally { pending = null; }
  })();
  return pending;
}

const fin = (x) => (Number.isFinite(x) ? x : null);

/* { id, name, distance, margin, reason }: id and name are null unless the face is accepted (reason 'ok'). distance and margin
   are numbers, or null when there is nothing to compare (reason 'none') or no runner-up (margin). Nothing else about the
   other members is returned. */
export async function matchDescriptor(descriptor) {
  const c = await current();
  const m = matchFace(descriptor, c.members);
  return { id: m.id, name: m.id ? c.names.get(m.id) || null : null, distance: fin(m.distance), margin: fin(m.margin), reason: m.reason };
}

/* ----- per-session rate limit: a screen sends about 3 a second; this stops a runaway loop or a stolen cookie from scanning ----- */
const RATE_MAX = 10, RATE_MS = 1000;
const hits = new Map();   /* key -> { start, n } */
export function rateOk(key, now = Date.now()) {
  let h = hits.get(key);
  if (!h || now - h.start >= RATE_MS) {
    h = { start: now, n: 0 }; hits.set(key, h);
    if (hits.size > 500) for (const [k, v] of hits) if (now - v.start >= RATE_MS) hits.delete(k);
  }
  return ++h.n <= RATE_MAX;
}
export function _resetRate() { hits.clear(); }

/* 128 finite numbers of (nearly) unit length: what the engine produces. Anything else is a bug or an attempt to probe. */
export function validDescriptor(v) {
  if (!Array.isArray(v) || v.length !== 128) return false;
  let s = 0;
  for (const x of v) { if (typeof x !== 'number' || !Number.isFinite(x)) return false; s += x * x; }
  return Math.abs(Math.sqrt(s) - 1) <= 0.05;
}
