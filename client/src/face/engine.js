import OPENCV_URL from '@techstark/opencv-js/dist/opencv.js?url';
import { SIZE, alignMatrix } from './align.js';
import { normalise } from './match.js';
import { estimatePose } from './pose.js';
import { modelUrl } from './modelHashes.js';

/* ===== the OpenCV wrapper (opencv.js, WASM, runs in the browser) =====
   Detection: YuNet (cv.FaceDetectorYN, built into opencv.js) gives a box and 5 landmarks per face.
   Recognition: SFace through cv.readNetFromONNX. FaceRecognizerSF is NOT exposed by this opencv.js build, so the face is
   aligned here (similarity transform from the 5 landmarks to the 112x112 template, see align.js, then cv.warpAffine) and
   the net output is the 128-number feature, scaled to unit length.
   The library (~13 MB, WASM inside) is loaded with a dynamic import() the first time a face page needs it, so the main
   bundle does not grow. The two ONNX models come from /models (downloaded at build time, see scripts/fetch-models.mjs).
   Only numbers leave this module: frames are drawn to a canvas, measured and thrown away. */
export const MODEL = 'sface';   /* the tag stored with every descriptor; descriptors of different engines are never compared */

const DETECT_W = 480;        /* the detector sees the frame at this width (faster; a face over ~8% of the width is still ~38 px wide) */
const FULL_MAX = 1280;       /* the aligned crop is cut from the video at up to this width, so a small face keeps its detail */
const REGION_PAD = 0.75;     /* the full-resolution region around a face: the box plus this share of its larger side on every side */
const SCORE = 0.8, NMS = 0.3, TOP_K = 50, MAX_FACES = 3;
const YUNET = 'face_detection_yunet_2023mar.onnx', SFACE = 'face_recognition_sface_2021dec.onnx';

var loading = null, cv = null, detector = null, net = null, inSize = '';
var dCanvas = null, dCtx = null, rCanvas = null, rCtx = null;   /* the small detection canvas and the face-region canvas */

/* opencv.js is NOT bundled: the production bundler wraps a CommonJS default export in an interop object whose prototype is
   Promise.prototype (the package exports a promise), and awaiting that object throws "Promise.prototype.then called on
   incompatible receiver". So the file is emitted as a plain hashed asset (?url) and loaded with a <script> tag; its UMD
   wrapper then sets window.cv (a promise of the module). Tests in Node hand the package in with setOpenCvLoader(). */
function loadCvScript() {
  if (window.cv) return Promise.resolve(window.cv);
  return new Promise(function (resolve, reject) {
    var old = document.querySelector('script[data-opencv]'); if (old) old.remove();   /* a failed earlier try */
    var s = document.createElement('script');
    s.src = OPENCV_URL; s.async = true; s.dataset.opencv = '1';
    s.onload = function () { window.cv ? resolve(window.cv) : reject(new Error('opencv.js loaded but did not define cv')); };
    s.onerror = function () { s.remove(); reject(new TypeError('network error: could not fetch opencv.js')); };
    document.head.appendChild(s);
  });
}
var loadCv = loadCvScript;
export function setOpenCvLoader(fn) { loadCv = fn; loading = null; }

async function ready(lib) {
  var c = lib.default || lib;
  if (typeof c.then === 'function') return await c;                  /* the build hands back a promise-like that resolves with the module */
  if (!c.Mat) await new Promise(function (r) { c.onRuntimeInitialized = r; });
  return c;
}
/* a dropped connection is retried twice (the SFace model is 37 MB, a flaky line can cut it); a missing file is not */
async function putModel(lib, url, name) {
  var buf, last;
  for (var i = 1; i <= 3 && !buf; i++) {
    try {
      var res = await fetch(url);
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

/* a short, plain reason for a failed loadEngine(), shown under the error message (the full error goes to the console) */
export function loadFailReason(e) {
  var m = String((e && (e.message || e)) || '');
  if ((e && e.name === 'EvalError') || /Content Security Policy|unsafe-eval/i.test(m)) return 'Blocked by the site security policy (CSP). Reload the page with Ctrl+F5.';
  if (/^Model .* not found/.test(m)) return m;
  if (e && e.name === 'TypeError' && /fetch|network|load failed/i.test(m)) return 'Network error while downloading the face models.';
  return m.slice(0, 160);
}
function dropFile(lib, name) { try { lib.FS_unlink('/' + name); } catch (e) { /* only frees memory; the net keeps its own copy */ } }

export function loadEngine() {
  if (!loading) {
    loading = (async function () {
      var lib = await ready(await loadCv());
      var url = import.meta.env.BASE_URL + 'models/';
      await Promise.all([putModel(lib, url + modelUrl(YUNET), YUNET), putModel(lib, url + modelUrl(SFACE), SFACE)]);   /* ?v=<hash>: the server may cache the files for a year */
      var d = new lib.FaceDetectorYN(YUNET, '', new lib.Size(DETECT_W, 360), SCORE, NMS, TOP_K, 0, 0);
      var n = lib.readNetFromONNX(SFACE);
      dropFile(lib, YUNET); dropFile(lib, SFACE);
      cv = lib; detector = d; net = n;
    })();
    loading.catch(function () { loading = null; });   /* a failed load (offline, blocked) can be retried */
  }
  return loading;
}

/* the full-resolution region cut out for one face, in the scaled full-frame pixels (W x H): the box grown by REGION_PAD of its
   larger side on every side, clamped to the frame. Exported for the tests. */
export function faceRegion(box, W, H) {
  var side = Math.max(box.w, box.h) * REGION_PAD;
  var x0 = Math.max(0, Math.floor(box.x - side)), y0 = Math.max(0, Math.floor(box.y - side));
  var x1 = Math.min(W, Math.ceil(box.x + box.w + side)), y1 = Math.min(H, Math.ceil(box.y + box.h + side));
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

/* all faces in the video frame: [{ size, box, descriptor, pose }] where size = box width as a share of the frame width (0..1),
   box = { x, y, w, h } as shares of the frame (0..1), descriptor = the SFace feature as a plain array of 128 numbers of unit
   length (or null when recognition was skipped, see opts), and pose = { yaw, pitch } from the 5 landmarks (see pose.js), or
   null. At most 3 faces, the most certain ones first.
   The detector sees a SMALL canvas (DETECT_W wide), so a frame costs little. Only for a face that is recognised is a region
   around it cut from the full-resolution video, so the expensive part scales with the faces, not with the camera size.
   opts (all optional; none = every face is recognised, which is what enrolment wants):
     minSize  faces narrower than this share of the frame width get no descriptor (background people)
     single   with minSize: recognise only when EXACTLY one face is that big (a crowd is refused anyway)
     skip(f)  called with { size, box } before recognising; true = do not (the caller already knows this face) */
export async function detectFaces(video, opts) {
  if (!cv) throw new Error('The face engine is not loaded.');
  opts = opts || {};
  var vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return [];
  var dw = Math.min(vw, DETECT_W), dh = Math.max(1, Math.round(vh * dw / vw));
  if (!dCanvas) { dCanvas = document.createElement('canvas'); dCtx = dCanvas.getContext('2d', { willReadFrequently: true }); }
  if (dCanvas.width !== dw || dCanvas.height !== dh) { dCanvas.width = dw; dCanvas.height = dh; }
  dCtx.drawImage(video, 0, 0, dw, dh);
  var image = dCtx.getImageData(0, 0, dw, dh);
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
      if (opts.skip && opts.skip({ size: info.size, box: info.box })) continue;
      var reg = faceRegion({ x: f[0] * scale, y: f[1] * scale, w: f[2] * scale, h: f[3] * scale }, FW, FH);
      var m = alignMatrix(pts.map(function (p) { return [p.x - reg.x, p.y - reg.y]; }));
      if (!m) continue;
      if (!rCanvas) { rCanvas = document.createElement('canvas'); rCtx = rCanvas.getContext('2d', { willReadFrequently: true }); }
      if (rCanvas.width !== reg.w || rCanvas.height !== reg.h) { rCanvas.width = reg.w; rCanvas.height = reg.h; }
      rCtx.drawImage(video, reg.x / fs, reg.y / fs, reg.w / fs, reg.h / fs, 0, 0, reg.w, reg.h);   /* only the face region of the real frame */
      var rImg = rCtx.getImageData(0, 0, reg.w, reg.h);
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
    return opts.minSize || opts.single || opts.skip ? out : out.filter(function (x) { return x.descriptor; });
  } finally {
    for (var j = mats.length - 1; j >= 0; j--) { try { mats[j].delete(); } catch (e) { /* already freed */ } }
  }
}
