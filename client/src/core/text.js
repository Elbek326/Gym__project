/* text helpers shared by the browser and the server (the Telegram reports): pure, no DOM */

/* escapes text for HTML (element content and quoted attributes). Telegram's HTML mode accepts the same entities. */
export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
}
