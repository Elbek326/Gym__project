import { createHandler } from './worker-core.js';

/* ===== the Face ID worker: OpenCV (WASM) runs here, off the page's main thread =====
   It is served from /assets/face-worker-<hash>.js with its own Content-Security-Policy (server/src/app.js, WORKER_CSP): only
   this file may use 'wasm-unsafe-eval' and 'unsafe-eval' (opencv.js's Emscripten bindings need both). The page itself has
   neither. The page sends a frame as a transferred ImageBitmap; only the faces' numbers come back.
   All the logic is in worker-core.js (tested in Node); this file only connects it to the browser. */

/* opencv.js is a UMD file that sets self.cv when it runs; importScripts runs it with the worker's own policy. (Vite's dev server
   starts workers as modules, which have no importScripts: there the file is imported instead, which sets the same global.) */
async function loadLib(url) {
  if (typeof importScripts === 'function') importScripts(url);
  else await import(/* @vite-ignore */ url);
  if (!self.cv) throw new Error('opencv.js loaded but did not define cv');
  return self.cv;
}

var slots = {};   /* one canvas for the small detection image and one for the face region, so neither is resized every frame */
function draw(slot, bm, sx, sy, sw, sh, w, h) {
  var s = slots[slot];
  if (!s) { var c = new OffscreenCanvas(w, h); s = slots[slot] = { c: c, ctx: c.getContext('2d', { willReadFrequently: true }) }; }
  if (s.c.width !== w || s.c.height !== h) { s.c.width = w; s.c.height = h; }
  s.ctx.drawImage(bm, sx, sy, sw, sh, 0, 0, w, h);
  return s.ctx.getImageData(0, 0, w, h);
}
function makeSource(bm) {
  return {
    width: bm.width, height: bm.height,
    scaled: function (w, h) { return draw('d', bm, 0, 0, bm.width, bm.height, w, h); },
    region: function (x, y, w, h, ow, oh) { return draw('r', bm, x, y, w, h, ow, oh); }
  };
}

var handle = createHandler({ post: function (m) { self.postMessage(m); }, loadLib: loadLib, fetchFn: function (u) { return fetch(u); }, makeSource: makeSource });
self.onmessage = function (e) { handle(e.data); };
