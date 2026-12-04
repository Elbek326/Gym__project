import G from '../core/gym.js';
import { $, esc } from './html.js';

/* ----- toasts ----- */
export function toast(msg, type) {
  var box = $('#toasts'); var el = document.createElement('div');
  el.className = 'toast' + (type === 'err' ? ' err' : type === 'ok' ? ' ok' : '');
  el.innerHTML = '<i></i><span>' + esc(msg) + '</span>';
  if (type === 'err') { el.setAttribute('role', 'alert'); el.setAttribute('aria-live', 'assertive'); }   /* an error interrupts the screen reader; the rest wait their turn (#toasts is the polite region) */

  box.appendChild(el);
  setTimeout(function () { el.remove(); }, type === 'err' ? 6500 : 3800);
}
export function fail(err) {
  if (err && err.signedOut) return;   /* the login screen and its own notice already say it */
  if (err instanceof G.AppError) toast(err.message, 'err');
  else { console.error(err); toast('Something went wrong: ' + (err && err.message ? err.message : err), 'err'); }
}
