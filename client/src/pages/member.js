import G from '../core/gym.js';
import { api, enc } from '../api.js';
import { session, ui } from '../state.js';
import { lineSpark } from '../ui/charts.js';
import { esc } from '../ui/html.js';
import { ic } from '../ui/icons.js';
import { avatar, cap1, daysText, money, planText, statusChip, todayStr } from '../ui/parts.js';

/* ---------- member detail ---------- */
function typeChip(t) {
  var m = { payment: 'ok', income: 'ok', charge: 'warn', adjustment: 'plain' };
  return '<span class="chip ' + (m[t] || 'plain') + '">' + cap1(t) + '</span>';
}
/* a member that is gone (404) is shown as a "not found" card, not as a load error */
async function loadProfile(id) {
  try { return await api.get('/api/members/' + enc(id)); }
  catch (e) { if (e.message === 'Member not found.') return null; throw e; }
}
/* staff also see the Face ID status; if that call fails the rest of the profile still loads */
export async function loadMember() {
  var id = ui.route.id;
  var r = await Promise.all([loadProfile(id), api.get('/api/members/' + enc(id) + '/face').catch(function () { return null; })]);
  if (r[0]) r[0].face = r[1];
  return r[0];
}
/* the Telegram link line (staff only), filled in after the profile is on screen so a slow or missing endpoint never holds the page back */
function tgLineHtml(r, id) {
  if (!r || typeof r.linked !== 'boolean') return '';
  var when = r.linked && r.linked_at ? ' (' + G.fmtDate(String(r.linked_at).slice(0, 10)) + ')' : '';
  return '<span class="muted">Telegram:</span> <b>' + (r.linked ? 'Linked' : 'Not linked') + '</b>' + (when ? '<span class="muted">' + esc(when) + '</span>' : '') +
    (r.linked ? ' <button type="button" class="btn btn-sm" data-act="tgUnlink" data-id="' + esc(id) + '">Unlink</button>' : '');
}
export async function loadTelegramLine(id) {
  var el = document.getElementById('tg-link');
  if (!el || el.dataset.id !== id) return;
  var html = '';
  try { html = tgLineHtml(await api.get('/api/members/' + enc(id) + '/telegram'), id); } catch (e) { html = ''; }   /* 404 or an error: show nothing */
  el = document.getElementById('tg-link');
  if (!el || el.dataset.id !== id) return;   /* the user moved on while it loaded */
  el.innerHTML = html; el.hidden = !html;
}
/* PAGES.member.after: staff only */
export function afterMember(P) {
  if (P && P.c && session.user && G.isStaff(session.user)) loadTelegramLine(P.c.id);
}
export function loadMyProfile() { return loadProfile(session.user.client); }
export function pMember(P) { return memberView(P, false); }
export function pMyProfile(P) { return memberView(P, true); }
/* one profile for both: staff get the action buttons; a signed-in member sees only their own data, read-only (ro) */
function memberView(P, ro) {
  if (!P) return '<div class="card"><div class="empty"><b>Member not found</b>This member may have been deleted.</div></div>' + (ro ? '' : '<div><button class="btn" data-act="back">' + ic('back') + 'Back to members</button></div>');
  var c = P.c, today = todayStr(), status = P.status, sub = P.sub, subs = P.subs, visits = P.visits, txs = P.txs, ms = P.ms;
  var loginRow = '<dt>Login</dt><dd>' + (P.login ? esc(P.login.username) : '<span class="muted">No login</span>') + '</dd>';
  var frozenNote = c.status === 'frozen' ? '<div class="banner" style="background:var(--frozen-bg);color:var(--frozen)">Frozen since ' + G.fmtDate(c.frozen_since) + ' (' + Math.max(0, G.diffDays(c.frozen_since || today, today)) + ' days). Unfreezing adds these days to the end date.</div>' : '';

  var head = '<section class="card profile">' + avatar(c, true) + '<div class="info"><div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><h2>' + esc(c.name) + '</h2>' + statusChip(status, !!sub) + '</div>' +
    '<dl class="kv"><dt>Phone</dt><dd>' + esc(c.phone || '—') + '</dd><dt>Training days</dt><dd>' + esc(daysText(c)) + '</dd><dt>Joined</dt><dd>' + G.fmtDate(c.created_at.slice(0, 10)) + '</dd>' + loginRow + (c.note ? '<dt>Note</dt><dd>' + esc(c.note) + '</dd>' : '') + '</dl>' +
    (ro ? '' : '<div class="row-actions"><button class="btn btn-sm" data-act="back">' + ic('back') + 'Members</button><button class="btn btn-sm btn-primary" data-act="checkin" data-id="' + esc(c.id) + '" data-stay="1">' + ic('check') + 'Check in</button>' +
    '<button class="btn btn-sm" data-act="editMember" data-id="' + esc(c.id) + '">' + ic('edit') + 'Edit</button>' +
    (P.login ? '<button class="btn btn-sm" data-act="resetMemberPw" data-id="' + esc(c.id) + '">' + ic('key') + 'Reset password</button>' : '') +
    (c.status === 'frozen' ? '<button class="btn btn-sm" data-act="unfreeze" data-id="' + esc(c.id) + '">' + ic('snow') + 'Unfreeze</button>' : '<button class="btn btn-sm" data-act="freeze" data-id="' + esc(c.id) + '">' + ic('snow') + 'Freeze</button>') +
    '<button class="btn btn-sm btn-danger" data-act="deleteMember" data-id="' + esc(c.id) + '">' + ic('trash') + 'Delete</button></div>') + '</div></section>';

  /* subscription card */
  var subBody;
  if (sub) {
    var st = G.subState(sub, today), rem = G.subRemaining(sub, today), pct, cls = '';
    if (sub.sub_type === 'sessions') { pct = Math.round(100 * sub.used_sessions / sub.total_sessions); if (st === 'expired' || st === 'finished') cls = 'bad'; else if (st === 'ok' && rem <= 2) cls = 'warn'; }
    else { var total = G.diffDays(sub.start_date, sub.end_date) + 1; var el = Math.min(total, Math.max(0, G.diffDays(sub.start_date, today) + 1)); pct = Math.round(100 * el / total); if (st === 'expired' || st === 'finished') cls = 'bad'; else if (st === 'ok' && rem <= 7) cls = 'warn'; }
    subBody = '<div class="body" style="display:flex;flex-direction:column;gap:12px"><div><b style="font-size:16px">' + esc(G.planLabel(sub)) + '</b> <span class="muted">' + (sub.sub_type === 'sessions' ? 'session pass' : 'time plan') + '</span><div class="small" style="margin-top:2px">' + planText(sub) + '</div></div>' +
      '<div class="bar ' + cls + '" role="img" aria-label="' + pct + ' percent used"><i style="width:' + pct + '%"></i></div>' +
      '<dl class="kv small"><dt>Starts</dt><dd>' + G.fmtDate(sub.start_date) + '</dd><dt>' + (sub.sub_type === 'sessions' ? 'Valid until' : 'Ends') + '</dt><dd>' + (sub.end_date ? G.fmtDate(sub.end_date) : 'No expiry') + '</dd>' +
      (sub.sub_type === 'sessions' ? '<dt>Used</dt><dd>' + sub.used_sessions + ' of ' + sub.total_sessions + '</dd>' : '') + '<dt>Price</dt><dd>' + money(sub.price) + ' UZS</dd></dl>' +
      (ro ? '' : '<div class="row-actions"><button class="btn btn-sm btn-primary" data-act="newSub" data-id="' + esc(c.id) + '">' + ic('plus') + 'New subscription</button><button class="btn btn-sm" data-act="extend" data-id="' + esc(c.id) + '">Extend</button></div>') + '</div>';
  } else {
    subBody = ro ? '<div class="empty"><b>No subscription</b>Ask the gym staff to add a plan.</div>' : '<div class="empty"><b>No subscription</b>Add a plan so this member can check in.<div style="margin-top:12px"><button class="btn btn-primary" data-act="newSub" data-id="' + esc(c.id) + '">' + ic('plus') + 'New subscription</button></div></div>';
  }
  var older = subs.filter(function (s) { return !sub || s.id !== sub.id; });
  var subHist = older.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Earlier plans</th><th>Period</th><th class="r">Price</th></tr></thead><tbody>' + older.map(function (s) {
    return '<tr><td>' + esc(G.planLabel(s)) + '</td><td class="small">' + G.fmtDate(s.start_date) + (s.end_date ? ' – ' + G.fmtDate(s.end_date) : '') + (s.sub_type === 'sessions' ? ' · ' + s.used_sessions + '/' + s.total_sessions + ' used' : '') + '</td><td class="r">' + money(s.price) + '</td></tr>';
  }).join('') + '</tbody></table></div>' : '';

  var money_card = '<section class="card"><header><h3>Debt</h3></header><div class="body" style="display:flex;flex-direction:column;gap:12px"><div class="tile" style="border:0;padding:0"><div class="v" style="font-size:calc(44px * var(--ds));color:' + (c.debt > 0 ? 'var(--bad)' : 'var(--ok)') + '">' + money(c.debt || 0) + '<small>UZS</small></div><div class="s">' + (c.debt > 0 ? (ro ? 'You owe the gym' : 'Owed by this member') : 'Nothing owed') + '</div></div>' +
    (ro ? '' : '<div class="row-actions"><button class="btn btn-sm btn-primary" data-act="pay" data-id="' + esc(c.id) + '">' + ic('card') + 'Take payment</button><button class="btn btn-sm" data-act="charge" data-id="' + esc(c.id) + '">Add charge</button><button class="btn btn-sm" data-act="adjust" data-id="' + esc(c.id) + '">Adjust</button></div>') + '</div></section>';

  var wts = ms.filter(function (m) { return m.weight != null; }).map(function (m) { return m.weight; }).reverse();
  var mBody = ms.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th class="r">Weight kg</th><th class="r">Height cm</th><th class="r hide-sm">Body fat %</th><th class="r hide-sm">Chest</th><th class="r hide-sm">Waist</th><th class="r hide-sm">Bicep</th><th class="hide-sm">Note</th>' + (ro ? '' : '<th></th>') + '</tr></thead><tbody>' + ms.map(function (m) {
    function v(x) { return x == null ? '<span class="muted">—</span>' : x; }
    return '<tr><td>' + G.fmtDate(m.created_at.slice(0, 10)) + '</td><td class="r">' + v(m.weight) + '</td><td class="r">' + v(m.height) + '</td><td class="r hide-sm">' + v(m.body_fat) + '</td><td class="r hide-sm">' + v(m.chest) + '</td><td class="r hide-sm">' + v(m.waist) + '</td><td class="r hide-sm">' + v(m.bicep) + '</td><td class="hide-sm small">' + esc(m.note) + '</td>' + (ro ? '' : '<td class="act"><button class="btn btn-sm icon-btn" data-act="delMeasure" data-id="' + esc(m.id) + '" aria-label="Delete measurement">' + ic('trash') + '</button></td>') + '</tr>';
  }).join('') + '</tbody></table></div>' : '<div class="empty"><b>No measurements</b>Record weight, body fat and girth to track progress.</div>';

  var vShow = ui.det.allVisits ? visits : visits.slice(0, 12);
  var vBody = visits.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Day</th><th>Time</th></tr></thead><tbody>' + vShow.map(function (v) {
    return '<tr><td>' + G.fmtDate(v.visit_date) + '</td><td>' + G.dowOf(v.visit_date) + '</td><td class="mono">' + esc(v.visit_time) + '</td></tr>';
  }).join('') + '</tbody></table></div>' + (visits.length > 12 ? '<div class="pager"><button class="btn btn-sm" data-act="toggleVisits">' + (ui.det.allVisits ? 'Show fewer' : 'Show all ' + visits.length) + '</button></div>' : '') : '<div class="empty"><b>No visits yet</b></div>';
  var tShow = ui.det.allTx ? txs : txs.slice(0, 12);
  var tBody = txs.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Type</th><th class="r">Amount</th><th class="r hide-sm">Debt after</th><th class="hide-sm">Note</th></tr></thead><tbody>' + tShow.map(function (t) {
    return '<tr><td>' + G.fmtDate(t.d) + '</td><td>' + typeChip(t.txn_type) + '</td><td class="r">' + money(t.amount) + '</td><td class="r hide-sm">' + (t.balance_after == null ? '—' : money(t.balance_after)) + '</td><td class="hide-sm small">' + esc((t.category ? t.category + '. ' : '') + (t.note || '')) + '</td></tr>';
  }).join('') + '</tbody></table></div>' + (txs.length > 12 ? '<div class="pager"><button class="btn btn-sm" data-act="toggleTx">' + (ui.det.allTx ? 'Show fewer' : 'Show all ' + txs.length) + '</button></div>' : '') : '<div class="empty"><b>No transactions yet</b></div>';

  /* Face ID (staff only): enrolled or not, with the buttons; only measurements are stored, never a photo */
  var fc = P.face, faceCard = '';
  if (!ro && fc) {
    var stale = fc.enrolled && fc.model !== 'sface';   /* saved by the old face engine: it is never matched, so the face must be enrolled again */
    var fb = '<button class="btn btn-sm btn-primary" data-act="faceEnroll" data-id="' + esc(c.id) + '">' + ic('camera') + (stale ? 'Enrol again' : fc.enrolled ? 'Re-enrol' : 'Enrol face') + '</button>' +
      (fc.enrolled ? '<button class="btn btn-sm btn-danger" data-act="faceDelete" data-id="' + esc(c.id) + '">' + ic('trash') + 'Delete face data</button>' : '') +
      (fc.enrolled && !stale ? '<button class="btn btn-sm" data-act="faceLearnedClear" data-id="' + esc(c.id) + '">Clear learned views</button>' : '');
    faceCard = '<section class="card"><header><h3>Face ID</h3><span class="chip ' + (stale ? 'warn' : fc.enrolled ? 'ok' : 'plain') + '">' + (stale ? 'Face needs to be enrolled again' : fc.enrolled ? 'Enrolled' : 'Not enrolled') + '</span></header><div class="body" style="display:flex;flex-direction:column;gap:12px">' +
      (stale ? '<div class="small muted">This face was saved with an older version of Face ID, so the camera cannot recognise it. Enrol it again to turn face check-in back on.</div>' :
        fc.enrolled ? '<dl class="kv small"><dt>Shots</dt><dd>' + fc.shots + '</dd><dt>Agreed on</dt><dd>' + (fc.consent_at ? G.fmtDate(String(fc.consent_at).slice(0, 10)) : '—') + '</dd></dl>'
        : '<div class="small muted">The member can check in by face once enrolled.</div>') +
      '<div class="row-actions">' + fb + '</div></div></section>';
  }
  var tgLine = ro ? '' : '<div class="small tg-link" id="tg-link" data-id="' + esc(c.id) + '" hidden></div>';
  return frozenNote + head + tgLine +
    '<div class="cols"><section class="card"><header><h3>Subscription</h3></header>' + subBody + subHist + '</section>' + money_card + '</div>' +
    faceCard +
    '<section class="card"><header><h3>Measurements</h3>' + lineSpark(wts) + (ro ? '' : '<button class="btn btn-sm" data-act="addMeasure" data-id="' + esc(c.id) + '">' + ic('plus') + 'Add</button>') + '</header>' + mBody + '</section>' +
    '<div class="cols"><section class="card"><header><h3>Visits</h3><span class="muted small">' + visits.length + ' total</span></header>' + vBody + '</section>' +
    '<section class="card"><header><h3>Payments and charges</h3></header>' + tBody + '</section></div>';
}

