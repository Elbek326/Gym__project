import { LOOKS } from '../looks.js';
import { LOOK_KEYS, PREFS, effectiveTheme } from '../prefs.js';
import { esc } from '../ui/html.js';
import { ic } from '../ui/icons.js';
import { fld } from '../ui/parts.js';
import G from '../core/gym.js';
import { api } from '../api.js';
import { session } from '../state.js';

/* { tg, gym }. The gym settings (day-pass price) are for staff: members never ask the server. The Telegram card is for the
   owner only: other roles never ask the server and never see it. */
export function loadSettings() {
  if (!G.isStaff(session.user)) return null;
  /* the webhook status asks Telegram, so it may fail or be slow: it never blocks the rest of the card */
  var tg = !G.isOwner(session.user) ? Promise.resolve(null)
    : Promise.all([api.get('/api/telegram/status').catch(function () { return null; }), api.get('/api/telegram/webhook-info').catch(function () { return null; })])
      .then(function (r) { if (r[0]) r[0].hook = r[1]; return r[0]; });
  return Promise.all([tg, api.get('/api/settings').catch(function () { return null; })]).then(function (r) { return { tg: r[0], gym: r[1] }; });
}
/* the gym's own numbers: the day-pass price the "+ Day pass" form starts with */
function gymCard(gym) {
  if (!gym) return '';
  return '<section class="card set-card"><header><h3>Gym settings</h3></header><div class="body"><div class="opt-row">' +
    fld('Day pass price (UZS)', 'set_day_pass', { type: 'number', value: gym.day_pass_price, attrs: 'min="1" step="1000" inputmode="numeric"' }) +
    '<button type="button" class="btn btn-sm btn-primary" data-act="saveGymSettings">Save</button></div>' +
    '<p class="small muted">The amount the "+ Day pass" form starts with. The receptionist can still change it for one guest.</p></div></section>';
}
function lastText(l) {
  if (!l) return 'Not yet';
  var p = String(l.period).split('_');
  return p.map(function (d) { return G.fmtDate(d); }).join(' – ');
}
function tgRow(label, ok, text) {
  return '<div class="tg-row"><span>' + label + '</span><b class="' + (ok ? 'ok' : 'muted') + '">' + text + '</b></div>';
}
function hookText(h) {
  if (!h) return 'Unknown';
  if (!h.set) return 'Not connected';
  return h.current ? 'Connected' : 'Another address';
}
function telegramCard(T) {
  if (!T) return '';
  var ready = T.token && T.channel;
  return '<section class="card set-card"><header><h3>Telegram reports</h3></header><div class="body">' +
    tgRow('Bot token', T.token, T.token ? 'Set' : 'Not set') + tgRow('Channel', T.channel, T.channel ? 'Set' : 'Not set') +
    tgRow('Scheduler secret', T.cron, T.cron ? 'Set' : 'Not set') +
    tgRow('Last daily report', !!T.last.daily, esc(lastText(T.last.daily))) + tgRow('Last weekly report', !!T.last.weekly, esc(lastText(T.last.weekly))) +
    tgRow('Webhook secret', T.webhook_secret, T.webhook_secret ? 'Set' : 'Not set') +
    tgRow('Client bot', !!(T.hook && T.hook.set && T.hook.current), hookText(T.hook)) +
    (T.hook && T.hook.last_error ? '<p class="small muted">' + esc(T.hook.last_error) + '</p>' : '') +
    '<div class="opt-row"><button type="button" class="btn btn-sm" data-act="tgFind"' + (T.token ? '' : ' disabled') + '>Find channels</button>' +
    '<button type="button" class="btn btn-sm" data-act="tgSetup"' + (T.token && T.webhook_secret ? '' : ' disabled') + '>Set up the bot</button>' +
    '<button type="button" class="btn btn-sm" data-act="tgTest"' + (ready ? '' : ' disabled') + '>Test message</button>' +
    '<button type="button" class="btn btn-sm btn-primary" data-act="tgSend"' + (ready ? '' : ' disabled') + '>Send report now</button></div>' +
    '<p class="small muted">Reports go to the private channel. Members use the bot in Telegram: press Set up the bot once. Add the token, channel id and webhook secret to the server settings (see docs/TELEGRAM.md).</p></div></section>';
}

/* ---------- settings: language, display mode, look ---------- */
export function pSettings(S) {
  var T = S && S.tg, gym = S && S.gym;
  var dark = effectiveTheme() === 'dark';
  function opt(act, v, on, icon, label, langAttr) {
    return '<button type="button" class="opt" data-act="' + act + '" data-v="' + v + '" aria-pressed="' + on + '"' + (langAttr ? ' lang="' + langAttr + '"' : '') + '>' + (icon ? ic(icon) : '') + '<span>' + label + '</span></button>';
  }
  var looks = LOOK_KEYS.map(function (k) {
    var L = LOOKS[k], sw = dark ? L.dark : L.light;
    return '<button type="button" class="look" data-act="setLook" data-v="' + k + '" aria-pressed="' + (PREFS.look === k) + '">' +
      '<span class="chk">' + ic('check') + '</span><b>' + esc(L.name) + '</b><span class="d">' + esc(L.desc) + '</span>' +
      '<span class="sw" aria-hidden="true">' + sw.map(function (c) { return '<i style="background:' + c + '"></i>'; }).join('') + '</span></button>';
  }).join('');
  return '<div class="set-wrap">' +
    '<section class="card set-card"><header><h3>Til / Language</h3></header><div class="body"><div class="opt-row" role="group" aria-label="Til / Language">' +
      opt('setLang', 'uz', PREFS.lang === 'uz', '', 'O‘zbekcha', 'uz') + opt('setLang', 'en', PREFS.lang === 'en', '', 'English', 'en') + '</div></div></section>' +
    '<section class="card set-card"><header><h3>Display mode</h3></header><div class="body"><div class="opt-row" role="group" aria-label="Display mode">' +
      opt('setMode', 'auto', PREFS.mode === 'auto', 'auto', 'Auto') + opt('setMode', 'light', PREFS.mode === 'light', 'sun', 'Light') + opt('setMode', 'dark', PREFS.mode === 'dark', 'moon', 'Night') + '</div>' +
      '<p class="small muted">Auto: follows your device setting.</p></div></section>' +
    '<section class="card set-card"><header><h3>Appearance</h3></header><div class="body"><div class="look-grid" role="group" aria-label="Appearance">' + looks + '</div>' +
      '<p class="small muted">Only colors and shapes change; your data is not affected.</p></div></section>' +
    gymCard(gym) + telegramCard(T) + '</div>';
}
