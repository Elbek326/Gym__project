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
import { drawButton } from './lazy.js';
import { CONSISTENT, createStabilizer, distance, smooth } from './match.js';

/* ===== the background camera =====
   While a STAFF user is signed in on this device and PREFS.faceCam is on, a small floating preview runs the camera on every
   page. One enrolled face that wins 2 of the last 3 frames is checked in with the normal POST /api/members/:id/checkin
   (every server rule still applies) and the result is a toast. Off (toggle, sign-out, a member signing in) = tracks stopped.
   Who is in front of the camera is decided by the SERVER: the page sends one smoothed descriptor to POST /api/faces/match and
   gets { id, name, distance, margin, reason } back, so no member's template is ever downloaded here. The 2-of-3 stabilizer,
   the cooldown and the skip logic stay on this side, fed by the server's answers.
   This whole module is loaded on demand (see lazy.js), and OpenCV runs in a worker (engine.js), so nothing heavy is
   downloaded until the camera is turned on. */
const INTERVAL = 300;       /* ms between detections */
const COOLDOWN = 60000;     /* the same member is not sent again for this long */
const NO_FACE_MS = 1000;    /* no face for longer than this empties the averaging buffer */
const AVG_FRAMES = 3;       /* descriptors of this many recent single-face frames are averaged */
const LEARN_DIST = 0.8;     /* a check-in this sure of the member (cos 0.68, euclidean on unit vectors) teaches the server the new view (see learn below) */
const LEARN_MARGIN = 0.2;   /* ... and only when the runner-up is at least this much further away than the member */
const MIN_FACE = 0.08;      /* faces narrower than this share of the frame width are background people and are ignored */

var S = { token: 0, starting: false, stream: null, timer: null, ready: false, folded: false, cool: new Map(), done: new Map(), errSeen: new Map(), guard: null, curBox: null, stab: createStabilizer(), buf: [], lastFace: 0, status: '', diag: '', camError: null, note: '', audio: null, built: false };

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
  S.token++; S.starting = false; clearTimeout(S.timer); S.timer = null;
  stopCamera(S.stream, $('#fcam-video')); S.stream = null; S.ready = false;
  S.status = ''; S.diag = ''; S.camError = null; S.note = ''; S.stab.reset(); S.buf = [];
  /* the cooldown list is kept: switching the camera off and on does not re-send the person standing there */
}

/* one live descriptor to the server, which compares it with every enrolled member: { id, name, distance, margin, reason }.
   A plain fetch (not api.post): this runs about three times a second and must not flash the "saving" indicator. */
async function matchOnServer(descriptor) {
  var res = await fetch('/api/faces/match', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ descriptor: descriptor }) });
  var data = null; try { data = await res.json(); } catch (e) { /* not JSON: a proxy error page */ }
  if (!res.ok) throw new Error(data && data.error ? data.error : 'Face check failed (' + res.status + ')');
  return { id: data.id || null, name: data.name || '', distance: data.distance == null ? Infinity : data.distance, margin: data.margin == null ? Infinity : data.margin, reason: data.reason };
}

async function start() {
  var my = ++S.token, video = $('#fcam-video');
  S.starting = true; S.camError = null; S.camWhy = ''; S.ready = false; S.stab.reset(); S.buf = []; S.status = ''; S.diag = '';
  note('Starting the camera');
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
  if (my !== S.token) return;
  S.ready = true; note('');
  tick(my);
}

function tick(my) {
  if (my !== S.token) return;
  S.timer = null;
  detectOnce(my).catch(function (e) { console.error(e); }).then(function () {
    if (my === S.token) S.timer = setTimeout(function () { tick(my); }, INTERVAL);
  });
}

/* the face that was just sent is still standing there: while its cooldown runs there is nothing to recognise, so the engine
   skips the (costly) SFace step for a face at that spot (see sameSpot in worker-core.js) */
function skipBox() {
  var g = S.guard;
  return g && g.until > Date.now() && g.box ? g.box : null;
}

async function detectOnce(my) {
  var video = $('#fcam-video');
  if (!S.ready || !video || video.readyState < 2) return;
  /* SFace runs only for exactly one face of MIN_FACE size or more (a crowd is refused anyway), and not for the one in cooldown */
  var faces = await detectFaces(video, { minSize: MIN_FACE, single: true, skipBox: skipBox() });
  if (my !== S.token) return;
  var real = faces.filter(function (f) { return f.size >= MIN_FACE; });
  if (real.length > 1) { S.stab.reset(); S.buf = []; setDiag(''); setStatus('One person at a time'); return; }
  if (!real.length) {   /* no face: the streak is kept, the averaging buffer only for a second */
    if (Date.now() - S.lastFace > NO_FACE_MS) S.buf = [];
    setDiag(''); setStatus(''); return;
  }
  S.lastFace = Date.now();
  S.curBox = real[0].box;
  if (!real[0].descriptor) { setDiag(''); return; }   /* in cooldown, or the face could not be aligned: nothing to match this frame */
  /* average the last few single-face frames: a mean descriptor is steadier than any one frame. A different face starts over. */
  var d = real[0].descriptor;
  if (S.buf.length && distance(d, S.buf[S.buf.length - 1]) >= CONSISTENT) S.buf = [];
  S.buf.push(d); if (S.buf.length > AVG_FRAMES) S.buf.shift();
  var sm = smooth(S.buf), m;
  try { m = await matchOnServer(sm); }
  catch (e) { if (my === S.token) { setDiag('server: ' + (e && e.message ? e.message : 'no answer')); setStatus('Reconnecting'); } return; }   /* a frame the server did not judge counts for nothing */
  if (my !== S.token) return;
  if (m.reason === 'none') { setDiag(''); setStatus('No member has enrolled a face yet.'); return; }
  setDiag('best: ' + (isFinite(m.distance) ? m.distance.toFixed(2) : '-') + ' (' + m.reason + ')');
  var id = S.stab.push(m.id);
  if (id) { setStatus(''); fire(id, m.name, { descriptor: sm, distance: m.distance, margin: m.margin }); return; }
  setStatus(m.id ? 'Recognising' : 'Not recognised');
}

/* name = the member's name from the server's answer; sure = { descriptor, distance, margin } of the winning frame */
async function fire(id, name, sure) {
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
    toast(name + ' came — ' + left, 'ok'); beep(true);
    refreshArrivals();   /* the dashboard and the arrivals list show the new visit; the poll will not draw it a second time */
  } catch (e) {
    if (e && e.signedOut) return;
    var msg = e && e.message ? e.message : 'Something went wrong.';
    if (/already checked in today\.?$/.test(msg)) {   /* not an error: the visit is on the list. No toast, no beep, and no more requests today. */
      S.done.set(id, day); setStatus(name + ' came today'); S.stab.reset(); S.buf = []; return;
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
   Fire and forget: a failure only means this view is not learned. The server's face cache refreshes itself after an add. */
function learn(id, sure) {
  if (!sure || !sure.descriptor || !(sure.distance < LEARN_DIST) || !(sure.margin >= LEARN_MARGIN)) return;
  api.post('/api/members/' + enc(id) + '/face/learn', { descriptor: sure.descriptor })
    .catch(function () { /* not learned this time */ });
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
