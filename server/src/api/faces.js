import { Router } from 'express';
import GYM from '../../../client/src/core/gym.js';
import { query, tx } from '../db.js';
import { distance } from '../../../client/src/face/match.js';
import { audit } from '../audit.js';
import { requireOwner, requireStaff } from '../auth/middleware.js';
import { invalidateFaces, matchDescriptor, rateOk, validDescriptor } from '../faceCache.js';
import { HttpError, checkIdParam } from '../http.js';

/* face check-in data. Matching happens HERE (POST /faces/match, see faceCache.js): the server keeps descriptors (no images)
   and they never leave it, the reception browser sends one live descriptor and gets a name back. Check-in itself uses the normal POST /members/:id/checkin,
   so every check-in rule (plan, frozen, once a day, training days) still applies. */
export const facesRouter = checkIdParam(Router());
/* staff only, set per route: this router is mounted at /api, so a router-wide guard would also block other /api paths */

const SIZE = 128, MAX_SHOTS = 8;
const MODEL = 'sface';    /* the only face engine whose descriptors are matched (OpenCV SFace, unit length); older records are 'faceapi' */
const MAX_TOTAL = 20;     /* enrolment shots + learned ones per member */
const LEARN_MAX_DIST = 0.9;    /* a learned view must be this close to one of the member's ENROLMENT shots */
const LEARN_MARGIN = 0.15;     /* ...and this much closer to them than to any other member's enrolment shots */
const LEARN_EVERY_HOURS = 24;  /* at most one accepted learned view per member per day */
const DUPLICATE = 0.45;   /* a learned descriptor closer than this to a stored one (euclidean on unit vectors, cos 0.9) adds nothing */

function checkOne(v) {
  if (!Array.isArray(v) || v.length !== SIZE || !v.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 2)) {
    throw new HttpError(400, 'The face data is not valid. Try again.');
  }
  return v.map((x) => Math.round(x * 1e6) / 1e6);
}

/* 1 to 8 arrays of 128 finite numbers each; anything else is refused */
function checkDescriptors(d) {
  if (!Array.isArray(d) || d.length < 1 || d.length > MAX_SHOTS) throw new HttpError(400, 'Take 1 to 8 face shots.');
  return d.map(checkOne);
}

/* the smallest distance from `d` to any of the stored descriptors */
function minDistance(list, d) { return list.reduce((m, x) => Math.min(m, distance(x, d)), Infinity); }

async function member(id) {
  const r = await query('SELECT id, name FROM clients WHERE id = $1', [id]);
  if (!r.rowCount) throw new HttpError(404, 'Member not found.');
  return r.rows[0];
}

/* all members enrolled with the current engine, for matching at the reception screen (old-engine records are never compared).
   Without a query: the whole list (an array), as before.
   ?since=<ISO time>: { now, rows, ids } for a client that already holds a copy: `rows` are only the members whose face
   record changed since then (enrolled, replaced, learned or cleared), `ids` is everybody enrolled right now (so the client
   can drop who is gone), `names` maps each id to the member's current name (a rename does not change the face record).
   `now` is the time to send as the next `since`; it is 5 seconds early on purpose, so a save that was still in flight when
   this answer was read is delivered again next time (the client replaces rows by id, so a repeat is harmless).
   DEPRECATED: the client no longer downloads templates (it uses POST /faces/match). Kept for one more version for old tabs,
   and now OWNER ONLY, so an admin session cannot copy every member's face template. Remove it next version. */
const SINCE_OVERLAP_S = 5;
facesRouter.get('/faces', requireOwner, async (req, res) => {
  /* no photo: the reception matcher uses only id, name and descriptors (client/src/face/watcher.js), and every photo added ~40 KB to this list */
  const cols = `c.id, c.name, f.descriptors || f.learned AS descriptors`;
  if (req.query.since === undefined) {
    const r = await query(`SELECT ${cols} FROM faces f JOIN clients c ON c.id = f.client WHERE f.model = $1 ORDER BY c.name`, [MODEL]);
    return res.json(r.rows);
  }
  const since = new Date(String(req.query.since));
  if (Number.isNaN(since.getTime())) throw new HttpError(400, 'since must be an ISO time.');
  const [now, rows, all] = await Promise.all([
    query(`SELECT to_char((now() - make_interval(secs => $1)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS t`, [SINCE_OVERLAP_S]),
    query(`SELECT ${cols} FROM faces f JOIN clients c ON c.id = f.client WHERE f.model = $1 AND f.updated_at > $2 ORDER BY c.name`, [MODEL, since]),
    query(`SELECT c.id, c.name FROM faces f JOIN clients c ON c.id = f.client WHERE f.model = $1 ORDER BY c.name`, [MODEL])
  ]);
  res.json({ now: now.rows[0].t, rows: rows.rows, ids: all.rows.map((x) => x.id), names: Object.fromEntries(all.rows.map((x) => [x.id, x.name])) });
});

/* who is this face? { descriptor: [128 numbers, unit length +-0.05] } -> { id, name, distance, margin, reason }.
   Same rules as the browser used to apply (client/src/face/match.js): the best distance over a member's shots, their mean and
   their learned views must be under THRESHOLD and clearly ahead of the runner-up (MARGIN); id and name are null otherwise.
   Check-in itself is still POST /members/:id/checkin, so every check-in rule still applies. At most 10 a second per session. */
facesRouter.post('/faces/match', requireStaff, async (req, res) => {
  if (!rateOk(req.sessionToken || req.user.id)) {
    res.setHeader('Retry-After', '1');
    throw new HttpError(429, 'Too many face checks. Wait a moment.');
  }
  const d = (req.body || {}).descriptor;
  if (!validDescriptor(d)) throw new HttpError(400, 'The face data is not valid. Try again.');
  res.json(await matchDescriptor(d));
});

facesRouter.get('/members/:id/face', requireStaff, async (req, res) => {
  await member(req.params.id);
  const r = await query('SELECT jsonb_array_length(descriptors) AS shots, jsonb_array_length(learned) AS learned, consent_at, model FROM faces WHERE client = $1', [req.params.id]);
  res.json(r.rowCount ? { enrolled: true, shots: r.rows[0].shots, learned: r.rows[0].learned, consent_at: r.rows[0].consent_at, model: r.rows[0].model } : { enrolled: false });
});

/* enrol or replace: { descriptors: [[128]...], consent: true, model: 'sface' } */
facesRouter.put('/members/:id/face', requireStaff, async (req, res) => {
  const b = req.body || {};
  if (b.consent !== true) throw new HttpError(400, 'The member must agree to face check-in first.');
  if (b.model !== MODEL) throw new HttpError(400, 'The face data comes from an old version. Reload the page and try again.');
  const c = await member(req.params.id);
  const d = checkDescriptors(b.descriptors);
  await query(`INSERT INTO faces (client, descriptors, learned, consent_at, created_by, model) VALUES ($1, $2, '[]', $3, $4, $5)
               ON CONFLICT (client) DO UPDATE SET descriptors = EXCLUDED.descriptors, learned = '[]', learned_at = NULL, consent_at = EXCLUDED.consent_at,
                 created_by = EXCLUDED.created_by, model = EXCLUDED.model, updated_at = now()`,
    [c.id, JSON.stringify(d), GYM.now().iso, req.user.username, MODEL]);
  invalidateFaces();
  await audit('FACE_ENROLLED', c.name, req.user.id);
  res.json({ ok: true, shots: d.length });
});

/* self-learning: a confident live check-in adds its (smoothed) descriptor as one more view of the member.
   { descriptor: [128] }. Enrolment shots are never touched; learned ones fill the room left under MAX_TOTAL and,
   when it is full, the oldest learned one is replaced. Needs an existing face record (which only exists with consent)
   made by the current engine: a record from the old engine answers 409 until the member is enrolled again.
   The server decides, whatever the browser claims (a wrong or hostile view would otherwise slowly teach the system a
   different face). Answer { added: false, reason } with:
     daily      a view was already accepted for this member in the last 24 hours;
     far        farther than 0.9 from every ENROLMENT shot of the member;
     ambiguous  not at least 0.15 closer to this member's enrolment shots than to those of any other enrolled member;
     duplicate  nearly the same as a stored view;  full  no room (enrolment shots fill all 20). */
facesRouter.post('/members/:id/face/learn', requireStaff, async (req, res) => {
  const d = checkOne((req.body || {}).descriptor);
  const c = await member(req.params.id);
  const out = await tx(async (db) => {
    const r = await db.query(`SELECT descriptors, learned, model, learned_at > now() - make_interval(hours => $2) AS recent
                                FROM faces WHERE client = $1 FOR UPDATE`, [c.id, LEARN_EVERY_HOURS]);
    if (!r.rowCount) throw new HttpError(404, 'This member has no face enrolled.');
    if (r.rows[0].model !== MODEL) throw new HttpError(409, 'This face was saved with an old version. Enrol the face again.');
    const orig = r.rows[0].descriptors, learned = r.rows[0].learned;
    const no = (reason) => ({ added: false, reason, learned });
    if (r.rows[0].recent) return no('daily');
    const own = minDistance(orig, d);
    if (own > LEARN_MAX_DIST) return no('far');
    const others = await db.query('SELECT descriptors FROM faces WHERE model = $1 AND client <> $2', [MODEL, c.id]);
    let nearest = Infinity;
    for (const o of others.rows) nearest = Math.min(nearest, minDistance(o.descriptors, d));
    if (nearest - own < LEARN_MARGIN) return no('ambiguous');
    if (orig.concat(learned).some((x) => distance(x, d) < DUPLICATE)) return no('duplicate');
    const room = Math.max(0, MAX_TOTAL - orig.length);
    if (!room) return no('full');
    const next = learned.concat([d]);
    while (next.length > room) next.shift();   /* drop the oldest learned ones */
    await db.query('UPDATE faces SET learned = $2, learned_at = now(), updated_at = now() WHERE client = $1', [c.id, JSON.stringify(next)]);
    return { added: true, learned: next };
  });
  if (out.added) { invalidateFaces(); await audit('FACE_LEARNED', c.name, req.user.id); }
  res.json({ ok: true, added: out.added, reason: out.reason, learned: out.learned.length });
});

/* forgets every learned view and keeps the enrolment shots (the cure for a bad day of learning) */
facesRouter.delete('/members/:id/face/learned', requireStaff, async (req, res) => {
  const c = await member(req.params.id);
  const r = await query(`UPDATE faces f SET learned = '[]', updated_at = now()
                          FROM (SELECT jsonb_array_length(learned) AS n FROM faces WHERE client = $1) old
                         WHERE f.client = $1 AND old.n > 0 RETURNING old.n`, [c.id]);
  const removed = r.rowCount ? r.rows[0].n : 0;
  if (removed) invalidateFaces();
  if (removed) await audit('FACE_LEARNED_CLEARED', c.name, req.user.id);
  res.json({ ok: true, removed });
});

facesRouter.delete('/members/:id/face', requireStaff, async (req, res) => {
  const c = await member(req.params.id);
  const r = await query('DELETE FROM faces WHERE client = $1', [c.id]);
  invalidateFaces();
  if (r.rowCount) await audit('FACE_DELETED', c.name, req.user.id);
  res.json({ ok: true, deleted: r.rowCount > 0 });
});
