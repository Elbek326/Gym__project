/* Serves `<file>.br` / `<file>.gz` next to a static file when the browser accepts that encoding (the client build writes
   them next to every file in dist/assets). The answer keeps the ORIGINAL file's Content-Type, says Content-Encoding and
   Vary: Accept-Encoding, and is cached like the file itself. Anything else (no variant, other encoding, a missing file,
   a path outside `root`) falls through to the next handler (express.static), which serves the plain file or a 404.
   Cloudflare passes a response that already has Content-Encoding through unchanged. */
import fs from 'node:fs';
import path from 'node:path';

const ENCODINGS = [['br', '.br'], ['gzip', '.gz']];

/* does the Accept-Encoding header accept `name` (q=0 means "not accepted") */
function accepts(header, name) {
  return String(header || '').split(',').some((part) => {
    const [n, ...params] = part.trim().toLowerCase().split(';');
    if (n !== name) return false;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    return !q || Number(q.slice(2)) > 0;
  });
}

export function precompressed(root, { maxAge = '1y', immutable = true } = {}) {
  const base = path.resolve(root);
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    res.vary('Accept-Encoding');   /* the plain file and its variants differ by this header */
    let rel;
    try { rel = decodeURIComponent(req.path); } catch { return next(); }
    if (rel.includes('\0') || /\.(br|gz)$/i.test(rel)) return next();
    const file = path.normalize(path.join(base, rel));
    if (!file.startsWith(base + path.sep)) return next();   /* path traversal: never leave the folder */
    let stat;
    try { stat = fs.statSync(file); } catch { return next(); }
    if (!stat.isFile()) return next();
    const enc = ENCODINGS.find(([name, ext]) => accepts(req.get('accept-encoding'), name) && fs.existsSync(file + ext));
    if (!enc) return next();
    const type = res.type(path.extname(file) || '.bin').get('Content-Type');   /* the ORIGINAL file's type */
    res.set('Content-Encoding', enc[0]);
    res.sendFile(path.relative(base, file) + enc[1], { root: base, maxAge, immutable, dotfiles: 'deny', headers: { 'Content-Type': type } }, (err) => {
      if (err) { res.removeHeader('Content-Encoding'); res.removeHeader('Content-Type'); next(err.status === 404 ? undefined : err); }
    });
  };
}
