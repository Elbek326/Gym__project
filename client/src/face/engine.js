import OPENCV_URL from '@techstark/opencv-js/dist/opencv.js?url';
import { FULL_MAX, SFACE, YUNET } from './worker-core.js';
export { faceRegion } from './worker-core.js';   /* where the crop of a face is cut (tested in models.test.js) */
import { modelUrl } from './modelHashes.js';

/* ===== the face engine, as seen from the page: a thin proxy to the Web Worker that runs OpenCV =====
   OpenCV (opencv.js, ~13 MB with its WASM) and both ONNX models live in worker.js, off the main thread: a frame costs the page
   no time while the worker detects, aligns and recognises it, and the page needs no 'unsafe-eval' (the worker script has its own
   policy, see server/src/app.js). The page sends one ImageBitmap per frame (transferred, not copied) and gets back plain
   numbers. The worker is created the first time loadEngine() is called, so nothing is downloaded before the camera is used.
   Only numbers leave this module: frames are drawn, measured and thrown away. */
export const MODEL = 'sface';   /* the tag stored with every descriptor; descriptors of different engines are never compared */

var worker = null, loading = null, nextId = 1, calls = new Map(), makeWorker = defaultWorker;

/* the real worker. Vite finds `new Worker(new URL(...))` and builds worker.js as its own file (assets/face-worker-<hash>.js). */
function defaultWorker() {
  return new Worker(new URL('./worker.js', import.meta.url), { name: 'face-engine' });
}
/* tests give the engine an in-process stand-in: a factory returning { postMessage(msg, transfer), onmessage, onerror, terminate() } */
export function setWorkerFactory(fn) { makeWorker = fn || defaultWorker; killWorker(); }

function absolute(u) { return typeof location !== 'undefined' ? new URL(u, location.href).href : u; }   /* the worker resolves against its own script, so it gets full URLs */

function killWorker() {
  if (worker) { try { worker.terminate(); } catch (e) { /* gone */ } }
  worker = null; loading = null;
  failAll(new Error('The face engine stopped.'));
}
function failAll(err) { calls.forEach(function (c) { c.reject(err); }); calls.clear(); }

function fromWire(e) { var err = new Error(e && e.message || 'Face engine error'); if (e && e.name) err.name = e.name; return err; }

function startWorker() {
  var w = makeWorker();
  w.onmessage = function (ev) {
    var m = ev.data, c = m && calls.get(m.id); if (!c) return;
    calls.delete(m.id);
    if (m.ok) c.resolve(m); else c.reject(fromWire(m.error));
  };
  /* the script did not start (a blocked or missing file) or threw outside a message */
  w.onerror = function (ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    var msg = ev && ev.message ? ev.message : 'The face worker could not start (blocked by the site security policy, or the file is missing).';
    var err = new Error(msg); if (/Content Security Policy|unsafe-eval|wasm/i.test(msg)) err.name = 'EvalError';
    failAll(err); if (worker === w) { loading = null; worker = null; try { w.terminate(); } catch (e) { /* gone */ } }
  };
  worker = w;
  return w;
}

function call(type, payload, transfer) {
  return new Promise(function (resolve, reject) {
    var w = worker; if (!w) return reject(new Error('The face engine is not loaded.'));
    var id = nextId++;
    calls.set(id, { resolve: resolve, reject: reject });
    try { w.postMessage(Object.assign({ id: id, type: type }, payload), transfer || []); }
    catch (e) { calls.delete(id); reject(e); }
  });
}

/* a short, plain reason for a failed loadEngine(), shown under the error message (the full error goes to the console) */
export function loadFailReason(e) {
  var m = String((e && (e.message || e)) || '');
  if ((e && e.name === 'EvalError') || /Content Security Policy|unsafe-eval/i.test(m)) return 'Blocked by the site security policy (CSP). Reload the page with Ctrl+F5.';
  if (/^Model .* not found/.test(m)) return m;
  if (e && e.name === 'TypeError' && /fetch|network|load failed/i.test(m)) return 'Network error while downloading the face models.';
  return m.slice(0, 160);
}

export function loadEngine() {
  if (!loading) {
    var my = loading = (async function () {
      startWorker();
      var base = absolute(import.meta.env.BASE_URL + 'models/');
      await call('init', { opencvUrl: absolute(OPENCV_URL), yunetUrl: base + modelUrl(YUNET), sfaceUrl: base + modelUrl(SFACE) });   /* ?v=<hash>: the server may cache the files for a year */
    })();
    my.catch(function () { if (loading === my) killWorker(); });   /* a failed load (offline, blocked) can be retried with a fresh worker */
    my.ready = false; my.then(function () { my.ready = true; }, function () { /* reported to the caller */ });
  }
  return loading;
}

/* all faces in the video frame: [{ size, box, descriptor, pose }], see worker-core.js (createCore) for the exact meaning.
   opts (all optional; none = every face is recognised, which is what enrolment wants):
     minSize  faces narrower than this share of the frame width get no descriptor (background people)
     single   with minSize: recognise only when EXACTLY one face is that big (a crowd is refused anyway)
     skipBox  { x, y, w, h } (shares of the frame): a face at that spot is not recognised (the one that was just sent) */
export async function detectFaces(video, opts) {
  if (!loading || !loading.ready) throw new Error('The face engine is not loaded.');
  opts = opts || {};
  var vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return [];
  var bitmap;
  if (vw > FULL_MAX) {   /* never ship more pixels than the crops are cut from; a browser that ignores the resize hint just sends the whole frame (the worker reads the real size) */
    try { bitmap = await createImageBitmap(video, { resizeWidth: FULL_MAX, resizeHeight: Math.round(vh * FULL_MAX / vw), resizeQuality: 'medium' }); } catch (e) { bitmap = null; }
  }
  if (!bitmap) bitmap = await createImageBitmap(video);
  var res = await call('detect', { bitmap: bitmap, opts: { minSize: opts.minSize, single: opts.single, skipBox: opts.skipBox || null } }, [bitmap]);
  return res.faces;
}
