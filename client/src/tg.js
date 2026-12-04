/* ===== Telegram Mini App bridge =====
   The site is also the Telegram Mini App (opened as /?tg=1). Telegram hands the page its signed launch data in the
   address hash (#tgWebAppData=...), and talks to it through postMessage (Telegram Web, an iframe) or
   TelegramWebviewProxy (the phone and desktop apps). This is the small part of that documented protocol the app needs,
   written here instead of loading Telegram's own script: the page's Content-Security-Policy allows scripts from this
   site only. Nothing here runs on the normal site: `tg.active` is false unless the address has ?tg=1. */
function qsHas() { try { return /(^|[?&])tg=1(&|$)/.test(location.search); } catch (e) { return false; } }

export var tg = { active: qsHas(), initData: '', scheme: null };

/* the launch parameters survive a reload: Telegram only puts them in the hash on the first open */
function launchParams() {
  var raw = '';
  try { raw = location.hash.slice(1); if (raw.indexOf('tgWebAppData=') >= 0) sessionStorage.setItem('gym_tg_launch', raw); else raw = sessionStorage.getItem('gym_tg_launch') || ''; } catch (e) { /* storage unavailable */ }
  try { return new URLSearchParams(raw); } catch (e) { return new URLSearchParams(''); }
}

function schemeOf(theme) {
  var c = theme && theme.bg_color;
  if (typeof c !== 'string' || !/^#[0-9a-f]{6}$/i.test(c)) return null;
  var lum = (parseInt(c.slice(1, 3), 16) * 299 + parseInt(c.slice(3, 5), 16) * 587 + parseInt(c.slice(5, 7), 16) * 114) / 1000;
  return lum < 128 ? 'dark' : 'light';
}

function postEvent(type, data) {
  try {
    if (window.TelegramWebviewProxy && window.TelegramWebviewProxy.postEvent) window.TelegramWebviewProxy.postEvent(type, JSON.stringify(data || {}));
    else if (window.parent && window.parent !== window) window.parent.postMessage(JSON.stringify({ eventType: type, eventData: data || {} }), '*');
  } catch (e) { /* not inside Telegram */ }
}

/* call once at start-up (only when tg.active): reads the launch data, tells Telegram the page is ready and may use
   the full height, and follows its light or dark scheme (onScheme gets 'light' | 'dark', also when it changes later) */
export function tgInit(onScheme) {
  if (!tg.active) return;
  var p = launchParams();
  tg.initData = p.get('tgWebAppData') || '';
  var theme = null;
  try { theme = JSON.parse(p.get('tgWebAppThemeParams') || 'null'); } catch (e) { theme = null; }
  tg.scheme = schemeOf(theme);
  function themeChanged(t) { var s = schemeOf(t); if (s && s !== tg.scheme) { tg.scheme = s; if (onScheme) onScheme(s); } }
  window.Telegram = window.Telegram || {};
  window.Telegram.WebView = { receiveEvent: function (type, data) { if (type === 'theme_changed' && data) themeChanged(data.theme_params); } };
  window.addEventListener('message', function (e) {
    if (e.source !== window.parent) return;   /* only the page that framed us */
    try { var m = JSON.parse(e.data); if (m && m.eventType === 'theme_changed' && m.eventData) themeChanged(m.eventData.theme_params); } catch (x) { /* not ours */ }
  });
  postEvent('web_app_ready');
  postEvent('web_app_expand');
}

/* what api.js sends in X-Telegram-Init-Data ('' outside Telegram) */
export function tgInitData() { return tg.active ? tg.initData : ''; }
