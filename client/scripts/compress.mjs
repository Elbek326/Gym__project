/* Runs after "vite build": writes a .br (brotli, quality 11) and a .gz (gzip, level 9) next to every .js, .css, .svg,
   .json and .wasm file over 1 KB in dist/assets, so the server can send the small file with Content-Encoding instead
   of compressing the same bytes on every request. Images, fonts (.woff2 is already compressed) and .onnx models are
   left alone. Node's own zlib: no dependency. A compressed copy that is not smaller than the original is not kept. */
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'assets');
const EXT = new Set(['.js', '.css', '.svg', '.json', '.wasm']);
const MIN = 1024;
const kb = (n) => (n / 1024).toFixed(1) + ' KB';

function walk(d) {
  return readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
}

let files;
try { files = walk(dir); } catch { console.error('compress: dist/assets not found, run vite build first'); process.exit(1); }
for (const f of files) {
  if (!EXT.has(extname(f)) || statSync(f).size <= MIN) continue;
  const raw = readFileSync(f);
  const br = brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
  const gz = gzipSync(raw, { level: 9 });
  for (const [ext, buf] of [['.br', br], ['.gz', gz]]) {
    if (buf.length < raw.length) writeFileSync(f + ext, buf);
    else { try { unlinkSync(f + ext); } catch { /* none */ } }
  }
  console.log(f.slice(dir.length + 1).padEnd(34), kb(raw.length).padStart(10), '  br', kb(br.length).padStart(9), '  gz', kb(gz.length).padStart(9));
}
