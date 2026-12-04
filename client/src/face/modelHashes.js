/* The pinned SHA-256 of each face model. ONE source of truth: scripts/fetch-models.mjs checks downloads against it, and
   engine.js asks for /models/<file>?v=<first 12 hex chars>, so the server may cache the models as immutable for a year:
   a new model gets a new hash, hence a new URL. Plain ES module, no browser or Vite APIs, so Node can import it too. */
export const MODEL_FILES = [
  { file: 'face_detection_yunet_2023mar.onnx', path: 'face_detection_yunet/', sha: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4' },
  { file: 'face_recognition_sface_2021dec.onnx', path: 'face_recognition_sface/', sha: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79' }
];
/* "face_detection_yunet_2023mar.onnx?v=8f2383e4dd3c" */
export function modelUrl(file) {
  var m = MODEL_FILES.find(function (x) { return x.file === file; });
  if (!m) throw new Error('Unknown model ' + file);
  return file + '?v=' + m.sha.slice(0, 12);
}
