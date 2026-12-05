import G from '../core/gym.js';
import { PREFS } from '../prefs.js';
import { session } from '../state.js';
import { ic } from '../ui/icons.js';
import { $ } from '../ui/html.js';
import { toast } from '../ui/toast.js';

/* ===== the door to Face ID from the main bundle =====
   The camera (watcher.js), the engine proxy and the enrolment dialog are loaded with import() the first time they are needed,
   and only for staff: a member, or a staff screen with the camera switched off, never downloads them. This file is the only
   face code that is part of the main bundle; it is small and has no OpenCV in it. */
var mod = null, modP = null, encP = null;

function isStaff() { return !!(session.user && G.isStaff(session.user)); }

export function loadWatcher() {
  if (!modP) modP = import('./watcher.js').then(function (m) { mod = m; return m; }, function (e) { modP = null; throw e; });
  return modP;
}
function loadEnroll() {
  if (!encP) encP = import('./enroll.js').catch(function (e) { encP = null; throw e; });
  return encP;
}
function chunkFailed(e) { console.error('Could not load the face module', e); toast('Could not load the camera. Check the connection and try again.', 'err'); }

/* the topbar button: staff only; its label names what a press does. Light enough to live here, so it shows without the watcher. */
export function drawButton() {
  var b = $('#cam-btn'); if (!b) return;
  var staff = isStaff();
  b.hidden = !staff;
  var on = staff && !!PREFS.faceCam, lbl = on ? 'Camera off' : 'Camera on';
  if (!b.firstChild) b.innerHTML = ic('camera');
  b.classList.toggle('on', on);
  if (b.getAttribute('aria-label') !== lbl) { b.setAttribute('aria-label', lbl); b.setAttribute('title', lbl); }
}

/* make the camera match the situation: called after sign-in and sign-out. The watcher is only loaded when the camera is wanted
   (staff with the switch on); once loaded it also stops the camera again on sign-out. */
export function syncWatcher() {
  drawButton();
  if (mod) return mod.syncWatcher();
  if (isStaff() && PREFS.faceCam) loadWatcher().then(function (m) { m.syncWatcher(); }, chunkFailed);
}
export function toggleCamera() {
  if (!isStaff()) return;
  if (mod) return mod.toggleCamera();
  loadWatcher().then(function (m) { m.toggleCamera(); }, chunkFailed);
}
export function foldCamera() { if (mod) mod.foldCamera(); }
export function retryCamera() { if (mod) mod.retryCamera(); }

export function openEnroll(member, onDone) {
  loadEnroll().then(function (m) { m.openEnroll(member, onDone); }, chunkFailed);
}
