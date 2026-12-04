import G from '../core/gym.js';
import { modals } from '../state.js';
import { $, esc } from './html.js';
import { ic } from './icons.js';

/* while a modal is open nothing behind it can be reached: the app, the login screen and the camera widget (and every
   modal under the top one) are inert, so Tab, clicks and screen readers stay inside it. Also called after modals were
   removed by hand (signing out). */
export function syncInert() {
  var open = modals.length > 0;
  ['#app', '#login', '#fcam'].forEach(function (sel) { var el = $(sel); if (el) el.inert = open; });
  modals.forEach(function (w, i) { w.inert = i < modals.length - 1; });
}
var FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
/* Tab and Shift+Tab wrap around inside the dialog */
function trapTab(e, wrap) {
  if (e.key !== 'Tab') return;
  var list = Array.prototype.filter.call(wrap.querySelectorAll(FOCUSABLE), function (el) { return !el.hidden && el.getClientRects().length > 0; });
  if (!list.length) { e.preventDefault(); return; }
  var first = list[0], last = list[list.length - 1], at = document.activeElement;
  if (e.shiftKey && (at === first || !wrap.contains(at))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (at === last || !wrap.contains(at))) { e.preventDefault(); first.focus(); }
}

export function openModal(o) {
  var root = $('#modal-root'); var prev = document.activeElement;
  var wrap = document.createElement('div'); wrap.className = 'modal-wrap';
  wrap.innerHTML = '<div class="modal' + (o.wide ? ' wide' : '') + '" role="dialog" aria-modal="true" aria-label="' + esc(o.title) + '">' +
    '<header><h3>' + esc(o.title) + '</h3><button type="button" class="btn icon-btn" data-close aria-label="Close">' + ic('x') + '</button></header>' +
    '<form novalidate><div class="mb">' + o.body + '<div class="form-error" role="alert" hidden></div></div>' +
    (o.info ? '<footer><button type="button" class="btn" data-close>Close</button></footer>' :
    '<footer><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn ' + (o.danger ? 'btn-danger solid' : 'btn-primary') + '">' + esc(o.submit || 'Save') + '</button></footer>') + '</form></div>';
  root.appendChild(wrap); modals.push(wrap); syncInert();
  wrap.addEventListener('keydown', function (e) { trapTab(e, wrap); });
  var form = $('form', wrap); var errEl = $('.form-error', wrap); var sbtn = $('[type=submit]', form) || {};
  var done = false;
  function close(result) {
    if (done) return; done = true;
    wrap.remove(); modals.splice(modals.indexOf(wrap), 1); syncInert();
    if (o.onClose) o.onClose(result === true);
    if (prev && prev.focus && document.contains(prev)) prev.focus();
  }
  wrap.addEventListener('mousedown', function (e) { if (e.target === wrap) close(false); });
  wrap.addEventListener('click', function (e) { if (e.target.closest('[data-close]')) close(false); });
  form.addEventListener('submit', async function (e) {
    e.preventDefault(); if (o.info) return; errEl.hidden = true; sbtn.disabled = true;
    try {
      var r = await o.onSubmit(new FormData(form), form);
      if (r !== false) close(true);
    } catch (err) {
      errEl.textContent = err instanceof G.AppError ? err.message : 'Something went wrong: ' + (err && err.message);
      errEl.hidden = false; if (!(err instanceof G.AppError)) console.error(err);
    } finally { sbtn.disabled = false; }
  });
  if (o.onOpen) o.onOpen(wrap, form);
  setTimeout(function () {
    var f = $('input:not([type=hidden]):not([type=file]):not([type=checkbox]),select,textarea', form) || (o.info && $('footer [data-close]', form)); if (f) f.focus();
  }, 20);
  return { close: close, wrap: wrap, form: form };
}
export function confirmBox(o) {
  return new Promise(function (resolve) {
    openModal({
      title: o.title, body: '<p>' + (o.html || esc(o.text || '')) + '</p>', submit: o.confirm || 'Confirm', danger: o.danger,
      onSubmit: function () { return true; }, onClose: function (ok) { resolve(ok); }
    });
  });
}
