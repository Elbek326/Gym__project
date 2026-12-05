import { Router } from 'express';
import { HttpError, checkIdParam } from '../http.js';
import { call } from './call.js';
import { requireStaff, requireUser } from '../auth/middleware.js';
import { deniedReason, recordDenied } from './denied.js';
import { linkStatusOfClient, notifyCheckIn, notifyDenied, unlinkClient } from '../tg/store.js';
import { audit } from '../audit.js';
import { query } from '../db.js';
import { endAccess } from '../auth/sessions.js';
import { invalidateFaces } from '../faceCache.js';

/* a member's password was reset by staff: that member's login accounts are signed out everywhere and their Telegram
   links end, so whoever knew the old password loses access at once */
async function endMemberAccess(clientId) {
  const r = await query('SELECT id FROM users WHERE client = $1', [clientId]);
  for (const u of r.rows) await endAccess(u.id);
}

/* members and their subscriptions. Every rule lives in the core; these routes only translate HTTP to core calls.
   Staff-only routes are guarded twice: here (fast 403) and again inside the core. */
export const membersRouter = checkIdParam(Router());
const PER_PAGE = 25;

/* the fields a member form may send; nothing else reaches the core */
function memberFields(b = {}) {
  return {
    name: b.name, phone: b.phone, note: b.note, days: b.days, image: b.image,
    login: b.login, password: b.password, plan: b.plan
  };
}

/* list with search, status filter and paging: GET /api/members?q=ali&filter=active&page=2
   ?all=1 returns every filtered row on one page (the CSV export). total_all and has_sample let the page
   tell "no members yet" from "no match" and show the sample-data banner. */
membersRouter.get('/', requireStaff, async (req, res) => {
  const all = req.query.all === '1';
  const out = await call(req, (G) => {
    const R = G.memberRows({ q: req.query.q, filter: req.query.filter, slim: req.query.slim === '1' });
    const pg = all ? G.paginate(R.rows, 1, Math.max(1, R.rows.length)) : G.paginate(R.rows, req.query.page, PER_PAGE);
    return { counts: R.counts, ...pg, total_all: G.values('clients').length, has_sample: G.hasSample() };
  });
  res.json(out);
});

/* id and name of every member, A to Z: the shop's sell dialog needs the names only */
membersRouter.get('/names', requireStaff, async (req, res) => {
  res.json(await call(req, (G) => G.values('clients')
    .map((c) => ({ id: c.id, name: c.name }))
    .sort((a, b) => a.name.localeCompare(b.name))));
});

membersRouter.post('/', requireStaff, async (req, res) => {
  res.status(201).json(await call(req, (G) => G.createClient(memberFields(req.body))));
});

/* the profile page: staff any member, a member only their own (the core decides) */
membersRouter.get('/:id', requireUser, async (req, res) => {
  const p = await call(req, (G) => G.profileData(req.params.id));
  if (!p) return res.status(404).json({ error: 'Member not found.' });
  res.json(p);
});

membersRouter.put('/:id', requireStaff, async (req, res) => {
  const f = memberFields(req.body);
  if (!('image' in (req.body || {}))) delete f.image;   /* image left out = keep the current photo */
  const out = await call(req, (G) => G.updateClient(req.params.id, f));
  if (typeof f.password === 'string' && f.password) await endMemberAccess(req.params.id);   /* the form also sets the login password */
  res.json(out);
});

membersRouter.delete('/:id', requireStaff, async (req, res) => {
  await call(req, (G) => G.deleteClient(req.params.id));
  invalidateFaces();   /* the deleted member's face went with them (cascade): never match it again */
  res.json({ ok: true });
});

/* subscriptions */
membersRouter.post('/:id/subscriptions', requireStaff, async (req, res) => {
  res.status(201).json(await call(req, (G) => G.addSubscription(req.params.id, req.body || {})));
});
membersRouter.post('/:id/subscriptions/extend', requireStaff, async (req, res) => {
  const b = req.body || {};
  res.json(await call(req, (G) => G.extendSubscription(req.params.id, { days: b.days, sessions: b.sessions })));
});

/* freeze / unfreeze */
membersRouter.post('/:id/freeze', requireStaff, async (req, res) => {
  await call(req, (G) => G.freezeClient(req.params.id));
  res.json({ ok: true });
});
membersRouter.post('/:id/unfreeze', requireStaff, async (req, res) => {
  res.json(await call(req, (G) => G.unfreezeClient(req.params.id)));
});

/* check-in: the core checks frozen, plan, sessions left, expiry, once per day and training days;
   the database also refuses a second visit on the same day if two desks press at once */
membersRouter.post('/:id/checkin', requireStaff, async (req, res) => {
  try {
    const r = await call(req, (G) => G.checkIn(req.params.id));
    notifyCheckIn(r);   /* the member's Telegram: fire and forget, it never delays or fails the check-in */
    res.status(201).json(r);
  } catch (err) {
    /* the entrance camera ({ source: 'face' }) recognised a member who may not train today: keep the arrival with
       its reason, so the day's statistics still show they came. The reply stays the same error, plus `denied`. */
    const reason = err && err.status === 400 && (req.body || {}).source === 'face' ? deniedReason(err.code) : null;
    if (!reason) throw err;
    if (await recordDenied(req.params.id, reason, err.message)) notifyDenied(req.params.id, reason);   /* once a day, like the record */
    res.status(400).json({ error: err.message, denied: reason });
  }
});

/* money: debt is the source of truth, every change is also a transaction row */
function moneyFields(b = {}) { return { amount: b.amount, category: b.category, note: b.note }; }
membersRouter.post('/:id/payments', requireStaff, async (req, res) => {
  res.status(201).json(await call(req, (G) => G.addPayment(req.params.id, moneyFields(req.body))));
});
membersRouter.post('/:id/charges', requireStaff, async (req, res) => {
  res.status(201).json(await call(req, (G) => G.addCharge(req.params.id, moneyFields(req.body))));
});
membersRouter.post('/:id/debt-adjustments', requireStaff, async (req, res) => {
  const b = req.body || {};
  await call(req, (G) => G.adjustDebt(req.params.id, { debt: b.debt, note: b.note }));
  res.status(201).json({ ok: true });
});

/* body measurements */
membersRouter.post('/:id/measurements', requireStaff, async (req, res) => {
  const b = req.body || {};
  const f = {};
  for (const k of ['weight', 'height', 'body_fat', 'chest', 'waist', 'bicep', 'note']) f[k] = b[k];
  res.status(201).json(await call(req, (G) => G.addMeasurement(req.params.id, f)));
});

/* the member's own login account (username only, never the password) */
membersRouter.get('/:id/login', requireStaff, async (req, res) => {
  res.json({ login: await call(req, (G) => G.memberLogin(req.params.id)) });
});
membersRouter.post('/:id/login/password', requireStaff, async (req, res) => {
  await call(req, (G) => G.resetMemberPassword(req.params.id, (req.body || {}).password));
  await endMemberAccess(req.params.id);
  res.json({ ok: true });
});

/* ---------- the member's Telegram link, for staff (the Telegram user id and name are never sent) ---------- */
async function clientName(id) {
  const r = await query('SELECT name FROM clients WHERE id = $1', [id]);
  if (!r.rowCount) throw new HttpError(404, 'Member not found.');
  return r.rows[0].name;
}
membersRouter.get('/:id/telegram', requireStaff, async (req, res) => {
  await clientName(req.params.id);
  res.json(await linkStatusOfClient(req.params.id));
});
membersRouter.delete('/:id/telegram', requireStaff, async (req, res) => {
  const name = await clientName(req.params.id);
  if (await unlinkClient(req.params.id)) await audit('TG_UNLINKED', name, req.user.id);
  res.json({ ok: true });
});
