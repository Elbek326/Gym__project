import { Router } from 'express';
import { call } from './call.js';
import { requireStaff, requireUser } from '../auth/middleware.js';
import { HttpError } from '../http.js';
import GYM from '../../../client/src/core/gym.js';
import { notModified } from '../etag.js';

/* read-only views: dashboard, analytics, rankings, audit log */
export const reportsRouter = Router();

function month(v) {
  const ym = String(v || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) throw new HttpError(400, 'Month must look like 2026-10.');
  return ym;
}
/* the few member fields a list row needs (no note, no debt history) */
function brief(c) { return c ? { id: c.id, name: c.name, image: c.image || null } : null; }
/* the same without the photo, for lists whose page draws only a name (the photo is the biggest part of a row, ~40 KB) */
function nameOnly(c) { return c ? { id: c.id, name: c.name } : null; }
/* analytics lists show their first 40 rows with an avatar; the rest only feed a count, so they carry no photo */
const SHOWN = 40;
const photoFirst = (c, i) => (i < SHOWN ? brief(c) : nameOnly(c));

reportsRouter.get('/dashboard', requireStaff, async (req, res) => {
  if (notModified(req, res, ['dashboard', GYM.rev(), GYM.now().date, req.user.id, req.user.role].join('|'))) return;
  res.json(await call(req, (G) => {
    const D = G.dashboard();
    const S = G.S();
    /* today's visits with the member and what is left on their plan, as the dashboard list shows */
    D.todays = D.todays.map((v) => {
      const c = S.clients[v.client]; const sub = c ? G.activeSub(c.id) : null;
      return { ...v, member: nameOnly(c), remaining: sub ? G.subRemaining(sub, D.today) : null, sub_type: sub ? sub.sub_type : null };
    });
    /* the dashboard shows names only here (no avatar), and only the 8 most urgent (the list is already sorted by urgency) */
    D.expiring = D.expiring.slice(0, 8).map((e) => ({ member: nameOnly(e.c), rem: e.rem, label: e.label, urgency: e.urgency }));
    D.members_total = G.values('clients').length;
    D.has_sample = G.hasSample();
    return D;
  }));
});

/* GET /api/analytics?month=2026-10 */
reportsRouter.get('/analytics', requireStaff, async (req, res) => {
  const ym = month(req.query.month);
  res.json(await call(req, (G) => ({
    report: G.monthlyReport(ym),
    newMembers: G.newMembers(ym).map((c, i) => ({ ...photoFirst(c, i), created_at: c.created_at })),
    lost: G.lostMembers().map((x, i) => ({ member: photoFirst(x.c, i), last: x.last, gap: x.gap, status: x.status })),
    attendance: G.attendanceSeries(30)
  })));
});

/* top 50, plus the caller's own row if a member is further down. Photos only where shown. */
reportsRouter.get('/rankings', requireUser, async (req, res) => {
  res.json(await call(req, (G) => {
    const all = G.rankings();
    const staff = G.isStaff(G.me());
    const rows = all.map((r, i) => ({ n: i + 1, r }));
    const out = rows.slice(0, 50);
    if (!staff) { const mine = rows.find((x) => x.r.me); if (mine && mine.n > 50) out.push(mine); }
    return {
      staff,
      rows: out.map(({ n, r }) => ({
        n, member: brief(r.c), visits: r.visits, months: r.months, score: r.score,
        me: !!r.me, ...(staff ? { paid: r.paid } : {})
      }))
    };
  }));
});

/* A sign-in failure of an existing account carries a count once it repeats: "Username: boss (3 attempts)" (src/auth/failures.js).
   The core's owner-hiding filter (auditHidden) reads the whole rest of the line as the name, so it would let such a row
   through to an admin and reveal that an owner exists. The same rule, applied once more here to what is left: a sign-in
   failure whose name, without the count, is an owner's is hidden from everybody who is not an owner. */
const COUNT = /\s*\(\d+ attempts?\)\s*$/i;
export function hideOwnerFailures(G, rows) {
  const me = G.me();
  if (me && G.isOwner(me)) return rows;
  const owners = new Set(G.values('users').filter((u) => G.isOwner(u)).map((u) => u.username.toLowerCase()));
  if (!owners.size) return rows;
  return rows.filter((r) => r.action !== 'LOGIN_FAILED'
    || !owners.has(String(r.detail || '').replace(/^Username:\s*/i, '').replace(COUNT, '').trim().toLowerCase()));
}

/* GET /api/audit?q=login&page=2: newest first, 50 per page */
reportsRouter.get('/audit', requireStaff, async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  res.json(await call(req, (G) => {
    let rows = hideOwnerFailures(G, G.listAudit()).sort((a, b) => b.created_at.localeCompare(a.created_at) || (b.id < a.id ? -1 : 1));
    if (q) rows = rows.filter((r) => (r.action + ' ' + r.detail + ' ' + r.by).toLowerCase().includes(q));
    return G.paginate(rows, req.query.page, 50);
  }));
});
