import G from '../core/gym.js';
import { api, enc } from '../api.js';
import { PREFS, savePrefs } from '../prefs.js';
import { hooks, session, ui } from '../state.js';
import { noteLocalCheckin, refreshArrivals } from '../notify.js';
import { $, esc } from '../ui/html.js';
import { ic } from '../ui/icons.js';
import { toast } from '../ui/toast.js';
import { startCamera, stopCamera } from './camera.js';
import { detectFaces, loadEngine, loadFailReason } from './engine.js';
import { CONSISTENT, MARGIN, createStabilizer, distance, matchFace, prepareMembers, smooth } from './match.js';

/* ===== the background camera =====
   While a STAFF user is signed in on this device and PREFS.faceCam is on, a small floating preview runs the camera on every
   page. One enrolled face that wins 2 of the last 3 frames is checked in with the normal POST /api/members/:id/checkin
   (every server rule still applies) and the result is a toast. Off (toggle, sign-out, a member signing in) = tracks stopped.
   The OpenCV library is a dynamic import inside engine.js, so nothing is downloaded until the camera is turned on. */
const INTERVAL = 300;       /* ms between detections */
const COOLDOWN = 60000;     /* the same member is not sent again for this long */
const RELOAD_MS = 60000;    /* the enrolled faces are fetched again this often while the camera runs */
const NO_FACE_MS = 1000;    /* no face for longer than this empties the averaging buffer */
const AVG_FRAMES = 3;       /* descriptors of this many recent single-face frames are averaged */
const LEARN_DIST = 0.8;     /* a check-in this sure of the member (cos 0.68, euclidean on unit vectors) teaches the server the new view (see learn below) */
const LEARN_MARGIN = 0.2;   /* ... and only when the runner-up is at least this much further away than the member */
const EPOCH = '1970-01-01T00:00:00.000Z';   /* "everything changed since": the first load goes through ?since= too, so the reply carries the server's clock */
const MIN_FACE = 0.08;      /* faces narrower than this share of the frame width are background people and are ignored */

var S = { token: 0, starting: false, stream: null, timer: null, reloadTimer: null, faces: [], facesAt: null, facesP: Promise.resolve(), ready: false, folded: false, cool: new Map(), done: new Map(), errSeen: new Map(), guard: null, curBox: null, stab: createStabilizer(), buf: [], lastFace: 0, status: '', diag: '', camError: null, note: '', audio: null, built: false };

/* the person at the keyboard may use the camera: staff only, and only when they switched it on */
function wanted() { return !!(session.user && G.isStaff(session.user) && PREFS.faceCam); }

function build() {
  if (S.built) return; S.built = true;
  var el = document.createElement('div');
  el.id = 'fcam'; el.className = 'fcam'; el.hidden = true;
  el.innerHTML = '<button type="button" class="fcam-dot" data-act="camFold" id="fcam-dot" aria-label="Hide camera">' + ic('camera') + '</button>' +
    '<div class="fcam-box" id="fcam-box"><div class="fcam-stage"><video id="fcam-video" playsinline muted></video><div class="fcam-over" id="fcam-over" hidden></div></div>' +
    '<div class="fcam-foot"><span class="fcam-status" id="fcam-status" role="status" aria-live="polite"></span>' +
    '<button type="button" class="btn btn-sm icon-btn" data-act="camFold" aria-label="Hide camera">' + ic('x') + '</button></div>' +
    '<div class="fcam-diag" id="fcam-diag"></div></div>';
  document.body.appendChild(el);
  document.addEventListener('visibilitychange', function () { if (S.stream) drawStatus(); });
}

/* make the camera match the situation: called after sign-in, sign-out and every toggle (safe to call any time) */
export function syncWatcher() {
  build();
  if (wanted()) { if (!S.stream && !S.starting) start(); }
  else stop();
  drawWidget(); drawButton();
}
export function toggleCamera() {
  if (!(session.user && G.isStaff(session.user))) return;
  PREFS.faceCam = !PREFS.faceCam; savePrefs();
  if (PREFS.faceCam) S.folded = false;
  syncWatcher();
}
export function foldCamera() { S.folded = !S.folded; drawWidget(); }
export function retryCamera() { stop(); if (wanted()) start(); drawWidget(); }

function stop() {
  S.token++; S.starting = false; clearTimeout(S.timer); S.timer = null; clearInterval(S.reloadTimer); S.reloadTimer = null;
  stopCamera(S.stream, $('#fcam-video')); S.stream = null; S.ready = false;
  S.status = ''; S.diag = ''; S.camError = null; S.note = ''; S.stab.reset(); S.buf = [];
  S.faces = []; S.facesAt = null;   /* the next start loads the list in full again (another user may be signed in) */
  /* the cooldown list is kept: switching the camera off and on does not re-send the person standing there */
}

/* the enrolled faces (id, name, descriptors) used for matching; also called right after an enrolment or a learned view.
   The list is incremental: GET /api/faces?since=<the server's last "now"> answers { now, rows: [changed members], ids: [every enrolled id] }.
   Changed rows replace theirs (the mean of the shots is computed again for those only), members missing from ids are dropped.
   Any other shape (an older server answers a plain array) falls back to the full list. Calls queue, so two refreshes never interleave.
   opts.full = ignore the last "now" (after the learned views were cleared). */
export function refreshFaces(opts) {
  S.facesP = S.facesP.then(function () { return loadFaces(opts); }, function () { return loadFaces(opts); });
  return S.facesP;
}
async function loadFaces(opts) {
  if (!wanted()) return;
  var my = S.token;
  try {
    var full = !!(opts && opts.full) || !S.facesAt || !S.faces.length && !S.facesAt;
    var r = await api.get('/api/faces?since=' + enc(full ? EPOCH : S.facesAt));
    if (my !== S.token) return;
    if (r && !Array.isArray(r) && typeof r.now === 'string' && Array.isArray(r.rows) && Array.isArray(r.ids)) {
      var keep = new Set(r.ids), changed = new Map(prepareMembers(r.rows).map(function (m) { return [m.id, m]; }));
      var next = full ? [] : S.faces.filter(function (m) { return keep.has(m.id) && !changed.has(m.id); });
      changed.forEach(function (m) { if (keep.has(m.id)) next.push(m); });
      S.faces = next; S.facesAt = r.now;
    } else {
      var all = Array.isArray(r) ? r : await api.get('/api/faces');   /* not the expected shape: the whole list, and no "now" to build on */
      if (my !== S.token) return;
      S.faces = prepareMembers(all); S.facesAt = null;
    }
  } catch (e) { /* keep the old list; try again in a minute */ }
  drawStatus();
}

async function start() {
  var my = ++S.token, video = $('#fcam-video');
  S.starting = true; S.camError = null; S.camWhy = ''; S.ready = false; S.stab.reset(); S.buf = []; S.status = ''; S.diag = '';
  note('Starting the camera');
  var faces = refreshFaces();
  var engine = loadEngine(); engine.catch(function () { /* reported below */ });   /* the models load while the permission is asked */
  var stream;
  try { stream = await startCamera(video); }
  catch (e) { if (my === S.token) { S.starting = false; S.camError = e.message; note(''); } return; }
  if (my !== S.token) { stopCamera(stream, video); return; }
  S.stream = stream; S.starting = false;
  note('Loading face models');
  try { await engine; }
  catch (e) {
    console.error('Face models failed to load', e);
    if (my === S.token) { S.camError = 'Could not load the face models. Check the connection and try again.'; S.camWhy = loadFailReason(e); note(''); }
    return;
  }
  await faces;
  if (my !== S.token) return;
  S.ready = true; note('');
  clearInterval(S.reloadTimer); S.reloadTimer = setInterval(refreshFaces, RELOAD_MS);
  tick(my);
}

function tick(my) {
  if (my !== S.token) return;
  S.timer = null;
  detectOnce(my).catch(function (e) { console.error(e); }).then(function () {
    if (my === S.token) S.timer = setTimeout(function () { tick(my); }, INTERVAL);
  });
}

/* the face that was just sent is still standing there: same place, same size. While its cooldown runs there is nothing to
   recognise, so the engine skips the (costly) SFace step for it. */
function sameSpot(a, b) {
  return Math.abs(a.x - b.x) < a.w * 0.25 && Math.abs(a.y - b.y) < a.h * 0.25 && Math.abs(a.w - b.w) < a.w * 0.2;
}
function skipKnown(f) {
  var g = S.guard;
  return !!(g && g.until > Date.now() && g.box && sameSpot(g.box, f.box));
}

async function detectOnce(my) {
  var video = $('#fcam-video');
  if (!S.ready || !video || video.readyState < 2) return;
  /* SFace runs only for exactly one face of MIN_FACE size or more (a crowd is refused anyway), and not for the one in cooldown */
  var faces = await detectFaces(video, { minSize: MIN_FACE, single: true, skip: skipKnown });
  if (my !== S.token) return;
  var real = faces.filter(function (f) { return f.size >= MIN_FACE; });
  if (real.length > 1) { S.stab.reset(); S.buf = []; setDiag(''); setStatus('One person at a time'); return; }
  if (!real.length) {   /* no face: the streak is kept, the averaging buffer only for a second */
    if (Date.now() - S.lastFace > NO_FACE_MS) S.buf = [];
    setDiag(''); setStatus(S.faces.length ? '' : 'No member has enrolled a face yet.'); return;
  }
  S.lastFace = Date.now();
  S.curBox = real[0].box;
  if (!real[0].descriptor) { setDiag(''); return; }   /* in cooldown, or the face could not be aligned: nothing to match this frame */
  if (!S.faces.length) { setStatus('No member has enrolled a face yet.'); return; }
  /* average the last few single-face frames: a mean descriptor is steadier than any one frame. A different face starts over. */
  var d = real[0].descriptor;
  if (S.buf.length && distance(d, S.buf[S.buf.length - 1]) >= CONSISTENT) S.buf = [];
  S.buf.push(d); if (S.buf.length > AVG_FRAMES) S.buf.shift();
  var sm = smooth(S.buf), m = matchFace(sm, S.faces);
  setDiag('best: ' + (isFinite(m.distance) ? m.distance.toFixed(2) : '-') + ' (' + m.reason + ')');
  var id = S.stab.push(m.id);
  if (id) { setStatus(''); fire(id, { descriptor: sm, distance: m.distance, margin: m.margin }); return; }
  setStatus(m.id ? 'Recognising' : 'Not recognised');
}

/* sure = { descriptor, distance, margin } of the winning frame */
async function fire(id, sure) {
  var who = S.faces.find(function (f) { return f.id === id; }); if (!who) return;
  var now = Date.now(), day = G.now().date;
  if (S.done.get(id) === day) return;   /* the server already said this member came today: nothing more to do until tomorrow */
  if ((S.cool.get(id) || 0) > now) return;
  S.cool.set(id, now + COOLDOWN);
  S.guard = { id: id, until: now + COOLDOWN, box: S.curBox };
  try {
    var r = await api.post('/api/members/' + enc(id) + '/checkin', { source: 'face' });
    noteLocalCheckin(id);
    learn(id, sure);   /* only a check-in the server accepted teaches it a view; a refusal never does */
    var left = r.sub.sub_type === 'sessions' ? r.remaining + (r.remaining === 1 ? ' session left' : ' sessions left') : r.remaining + (r.remaining === 1 ? ' day left' : ' days left');
    toast(who.name + ' came — ' + left, 'ok'); beep(true);
    refreshArrivals();   /* the dashboard and the arrivals list show the new visit; the poll will not draw it a second time */
  } catch (e) {
    if (e && e.signedOut) return;
    var msg = e && e.message ? e.message : 'Something went wrong.';
    if (/already checked in today\.?$/.test(msg)) {   /* not an error: the visit is on the list. No toast, no beep, and no more requests today. */
      S.done.set(id, day); setStatus(who.name + ' came today'); S.stab.reset(); S.buf = []; return;
    }
    if (e && e.denied) noteLocalCheckin(id);   /* the red toast below is this device's notice of the refusal */
    /* the same refusal is shown and sounded once per member per day: a member standing at the door must not make it ring every minute */
    var seen = S.errSeen.get(id);
    if (!seen || seen.day !== day) seen = { day: day, beeped: false, msgs: {} };
    S.errSeen.set(id, seen);
    if (!seen.msgs[msg]) { seen.msgs[msg] = 1; toast(msg, 'err'); if (!seen.beeped) { seen.beeped = true; beep(false); } }
  }
  S.stab.reset(); S.buf = [];
}

/* self-learning: a very confident match (close, and clearly ahead of the runner-up) that the server let in sends its smoothed
   descriptor, which the server may keep as one more view of the member (enrolment shots stay untouched). The server answers
   { added: false, reason: 'far' | 'ambiguous' | 'daily' } when it declines: that is normal and silent.
   Fire and forget: a failure only means this view is not learned. After an add only the changed member is fetched again. */
function learn(id, sure) {
  if (!sure || !sure.descriptor || !(sure.distance < LEARN_DIST) || !(sure.margin >= LEARN_MARGIN)) return;
  api.post('/api/members/' + enc(id) + '/face/learn', { descriptor: sure.descriptor })
    .then(function (r) { if (r && r.added) refreshFaces(); }, function () { /* not learned this time */ });
}

/* ----- drawing: the widget lives outside #view, so a page repaint never touches it ----- */
function note(t) { S.note = t; drawWidget(); }
function setStatus(t) { if (S.status !== t) { S.status = t; drawStatus(); } }
function setDiag(t) { if (S.diag !== t) { S.diag = t; var el = $('#fcam-diag'); if (el) el.textContent = t; } }
function drawStatus() {
  var el = $('#fcam-status'); if (!el) return;
  var t = document.hidden && S.stream ? 'Keep this tab open' : S.status;
  if (el.dataset.t !== t) { el.dataset.t = t; el.textContent = t; }
  var dot = $('#fcam-dot'); if (dot) dot.dataset.s = S.camError ? 'bad' : S.ready ? 'ok' : 'wait';
}
function drawWidget() {
  var el = $('#fcam'); if (!el) return;
  el.hidden = !wanted(); el.classList.toggle('folded', S.folded);
  var over = $('#fcam-over');
  if (S.camError) { over.innerHTML = '<p>' + esc(S.camError) + '</p>' + (S.camWhy ? '<p class="fcam-why">' + esc(S.camWhy) + '</p>' : '') + '<button type="button" class="btn btn-sm btn-primary" data-act="camRetry">Try again</button>'; over.hidden = false; }
  else if (S.note) { over.innerHTML = '<p>' + esc(S.note) + '</p>'; over.hidden = false; }
  else { over.hidden = true; over.innerHTML = ''; }
  var dot = $('#fcam-dot'), lbl = S.folded ? 'Show camera' : 'Hide camera';
  if (dot && dot.getAttribute('aria-label') !== lbl) dot.setAttribute('aria-label', lbl);
  drawStatus();
}
/* the topbar button: staff only; its label names what a press does */
function drawButton() {
  var b = $('#cam-btn'); if (!b) return;
  var staff = !!(session.user && G.isStaff(session.user));
  b.hidden = !staff;
  var on = staff && !!PREFS.faceCam, lbl = on ? 'Camera off' : 'Camera on';
  if (!b.firstChild) b.innerHTML = ic('camera');
  b.classList.toggle('on', on);
  if (b.getAttribute('aria-label') !== lbl) { b.setAttribute('aria-label', lbl); b.setAttribute('title', lbl); }
}

/* a short tone: higher for success, lower for a refusal. Sound is optional, so any failure is ignored. */
function beep(ok) {
  try {
    var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    if (!S.audio) S.audio = new AC();
    if (S.audio.state === 'suspended') S.audio.resume();
    var o = S.audio.createOscillator(), g = S.audio.createGain(), t = S.audio.currentTime;
    o.frequency.value = ok ? 880 : 220; o.type = 'sine';
    g.gain.setValueAtTime(0.15, t); g.gain.exponentialRampToValueAtTime(0.001, t + (ok ? 0.18 : 0.35));
    o.connect(g); g.connect(S.audio.destination); o.start(t); o.stop(t + 0.4);
  } catch (e) { /* no sound */ }
}
