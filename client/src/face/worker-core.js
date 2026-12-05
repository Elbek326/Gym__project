import { SIZE, alignMatrix } from './align.js';
import { normalise } from './match.js';
import { estimatePose } from './pose.js';

/* ===== the face engine's brains: everything that runs INSIDE the worker, with no browser API of its own =====
   worker.js wires this to postMessage / importScripts / OffscreenCanvas; the tests wire it to Node's opencv.js and a fake
   frame. The two things the browser provides are handed in as plain functions:
     fetchFn(url)   -> a fetch-like response (the two ONNX models)
     makeSource(bm) -> a frame source for one image (see detect below)
   Detection: YuNet (cv.FaceDetectorYN, built into opencv.js) gives a box and 5 landmarks per face.
   Recognition: SFace through cv.readNetFromONNX. FaceRecognizerSF is NOT exposed by this opencv.js build, so the face is
   aligned here (similarity transform from the 5 landmarks to the 112x112 template, see align.js, then cv.warpAffine) and
   the net output is the 128-number feature, scaled to unit length. */
const DETECT_W = 480;        /* the detector sees the frame at this width (faster; a face over ~8% of the width is still ~38 px wide) */
export const FULL_MAX = 1280;   /* the aligned crop is cut from the video at up to this width, so a small face keeps its detail */
const REGION_PAD = 0.75;     /* the full-resolution region around a face: the box plus this share of its larger side on every side */
const SCORE = 0.8, NMS = 0.3, TOP_K = 50, MAX_FACES = 3;
export const YUNET = 'face_detection_yunet_2023mar.onnx', SFACE = 'face_recognition_sface_2021dec.onnx';

/* opencv.js is a promise-like that resolves with the module (or a module that still has to initialise) */
export async function ready(lib) {
  var c = lib && lib.default || lib;
  if (typeof c.then === 'function') return await c;
  if (!c.Mat) await new Promise(function (r) { c.onRuntimeInitialized = r; });
  return c;
}

/* a dropped connection is retried twice (the SFace model is 37 MB, a flaky line can cut it); a missing file is not */
async function putModel(lib, fetchFn, url, name) {
  var buf, last;
  for (var i = 1; i <= 3 && !buf; i++) {
    try {
      var res = await fetchFn(url);
      if (!res.ok) throw Object.assign(new Error('Model ' + name + ' not found (' + res.status + ')'), { final: true });
      buf = new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      last = e;
      if (e.final || i === 3) throw e;
      await new Promise(function (r) { setTimeout(r, 1000 * i); });
    }
  }
  if (!buf) throw last;
  lib.FS_createDataFile('/', name, buf, true, false, false);
}
function dropFile(lib, name) { try { lib.FS_unlink('/' + name); } catch (e) { /* only frees memory; the net keeps its own copy */ } }

/* the full-resolution region cut out for one face, in the scaled full-frame pixels (W x H): the box grown by REGION_PAD of its
   larger side on every side, clamped to the frame. Exported for the tests. */
export function faceRegion(box, W, H) {
  var side = Math.max(box.w, box.h) * REGION_PAD;
  var x0 = Math.max(0, Math.floor(box.x - side)), y0 = Math.max(0, Math.floor(box.y - side));
  var x1 = Math.min(W, Math.ceil(box.x + box.w + side)), y1 = Math.min(H, Math.ceil(box.y + box.h + side));
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

/* the face that was just sent is still standing there: same place, same size (boxes are shares of the frame). While its
   cooldown runs there is nothing to recognise, so the (costly) SFace step is skipped for it. */
export function sameSpot(a, b) {
  return Math.abs(a.x - b.x) < a.w * 0.25 && Math.abs(a.y - b.y) < a.h * 0.25 && Math.abs(a.w - b.w) < a.w * 0.2;
}

/* loads the detector and the net into the opencv module `lib` and returns { detect }.
   urls = { yunet, sface } (absolute or resolvable by fetchFn) */
export async function createCore(lib, urls, fetchFn) {
  await Promise.all([putModel(lib, fetchFn, urls.yunet, YUNET), putModel(lib, fetchFn, urls.sface, SFACE)]);
  var detector = new lib.FaceDetectorYN(YUNET, '', new lib.Size(DETECT_W, 360), SCORE, NMS, TOP_K, 0, 0);
  var net = lib.readNetFromONNX(SFACE);
  dropFile(lib, YUNET); dropFile(lib, SFACE);
  var cv = lib, inSize = '';

  /* all faces in one frame: [{ size, box, descriptor, pose }] where size = box width as a share of the frame width (0..1),
     box = { x, y, w, h } as shares of the frame (0..1), descriptor = the SFace feature as a plain array of 128 numbers of unit
     length (or null when recognition was skipped, see opts), and pose = { yaw, pitch } from the 5 landmarks (see pose.js), or
     null. At most 3 faces, the most certain ones first.
     src = { width, height, scaled(w, h) -> ImageData of the whole frame at w x h,
             region(x, y, w, h, outW, outH) -> ImageData of that rectangle (frame pixels) drawn at outW x outH }.
     The detector sees the SMALL image (DETECT_W wide), so a frame costs little. Only for a face that is recognised is a region
     around it cut from the full-resolution frame, so the expensive part scales with the faces, not with the camera size.
     opts (all optional; none = every face is recognised, which is what enrolment wants):
       minSize  faces narrower than this share of the frame width get no descriptor (background people)
       single   with minSize: recognise only when EXACTLY one face is that big (a crowd is refused anyway)
       skipBox  { x, y, w, h } (shares of the frame): a face at that spot is not recognised (see sameSpot) */
  function detect(src, opts) {
    opts = opts || {};
    var vw = src.width, vh = src.height;
    if (!vw || !vh) return [];
    var dw = Math.min(vw, DETECT_W), dh = Math.max(1, Math.round(vh * dw / vw));
    var image = src.scaled(dw, dh);
    var FW = Math.min(vw, FULL_MAX), FH = Math.round(vh * FW / vw), fs = FW / vw;   /* the scaled full frame the crops come from */

    var mats = [];   /* every cv.Mat made below is freed in the finally block: WASM memory is not garbage collected */
    function own(m) { mats.push(m); return m; }
    try {
      var rgba = own(cv.matFromImageData(image));
      var bgr = own(new cv.Mat()); cv.cvtColor(rgba, bgr, cv.COLOR_RGBA2BGR);   /* YuNet expects BGR */
      if (inSize !== dw + 'x' + dh) { detector.setInputSize(new cv.Size(dw, dh)); inSize = dw + 'x' + dh; }
      var found = own(new cv.Mat()); detector.detect(bgr, found);

      /* one row per face: x, y, w, h, then 5 landmark pairs (right eye, left eye, nose, right and left mouth corner), then the score */
      var rows = [];
      for (var r = 0; r < found.rows; r++) rows.push(Array.from(found.data32F.subarray(r * 15, r * 15 + 15)));
      rows.sort(function (a, b) { return b[14] - a[14]; });
      rows = rows.slice(0, MAX_FACES);
      var min = opts.minSize || 0;
      var big = rows.filter(function (f) { return f[2] / dw >= min; }).length;
      var scale = FW / dw;   /* detection pixels -> scaled full-frame pixels */
      var out = [];
      for (var i = 0; i < rows.length; i++) {
        var f = rows[i], pts = [];
        for (var k = 0; k < 5; k++) pts.push({ x: f[4 + 2 * k] * scale, y: f[5 + 2 * k] * scale });
        var info = { size: f[2] / dw, box: { x: f[0] / dw, y: f[1] / dh, w: f[2] / dw, h: f[3] / dh }, descriptor: null, pose: estimatePose(pts) };
        out.push(info);
        if (info.size < min) continue;
        if (opts.single && big !== 1) continue;
        if (opts.skipBox && sameSpot(opts.skipBox, info.box)) continue;
        var reg = faceRegion({ x: f[0] * scale, y: f[1] * scale, w: f[2] * scale, h: f[3] * scale }, FW, FH);
        var m = alignMatrix(pts.map(function (p) { return [p.x - reg.x, p.y - reg.y]; }));
        if (!m) continue;
        var rImg = src.region(reg.x / fs, reg.y / fs, reg.w / fs, reg.h / fs, reg.w, reg.h);   /* only the face region of the real frame */
        var rRgba = own(cv.matFromImageData(rImg));
        var rgb = own(new cv.Mat()); cv.cvtColor(rRgba, rgb, cv.COLOR_RGBA2RGB);
        var M = own(cv.matFromArray(2, 3, cv.CV_64F, m));
        var crop = own(new cv.Mat()); cv.warpAffine(rgb, crop, M, new cv.Size(SIZE, SIZE), cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(0, 0, 0, 0));
        var blob = own(cv.blobFromImage(crop, 1, new cv.Size(SIZE, SIZE), new cv.Scalar(0, 0, 0, 0), false, false));   /* the crop is RGB already, which is what SFace wants */
        net.setInput(blob);
        var feat = own(net.forward());
        info.descriptor = normalise(Array.from(feat.data32F));
      }
      /* a skipped or crowded frame still reports the faces it saw; enrolment (no opts) always has a descriptor on every face
         whose alignment worked, and drops the others as before */
      return opts.minSize || opts.single || opts.skipBox ? out : out.filter(function (x) { return x.descriptor; });
    } finally {
      for (var j = mats.length - 1; j >= 0; j--) { try { mats[j].delete(); } catch (e) { /* already freed */ } }
    }
  }
  return { detect: detect };
}

/* the worker's message handler. Messages in:  { id, type: 'init', opencvUrl, yunetUrl, sfaceUrl }
                                               { id, type: 'detect', bitmap, opts }
   Messages out (post): { id, ok: true, faces? } or { id, ok: false, error: { name, message } }.
   Messages are handled one at a time, in order (a detect sent right after init waits for it).
   deps = { post, loadLib(opencvUrl) -> opencv promise/module, fetchFn, makeSource(bitmap) -> src } */
export function createHandler(deps) {
  var core = null, chain = Promise.resolve();
  async function run(msg) {
    if (msg.type === 'init') {
      var lib = await ready(await deps.loadLib(msg.opencvUrl));
      core = await createCore(lib, { yunet: msg.yunetUrl, sface: msg.sfaceUrl }, deps.fetchFn);
      return {};
    }
    if (msg.type === 'detect') {
      if (!core) throw new Error('The face engine is not loaded.');
      try { return { faces: core.detect(deps.makeSource(msg.bitmap), msg.opts) }; }
      finally { if (msg.bitmap && msg.bitmap.close) msg.bitmap.close(); }   /* the transferred image is ours to release */
    }
    throw new Error('Unknown message ' + msg.type);
  }
  return function handle(msg) {
    chain = chain.then(function () { return run(msg); }).then(
      function (res) { deps.post(Object.assign({ id: msg.id, ok: true }, res)); },
      function (e) { deps.post({ id: msg.id, ok: false, error: { name: (e && e.name) || 'Error', message: String((e && e.message) || e) } }); });
    return chain;
  };
}
