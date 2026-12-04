/* Cheap "nothing changed" answers for the pages the reception screen polls (/api/daily, /api/dashboard).
   The version key is made BEFORE the body: the core's change counter (G.rev(), bumped by every write and every reload),
   plus whatever else the body depends on. If the browser's If-None-Match equals it, the answer is 304 and the body is never built.

   - `BOOT` is in the key: the counter restarts from 0 with the process, and without it an old ETag could match a
     different state after a restart.
   - The ETag is weak (W/"..."): Cloudflare may recompress a body, and a recompressed body is not byte-identical, so it
     keeps (or turns into) weak ETags and drops strong ones. The comparison ignores the W/ prefix.
   - Express would also add its own weak ETag (a hash of the body) in res.json; ours is set first, and Express leaves an
     existing ETag alone. The 304 is sent with res.status(304).end() before any body exists.
   - The API answers `no-store` by default, and a browser never keeps (or revalidates) a no-store response. These two routes
     use `private, no-cache`: the browser may keep a copy but must ask before using it, and shared caches may not store it. */
import { createHash, randomBytes } from 'node:crypto';

const BOOT = randomBytes(6).toString('hex');

export const etagOf = (key) => 'W/"' + createHash('sha1').update(BOOT + '|' + key).digest('hex').slice(0, 20) + '"';

/* true when the request already holds this version */
export function matches(req, etag) {
  const inm = req.get('if-none-match');
  if (!inm) return false;
  const bare = (x) => x.trim().replace(/^W\//, '');
  return inm.split(',').some((t) => t.trim() === '*' || bare(t) === bare(etag));
}

/* sets the validators; returns true (and ends the response with 304) when the caller can stop */
export function notModified(req, res, key) {
  const etag = etagOf(key);
  res.setHeader('Cache-Control', 'private, no-cache');
  res.setHeader('ETag', etag);
  if (matches(req, etag)) { res.status(304).end(); return true; }
  return false;
}
