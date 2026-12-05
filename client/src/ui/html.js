export const $ = function (s, r) { return (r || document).querySelector(s); };
export const $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
export { esc } from '../core/text.js';
