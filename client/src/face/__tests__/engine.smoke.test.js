import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHandler, sameSpot } from '../worker-core.js';

/* Smoke test of the real OpenCV engine in Node: opencv.js loads, both ONNX models load, and detection + recognition run on a
   synthetic frame without throwing. A real face is not part of the repository, so this proves loading and inference, not accuracy.
   The page-side proxy (engine.js) and the worker's message handler (worker-core.js createHandler) are connected in-process,
   with no real Worker (Node has none): that exercises the whole message protocol, the real code path of worker.js minus the
   browser APIs (importScripts, OffscreenCanvas), which are replaced by a Node loader and a fake frame.
   The test skips itself when the models were not downloaded (run scripts/fetch-models.mjs). */
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'public', 'models');
const FILES = ['face_detection_yunet_2023mar.onnx', 'face_recognition_sface_2021dec.onnx'];
const have = FILES.every((f) => existsSync(join(dir, f)));
const loadLib = () => Promise.resolve({ default: createRequire(import.meta.url)('@techstark/opencv-js') });
const fetchFn = async (url) => {
  var buf = readFileSync(join(dir, String(url).split('?')[0].split('/').pop()));   /* the engine asks for <file>?v=<hash> */
  return { ok: true, status: 200, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
};
/* a frame source with a fixed synthetic picture: the bitmap the page "sends" is just { width, height } */
const makeSource = (paint) => (bm) => {
  const img = (w, h) => { var d = new Uint8ClampedArray(w * h * 4); paint(d, w, h); return { data: d, width: w, height: h }; };
  return { width: bm.width, height: bm.height, scaled: (w, h) => img(w, h), region: (x, y, w, h, ow, oh) => img(ow, oh) };
};
/* what `new Worker()` returns, wired straight to a handler; messages are delivered asynchronously like the real thing */
function inProcessWorker(opts) {
  var w = { onmessage: null, onerror: null, terminated: false, seen: [] };
  var handle = createHandler({ post: (m) => queueMicrotask(() => w.onmessage && w.onmessage({ data: m })), loadLib: opts.loadLib || loadLib, fetchFn: opts.fetchFn || fetchFn, makeSource: makeSource(opts.paint) });
  w.postMessage = (msg) => { w.seen.push(msg.type); handle(msg); };
  w.terminate = () => { w.terminated = true; };
  return w;
}
const plain = (d, w, h) => { for (var i = 0; i < w * h; i++) { d[4 * i] = 120; d[4 * i + 1] = 130; d[4 * i + 2] = 140; d[4 * i + 3] = 255; } };
const video = (w, h) => ({ videoWidth: w, videoHeight: h });

describe.runIf(have)('OpenCV engine smoke test (page proxy + worker handler)', () => {
  var engine, worker;
  beforeAll(async () => {
    vi.stubGlobal('createImageBitmap', async (v) => ({ width: v.videoWidth, height: v.videoHeight, close() { this.closed = true; } }));
    engine = await import('../engine.js');
    engine.setWorkerFactory(() => (worker = inProcessWorker({ paint: plain })));
    await engine.loadEngine();
  }, 120000);
  afterAll(() => { vi.unstubAllGlobals(); engine.setWorkerFactory(null); });

  it('loads opencv.js and both models in the worker, and loading twice is the same promise', () => {
    expect(engine.loadEngine()).toBe(engine.loadEngine());
    expect(engine.MODEL).toBe('sface');
    expect(worker.seen[0]).toBe('init');
  });
  it('finds no face in a plain frame, and does not throw', async () => {
    expect(await engine.detectFaces(video(640, 480))).toEqual([]);
  });
  it('handles a frame wider than the working size and a frame without size', async () => {
    expect(await engine.detectFaces(video(1920, 1080))).toEqual([]);
    expect(await engine.detectFaces(video(0, 0))).toEqual([]);
  });
  it('runs many frames in a row (Mats are freed each time)', async () => {
    for (var i = 0; i < 40; i++) await engine.detectFaces(video(1280, 720));
  }, 60000);
  it('accepts the watcher options (min size, one face only, skip box) and still returns an empty list for a plain frame', async () => {
    var opts = { minSize: 0.08, single: true, skipBox: { x: 0.4, y: 0.3, w: 0.2, h: 0.3 } };
    expect(await engine.detectFaces(video(1280, 720), opts)).toEqual([]);
  });
  it('closes every bitmap it was sent (the page transfers it, the worker owns it)', async () => {
    var made = [];
    globalThis.createImageBitmap = async (v) => { var b = { width: v.videoWidth, height: v.videoHeight, close() { this.closed = true; } }; made.push(b); return b; };
    await engine.detectFaces(video(640, 480)); await engine.detectFaces(video(1920, 1080));
    expect(made.length).toBeGreaterThanOrEqual(2);
    expect(made.every((b) => b.closed)).toBe(true);
  });
  it('refuses to detect before the engine is loaded', async () => {
    vi.resetModules();
    var fresh = await import('../engine.js');
    await expect(fresh.detectFaces(video(640, 480))).rejects.toThrow(/not loaded/);
  });
});

describe('engine proxy: failures reach the caller and loadFailReason', () => {
  it('a model that is missing comes back as its own message, and a retry makes a fresh worker', async () => {
    vi.resetModules();
    var engine = await import('../engine.js'), made = 0;
    var bad = async () => ({ ok: false, status: 404 });
    engine.setWorkerFactory(() => { made++; return inProcessWorker({ paint: plain, fetchFn: bad, loadLib: () => Promise.resolve({ default: { Mat: function () {}, FS_createDataFile() {} } }) }); });
    var err = await engine.loadEngine().then(() => null, (e) => e);
    expect(err.message).toMatch(/^Model .* not found \(404\)/);
    expect(engine.loadFailReason(err)).toBe(err.message);
    await engine.loadEngine().catch(() => {});
    expect(made).toBe(2);
  });
  it('a worker that cannot start (script blocked) rejects the load with a CSP hint', async () => {
    vi.resetModules();
    var engine = await import('../engine.js');
    var w = { terminate() {}, postMessage() { queueMicrotask(() => w.onerror({ message: 'Refused to evaluate a string as JavaScript because unsafe-eval is not an allowed source of script in the following Content Security Policy directive', preventDefault() {} })); } };
    engine.setWorkerFactory(() => w);
    var err = await engine.loadEngine().then(() => null, (e) => e);
    expect(err.name).toBe('EvalError');
    expect(engine.loadFailReason(err)).toMatch(/security policy/);
  });
  it('an error thrown inside the worker keeps its name (a failed download is a TypeError)', async () => {
    vi.resetModules();
    var engine = await import('../engine.js');
    var down = async () => { throw new TypeError('Failed to fetch'); };
    engine.setWorkerFactory(() => inProcessWorker({ paint: plain, fetchFn: down, loadLib: () => Promise.resolve({ default: { Mat: function () {}, FS_createDataFile() {} } }) }));
    var err = await engine.loadEngine().then(() => null, (e) => e);
    expect(err.name).toBe('TypeError');
    expect(engine.loadFailReason(err)).toMatch(/Network error/);
  }, 20000);
});

describe('worker message handler and helpers', () => {
  it('answers a detect that arrives before init with an error, not a hang', async () => {
    var out = [], h = createHandler({ post: (m) => out.push(m), loadLib, fetchFn, makeSource: makeSource(plain) });
    await h({ id: 7, type: 'detect', bitmap: { width: 10, height: 10 }, opts: {} });
    expect(out).toEqual([{ id: 7, ok: false, error: { name: 'Error', message: 'The face engine is not loaded.' } }]);
  });
  it('answers an unknown message with an error', async () => {
    var out = [], h = createHandler({ post: (m) => out.push(m), loadLib, fetchFn, makeSource: makeSource(plain) });
    await h({ id: 1, type: 'nope' });
    expect(out[0]).toMatchObject({ id: 1, ok: false });
  });
  it('sameSpot: the same box is the same face; a moved or resized one is not', () => {
    var a = { x: 0.4, y: 0.3, w: 0.2, h: 0.3 };
    expect(sameSpot(a, { x: 0.41, y: 0.31, w: 0.2, h: 0.3 })).toBe(true);
    expect(sameSpot(a, { x: 0.6, y: 0.3, w: 0.2, h: 0.3 })).toBe(false);
    expect(sameSpot(a, { x: 0.4, y: 0.3, w: 0.3, h: 0.45 })).toBe(false);
  });
});
